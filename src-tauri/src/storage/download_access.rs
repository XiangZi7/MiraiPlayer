use super::{
    AudioMetadata, DOWNLOAD_CANCELLED_MESSAGE, DownloadInput, DownloadJob, DownloadPlayback,
    StorageState, audio_metadata, playback_cache, timestamp, valid_quality,
};
use reqwest::{Client, Response, StatusCode, Url, header::HeaderValue, redirect::Policy};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::{
    net::IpAddr,
    sync::{Arc, MutexGuard},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::time::{Instant, sleep, timeout_at};

const MAX_LIFETIME: u64 = 30 * 24 * 60 * 60;
const DOWNLOAD_BUDGET: Duration = Duration::from_secs(180);
const FIRST_BYTE_TIMEOUT: Duration = Duration::from_secs(50);
const MAX_RETRIES: u8 = 2;
// 只给恢复凭据时的系统时钟回拨留出余量，不延长服务端规定的过期时间。
const CLOCK_SKEW: u64 = 5 * 60;
const LOCKED: &str = "下载权限已失效，请在设置中重新解锁。";
const RATE_LIMIT: &str = "请求过于频繁，请稍后再试。";
const UNAVAILABLE: &str = "无法连接下载服务，请稍后再试。";
const INVALID_REPLY: &str = "下载服务返回的授权无效。";
const INVALID_BACKEND: &str = "下载服务地址无效，请检查应用构建配置。";
const INVALID_QUALITIES: &str = "下载服务返回的音质信息无效，请稍后重试。";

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

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct QualityInput {
    platform: String,
    id: String,
    // 仅把本次查询的网易云身份发送给签发登录凭据的同一服务。
    playback: Option<DownloadPlayback>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct QualityOption {
    quality: String,
    size_bytes: Option<u64>,
    bitrate_kbps: Option<u32>,
}

#[derive(Debug, Deserialize, Serialize)]
pub(crate) struct DownloadQualities {
    qualities: Vec<QualityOption>,
}

// 播放与下载的两种独立令牌都只允许固定长度的 URL 安全字符。
fn valid_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}

// 仅向签发该网易云会话的服务传递凭据；严格校验协议、主机、端口和部署前缀。
fn playback_header(
    platform: &str,
    playback: Option<&DownloadPlayback>,
    base: &Url,
) -> Result<Option<HeaderValue>, String> {
    let Some(playback) = playback else {
        return Ok(None);
    };
    if platform != "netease" {
        return Err("仅网易云歌曲可以携带网易云播放授权。".into());
    }
    if base.as_str().strip_suffix("/downloads/") != Some(playback.server.trim_end_matches('/')) {
        return Err("网易云播放授权与当前服务不匹配，请重新登录网易云。".into());
    }
    if !valid_token(&playback.token) {
        return Err("网易云播放授权无效，请重新登录网易云。".into());
    }
    let mut header = HeaderValue::from_str(&playback.token).map_err(|_| "网易云播放授权无效。")?;
    header.set_sensitive(true);
    Ok(Some(header))
}

impl Grant {
    // 仅发送服务器签发的固定长度凭据，过期或格式异常的本机记录直接丢弃。
    fn valid(&self) -> bool {
        let now = timestamp() / 1000;
        self.expires_at > now
            && self.expires_at <= now + MAX_LIFETIME + CLOCK_SKEW
            && valid_token(&self.token)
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
    // 单次请求只给首字节设较短期限，正文传输使用剩余总预算。
    pub(super) first_byte_timeout: Duration,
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

// 音质和错误响应只读取小型 JSON，拒绝网关页面或音频片段，不转发原始正文。
async fn read_download_reply(mut response: Response) -> Option<serde_json::Value> {
    const MAX_BYTES: usize = 4096;
    if response
        .content_length()
        .is_some_and(|len| len > MAX_BYTES as u64)
        || !response
            .headers()
            .get("content-type")?
            .to_str()
            .ok()?
            .split(';')
            .next()?
            .trim()
            .eq_ignore_ascii_case("application/json")
    {
        return None;
    }
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if chunk.len() > MAX_BYTES - body.len() {
            return None;
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).ok()
}

// 传输中可随时取消读取错误正文，网关迟迟不返回时保留已知的响应状态。
async fn audio_error(response: Response, job: &DownloadJob) -> (String, bool) {
    let status = response.status().as_u16();
    let reply = tokio::select! {
        biased;
        _ = job.wait_cancelled() => return (DOWNLOAD_CANCELLED_MESSAGE.into(), false),
        result = tokio::time::timeout(Duration::from_secs(2), read_download_reply(response)) => {
            result.ok().flatten().unwrap_or_default()
        }
    };
    download_error(status, &reply)
}

// 查询和下载共用错误分类，只从已知错误码生成提示及超时标记。
fn download_error(status: u16, reply: &serde_json::Value) -> (String, bool) {
    let detail = &reply["detail"];
    let code = detail["code"].as_str().unwrap_or_default();
    let message = match code {
        "upstream_rate_limited" => "音乐平台请求过于频繁，请稍后再试。",
        _ if status == 429 => RATE_LIMIT,
        "download_unsupported" => "该平台暂不支持下载，请选择其他来源。",
        "download_no_source" => "平台未提供可下载音源，请尝试其他音质。",
        "download_account_required" => "未取得可下载文件，请扫码登录网易云后重试。",
        "download_license_denied" => "网易云没有提供该音质的下载文件，请检查下载权益或切换音质。",
        "download_quality_denied" => "网易云当前账号未开放该下载音质，请选择允许下载的音质。",
        "download_preview_only" => "平台仅提供试听，未保存音频。",
        "download_permission_unverified" => "无法确认该曲的下载权限，未保存音频。",
        "download_source_mismatch" => "音源与所选曲目不匹配，已停止下载。",
        "download_media_host" => "平台返回的音频地址不受信任，已停止下载。",
        "download_media_redirect" => "音频地址发生跳转，已停止下载，请稍后重试。",
        "download_media_network" => "下载服务无法连接音源，请稍后重试。",
        "download_media_status" => "音源未返回可保存的文件，请稍后重试。",
        "download_media_type" => "平台返回的内容不是音频，请尝试其他音质。",
        "download_media_partial" => "平台只返回了部分音频数据，请重试。",
        "download_media_encoding" => "音源使用了不支持的传输编码，请更换音质重试。",
        "download_media_no_store" => "平台禁止保存这份音频，请使用在线播放。",
        "download_playback_expired" => "网易云播放会话已过期，请重新登录网易云后重试。",
        "upstream_timeout" => "等待音乐平台响应超时，请稍后重试。",
        "upstream_error" => "音乐平台返回错误，请稍后重试。",
        "download_store_unavailable" => "下载授权存储暂不可用，请稍后重试。",
        "not_found" => "未找到下载资源，请重新选择歌曲。",
        _ => match status {
            206 => "下载服务只返回了部分音频数据，请重试。",
            300..=399 => "下载服务要求跳转，已停止下载，请检查服务地址。",
            400 | 422 => "下载参数无效，请重新选择曲目与音质。",
            404 => "未找到下载资源，请检查曲目和下载服务版本。",
            408 | 504 => "下载服务响应超时，请稍后重试。",
            500 => "下载服务内部出错，请稍后重试。",
            502 => "下载网关返回错误，请稍后重试。",
            503 => "下载服务暂不可用，请稍后重试。",
            _ => "下载请求未完成，请稍后重试。",
        },
    };
    let timed_out = matches!(status, 408 | 504);
    if (code == "download_media_status" || (status == 504 && code == "upstream_timeout"))
        && let Some(upstream @ 100..=599) = detail["upstreamStatus"].as_u64()
    {
        return (
            format!("{message}（HTTP {status}，音源 HTTP {upstream}）"),
            timed_out || (status == 502 && matches!(upstream, 408 | 504)),
        );
    }
    if status == 409
        && matches!(
            code,
            "download_account_required" | "download_license_denied"
        )
        && let Some(platform @ -999999..=999999) = detail["platformCode"].as_i64()
    {
        return (
            format!("{message}（HTTP {status}，网易云返回码 {platform}）"),
            false,
        );
    }
    (format!("{message}（HTTP {status}）"), timed_out)
}

// 等待响应头和首块共用同一个截止时间。仅超时返回 None，取消及其他网络错误立即结束。
async fn wait_for_start<T>(
    job: &DownloadJob,
    deadline: Instant,
    request: impl Future<Output = Result<T, reqwest::Error>>,
) -> Result<Option<T>, String> {
    tokio::select! {
        biased;
        _ = job.wait_cancelled() => Err(DOWNLOAD_CANCELLED_MESSAGE.into()),
        result = timeout_at(deadline, request) => match result {
            Err(_) => Ok(None),
            Ok(Err(error)) if error.is_timeout() => Ok(None),
            Ok(Err(_)) => Err("下载请求失败，请检查网络连接后重试。".into()),
            Ok(Ok(value)) => Ok(Some(value)),
        },
    }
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
            first_byte_timeout: FIRST_BYTE_TIMEOUT,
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
            first_byte_timeout: FIRST_BYTE_TIMEOUT,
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
            .retry(reqwest::retry::never())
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

    // 仅查询当前账号可选的下载档位，不取得音频、不占用串行下载槽位。
    pub(super) async fn qualities(
        &self,
        input: &QualityInput,
    ) -> Result<Option<DownloadQualities>, String> {
        if input.platform != "netease"
            || !(1..=20).contains(&input.id.len())
            || input.id.starts_with('0')
            || !input.id.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err("仅支持查询有效网易云歌曲的下载音质。".into());
        }
        let grant = self.current()?.ok_or(LOCKED)?;
        let playback = playback_header(&input.platform, input.playback.as_ref(), &self.base)?;
        let url = self
            .base
            .join(&format!("netease/tracks/{}/qualities", input.id))
            .map_err(|_| INVALID_BACKEND)?;
        let mut request = self
            .client()?
            .get(url)
            .bearer_auth(&grant.token)
            .header("Accept", "application/json")
            .header("Cache-Control", "no-store");
        if let Some(header) = playback {
            request = request.header("X-Mirai-Playback-Token", header);
        }
        let response = request.send().await.map_err(|_| UNAVAILABLE)?;
        let status = response.status().as_u16();
        if matches!(status, 401 | 403) {
            self.invalidate(&grant)?;
            return Err(format!("{LOCKED}（HTTP {status}）"));
        }
        let reply = read_download_reply(response).await.unwrap_or_default();
        if !self
            .current()?
            .is_some_and(|active| Arc::ptr_eq(&grant, &active))
        {
            return Err(LOCKED.into());
        }
        // 区分旧版服务缺少路由与现有路由明确返回的曲目不存在、权限拒绝。
        if matches!(status, 404 | 405) && reply["detail"]["code"].is_null() {
            return Ok(None);
        }
        if status != 200 {
            return Err(download_error(status, &reply).0);
        }
        let result: DownloadQualities =
            serde_json::from_value(reply).map_err(|_| INVALID_QUALITIES)?;
        let mut seen = std::collections::HashSet::new();
        for option in &result.qualities {
            if !valid_quality(Some(&option.quality))
                || !seen.insert(&option.quality)
                || option
                    .size_bytes
                    .is_some_and(|bytes| !(1..=9_007_199_254_740_991).contains(&bytes))
                || option.bitrate_kbps == Some(0)
            {
                return Err(INVALID_QUALITIES.into());
            }
        }
        Ok(Some(result))
    }

    // 只在接收首块音频前重试超时；每次都使用同一授权，并共享包含退避和正文的总时间。
    pub(super) async fn audio(
        &self,
        input: &DownloadInput,
        job: &DownloadJob,
        report_retry: impl Fn(u8),
    ) -> Result<(Response, Vec<u8>, AudioMetadata), String> {
        let grant = self.current()?.ok_or(LOCKED)?;
        let playback = playback_header(&input.platform, input.playback.as_ref(), &self.base)?;
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| INVALID_BACKEND)?
            .pop_if_empty()
            .extend([input.platform.as_str(), "tracks", &input.id, "audio"]);
        if let Some(quality) = &input.quality {
            url.query_pairs_mut().append_pair("quality", quality);
        }
        let client = self.client()?;
        let deadline = Instant::now() + DOWNLOAD_BUDGET;
        let mut retries = 0;
        loop {
            if !self
                .current()?
                .is_some_and(|active| Arc::ptr_eq(&grant, &active))
            {
                return Err(LOCKED.into());
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(format!("下载超时，已自动重试 {retries} 次。"));
            }
            let mut request = client
                .get(url.clone())
                .bearer_auth(&grant.token)
                .timeout(deadline - now)
                .header("Cache-Control", "no-store")
                .header("Accept-Encoding", "identity");
            if let Some(header) = &playback {
                request = request.header("X-Mirai-Playback-Token", header.clone());
            }
            let first_deadline = deadline.min(now + self.first_byte_timeout);
            let reason = match wait_for_start(job, first_deadline, request.send()).await? {
                None => "下载服务响应超时，请稍后重试。".to_owned(),
                Some(mut response) => match response.status() {
                    StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                        job.close()?;
                        self.invalidate(&grant)?;
                        return Err(format!("{LOCKED}（HTTP {}）", response.status().as_u16()));
                    }
                    StatusCode::OK => {
                        let metadata = audio_metadata(&response)?;
                        if let Some(chunk) =
                            wait_for_start(job, first_deadline, response.chunk()).await?
                        {
                            let first = chunk.ok_or("下载服务返回了空文件。")?;
                            return Ok((response, first.to_vec(), metadata));
                        }
                        "等待音频数据超时，请稍后重试。".to_owned()
                    }
                    _ => {
                        let (message, timed_out) = audio_error(response, job).await;
                        if !timed_out {
                            return Err(message);
                        }
                        message
                    }
                },
            };
            if retries == MAX_RETRIES {
                return Err(format!("{reason} 已自动重试 {retries} 次。"));
            }
            retries += 1;
            report_retry(retries);
            tokio::select! {
                biased;
                _ = job.wait_cancelled() => return Err(DOWNLOAD_CANCELLED_MESSAGE.into()),
                _ = sleep(Duration::from_millis(350 * u64::from(retries))) => {}
            }
        }
    }
}

