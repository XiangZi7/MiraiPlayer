//! 网易云账号音源只在当前主窗口的内存中预读，不落盘、不向媒体元素暴露签名。
mod upstream;

use std::{
    collections::VecDeque,
    sync::{Mutex, OnceLock},
    time::Duration,
};

use reqwest::{Client, Url, redirect::Policy};
use tauri::{
    Manager, State, UriSchemeContext, UriSchemeResponder, WebviewWindow, Wry,
    async_runtime::{self, JoinHandle},
    http::{Method, Request, Response, StatusCode, header},
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    time::timeout,
};

use super::playback_cache::{
    audio_mime, byte_range, empty_response, media_response, official_media_url,
};
use upstream::{Failure, Metadata};

const KIB: u64 = 1024;
const MIB: u64 = 1024 * KIB;
const MAX_PACKET: u64 = 512 * KIB;
const HISTORY: u64 = MIB;
// 连续三次无数据和两次退避共 7.8 秒，留在播放器的断流恢复预算内。
const READ_TIMEOUT: Duration = Duration::from_millis(2500);
const JOB_TIMEOUT: Duration = Duration::from_secs(9);
const IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);

type Reply = Response<Vec<u8>>;

struct ReadJob {
    request: Request<Vec<u8>>,
    reply: oneshot::Sender<Reply>,
}

struct Session {
    ticket: String,
    jobs: mpsc::Sender<ReadJob>,
    cursor: watch::Sender<u64>,
    task: JoinHandle<()>,
}

impl Drop for Session {
    // 关闭或换歌立即中止读流及等待中的请求，释放连接、内存和签名。
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Default)]
pub(crate) struct Streams(Mutex<Option<Session>>);

impl Streams {
    // 只认当前曲目的随机票据，旧的异步关闭不能撤销新曲。
    fn close(&self, ticket: &str) {
        if let Ok(mut active) = self.0.lock()
            && active
                .as_ref()
                .is_some_and(|stream| stream.ticket == ticket)
        {
            active.take();
        }
    }

    // 在锁内仅复制有界通道，不阻塞窗口线程或持锁等待网络。
    fn sender(&self, ticket: &str) -> Option<(mpsc::Sender<ReadJob>, watch::Sender<u64>)> {
        let active = self.0.lock().ok()?;
        let stream = active.as_ref()?;
        (stream.ticket == ticket).then(|| (stream.jobs.clone(), stream.cursor.clone()))
    }
}

// 仅允许官方 HTTPS 音源。隔离原生回归的调试包只能使用编译时指定的本机测试服务。
fn media_url(value: &str, _identifier: &str) -> Option<Url> {
    if value.len() > 8192 {
        return None;
    }
    #[cfg(debug_assertions)]
    if _identifier.starts_with("com.admin.miraiplayer.qa.") {
        let url = Url::parse(value).ok()?;
        if url.scheme() == "http"
            && url.host_str() == Some("127.0.0.1")
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.origin().ascii_serialization() == super::playback_cache::configured_backend()
        {
            return Some(url);
        }
    }
    official_media_url(value, "netease")
}

// 主窗口已通过播放 API 取得当次许可；这里只接收受限媒体地址，不接收账号凭据。
#[tauri::command]
pub(crate) fn open_netease_stream(
    window: WebviewWindow,
    streams: State<'_, Streams>,
    url: String,
    bitrate_kbps: Option<u32>,
) -> Option<String> {
    if window.label() != "main" {
        return None;
    }
    let url = media_url(&url, &window.app_handle().config().identifier)?;
    let mut random = [0; 16];
    getrandom::fill(&mut random).ok()?;
    let ticket = format!("{:032x}", u128::from_be_bytes(random));
    let (jobs, receiver) = mpsc::channel(6);
    let task = async_runtime::spawn(async move {
        if let Some(client) = media_client() {
            Stream::new(client, url, bitrate_kbps).run(receiver).await;
        }
    });
    *streams.0.lock().ok()? = Some(Session {
        ticket: ticket.clone(),
        jobs,
        cursor: watch::channel(0).0,
        task,
    });
    Some(ticket)
}

// 只有主窗口可以撤销自己持有的流。
#[tauri::command]
pub(crate) fn close_netease_stream(
    window: WebviewWindow,
    streams: State<'_, Streams>,
    ticket: String,
) {
    if window.label() == "main" {
        streams.close(&ticket);
    }
}

// 音频连接独立复用，禁止跟随重定向；错误和签名均不写入日志。
fn media_client() -> Option<Client> {
    static CLIENT: OnceLock<Option<Client>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            Client::builder()
                .redirect(Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(READ_TIMEOUT)
                .build()
                .ok()
        })
        .clone()
}

