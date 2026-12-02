use std::collections::{HashMap, HashSet};

use super::{
    Accounts, CHANGED, Edition, INVALID, Method, Platform, Reply, Slot, State, Url, Value,
    WebviewWindow, account_request, lookup_kugou_track_hash, numeric_id, request,
};
use serde::Serialize;
use tokio::time::{Duration, timeout};

const MAX_LIBRARY: u64 = 3_840;
const MAX_TRACKS: u64 = 38_400;
const UNSUPPORTED: &str = "当前 TuneWeave 未开放酷狗原生账号歌单，请核对服务能力。";
const INVALID_PAGE: &str = "酷狗歌单目录或分页返回了无法核实的内容。";
const CHANGED_SNAPSHOT: &str = "酷狗歌单已变化，请从第一页重新读取。";
const MISSING_HASH: &str = "有曲目缺少可核实的酷狗文件标识，未交付部分歌单。";

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum PlaylistKind {
    Created,
    Subscribed,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PlaylistItem {
    reference: String,
    title: String,
    cover_url: Option<String>,
    track_count: Option<u64>,
    kind: PlaylistKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    system_role: Option<&'static str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPlaylistPage {
    uid: String,
    edition: Edition,
    items: Vec<PlaylistItem>,
    snapshot_id: String,
    total: u64,
    next_offset: Option<u32>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CatalogRef {
    id: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CatalogTrack {
    platform: &'static str,
    id: String,
    title: String,
    artists: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    artist_refs: Vec<CatalogRef>,
    album: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    album_ref: Option<CatalogRef>,
    cover_url: Option<String>,
    duration_ms: Option<u64>,
    source_url: String,
    kugou_album_audio_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountPlaylistTracks {
    uid: String,
    edition: Edition,
    reference: String,
    tracks: Vec<CatalogTrack>,
    snapshot_id: String,
    total: u64,
    next_offset: Option<u32>,
}

struct Page<'a> {
    entries: &'a [Value],
    extensions: &'a Value,
    total: u64,
    next_offset: Option<u32>,
}

// 已核实的名字只供界面展示，删除前后空白并拒绝控制字符。
fn title(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|name| {
            !name.is_empty() && name.len() <= 8_192 && !name.chars().any(char::is_control)
        })
        .map(str::to_owned)
}

// 封面只接收不带凭据的酷狗图床 URL，HTTP 图床统一使用 HTTPS。
fn picture(value: &Value) -> Option<String> {
    let text = value.as_str()?;
    if text.len() > 8_192 {
        return None;
    }
    let mut url = Url::parse(text).ok()?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
        || !url
            .host_str()
            .is_some_and(|host| host == "kugou.com" || host.ends_with(".kugou.com"))
    {
        return None;
    }
    url.set_scheme("https").ok()?;
    Some(url.into())
}

// 检查云歌单引用自带的库拥有者和类别，只接受标准或概念版原生的复合引用。
fn cloud_ref<'a>(reference: &'a str, uid: &str) -> Option<(PlaylistKind, &'a str)> {
    let mut parts = reference.split(':');
    if parts.next()? != "kugou" || parts.next()? != "cloudlist" || parts.next()? != uid {
        return None;
    }
    let kind = match parts.next()? {
        "0" => PlaylistKind::Created,
        "1" => PlaylistKind::Subscribed,
        _ => return None,
    };
    let id = parts.next().filter(|id| numeric_id(id))?;
    (parts.next().is_none() && numeric_id(uid)).then_some((kind, id))
}

// TuneWeave 的云歌单内容摘要绑定版本前缀及固定长度哈希，不作为登录凭证使用。
fn valid_snapshot(value: &str) -> bool {
    value
        .strip_prefix("kugou-cloudlist-v3-")
        .is_some_and(|hash| hash.len() == 32 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()))
}

// 核对范围内的请求窗口，避免大范围偏移或超出原生目录允许的单页大小。
fn valid_window(uid: &str, offset: u32, limit: u32, max: u64) -> bool {
    numeric_id(uid) && u64::from(offset) <= max && (1..=100).contains(&limit)
}

