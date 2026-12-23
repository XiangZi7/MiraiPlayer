use super::download_access::Access;
use super::*;
use std::cell::{Cell, RefCell};
use std::io::{BufRead, BufReader};
use std::net::{TcpListener, TcpStream};
use std::sync::mpsc::{self, Receiver};
use std::thread::JoinHandle;

struct DownloadFixture {
    root: PathBuf,
    config: StorageConfig,
}

impl DownloadFixture {
    // 使用独占测试目录，模拟真实下载存储位置。
    fn new() -> Self {
        let root = fs::canonicalize(std::env::temp_dir())
            .unwrap()
            .join(format!("mirai-download-test-{}", nonce()));
        fs::create_dir(&root).unwrap();
        let config = StorageConfig {
            cache_directory: display_path(&root),
            download_directory: display_path(&root),
        };
        Self { root, config }
    }

    // 只观察本次测试进程写入的下载临时文件。
    fn has_staged_file(&self) -> bool {
        let Ok(entries) = fs::read_dir(self.root.join(DOWNLOAD_FOLDER)) else {
            return false;
        };
        entries.filter_map(Result::ok).any(|entry| {
            entry
                .path()
                .extension()
                .is_some_and(|format| format == "part")
                && entry.file_type().is_ok_and(|kind| kind.is_file())
        })
    }
}

impl Drop for DownloadFixture {
    // 清理独占测试目录内由用例创建的普通文件。
    fn drop(&mut self) {
        let records = self.root.join(DOWNLOAD_FOLDER);
        for root in [&records, &self.root] {
            if let Ok(entries) = fs::read_dir(root) {
                for entry in entries.filter_map(Result::ok) {
                    if entry.file_type().is_ok_and(|kind| kind.is_file()) {
                        let _ = fs::remove_file(entry.path());
                    }
                }
            }
            let _ = fs::remove_dir(root);
        }
    }
}

const TEST_SECRET: &str = " 测试口令 ";
const AUDIO_REQUEST: &str = "GET /api/v1/downloads/netease/tracks/123/audio?quality=exhigh";

// 只用本机随机端口，测试授权请求和真实流式音频传输。
fn local_service(serve: impl FnOnce(TcpListener) + Send + 'static) -> (String, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    (origin, std::thread::spawn(move || serve(listener)))
}

// 验证请求路径、缓存策略、口令以及 Bearer 凭据不会出现在错误的请求中。
fn receive(listener: &TcpListener, endpoint: &str) -> TcpStream {
    let (connection, _) = listener.accept().unwrap();
    connection
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut request = BufReader::new(&connection);
    let mut first = String::new();
    request.read_line(&mut first).unwrap();
    assert_eq!(first, format!("{endpoint} HTTP/1.1\r\n"));
    let mut line = String::new();
    let mut headers = std::collections::HashMap::new();
    loop {
        line.clear();
        assert_ne!(request.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
        let (key, value) = line.trim().split_once(": ").unwrap();
        headers.insert(key.to_ascii_lowercase(), value.to_owned());
    }
    assert_eq!(headers["cache-control"], "no-store");
    if endpoint.ends_with("/unlock") {
        assert!(!headers.contains_key("authorization"));
        let mut body = vec![0; headers["content-length"].parse().unwrap()];
        request.read_exact(&mut body).unwrap();
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
            serde_json::json!({"passphrase": TEST_SECRET})
        );
    } else {
        assert_eq!(
            headers["authorization"],
            format!("Bearer {}", "a".repeat(43))
        );
    }
    connection
}

