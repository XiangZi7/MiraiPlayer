use std::{
    fs::{self, File, OpenOptions},
    future::Future,
    io::{Read, Seek, Write},
    path::{Component, Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, AtomicU64, Ordering},
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Manager, Webview, WebviewWindow,
    ipc::{Channel, JavaScriptChannelId},
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;
use tokio::sync::watch;

pub(crate) mod download_access;
mod download_cover;
mod download_tags;
#[cfg(test)]
mod download_tests;
pub(crate) mod local_audio;
pub(crate) mod netease_stream;
pub(crate) mod playback_cache;

const CACHE_FOLDER: &str = ".mirai-music-audio-cache-v1";
const DOWNLOAD_FOLDER: &str = ".mirai-music-downloads-v1";
const OWNER_FILE: &str = ".owner";
const MAX_AUDIO_BYTES: u64 = 512 * 1024 * 1024;
const DOWNLOAD_RUNNING: u8 = 0;
const DOWNLOAD_CANCELLED: u8 = 1;
const DOWNLOAD_CLOSED: u8 = 2;
const DOWNLOAD_CANCELLED_MESSAGE: &str = "下载已取消。";
static SEQUENCE: AtomicU64 = AtomicU64::new(0);

#[derive(Default)]
pub(crate) struct StorageState {
    mutation: Mutex<()>,
    download_session: Mutex<download_access::Session>,
    downloading: Mutex<Option<Arc<DownloadJob>>>,
    playback_cache: playback_cache::PlaybackCache,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StorageConfig {
    cache_directory: String,
    download_directory: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StorageConfigUpdate {
    cache_directory: Option<String>,
    download_directory: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StorageInfo {
    supported: bool,
    cache_directory: String,
    audio_cache_directory: String,
    download_directory: String,
    cache_bytes: u64,
    cache_files: u64,
    download_bytes: u64,
    download_count: usize,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DownloadedTrack {
    key: String,
    platform: String,
    id: String,
    title: String,
    artist: String,
    album: String,
    // 只保存离线 JPEG 缩略图，兼容没有封面的旧记录。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cover_url: Option<String>,
    file_name: String,
    path: String,
    bytes: u64,
    downloaded_at: u64,
    status: String,
    quality: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DownloadInput {
    platform: String,
    id: String,
    title: String,
    artist: String,
    album: String,
    // 平台图片仅用于本次下载，原始地址不进入索引。
    cover_url: Option<String>,
    quality: Option<String>,
    // 本次网易云请求可选的播放会话，不能写入下载记录或保存到授权凭据。
    playback: Option<DownloadPlayback>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DownloadPlayback {
    server: String,
    token: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadProgress {
    received_bytes: u64,
    total_bytes: Option<u64>,
    // 仅在超时退避时通知前端即将进行的重试序号，常规字节进度省略该字段。
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_attempt: Option<u8>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CacheClearResult {
    removed_files: u64,
    removed_bytes: u64,
}

struct DownloadJob {
    task_id: Option<String>,
    phase: AtomicU8,
    interrupt: watch::Sender<bool>,
}

impl DownloadJob {
    // 为单次活动下载创建取消信号，不与其他任务共享状态。
    fn new(task_id: Option<String>) -> Self {
        Self {
            task_id,
            phase: AtomicU8::new(DOWNLOAD_RUNNING),
            interrupt: watch::channel(false).0,
        }
    }

    // 只有文件尚未开始提交时才接受取消。
    fn cancel(&self) -> bool {
        let accepted = self
            .phase
            .compare_exchange(
                DOWNLOAD_RUNNING,
                DOWNLOAD_CANCELLED,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_ok();
        if accepted {
            self.interrupt.send_replace(true);
        }
        accepted
    }

    // 即使取消先于网络等待，也能立即唤醒或结束等待。
    async fn wait_cancelled(&self) {
        let mut interrupt = self.interrupt.subscribe();
        let _ = interrupt.wait_for(|cancelled| *cancelled).await;
    }

    // 在原子发布前关闭取消入口，或终止已经取消的任务。
    fn close(&self) -> Result<(), String> {
        match self.phase.compare_exchange(
            DOWNLOAD_RUNNING,
            DOWNLOAD_CLOSED,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Err(DOWNLOAD_CANCELLED) => Err(DOWNLOAD_CANCELLED_MESSAGE.into()),
            _ => Ok(()),
        }
    }
}

// 所有完成、取消或失败的任务都释放原生下载槽位。
struct DownloadGuard(AppHandle);
impl Drop for DownloadGuard {
    // 放弃当前下载后才允许其他下载或切换保存目录。
    fn drop(&mut self) {
        let state = self.0.state::<StorageState>();
        if let Ok(mut active) = state.downloading.lock() {
            *active = None;
        }
    }
}

// 为当前操作创建唯一标识，不复用用户已有文件名。
fn nonce() -> String {
    format!(
        "{}-{}-{}",
        std::process::id(),
        timestamp(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    )
}

// 保存完成时间采用毫秒 UTC，前端按本地语言格式化。
fn timestamp() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

// 显示普通 Windows 路径，不把内部的长路径命名空间暴露为默认文案。
fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_owned()
}

// Windows 目录联接与重解析点和普通符号链接都不进入文件操作。
fn is_link(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    false
}

// 拒绝相对路径、父级跳转、NTFS ADS 与重解析点；只创建用户明确选择的目录。
fn directory(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err("目录必须是绝对路径。".into());
    }
    for component in path.components() {
        match component {
            Component::ParentDir | Component::CurDir => return Err("目录不能包含父级跳转。".into()),
            Component::Normal(name) if name.to_string_lossy().contains(':') => {
                return Err("目录名称不能包含替代数据流。".into());
            }
            _ => {}
        }
    }
    for ancestor in path.ancestors() {
        match fs::symlink_metadata(ancestor) {
            Ok(metadata) if is_link(&metadata) || !metadata.is_dir() => {
                return Err("目录或其父级不能是链接、重解析点或文件。".into());
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err("无法检查目录权限。".into()),
        }
    }
    fs::create_dir_all(path).map_err(|_| "无法创建目录，请选择有写入权限的位置。")?;
    fs::canonicalize(path).map_err(|_| "无法确认目录的真实路径。".into())
}

// 只接管本应用命名并带所有权标记的子目录，不接管任何现有非空目录。
fn owned_directory(base: &Path, name: &str) -> Result<PathBuf, String> {
    let path = directory(&base.join(name))?;
    let marker = path.join(OWNER_FILE);
    let expected = format!("Mirai Music/{name}/v1");
    if marker.exists() {
        let metadata = fs::symlink_metadata(&marker).map_err(|_| "无法检查目录标记。")?;
        if is_link(&metadata) || !metadata.is_file() || metadata.len() > 200 {
            return Err("目录标记无效，已拒绝操作。".into());
        }
        let value = fs::read_to_string(&marker).map_err(|_| "无法读取目录标记。")?;
        if value != expected {
            return Err("该目录不属于本应用，已拒绝操作。".into());
        }
    } else {
        if fs::read_dir(&path)
            .map_err(|_| "无法读取目录。")?
            .next()
            .is_some()
        {
            return Err("自有子目录已存在且含未知数据，不能接管。".into());
        }
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&marker)
            .map_err(|_| "无法写入目录标记。")?;
        file.write_all(expected.as_bytes())
            .and_then(|_| file.sync_all())
            .map_err(|_| "无法保存目录标记。")?;
    }
    Ok(path)
}

// 配置固定保存于应用配置目录，和歌单、账户及下载记录使用不同文件。
fn config_path(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_config_dir()
        .map_err(|_| "无法取得应用配置目录。")?;
    Ok(directory(&base)?.join("storage-v1.json"))
}

// 原子替换本应用的目录配置，不触碰其他偏好文件。
fn save_config(app: &AppHandle, config: &StorageConfig) -> Result<(), String> {
    let path = config_path(app)?;
    if path.exists() {
        let metadata = fs::symlink_metadata(&path).map_err(|_| "无法检查存储配置。")?;
        if is_link(&metadata) || !metadata.is_file() {
            return Err("存储配置不是普通文件。".into());
        }
    }
    let temporary = path.with_file_name(format!(".storage-{}.part", nonce()));
    let data = serde_json::to_vec(config).map_err(|_| "无法编码目录配置。")?;
    let mut created = false;
    let result = (|| {
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temporary)
            .map_err(|_| "无法写入目录配置。")?;
        created = true;
        file.write_all(&data)
            .and_then(|_| file.sync_all())
            .map_err(|_| "无法保存目录配置。")?;
        fs::rename(&temporary, &path).map_err(|_| "无法提交目录配置。".to_string())
    })();
    if result.is_err() && created {
        let _ = fs::remove_file(&temporary);
    }
    result
}

// 新配置按应用身份使用默认缓存与下载目录；损坏配置明确失败，不重置已选目录。
fn load_config_unlocked(app: &AppHandle) -> Result<StorageConfig, String> {
    let path = config_path(app)?;
    if path.exists() {
        let metadata = fs::symlink_metadata(&path).map_err(|_| "无法检查存储配置。")?;
        if is_link(&metadata) || !metadata.is_file() || metadata.len() > 32768 {
            return Err("存储配置无效。".into());
        }
        let data = fs::read(&path).map_err(|_| "无法读取存储配置。")?;
        return serde_json::from_slice(&data)
            .map_err(|_| "存储配置损坏，请检查 storage-v1.json。".into());
    }
    let cache = app
        .path()
        .app_cache_dir()
        .map_err(|_| "无法取得应用缓存目录。")?;
    let download_folder = if cfg!(desktop) && tauri::is_dev() {
        "MiraiPlayer Dev"
    } else {
        "MiraiPlayer"
    };
    let downloads = app
        .path()
        .download_dir()
        .map_err(|_| "系统没有可用的下载目录，请选择目录。")?
        .join(download_folder);
    let config = normalize_config(StorageConfig {
        cache_directory: display_path(&cache),
        download_directory: display_path(&downloads),
    })?;
    save_config(app, &config)?;
    Ok(config)
}

// 校验配置与有效目录，下载不能放进会被清理的音频缓存子目录。
fn normalize_config(config: StorageConfig) -> Result<StorageConfig, String> {
    let cache = directory(Path::new(&config.cache_directory))?;
    let downloads = directory(Path::new(&config.download_directory))?;
    let audio = owned_directory(&cache, CACHE_FOLDER)?;
    if downloads.starts_with(&audio) {
        return Err("下载目录不能放在可清理的音频缓存中。".into());
    }
    owned_directory(&downloads, DOWNLOAD_FOLDER)?;
    Ok(StorageConfig {
        cache_directory: display_path(&cache),
        download_directory: display_path(&downloads),
    })
}

// 所有配置读取使用短锁；网络下载不占用统计和读取的锁。
fn config_for(app: &AppHandle) -> Result<StorageConfig, String> {
    let state = app.state::<StorageState>();
    let _guard = state.mutation.lock().map_err(|_| "存储状态异常。")?;
    normalize_config(load_config_unlocked(app)?)
}

// 缓存文件只允许固定命名的音频条目，不递归处理子目录和未知文件。
fn cache_file_name(name: &str) -> bool {
    name.strip_prefix("audio-")
        .and_then(|value| value.strip_suffix(".cache"))
        .is_some_and(|hash| hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

// 统计或清理固定自有音频目录中的普通缓存条目；链接、账户和下载都不进入候选。
fn cache_candidates(root: &Path) -> Result<Vec<(PathBuf, u64)>, String> {
    let mut result = Vec::new();
    for entry in fs::read_dir(root).map_err(|_| "无法读取缓存目录。")? {
        let entry = entry.map_err(|_| "无法读取缓存条目。")?;
        if !cache_file_name(&entry.file_name().to_string_lossy()) {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).map_err(|_| "无法检查缓存条目。")?;
        if !is_link(&metadata) && metadata.is_file() {
            result.push((entry.path(), metadata.len()));
        }
    }
    Ok(result)
}

// 文件名始终由平台标识和清理后的歌曲信息生成，不接受任意相对路径。
fn clean_name(value: &str, limit: usize) -> String {
    let value: String = value
        .chars()
        .map(|c| {
            if c.is_control() || "<>:\"/\\|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .take(limit)
        .collect();
    let value = value.trim_matches([' ', '.']).to_owned();
    if value.is_empty() {
        "Untitled".into()
    } else {
        value
    }
}

// 曲目标识限制为上游实际使用的数字或哈希，防止路径注入。
fn valid_identity(platform: &str, id: &str) -> bool {
    matches!(platform, "netease" | "kugou" | "kuwo")
        && !id.is_empty()
        && id.len() <= 40
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

// 列表和补图共用单条记录校验，旧记录没有缩略图时读取同平台同曲目的离线副本。
fn read_download_record(root: &Path, path: &Path) -> Option<DownloadedTrack> {
    let metadata = fs::symlink_metadata(path).ok()?;
    if is_link(&metadata) || !metadata.is_file() || metadata.len() > 48 * 1024 {
        return None;
    }
    let mut data = Vec::new();
    File::open(path)
        .ok()?
        .take(48 * 1024 + 1)
        .read_to_end(&mut data)
        .ok()?;
    if data.len() > 48 * 1024 {
        return None;
    }
    let mut record = serde_json::from_slice::<DownloadedTrack>(&data).ok()?;
    if !valid_identity(&record.platform, &record.id)
        || !matches!(record.status.as_str(), "full" | "preview" | "unknown")
    {
        return None;
    }
    let file_name = Path::new(&record.file_name);
    if file_name.components().count() != 1
        || !matches!(file_name.components().next(), Some(Component::Normal(_)))
        || record
            .file_name
            .chars()
            .any(|c| matches!(c, '/' | '\\' | ':'))
    {
        return None;
    }
    let file = root.join(file_name);
    let metadata = fs::symlink_metadata(&file).ok()?;
    if is_link(&metadata)
        || !metadata.is_file()
        || metadata.len() != record.bytes
        || record.bytes < 1024
    {
        return None;
    }
    let mut prefix = [0u8; 64];
    let size = File::open(&file).ok()?.read(&mut prefix).ok()?;
    audio_extension(&prefix[..size])?;
    record.cover_url = record
        .cover_url
        .filter(|url| download_cover::valid_thumbnail(url))
        .or_else(|| download_cover::cached(path.parent()?, &record.platform, &record.id));
    record.path = display_path(&file);
    Some(record)
}

// 记录只接受本目录普通音频文件，缺失、链接和大小不匹配都不会显示为已下载。
fn downloads_for(config: &StorageConfig) -> Result<Vec<DownloadedTrack>, String> {
    let root = directory(Path::new(&config.download_directory))?;
    let records = owned_directory(&root, DOWNLOAD_FOLDER)?;
    let mut downloads = Vec::new();
    for entry in fs::read_dir(records).map_err(|_| "无法读取下载记录。")? {
        let entry = entry.map_err(|_| "无法读取下载记录。")?;
        let path = entry.path();
        if path.extension().and_then(|v| v.to_str()) != Some("json") {
            continue;
        }
        if let Some(record) = read_download_record(&root, &path) {
            downloads.push(record);
        }
    }
    downloads.sort_by_key(|record| std::cmp::Reverse(record.downloaded_at));
    Ok(downloads)
}

// 统计仅来自已验证文件，绝不把本机歌单/账户或任意选择目录都算成缓存。
fn info_for(config: &StorageConfig) -> Result<StorageInfo, String> {
    let cache = directory(Path::new(&config.cache_directory))?;
    let audio = owned_directory(&cache, CACHE_FOLDER)?;
    let candidates = cache_candidates(&audio)?;
    let downloads = downloads_for(config)?;
    Ok(StorageInfo {
        supported: true,
        cache_directory: config.cache_directory.clone(),
        audio_cache_directory: display_path(&audio),
        download_directory: config.download_directory.clone(),
        cache_bytes: candidates.iter().map(|(_, n)| n).sum(),
        cache_files: candidates.len() as u64,
        download_bytes: downloads.iter().map(|item| item.bytes).sum(),
        download_count: downloads.len(),
    })
}

// 支持的请求音质只表达愿望，不代表会员权限或实际音质。
fn valid_quality(value: Option<&str>) -> bool {
    value.is_none_or(|quality| {
        matches!(
            quality,
            "standard"
                | "higher"
                | "exhigh"
                | "lossless"
                | "hires"
                | "jyeffect"
                | "sky"
                | "jymaster"
                | "vivid"
                | "dolby"
        )
    })
}

// 按响应的文件头确定扩展名，拒绝 HTML/JSON 错误页伪装音频。
fn audio_extension(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"fLaC") {
        Some("flac")
    } else if bytes.starts_with(b"OggS") {
        Some("ogg")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WAVE") {
        Some("wav")
    } else if bytes.get(4..8) == Some(b"ftyp") {
        Some("m4a")
    } else if bytes.starts_with(b"ID3") {
        Some("mp3")
    } else if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] & 0xf6 == 0xf0 {
        Some("aac")
    } else if bytes.len() >= 2
        && bytes[0] == 0xff
        && bytes[1] & 0xe0 == 0xe0
        && bytes[1] & 0x06 != 0
    {
        Some("mp3")
    } else {
        None
    }
}

// 发布下载时绝不替换已有目标；Windows 使用不含 REPLACE_EXISTING 的原子移动。
fn publish_part(from: &Path, to: &Path) -> Result<(), String> {
    if to.exists() {
        return Err("目标文件已存在，已保留原文件。".into());
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Storage::FileSystem::{MOVEFILE_WRITE_THROUGH, MoveFileExW};
        let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
        let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
            return Err("无法原子保存下载，现有文件不会被覆盖。".into());
        }
    }
    #[cfg(not(windows))]
    {
        fs::hard_link(from, to).map_err(|_| "无法原子保存下载，现有文件不会被覆盖。")?;
        fs::remove_file(from).map_err(|_| "音频已保存，但临时链接清理失败。")?;
    }
    Ok(())
}

// 下载队列使用的任务标识仅用于控制当前任务。
fn valid_task_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

// 取消可以中止等待网络响应或下一批音频字节。
async fn download_request<T>(
    job: &DownloadJob,
    request: impl Future<Output = Result<T, reqwest::Error>>,
    error: &'static str,
) -> Result<T, String> {
    tokio::select! {
        biased;
        _ = job.wait_cancelled() => Err(DOWNLOAD_CANCELLED_MESSAGE.into()),
        result = request => result.map_err(|_| error.into()),
    }
}

// 预留唯一原生下载槽位，在任务结束前禁止切换存储目录。
async fn download_track(
    app: &AppHandle,
    input: DownloadInput,
    task_id: Option<String>,
    progress: Option<Channel<DownloadProgress>>,
) -> Result<DownloadedTrack, String> {
    if [&input.title, &input.artist, &input.album]
        .iter()
        .any(|value| value.chars().any(char::is_control))
        || !valid_identity(&input.platform, &input.id)
        || !valid_quality(input.quality.as_deref())
        || input.title.len() > 4096
        || input.artist.len() > 4096
        || input.album.len() > 4096
    {
        return Err("歌曲标识、音质或元数据无效。".into());
    }
    if task_id.as_deref().is_some_and(|id| !valid_task_id(id)) {
        return Err("下载任务标识无效。".into());
    }
    let state = app.state::<StorageState>();
    let access = download_access::Access::for_app(app, &state)?;
    access.require_grant()?;
    let job = Arc::new(DownloadJob::new(task_id));
    let _download = {
        let _lock = state.mutation.lock().map_err(|_| "存储状态异常。")?;
        let mut active = state.downloading.lock().map_err(|_| "下载状态异常。")?;
        if active.is_some() {
            return Err("已有歌曲正在下载，请等待完成。".into());
        }
        *active = Some(job.clone());
        DownloadGuard(app.clone())
    };
    let report = |received_bytes, total_bytes, retry_attempt| {
        if let Some(channel) = &progress {
            let _ = channel.send(DownloadProgress {
                received_bytes,
                total_bytes,
                retry_attempt,
            });
        }
    };
    report(0, None, None);
    let result = match config_for(app) {
        Ok(config) => fetch_download(&access, &config, input, &job, report).await,
        Err(error) => Err(error),
    };
    job.close()?;
    result
}

#[derive(Debug)]
struct AudioMetadata {
    expected: Option<u64>,
    status: String,
    quality: Option<String>,
}

// 在读取首块数据前验证响应，记录原始长度，避免将剩余长度误当作完整文件大小。
fn audio_metadata(response: &reqwest::Response) -> Result<AudioMetadata, String> {
    if response.headers().contains_key("content-range") {
        return Err("音频响应不是完整文件，未保存下载。".into());
    }
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !(content_type.starts_with("audio/") || content_type == "application/octet-stream") {
        return Err("平台响应不是音频文件。".into());
    }
    if response
        .headers()
        .get("content-encoding")
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value != "identity")
    {
        return Err("音频响应使用了不支持的内容编码。".into());
    }
    let expected = response.content_length();
    if expected.is_some_and(|size| !(1024..=MAX_AUDIO_BYTES).contains(&size)) {
        return Err("音频文件为空、过小或超过 512MB 限制。".into());
    }
    // 专用下载接口必须明确标注上游音频范围，不能从请求档位推断整曲。
    let status = response
        .headers()
        .get("x-mirai-playback-status")
        .and_then(|value| value.to_str().ok())
        .filter(|value| matches!(*value, "full" | "preview" | "unknown"))
        .ok_or("下载服务没有返回有效的音频范围。")?
        .to_owned();
    let quality = response
        .headers()
        .get("x-mirai-quality")
        .and_then(|value| value.to_str().ok())
        .filter(|value| valid_quality(Some(value)))
        .map(str::to_owned);
    Ok(AudioMetadata {
        expected,
        status,
        quality,
    })
}

// 仅当标签副本可同步且仍能被下载记录识别时，才采用它的实际大小和内容。
fn tagged_audio_size(
    mut source: File,
    mut output: File,
    extension: &str,
    tags: download_tags::AudioTags,
    original_size: u64,
) -> Option<u64> {
    source.rewind().ok()?;
    if std::io::copy(&mut source, &mut output).ok()? != original_size {
        return None;
    }
    tags.save(&mut output).ok()?;
    let size = output.metadata().ok()?.len();
    let mut prefix = [0; 64];
    output.rewind().ok()?;
    output.read_exact(&mut prefix).ok()?;
    if !(1024..=MAX_AUDIO_BYTES).contains(&size) || audio_extension(&prefix) != Some(extension) {
        return None;
    }
    output.sync_all().ok()?;
    Some(size)
}

// 首块数据到达后才创建暂存文件；传输中断不重发请求，也不把两次响应拼接到一起。
async fn fetch_download(
    access: &download_access::Access<'_>,
    config: &StorageConfig,
    mut input: DownloadInput,
    job: &DownloadJob,
    report: impl Fn(u64, Option<u64>, Option<u8>),
) -> Result<DownloadedTrack, String> {
    let (
        mut response,
        first,
        AudioMetadata {
            expected,
            status,
            quality,
        },
    ) = access
        .audio(&input, job, |retry| report(0, None, Some(retry)))
        .await?;
    // 收到响应即释放临时授权，后续传输和元数据写入只使用曲目信息。
    drop(input.playback.take());
    if expected.is_some() {
        report(0, expected, None);
    }
    let root = directory(Path::new(&config.download_directory))?;
    let records = owned_directory(&root, DOWNLOAD_FOLDER)?;
    let token = nonce();
    let part = records.join(format!("{token}.part"));
    let tagged_part = records.join(format!("{token}.tagged.part"));
    let record_part = records.join(format!("{token}.json.part"));
    let mut part_created = false;
    let mut tagged_created = false;
    let mut record_created = false;
    let result = async {
        let mut file = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&part)
            .map_err(|_| "无法创建下载临时文件。")?;
        part_created = true;
        let mut total = 0u64;
        let mut prefix = Vec::new();
        let mut reported: Option<Instant> = None;
        // 首块和后续字节使用相同的边界检查、文件头识别与进度节流。
        let mut append = |chunk: &[u8]| -> Result<(), String> {
            total += chunk.len() as u64;
            if total > MAX_AUDIO_BYTES {
                return Err("音频超过 512MB 限制，已停止下载。".into());
            }
            if expected.is_some_and(|bytes| total > bytes) {
                return Err("下载字节数不完整，未标记完成。".into());
            }
            if prefix.len() < 64 {
                prefix.extend_from_slice(&chunk[..chunk.len().min(64 - prefix.len())]);
            }
            file.write_all(chunk)
                .map_err(|_| "下载目录写入失败，请检查剩余空间。")?;
            if reported.is_none_or(|sent| sent.elapsed() >= Duration::from_millis(100)) {
                report(total, expected, None);
                reported = Some(Instant::now());
            }
            Ok(())
        };
        append(&first)?;
        drop(first);
        while let Some(chunk) =
            download_request(job, response.chunk(), "音频下载中断，未标记完成。").await?
        {
            append(&chunk)?;
        }
        if total < 1024 || expected.is_some_and(|expected| expected != total) {
            return Err("下载字节数不完整，未标记完成。".into());
        }
        let extension = audio_extension(&prefix).ok_or("无法识别有效音频文件头，未标记完成。")?;
        report(total, expected, None);
        file.sync_all().map_err(|_| "无法同步音频文件。")?;
        // 在工作线程解析原标签和嵌图，不阻塞其他下载控制或播放事件。
        let mut original = tokio::task::spawn_blocking(move || {
            let tags = download_tags::AudioTags::read(&mut file, extension).ok()?;
            let thumbnail = tags.artwork().and_then(download_cover::embedded_thumbnail);
            Some((file, tags, thumbnail))
        })
        .await
        .ok()
        .flatten();
        let embedded = original.as_mut().and_then(|(_, tags, thumbnail)| {
            tags.fill_missing(&mut input);
            thumbnail.take()
        });
        let cover = if embedded.is_none() {
            download_cover::load(&input, job).await
        } else {
            None
        };
        if job.phase.load(Ordering::Acquire) == DOWNLOAD_CANCELLED {
            return Err(DOWNLOAD_CANCELLED_MESSAGE.into());
        }
        // 标签解析、写盘或校验失败时，保留已校验的原始音频。
        let tagged_size = if let Some((file, mut tags, _)) = original
            && tags.supplement(&input, cover.as_ref().map(|c| c.artwork.as_slice()))
            && let Ok(output) = OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&tagged_part)
        {
            tagged_created = true;
            tokio::task::spawn_blocking(move || {
                tagged_audio_size(file, output, extension, tags, total)
            })
            .await
            .ok()
            .flatten()
        } else {
            None
        };
        let name = format!(
            "{} - {} [{}-{}-{token}].{extension}",
            clean_name(&input.title, 40),
            clean_name(&input.artist, 20),
            input.platform,
            input.id
        );
        let destination = root.join(&name);
        let record = DownloadedTrack {
            key: format!("{}:{}:{token}", input.platform, input.id),
            platform: input.platform.clone(),
            id: input.id.clone(),
            title: input.title.clone(),
            artist: input.artist.clone(),
            album: input.album.clone(),
            cover_url: embedded.or_else(|| cover.map(|cover| cover.thumbnail)),
            file_name: name,
            path: display_path(&destination),
            bytes: tagged_size.unwrap_or(total),
            downloaded_at: timestamp(),
            status,
            quality,
        };
        let json = serde_json::to_vec(&record).map_err(|_| "无法编码下载记录。")?;
        let mut metadata = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&record_part)
            .map_err(|_| "无法写入下载记录。")?;
        record_created = true;
        metadata
            .write_all(&json)
            .and_then(|_| metadata.sync_all())
            .map_err(|_| "无法保存下载记录。")?;
        drop(metadata);
        access.require_grant()?;
        job.close()?;
        if tagged_size.is_some() {
            publish_part(&tagged_part, &destination)?;
            tagged_created = false;
        } else {
            publish_part(&part, &destination)?;
            part_created = false;
        }
        publish_part(&record_part, &records.join(format!("{token}.json")))
            .map_err(|_| "音频已保存，但下载记录提交失败；请打开下载目录检查。".to_string())?;
        record_created = false;
        Ok(record)
    }
    .await;
    // 只删除本请求 create_new 创建的临时文件，从不删除已发布的下载文件。
    if part_created {
        let _ = fs::remove_file(&part);
    }
    if tagged_created {
        let _ = fs::remove_file(&tagged_part);
    }
    if record_created {
        let _ = fs::remove_file(&record_part);
    }
    result
}

// 原生统计在工作线程运行，不阻塞主窗口的播放与交互。
#[tauri::command]
pub(crate) async fn get_storage_info(app: AppHandle) -> Result<StorageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || info_for(&config_for(&app)?))
        .await
        .map_err(|_| "读取存储统计失败。".to_string())?
}

// 下载进行中不允许切换配置，旧下载与歌单账户均保留不动。
#[tauri::command]
pub(crate) async fn update_storage_config(
    app: AppHandle,
    config: StorageConfigUpdate,
) -> Result<StorageInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let _lock = state.mutation.lock().map_err(|_| "存储状态异常。")?;
        if state
            .downloading
            .lock()
            .map_err(|_| "下载状态异常。")?
            .is_some()
        {
            return Err("下载进行中不能切换目录。".into());
        }
        let old = load_config_unlocked(&app)?;
        let old_cache_directory = old.cache_directory.clone();
        let next = normalize_config(StorageConfig {
            cache_directory: config.cache_directory.unwrap_or(old.cache_directory),
            download_directory: config.download_directory.unwrap_or(old.download_directory),
        })?;
        save_config(&app, &next)?;
        if next.cache_directory != old_cache_directory {
            state.playback_cache.invalidate();
        }
        info_for(&next)
    })
    .await
    .map_err(|_| "更新存储配置失败。".to_string())?
}

// 系统目录选择取消时返回空值，不擅自覆盖已保存配置。
#[tauri::command]
pub(crate) async fn choose_storage_directory(
    app: AppHandle,
    kind: String,
) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = config_for(&app)?;
        let (title, current) = match kind.as_str() {
            "cache" => ("选择 MiraiPlayer 缓存目录", config.cache_directory),
            "download" => ("选择 MiraiPlayer 下载目录", config.download_directory),
            _ => return Err("未知目录类型。".into()),
        };
        app.dialog()
            .file()
            .set_title(title)
            .set_directory(current)
            .blocking_pick_folder()
            .map(|file| {
                file.into_path()
                    .map(|path| display_path(&path))
                    .map_err(|_| "所选目录无效。".to_string())
            })
            .transpose()
    })
    .await
    .map_err(|_| "目录选择失败。".to_string())?
}