// 有真实已登录账号时绑定版型和代际，注销、重登或排队后发生变化立即失效。
fn generation(slot: &Slot, uid: &str, edition: Edition) -> Result<u64, String> {
    let login = slot.state()?;
    login
        .session
        .as_ref()
        .filter(|session| session.account.uid == uid && session.account.edition == Some(edition))
        .map(|_| login.generation)
        .ok_or_else(|| CHANGED.to_owned())
}

// 先匿名核对服务在当前实例上启用所需能力，从未通过校验的实例读取凭证前退出。
async fn require_library_capability() -> Result<(), String> {
    let reply = request(
        Platform::Kugou,
        Method::GET,
        "capabilities?platform=kugou",
        None,
        None,
    )
    .await?;
    if supports_library(&reply) {
        Ok(())
    } else {
        Err(UNSUPPORTED.into())
    }
}

// 只有已注册并主动声明账号歌单、详情读和调用方凭据的酷狗实例可启用。
fn supports_library(reply: &Reply) -> bool {
    reply
        .data()
        .ok()
        .and_then(Value::as_array)
        .and_then(|entries| entries.iter().find(|entry| entry["platform"] == "kugou"))
        .is_some_and(|entry| {
            entry["registered"] == true
                && entry["capabilities"]
                    .as_array()
                    .is_some_and(|capabilities| {
                        [
                            "caller_managed_credentials",
                            "account_playlists",
                            "playlist_read",
                        ]
                        .iter()
                        .all(|name| {
                            capabilities
                                .iter()
                                .any(|capability| capability.as_str() == Some(name))
                        })
                    })
        })
}

// 校验完整原生分页的实际数量、边界及继续位置，不接受截断或跨平台的数据。
fn checked_page<'a>(
    reply: &'a Reply,
    uid: &str,
    offset: u32,
    limit: u32,
    max: u64,
) -> Result<Page<'a>, String> {
    let entries = reply.data()?.as_array().ok_or(INVALID_PAGE)?;
    let page = &reply.body["meta"]["pagination"];
    let extensions = &page["extensions"];
    let total = page["total"]
        .as_u64()
        .filter(|total| *total <= max)
        .ok_or(INVALID_PAGE)?;
    let expected = total
        .saturating_sub(u64::from(offset))
        .min(u64::from(limit));
    let consumed = u64::from(offset) + expected;
    let more = consumed < total;
    let next_offset = more.then_some(consumed as u32);
    if reply.body["meta"]["platform"] != "kugou"
        || extensions["library_owner_id"] != uid
        || extensions["complete_read"] != true
        || page["offset"].as_u64() != Some(u64::from(offset))
        || page["limit"].as_u64() != Some(u64::from(limit))
        || entries.len() as u64 != expected
        || page["has_more"].as_bool() != Some(more)
        || page["next_offset"] != serde_json::json!(next_offset)
    {
        return Err(INVALID_PAGE.into());
    }
    Ok(Page {
        entries,
        extensions,
        total,
        next_offset,
    })
}

// 返回同一库目录中的有限资料，并从确切的平台系统类型识别默认收藏和喜欢歌单。
fn playlist_items(page: &Page<'_>, uid: &str) -> Result<Vec<PlaylistItem>, String> {
    if page.extensions["backend"] != "native_cloudlist_v8"
        || page.extensions["library_section"] != "all"
    {
        return Err(INVALID_PAGE.into());
    }
    let mut seen = HashSet::new();
    page.entries
        .iter()
        .map(|item| {
            let reference = item["ref"].as_str().ok_or(INVALID_PAGE)?;
            let (kind, list_id) = cloud_ref(reference, uid).ok_or(INVALID_PAGE)?;
            let extensions = &item["extensions"];
            let list_type = if kind == PlaylistKind::Created { 0 } else { 1 };
            if item["platform"] != "kugou"
                || item["id"].as_str() != reference.strip_prefix("kugou:")
                || extensions["library_owner_id"] != uid
                || extensions["backend"] != "native_cloudlist_v8"
                || extensions["list_type"].as_u64() != Some(list_type)
                || extensions["list_id"]
                    .as_u64()
                    .map(|id| id.to_string())
                    .as_deref()
                    != Some(list_id)
                || !seen.insert(reference)
            {
                return Err(INVALID_PAGE.into());
            }
            let system_role = match (kind, extensions["system_playlist"].as_str()) {
                (PlaylistKind::Created, Some("liked_tracks")) => Some("favorites"),
                (PlaylistKind::Created, Some("default_collection")) => Some("default"),
                _ => None,
            };
            Ok(PlaylistItem {
                reference: reference.to_owned(),
                title: title(&item["name"]).ok_or(INVALID_PAGE)?,
                cover_url: picture(&item["cover_url"]),
                track_count: item["track_count"].as_u64(),
                kind,
                system_role,
            })
        })
        .collect()
}