// 服务端错误正文故意包含测试数据，检查前端只会得到安全提示。
fn respond(mut socket: TcpStream, status: u16, body: &str) {
    write!(socket,
        "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ).unwrap();
}

// 只向正确的解锁请求发放短期模拟授权。
fn accept_unlock(listener: &TcpListener) {
    let socket = receive(listener, "POST /api/v1/downloads/unlock");
    issue_grant(socket);
}

// 允许测试在口令已送达但授权尚未返回时触发锁定操作。
fn issue_grant(socket: TcpStream) {
    respond(
        socket,
        200,
        &serde_json::json!({
            "token": "a".repeat(43),
            "expiresAt": timestamp() / 1000 + 3600
        })
        .to_string(),
    );
}

// 构造与主窗口一致的下载参数，不接收可替换授权目标的 URL。
fn track() -> DownloadInput {
    DownloadInput {
        platform: "netease".into(),
        id: "123".into(),
        title: "fixture".into(),
        artist: "fixture".into(),
        album: "fixture".into(),
        quality: Some("exhigh".into()),
    }
}

// 测试服务提供完整或停在半途的音频传输。
fn server(length: Option<usize>, finish: Option<Receiver<()>>) -> (String, JoinHandle<()>) {
    local_service(move |listener| {
        accept_unlock(&listener);
        let mut audio = receive(&listener, AUDIO_REQUEST);
        write!(
            audio,
            "HTTP/1.1 200 OK\r\nContent-Type: audio/flac\r\nX-Mirai-Playback-Status: preview\r\nX-Mirai-Quality: standard\r\nCache-Control: no-store\r\nConnection: close\r\n"
        )
        .unwrap();
        if let Some(length) = length {
            write!(audio, "Content-Length: {length}\r\n").unwrap();
        }
        audio.write_all(b"\r\n").unwrap();
        let mut bytes = vec![0; 2048];
        bytes[..4].copy_from_slice(b"fLaC");
        audio.write_all(&bytes).unwrap();
        if let Some(finish) = finish {
            // 在用例确认下载取消前保持连接开启，期间不发送剩余字节。
            let _ = finish.recv_timeout(Duration::from_secs(15));
        }
    })
}

#[tokio::test]
// 完整传输应发布音频、保留实际试听权限，并报告真实或未知的总字节数。
async fn received_bytes_match_completed_file_with_known_or_unknown_length() {
    for expected in [Some(2048), None] {
        let fixture = DownloadFixture::new();
        let (origin, service) = server(expected, None);
        let state = StorageState::default();
        let authorization_events = Mutex::new(vec![]);
        let access = Access::mock(&origin, &state, &authorization_events);
        access.unlock(TEST_SECRET.into()).await.unwrap();
        let job = DownloadJob::new(None);
        let events = RefCell::new(Vec::new());
        let record = tokio::time::timeout(
            Duration::from_secs(10),
            fetch_download(
                &access,
                &fixture.config,
                track(),
                &job,
                |received, total| {
                    events.borrow_mut().push((received, total));
                },
            ),
        )
        .await
        .unwrap()
        .unwrap();
        service.join().unwrap();
        assert_eq!(
            events.borrow().last().copied(),
            Some((2048, expected.map(|size| size as u64)))
        );
        assert_eq!(record.status, "preview");
        assert_eq!(*authorization_events.lock().unwrap(), [true]);
        assert_eq!(record.quality.as_deref(), Some("standard"));
        assert!(
            !serde_json::to_string(&record)
                .unwrap()
                .contains(&"a".repeat(43))
        );
        assert_eq!(record.bytes, 2048);
        assert!(!job.cancel());
        assert_eq!(downloads_for(&fixture.config).unwrap().len(), 1);
        assert!(!fixture.has_staged_file());
    }
}

#[tokio::test]
// 下载等候剩余字节时取消应唤醒网络等待并删除本次暂存文件。
async fn stalled_body_cancellation_cannot_publish_audio_or_metadata() {
    let fixture = DownloadFixture::new();
    let (finish, signal) = mpsc::channel();
    let (origin, service) = server(Some(4096), Some(signal));
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let job = DownloadJob::new(Some("test-job".into()));
    let received = Cell::new(0);
    let cancel = async {
        while received.get() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert!(fixture.has_staged_file());
        assert!(job.cancel());
        assert!(!job.cancel());
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(
            fetch_download(&access, &fixture.config, track(), &job, |bytes, _| received
                .set(bytes)),
            cancel
        )
    })
    .await
    .unwrap();
    finish.send(()).unwrap();
    service.join().unwrap();
    assert_eq!(result.err().as_deref(), Some(DOWNLOAD_CANCELLED_MESSAGE));
    assert!(downloads_for(&fixture.config).unwrap().is_empty());
    assert_eq!(
        fs::read_dir(fixture.root.join(DOWNLOAD_FOLDER))
            .unwrap()
            .count(),
        1
    );
    assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 1);
}

