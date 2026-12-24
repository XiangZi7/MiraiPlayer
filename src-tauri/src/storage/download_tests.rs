use super::download_access::{Access, QualityInput};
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
const QUALITY_REQUEST: &str = "GET /api/v1/downloads/netease/tracks/123/qualities";

// 非超时错误不得触发第二次请求，也不得发出重试进度。
fn no_retry(_: u8) {
    panic!("不应重试此请求");
}

// 只用本机随机端口，测试授权请求和真实流式音频传输。
fn local_service(serve: impl FnOnce(TcpListener) + Send + 'static) -> (String, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    (origin, std::thread::spawn(move || serve(listener)))
}

// 普通下载请求、解锁、锁定和状态检查都不能带上网易云的播放会话。
fn receive(listener: &TcpListener, endpoint: &str) -> TcpStream {
    receive_with_playback(listener, endpoint, None)
}

// 验证请求路径、缓存策略以及两种独立凭据，不输出播放会话内容。
fn receive_with_playback(
    listener: &TcpListener,
    endpoint: &str,
    playback: Option<&str>,
) -> TcpStream {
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
    assert!(headers.get("x-mirai-playback-token").map(String::as_str) == playback);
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
        cover_url: None,
        quality: Some("exhigh".into()),
        playback: None,
    }
}

// 模拟主窗口发来的最小查询参数，可选的播放身份仅绑定本次回环服务。
fn quality_input(origin: Option<&str>) -> QualityInput {
    serde_json::from_value(serde_json::json!({
        "platform":"netease", "id":"123",
        "playback": origin.map(|origin| serde_json::json!({
            "server":format!("{origin}/api/v1"), "token":"b".repeat(43)
        }))
    }))
    .unwrap()
}

// 读取账户音质不能传出多余字段，不得借用上一首歌的令牌或占用下载槽位。
#[tokio::test]
async fn quality_lookup_is_bound_to_the_track_grant_and_playback_session() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        respond(
            receive_with_playback(&listener, QUALITY_REQUEST, Some(&"b".repeat(43))),
            200,
            r#"{"qualities":[{"quality":"higher","sizeBytes":2000,"bitrateKbps":192,"url":"private"},{"quality":"standard"}],"token":"private"}"#,
        );
        respond(
            receive(&listener, QUALITY_REQUEST),
            200,
            r#"{"qualities":[]}"#,
        );
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    let anonymous = quality_input(None);
    assert!(access.qualities(&anonymous).await.is_err());
    access.unlock(TEST_SECRET.into()).await.unwrap();
    for (platform, id) in [
        ("kuwo", "123"),
        ("netease", "0"),
        ("netease", "01"),
        ("netease", "1/audio"),
        ("netease", "123456789012345678901"),
    ] {
        let input =
            serde_json::from_value(serde_json::json!({"platform":platform,"id":id})).unwrap();
        assert!(access.qualities(&input).await.is_err());
    }
    let foreign = quality_input(Some("https://example.invalid"));
    assert!(access.qualities(&foreign).await.is_err());
    let result = access
        .qualities(&quality_input(Some(&origin)))
        .await
        .unwrap();
    assert_eq!(
        serde_json::to_value(result).unwrap(),
        serde_json::json!({
            "qualities":[
                {"quality":"higher","sizeBytes":2000,"bitrateKbps":192},
                {"quality":"standard","sizeBytes":null,"bitrateKbps":null}
            ]
        })
    );
    let empty = access.qualities(&anonymous).await.unwrap();
    assert_eq!(
        serde_json::to_value(empty).unwrap(),
        serde_json::json!({"qualities":[]})
    );
    assert!(state.downloading.lock().unwrap().is_none());
    service.join().unwrap();
}

