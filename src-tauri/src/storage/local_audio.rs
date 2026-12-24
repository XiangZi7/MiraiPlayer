use super::playback_cache::{empty_response, read_media_file};
use super::{audio_extension, config_for, directory, downloads_for, is_link, nonce};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};
use tauri::async_runtime::spawn_blocking;
use tauri::http::{Method, Request, Response, StatusCode, header};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, WebviewWindow, Wry};
use tauri_plugin_dialog::DialogExt;
use tokio::sync::Semaphore;

mod replay_gain;

const INDEX_NAME: &str = "local-audio-v1.json";
const INDEX_LIMIT: u64 = 32 * 1024 * 1024;
const FORMATS: &[&str] = &["mp3", "flac", "aac", "m4a", "wav", "ogg", "opus"];
const MAX_FULL_RESPONSE: u64 = 64 * 1024 * 1024;
const TICKET_LIMIT: usize = 16;
const TICKET_IDLE: Duration = Duration::from_secs(6 * 60 * 60);
const AUDIO_UNAVAILABLE: &str = "本机音频不可用，请检查文件位置或重新定位。";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FileStamp {
    volume: u64,
    identity: [u8; 16],
    bytes: u64,
    modified: SystemTime,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AudioRecord {
    id: String,
    path: PathBuf,
    stamp: FileStamp,
    title: String,
    file_name: String,
    format: String,
    artist: Option<String>,
    album: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    cover_url: Option<String>,
    status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LocalAudioTrack {
    id: String,
    title: String,
    file_name: String,
    format: String,
    bytes: u64,
    available: bool,
    artist: Option<String>,
    album: Option<String>,
    cover_url: Option<String>,
    status: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenedLocalAudio {
    ticket: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    replay_gain: Option<replay_gain::ReplayGain>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum PickerKind {
    Files,
    Folder,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PickedAudio {
    tracks: Vec<LocalAudioTrack>,
    skipped_count: usize,
}

struct Ticket {
    record: AudioRecord,
    used_at: Instant,
}

pub(crate) struct LocalAudioState {
    tickets: Mutex<HashMap<String, Ticket>>,
    picking: AtomicBool,
    readers: Arc<Semaphore>,
}

impl Default for LocalAudioState {
    // 限制本地媒体同时读取的请求数量。
    fn default() -> Self {
        Self {
            tickets: Mutex::new(HashMap::new()),
            picking: AtomicBool::new(false),
            readers: Arc::new(Semaphore::new(4)),
        }
    }
}

struct PickerGuard<'a>(&'a AtomicBool);

impl Drop for PickerGuard<'_> {
    // 取消、失败或完成后都释放原生选择器。
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

// 文件、文件夹和重新定位共用唯一原生对话框，退出后立即释放占用。
fn claim_picker(state: &LocalAudioState) -> Result<PickerGuard<'_>, String> {
    state
        .picking
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| "已有本地音频选择窗口打开。")?;
    Ok(PickerGuard(&state.picking))
}

// 只允许使用主播放器窗口中的本地音频功能。
fn require_main(window: &WebviewWindow) -> Result<(), String> {
    (window.label() == "main")
        .then_some(())
        .ok_or_else(|| "请在主播放器窗口操作本地音频。".into())
}

// 本地曲目 ID 和媒体票据都采用不可猜测的 128 位标识。
fn random_id() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).map_err(|_| "无法生成本地音频标识。")?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

// 原生命令和协议只接收固定形态的曲目 ID 或票据。
fn valid_id(value: &str) -> bool {
    value.len() == 32
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

// 检查路径和祖先目录，拒绝设备、数据流、链接和重解析点。
fn checked_metadata(path: &Path) -> io::Result<Metadata> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidInput, "invalid local audio path");
    if !path.is_absolute()
        || path.to_str().is_none()
        || path.components().any(|component| match component {
            Component::ParentDir | Component::CurDir => true,
            Component::Normal(name) => name.to_string_lossy().contains(':'),
            #[cfg(windows)]
            Component::Prefix(prefix) => matches!(
                prefix.kind(),
                std::path::Prefix::DeviceNS(_) | std::path::Prefix::Verbatim(_)
            ),
            _ => false,
        })
    {
        return Err(invalid());
    }
    for parent in path.ancestors().skip(1) {
        let info = fs::symlink_metadata(parent)?;
        if !info.is_dir() || is_link(&info) {
            return Err(invalid());
        }
    }
    let info = fs::symlink_metadata(path)?;
    if is_link(&info) || !(info.is_file() || info.is_dir()) {
        return Err(invalid());
    }
    Ok(info)
}

// 打开现有普通文件时禁止读取路径尾部的链接或重解析点。
fn regular_options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    options
}

