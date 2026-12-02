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

// 读取一份测试 HTTP 请求，用真实 socket 验证下载等待与取消。
fn receive(listener: &TcpListener, endpoint: &str) -> TcpStream {
    let (connection, _) = listener.accept().unwrap();
    connection
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    let mut request = BufReader::new(&connection);
    let mut first = String::new();
    request.read_line(&mut first).unwrap();
    assert!(
        first.starts_with(&format!("GET /api/v1/netease/tracks/123/{endpoint} ")),
        "{first}"
    );
    let mut line = String::new();
    loop {
        line.clear();
        assert_ne!(request.read_line(&mut line).unwrap(), 0);
        if line == "\r\n" {
            break;
        }
    }
    connection
}

// 测试服务提供完整或停在半途的音频传输。
fn server(length: Option<usize>, finish: Option<Receiver<()>>) -> (DownloadInput, JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let api_base_url = format!("http://{}/api/v1", listener.local_addr().unwrap());
    let worker = std::thread::spawn(move || {
        let mut permission = receive(&listener, "playback");
        let body = br#"{"status":"preview","url":"https://example.invalid/audio"}"#;
        write!(permission,
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        ).unwrap();
        permission.write_all(body).unwrap();
        drop(permission);

        let mut audio = receive(&listener, "audio");
        write!(
            audio,
            "HTTP/1.1 200 OK\r\nContent-Type: audio/flac\r\nConnection: close\r\n"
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
    });
    (
        DownloadInput {
            api_base_url,
            platform: "netease".into(),
            id: "123".into(),
            title: "fixture".into(),
            artist: "fixture".into(),
            album: "fixture".into(),
            quality: None,
        },
        worker,
    )
}

#[tokio::test]
// 完整传输应发布音频、保留实际试听权限，并报告真实或未知的总字节数。
async fn received_bytes_match_completed_file_with_known_or_unknown_length() {
    for expected in [Some(2048), None] {
        let fixture = DownloadFixture::new();
        let (input, service) = server(expected, None);
        let job = DownloadJob::new(None);
        let events = RefCell::new(Vec::new());
        let record = tokio::time::timeout(
            Duration::from_secs(10),
            fetch_download(&fixture.config, input, &job, |received, total| {
                events.borrow_mut().push((received, total));
            }),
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
    let (input, service) = server(Some(4096), Some(signal));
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
            fetch_download(&fixture.config, input, &job, |bytes, _| received.set(bytes)),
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