// 仅将已校验真实目录交给系统文件管理器，不执行 shell 拼接。
#[tauri::command]
pub(crate) async fn open_storage_directory(app: AppHandle, kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let config = config_for(&app)?;
        let path = match kind.as_str() {
            "cache" => owned_directory(Path::new(&config.cache_directory), CACHE_FOLDER)?,
            "download" => directory(Path::new(&config.download_directory))?,
            _ => return Err("未知目录类型。".into()),
        };
        app.opener()
            .open_path(display_path(&path), None::<&str>)
            .map_err(|_| "无法打开目录。".to_string())
    })
    .await
    .map_err(|_| "打开目录失败。".to_string())?
}

// 清理不递归、不跟随链接，只允许本应用拥有且名称匹配的音频缓存。
#[tauri::command]
pub(crate) async fn clear_audio_cache(app: AppHandle) -> Result<CacheClearResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let _lock = state.mutation.lock().map_err(|_| "存储状态异常。")?;
        let config = normalize_config(load_config_unlocked(&app)?)?;
        let root = owned_directory(Path::new(&config.cache_directory), CACHE_FOLDER)?;
        state.playback_cache.invalidate();
        playback_cache::clear_temporary_files(&root);
        let candidates = cache_candidates(&root)?;
        let mut result = CacheClearResult {
            removed_files: 0,
            removed_bytes: 0,
        };
        for (file, bytes) in candidates {
            let metadata = fs::symlink_metadata(&file).map_err(|_| "无法复核缓存条目。")?;
            if is_link(&metadata) || !metadata.is_file() || file.parent() != Some(root.as_path()) {
                continue;
            }
            fs::remove_file(&file).map_err(|_| "部分缓存无法清理，请关闭占用它的操作后重试。")?;
            result.removed_files += 1;
            result.removed_bytes += bytes;
        }
        Ok(result)
    })
    .await
    .map_err(|_| "缓存清理失败。".to_string())?
}