// 只有媒体元素连续读的开放区间才代表当前读点，显式小段探测或 HEAD 不抢占正在读的流。
fn open_offset(request: &Request<Vec<u8>>) -> Option<u64> {
    if request.method() != Method::GET {
        return None;
    }
    let value = request.headers().get(header::RANGE)?.to_str().ok()?;
    value
        .strip_prefix("bytes=")?
        .strip_suffix('-')?
        .parse()
        .ok()
}

// 向原媒体元素提供带 CORS 的分段响应，保留 Web Audio、拖动进度和 EQ 路由。
pub(crate) fn serve(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let jobs = request
        .uri()
        .path()
        .strip_prefix('/')
        .filter(|ticket| {
            ctx.webview_label() == "main"
                && request.uri().query().is_none()
                && ticket.len() == 32
                && ticket.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
        .and_then(|ticket| ctx.app_handle().state::<Streams>().sender(ticket));
    let Some((jobs, cursor)) = jobs else {
        responder.respond(empty_response(StatusCode::NOT_FOUND));
        return;
    };
    if request.method() == Method::OPTIONS {
        responder.respond(empty_response(StatusCode::NO_CONTENT));
        return;
    }
    if request.method() != Method::GET && request.method() != Method::HEAD {
        responder.respond(empty_response(StatusCode::METHOD_NOT_ALLOWED));
        return;
    }
    let offset = open_offset(&request);
    let (reply, result) = oneshot::channel();
    if jobs.try_send(ReadJob { request, reply }).is_err() {
        responder.respond(empty_response(StatusCode::SERVICE_UNAVAILABLE));
        return;
    }
    if let Some(start) = offset {
        cursor.send_replace(start);
    }
    let mut latest = cursor.subscribe();
    async_runtime::spawn(async move {
        // 大跨度拖动时丢弃旧读点。释放 result 会唤醒 reply.closed()，无需等待上游超时。
        let answer = tokio::select! {
            result = timeout(JOB_TIMEOUT, result) => Some(result),
            _ = latest.wait_for(|&new| offset.is_some_and(|old| new.abs_diff(old) > HISTORY)),
                if offset.is_some() => None,
        };
        let response = match answer {
            Some(Ok(Ok(response))) => response,
            Some(Ok(Err(_))) | None => empty_response(StatusCode::NOT_FOUND),
            Some(Err(_)) => empty_response(StatusCode::GATEWAY_TIMEOUT),
        };
        responder.respond(response);
    });
}

// 一个任务持有连接和连续字节窗口，前台读取与后台预读共享同一份字节。
struct Stream {
    client: Client,
    url: Url,
    metadata: Option<Metadata>,
    response: Option<reqwest::Response>,
    mime: Option<&'static str>,
    buffer: VecDeque<u8>,
    // 缓冲首字节的文件偏移，目标偏移为开区间。
    base: u64,
    target: u64,
    ahead: u64,
    packet: u64,
    // 失败后从已收到的字节续传，持续取得完整一段数据才重置次数。
    failures: u8,
    retry_at: u64,
    failed: bool,
    // 开发版仅统计本机传输采样时长和字节数，不保存播放地址或歌曲标识。
    #[cfg(debug_assertions)]
    sample: (std::time::Instant, u64),
}

impl Stream {
    // 根据实际码率争取约 30 秒前瞻，封顶 16 MiB，避免把高码率整曲塞进内存。
    fn new(client: Client, url: Url, bitrate: Option<u32>) -> Self {
        let bytes_per_second = u64::from(bitrate.filter(|v| *v > 0).unwrap_or(1024)) * 125;
        let ahead = (bytes_per_second * 30).clamp(2 * MIB, 16 * MIB);
        Self {
            client,
            url,
            metadata: None,
            response: None,
            mime: None,
            // 预留回看区、当前媒体分段及一个网络块，避免环形缓冲扩容时整段复制。
            buffer: VecDeque::with_capacity((ahead + HISTORY + MAX_PACKET + MIB) as usize),
            base: 0,
            target: 0,
            ahead,
            packet: (bytes_per_second * 2).clamp(64 * KIB, MAX_PACKET),
            failures: 0,
            retry_at: 0,
            failed: false,
            #[cfg(debug_assertions)]
            sample: (std::time::Instant::now(), 0),
        }
    }

    // 下一次读取的绝对偏移，不包含已经丢弃的回看区。
    fn next(&self) -> u64 {
        self.base + self.buffer.len() as u64
    }

    // 优先响应播放器请求，空闲时连续预读。关闭票据时外层会直接取消任务。
    async fn run(mut self, mut jobs: mpsc::Receiver<ReadJob>) {
        loop {
            let job = if !self.failed && self.next() < self.target {
                tokio::select! {
                    biased;
                    job = jobs.recv() => job,
                    _ = self.advance() => continue,
                }
            } else {
                timeout(IDLE_TIMEOUT, jobs.recv()).await.ok().flatten()
            };
            let Some(ReadJob { request, mut reply }) = job else {
                return;
            };
            tokio::select! {
                biased;
                _ = reply.closed() => {},
                result = self.read(&request) => {
                    let _ = reply.send(result.unwrap_or_else(|| empty_response(StatusCode::BAD_GATEWAY)));
                }
            }
        }
    }

    // 每次只推进一个网络块，读取停止、短响应和网络失败都在已确认偏移上有限重试。
    async fn advance(&mut self) -> Option<()> {
        if self.failed {
            return None;
        }
        let result = timeout(READ_TIMEOUT, self.receive())
            .await
            .unwrap_or(Err(Failure::Retry));
        if let Err(error) = result {
            self.response = None;
            if error == Failure::Invalid || self.failures >= 2 {
                self.failed = true;
                return None;
            }
            self.failures += 1;
            #[cfg(debug_assertions)]
            eprintln!("网易云音频断点重试，第 {} 次", self.failures);
            self.retry_at = self.next() + MAX_PACKET;
            tokio::time::sleep(Duration::from_millis(100 * u64::from(self.failures))).await;
        }
        Some(())
    }

    // 沿用当前响应体，只有初次、断点续传、分段结束或跨窗口跳转才发起新请求。
    async fn receive(&mut self) -> Result<(), Failure> {
        if self.response.is_none() {
            let (meta, response) =
                upstream::request(&self.client, &self.url, self.next(), self.metadata.as_ref())
                    .await?;
            self.metadata = Some(meta);
            self.response = Some(response);
        }
        let response = self.response.as_mut().ok_or(Failure::Invalid)?;
        let bytes = response
            .chunk()
            .await
            .map_err(|_| Failure::Retry)?
            .ok_or(Failure::Retry)?;
        let end = self.metadata.as_ref().ok_or(Failure::Invalid)?.end;
        if bytes.is_empty()
            || bytes.len() as u64 > MIB
            || self.next() + bytes.len() as u64 > end + 1
        {
            return Err(Failure::Invalid);
        }
        self.buffer.extend(bytes.iter().copied());
        #[cfg(debug_assertions)]
        {
            self.sample.1 += bytes.len() as u64;
            let elapsed = self.sample.0.elapsed().as_secs_f64();
            if elapsed >= 5.0 {
                eprintln!(
                    "网易云音频 {}，区间接收均速 {:.0} KiB/s，内存窗口 {} KiB",
                    self.url.host_str().unwrap_or_default(),
                    self.sample.1 as f64 / elapsed / 1024.0,
                    self.buffer.len() / 1024,
                );
                self.sample = (std::time::Instant::now(), 0);
            }
        }
        if self.next() > end {
            self.response = None;
        }
        if self.next() >= self.retry_at {
            self.failures = 0;
        }
        Ok(())
    }

    // 远距离拖动立即释放旧连接；连续读取保留少量已播字节供解码器回看。
    fn reposition(&mut self, start: u64) {
        if start < self.base || start > self.next() + self.packet {
            self.buffer.clear();
            self.response = None;
            self.base = start;
            self.target = start;
            self.failures = 0;
            self.failed = false;
        } else {
            let consumed = start.saturating_sub(self.base + HISTORY);
            self.buffer.drain(..consumed as usize);
            self.base += consumed;
        }
    }

    // 仅复制媒体当前所需的片段。双端队列跨边界时，避免移动整个预读窗口。
    fn copy(&self, start: u64, length: u64) -> Vec<u8> {
        let offset = (start - self.base) as usize;
        let mut data = vec![0; length as usize];
        let (a, b) = self.buffer.as_slices();
        let first = a.len().saturating_sub(offset).min(data.len());
        if first > 0 {
            data[..first].copy_from_slice(&a[offset..offset + first]);
        }
        let second = offset.saturating_sub(a.len());
        data[first..].copy_from_slice(&b[second..second + length as usize - first]);
        data
    }

    // 先验明音频头，后续凭实际 Content-Range 响应拖动。未完成的整段不伪造为成功。
    async fn read(&mut self, request: &Request<Vec<u8>>) -> Option<Reply> {
        if self.mime.is_none() {
            while self.next() < 64 {
                self.advance().await?;
            }
            self.mime = Some(audio_mime(&self.copy(0, 64))?);
        }
        let total = self.metadata.as_ref()?.total;
        let mut response = media_response().header(header::CONTENT_TYPE, self.mime?);
        let (start, end) = if let Some(range) = request.headers().get(header::RANGE) {
            let part = range
                .to_str()
                .ok()
                .and_then(|value| byte_range(value, total, self.packet));
            let Some((start, end)) = part else {
                return response
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{total}"))
                    .body(Vec::new())
                    .ok();
            };
            response = response.status(StatusCode::PARTIAL_CONTENT).header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{total}"),
            );
            (start, end)
        } else {
            if request.method() == Method::GET && total > MAX_PACKET {
                // 不支持分段读取的宿主交回既有媒体直链，不能在 IPC 中传递整首大文件。
                return None;
            }
            (0, total - 1)
        };
        let length = end - start + 1;
        response = response.header(header::CONTENT_LENGTH, length);
        if request.method() == Method::HEAD {
            return response.body(Vec::new()).ok();
        }
        self.reposition(start);
        while self.next() <= end {
            self.advance().await?;
        }
        self.target = self.target.max((end + 1 + self.ahead).min(total));
        response.body(self.copy(start, length)).ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // 创建不发起任何外部连接的内存流。
    fn fixture(bitrate: Option<u32>) -> Stream {
        Stream::new(
            Client::new(),
            Url::parse("https://m1.music.126.net/audio").unwrap(),
            bitrate,
        )
    }

    // 正式程序不接受回环测试地址、相似域名、非默认端口或凭据。
    #[test]
    fn limits_stream_origin() {
        let id = "com.admin.miraimusic";
        for value in [
            "http://127.0.0.1:8000/track",
            "https://music.126.net.example.test/file",
            "https://notmusic.163.com/file",
            "https://x@music.126.net/file",
            "https://music.126.net:9000/file",
            "https://music.126.net/file#x",
        ] {
            assert!(media_url(value, id).is_none());
        }
        let checked = media_url("http://m8.music.126.net/track?a=b%2Bc", id).unwrap();
        assert_eq!(checked.as_str(), "https://m8.music.126.net/track?a=b%2Bc");
    }

    // 已知码率以秒计量，缺失或异常码率也有明确的内存上限。
    #[test]
    fn bounds_lookahead_and_packets() {
        let stream = fixture(Some(3072));
        assert_eq!(stream.ahead, 384_000 * 30);
        assert_eq!(stream.packet, MAX_PACKET);
        assert_eq!(fixture(Some(128)).ahead, 2 * MIB);
        assert_eq!(fixture(None).ahead, fixture(Some(0)).ahead);
        assert_eq!(fixture(Some(u32::MAX)).ahead, 16 * MIB);
    }

    // 反复越过环形边界，核对每次分段实际字节以及向前、向后跳转时的窗口边界。
    #[test]
    fn wraps_and_repositions_without_stale_bytes() {
        let mut stream = fixture(Some(128));
        let mut wrapped = false;
        for n in 0..120_u64 {
            let start = n * 75_000;
            stream.reposition(start);
            assert_eq!(stream.next(), start);
            stream.buffer.extend(std::iter::repeat_n(n as u8, 75_000));
            wrapped |= !stream.buffer.as_slices().1.is_empty();
            assert_eq!(stream.copy(start, 75_000), vec![n as u8; 75_000]);
            assert!(stream.buffer.len() as u64 <= HISTORY + 75_000);
        }
        assert!(wrapped);
        let next = stream.next();
        stream.reposition(next - 75_000);
        assert_eq!(stream.copy(next - 75_001, 2), [118, 119]);
        for seek in [next + 4 * MIB, 32_768] {
            stream.reposition(seek);
            assert!(stream.buffer.is_empty());
            assert_eq!(stream.next(), seek);
            assert_eq!(stream.target, seek);
        }
    }

    // 模拟切歌后的迟到关闭和取消，应保留新流并使挂起读取尽快结束。
    #[test]
    fn closes_only_the_matching_session() {
        async_runtime::block_on(async {
            let (jobs, mut receiver) = mpsc::channel(1);
            let streams = Streams(Mutex::new(Some(Session {
                ticket: "new".into(),
                jobs,
                cursor: watch::channel(0).0,
                task: async_runtime::spawn(async move {
                    let _job = receiver.recv().await;
                    std::future::pending::<()>().await;
                }),
            })));
            streams.close("previous");
            let (reply, result) = oneshot::channel();
            let request = Request::new(Vec::new());
            let (sender, _) = streams.sender("new").unwrap();
            assert!(sender.try_send(ReadJob { request, reply }).is_ok());
            streams.close("new");
            assert!(streams.sender("new").is_none());
            assert!(
                timeout(Duration::from_secs(2), result)
                    .await
                    .unwrap()
                    .is_err()
            );
        });
    }
}
