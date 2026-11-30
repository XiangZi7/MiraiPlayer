use reqwest::{Client, StatusCode, Url, header};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;
use tauri::WebviewWindow;

const BASE: &str = "https://music.163.com/";
const DETAIL_PATH: &str = "api/v1/mv/detail";
const PLAYBACK_PATH: &str = "api/song/enhance/play/mv/url";
const IMAGE_DOMAINS: &[&str] = &["music.126.net", "music.163.com"];
const MEDIA_DOMAINS: &[&str] = &["vod.126.net", "music.126.net", "music.163.com"];
const RIGHTS_RESTRICTED: i64 = -125;
const INVALID: &str = "网易云音乐返回了无法核实的 MV 数据";
const NETWORK_ERROR: &str = "暂时无法连接网易云音乐 MV 服务";
const RESPONSE_LIMIT: usize = 256 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MvDetail {
    platform: &'static str,
    id: String,
    title: String,
    artists: Vec<String>,
    cover_url: Option<String>,
    duration_ms: Option<u64>,
    play_count: Option<u64>,
    source_url: String,
    description: Option<String>,
    published_at: Option<i64>,
    qualities: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MvPlayback {
    status: &'static str,
    url: Option<String>,
    quality: Option<String>,
    source_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'static str>,
}

// 仅允许主播放器窗口查询平台目录中的正整数字符串标识。
fn validate_request(window: &WebviewWindow, id: &str) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("请在主播放器窗口观看 MV");
    }
    if id.is_empty()
        || id.len() > 20
        || id.starts_with('0')
        || !id.bytes().all(|character| character.is_ascii_digit())
    {
        return Err("网易云音乐 MV 编号无效");
    }
    Ok(())
}

// 从设备请求网易云公开接口，限制重定向、请求时长和响应大小。
async fn request(path: &str, params: &[(&str, &str)]) -> Result<Option<Value>, &'static str> {
    let mut url = Url::parse(&format!("{BASE}{path}")).map_err(|_| INVALID)?;
    url.query_pairs_mut().extend_pairs(params);
    let mut response = Client::builder()
        .https_only(true)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .connect_timeout(Duration::from_secs(4))
        .timeout(Duration::from_secs(8))
        .user_agent(concat!("MiraiPlayer/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| NETWORK_ERROR)?
        .get(url)
        .header(header::ACCEPT, "application/json")
        .header(header::REFERER, BASE)
        .send()
        .await
        .map_err(|_| NETWORK_ERROR)?;
    match response.status() {
        StatusCode::OK => {}
        StatusCode::UNAUTHORIZED
        | StatusCode::FORBIDDEN
        | StatusCode::NOT_FOUND
        | StatusCode::GONE
        | StatusCode::UNAVAILABLE_FOR_LEGAL_REASONS => return Ok(None),
        _ => return Err(NETWORK_ERROR),
    }

    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK_ERROR)? {
        if chunk.len() > RESPONSE_LIMIT - bytes.len() {
            return Err(INVALID);
        }
        bytes.extend_from_slice(&chunk);
    }
    let mut body: Value = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    if !allows_request(&body)? {
        return Ok(None);
    }
    match body["data"].take() {
        Value::Null => Ok(None),
        row @ Value::Object(_) => Ok(Some(row)),
        _ => Err(INVALID),
    }
}

// 将限流和服务故障保留为可重试错误，其余业务拒绝按平台许可结果处理。
fn allows_request(body: &Value) -> Result<bool, &'static str> {
    match body["code"].as_i64() {
        Some(200) => Ok(true),
        Some(429 | 500..=599) => Err(NETWORK_ERROR),
        Some(_) => Ok(false),
        None => Err(INVALID),
    }
}

// 校验媒体属于网易云 HTTPS 域名，保留原始查询参数和签名。
fn official_url(value: &Value, domains: &[&str]) -> Option<String> {
    let mut url = Url::parse(value.as_str()?).ok()?;
    let host = url.host_str()?;
    if !domains.iter().any(|domain| {
        host == *domain
            || host
                .strip_suffix(domain)
                .is_some_and(|prefix| prefix.ends_with('.'))
    }) || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    match url.scheme() {
        "http" => url.set_scheme("https").ok()?,
        "https" => {}
        _ => return None,
    }
    Some(url.into())
}

// 核对响应编号和页面请求一致，避免把其他视频的资料或地址用于当前页面。
fn require_same_id(row: &Value, id: &str) -> Result<(), &'static str> {
    if row["id"].as_str() == Some(id)
        || row["id"]
            .as_u64()
            .is_some_and(|returned| Some(returned) == id.parse().ok())
    {
        Ok(())
    } else {
        Err(INVALID)
    }
}