// 从文件句柄取得卷和文件 ID，避免把同名替换文件当作原曲目。
#[cfg(windows)]
fn identity(file: &File, _metadata: &Metadata) -> io::Result<(u64, [u8; 16])> {
    use std::mem::size_of;
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO, FileIdInfo, GetFileInformationByHandle,
        GetFileInformationByHandleEx,
    };

    let mut info = FILE_ID_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileIdInfo,
            (&mut info as *mut FILE_ID_INFO).cast(),
            size_of::<FILE_ID_INFO>() as u32,
        )
    } != 0
    {
        return Ok((info.VolumeSerialNumber, info.FileId.Identifier));
    }
    let mut fallback = BY_HANDLE_FILE_INFORMATION::default();
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut fallback) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let index = (u64::from(fallback.nFileIndexHigh) << 32) | u64::from(fallback.nFileIndexLow);
    let key = u128::from(index).to_le_bytes();
    Ok((u64::from(fallback.dwVolumeSerialNumber), key))
}

// 从文件句柄的设备号和 inode 验证 Unix 文件来源。
#[cfg(unix)]
fn identity(_file: &File, metadata: &Metadata) -> io::Result<(u64, [u8; 16])> {
    use std::os::unix::fs::MetadataExt;
    Ok((metadata.dev(), u128::from(metadata.ino()).to_le_bytes()))
}

// 获取真实文件的稳定身份、大小与修改时间。
fn stamp(file: &File) -> io::Result<FileStamp> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let (volume, identity) = identity(file, &metadata)?;
    Ok(FileStamp {
        volume,
        identity,
        bytes: metadata.len(),
        modified: metadata.modified()?,
    })
}

// 读取前校验打开的 Windows 句柄仍指向已授权的规范路径。
#[cfg(windows)]
fn same_open_file(file: &File, path: &Path, _after: &Metadata) -> bool {
    use std::ffi::OsString;
    use std::os::windows::{ffi::OsStringExt, io::AsRawHandle};
    use windows_sys::Win32::Storage::FileSystem::GetFinalPathNameByHandleW;

    let length =
        unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), std::ptr::null_mut(), 0, 0) };
    if length == 0 || length > 32_768 {
        return false;
    }
    let mut name = vec![0u16; length as usize];
    let written =
        unsafe { GetFinalPathNameByHandleW(file.as_raw_handle(), name.as_mut_ptr(), length, 0) };
    written > 0
        && written < length
        && Path::new(&OsString::from_wide(&name[..written as usize])) == path
}

// 读取前匹配 Unix 文件句柄和已授权路径的身份。
#[cfg(unix)]
fn same_open_file(file: &File, _path: &Path, after: &Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    file.metadata()
        .is_ok_and(|metadata| metadata.dev() == after.dev() && metadata.ino() == after.ino())
}

// 读取前复核路径仍为最初选定的普通文件。
fn open_regular(path: &Path) -> io::Result<File> {
    if !checked_metadata(path)?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let file = regular_options().open(path)?;
    let after = checked_metadata(path)?;
    let opened = file.metadata()?;
    if !after.is_file()
        || !opened.is_file()
        || is_link(&opened)
        || !same_open_file(&file, path, &after)
    {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    Ok(file)
}

// 只识别当前播放器支持的音频扩展名。
fn candidate_format(path: &Path) -> Option<String> {
    let format = path.extension()?.to_str()?.to_ascii_lowercase();
    FORMATS.contains(&format.as_str()).then_some(format)
}

// 以音频文件头核对格式，拒绝只改了扩展名的文件。
fn has_audio_header(format: &str, prefix: &[u8]) -> bool {
    match format {
        "opus" => {
            prefix.starts_with(b"OggS")
                && prefix.get(26).is_some_and(|segments| {
                    prefix
                        .get(27 + usize::from(*segments)..)
                        .is_some_and(|body| body.starts_with(b"OpusHead"))
                })
        }
        "wav" if prefix.starts_with(b"RF64") => prefix.get(8..12) == Some(b"WAVE"),
        _ => audio_extension(prefix) == Some(format),
    }
}

// 从已验证文件读出首部和文件身份，后续只通过该身份授权。
fn inspect(path: &Path, format: &str) -> io::Result<(File, FileStamp)> {
    let mut file = open_regular(path)?;
    let initial = stamp(&file)?;
    let mut prefix = [0; 512];
    let size = usize::try_from(initial.bytes.min(prefix.len() as u64))
        .map_err(|_| io::ErrorKind::InvalidData)?;
    file.read_exact(&mut prefix[..size])?;
    if size == 0 || !has_audio_header(format, &prefix[..size]) || stamp(&file)? != initial {
        return Err(io::ErrorKind::InvalidData.into());
    }
    Ok((file, initial))
}

// 把原生选择结果转为不含路径的曲目资料，未知标签保留空值。
fn prepare(path: &Path, folder: Option<&Path>) -> Option<AudioRecord> {
    let format = candidate_format(path)?;
    if !checked_metadata(path).ok()?.is_file() {
        return None;
    }
    let path = fs::canonicalize(path).ok()?;
    if folder.is_some_and(|root| !path.starts_with(root)) {
        return None;
    }
    let (_, stamp) = inspect(&path, &format).ok()?;
    Some(AudioRecord {
        id: String::new(),
        title: path.file_stem()?.to_str()?.to_owned(),
        file_name: path.file_name()?.to_str()?.to_owned(),
        path,
        stamp,
        format,
        artist: None,
        album: None,
        cover_url: None,
        status: None,
    })
}

// 只为曲库返回展示所需的资料和当前文件可用性。
fn track(record: &AudioRecord, available: bool) -> LocalAudioTrack {
    LocalAudioTrack {
        id: record.id.clone(),
        title: record.title.clone(),
        file_name: record.file_name.clone(),
        format: record.format.clone(),
        bytes: record.stamp.bytes,
        available,
        artist: record.artist.clone(),
        album: record.album.clone(),
        cover_url: record
            .cover_url
            .as_ref()
            .filter(|url| super::download_cover::valid_thumbnail(url))
            .cloned(),
        status: record.status.clone(),
    }
}

// 校验授权路径中的文件仍是原来导入的版本。
fn verified_audio(record: &AudioRecord) -> Option<File> {
    let (file, observed) = inspect(&record.path, &record.format).ok()?;
    (observed == record.stamp).then_some(file)
}

// 只在应用配置目录存放本地音频索引与进程间互斥锁。
fn index_root(app: &AppHandle) -> Result<PathBuf, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|_| "无法取得应用配置目录。")?;
    directory(&path)
}

