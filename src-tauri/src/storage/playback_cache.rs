use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    net::IpAddr,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime},
};

use reqwest::{StatusCode, Url, blocking::Client, redirect::Policy};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tauri::{
    AppHandle, Manager, UriSchemeContext, UriSchemeResponder, WebviewWindow, Wry,
    async_runtime::spawn_blocking,
    http::{HeaderMap, Method, Request, Response, header},
};
use tokio::sync::Semaphore;

use super::{
    CACHE_FOLDER, StorageState, audio_extension, cache_candidates, is_link, load_config_unlocked,
    nonce, owned_directory, publish_part, timestamp, valid_identity, valid_quality,
};

const DEFAULT_BACKEND_ORIGIN: &str = "https://music-api.yxcr.top";
const MAX_TOTAL_BYTES: u64 = 512 * 1024 * 1024;
const MAX_TRACK_BYTES: u64 = 64 * 1024 * 1024;
const MAX_RANGE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_FILES: usize = 128;
const MAX_TICKETS: usize = 16;
const MAX_MEDIA_READS: usize = 4;
const MAX_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const TICKET_IDLE: Duration = Duration::from_secs(6 * 60 * 60);
const MAGIC: &[u8; 8] = b"MIRAIA01";
const HEADER_BYTES: usize = 24;

pub(super) struct PlaybackCache {
    generation: AtomicU64,
    writing: AtomicBool,
    tickets: Mutex<HashMap<String, Ticket>>,
    readers: Arc<Semaphore>,
}

impl Default for PlaybackCache {
    // 限制同时读取的媒体请求数，避免多次读取整曲造成内存积压。
    fn default() -> Self {
        Self {
            generation: AtomicU64::new(0),
            writing: AtomicBool::new(false),
            tickets: Mutex::new(HashMap::new()),
            readers: Arc::new(Semaphore::new(MAX_MEDIA_READS)),
        }
    }
}