// 提取非空平台文案，保留标题和简介的内容。
fn optional_text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

// 将网易云返回的发布日期按中国时区换算为毫秒时间戳。
fn published_at(value: &Value) -> Option<i64> {
    let text = value.as_str()?;
    let (year, rest) = text.split_once('-')?;
    let (month, day) = rest.split_once('-')?;
    let (year, month, day) = (
        year.parse::<i64>().ok()?,
        month.parse::<usize>().ok()?,
        day.parse::<i64>().ok()?,
    );
    if !(1..=9999).contains(&year) || !(1..=12).contains(&month) {
        return None;
    }
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days_per_month = [
        31,
        if leap { 29 } else { 28 },
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=days_per_month[month - 1]).contains(&day) {
        return None;
    }
    let preceding_year = year - 1;
    // 1970 年之前的 1969 年共有 719162 天。
    let days = preceding_year * 365 + preceding_year / 4 - preceding_year / 100
        + preceding_year / 400
        + days_per_month[..month - 1].iter().sum::<i64>()
        + day
        - 1
        - 719_162;
    Some(days * 86_400_000 - 8 * 3_600_000)
}

// 将平台详情整理为播放器使用的结构，缺失字段保留为空。
fn to_detail(row: Value, id: &str) -> Result<MvDetail, &'static str> {
    require_same_id(&row, id)?;
    let mut artists: Vec<String> = row["artists"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|artist| optional_text(&artist["name"]).map(str::to_owned))
        .collect();
    if artists.is_empty()
        && let Some(artist) = optional_text(&row["artistName"])
    {
        artists.push(artist.to_owned());
    }
    let mut qualities: Vec<u64> = row["brs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| {
            entry["br"]
                .as_u64()
                .filter(|size| (1..=4320).contains(size))
        })
        .collect();
    qualities.sort_unstable_by(|left, right| right.cmp(left));
    qualities.dedup();
    Ok(MvDetail {
        platform: "netease",
        id: id.to_owned(),
        title: optional_text(&row["name"]).ok_or(INVALID)?.to_owned(),
        artists,
        cover_url: official_url(&row["cover"], IMAGE_DOMAINS),
        duration_ms: row["duration"].as_u64(),
        play_count: row["playCount"].as_u64(),
        source_url: format!("{BASE}mv?id={id}"),
        description: optional_text(&row["desc"])
            .or_else(|| optional_text(&row["briefDesc"]))
            .map(str::to_owned),
        published_at: published_at(&row["publishTime"]),
        qualities: qualities.iter().map(u64::to_string).collect(),
    })
}

// 区分版权方停用与缺少媒体的情况，只交付获准播放的同一支 MV。
fn to_playback(row: Option<Value>, id: &str) -> Result<MvPlayback, &'static str> {
    let mut playback = MvPlayback {
        status: "unavailable",
        url: None,
        quality: None,
        source_url: format!("{BASE}mv?id={id}"),
        reason: None,
    };
    let Some(row) = row else {
        return Ok(playback);
    };
    if row["code"].as_i64() == Some(RIGHTS_RESTRICTED) {
        playback.reason = Some("rights_restricted");
    } else if allows_request(&row)? {
        require_same_id(&row, id)?;
        if let Some(url) = official_url(&row["url"], MEDIA_DOMAINS) {
            playback.status = "full";
            playback.url = Some(url);
            playback.quality = row["r"]
                .as_u64()
                .filter(|size| *size > 0)
                .map(|size| size.to_string());
        }
    }
    Ok(playback)
}

// 打开 MV 时直接读取网易云公开详情，原平台没有详情时返回空值。
#[tauri::command]
pub(crate) async fn netease_mv_detail(
    window: WebviewWindow,
    id: String,
) -> Result<Option<MvDetail>, &'static str> {
    validate_request(&window, &id)?;
    request(DETAIL_PATH, &[("id", &id)])
        .await?
        .map(|row| to_detail(row, &id))
        .transpose()
}

