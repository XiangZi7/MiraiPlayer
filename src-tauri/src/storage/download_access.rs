use super::{
    DownloadInput, DownloadJob, StorageState, download_request, playback_cache, timestamp,
};
use reqwest::{Client, Response, StatusCode, Url, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    net::IpAddr,
    sync::{Arc, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

const MAX_LIFETIME: u64 = 30 * 24 * 60 * 60;
// 只给恢复凭据时的系统时钟回拨留出余量，不延长服务端规定的过期时间。
const CLOCK_SKEW: u64 = 5 * 60;
const LOCKED: &str = "下载权限已失效，请在设置中重新解锁。";
const RATE_LIMIT: &str = "请求过于频繁，请稍后再试。";
const UNAVAILABLE: &str = "无法连接下载服务，请稍后再试。";
const INVALID_REPLY: &str = "下载服务返回的授权无效。";
const INVALID_BACKEND: &str = "下载服务地址无效，请检查应用构建配置。";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Grant {
    token: String,
    expires_at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
    expires_at: u64,
}

impl Grant {
    // 仅发送服务器签发的固定长度凭据，过期或格式异常的本机记录直接丢弃。
    fn valid(&self) -> bool {
        let now = timestamp() / 1000;
        self.expires_at > now
            && self.expires_at <= now + MAX_LIFETIME + CLOCK_SKEW
            && self.token.len() == 43
            && self
                .token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
    }
}

#[derive(Default)]
pub(super) struct Session {
    // 只在首次访问时恢复当前应用、当前后端的 Windows 凭据。
    loaded: bool,
    // 新的手动解锁或锁定操作使之前尚未返回的解锁结果作废。
    intent: u64,
    // 同一份授权由在途请求共享，过期响应不得清除后续解锁的授权。
    grant: Option<Arc<Grant>>,
}

pub(super) struct Access<'a> {
    state: &'a StorageState,
    base: Url,
    #[cfg(windows)]
    target: Option<String>,
    notify: Box<dyn Fn(bool) + Send + Sync + 'a>,
}

// 保留部署路径前缀，禁止渲染进程选择凭据的目标主机或改用普通播放接口。
fn download_base(origin: &str) -> Result<Url, String> {
    let mut url = Url::parse(origin.trim_end_matches('/')).map_err(|_| INVALID_BACKEND)?;
    let host = url.host_str().ok_or(INVALID_BACKEND)?;
    let local = host == "localhost"
        || host
            .trim_matches(['[', ']'])
            .parse::<IpAddr>()
            .is_ok_and(|ip| ip.is_loopback());
    if !(url.scheme() == "https" || url.scheme() == "http" && local)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(INVALID_BACKEND.into());
    }
    url.path_segments_mut()
        .map_err(|_| INVALID_BACKEND)?
        .pop_if_empty()
        .extend(["api", "v1", "downloads", ""]);
    Ok(url)
}

// 凭据管理器的目标名不区分大小写，服务路径用摘要保留大小写差异。
#[cfg(windows)]
fn credential_target(identifier: &str, base: &Url) -> String {
    use sha2::{Digest, Sha256};
    format!("{identifier}/downloads/{:x}", Sha256::digest(base.as_str()))
}