// 按大小上限读取索引，保留其中暂时无法访问的文件授权。
fn load_index(root: &Path) -> Result<Vec<AudioRecord>, String> {
    let invalid = || "本地音频索引无效。".to_owned();
    let path = root.join(INDEX_NAME);
    let file = match open_regular(&path) {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(invalid()),
    };
    let mut data = Vec::new();
    file.take(INDEX_LIMIT + 1)
        .read_to_end(&mut data)
        .map_err(|_| invalid())?;
    if data.len() as u64 > INDEX_LIMIT {
        return Err(invalid());
    }
    let records: Vec<AudioRecord> = serde_json::from_slice(&data).map_err(|_| invalid())?;
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    if records.iter().any(|record| {
        !valid_id(&record.id)
            || !record.path.is_absolute()
            || !FORMATS.contains(&record.format.as_str())
            || record.stamp.bytes == 0
            || record.path.file_name().and_then(|name| name.to_str()) != Some(&record.file_name)
            || record
                .status
                .as_deref()
                .is_some_and(|status| !matches!(status, "full" | "preview" | "unknown"))
            || !ids.insert(&record.id)
            || !paths.insert(&record.path)
    }) {
        return Err(invalid());
    }
    Ok(records)
}

// 多个进程导入时按应用索引文件顺序提交，避免覆盖其他导入结果。
fn lock_index(root: &Path) -> Result<File, String> {
    let path = root.join(".local-audio-v1.lock");
    let error = || "无法锁定本地音频索引。".to_owned();
    let file = match regular_options().write(true).create_new(true).open(&path) {
        Ok(file) => file,
        Err(found) if found.kind() == io::ErrorKind::AlreadyExists => {
            let before = checked_metadata(&path).map_err(|_| error())?;
            if !before.is_file() {
                return Err(error());
            }
            regular_options()
                .write(true)
                .open(&path)
                .map_err(|_| error())?
        }
        Err(_) => return Err(error()),
    };
    let after = checked_metadata(&path).map_err(|_| error())?;
    let opened = file.metadata().map_err(|_| error())?;
    if !after.is_file()
        || !opened.is_file()
        || is_link(&opened)
        || !same_open_file(&file, &path, &after)
    {
        return Err(error());
    }
    file.lock().map_err(|_| error())?;
    Ok(file)
}

