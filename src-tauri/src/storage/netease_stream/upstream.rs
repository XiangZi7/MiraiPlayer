use reqwest::{
    Client, RequestBuilder, Response, StatusCode, Url,
    header::{self, HeaderMap, HeaderName},
};

#[derive(Clone, Debug)]
pub(super) struct Metadata {
    /// 本次授权资源的完整字节数。
    pub(super) total: u64,
    /// 本段实际可读取的最后一个字节，服务端可能提前截段。
    pub(super) end: u64,
    /// 仅用强校验标识续传，不能用弱标识证明两个分段的字节相同。
    strong_etag: Option<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Failure {
    Retry,
    Invalid,
}

// 拒绝重复或不符合格式的响应头，避免多个互相矛盾的长度或编码。
fn field(headers: &HeaderMap, key: HeaderName) -> Result<Option<&str>, Failure> {
    let mut values = headers.get_all(key).iter();
    let first = values.next();
    if values.next().is_some() {
        return Err(Failure::Invalid);
    }
    first
        .map(|value| value.to_str().map(str::trim))
        .transpose()
        .map_err(|_| Failure::Invalid)
}

// HTTP 字节位置只接受无符号十进制数字，拒绝通配符、前导加号和溢出。
fn number(text: &str) -> Result<u64, Failure> {
    if !text.bytes().all(|c| c.is_ascii_digit()) {
        return Err(Failure::Invalid);
    }
    text.parse().map_err(|_| Failure::Invalid)
}

// 核对 CDN 实际返回的范围，从非零位置续传时绝不能把整曲当作尾部数据。
fn bounds(range: &str, start: u64) -> Result<(u64, u64), Failure> {
    let (unit, range) = range.split_once(' ').ok_or(Failure::Invalid)?;
    let (part, total) = range.split_once('/').ok_or(Failure::Invalid)?;
    let (first, last) = part.split_once('-').ok_or(Failure::Invalid)?;
    let (end, total) = (number(last)?, number(total)?);
    if !unit.eq_ignore_ascii_case("bytes") || number(first)? != start || start > end || end >= total
    {
        return Err(Failure::Invalid);
    }
    Ok((end, total))
}

// 在线播放允许 no-store，原始音频只交给内存缓冲；拒绝授权失效、错误页和不一致的资源。
fn metadata(
    status: StatusCode,
    headers: &HeaderMap,
    start: u64,
    known: Option<&Metadata>,
) -> Result<Metadata, Failure> {
    if status == StatusCode::REQUEST_TIMEOUT || status.is_server_error() {
        return Err(Failure::Retry);
    }
    let kind = field(headers, header::CONTENT_TYPE)?
        .ok_or(Failure::Invalid)?
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase();
    let audio = kind
        .strip_prefix("audio/")
        .is_some_and(|subtype| !subtype.is_empty() && !subtype.contains([',', ' ', '/']));
    if (!audio && kind != "application/octet-stream")
        || field(headers, header::CONTENT_ENCODING)?
            .is_some_and(|coding| !coding.eq_ignore_ascii_case("identity"))
    {
        return Err(Failure::Invalid);
    }
    let length = field(headers, header::CONTENT_LENGTH)?
        .map(number)
        .transpose()?;
    if field(headers, header::TRANSFER_ENCODING)?
        .is_some_and(|coding| length.is_some() || !coding.eq_ignore_ascii_case("chunked"))
    {
        return Err(Failure::Invalid);
    }
    let range = field(headers, header::CONTENT_RANGE)?;
    let (end, total) = match (status, range) {
        (StatusCode::PARTIAL_CONTENT, Some(range)) => bounds(range, start)?,
        (StatusCode::OK, None) if start == 0 => {
            let size = length.filter(|value| *value > 0).ok_or(Failure::Invalid)?;
            (size - 1, size)
        }
        _ => return Err(Failure::Invalid),
    };
    let tag = field(headers, header::ETAG)?.filter(|tag| {
        tag.strip_prefix('"')
            .and_then(|value| value.strip_suffix('"'))
            .is_some_and(|value| {
                value
                    .bytes()
                    .all(|byte| byte.is_ascii_graphic() && byte != b'"')
            })
    });
    // 远超单曲实际体积的长度不参与偏移计算，也不允许短于媒体签名探测区。
    if !(64..=16 * 1024 * 1024 * 1024).contains(&total)
        || length.is_some_and(|size| size != end - start + 1)
        || known.is_some_and(|prev| {
            prev.total != total
                || prev
                    .strong_etag
                    .as_deref()
                    .is_some_and(|old| Some(old) != tag)
        })
    {
        return Err(Failure::Invalid);
    }
    Ok(Metadata {
        total,
        end,
        strong_etag: tag.map(str::to_owned),
    })
}

// 只请求签名地址对应的原始字节，不向 CDN 转发点播授权。
fn range_request(
    client: &Client,
    url: &Url,
    start: u64,
    known: Option<&Metadata>,
) -> RequestBuilder {
    let mut request = client
        .get(url.clone())
        .header(header::ACCEPT_ENCODING, "identity")
        .header(header::RANGE, format!("bytes={start}-"));
    if let Some(tag) = known.and_then(|prev| prev.strong_etag.as_deref()) {
        request = request.header(header::IF_RANGE, tag);
    }
    request
}

// 只交回通过校验的流式响应，错误不携带可能含签名的地址或上游响应。
pub(super) async fn request(
    client: &Client,
    url: &Url,
    start: u64,
    known: Option<&Metadata>,
) -> Result<(Metadata, Response), Failure> {
    let response = range_request(client, url, start, known)
        .send()
        .await
        .map_err(|error| {
            if error.is_builder() || error.is_redirect() {
                Failure::Invalid
            } else {
                Failure::Retry
            }
        })?;
    let info = metadata(response.status(), response.headers(), start, known)?;
    Ok((info, response))
}

#[cfg(test)]
mod tests {
    use super::*;