// 检查曲目页绑定的源引用与摘要，失败时整页作废。
fn track_snapshot<'a>(
    extensions: &'a Value,
    unqualified_reference: &str,
    expected: Option<&str>,
) -> Result<&'a str, String> {
    let version = extensions["source_snapshot_id"]
        .as_str()
        .filter(|value| valid_snapshot(value))
        .ok_or(INVALID_PAGE)?;
    if extensions["backend"] != "native_cloudlist_tracks_v3"
        || extensions["playlist_ref"] != unqualified_reference
    {
        return Err(INVALID_PAGE.into());
    }
    if expected.is_some_and(|expected| expected != version) {
        return Err(CHANGED_SNAPSHOT.into());
    }
    Ok(version)
}

// 将原生曲目绑定到指定云歌单及页内位置，保留可验证的署名和版型编号。
fn track_metadata(entry: &Value, playlist: &str, position: u64) -> Result<CatalogTrack, String> {
    let id = entry["id"]
        .as_str()
        .filter(|value| numeric_id(value))
        .ok_or(INVALID_PAGE)?;
    let extensions = &entry["extensions"];
    if entry["platform"] != "kugou"
        || entry["ref"] != format!("kugou:{id}")
        || extensions["album_audio_id"] != id
        || extensions["playlist_ref"] != playlist
        || extensions["playlist_position"].as_u64() != Some(position)
    {
        return Err(INVALID_PAGE.into());
    }
    let mut artists = Vec::new();
    let mut artist_refs = Vec::new();
    for artist in entry["artists"].as_array().ok_or(INVALID_PAGE)? {
        let name = title(&artist["name"]).ok_or(INVALID_PAGE)?;
        if let Some(reference) = artist["ref"].as_str() {
            let artist_id = reference
                .strip_prefix("kugou:")
                .filter(|value| numeric_id(value))
                .ok_or(INVALID_PAGE)?;
            artist_refs.push(CatalogRef {
                id: artist_id.to_owned(),
                name: name.clone(),
            });
        }
        artists.push(name);
    }
    let album = &entry["album"];
    let album_name = title(&album["name"]);
    let album_ref = album["ref"]
        .as_str()
        .zip(album_name.as_ref())
        .and_then(|(reference, name)| {
            reference
                .strip_prefix("kugou:")
                .filter(|id| numeric_id(id))
                .map(|id| CatalogRef {
                    id: id.into(),
                    name: name.clone(),
                })
        });
    let hash = extensions["hash"]
        .as_str()
        .filter(|hash| hash.len() == 32 && hash.bytes().all(|c| c.is_ascii_hexdigit()))
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    Ok(CatalogTrack {
        platform: "kugou",
        id: hash,
        title: title(&entry["name"]).ok_or(INVALID_PAGE)?,
        artists,
        artist_refs,
        album: album_name,
        album_ref,
        cover_url: picture(&album["cover_url"]),
        duration_ms: entry["duration_ms"].as_u64(),
        source_url: String::new(),
        kugou_album_audio_id: id.to_owned(),
    })
}