// 使用同目录的独占临时文件原子更新索引。
fn save_index(root: &Path, records: &[AudioRecord]) -> Result<(), String> {
    let data = serde_json::to_vec(records).map_err(|_| "无法编码本地音频索引。")?;
    if data.len() as u64 > INDEX_LIMIT {
        return Err("本地音频索引已到容量上限。".into());
    }
    let temporary = root.join(format!(".local-audio-{}.part", nonce()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|_| "无法写入本地音频索引。")?;
    let result = file.write_all(&data).and_then(|_| file.sync_all());
    drop(file);
    if result
        .and_then(|_| fs::rename(&temporary, root.join(INDEX_NAME)))
        .is_err()
    {
        let _ = fs::remove_file(&temporary);
        return Err("无法提交本地音频索引。".into());
    }
    Ok(())
}

// 重选同一路径复用曲目 ID，已经核实的下载资料随原文件保留。
fn register(root: &Path, selected: Vec<AudioRecord>) -> Result<Vec<LocalAudioTrack>, String> {
    if selected.is_empty() {
        return Ok(Vec::new());
    }
    let _lock = lock_index(root)?;
    let mut records = load_index(root)?;
    let mut positions: HashMap<PathBuf, usize> = records
        .iter()
        .enumerate()
        .map(|(index, record)| (record.path.clone(), index))
        .collect();
    let mut ids: HashSet<String> = records.iter().map(|record| record.id.clone()).collect();
    let mut entries = Vec::new();
    let mut changed = false;
    for mut record in selected {
        if let Some(&index) = positions.get(&record.path) {
            let previous = &mut records[index];
            if record.stamp != previous.stamp
                || (record.status.is_some() && previous.status.is_none())
            {
                record.id.clone_from(&previous.id);
                *previous = record;
                changed = true;
            }
            entries.push(track(previous, true));
        } else {
            record.id = random_id()?;
            while !ids.insert(record.id.clone()) {
                record.id = random_id()?;
            }
            positions.insert(record.path.clone(), records.len());
            entries.push(track(&record, true));
            records.push(record);
            changed = true;
        }
    }
    if changed {
        save_index(root, &records)?;
    }
    Ok(entries)
}

// 只允许修复不可用的既有条目，双重检查覆盖打开选择器期间文件又恢复的情况。
fn unavailable_record(records: &[AudioRecord], id: &str) -> Result<usize, String> {
    let position = records
        .iter()
        .position(|record| record.id == id)
        .ok_or("这首本机曲目不在索引中，请重新导入。")?;
    if verified_audio(&records[position]).is_some() {
        return Err("原音频文件仍可访问，无法重新定位。".into());
    }
    Ok(position)
}

// 按同一个索引锁提交新授权与票据撤销，曲目 ID 和展示资料保持不变。
fn replace_unavailable(
    root: &Path,
    id: &str,
    replacement: AudioRecord,
    state: &LocalAudioState,
) -> Result<LocalAudioTrack, String> {
    let _lock = lock_index(root)?;
    let mut records = load_index(root)?;
    let position = unavailable_record(&records, id)?;
    if records
        .iter()
        .any(|record| record.id != id && record.path == replacement.path)
    {
        return Err("这个文件已经作为另一首本机曲目导入。".into());
    }
    verified_audio(&replacement).ok_or(AUDIO_UNAVAILABLE)?;
    let previous = &mut records[position];
    // 新选文件只有标识和指纹一致时才继承平台下载的整曲或试听范围。
    if previous.status.is_some() && previous.stamp != replacement.stamp {
        previous.status = Some("unknown".into());
    }
    previous.path = replacement.path;
    previous.stamp = replacement.stamp;
    previous.file_name = replacement.file_name;
    previous.format = replacement.format;
    let result = track(previous, true);
    let mut tickets = state.tickets.lock().map_err(|_| AUDIO_UNAVAILABLE)?;
    save_index(root, &records)?;
    tickets.retain(|_, ticket| ticket.record.id != id);
    Ok(result)
}

// 只递归扫描系统选择的目录，目录链接与边界外文件均不进入索引。
fn collect_folder(
    path: &Path,
    selected: &mut Vec<AudioRecord>,
    skipped: &mut usize,
) -> Result<(), String> {
    if !checked_metadata(path).is_ok_and(|metadata| metadata.is_dir()) {
        return Err("所选文件夹不可读取或不是普通文件夹。".into());
    }
    let root = fs::canonicalize(path).map_err(|_| "无法校验所选文件夹。")?;
    let mut directories = vec![root.clone()];
    while let Some(folder) = directories.pop() {
        let directory = (|| {
            if !checked_metadata(&folder).ok()?.is_dir() {
                return None;
            }
            let path = fs::canonicalize(&folder).ok()?;
            if path != folder || !path.starts_with(&root) {
                return None;
            }
            fs::read_dir(path).ok()
        })();
        let Some(entries) = directory else {
            if folder == root {
                return Err("无法读取所选文件夹。".into());
            }
            *skipped += 1;
            continue;
        };
        for entry in entries {
            let Ok(entry) = entry else {
                *skipped += 1;
                continue;
            };
            let path = entry.path();
            if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                directories.push(path);
            } else if candidate_format(&path).is_some() {
                match prepare(&path, Some(&root)) {
                    Some(record) => selected.push(record),
                    None => *skipped += 1,
                }
            }
        }
    }
    Ok(())
}