// 仅缺少路由的旧服务可回退，明确的曲目错误和权限拒绝必须中止查询。
#[tokio::test]
async fn quality_lookup_distinguishes_missing_route_and_denial() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        for (status, body) in [
            (404, r#"{"detail":"Not Found"}"#),
            (405, r#"{"detail":"Method Not Allowed"}"#),
            (404, r#"{"detail":{"code":"not_found"}}"#),
            (
                409,
                r#"{"detail":{"code":"download_license_denied","platformCode":-120,"message":"private"}}"#,
            ),
            (409, r#"{"detail":{"code":"download_playback_expired"}}"#),
            (403, "{}"),
        ] {
            respond(receive(&listener, QUALITY_REQUEST), status, body);
        }
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    let input = quality_input(None);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    for _ in 0..2 {
        assert!(access.qualities(&input).await.unwrap().is_none());
    }
    for message in [
        "未找到下载资源",
        "网易云返回码 -120",
        "网易云播放会话已过期",
    ] {
        let error = access.qualities(&input).await.unwrap_err();
        assert!(error.contains(message) && !error.contains("private"));
        assert!(access.require_grant().is_ok());
    }
    assert!(
        access
            .qualities(&input)
            .await
            .unwrap_err()
            .contains("HTTP 403")
    );
    assert!(access.require_grant().is_err());
    assert_eq!(*events.lock().unwrap(), [true, false]);
    service.join().unwrap();
}

// 不显示不可信档位、重复值、越界数字或超长响应中的数据。
#[tokio::test]
async fn quality_lookup_rejects_invalid_responses() {
    const INVALID: [&str; 4] = [
        r#"{"qualities":[{"quality":"private"}]}"#,
        r#"{"qualities":[{"quality":"higher"},{"quality":"higher"}]}"#,
        r#"{"qualities":[{"quality":"standard","sizeBytes":18446744073709551615}]}"#,
        r#"{"qualities":[{"quality":"lossless","bitrateKbps":-1}]}"#,
    ];
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        for body in INVALID {
            respond(receive(&listener, QUALITY_REQUEST), 200, body);
        }
        let oversized = serde_json::json!({"qualities":[], "extra":"x".repeat(4096)});
        respond(
            receive(&listener, QUALITY_REQUEST),
            200,
            &oversized.to_string(),
        );
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let input = quality_input(None);
    for _ in 0..=INVALID.len() {
        let error = access.qualities(&input).await.unwrap_err();
        assert!(error.contains("音质信息无效") && !error.contains("private"));
    }
    service.join().unwrap();
}

// 返回完整音频或仅发送头部，后者用于验证首个数据块的超时处理。
fn full_audio(socket: &mut TcpStream, send_body: bool) {
    socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2048\r\nContent-Type: audio/flac\r\nX-Mirai-Playback-Status: full\r\nConnection: close\r\n\r\n").unwrap();
    if send_body {
        let mut bytes = [0; 2048];
        bytes[..4].copy_from_slice(b"fLaC");
        socket.write_all(&bytes).unwrap();
    }
}

// 用本地静音文件验证从接收到发布的完整流程，缺图不阻断标签写入和离线回读。
#[tokio::test]
async fn tagged_download_records_published_size_and_keeps_transfer_progress() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        let mut socket = receive(&listener, AUDIO_REQUEST);
        let bytes = download_tags::silent_wav();
        write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nContent-Type: audio/wav\r\nX-Mirai-Playback-Status: preview\r\nConnection: close\r\n\r\n", bytes.len()).unwrap();
        socket.write_all(&bytes).unwrap();
    });
    let fixture = DownloadFixture::new();
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let mut input = track();
    input.album = "离线专辑".into();
    input.cover_url = Some("https://image.invalid/cover.jpg".into());
    let received = Cell::new(0);
    let record = fetch_download(
        &access,
        &fixture.config,
        input,
        &DownloadJob::new(None),
        |bytes, _, _| received.set(bytes),
    )
    .await
    .unwrap();
    service.join().unwrap();
    assert_eq!(received.get(), download_tags::silent_wav().len() as u64);
    assert!(record.bytes > received.get());
    assert_eq!(record.bytes, fs::metadata(&record.path).unwrap().len());
    let saved = downloads_for(&fixture.config).unwrap();
    assert_eq!(saved.len(), 1);
    assert_eq!(saved[0].bytes, record.bytes);
    assert_eq!(saved[0].album, "离线专辑");
    assert_eq!(saved[0].status, "preview");
    assert!(saved[0].cover_url.is_none());
    assert!(!fixture.has_staged_file());
}

// 模拟真实网关在音乐服务超时后直接返回 HTML，不能向前端暴露正文。
fn gateway_timeout(mut socket: TcpStream) {
    socket.write_all(b"HTTP/1.1 504 Gateway Timeout\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n<html>private</html>").unwrap();
}