// 查询同发行编号的缺失文件哈希，归并重复条目请求并在固定期限内交付完整页。
async fn complete_tracks(tracks: &mut [CatalogTrack]) -> Result<(), String> {
    timeout(Duration::from_secs(45), async {
        let mut hashes = HashMap::<String, String>::new();
        for track in tracks {
            if track.id.is_empty() {
                let hash = if let Some(known) = hashes.get(&track.kugou_album_audio_id) {
                    known.clone()
                } else {
                    let resolved = lookup_kugou_track_hash(&track.kugou_album_audio_id)
                        .await?
                        .ok_or(MISSING_HASH)?
                        .to_ascii_lowercase();
                    hashes.insert(track.kugou_album_audio_id.clone(), resolved.clone());
                    resolved
                };
                track.id = hash;
            }
            track.source_url = format!("https://www.kugou.com/song/#hash={}", track.id);
        }
        Ok::<(), String>(())
    })
    .await
    .map_err(|_| MISSING_HASH.to_owned())?
}

// 读取本人自建和收藏目录，向主窗口交付不含凭据且可分页的原生引用。
#[tauri::command]
pub async fn tuneweave_kugou_account_playlists(
    window: WebviewWindow,
    state: State<'_, Accounts>,
    uid: String,
    edition: Edition,
    offset: u32,
    limit: u32,
) -> Result<AccountPlaylistPage, String> {
    let slot = state.slot(&window, Platform::Kugou)?;
    if !valid_window(&uid, offset, limit, MAX_LIBRARY) {
        return Err(INVALID_PAGE.into());
    }
    let bound = generation(slot, &uid, edition)?;
    let _order = slot.requests.lock().await;
    require_library_capability().await?;
    if generation(slot, &uid, edition)? != bound {
        return Err(CHANGED.into());
    }
    let path = format!("account/playlists?platform=kugou&offset={offset}&limit={limit}");
    let reply = account_request(
        slot,
        Platform::Kugou,
        &uid,
        Some(edition),
        false,
        Method::GET,
        &path,
    )
    .await?;
    let page = checked_page(&reply, &uid, offset, limit, MAX_LIBRARY)?;
    let items = playlist_items(&page, &uid)?;
    let version = page.extensions["total_ver"].as_u64().ok_or(INVALID_PAGE)?;
    if generation(slot, &uid, edition)? != bound {
        return Err(CHANGED.into());
    }
    Ok(AccountPlaylistPage {
        uid,
        edition,
        items,
        snapshot_id: version.to_string(),
        total: page.total,
        next_offset: page.next_offset,
    })
}