// 仅解析受限大小的授权响应，不把远端错误正文、口令或凭据传回前端。
async fn read_json<T: DeserializeOwned>(mut response: Response) -> Result<T, String> {
    match response.status().as_u16() {
        200 => {}
        429 => return Err(RATE_LIMIT.into()),
        404 | 503 => return Err("当前服务未启用下载授权。".into()),
        _ => return Err("下载服务暂时无法确认授权。".into()),
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| UNAVAILABLE)? {
        if body.len() + chunk.len() > 4096 {
            return Err(INVALID_REPLY.into());
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| INVALID_REPLY.into())
}

impl<'a> Access<'a> {
    // 回环测试只使用内存中的独立状态，绝不读写真实 Windows 凭据。
    #[cfg(test)]
    pub(super) fn mock(
        origin: &str,
        state: &'a StorageState,
        events: &'a std::sync::Mutex<Vec<bool>>,
    ) -> Self {
        Self {
            state,
            base: download_base(origin).unwrap(),
            #[cfg(windows)]
            target: None,
            notify: Box::new(move |value| events.lock().unwrap().push(value)),
        }
    }

    // 原生层绑定构建时后端，所有窗口只能收到不含任何凭据的开关状态。
    pub(super) fn for_app(app: &'a AppHandle, state: &'a StorageState) -> Result<Self, String> {
        let base = download_base(playback_cache::configured_backend())?;
        Ok(Self {
            state,
            #[cfg(windows)]
            target: Some(credential_target(&app.config().identifier, &base)),
            base,
            notify: Box::new(move |enabled| {
                let _ = app.emit("download-access-changed", enabled);
            }),
        })
    }

    // 所有授权和下载请求禁止跟随重定向，回环开发服务不经过系统代理。
    fn client(&self) -> Result<Client, String> {
        let mut builder = Client::builder()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(20));
        if self.base.scheme() == "http" {
            builder = builder.no_proxy();
        }
        builder.build().map_err(|_| UNAVAILABLE.into())
    }

    // 短锁只覆盖内存和系统凭据管理器，不跨越服务端请求。
    fn session(&self) -> Result<MutexGuard<'_, Session>, String> {
        self.state
            .download_session
            .lock()
            .map_err(|_| "下载授权状态异常。".into())
    }

    // Windows 读取专用凭据，其他平台的下载授权仅在当前进程使用。
    fn load(&self, session: &mut Session) -> Result<(), String> {
        if !session.loaded {
            #[cfg(windows)]
            if let Some(target) = &self.target {
                session.grant = crate::credential_vault::read(target)?.map(Arc::new);
            }
            session.loaded = true;
        }
        Ok(())
    }

    // 更换授权时中断尚未提交的旧任务，撤销失败也不继续使用内存中的凭据。
    fn replace(&self, session: &mut Session, grant: Option<&Arc<Grant>>) -> Result<(), String> {
        #[cfg(windows)]
        let result = match &self.target {
            Some(target) => crate::credential_vault::write(target, grant.map(Arc::as_ref)),
            None => Ok(()),
        };
        #[cfg(not(windows))]
        let result: Result<(), String> = Ok(());
        if grant.is_some() && result.is_err() {
            return result;
        }
        if let Ok(active) = self.state.downloading.lock() {
            if let Some(job) = active.as_ref() {
                job.cancel();
            }
        }
        session.loaded = true;
        session.grant = grant.cloned();
        (self.notify)(grant.is_some());
        result
    }

    // 过期的令牌不再向后端发送，也不允许完成在途任务的原子提交。
    fn current(&self) -> Result<Option<Arc<Grant>>, String> {
        let mut session = self.session()?;
        self.load(&mut session)?;
        if session.grant.as_ref().is_some_and(|grant| !grant.valid()) {
            self.replace(&mut session, None)?;
        }
        Ok(session.grant.clone())
    }

    // 在文件操作前确认存在尚未过期的本机授权，服务端仍需逐次验证请求。
    pub(super) fn require_grant(&self) -> Result<(), String> {
        self.current()?.map(|_| ()).ok_or_else(|| LOCKED.into())
    }

    // 旧请求返回失效时只撤销它实际使用的那一份授权。
    fn invalidate(&self, grant: &Arc<Grant>) -> Result<(), String> {
        let mut session = self.session()?;
        if session
            .grant
            .as_ref()
            .is_some_and(|active| Arc::ptr_eq(active, grant))
        {
            self.replace(&mut session, None)?;
        }
        Ok(())
    }

    // 主窗口和设置窗口均从服务端确认有效期，不延长授权，不重复广播已解锁。
    pub(super) async fn status(&self) -> Result<bool, String> {
        let Some(grant) = self.current()? else {
            return Ok(false);
        };
        let response = self
            .client()?
            .get(self.base.join("status").map_err(|_| INVALID_BACKEND)?)
            .header("Cache-Control", "no-store")
            .bearer_auth(&grant.token)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if matches!(response.status().as_u16(), 401 | 403)
            || read_json::<Status>(response).await?.expires_at <= timestamp() / 1000
        {
            self.invalidate(&grant)?;
        }
        Ok(self.current()?.is_some())
    }

    // 口令只发给专用入口，不记录到配置、日志、平台账号或播放凭据。
    pub(super) async fn unlock(&self, passphrase: String) -> Result<(), String> {
        if passphrase.trim().is_empty() || passphrase.len() > 1024 {
            return Err("请输入有效的下载口令。".into());
        }
        let intent = {
            let mut session = self.session()?;
            session.intent += 1;
            session.intent
        };
        let body = serde_json::to_vec(&serde_json::json!({ "passphrase": passphrase }))
            .map_err(|_| "无法发送下载口令。")?;
        drop(passphrase);
        let response = self
            .client()?
            .post(self.base.join("unlock").map_err(|_| INVALID_BACKEND)?)
            .header("Content-Type", "application/json")
            .header("Cache-Control", "no-store")
            .body(body)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        if matches!(response.status().as_u16(), 401 | 403) {
            return Err("下载口令不正确。".into());
        }
        let mut grant: Grant = read_json(response).await?;
        grant.expires_at = grant.expires_at.min(timestamp() / 1000 + MAX_LIFETIME);
        if !grant.valid() {
            return Err(INVALID_REPLY.into());
        }
        let grant = Arc::new(grant);
        let result = {
            let mut session = self.session()?;
            if session.intent == intent {
                self.replace(&mut session, Some(&grant))
            } else {
                Err("已取消本次解锁。".into())
            }
        };
        if result.is_err() {
            let _ = self.revoke(&grant).await;
        }
        result
    }

    // 撤销指定令牌，不回写任何本地状态，以免晚到的锁定响应影响下一次解锁。
    async fn revoke(&self, grant: &Grant) -> Result<(), String> {
        let response = self
            .client()?
            .post(self.base.join("lock").map_err(|_| INVALID_BACKEND)?)
            .header("Cache-Control", "no-store")
            .bearer_auth(&grant.token)
            .send()
            .await
            .map_err(|_| UNAVAILABLE)?;
        match response.status().as_u16() {
            204 | 401 | 403 => Ok(()),
            429 => Err(RATE_LIMIT.into()),
            _ => Err(UNAVAILABLE.into()),
        }
    }

    // 优先在本机锁定并通知其他窗口，离线时仍保证不会继续使用已有授权。
    pub(super) async fn lock(&self) -> Result<(), String> {
        let (grant, cleared) = {
            let mut session = self.session()?;
            session.intent += 1;
            let loaded = self.load(&mut session);
            let grant = session.grant.clone();
            let cleared = self.replace(&mut session, None);
            (grant, cleared.and(loaded))
        };
        if let Some(grant) = grant.filter(|grant| grant.valid()) {
            let remote = self.revoke(&grant).await;
            cleared?;
            remote.map_err(|_| "已在本机锁定，但服务端未确认撤销授权。".into())
        } else {
            cleared
        }
    }

    // 仅请求受保护的音频路由，权限失败、限流和不可用均不回退匿名播放。
    pub(super) async fn audio(
        &self,
        input: &DownloadInput,
        job: &DownloadJob,
    ) -> Result<Response, String> {
        let grant = self.current()?.ok_or(LOCKED)?;
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| INVALID_BACKEND)?
            .pop_if_empty()
            .extend([input.platform.as_str(), "tracks", &input.id, "audio"]);
        if let Some(quality) = &input.quality {
            url.query_pairs_mut().append_pair("quality", quality);
        }
        let request = self
            .client()?
            .get(url)
            .bearer_auth(&grant.token)
            .timeout(Duration::from_secs(180))
            .header("Cache-Control", "no-store")
            .header("Accept-Encoding", "identity");
        let response = download_request(job, request.send(), "下载音频请求失败或超时。").await?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                job.close()?;
                self.invalidate(&grant)?;
                Err(LOCKED.into())
            }
            StatusCode::TOO_MANY_REQUESTS => Err(RATE_LIMIT.into()),
            StatusCode::OK => Ok(response),
            _ => Err("下载服务未提供可保存的音频。".into()),
        }
    }
}