// 元数据列表仅返回仍然存在的实际下载文件。
#[tauri::command]
pub(crate) async fn list_downloads(app: AppHandle) -> Result<Vec<DownloadedTrack>, String> {
    tauri::async_runtime::spawn_blocking(move || downloads_for(&config_for(&app)?))
        .await
        .map_err(|_| "读取下载列表失败。".to_string())?
}

// 只允许已授权的主窗为有效下载补图，限制并发，禁止直接传入任意文件路径。
#[tauri::command]
pub(crate) async fn cache_download_cover(
    window: WebviewWindow,
    key: String,
    cover_url: String,
) -> Result<Option<String>, String> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(3);
    if window.label() != "main" || key.len() > 192 || cover_url.len() > 2048 {
        return Err("下载封面请求无效。".into());
    }
    let _permit = SLOTS.acquire().await.map_err(|_| "封面任务已结束。")?;
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<StorageState>();
        let access = download_access::Access::for_app(&app, &state)?;
        access.require_grant()?;
        let (records, record) = download_cover::target(&config_for(&app)?, &key)?;
        if record.cover_url.is_some() {
            return Ok(record.cover_url);
        }
        let Some(jpeg) = tauri::async_runtime::block_on(download_cover::fetch_thumbnail(
            &record.platform,
            &cover_url,
        )) else {
            return Ok(None);
        };
        // 网络等待期间可能切换目录、锁定设备或移走歌曲，写入前重新核实。
        let _lock = state.mutation.lock().map_err(|_| "存储状态异常。")?;
        access.require_grant()?;
        let (current, latest) = download_cover::target(&load_config_unlocked(&app)?, &key)?;
        if current != records || latest.file_name != record.file_name {
            return Ok(None);
        }
        if latest.cover_url.is_some() {
            return Ok(latest.cover_url);
        }
        Ok(download_cover::save(
            &records,
            &record.platform,
            &record.id,
            &jpeg,
        ))
    })
    .await
    .map_err(|_| "下载封面工作线程失败。".to_string())?
}

