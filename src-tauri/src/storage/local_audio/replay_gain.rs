use serde::Serialize;
use std::io::{Read, Seek, SeekFrom};

const COMMENT_BLOCK_LIMIT: usize = 128 * 1024;
const COMMENT_COUNT_LIMIT: u32 = 512;
const METADATA_BLOCK_LIMIT: usize = 64;

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReplayGain {
    gain_db: f64,
    peak: f64,
}

// 读取 RFC 9639 长度前缀的 Vorbis 字段，任何越界或截断都会跳过标准化。
fn length_prefixed<'a>(data: &mut &'a [u8]) -> Option<&'a [u8]> {
    let length = u32::from_le_bytes(data.get(..4)?.try_into().ok()?) as usize;
    let (field, tail) = data.get(4..)?.split_at_checked(length)?;
    *data = tail;
    Some(field)
}

// 仅接受一份有单位的曲目增益和一份有效峰值。专辑标签与重复字段不参与。
fn parse_comments(mut data: &[u8]) -> Option<ReplayGain> {
    std::str::from_utf8(length_prefixed(&mut data)?).ok()?;
    let fields = u32::from_le_bytes(data.get(..4)?.try_into().ok()?);
    if fields > COMMENT_COUNT_LIMIT {
        return None;
    }
    data = &data[4..];
    let mut gain_db = None;
    let mut peak = None;
    for _ in 0..fields {
        let field = std::str::from_utf8(length_prefixed(&mut data)?).ok()?;
        let (name, value) = field.split_once('=')?;
        if name.eq_ignore_ascii_case("REPLAYGAIN_TRACK_GAIN") {
            let mut tokens = value.split_whitespace();
            let number = tokens.next()?.parse::<f64>().ok()?;
            if gain_db.is_some()
                || !tokens.next()?.eq_ignore_ascii_case("dB")
                || tokens.next().is_some()
                || !number.is_finite()
                || number.abs() > 60.0
            {
                return None;
            }
            gain_db = Some(number);
        } else if name.eq_ignore_ascii_case("REPLAYGAIN_TRACK_PEAK") {
            let number = value.trim().parse::<f64>().ok()?;
            if peak.is_some() || !number.is_finite() || number <= 0.0 || number > 8.0 {
                return None;
            }
            peak = Some(number);
        }
    }
    if !data.is_empty() {
        return None;
    }
    Some(ReplayGain {
        gain_db: gain_db?,
        peak: peak?,
    })
}

// 读取已经核验的 FLAC 文件，只解析有界注释，不读取音轨或大幅封面。
pub(super) fn read_flac_replay_gain(
    file: &mut (impl Read + Seek),
    bytes: u64,
) -> Option<ReplayGain> {
    file.rewind().ok()?;
    let mut header = [0; 4];
    file.read_exact(&mut header).ok()?;
    if &header != b"fLaC" {
        return None;
    }
    let mut found_comments = false;
    let mut result = None;
    for index in 0..METADATA_BLOCK_LIMIT {
        file.read_exact(&mut header).ok()?;
        let block_type = header[0] & 0x7f;
        let length = u32::from_be_bytes([0, header[1], header[2], header[3]]) as usize;
        if block_type == 127
            || (index == 0 && (block_type != 0 || length != 34))
            || (index > 0 && block_type == 0)
            || file.stream_position().ok()?.checked_add(length as u64)? > bytes
        {
            return None;
        }
        if block_type == 4 {
            if found_comments || length > COMMENT_BLOCK_LIMIT {
                return None;
            }
            found_comments = true;
            let mut comments = vec![0; length];
            file.read_exact(&mut comments).ok()?;
            result = parse_comments(&comments);
        } else {
            file.seek(SeekFrom::Current(length as i64)).ok()?;
        }
        if header[0] & 0x80 != 0 {
            return result;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    // 生成 FLAC 流标识、合法的 STREAMINFO 长度和规范注释头供解析测试。
    fn tagged(fields: &[&str]) -> Vec<u8> {
        let mut data = b"fLaC\0\0\0\x22".to_vec();
        data.resize(42, 0);
        let mut block = b"\x05\0\0\0Mirai".to_vec();
        block.extend((fields.len() as u32).to_le_bytes());
        for field in fields {
            block.extend((field.len() as u32).to_le_bytes());
            block.extend(field.as_bytes());
        }
        let length = (block.len() as u32).to_be_bytes();
        data.extend([0x84, length[1], length[2], length[3]]);
        data.extend(block);
        data
    }

    #[test]
    fn reads_only_explicit_track_gain_and_peak() {
        let audio = tagged(&[
            "TITLE=示例",
            "replaygain_track_gain=-7.25 dB",
            "REPLAYGAIN_TRACK_PEAK=0.92",
            "REPLAYGAIN_ALBUM_GAIN=+6 dB",
        ]);
        let length = audio.len() as u64;
        assert_eq!(
            read_flac_replay_gain(&mut Cursor::new(audio), length),
            Some(ReplayGain {
                gain_db: -7.25,
                peak: 0.92
            })
        );
    }

    #[test]
    fn ignores_incomplete_duplicate_oversized_and_malformed_tags() {
        for wav in [
            tagged(&["REPLAYGAIN_ALBUM_GAIN=-6 dB", "REPLAYGAIN_ALBUM_PEAK=0.9"]),
            tagged(&["REPLAYGAIN_TRACK_GAIN=5 dB", "REPLAYGAIN_TRACK_PEAK=NaN"]),
            tagged(&["REPLAYGAIN_TRACK_GAIN=5 dB", "REPLAYGAIN_TRACK_PEAK=0"]),
            tagged(&["REPLAYGAIN_TRACK_GAIN=5", "REPLAYGAIN_TRACK_PEAK=0.8"]),
            tagged(&[
                "REPLAYGAIN_TRACK_GAIN=5 dB",
                "REPLAYGAIN_TRACK_GAIN=1 dB",
                "REPLAYGAIN_TRACK_PEAK=0.5",
            ]),
        ] {
            let length = wav.len() as u64;
            assert_eq!(read_flac_replay_gain(&mut Cursor::new(wav), length), None);
        }
        let mut truncated = tagged(&["REPLAYGAIN_TRACK_GAIN=-4 dB", "REPLAYGAIN_TRACK_PEAK=1"]);
        truncated.pop();
        let length = truncated.len() as u64;
        assert_eq!(
            read_flac_replay_gain(&mut Cursor::new(truncated), length),
            None
        );
        let padded = format!("DESCRIPTION={}", "a".repeat(COMMENT_BLOCK_LIMIT));
        let oversized = tagged(&[
            "REPLAYGAIN_TRACK_GAIN=1 dB",
            "REPLAYGAIN_TRACK_PEAK=0.5",
            &padded,
        ]);
        let length = oversized.len() as u64;
        assert_eq!(
            read_flac_replay_gain(&mut Cursor::new(oversized), length),
            None
        );
    }
}