// 用户点播时匿名申请当前媒体，网易云拒绝时保留原平台地址。
#[tauri::command]
pub(crate) async fn netease_mv_playback(
    window: WebviewWindow,
    id: String,
    quality: Option<String>,
) -> Result<MvPlayback, &'static str> {
    validate_request(&window, &id)?;
    let quality = quality.as_deref().unwrap_or("1080");
    if !quality
        .parse::<u16>()
        .is_ok_and(|size| (1..=4320).contains(&size))
    {
        return Err("网易云音乐 MV 清晰度无效");
    }
    let row = request(PLAYBACK_PATH, &[("id", &id), ("r", quality)]).await?;
    to_playback(row, &id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    // 校验截图所涉 MV 的元数据结构、发布日期和清晰度排序。
    #[test]
    fn detail_keeps_identity_and_platform_fields() {
        let value = to_detail(
            json!({
                "id": 14298179, "name": "STAY (Official Video)", "artistName": "The Kid LAROI",
                "cover": "http://p1.music.126.net/cover.jpg", "duration": 155_000, "playCount": 123,
                "publishTime": "2021-07-08", "brs": [{"br": 720}, {"br": 1080}, {"br": 720}]
            }),
            "14298179",
        )
        .unwrap();
        assert_eq!(value.id, "14298179");
        assert_eq!(value.artists, ["The Kid LAROI"]);
        assert_eq!(
            value.cover_url.as_deref(),
            Some("https://p1.music.126.net/cover.jpg")
        );
        assert_eq!(value.qualities, ["1080", "720"]);
        assert_eq!(value.published_at, Some(1_625_673_600_000));
        assert!(to_detail(json!({"id": "1", "name": "Another MV"}), "14298179").is_err());
    }

    // 即使拒绝的响应附带地址，也只向前端返回不可播放状态和官方链接。
    #[test]
    fn playback_requires_permission_and_verified_host() {
        let signed_url = "http://vodkgeyttp8.vod.126.net/demo.mp4?token=s%2B1%3D";
        let allowed = to_playback(
            Some(json!({"id": 14298179, "code": 200, "url": signed_url, "r": 480})),
            "14298179",
        )
        .unwrap();
        assert_eq!(allowed.status, "full");
        assert_eq!(
            allowed.url.as_deref(),
            Some("https://vodkgeyttp8.vod.126.net/demo.mp4?token=s%2B1%3D")
        );
        assert_eq!(allowed.quality.as_deref(), Some("480"));
        assert!(allowed.reason.is_none());
        let denied =
            to_playback(Some(json!({"code": -125, "url": signed_url})), "14298179").unwrap();
        assert_eq!(denied.status, "unavailable");
        assert_eq!(denied.reason, Some("rights_restricted"));
        assert!(denied.url.is_none());
        assert_eq!(denied.source_url, "https://music.163.com/mv?id=14298179");
        assert!(
            to_playback(Some(json!({"code": 403})), "14298179")
                .unwrap()
                .reason
                .is_none()
        );
        assert!(to_playback(Some(json!({"code": 429})), "14298179").is_err());
        assert!(
            to_playback(
                Some(json!({"code": 200, "id": 1, "url": signed_url})),
                "14298179"
            )
            .is_err()
        );
        assert!(
            official_url(
                &json!("https://vod.126.net.example.org/a.mp4"),
                MEDIA_DOMAINS
            )
            .is_none()
        );
        assert!(official_url(&json!("https://user@vod.126.net/a.mp4"), MEDIA_DOMAINS).is_none());
    }

    // 手动验证公开样本能经原生网络逻辑取得详情和可读取的真实 MP4。
    #[test]
    #[ignore = "需要访问网易云音乐公开接口和媒体 CDN"]
    fn live_public_mv() {
        tauri::async_runtime::block_on(async {
            let id = "10913109";
            let row = request(DETAIL_PATH, &[("id", id)]).await.unwrap().unwrap();
            let detail = to_detail(row, id).unwrap();
            assert_eq!(detail.title, "Blinding Lights");
            let row = request(PLAYBACK_PATH, &[("id", id), ("r", "1080")])
                .await
                .unwrap();
            let playback = to_playback(row, id).unwrap();
            assert_eq!(playback.status, "full");
            let mut video = Client::new()
                .get(playback.url.unwrap())
                .timeout(Duration::from_secs(10))
                .header(header::RANGE, "bytes=0-15")
                .send()
                .await
                .map_err(|_| "未能读取测试视频")
                .unwrap();
            assert_eq!(video.status(), StatusCode::PARTIAL_CONTENT);
            assert_eq!(video.headers()[header::CONTENT_TYPE], "video/mp4");
            let chunk = video.chunk().await.unwrap().unwrap();
            assert_eq!(chunk.get(4..8), Some(b"ftyp".as_slice()));
        });
    }
}