struct Ticket {
    file: PathBuf,
    last_used: Instant,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CacheInput {
    api_base_url: String,
    platform: String,
    id: String,
    quality: Option<String>,
    actual_quality: Option<String>,
    bitrate_kbps: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PublicPlayback {
    status: String,
    url: Option<String>,
    quality: Option<String>,
    bitrate_kbps: Option<u32>,
}

struct CachedAudio {
    file: File,
    bytes: u64,
    mime: &'static str,
}

struct CachePart(PathBuf);
impl Drop for CachePart {
    // 未发布的临时文件只由创建它的写入任务删除。
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

struct WriteLease<'a>(&'a AtomicBool);
impl Drop for WriteLease<'_> {
    // 请求正常完成或失败后都释放后台写入位置。
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

impl PlaybackCache {
    // 清理或切换目录后使旧读取票据和未完成的写入同时失效。
    pub(super) fn invalidate(&self) {
        self.generation.fetch_add(1, Ordering::AcqRel);
        if let Ok(mut tickets) = self.tickets.lock() {
            tickets.clear();
        }
    }

    // 发放有时限的随机读取票据，不把路径和歌曲标识发给媒体元素。
    fn issue(&self, path: PathBuf) -> Option<String> {
        let mut random = [0; 16];
        getrandom::fill(&mut random).ok()?;
        let key = format!("{:032x}", u128::from_be_bytes(random));
        let now = Instant::now();
        let mut tickets = self.tickets.lock().ok()?;
        tickets.retain(|_, ticket| now.duration_since(ticket.last_used) < TICKET_IDLE);
        if tickets.len() >= MAX_TICKETS {
            let oldest = tickets
                .iter()
                .min_by_key(|(_, ticket)| ticket.last_used)?
                .0
                .clone();
            tickets.remove(&oldest);
        }
        tickets.insert(
            key.clone(),
            Ticket {
                file: path,
                last_used: now,
            },
        );
        Some(key)
    }

    // 在活跃媒体连续读取时续期，拒绝过期或不存在的票据。
    fn ticket_path(&self, key: &str) -> Option<PathBuf> {
        let mut tickets = self.tickets.lock().ok()?;
        let now = Instant::now();
        tickets.retain(|_, ticket| now.duration_since(ticket.last_used) < TICKET_IDLE);
        let ticket = tickets.get_mut(key)?;
        ticket.last_used = now;
        Some(ticket.file.clone())
    }
}

impl CacheInput {
    // 只接受应用构建时配置的后端，HTTP 仅用于本机开发。
    fn backend(&self, configured: &str) -> Option<Url> {
        let mut base = Url::parse(configured.trim_end_matches('/')).ok()?;
        if !valid_identity(&self.platform, &self.id)
            || !(valid_quality(self.quality.as_deref())
                || self.quality.as_deref() == Some("higher"))
            || (self.platform != "netease" && self.quality.is_some())
            || self.actual_quality.as_deref().is_some_and(|quality| {
                quality.is_empty()
                    || quality.len() > 20
                    || !quality.bytes().all(|byte| {
                        byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-'
                    })
            })
            || self
                .bitrate_kbps
                .is_some_and(|bitrate| bitrate == 0 || bitrate > 20_000)
            || !base.username().is_empty()
            || base.password().is_some()
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return None;
        }
        let host = base.host_str()?;
        let loopback = host == "localhost"
            || host
                .trim_matches(['[', ']'])
                .parse::<IpAddr>()
                .is_ok_and(|addr| addr.is_loopback());
        if !(base.scheme() == "https" || (base.scheme() == "http" && loopback)) {
            return None;
        }
        base.path_segments_mut().ok()?.push("api").push("v1");
        let input = Url::parse(self.api_base_url.trim_end_matches('/')).ok()?;
        (input == base).then_some(base)
    }

    // 将后端、平台、曲目与请求和实际档位一同纳入缓存标识。
    fn file_name(&self, base: &Url) -> Option<String> {
        let identity = serde_json::to_vec(&(
            base.as_str(),
            self.platform.as_str(),
            self.id.as_str(),
            self.quality.as_deref(),
            self.actual_quality.as_deref(),
            self.bitrate_kbps,
        ))
        .ok()?;
        Some(format!("audio-{:x}.cache", Sha256::digest(identity)))
    }

    // 使用匿名点播路由现查授权，避免直接请求客户端传入的任意音频地址。
    fn permission_url(&self, base: &Url) -> Option<Url> {
        let mut endpoint = base.clone();
        endpoint.path_segments_mut().ok()?.extend([
            self.platform.as_str(),
            "tracks",
            self.id.as_str(),
            "playback",
        ]);
        if let Some(quality) = &self.quality {
            endpoint.query_pairs_mut().append_pair("quality", quality);
        }
        Some(endpoint)
    }
}

// 与前端保持相同的构建环境变量和默认后端。
pub(super) fn configured_backend() -> &'static str {
    option_env!("VITE_APP_BASE_API")
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_BACKEND_ORIGIN)
}

// 复用用户已应用的应用专属目录，不为缓存创建额外用户数据目录。
fn cache_root(app: &AppHandle) -> Result<PathBuf, String> {
    let config = load_config_unlocked(app)?;
    owned_directory(Path::new(&config.cache_directory), CACHE_FOLDER)
}

// 检查已发布文件的归属、长度、有效期和音频文件头。
fn open_entry(path: &Path, refresh: bool) -> Option<CachedAudio> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if is_link(&metadata) || !metadata.is_file() {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true).write(refresh);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let mut file = options.open(path).ok()?;
    if is_link(&file.metadata().ok()?) {
        return None;
    }
    let mut header = [0; HEADER_BYTES];
    file.read_exact(&mut header).ok()?;
    if !header.starts_with(MAGIC) {
        return None;
    }
    let written = u64::from_be_bytes(header[8..16].try_into().ok()?);
    let bytes = u64::from_be_bytes(header[16..24].try_into().ok()?);
    let now = timestamp();
    if !(1024..=MAX_TRACK_BYTES).contains(&bytes)
        || metadata.len() != HEADER_BYTES as u64 + bytes
        || written > now
        || now - written > MAX_AGE.as_millis() as u64
    {
        return None;
    }
    let mut prefix = [0; 64];
    file.read_exact(&mut prefix).ok()?;
    let mime = audio_mime(&prefix)?;
    if refresh {
        let _ = file.set_modified(SystemTime::now());
    }
    Some(CachedAudio { file, bytes, mime })
}