// 按原生曲库索引恢复文件记录，并报告缺失、移动或已被替换的文件。
#[tauri::command]
pub(crate) async fn list_local_audio_tracks(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<LocalAudioTrack>, String> {
    require_main(&window)?;
    spawn_blocking(move || {
        Ok(load_index(&index_root(&app)?)?
            .into_iter()
            .map(|record| track(&record, verified_audio(&record).is_some()))
            .collect())
    })
    .await
    .map_err(|_| "无法读取本地曲库。")?
}

// 仅处理系统选择器返回的文件或目录，取消时不写本地曲库。
#[tauri::command]
pub(crate) async fn pick_local_audio_tracks(
    app: AppHandle,
    window: WebviewWindow,
    kind: PickerKind,
) -> Result<PickedAudio, String> {
    require_main(&window)?;
    spawn_blocking(move || {
        let state = app.state::<LocalAudioState>();
        let _picker = claim_picker(&state)?;
        let dialog = app.dialog().file().set_parent(&window);
        let mut selected = Vec::new();
        let mut skipped = 0;
        match kind {
            PickerKind::Files => {
                let paths = dialog
                    .set_title("选择本地音频")
                    .add_filter("音频文件", FORMATS)
                    .blocking_pick_files();
                for path in paths.into_iter().flatten() {
                    match path.into_path().ok().and_then(|path| prepare(&path, None)) {
                        Some(record) => selected.push(record),
                        None => skipped += 1,
                    }
                }
            }
            PickerKind::Folder => {
                if let Some(path) = dialog
                    .set_title("选择本地音频文件夹")
                    .blocking_pick_folder()
                {
                    let path = path.into_path().map_err(|_| "无法识别所选文件夹。")?;
                    collect_folder(&path, &mut selected, &mut skipped)?;
                    selected.sort_by(|a, b| a.path.cmp(&b.path));
                }
            }
        }
        let mut seen = HashSet::new();
        selected.retain(|record| seen.insert(record.path.clone()));
        if selected.is_empty() {
            return Ok(PickedAudio {
                tracks: Vec::new(),
                skipped_count: skipped,
            });
        }
        Ok(PickedAudio {
            tracks: register(&index_root(&app)?, selected)?,
            skipped_count: skipped,
        })
    })
    .await
    .map_err(|_| "无法导入本地音频。")?
}

// 只有原生单文件选择器能给失效条目补充授权，取消不修改索引。
#[tauri::command]
pub(crate) async fn relocate_local_audio_track(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<LocalAudioTrack>, String> {
    require_main(&window)?;
    if !valid_id(&id) {
        return Err(AUDIO_UNAVAILABLE.into());
    }
    spawn_blocking(move || {
        let root = index_root(&app)?;
        unavailable_record(&load_index(&root)?, &id)?;
        let state = app.state::<LocalAudioState>();
        let _picker = claim_picker(&state)?;
        let selected = app
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择重新定位的本机音频")
            .add_filter("音频文件", FORMATS)
            .blocking_pick_file();
        let Some(selected) = selected else {
            return Ok(None);
        };
        let replacement = selected
            .into_path()
            .ok()
            .and_then(|path| prepare(&path, None))
            .ok_or("选择的文件不是可访问的受支持音频。")?;
        replace_unavailable(&root, &id, replacement, &state).map(Some)
    })
    .await
    .map_err(|_| "无法重新定位本机音频。")?
}

// 下载页只通过真实完成记录的键授权同一文件，保留整曲或试听标记。
#[tauri::command]
pub(crate) async fn register_downloaded_local_audio(
    app: AppHandle,
    window: WebviewWindow,
    key: String,
) -> Result<LocalAudioTrack, String> {
    require_main(&window)?;
    if key.is_empty()
        || key.len() > 192
        || !key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b':'))
    {
        return Err("下载记录无效。".into());
    }
    spawn_blocking(move || {
        let config = config_for(&app)?;
        let download = downloads_for(&config)?
            .into_iter()
            .find(|record| record.key == key)
            .ok_or("未找到可用的已完成下载。")?;
        let download_root = directory(Path::new(&config.download_directory))?;
        let file = download_root.join(&download.file_name);
        let mut selected = prepare(&file, Some(&download_root))
            .filter(|entry| entry.stamp.bytes == download.bytes)
            .ok_or(AUDIO_UNAVAILABLE)?;
        selected.title = download.title;
        selected.artist = (!download.artist.is_empty()).then_some(download.artist);
        selected.album = (!download.album.is_empty()).then_some(download.album);
        selected.cover_url = download.cover_url;
        selected.status = Some(download.status);
        register(&index_root(&app)?, vec![selected])?
            .pop()
            .ok_or_else(|| AUDIO_UNAVAILABLE.into())
    })
    .await
    .map_err(|_| "无法读取已下载音频。")?
}

