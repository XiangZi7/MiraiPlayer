use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder};
use reqwest::{Client, Url};
use std::{
    fs::{self, File, OpenOptions},
    io::{Cursor, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
const JPEG_PREFIX: &str = "data:image/jpeg;base64,";
const MAX_THUMBNAIL_BYTES: usize = (16 * 1024 - JPEG_PREFIX.len()) / 4 * 3;

pub(super) struct Cover {
    pub artwork: Vec<u8>,
    pub thumbnail: String,
}

// 仅允许当前歌曲所属平台的图片服务器，旧目录的 HTTP 图片升级为 HTTPS。
fn cover_endpoint(platform: &str, source: &str) -> Option<Url> {
    if source.len() > 2048 {
        return None;
    }
    let mut url = Url::parse(source).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    let host = url.host_str()?;
    let numbered = |prefix: &str, suffix: &str| {
        host.strip_prefix(prefix)
            .and_then(|value| value.strip_suffix(suffix))
            .is_some_and(|number| !number.is_empty() && number.bytes().all(|b| b.is_ascii_digit()))
    };
    let allowed = match platform {
        "netease" => numbered("p", ".music.126.net"),
        "kugou" => {
            matches!(
                host,
                "imge.kugou.com" | "img.kugou.com" | "singerimg.kugou.com"
            ) || numbered("c", ".kgimg.com")
        }
        "kuwo" => numbered("img", ".kuwo.cn") || host == "cdn.kuwo.cn",
        _ => false,
    };
    if !allowed {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url)
}

// 网易云部分封面标记为 image/jpg。类型只作初筛，后续仍验证文件头并完整解码。
fn image_content_type(value: &str) -> bool {
    let mime = value.split(';').next().unwrap_or_default().trim();
    matches!(
        mime.to_ascii_lowercase().as_str(),
        "image/jpeg" | "image/jpg" | "image/png" | "image/webp" | "application/octet-stream"
    )
}

// 仅移除应用生成的单个网易云尺寸参数，签名图片和其他平台不修改查询串。
fn original_url(platform: &str, url: &Url) -> Option<Url> {
    if platform != "netease" || url.query() != Some("param=640y640") {
        return None;
    }
    let mut original = url.clone();
    original.set_query(None);
    Some(original)
}

// 封面使用独立的匿名请求，不转发下载口令、播放授权或重定向，分块限制实际大小。
async fn request_image(url: Url) -> Option<Vec<u8>> {
    let mut response = Client::builder()
        .no_proxy()
        .https_only(true)
        .retry(reqwest::retry::never())
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .user_agent(concat!("MiraiPlayer/", env!("CARGO_PKG_VERSION")))
        .build()
        .ok()?
        .get(url)
        .header("Accept", "image/jpeg, image/jpg, image/png, image/webp")
        .send()
        .await
        .ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response
            .content_length()
            .is_some_and(|n| n > MAX_IMAGE_BYTES as u64)
        || !image_content_type(response.headers().get("content-type")?.to_str().ok()?)
    {
        return None;
    }
    let mut data = Vec::new();
    while let Some(chunk) = response.chunk().await.ok()? {
        if data.len() + chunk.len() > MAX_IMAGE_BYTES {
            return None;
        }
        data.extend_from_slice(&chunk);
    }
    Some(data)
}

// 首次请求失败或图片损坏时，至多回退一次受信原图，解码不占用异步运行时。
async fn fetch<T: Send + 'static>(
    platform: &str,
    source: &str,
    transform: fn(&[u8]) -> Option<T>,
) -> Option<T> {
    let first = cover_endpoint(platform, source)?;
    let fallback = original_url(platform, &first);
    for url in std::iter::once(first).chain(fallback) {
        let Some(bytes) = request_image(url).await else {
            continue;
        };
        if let Ok(Some(result)) = tokio::task::spawn_blocking(move || transform(&bytes)).await {
            return Some(result);
        }
    }
    None
}

// 按原图比例缩小，统一使用常见播放器和系统文件管理器都能读取的 JPEG。
fn jpeg(image: &DynamicImage, size: u32, quality: u8) -> Option<Vec<u8>> {
    let pixels = if image.width().max(image.height()) > size {
        image.thumbnail(size, size).into_rgb8()
    } else {
        image.to_rgb8()
    };
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, quality)
        .encode_image(&pixels)
        .ok()?;
    Some(bytes)
}