// 仅主窗口可启动后台下载，异步 HTTP 响应允许取消网络等待。
#[tauri::command]
pub(crate) async fn download_catalog_track(
    app: AppHandle,
    webview: Webview,
    input: DownloadInput,
    task_id: Option<String>,
    on_progress: Option<JavaScriptChannelId>,
) -> Result<DownloadedTrack, String> {
    if webview.label() != "main" {
        return Err("仅主窗口可下载歌曲。".into());
    }
    let on_progress = on_progress.map(|id| id.channel_on(webview));
    tauri::async_runtime::spawn_blocking(move || {
        tauri::async_runtime::block_on(download_track(&app, input, task_id, on_progress))
    })
    .await
    .map_err(|_| "下载工作线程失败。".to_string())?
}

// 只取消匹配任务 ID 的活动下载，提交开始后由原结果确认。
#[tauri::command]
pub(crate) fn cancel_catalog_download(
    app: AppHandle,
    window: WebviewWindow,
    task_id: String,
) -> bool {
    if window.label() != "main" || !valid_task_id(&task_id) {
        return false;
    }
    app.state::<StorageState>()
        .downloading
        .lock()
        .ok()
        .and_then(|active| active.clone())
        .is_some_and(|job| job.task_id.as_deref() == Some(&task_id) && job.cancel())
}