// 生成仅在当前原生进程内有效的本地媒体访问票据。
#[tauri::command]
pub(crate) async fn open_local_audio(
    app: AppHandle,
    window: WebviewWindow,
    id: String,
) -> Result<Option<OpenedLocalAudio>, String> {
    require_main(&window)?;
    if !valid_id(&id) {
        return Err(AUDIO_UNAVAILABLE.into());
    }
    spawn_blocking(move || {
        let root = index_root(&app)?;
        let _lock = lock_index(&root)?;
        let Some(record) = load_index(&root)?
            .into_iter()
            .find(|record| record.id == id)
        else {
            return Ok(None);
        };
        let Some(mut file) = verified_audio(&record) else {
            return Ok(None);
        };
        let replay_gain = if record.format == "flac" {
            let tags = replay_gain::read_flac_replay_gain(&mut file, record.stamp.bytes);
            if stamp(&file).ok().as_ref() != Some(&record.stamp) {
                return Ok(None);
            }
            tags
        } else {
            None
        };
        let state = app.state::<LocalAudioState>();
        let mut tickets = state.tickets.lock().map_err(|_| AUDIO_UNAVAILABLE)?;
        let now = Instant::now();
        tickets.retain(|_, ticket| now.duration_since(ticket.used_at) < TICKET_IDLE);
        if tickets.len() >= TICKET_LIMIT {
            if let Some(oldest) = tickets
                .iter()
                .min_by_key(|(_, ticket)| ticket.used_at)
                .map(|(id, _)| id.clone())
            {
                tickets.remove(&oldest);
            }
        }
        let mut ticket = random_id()?;
        while tickets.contains_key(&ticket) {
            ticket = random_id()?;
        }
        tickets.insert(
            ticket.clone(),
            Ticket {
                record,
                used_at: now,
            },
        );
        Ok(Some(OpenedLocalAudio {
            ticket,
            replay_gain,
        }))
    })
    .await
    .map_err(|_| AUDIO_UNAVAILABLE)?
}

// 把受支持的本地文件格式映射到 WebView 媒体类型。
fn audio_type(format: &str) -> &str {
    match format {
        "mp3" => "audio/mpeg",
        "flac" => "audio/flac",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "wav" => "audio/wav",
        _ => "application/octet-stream",
    }
}

// 仅以受限大小读取本地媒体字节，读取过程中检测文件变动。
fn read_local_media(record: &AudioRecord, request: &Request<Vec<u8>>) -> Option<Response<Vec<u8>>> {
    let mut file = verified_audio(record)?;
    if request.method() == Method::GET
        && !request.headers().contains_key(header::RANGE)
        && record.stamp.bytes > MAX_FULL_RESPONSE
    {
        return Some(empty_response(StatusCode::PAYLOAD_TOO_LARGE));
    }
    let response = read_media_file(
        &mut file,
        record.stamp.bytes,
        audio_type(&record.format),
        0,
        request,
    )?;
    (stamp(&file).ok()? == record.stamp).then_some(response)
}

// 从标准媒体 URL 提取固定的票据，拒绝路径、参数和其他窗口。
fn protocol_ticket<'a>(window: &str, request: &'a Request<Vec<u8>>) -> Option<&'a str> {
    if window != "main" || request.uri().query().is_some() {
        return None;
    }
    request
        .uri()
        .path()
        .strip_prefix('/')
        .filter(|id| valid_id(id))
}