#[test]
// 提交与取消只能有一个先发生，避免接受取消后发布音频。
fn publish_and_cancel_boundary_is_exclusive() {
    let job = DownloadJob::new(None);
    assert!(job.close().is_ok());
    assert!(!job.cancel());
    let job = DownloadJob::new(None);
    assert!(job.cancel());
    assert_eq!(
        job.close().err().as_deref(),
        Some(DOWNLOAD_CANCELLED_MESSAGE)
    );
}

#[tokio::test]
// 状态探测只读，主动锁定后无法再启动下载，也不再向服务端发送授权。
async fn access_is_checked_and_revoked_without_rebroadcasting_on_status() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        respond(
            receive(&listener, "GET /api/v1/downloads/status"),
            200,
            &serde_json::json!({ "expiresAt": timestamp() / 1000 + 3600 }).to_string(),
        );
        respond(receive(&listener, "POST /api/v1/downloads/lock"), 204, "");
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    assert!(!access.status().await.unwrap());
    assert!(
        access
            .audio(&track(), &DownloadJob::new(None))
            .await
            .is_err()
    );
    assert!(access.unlock(" \t ".into()).await.is_err());
    assert!(access.unlock("字".repeat(342)).await.is_err());
    access.unlock(TEST_SECRET.into()).await.unwrap();
    assert!(access.status().await.unwrap());
    let job = Arc::new(DownloadJob::new(None));
    *state.downloading.lock().unwrap() = Some(job.clone());
    access.lock().await.unwrap();
    assert_eq!(job.close().unwrap_err(), DOWNLOAD_CANCELLED_MESSAGE);
    assert!(!access.status().await.unwrap());
    assert!(
        access
            .audio(&track(), &DownloadJob::new(None))
            .await
            .is_err()
    );
    assert_eq!(*events.lock().unwrap(), [true, false]);
    service.join().unwrap();
}