#[tokio::test]
// HTML 网关超时与旧服务包装的音源超时都可恢复，重试保留原音质、两份授权和独立进度。
async fn retry_timeout_preserves_grant_and_progress_until_only_one_file_is_published() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        let token = "b".repeat(43);
        let next = || receive_with_playback(&listener, AUDIO_REQUEST, Some(&token));
        gateway_timeout(next());
        respond(
            next(),
            502,
            r#"{"detail":{"code":"download_media_status","upstreamStatus":504}}"#,
        );
        full_audio(&mut next(), true);
    });
    let fixture = DownloadFixture::new();
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let mut input = track();
    input.playback = Some(DownloadPlayback {
        server: format!("{origin}/api/v1"),
        token: "b".repeat(43),
    });
    let progress = RefCell::new(Vec::new());
    let result = fetch_download(
        &access,
        &fixture.config,
        input,
        &DownloadJob::new(None),
        |received_bytes, total_bytes, retry_attempt| {
            progress.borrow_mut().push(
                serde_json::to_value(DownloadProgress {
                    received_bytes,
                    total_bytes,
                    retry_attempt,
                })
                .unwrap(),
            );
        },
    )
    .await
    .unwrap();
    service.join().unwrap();
    let progress = progress.into_inner();
    assert_eq!(
        progress[0],
        serde_json::json!({"receivedBytes":0,"totalBytes":null,"retryAttempt":1})
    );
    assert_eq!(
        progress[1],
        serde_json::json!({"receivedBytes":0,"totalBytes":null,"retryAttempt":2})
    );
    assert!(
        progress[2..]
            .iter()
            .all(|event| event.get("retryAttempt").is_none())
    );
    assert_eq!(progress.last().unwrap()["receivedBytes"], 2048);
    assert_eq!(result.bytes, 2048);
    assert_eq!(downloads_for(&fixture.config).unwrap().len(), 1);
    assert!(!fixture.has_staged_file());
}

#[tokio::test]
// 响应头迟到和已返回 200 但没有首字节的请求都计入三次尝试，只有最后一份正文可写入。
async fn retry_timeouts_before_headers_and_first_audio_chunk() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        let _no_headers = receive(&listener, AUDIO_REQUEST);
        let mut no_data = receive(&listener, AUDIO_REQUEST);
        full_audio(&mut no_data, false);
        full_audio(&mut receive(&listener, AUDIO_REQUEST), true);
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let mut access = Access::mock(&origin, &state, &events);
    access.first_byte_timeout = Duration::from_millis(350);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let retries = RefCell::new(Vec::new());
    let fixture = DownloadFixture::new();
    let record = fetch_download(
        &access,
        &fixture.config,
        track(),
        &DownloadJob::new(None),
        |_, _, attempt| {
            if let Some(attempt) = attempt {
                assert!(!fixture.has_staged_file());
                retries.borrow_mut().push(attempt);
            }
        },
    )
    .await
    .unwrap();
    service.join().unwrap();
    assert_eq!(record.bytes, 2048);
    assert_eq!(retries.into_inner(), [1, 2]);
}

#[tokio::test]
// 第三次超时保留最终原因和次数，不允许第四次请求或写入失败记录。
async fn retry_exhaustion_keeps_last_gateway_and_upstream_status() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        respond(receive(&listener, AUDIO_REQUEST), 408, "{}");
        gateway_timeout(receive(&listener, AUDIO_REQUEST));
        respond(
            receive(&listener, AUDIO_REQUEST),
            504,
            r#"{"detail":{"code":"upstream_timeout","upstreamStatus":408}}"#,
        );
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let retries = RefCell::new(Vec::new());
    let error = access
        .audio(&track(), &DownloadJob::new(None), |attempt| {
            retries.borrow_mut().push(attempt)
        })
        .await
        .unwrap_err();
    service.join().unwrap();
    assert!(
        error.contains("超时")
            && error.contains("HTTP 504，音源 HTTP 408")
            && error.contains("重试 2 次")
    );
    assert_eq!(retries.into_inner(), [1, 2]);
    assert!(access.require_grant().is_ok());
}

#[tokio::test]
// 退避期间取消立即释放任务，不再发起第二个下载请求。
async fn retry_backoff_can_be_cancelled() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        gateway_timeout(receive(&listener, AUDIO_REQUEST));
        respond(receive(&listener, "POST /api/v1/downloads/lock"), 204, "");
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let job = DownloadJob::new(None);
    let error = access
        .audio(&track(), &job, |attempt| {
            assert_eq!(attempt, 1);
            assert!(job.cancel());
        })
        .await
        .unwrap_err();
    assert_eq!(error, DOWNLOAD_CANCELLED_MESSAGE);
    access.lock().await.unwrap();
    service.join().unwrap();
}

#[tokio::test]
// 旧任务即使错过取消信号，也不能借用换发的授权继续重试。
async fn retry_requires_the_same_grant_after_backoff() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        gateway_timeout(receive(&listener, AUDIO_REQUEST));
        accept_unlock(&listener);
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let retry = tokio::sync::Notify::new();
    let renew = async {
        retry.notified().await;
        access.unlock(TEST_SECRET.into()).await.unwrap();
    };
    let input = track();
    let job = DownloadJob::new(None);
    let (result, ()) = tokio::join!(access.audio(&input, &job, |_| retry.notify_one()), renew);
    service.join().unwrap();
    assert!(result.unwrap_err().contains("下载权限已失效"));
    assert!(access.require_grant().is_ok());
}