// 原生协议只向主窗口提供其已授权的媒体，不启动本地 TCP 端口。
pub(crate) fn serve(
    ctx: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let Some(ticket) = protocol_ticket(ctx.webview_label(), &request).map(str::to_owned) else {
        responder.respond(empty_response(StatusCode::NOT_FOUND));
        return;
    };
    let app = ctx.app_handle().clone();
    let readers = app.state::<LocalAudioState>().readers.clone();
    let Ok(permit) = readers.try_acquire_owned() else {
        responder.respond(empty_response(StatusCode::SERVICE_UNAVAILABLE));
        return;
    };
    spawn_blocking(move || {
        let _permit = permit;
        let state = app.state::<LocalAudioState>();
        let response = (|| {
            let record = {
                let mut tickets = state.tickets.lock().ok()?;
                let entry = tickets.get_mut(&ticket)?;
                let now = Instant::now();
                if now.duration_since(entry.used_at) >= TICKET_IDLE {
                    tickets.remove(&ticket);
                    return None;
                }
                entry.used_at = now;
                entry.record.clone()
            };
            read_local_media(&record, &request)
        })();
        responder.respond(response.unwrap_or_else(|| empty_response(StatusCode::NOT_FOUND)));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture {
        root: PathBuf,
        music: PathBuf,
        song: PathBuf,
    }

    impl Fixture {
        // 为单个测试创建独占目录和真实的 WAV 测试资料。
        fn new() -> Self {
            let root = fs::canonicalize(std::env::temp_dir())
                .unwrap()
                .join(format!("mirai-local-audio-test-{}", nonce()));
            fs::create_dir(&root).unwrap();
            let music = root.join("music");
            fs::create_dir(&music).unwrap();
            let song = music.join("测试.WAV");
            fs::write(&song, wav(16)).unwrap();
            Self { root, music, song }
        }
    }

    impl Drop for Fixture {
        // 只删除本测试创建的已知文件。
        fn drop(&mut self) {
            for path in [
                self.song.clone(),
                self.music.join("moved.wav"),
                self.music.join("invalid.mp3"),
                self.music.join("alias.wav"),
                self.music.join("notes.txt"),
                self.root.join(INDEX_NAME),
                self.root.join(".local-audio-v1.lock"),
            ] {
                let _ = fs::remove_file(path);
            }
            let _ = fs::remove_dir(&self.music);
            let _ = fs::remove_dir(&self.root);
        }
    }

    // 生成带 PCM 文件头的短音频，仅供本地读取测试。
    fn wav(data: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        bytes.extend(b"RIFF");
        bytes.extend((36 + data).to_le_bytes());
        bytes.extend(b"WAVEfmt ");
        bytes.extend(16u32.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(1u16.to_le_bytes());
        bytes.extend(44100u32.to_le_bytes());
        bytes.extend(88200u32.to_le_bytes());
        bytes.extend(2u16.to_le_bytes());
        bytes.extend(16u16.to_le_bytes());
        bytes.extend(b"data");
        bytes.extend(data.to_le_bytes());
        bytes.resize(44 + data as usize, 0);
        bytes
    }

    #[test]
    // 确认索引会恢复稳定 ID，并保留失效记录直到重新授权。
    fn index_restores_ids_and_marks_changed_or_missing_files_unavailable() {
        let fx = Fixture::new();
        let selected = prepare(&fx.song, None).unwrap();
        let original = register(&fx.root, vec![selected.clone()])
            .unwrap()
            .pop()
            .unwrap();
        assert!(valid_id(&original.id));
        assert!(original.available);
        assert_eq!(original.file_name, "测试.WAV");
        assert_eq!(original.title, "测试");
        assert_eq!(original.format, "wav");
        assert_eq!(original.artist, None);
        assert_eq!(original.status, None);
        let record = load_index(&fx.root).unwrap().pop().unwrap();
        assert!(verified_audio(&record).is_some());
        assert_eq!(record.id, original.id);
        let duplicate = register(&fx.root, vec![selected]).unwrap().pop().unwrap();
        assert_eq!(duplicate.id, original.id);
        assert_eq!(load_index(&fx.root).unwrap().len(), 1);

        fs::write(&fx.song, wav(32)).unwrap();
        assert!(verified_audio(&record).is_none());
        let mut downloaded = prepare(&fx.song, None).unwrap();
        downloaded.status = Some("preview".into());
        downloaded.title = "下载试听".into();
        let refreshed = register(&fx.root, vec![downloaded]).unwrap().pop().unwrap();
        assert_eq!(refreshed.id, original.id);
        assert!(refreshed.bytes > original.bytes);
        let ordinary = prepare(&fx.song, None).unwrap();
        let reused = register(&fx.root, vec![ordinary]).unwrap().pop().unwrap();
        assert_eq!(reused.status.as_deref(), Some("preview"));
        assert_eq!(reused.title, "下载试听");

        fs::rename(&fx.song, fx.music.join("moved.wav")).unwrap();
        let missing = load_index(&fx.root).unwrap().pop().unwrap();
        assert_eq!(missing.id, original.id);
        assert!(verified_audio(&missing).is_none());
        assert!(!track(&missing, false).available);
        let json = serde_json::to_value(track(&missing, false)).unwrap();
        assert!(json.get("path").is_none());
        assert_eq!(json["fileName"], "测试.WAV");
    }

    #[test]
    // 重新定位同一份音频后仍是同一条曲目，同时令原路径的媒体票据失效。
    fn relocates_moved_audio_and_preserves_id_metadata_and_unrelated_tickets() {
        let fx = Fixture::new();
        let mut input = prepare(&fx.song, None).unwrap();
        input.title = "已导入音频".into();
        input.artist = Some("测试作者".into());
        input.status = Some("preview".into());
        let before = register(&fx.root, vec![input]).unwrap().pop().unwrap();
        let state = LocalAudioState::default();
        let old = load_index(&fx.root).unwrap().pop().unwrap();
        let mut other = old.clone();
        other.id = "a".repeat(32);
        state.tickets.lock().unwrap().extend([
            (
                "previous".into(),
                Ticket {
                    record: old,
                    used_at: Instant::now(),
                },
            ),
            (
                "unrelated".into(),
                Ticket {
                    record: other,
                    used_at: Instant::now(),
                },
            ),
        ]);
        let moved = fx.music.join("moved.wav");
        fs::rename(&fx.song, &moved).unwrap();
        let after =
            replace_unavailable(&fx.root, &before.id, prepare(&moved, None).unwrap(), &state)
                .unwrap();
        assert!(after.available);
        assert_eq!(after.id, before.id);
        assert_eq!(after.title, before.title);
        assert_eq!(after.artist, before.artist);
        assert_eq!(after.status.as_deref(), Some("preview"));
        assert_eq!(after.file_name, "moved.wav");
        let index = load_index(&fx.root).unwrap();
        assert_eq!(index.len(), 1);
        assert!(verified_audio(&index[0]).is_some());
        let tickets = state.tickets.lock().unwrap();
        assert!(!tickets.contains_key("previous"));
        assert!(tickets.contains_key("unrelated"));
        assert!(serde_json::to_value(after).unwrap().get("path").is_none());
    }

    #[test]
    // 禁止覆盖已恢复或已被导入的条目，新文件不能继承未经确认的下载范围。
    fn relocation_rechecks_original_duplicate_and_replacement() {
        let fx = Fixture::new();
        let mut input = prepare(&fx.song, None).unwrap();
        input.status = Some("full".into());
        let before = register(&fx.root, vec![input]).unwrap().pop().unwrap();
        let state = LocalAudioState::default();
        let other = fx.music.join("alias.wav");
        fs::write(&other, wav(32)).unwrap();
        let duplicate = prepare(&other, None).unwrap();
        register(&fx.root, vec![duplicate.clone()]).unwrap();
        let replacement = fx.music.join("moved.wav");
        fs::write(&replacement, wav(48)).unwrap();
        let candidate = prepare(&replacement, None).unwrap();
        assert!(replace_unavailable(&fx.root, &before.id, candidate.clone(), &state).is_err());
        fs::remove_file(&fx.song).unwrap();
        assert!(replace_unavailable(&fx.root, &before.id, duplicate, &state).is_err());
        fs::write(&replacement, wav(64)).unwrap();
        assert!(replace_unavailable(&fx.root, &before.id, candidate, &state).is_err());
        let selected = prepare(&replacement, None).unwrap();
        let after = replace_unavailable(&fx.root, &before.id, selected, &state).unwrap();
        assert_eq!(after.status.as_deref(), Some("unknown"));
        assert_eq!(after.id, before.id);
        assert_eq!(load_index(&fx.root).unwrap().len(), 2);
        let picker = claim_picker(&state).unwrap();
        assert!(claim_picker(&state).is_err());
        drop(picker);
        assert!(claim_picker(&state).is_ok());
    }

    #[test]
    // 扫描只收录所选目录中的真实音频，按文件头拒绝伪装文件。
    fn folder_import_checks_audio_headers_and_boundary() {
        let fx = Fixture::new();
        fs::write(fx.music.join("invalid.mp3"), b"<html>Error</html>").unwrap();
        fs::write(fx.music.join("notes.txt"), b"Notes").unwrap();
        assert!(prepare(&fx.song, Some(&fx.root.join("outside"))).is_none());
        assert!(prepare(Path::new("file.wav"), None).is_none());
        let mut selected = Vec::new();
        let mut skipped = 0;
        collect_folder(&fx.music, &mut selected, &mut skipped).unwrap();
        assert_eq!(selected.len(), 1);
        assert_eq!(selected[0].path, fx.song);
        assert_eq!(skipped, 1);
    }

    #[cfg(unix)]
    #[test]
    // 目录导入不跟踪符号链接，即使链接指向同一目录内的文件。
    fn rejects_symbolic_links() {
        let fx = Fixture::new();
        let alias = fx.music.join("alias.wav");
        std::os::unix::fs::symlink(&fx.song, &alias).unwrap();
        assert!(prepare(&alias, None).is_none());
    }

    #[test]
    // 本地媒体从原文件的字节零开始传输，正确报告 Range 和 HEAD。
    fn local_media_serves_verified_bytes_with_range() {
        let fx = Fixture::new();
        let record = prepare(&fx.song, None).unwrap();
        let request = Request::builder()
            .header(header::RANGE, "bytes=0-3")
            .body(Vec::new())
            .unwrap();
        let response = read_local_media(&record, &request).unwrap();
        assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(response.headers()[header::CONTENT_RANGE], "bytes 0-3/60");
        assert_eq!(response.headers()[header::CONTENT_TYPE], "audio/wav");
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(response.body(), b"RIFF");

        let request = Request::builder()
            .method(Method::HEAD)
            .body(Vec::new())
            .unwrap();
        let head = read_local_media(&record, &request).unwrap();
        assert_eq!(head.status(), StatusCode::OK);
        assert_eq!(head.headers()[header::CONTENT_LENGTH], "60");
        assert!(head.body().is_empty());

        let request = Request::builder()
            .header(header::RANGE, "bytes=60-")
            .body(Vec::new())
            .unwrap();
        let invalid = read_local_media(&record, &request).unwrap();
        assert_eq!(invalid.status(), StatusCode::RANGE_NOT_SATISFIABLE);
        assert_eq!(invalid.headers()[header::CONTENT_RANGE], "bytes */60");

        fs::write(&fx.song, wav(32)).unwrap();
        assert!(read_local_media(&record, &request).is_none());
    }

    #[test]
    // 媒体路由只接受主窗口的单一票据，不接受路径及查询拼接。
    fn protocol_accepts_only_main_window_and_opaque_ticket() {
        let id = "0123456789abcdef0123456789abcdef";
        let request = |uri| Request::builder().uri(uri).body(Vec::new()).unwrap();
        assert_eq!(
            protocol_ticket("main", &request(format!("/{id}"))),
            Some(id)
        );
        assert_eq!(
            protocol_ticket("settings", &request(format!("/{id}"))),
            None
        );
        assert_eq!(
            protocol_ticket("main", &request(format!("/{id}?path=C:/file"))),
            None
        );
        assert_eq!(
            protocol_ticket("main", &request("/D:/Music/file.wav".to_owned())),
            None
        );
        assert!(!valid_id(&id.to_ascii_uppercase()));
    }
}