// 分页读取同账号原生歌单，后续页必须继续匹配首次确认的完整内容摘要。
#[tauri::command]
pub async fn tuneweave_kugou_account_playlist_tracks(
    window: WebviewWindow,
    state: State<'_, Accounts>,
    uid: String,
    edition: Edition,
    reference: String,
    offset: u32,
    limit: u32,
    snapshot_id: Option<String>,
) -> Result<AccountPlaylistTracks, String> {
    let slot = state.slot(&window, Platform::Kugou)?;
    if !valid_window(&uid, offset, limit, MAX_TRACKS)
        || cloud_ref(&reference, &uid).is_none()
        || (offset > 0 && snapshot_id.is_none())
        || snapshot_id
            .as_deref()
            .is_some_and(|value| !valid_snapshot(value))
    {
        return Err(INVALID_PAGE.into());
    }
    let bound = generation(slot, &uid, edition)?;
    let reply = {
        let _order = slot.requests.lock().await;
        require_library_capability().await?;
        if generation(slot, &uid, edition)? != bound {
            return Err(CHANGED.into());
        }
        let path = format!("playlists/{reference}/tracks?offset={offset}&limit={limit}");
        account_request(
            slot,
            Platform::Kugou,
            &uid,
            Some(edition),
            false,
            Method::GET,
            &path,
        )
        .await?
    };
    let page = checked_page(&reply, &uid, offset, limit, MAX_TRACKS)?;
    let unqualified = reference.strip_prefix("kugou:").ok_or(INVALID)?;
    let version = track_snapshot(page.extensions, unqualified, snapshot_id.as_deref())?;
    let mut tracks = page
        .entries
        .iter()
        .enumerate()
        .map(|(index, entry)| track_metadata(entry, unqualified, u64::from(offset) + index as u64))
        .collect::<Result<Vec<_>, _>>()?;
    complete_tracks(&mut tracks).await?;
    if generation(slot, &uid, edition)? != bound {
        return Err(CHANGED.into());
    }
    Ok(AccountPlaylistTracks {
        uid,
        edition,
        reference,
        tracks,
        snapshot_id: version.to_owned(),
        total: page.total,
        next_offset: page.next_offset,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{Account, Session};
    use super::*;
    use reqwest::StatusCode;
    use serde_json::json;

    const UID: &str = "111";
    const SNAPSHOT: &str = "kugou-cloudlist-v3-1234567890abcdef1234567890abcdef";

    // 使用 TuneWeave 成功包络和内存凭据替身，避免接触真实账户。
    fn reply(data: Value) -> Reply {
        Reply {
            status: StatusCode::OK,
            body: json!({"ok": true, "data": data}),
            rotated: None,
        }
    }

    // 原生目录复用 TuneWeave 的完整快照字段。
    fn catalog_response() -> Reply {
        let mut reply = reply(json!([
            {
                "platform": "kugou", "ref": "kugou:cloudlist:111:0:7", "id": "cloudlist:111:0:7",
                "name": "本人的歌单", "track_count": 4, "cover_url": "http://imge.kugou.com/banner.jpg",
                "extensions": {"library_owner_id": UID, "backend": "native_cloudlist_v8", "list_type": 0,
                               "list_id": 7, "system_playlist": "liked_tracks"},
            },
            {
                "platform": "kugou", "ref": "kugou:cloudlist:111:1:8", "id": "cloudlist:111:1:8",
                "name": "收藏其他人的歌单", "cover_url": "https://kugou.com.example/owned.jpg",
                "extensions": {"library_owner_id": UID, "backend": "native_cloudlist_v8", "list_type": 1,
                               "list_id": 8, "source_user_id": "222"},
            },
        ]));
        reply.body["meta"] = json!({
            "platform": "kugou",
            "pagination": {
                "total": 3, "limit": 2, "offset": 0, "has_more": true, "next_offset": 2,
                "extensions": {"library_owner_id": UID, "total_ver": 9, "complete_read": true,
                               "backend": "native_cloudlist_v8", "library_section": "all"},
            },
        });
        reply
    }

    // 只有当前实例注册了三种必需能力，才允许发送调用方凭据。
    #[test]
    fn requires_registered_native_capabilities() {
        let mut response = reply(json!([{"platform": "kugou", "registered": true,
            "capabilities": ["caller_managed_credentials", "account_playlists", "playlist_read"]}]));
        assert!(supports_library(&response));
        response.body["data"][0]["registered"] = json!(false);
        assert!(!supports_library(&response));
        response.body["data"][0]["registered"] = json!(true);
        response.body["data"][0]["capabilities"] = json!(["playlist_read"]);
        assert!(!supports_library(&response));
    }

    // 不把公开歌单、其他账户或格式畸形的资源标识作为私有库引用。
    #[test]
    fn accepts_only_native_cloud_refs_for_owner() {
        assert!(cloud_ref("kugou:cloudlist:111:0:7", UID).is_some());
        assert!(cloud_ref("kugou:cloudlist:111:1:7", UID).is_some());
        for candidate in [
            "kugou:7",
            "kugou:cloudlist:222:0:7",
            "kugou:cloudlist:111:2:7",
            "kugou:cloudlist:111:0:07",
            "kugou:cloudlist:111:0:7?other",
            "kuwo:cloudlist:111:0:7",
        ] {
            assert!(cloud_ref(candidate, UID).is_none(), "{candidate}");
        }
    }

    // 目录保持自建、收藏及上游系统类型，不暴露作者账户及不可信封面。
    #[test]
    fn validates_directory_and_owned_reference_metadata() {
        let mut response = catalog_response();
        let page = checked_page(&response, UID, 0, 2, MAX_LIBRARY).unwrap();
        assert_eq!(page.next_offset, Some(2));
        let items = playlist_items(&page, UID).unwrap();
        let json = serde_json::to_value(items).unwrap();
        assert_eq!(json[0]["kind"], "created");
        assert_eq!(json[0]["systemRole"], "favorites");
        assert_eq!(json[0]["coverUrl"], "https://imge.kugou.com/banner.jpg");
        assert_eq!(json[1]["kind"], "subscribed");
        assert!(json[1]["coverUrl"].is_null());
        assert!(json[1].get("sourceUserId").is_none());
        assert!(checked_page(&response, "222", 0, 2, MAX_LIBRARY).is_err());

        response.body["data"][1]["extensions"]["list_id"] = json!(7);
        let page = checked_page(&response, UID, 0, 2, MAX_LIBRARY).unwrap();
        assert!(playlist_items(&page, UID).is_err());
        response.body["meta"]["pagination"]["next_offset"] = json!(3);
        assert!(checked_page(&response, UID, 0, 2, MAX_LIBRARY).is_err());
    }

    // 锁定请求指定的云歌单和内容摘要，禁止使用不同列表或晚到的新版。
    #[test]
    fn rejects_mixed_playlist_snapshots() {
        let page = json!({
            "backend": "native_cloudlist_tracks_v3",
            "playlist_ref": "cloudlist:111:1:7",
            "source_snapshot_id": SNAPSHOT,
        });
        assert_eq!(
            track_snapshot(&page, "cloudlist:111:1:7", None),
            Ok(SNAPSHOT)
        );
        assert_eq!(
            track_snapshot(&page, "cloudlist:111:1:7", Some(SNAPSHOT)),
            Ok(SNAPSHOT)
        );
        assert!(track_snapshot(&page, "cloudlist:111:0:7", None).is_err());
        assert_eq!(
            track_snapshot(&page, "cloudlist:111:1:7", Some("changed")),
            Err(CHANGED_SNAPSHOT.into())
        );
    }

    // 歌曲文件哈希与专辑曲目编号各自保留，页内位置和专辑版型须与响应一致。
    #[test]
    fn maps_native_tracks_without_accepting_signed_audio() {
        let mut source = json!({
            "platform": "kugou", "id": "543", "ref": "kugou:543", "name": "歌曲",
            "artists": [{"ref": "kugou:98", "name": "歌手"}],
            "album": {"ref": "kugou:76", "name": "专辑", "cover_url": "https://imge.kugou.com/album.png"},
            "duration_ms": 180000,
            "extensions": {
                "album_audio_id": "543", "playlist_ref": "cloudlist:111:0:7", "playlist_position": 2,
                "hash": "AA112233445566778899AABBCCDDEEFF", "media_url": "https://example.com/private",
            },
        });
        let track = track_metadata(&source, "cloudlist:111:0:7", 2).unwrap();
        let json = serde_json::to_value(track).unwrap();
        assert_eq!(json["id"], "aa112233445566778899aabbccddeeff");
        assert_eq!(json["kugouAlbumAudioId"], "543");
        assert_eq!(json["artistRefs"][0]["id"], "98");
        assert_eq!(json["albumRef"]["id"], "76");
        assert!(json.get("mediaUrl").is_none());
        assert!(track_metadata(&source, "cloudlist:111:0:7", 1).is_err());
        source["extensions"]["album_audio_id"] = json!("544");
        assert!(track_metadata(&source, "cloudlist:111:0:7", 2).is_err());
    }

    // 即使同 UID 已经用另一个客户端版型登录，旧目录请求仍不能继续交付。
    #[test]
    fn binds_the_selected_account_edition_and_generation() {
        let slot = Slot::default();
        let mut login = slot.state().unwrap();
        login.session = Some(Session {
            account: Account {
                uid: UID.to_owned(),
                name: "测试账号".to_owned(),
                edition: Some(Edition::Standard),
                can_add_favorites: false,
            },
            credential: "twc1_fixture".to_owned(),
        });
        login.generation = 4;
        drop(login);
        assert_eq!(generation(&slot, UID, Edition::Standard), Ok(4));
        assert!(generation(&slot, UID, Edition::Concept).is_err());
        assert!(generation(&slot, "222", Edition::Standard).is_err());
        slot.state().unwrap().generation = 5;
        assert_eq!(generation(&slot, UID, Edition::Standard), Ok(5));
    }
}
