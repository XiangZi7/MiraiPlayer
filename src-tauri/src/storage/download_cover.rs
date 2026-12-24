use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageFormat, ImageReader, Limits, codecs::jpeg::JpegEncoder};
use reqwest::{Client, Url};
use std::{io::Cursor, time::Duration};

const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
const JPEG_PREFIX: &str = "data:image/jpeg;base64,";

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
        "kugou" => matches!(host, "imge.kugou.com" | "img.kugou.com" | "singerimg.kugou.com")
            || numbered("c", ".kgimg.com"),
        "kuwo" => numbered("img", ".kuwo.cn") || host == "cdn.kuwo.cn",
        _ => false,
    };
    if !allowed {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url)
}

// 封面使用独立的匿名请求，不转发下载口令、播放授权或重定向，分块限制实际大小。
async fn request_image(url: Url) -> Option<Vec<u8>> {
    let mut response = Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build().ok()?
        .get(url)
        .header("Accept", "image/jpeg, image/png, image/webp")
        .send().await.ok()?;
    if response.status() != reqwest::StatusCode::OK
        || response.content_length().is_some_and(|n| n > MAX_IMAGE_BYTES as u64)
        || !matches!(
            response.headers().get("content-type")?.to_str().ok()?.split(';').next()?,
            "image/jpeg" | "image/png" | "image/webp" | "application/octet-stream"
        )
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

// 按原图比例缩小，统一使用常见播放器和系统文件管理器都能读取的 JPEG。
fn jpeg(image: &DynamicImage, size: u32, quality: u8) -> Option<Vec<u8>> {
    let pixels = if image.width().max(image.height()) > size {
        image.thumbnail(size, size).into_rgb8()
    } else {
        image.to_rgb8()
    };
    let mut bytes = Vec::new();
    JpegEncoder::new_with_quality(&mut bytes, quality).encode_image(&pixels).ok()?;
    Some(bytes)
}

// 先验证格式、尺寸和解码预算，文件内嵌大图，下载记录只保留小图以便离线浏览。
fn prepare(data: &[u8]) -> Option<Cover> {
    let format = image::guess_format(data).ok()?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP) {
        return None;
    }
    let mut reader = ImageReader::with_format(Cursor::new(data), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().ok()?;
    let thumbnail = format!("{JPEG_PREFIX}{}", STANDARD.encode(jpeg(&image, 96, 75)?));
    valid_thumbnail(&thumbnail).then_some(())?;
    Some(Cover { artwork: jpeg(&image, 640, 92)?, thumbnail })
}

// 本地索引可被外部修改，只把有界 JPEG 数据交给界面，禁止借下载记录发起网络请求。
pub(super) fn valid_thumbnail(source: &str) -> bool {
    source.len() <= 16 * 1024 && source.strip_prefix(JPEG_PREFIX).is_some_and(|data| {
        data.starts_with("/9j/") && data.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    })
}

// 图片缺失或无效时让歌曲继续保存，取消下载则打断尚未完成的封面请求。
pub(super) async fn load(input: &super::DownloadInput, job: &super::DownloadJob) -> Option<Cover> {
    let url = cover_endpoint(&input.platform, input.cover_url.as_deref()?)?;
    let data = tokio::select! {
        biased;
        _ = job.wait_cancelled() => return None,
        data = request_image(url) => data?,
    };
    prepare(&data)
}

#[cfg(test)]
mod tests {
    use super::*;

    // 限定来源、拒绝跨平台、伪造后缀、非标准端口及内网图片地址。
    #[test]
    fn cover_urls_are_platform_specific() {
        assert_eq!(cover_endpoint("netease", "http://p2.music.126.net/image.jpg?param=640y640").unwrap().scheme(), "https");
        assert!(cover_endpoint("kuwo", "https://img4.kuwo.cn/star/albumcover/400/1.jpg").is_some());
        assert!(cover_endpoint("kugou", "https://imge.kugou.com/stdmusic/400/1.jpg").is_some());
        for url in ["https://127.0.0.1/image.jpg", "https://imge.kugou.com/1.jpg", "https://p1.music.126.net.invalid/1.jpg",
            "https://p1.music.126.net:8080/1.jpg", "https://user@p1.music.126.net/1.jpg", "file:///image.jpg"] {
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
        assert_eq!(image::load_from_memory(&cover.artwork).unwrap().width(), 640);
        let small = STANDARD.decode(cover.thumbnail.strip_prefix(JPEG_PREFIX).unwrap()).unwrap();
        assert_eq!(image::load_from_memory(&small).unwrap().width(), 96);
        assert!(prepare(b"<html>not artwork</html>").is_none());
        assert!(prepare(&cover.artwork[..20]).is_none());
        assert!(!valid_thumbnail("https://invalid.example/1.jpg"));
    }
}