// 只有主播放器可为本次下载选择音质，设置窗及桌面歌词等辅助窗口不得代查。
#[tauri::command]
pub(crate) async fn download_catalog_qualities(
    window: WebviewWindow,
    input: QualityInput,
) -> Result<Option<DownloadQualities>, String> {
    if window.label() != "main" {
        return Err("仅主窗口可查询歌曲下载音质。".into());
    }
    let state = window.state::<StorageState>();
    Access::for_app(window.app_handle(), &state)?
        .qualities(&input)
        .await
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
// 仅允许同服务的网易云会话，拒绝路径、来源、协议或令牌异常，合法头不能输出原值。
fn playback_header_is_sensitive_and_bound_to_the_exact_service() {
    let base = download_base("https://example.invalid/Custom").unwrap();
    // 按下载和音质查询共用的规则构造请求头。
    let header_for =
        |input: &DownloadInput| playback_header(&input.platform, input.playback.as_ref(), &base);
    let mut input: DownloadInput = serde_json::from_value(serde_json::json!({
        "platform":"netease","id":"123","title":"","artist":"","album":""
    }))
    .unwrap();
    assert!(header_for(&input).unwrap().is_none());
    let server = "https://example.invalid/Custom/api/v1";
    let token = format!("{}-_", "b".repeat(41));
    input.playback = Some(super::DownloadPlayback {
        server: format!("{server}///"),
        token: token.clone(),
    });
    let header = header_for(&input).unwrap().unwrap();
    assert!(header.is_sensitive());
    assert!(!format!("{header:?}").contains(&token));
    for invalid in [
        "http://example.invalid/Custom/api/v1",
        "https://example.invalid:8123/Custom/api/v1",
        "https://other.invalid/Custom/api/v1",
        "https://example.invalid/custom/api/v1",
        "https://example.invalid/api/v1",
        "https://example.invalid/Custom/api/v1?token=test",
        "https://example.invalid/Custom/api/v1#test",
        "https://test@example.invalid/Custom/api/v1",
    ] {
        input.playback.as_mut().unwrap().server = invalid.into();
        let error = header_for(&input).unwrap_err();
        assert!(!error.contains(invalid) && !error.contains(&token));
    }
    input.playback.as_mut().unwrap().server = server.into();
    for invalid in [
        "a".repeat(42),
        "a".repeat(44),
        format!("{}=", "b".repeat(42)),
        format!("{}\n", "b".repeat(42)),
    ] {
        input.playback.as_mut().unwrap().token = invalid.clone();
        assert!(!header_for(&input).unwrap_err().contains(&invalid));
    }
    input.playback.as_mut().unwrap().token = token;
    input.platform = "kugou".into();
    assert!(header_for(&input).is_err());
    input.playback = None;
    assert!(header_for(&input).unwrap().is_none());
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