// 只允许主播放器与独立设置窗口查询本机授权，其他桌面小窗无权访问。
#[tauri::command]
pub(crate) async fn download_access_status(window: WebviewWindow) -> Result<bool, String> {
    if !matches!(window.label(), "main" | "settings") {
        return Err("无法在此窗口查询下载权限。".into());
    }
    let state = window.state::<StorageState>();
    Access::for_app(window.app_handle(), &state)?.status().await
}

// 仅设置窗口能提交口令，命令只返回成功或安全的错误提示。
#[tauri::command]
pub(crate) async fn unlock_downloads(
    window: WebviewWindow,
    passphrase: String,
) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("仅设置窗口可以解锁下载。".into());
    }
    let state = window.state::<StorageState>();
    Access::for_app(window.app_handle(), &state)?
        .unlock(passphrase)
        .await
}

// 手动锁定只接受来自独立设置窗口的操作。
#[tauri::command]
pub(crate) async fn lock_downloads(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" {
        return Err("仅设置窗口可以锁定下载。".into());
    }
    let state = window.state::<StorageState>();
    Access::for_app(window.app_handle(), &state)?.lock().await
}

#[test]
// 受信地址必须保留部署前缀，并拒绝外部 HTTP、凭据、查询参数及片段。
fn download_endpoint_is_bound_to_the_configured_service() {
    assert_eq!(
        download_base("https://example.invalid/Custom///")
            .unwrap()
            .as_str(),
        "https://example.invalid/Custom/api/v1/downloads/"
    );
    for local in ["http://127.0.0.1:8080", "http://[::1]", "http://localhost"] {
        assert!(download_base(local).is_ok());
    }
    for rejected in [
        "http://example.invalid",
        "http://localhost.example.invalid",
        "https://user:pass@example.invalid",
        "https://example.invalid/?a=b",
        "https://example.invalid/#fragment",
        "file:///tmp",
    ] {
        assert!(download_base(rejected).is_err());
    }
    #[cfg(windows)]
    {
        let base = download_base("https://example.invalid/Custom").unwrap();
        let other = download_base("https://example.invalid/custom").unwrap();
        assert_ne!(
            credential_target("app", &base),
            credential_target("app.dev", &base)
        );
        assert_ne!(
            credential_target("app", &base),
            credential_target("app", &other)
        );
    }
}

#[test]
// 失效授权只清除自身，迟到的拒绝不得清除后来已生效的授权。
fn stale_authorization_cannot_invalidate_replacement() {
    let state = StorageState::default();
    let events = std::sync::Mutex::new(vec![]);
    let access = Access::mock("http://127.0.0.1", &state, &events);
    let old = Arc::new(Grant {
        token: "a".repeat(43),
        expires_at: timestamp() / 1000 + 30,
    });
    let new = Arc::new(Grant {
        token: "b".repeat(43),
        expires_at: timestamp() / 1000 + 30,
    });
    access
        .replace(&mut access.session().unwrap(), Some(&old))
        .unwrap();
    access
        .replace(&mut access.session().unwrap(), Some(&new))
        .unwrap();
    access.invalidate(&old).unwrap();
    assert!(Arc::ptr_eq(&access.current().unwrap().unwrap(), &new));
    access.session().unwrap().grant = Some(Arc::new(Grant {
        token: "b".repeat(43),
        expires_at: 1,
    }));
    assert!(access.current().unwrap().is_none());
    assert!(access.current().unwrap().is_none());
    assert_eq!(*events.lock().unwrap(), [true, true, false]);
}