// 在线缓冲与已发布缓存都按真实音频头选择媒体类型，拒绝非音频响应。
pub(super) fn audio_mime(prefix: &[u8]) -> Option<&'static str> {
    Some(match audio_extension(prefix)? {
        "flac" => "audio/flac",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "m4a" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "aac" => "audio/aac",
        _ => return None,
    })
}

// 应用只访问该平台的官方媒体域名，旧 HTTP 地址只尝试同源 HTTPS。
pub(super) fn official_media_url(value: &str, platform: &str) -> Option<Url> {
    let mut url = Url::parse(value).ok()?;
    let domains: &[&str] = match platform {
        "netease" => &["music.126.net", "music.163.com"],
        "kugou" => &["kugou.com"],
        "kuwo" => &["kuwo.cn"],
        _ => return None,
    };
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !domains.iter().any(|domain| {
            url.host_str().is_some_and(|host| {
                host == *domain
                    || host
                        .strip_suffix(domain)
                        .is_some_and(|prefix| prefix.ends_with('.'))
            })
        })
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url)
}

// 服务端明确要求不储存或响应不是完整原始音频时跳过缓存。
fn complete_length(status: StatusCode, headers: &HeaderMap, length: Option<u64>) -> Option<u64> {
    if status != StatusCode::OK
        || headers.contains_key(header::CONTENT_RANGE)
        || headers.get_all(header::CACHE_CONTROL).iter().any(|value| {
            value.to_str().map_or(true, |value| {
                value.split(',').any(|directive| {
                    directive
                        .split('=')
                        .next()
                        .is_some_and(|name| name.trim().eq_ignore_ascii_case("no-store"))
                })
            })
        })
        || headers
            .get(header::CONTENT_ENCODING)
            .is_some_and(|value| value != "identity")
    {
        return None;
    }
    let kind = headers.get(header::CONTENT_TYPE)?.to_str().ok()?;
    let kind = kind.split(';').next()?.trim().to_ascii_lowercase();
    if !(kind.starts_with("audio/") || kind == "application/octet-stream") {
        return None;
    }
    length.filter(|size| (1024..=MAX_TRACK_BYTES).contains(size))
}

// 只处理缓存任务固定命名且位于专属根目录的临时文件。
fn remove_temporary_files(root: &Path, older_than: Option<Duration>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(nonce) = name
            .to_str()
            .and_then(|name| name.strip_prefix(".audio-")?.strip_suffix(".part"))
        else {
            continue;
        };
        let groups = nonce.split('-').collect::<Vec<_>>();
        if groups.len() != 3
            || groups
                .iter()
                .any(|group| group.is_empty() || !group.bytes().all(|byte| byte.is_ascii_digit()))
        {
            continue;
        }
        let Ok(metadata) = fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if !metadata.is_file() || is_link(&metadata) {
            continue;
        }
        if older_than.is_some_and(|age| {
            metadata
                .modified()
                .ok()
                .and_then(|time| time.elapsed().ok())
                .is_none_or(|elapsed| elapsed < age)
        }) {
            continue;
        }
        let _ = fs::remove_file(entry.path());
    }
}

// 清理入口也移除应用创建的临时缓存，但既有下载统计只计算已提交文件。
pub(super) fn clear_temporary_files(root: &Path) {
    remove_temporary_files(root, None);
}

// 先删除无效或过期条目，再按最后访问时间淘汰旧文件，为提交保留容量。
fn reserve_space(root: &Path, incoming: u64) -> Result<(), String> {
    let mut entries = Vec::new();
    for (path, bytes) in cache_candidates(root)? {
        if open_entry(&path, false).is_none() {
            fs::remove_file(path).map_err(|_| "无法删除失效音频缓存。")?;
        } else {
            let modified = fs::metadata(&path)
                .and_then(|item| item.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH);
            entries.push((path, bytes, modified));
        }
    }
    entries.sort_unstable_by_key(|(_, _, modified)| *modified);
    let mut total: u64 = entries.iter().map(|(_, bytes, _)| bytes).sum();
    let mut count = entries.len();
    for (path, bytes, _) in entries {
        if total + incoming <= MAX_TOTAL_BYTES && count < MAX_FILES {
            break;
        }
        fs::remove_file(path).map_err(|_| "无法释放音频缓存空间。")?;
        total -= bytes;
        count -= 1;
    }
    Ok(())
}