    // 构造仅允许内存播放的音频分段，不访问外部站点。
    fn segment() -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            header::CONTENT_TYPE,
            "audio/flac; charset=binary".parse().unwrap(),
        );
        headers.insert(header::CACHE_CONTROL, "private, no-store".parse().unwrap());
        headers.insert(header::CONTENT_RANGE, "bytes 20-59/128".parse().unwrap());
        headers.insert(header::CONTENT_LENGTH, "40".parse().unwrap());
        headers
    }

    // CDN 可以分段返回数据，但首尾位置和总长度必须可核对。
    #[test]
    fn validates_partial_responses() {
        let mut headers = segment();
        let checked = metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).unwrap();
        assert_eq!((checked.total, checked.end), (128, 59));
        for range in [
            "bytes 0-39/128",
            "bytes 20-19/128",
            "bytes 20-59/59",
            "bytes 20-60/128",
            "bytes 20-59/*",
            "bytes +20-59/128",
            "bytes 20-59/18446744073709551616",
            "bytes 20-59/18446744073709551615",
            "items 20-59/128",
        ] {
            headers.insert(header::CONTENT_RANGE, range.parse().unwrap());
            assert_eq!(
                metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).unwrap_err(),
                Failure::Invalid
            );
        }
        headers.remove(header::CONTENT_RANGE);
        assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).is_err());
        assert!(metadata(StatusCode::OK, &headers, 0, None).is_err());
        headers.insert(header::CONTENT_LENGTH, "128".parse().unwrap());
        assert!(metadata(StatusCode::OK, &headers, 20, None).is_err());
        assert_eq!(
            metadata(StatusCode::OK, &headers, 0, None).unwrap().total,
            128
        );
        headers.remove(header::CONTENT_LENGTH);
        assert!(metadata(StatusCode::OK, &headers, 0, None).is_err());
    }

    // 强标识用于 If-Range 和版本检查，弱标识不随续传请求发送。
    #[test]
    fn checks_version_on_resume() {
        let mut headers = segment();
        let client = Client::new();
        let url = Url::parse("https://example.test/audio").unwrap();
        headers.insert(header::ETAG, r#""abc""#.parse().unwrap());
        let info = metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).unwrap();
        let request = range_request(&client, &url, 60, Some(&info))
            .build()
            .unwrap();
        assert_eq!(request.headers()[header::IF_RANGE], r#""abc""#);
        assert_eq!(request.headers()[header::RANGE], "bytes=60-");
        assert_eq!(request.headers()[header::ACCEPT_ENCODING], "identity");
        headers.insert(header::CONTENT_RANGE, "bytes 60-99/129".parse().unwrap());
        assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 60, Some(&info)).is_err());
        headers.insert(header::CONTENT_RANGE, "bytes 60-99/128".parse().unwrap());
        assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 60, Some(&info)).is_ok());
        headers.insert(header::ETAG, r#"W/"abc""#.parse().unwrap());
        assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 60, Some(&info)).is_err());
        let weak = metadata(StatusCode::PARTIAL_CONTENT, &headers, 60, None).unwrap();
        let request = range_request(&client, &url, 100, Some(&weak))
            .build()
            .unwrap();
        assert!(!request.headers().contains_key(header::IF_RANGE));
    }

    // 只对可恢复的上游故障重试，权限拒绝、限流、重定向或错误响应直接结束。
    #[test]
    fn rejects_unsafe_media_and_non_retryable_status() {
        for status in [403, 404, 416, 429, 302, 408, 500, 503] {
            let expected = if status == 408 || status >= 500 {
                Failure::Retry
            } else {
                Failure::Invalid
            };
            assert_eq!(
                metadata(StatusCode::from_u16(status).unwrap(), &segment(), 20, None).unwrap_err(),
                expected
            );
        }
        let mut headers = segment();
        headers.append(header::CONTENT_RANGE, "bytes 21-60/128".parse().unwrap());
        assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).is_err());
        for (key, value) in [
            (header::CONTENT_TYPE, "text/html"),
            (header::CONTENT_TYPE, "audio/"),
            (header::CONTENT_ENCODING, "gzip"),
            (header::TRANSFER_ENCODING, "chunked"),
        ] {
            let mut headers = segment();
            headers.insert(key, value.parse().unwrap());
            assert!(metadata(StatusCode::PARTIAL_CONTENT, &headers, 20, None).is_err());
        }
    }
}