#[tokio::test]
// 拒绝和限流只提供安全提示，不接收格式错误、到期或超限的授权。
async fn invalid_grants_and_server_errors_never_unlock() {
    let (origin, service) = local_service(|listener| {
        for (code, body) in [
            (401, TEST_SECRET.to_owned()),
            (429, TEST_SECRET.to_owned()),
            (
                200,
                serde_json::json!({ "token":"a".repeat(43), "expiresAt": 0 }).to_string(),
            ),
            (
                200,
                serde_json::json!({ "token":"!".repeat(43), "expiresAt": timestamp()/1000+60 })
                    .to_string(),
            ),
            (200, "x".repeat(4097)),
        ] {
            respond(
                receive(&listener, "POST /api/v1/downloads/unlock"),
                code,
                &body,
            );
        }
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    for message in ["不正确", "频繁", "无效", "无效", "无效"] {
        let error = access.unlock(TEST_SECRET.into()).await.unwrap_err();
        assert!(error.contains(message));
        assert!(!error.contains(TEST_SECRET));
        assert!(!access.status().await.unwrap());
    }
    assert!(events.lock().unwrap().is_empty());
    service.join().unwrap();
}

#[tokio::test]
// 下载接口拒绝时不回落匿名接口，授权失效应清除令牌而限流和资源错误保留授权。
async fn audio_refusals_do_not_fall_back_or_write_files() {
    for code in [401, 403, 404, 429, 502] {
        let (origin, service) = local_service(move |listener| {
            accept_unlock(&listener);
            respond(receive(&listener, AUDIO_REQUEST), code, TEST_SECRET);
        });
        let fixture = DownloadFixture::new();
        let state = StorageState::default();
        let events = Mutex::new(vec![]);
        let access = Access::mock(&origin, &state, &events);
        access.unlock(TEST_SECRET.into()).await.unwrap();
        let job = Arc::new(DownloadJob::new(None));
        *state.downloading.lock().unwrap() = Some(job.clone());
        let error = fetch_download(&access, &fixture.config, track(), &job, |_, _| {})
            .await
            .err()
            .unwrap();
        assert!(!error.contains(TEST_SECRET));
        assert_eq!(fs::read_dir(&fixture.root).unwrap().count(), 0);
        let revoked = matches!(code, 401 | 403);
        assert_eq!(access.require_grant().is_err(), revoked);
        assert_eq!(events.lock().unwrap().len(), if revoked { 2 } else { 1 });
        if code == 429 {
            assert!(error.contains("频繁"));
        }
        service.join().unwrap();
    }
}

#[tokio::test]
// 服务端拒绝或已过期的状态响应需要通知两扇窗口并撤销本机授权。
async fn revoked_status_notifies_once() {
    for code in [200, 401, 403] {
        let (origin, service) = local_service(move |listener| {
            accept_unlock(&listener);
            respond(
                receive(&listener, "GET /api/v1/downloads/status"),
                code,
                r#"{"expiresAt":1}"#,
            );
        });
        let state = StorageState::default();
        let events = Mutex::new(vec![]);
        let access = Access::mock(&origin, &state, &events);
        access.unlock(TEST_SECRET.into()).await.unwrap();
        assert!(!access.status().await.unwrap());
        assert!(!access.status().await.unwrap());
        assert_eq!(*events.lock().unwrap(), [true, false]);
        service.join().unwrap();
    }
}

#[tokio::test]
// 已锁定后才收到的旧解锁令牌必须撤销，绝不能让窗口重新显示下载操作。
async fn delayed_unlock_cannot_reopen_after_lock() {
    let (started, request) = tokio::sync::oneshot::channel();
    let (resume, signal) = mpsc::channel();
    let (origin, service) = local_service(move |listener| {
        let pending = receive(&listener, "POST /api/v1/downloads/unlock");
        started.send(()).unwrap();
        signal.recv_timeout(Duration::from_secs(10)).unwrap();
        issue_grant(pending);
        respond(receive(&listener, "POST /api/v1/downloads/lock"), 204, "");
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    let lock = async {
        request.await.unwrap();
        access.lock().await.unwrap();
        resume.send(()).unwrap();
    };
    let (result, ()) = tokio::join!(access.unlock(TEST_SECRET.into()), lock);
    assert!(result.is_err());
    assert!(!access.status().await.unwrap());
    assert_eq!(*events.lock().unwrap(), [false]);
    service.join().unwrap();
}

#[tokio::test]
// 服务端撤销暂时失败时也必须立即中止在途下载，不能留下部分文件或旧凭据。
async fn locking_interrupts_an_active_download_even_when_revoke_fails() {
    let (resume, signal) = mpsc::channel();
    let (origin, service) = local_service(move |listener| {
        accept_unlock(&listener);
        let mut audio = receive(&listener, AUDIO_REQUEST);
        write!(audio, "HTTP/1.1 200 OK\r\nContent-Length: 4096\r\nContent-Type: audio/flac\r\nX-Mirai-Playback-Status: full\r\n\r\n").unwrap();
        audio.write_all(b"fLaC").unwrap();
        respond(
            receive(&listener, "POST /api/v1/downloads/lock"),
            503,
            TEST_SECRET,
        );
        let _ = signal.recv_timeout(Duration::from_secs(10));
    });
    let fixture = DownloadFixture::new();
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let job = Arc::new(DownloadJob::new(None));
    *state.downloading.lock().unwrap() = Some(job.clone());
    let receiving = tokio::sync::Notify::new();
    let lock = async {
        receiving.notified().await;
        let error = access.lock().await.unwrap_err();
        assert!(error.contains("本机锁定"));
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            fetch_download(&access, &fixture.config, track(), &job, |bytes, _| {
                if bytes > 0 {
                    receiving.notify_one();
                }
            }),
            lock
        )
    })
    .await
    .unwrap();
    resume.send(()).unwrap();
    service.join().unwrap();
    assert_eq!(result.err().as_deref(), Some(DOWNLOAD_CANCELLED_MESSAGE));
    assert!(!access.status().await.unwrap());
    assert!(!fixture.has_staged_file());
    assert!(downloads_for(&fixture.config).unwrap().is_empty());
    assert_eq!(*events.lock().unwrap(), [true, false]);
}

#[test]
// 旧版或恶意 WebView 不能通过附加参数选择授权目标。
fn download_rejects_renderer_backend() {
    let input = serde_json::json!({
        "platform":"netease","id":"123","title":"fixture","artist":"","album":"",
        "apiBaseUrl":"https://example.invalid/api/v1"
    });
    assert!(serde_json::from_value::<DownloadInput>(input).is_err());
}