// 只写入字节数与声明一致、文件头有效、写入期间未失效的完整音频。
fn write_entry(
    source: &mut impl Read,
    file: &mut File,
    length: u64,
    still_current: impl Fn() -> bool,
) -> Option<()> {
    let mut prefix = [0; 64];
    source.read_exact(&mut prefix).ok()?;
    audio_extension(&prefix)?;
    file.write_all(MAGIC).ok()?;
    file.write_all(&timestamp().to_be_bytes()).ok()?;
    file.write_all(&length.to_be_bytes()).ok()?;
    file.write_all(&prefix).ok()?;
    let mut bytes = prefix.len() as u64;
    let mut buffer = [0; 65536];
    while still_current() {
        let count = source.read(&mut buffer).ok()?;
        if count == 0 {
            return (bytes == length).then(|| file.sync_all().ok()).flatten();
        }
        bytes += count as u64;
        if bytes > length {
            return None;
        }
        file.write_all(&buffer[..count]).ok()?;
    }
    None
}

// 在工作线程取源、校验并发布定长文件，清理不能复活旧缓存。
fn fill(app: &AppHandle, input: CacheInput) -> Option<()> {
    let base = input.backend(configured_backend())?;
    let name = input.file_name(&base)?;
    let state = app.state::<StorageState>();
    let cache = &state.playback_cache;
    if cache
        .writing
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return None;
    }
    let _lease = WriteLease(&cache.writing);
    let (root, generation, part, mut file) = {
        let _lock = state.mutation.lock().ok()?;
        let root = cache_root(app).ok()?;
        if open_entry(&root.join(&name), false).is_some() {
            return None;
        }
        remove_temporary_files(&root, Some(Duration::from_secs(300)));
        let temporary = root.join(format!(".audio-{}.part", nonce()));
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temporary)
            .ok()?;
        (
            root,
            cache.generation.load(Ordering::Acquire),
            CachePart(temporary),
            file,
        )
    };
    let client = Client::builder()
        .redirect(Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(60))
        .build()
        .ok()?;
    let permission = client
        .get(input.permission_url(&base)?)
        .header(header::ACCEPT, "application/json")
        .send()
        .ok()?
        .error_for_status()
        .ok()?;
    let mut document = Vec::new();
    permission
        .take(256 * 1024 + 1)
        .read_to_end(&mut document)
        .ok()?;
    if document.len() > 256 * 1024 {
        return None;
    }
    let playback: PublicPlayback = serde_json::from_slice(&document).ok()?;
    if playback.status != "full"
        || playback.quality != input.actual_quality
        || playback.bitrate_kbps.filter(|value| *value > 0) != input.bitrate_kbps
        || cache.generation.load(Ordering::Acquire) != generation
    {
        return None;
    }
    let media = official_media_url(playback.url.as_deref()?, &input.platform)?;
    let mut response = client
        .get(media)
        .header(header::ACCEPT_ENCODING, "identity")
        .send()
        .ok()?;
    let length = complete_length(
        response.status(),
        response.headers(),
        response.content_length(),
    )?;
    write_entry(&mut response, &mut file, length, || {
        cache.generation.load(Ordering::Acquire) == generation
    })?;
    drop(file);
    let _lock = state.mutation.lock().ok()?;
    if cache.generation.load(Ordering::Acquire) != generation || cache_root(app).ok()? != root {
        return None;
    }
    reserve_space(&root, length + HEADER_BYTES as u64).ok()?;
    publish_part(&part.0, &root.join(name)).ok()
}

// 已完成本次匿名点播检查的主窗口可查询本机缓存；不存在时继续原在线路径。
#[tauri::command]
pub(crate) async fn find_playback_cache(
    app: AppHandle,
    window: WebviewWindow,
    input: CacheInput,
) -> Option<String> {
    if window.label() != "main" {
        return None;
    }
    spawn_blocking(move || {
        let base = input.backend(configured_backend())?;
        let state = app.state::<StorageState>();
        let _lock = state.mutation.lock().ok()?;
        let path = cache_root(&app).ok()?.join(input.file_name(&base)?);
        open_entry(&path, true)?;
        state.playback_cache.issue(path)
    })
    .await
    .ok()
    .flatten()
}