// 平台封面和文件自带图片都需要验证格式、尺寸和解码预算。
fn decode(data: &[u8]) -> Option<DynamicImage> {
    if data.len() > MAX_IMAGE_BYTES {
        return None;
    }
    let format = image::guess_format(data).ok()?;
    if !matches!(
        format,
        ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP
    ) {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().ok()
}

// 文件缩略图和独立缓存共用相同的像素与编码上限。
fn thumbnail_bytes(image: &DynamicImage) -> Option<Vec<u8>> {
    jpeg(image, 96, 75).filter(|data| data.len() <= MAX_THUMBNAIL_BYTES)
}

// 下载记录只保留小图以便离线浏览。
fn thumbnail_uri(bytes: &[u8]) -> String {
    format!("{JPEG_PREFIX}{}", STANDARD.encode(bytes))
}

// 已有内嵌封面时仅制作缩略图，避免重复联网或重编码原图。
pub(super) fn embedded_thumbnail(data: &[u8]) -> Option<String> {
    Some(thumbnail_uri(&thumbnail_bytes(&decode(data)?)?))
}

// 平台封面同时生成文件嵌图和本机索引缩略图。
fn prepare(data: &[u8]) -> Option<Cover> {
    let image = decode(data)?;
    Some(Cover {
        artwork: jpeg(&image, 640, 92)?,
        thumbnail: thumbnail_uri(&thumbnail_bytes(&image)?),
    })
}

// 本地索引可被外部修改，只把有界 JPEG 数据交给界面，禁止借下载记录发起网络请求。
pub(super) fn valid_thumbnail(source: &str) -> bool {
    source.len() <= 16 * 1024
        && source.strip_prefix(JPEG_PREFIX).is_some_and(|data| {
            data.starts_with("/9j/")
                && data
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
        })
}

// 图片缺失或无效时让歌曲继续保存，取消下载则打断尚未完成的封面请求。
pub(super) async fn load(input: &super::DownloadInput, job: &super::DownloadJob) -> Option<Cover> {
    let source = input.cover_url.as_deref()?;
    tokio::select! {
        biased;
        _ = job.wait_cancelled() => None,
        result = fetch(&input.platform, source, prepare) => result,
    }
}

// 旧下载只制作缩略图，不生成文件嵌图，不回写音频或原始 JSON。
pub(super) async fn fetch_thumbnail(platform: &str, url: &str) -> Option<Vec<u8>> {
    fetch(platform, url, |bytes| thumbnail_bytes(&decode(bytes)?)).await
}

// 只用应用生成的数字令牌定位单条记录，同时核实记录键、来源、歌曲和音频文件。
pub(super) fn target(
    config: &super::StorageConfig,
    key: &str,
) -> Result<(PathBuf, super::DownloadedTrack), String> {
    let error = "未找到可用的已完成下载。";
    let mut parts = key.splitn(3, ':');
    let platform = parts.next().ok_or(error)?;
    let id = parts.next().ok_or(error)?;
    let token = parts.next().ok_or(error)?;
    if !super::valid_identity(platform, id)
        || token.is_empty()
        || token.len() > 128
        || !token.bytes().all(|b| b.is_ascii_digit() || b == b'-')
    {
        return Err(error.into());
    }
    let root = super::directory(Path::new(&config.download_directory))?;
    let records = super::owned_directory(&root, super::DOWNLOAD_FOLDER)?;
    let record = super::read_download_record(&root, &records.join(format!("{token}.json")))
        .filter(|record| record.key == key && record.platform == platform && record.id == id)
        .ok_or(error)?;
    Ok((records, record))
}

// 同平台同曲目的重复下载共享一份缓存，文件名只由已校验的标识组成。
fn cache_path(records: &Path, platform: &str, id: &str) -> Option<PathBuf> {
    super::valid_identity(platform, id).then(|| records.join(format!("cover-{platform}-{id}.jpg")))
}

// 侧文件可能由外部替换，跳过链接、超限、损坏和尺寸不符的图片。
pub(super) fn cached(records: &Path, platform: &str, id: &str) -> Option<String> {
    let path = cache_path(records, platform, id)?;
    let metadata = fs::symlink_metadata(&path).ok()?;
    if super::is_link(&metadata)
        || !metadata.is_file()
        || metadata.len() > MAX_THUMBNAIL_BYTES as u64
    {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(MAX_THUMBNAIL_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > MAX_THUMBNAIL_BYTES || !bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Jpeg);
    let mut limits = Limits::default();
    limits.max_image_width = Some(96);
    limits.max_image_height = Some(96);
    limits.max_alloc = Some(1024 * 1024);
    reader.limits(limits);
    reader.decode().ok()?;
    Some(thumbnail_uri(&bytes))
}

// 只创建自有临时文件并以不覆盖方式发布。并行任务抢先完成时复用其合法缩略图。
pub(super) fn save(records: &Path, platform: &str, id: &str, jpeg: &[u8]) -> Option<String> {
    let destination = cache_path(records, platform, id)?;
    if jpeg.len() > MAX_THUMBNAIL_BYTES || fs::symlink_metadata(&destination).is_ok() {
        return cached(records, platform, id);
    }
    let part = records.join(format!("cover-{}.part", super::nonce()));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&part)
        .ok()?;
    let written = file.write_all(jpeg).and_then(|_| file.sync_all());
    drop(file);
    if written.is_ok() && super::publish_part(&part, &destination).is_ok() {
        return Some(thumbnail_uri(jpeg));
    }
    let _ = fs::remove_file(part);
    cached(records, platform, id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage;

    // CDN 的 jpg 别名、混合大小写和参数应正常通过，网页和 SVG 等非目标格式不能混入。
    #[test]
    fn accepts_real_jpeg_mime_variants() {
        for mime in [
            "image/jpg",
            "IMAGE/JPEG",
            " Image/JpG ; charset=binary",
            "image/webp",
        ] {
            assert!(image_content_type(mime));
        }
        for mime in [
            "image/jpgx",
            "text/html",
            "image/svg+xml",
            "text/plain;image/jpg",
        ] {
            assert!(!image_content_type(mime));
        }
    }

    // 只为客户端生成的尺寸地址提供一次原图回退，避免篡改签名和循环重试。
    #[test]
    fn falls_back_only_for_unsigned_netease_thumbnails() {
        let source = "https://p1.music.126.net/ab/album.jpg";
        let endpoint = cover_endpoint("netease", &format!("{source}?param=640y640")).unwrap();
        let original = original_url("netease", &endpoint).unwrap();
        assert_eq!(original.as_str(), source);
        assert!(original_url("netease", &original).is_none());
        assert!(original_url("kuwo", &endpoint).is_none());
        let signed = Url::parse(&format!("{source}?param=640y640&token=test")).unwrap();
        assert!(original_url("netease", &signed).is_none());
    }

    // 限定来源、拒绝跨平台、伪造后缀、非标准端口及内网图片地址。
    #[test]
    fn cover_urls_are_platform_specific() {
        assert_eq!(
            cover_endpoint("netease", "http://p2.music.126.net/image.jpg?param=640y640")
                .unwrap()
                .scheme(),
            "https"
        );
        assert!(cover_endpoint("kuwo", "https://img4.kuwo.cn/star/albumcover/400/1.jpg").is_some());
        assert!(cover_endpoint("kugou", "https://imge.kugou.com/stdmusic/400/1.jpg").is_some());
        for url in [
            "https://127.0.0.1/image.jpg",
            "https://imge.kugou.com/1.jpg",
            "https://p1.music.126.net.invalid/1.jpg",
            "https://p1.music.126.net:8080/1.jpg",
            "https://user@p1.music.126.net/1.jpg",
            "file:///image.jpg",
        ] {
            assert!(cover_endpoint("netease", url).is_none());
        }
    }

    // 本地色块验证大图和缩略图均可单独解码，错误页与损坏的图片不会进入记录。
    #[test]
    fn artwork_and_thumbnail_are_bounded_jpegs() {
        let pixels = DynamicImage::new_rgb8(800, 600);
        let mut original = Cursor::new(Vec::new());
        pixels.write_to(&mut original, ImageFormat::Png).unwrap();
        let cover = prepare(original.get_ref()).unwrap();
        assert_eq!(
            image::load_from_memory(&cover.artwork).unwrap().width(),
            640
        );
        let small = STANDARD
            .decode(cover.thumbnail.strip_prefix(JPEG_PREFIX).unwrap())
            .unwrap();
        assert_eq!(image::load_from_memory(&small).unwrap().width(), 96);
        assert!(prepare(b"<html>not artwork</html>").is_none());
        assert!(prepare(&cover.artwork[..20]).is_none());
        assert!(!valid_thumbnail("https://invalid.example/1.jpg"));
    }

    // 在独立临时目录验证旧记录补图、重复文件复用、跨平台隔离和原文件不变。
    #[test]
    fn existing_downloads_share_only_the_matching_thumbnail() {
        let root = std::env::temp_dir()
            .canonicalize()
            .unwrap()
            .join(format!("mirai-cover-{}", storage::nonce()));
        fs::create_dir(&root).unwrap();
        let records = storage::owned_directory(&root, storage::DOWNLOAD_FOLDER).unwrap();
        let config = storage::StorageConfig {
            download_directory: storage::display_path(&root),
            cache_directory: storage::display_path(&root),
        };
        let audio = storage::download_tags::silent_wav();
        let original = root.join("fixture.wav");
        fs::write(&original, &audio).unwrap();
        let key = "netease:123:1-2-3";
        let record = serde_json::json!({
            "key": key, "platform": "netease", "id": "123", "title": "旧记录",
            "artist": "歌手", "album": "专辑", "fileName": "fixture.wav",
            "path": "", "bytes": audio.len(), "downloadedAt": 1, "status": "full"
        });
        let path = records.join("1-2-3.json");
        let json = serde_json::to_vec(&record).unwrap();
        fs::write(&path, &json).unwrap();
        let mut duplicate = record.clone();
        duplicate["key"] = "netease:123:1-2-4".into();
        let second = records.join("1-2-4.json");
        fs::write(&second, serde_json::to_vec(&duplicate).unwrap()).unwrap();
        assert!(target(&config, key).unwrap().1.cover_url.is_none());
        assert!(target(&config, "netease:456:1-2-3").is_err());
        assert!(target(&config, "netease:123:../1-2-3").is_err());
        let jpeg = thumbnail_bytes(&DynamicImage::new_rgb8(160, 80)).unwrap();
        let uri = save(&records, "netease", "123", &jpeg).unwrap();
        assert!(valid_thumbnail(&uri));
        assert!(cached(&records, "kuwo", "123").is_none());
        assert!(save(&records, "netease", "../123", &jpeg).is_none());
        let different = thumbnail_bytes(&DynamicImage::new_rgb8(1, 1)).unwrap();
        assert_eq!(
            save(&records, "netease", "123", &different),
            Some(uri.clone())
        );
        let downloads = storage::downloads_for(&config).unwrap();
        assert_eq!(downloads.len(), 2);
        assert!(
            downloads
                .iter()
                .all(|track| track.cover_url.as_ref() == Some(&uri))
        );
        assert_eq!(fs::read(&path).unwrap(), json);
        assert_eq!(fs::read(&original).unwrap(), audio);
        let cached_file = records.join("cover-netease-123.jpg");
        assert_eq!(fs::read(&cached_file).unwrap(), jpeg);
        for file in [
            original,
            path,
            second,
            cached_file,
            records.join(storage::OWNER_FILE),
        ] {
            fs::remove_file(file).unwrap();
        }
        fs::remove_dir(records).unwrap();
        fs::remove_dir(root).unwrap();
    }
}