#[tokio::test]
// 两份凭据只在同一服务的下载请求中同时出现；重定向不携带凭据，也不写入记录。
async fn account_download_scopes_playback_to_one_request_and_refuses_redirects() {
    let (origin, service) = local_service(|listener| {
        accept_unlock(&listener);
        let token = "b".repeat(43);
        let mut redirect = receive_with_playback(&listener, AUDIO_REQUEST, Some(&token));
        redirect.write_all(b"HTTP/1.1 302 Found\r\nLocation: /elsewhere\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        full_audio(
            &mut receive_with_playback(&listener, AUDIO_REQUEST, Some(&token)),
            true,
        );
        respond(receive(&listener, AUDIO_REQUEST), 404, "{}");
        respond(receive(&listener, "POST /api/v1/downloads/lock"), 204, "");
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    let fixture = DownloadFixture::new();
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let token = "b".repeat(43);
    let input: DownloadInput = serde_json::from_value(serde_json::json!({
        "platform":"netease","id":"123","title":"fixture","artist":"","album":"","quality":"exhigh",
        "playback": { "server": format!("{origin}/api/v1/"), "token": token }
    }))
    .unwrap();
    let error = access
        .audio(&input, &DownloadJob::new(None), no_retry)
        .await
        .unwrap_err();
    assert!(error.contains("HTTP 302") && !error.contains(&token));
    let record = fetch_download(
        &access,
        &fixture.config,
        input,
        &DownloadJob::new(None),
        |_, _, retry| assert!(retry.is_none()),
    )
    .await
    .unwrap();
    assert_eq!(record.status, "full");
    let saved = serde_json::to_string(&downloads_for(&fixture.config).unwrap()).unwrap();
    assert!(!saved.contains(&token) && !saved.contains(&origin));
    let error = access
        .audio(&track(), &DownloadJob::new(None), no_retry)
        .await
        .unwrap_err();
    assert!(error.contains("HTTP 404"));
    access.lock().await.unwrap();
    service.join().unwrap();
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
                |received, total, _| {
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
            fetch_download(&access, &fixture.config, track(), &job, |bytes, _, _| {
                received.set(bytes)
            }),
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
            .audio(&track(), &DownloadJob::new(None), no_retry)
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
            .audio(&track(), &DownloadJob::new(None), no_retry)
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
        let error = fetch_download(&access, &fixture.config, track(), &job, |_, _, retry| {
            assert!(retry.is_none())
        })
        .await
        .err()
        .unwrap();
        assert!(error.contains(&format!("HTTP {code}")));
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
// 区分平台会话、音源策略和传输错误；即便音源返回 403，也不能撤销独立下载授权。
async fn audio_errors_explain_known_causes_without_disclosing_server_text() {
    let cases = [
        (400, "download_unsupported", "不支持下载"),
        (404, "download_no_source", "可下载音源"),
        (409, "download_account_required", "扫码登录网易云"),
        (409, "download_license_denied", "检查下载权益或切换音质"),
        (409, "download_quality_denied", "允许下载的音质"),
        (409, "download_preview_only", "仅提供试听"),
        (
            409,
            "download_permission_unverified",
            "无法确认该曲的下载权限",
        ),
        (502, "download_source_mismatch", "曲目不匹配"),
        (502, "download_media_host", "不受信任"),
        (502, "download_media_redirect", "跳转"),
        (502, "download_media_network", "无法连接音源"),
        (502, "download_media_status", "音源 HTTP 403"),
        (502, "download_media_type", "不是音频"),
        (502, "download_media_partial", "部分音频"),
        (502, "download_media_encoding", "传输编码"),
        (502, "download_media_no_store", "禁止保存"),
        (409, "download_playback_expired", "重新登录网易云"),
        (429, "upstream_rate_limited", "音乐平台请求过于频繁"),
        (502, "upstream_error", "音乐平台返回错误"),
        (503, "download_store_unavailable", "授权存储"),
        (404, "not_found", "未找到下载资源"),
    ];
    let (origin, service) = local_service(move |listener| {
        accept_unlock(&listener);
        for (status, code, _) in cases {
            let body = serde_json::json!({
                "detail": {
                    "code": code,
                    "upstreamStatus": 403,
                    "platformCode": -120,
                    "message": TEST_SECRET,
                    "url": "https://example.invalid/private",
                    "authorization": "Bearer secret"
                }
            });
            respond(receive(&listener, AUDIO_REQUEST), status, &body.to_string());
        }
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    for (status, code, expected) in cases {
        let error = access
            .audio(&track(), &DownloadJob::new(None), no_retry)
            .await
            .unwrap_err();
        assert!(error.contains(expected), "{code}: {error}");
        assert!(error.contains(&format!("HTTP {status}")));
        assert_eq!(error.contains("音源 HTTP"), code == "download_media_status");
        assert_eq!(
            error.contains("HTTP 409，网易云返回码 -120"),
            matches!(
                code,
                "download_account_required" | "download_license_denied"
            )
        );
        for secret in [TEST_SECRET, "example.invalid", "Bearer", "secret", code] {
            assert!(!error.contains(secret));
        }
    }
    service.join().unwrap();
    assert!(access.require_grant().is_ok());
    assert_eq!(*events.lock().unwrap(), [true]);
}

#[tokio::test]
// 无法识别的错误和超限 JSON 只按 HTTP 状态解释，不猜测上游拒绝原因或回显输入。
async fn malformed_or_oversized_audio_errors_use_safe_status_fallbacks() {
    let cases = [
        (404, r#"{"detail":"Not Found"}"#, "未找到下载资源"),
        (422, r#"{"detail":[{"input":"secret"}]}"#, "参数无效"),
        (
            500,
            r#"{"detail":{"code":"https://example.invalid/secret"}}"#,
            "内部出错",
        ),
        (
            502,
            r#"{"detail":{"code":"unrecognized","message":"secret"}}"#,
            "网关返回错误",
        ),
        (503, "<html>secret</html>", "暂不可用"),
        (
            409,
            r#"{"detail":{"code":"download_license_denied","platformCode":-1000000}}"#,
            "下载权益",
        ),
        (
            409,
            r#"{"detail":{"code":"download_account_required","platformCode":"secret"}}"#,
            "扫码登录网易云",
        ),
        (
            502,
            r#"{"detail":{"code":"download_media_status","upstreamStatus":9999}}"#,
            "音源未返回",
        ),
        (
            502,
            r#"{"detail":{"code":"download_media_status","upstreamStatus":"secret"}}"#,
            "音源未返回",
        ),
        (502, "oversized", "网关返回错误"),
    ];
    let (origin, service) = local_service(move |listener| {
        accept_unlock(&listener);
        for (status, body, _) in cases {
            let socket = receive(&listener, AUDIO_REQUEST);
            if body == "oversized" {
                let oversized = serde_json::json!({
                    "detail": { "code": "download_media_no_store", "message": "x".repeat(4096) }
                });
                respond(socket, status, &oversized.to_string());
            } else {
                respond(socket, status, body);
            }
        }
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    for (status, _, expected) in cases {
        let error = access
            .audio(&track(), &DownloadJob::new(None), no_retry)
            .await
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
        assert!(error.ends_with(&format!("（HTTP {status}）")));
        for secret in [
            "secret",
            "example.invalid",
            "unrecognized",
            "9999",
            "禁止保存",
        ] {
            assert!(!error.contains(secret));
        }
    }
    service.join().unwrap();
}

#[tokio::test]
// 错误正文迟迟不结束时仍可立即取消，取消结果优先于网关错误提示。
async fn cancelling_while_reading_audio_error_stops_the_wait() {
    let (started, receiving) = tokio::sync::oneshot::channel();
    let (finish, signal) = mpsc::channel();
    let (origin, service) = local_service(move |listener| {
        accept_unlock(&listener);
        let mut socket = receive(&listener, AUDIO_REQUEST);
        socket.write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{").unwrap();
        started.send(()).unwrap();
        let _ = signal.recv_timeout(Duration::from_secs(5));
    });
    let state = StorageState::default();
    let events = Mutex::new(vec![]);
    let access = Access::mock(&origin, &state, &events);
    access.unlock(TEST_SECRET.into()).await.unwrap();
    let job = DownloadJob::new(None);
    let cancel = async {
        receiving.await.unwrap();
        tokio::time::sleep(Duration::from_millis(25)).await;
        assert!(job.cancel());
    };
    let input = track();
    let (result, ()) = tokio::time::timeout(Duration::from_secs(1), async {
        tokio::join!(access.audio(&input, &job, no_retry), cancel)
    })
    .await
    .unwrap();
    finish.send(()).unwrap();
    service.join().unwrap();
    assert_eq!(result.unwrap_err(), DOWNLOAD_CANCELLED_MESSAGE);
    assert!(access.require_grant().is_ok());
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
            fetch_download(&access, &fixture.config, track(), &job, |bytes, _, _| {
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