// 在线播放后尽力缓存；文件、权限或网络失败均不影响正在播放的资源。
#[tauri::command]
pub(crate) async fn cache_playback_audio(app: AppHandle, window: WebviewWindow, input: CacheInput) {
    if window.label() == "main" {
        let _ = spawn_blocking(move || fill(&app, input)).await;
    }
}

// 只接受标准单段 Range，并限制每次响应的缓冲长度。
pub(super) fn byte_range(value: &str, length: u64, limit: u64) -> Option<(u64, u64)> {
    let last = length.checked_sub(1)?;
    let (start, end) = value.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let count = end.parse::<u64>().ok()?;
        if count == 0 {
            return None;
        }
        return Some((length.saturating_sub(count.min(limit)), last));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() {
        last
    } else {
        end.parse::<u64>().ok()?
    };
    if start >= length || end < start {
        return None;
    }
    Some((start, end.min(last).min(start.saturating_add(limit - 1))))
}

// 所有媒体响应都使用相同的跨域和缓存指令，票据仍限定于主 WebView。
pub(super) fn media_response() -> tauri::http::response::Builder {
    Response::builder()
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "Range")
        .header(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            "Content-Length, Content-Range",
        )
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header("X-Content-Type-Options", "nosniff")
}

// 未命中或读取失败交由现有播放器回退在线源。
pub(super) fn empty_response(status: StatusCode) -> Response<Vec<u8>> {
    media_response()
        .status(status)
        .body(Vec::new())
        .expect("固定的媒体响应头有效")
}

// 从缓存文件正文的位置开始读取媒体。
fn read_media(audio: &mut CachedAudio, request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    read_media_file(
        &mut audio.file,
        audio.bytes,
        audio.mime,
        HEADER_BYTES as u64,
        request,
    )
}

// 按媒体请求从文件读取一小段，并按真实长度返回 200、206 或 416。
pub(super) fn read_media_file(
    file: &mut File,
    bytes: u64,
    mime: &str,
    payload_offset: u64,
    request: &Request<Vec<u8>>,
) -> Option<Response<Vec<u8>>> {
    if request.method() == Method::OPTIONS {
        return Some(empty_response(StatusCode::NO_CONTENT));
    }
    if request.method() != Method::GET && request.method() != Method::HEAD {
        return Some(empty_response(StatusCode::METHOD_NOT_ALLOWED));
    }
    let mut response = media_response().header(header::CONTENT_TYPE, mime);
    let (start, end) = match request.headers().get(header::RANGE) {
        Some(value) => {
            let range = value
                .to_str()
                .ok()
                .and_then(|value| byte_range(value, bytes, MAX_RANGE_BYTES));
            let Some((start, end)) = range else {
                return response
                    .status(StatusCode::RANGE_NOT_SATISFIABLE)
                    .header(header::CONTENT_RANGE, format!("bytes */{bytes}"))
                    .body(Vec::new())
                    .ok();
            };
            response = response.status(StatusCode::PARTIAL_CONTENT).header(
                header::CONTENT_RANGE,
                format!("bytes {start}-{end}/{bytes}"),
            );
            (start, end)
        }
        None => (0, bytes.checked_sub(1)?),
    };
    let length = end - start + 1;
    response = response.header(header::CONTENT_LENGTH, length);
    if request.method() == Method::HEAD {
        return response.body(Vec::new()).ok();
    }
    let mut body = vec![0; usize::try_from(length).ok()?];
    file.seek(SeekFrom::Start(payload_offset.checked_add(start)?))
        .ok()?;
    file.read_exact(&mut body).ok()?;
    response.body(body).ok()
}

// 将后台文件读取限制于主窗口的当前票据，不接受任意路径或 URL。
pub(crate) fn serve(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let ticket =
        request.uri().path().strip_prefix('/').filter(|value| {
            value.len() == 32 && value.bytes().all(|byte| byte.is_ascii_hexdigit())
        });
    let Some(ticket) =
        ticket.filter(|_| ctx.webview_label() == "main" && request.uri().query().is_none())
    else {
        responder.respond(empty_response(StatusCode::NOT_FOUND));
        return;
    };
    let ticket = ticket.to_owned();
    let app = ctx.app_handle().clone();
    let readers = app.state::<StorageState>().playback_cache.readers.clone();
    let Ok(permit) = readers.try_acquire_owned() else {
        responder.respond(empty_response(StatusCode::SERVICE_UNAVAILABLE));
        return;
    };
    spawn_blocking(move || {
        let _permit = permit;
        let state = app.state::<StorageState>();
        let audio = (|| {
            let _lock = state.mutation.lock().ok()?;
            let file = state.playback_cache.ticket_path(&ticket)?;
            let root = cache_root(&app).ok()?;
            if file.parent()? != root {
                return None;
            }
            open_entry(&file, false)
        })();
        responder.respond(
            audio
                .and_then(|mut file| read_media(&mut file, &request))
                .unwrap_or_else(|| empty_response(StatusCode::NOT_FOUND)),
        );
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    struct Fixture(PathBuf);

    impl Fixture {
        // 每个测试只接管自己创建的独立临时目录。
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("mirai-audio-cache-test-{}", nonce()));
            fs::create_dir(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for Fixture {
        // 清理测试生成的普通文件，不递归访问用户目录。
        fn drop(&mut self) {
            for entry in fs::read_dir(&self.0).unwrap().flatten() {
                let _ = fs::remove_file(entry.path());
            }
            let _ = fs::remove_dir(&self.0);
        }
    }

    // 创建与正式 IPC 一致的参数。
    fn input() -> CacheInput {
        CacheInput {
            api_base_url: "http://127.0.0.1:8000/api/v1".into(),
            platform: "netease".into(),
            id: "123".into(),
            quality: Some("higher".into()),
            actual_quality: Some("higher".into()),
            bitrate_kbps: Some(192),
        }
    }

    // 生成可识别文件头，后续字节可用于验证响应没有包含缓存附加数据。
    fn sample() -> Vec<u8> {
        let mut bytes = (0..1024)
            .map(|index| (index % 251) as u8)
            .collect::<Vec<_>>();
        bytes[..4].copy_from_slice(b"fLaC");
        bytes
    }

    // 后端、实际音质、码率和曲目变化都会得到独立的缓存标识。
    #[test]
    fn scopes_keys_to_configured_backend_and_media_variant() {
        let mut input = input();
        let base = input.backend("http://127.0.0.1:8000").unwrap();
        let scoped = input.file_name(&base).unwrap();
        assert_eq!(scoped.len(), 76);
        assert_eq!(
            input.permission_url(&base).unwrap().as_str(),
            "http://127.0.0.1:8000/api/v1/netease/tracks/123/playback?quality=higher"
        );
        input.bitrate_kbps = Some(320);
        assert_ne!(input.file_name(&base).unwrap(), scoped);
        input.actual_quality = Some("exhigh".into());
        assert_ne!(input.file_name(&base).unwrap(), scoped);
        assert!(input.backend("https://music-api.yxcr.top").is_none());
        input.api_base_url = "http://example.com/api/v1".into();
        assert!(input.backend("http://example.com").is_none());
        input.api_base_url = "https://example.com/path/api/v1".into();
        assert!(input.backend("https://example.com/path/").is_some());
    }

    // CDN 检查只接受当前平台域名且不给 HTTP 链接发不安全请求。
    #[test]
    fn limits_media_urls_to_platform_https() {
        assert_eq!(
            official_media_url("http://m8.music.126.net/demo.mp3?key=1", "netease")
                .unwrap()
                .scheme(),
            "https"
        );
        for url in [
            "https://music.126.net.example.com/demo.mp3",
            "https://user:pass@m8.music.126.net/demo.mp3",
            "https://m8.music.126.net:8000/demo.mp3",
            "file:///tmp/test.mp3",
            "https://cdn.kuwo.cn/demo.mp3",
        ] {
            assert!(official_media_url(url, "netease").is_none(), "{url}");
        }
    }

    // 试听分段、无完整长度、伪装错误页和 no-store 响应均不能发布成缓存。
    #[test]
    fn requires_valid_complete_cacheable_response() {
        let mut headers = HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, "audio/flac".parse().unwrap());
        assert_eq!(
            complete_length(StatusCode::OK, &headers, Some(1024)),
            Some(1024)
        );
        assert!(complete_length(StatusCode::OK, &headers, None).is_none());
        assert!(complete_length(StatusCode::PARTIAL_CONTENT, &headers, Some(1024)).is_none());

        headers.insert(header::CACHE_CONTROL, "private, NO-STORE".parse().unwrap());
        assert!(complete_length(StatusCode::OK, &headers, Some(1024)).is_none());
        headers.remove(header::CACHE_CONTROL);

        headers.insert(header::CONTENT_RANGE, "bytes 0-1023/4096".parse().unwrap());
        assert!(complete_length(StatusCode::OK, &headers, Some(1024)).is_none());
        headers.remove(header::CONTENT_RANGE);

        headers.insert(header::CONTENT_TYPE, "text/html".parse().unwrap());
        assert!(complete_length(StatusCode::OK, &headers, Some(1024)).is_none());
    }

    // 验证部分文件、错误文件头以及清理期间失效的写入不会通过完整性校验。
    #[test]
    fn rejects_truncated_malformed_or_cancelled_downloads() {
        let fixture = Fixture::new();
        let path = fixture.0.join("entry.part");
        let data = sample();
        let mut file = File::create(&path).unwrap();
        assert!(write_entry(&mut Cursor::new(&data), &mut file, 2048, || true).is_none());
        assert!(open_entry(&path, false).is_none());

        let mut file = File::create(&path).unwrap();
        assert!(write_entry(&mut Cursor::new(vec![0; 1024]), &mut file, 1024, || true).is_none());
        assert!(open_entry(&path, false).is_none());

        let mut file = File::create(&path).unwrap();
        assert!(write_entry(&mut Cursor::new(data), &mut file, 1024, || false).is_none());
        assert!(open_entry(&path, false).is_none());
    }

    // 请求媒体范围时只返回真实音频字节；HEAD 无主体且 416 仍报告总长度。
    #[test]
    fn serves_audio_ranges_without_private_file_header() {
        let fixture = Fixture::new();
        let path = fixture.0.join("entry.cache");
        let data = sample();
        let mut file = File::create(&path).unwrap();
        write_entry(&mut Cursor::new(&data), &mut file, 1024, || true).unwrap();
        drop(file);
        let mut entry = open_entry(&path, true).unwrap();
        let request = Request::builder()
            .header(header::RANGE, "bytes=4-10")
            .body(Vec::new())
            .unwrap();
        let response = read_media(&mut entry, &request).unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 4-10/1024");
        assert_eq!(response.body(), &data[4..11]);

        let request = Request::builder()
            .method(Method::HEAD)
            .body(Vec::new())
            .unwrap();
        let response = read_media(&mut entry, &request).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "1024");
        assert!(response.body().is_empty());

        let request = Request::builder()
            .header(header::RANGE, "bytes=1024-")
            .body(Vec::new())
            .unwrap();
        let response = read_media(&mut entry, &request).unwrap();
        assert_eq!(response.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes */1024");
    }

    // 清理同时使所有旧票据及其写入代失效，并且仅删除指定命名的临时文件。
    #[test]
    fn clears_tickets_and_only_owned_temporary_files() {
        let fixture = Fixture::new();
        let keep = fixture.0.join("music.part");
        let clear = fixture.0.join(format!(".audio-{}.part", nonce()));
        File::create(&keep).unwrap();
        let mut pending = File::create(&clear).unwrap();
        let cache = PlaybackCache::default();
        let ticket = cache.issue(keep.clone()).unwrap();
        let generation = cache.generation.load(Ordering::Acquire);
        assert_eq!(cache.ticket_path(&ticket), Some(keep.clone()));
        cache.invalidate();
        clear_temporary_files(&fixture.0);
        assert!(cache.ticket_path(&ticket).is_none());
        assert_ne!(cache.generation.load(Ordering::Acquire), generation);
        assert!(!clear.exists());
        assert!(keep.exists());
        let _ = pending.write_all(b"discarded");
        drop(pending);
        assert!(publish_part(&clear, &fixture.0.join("published.cache")).is_err());
    }
}
