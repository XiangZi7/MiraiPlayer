use std::fs::File;
use std::io::{self, BufReader, Seek};

use lofty::config::{ParseOptions, ParsingMode, WriteOptions};
use lofty::file::{AudioFile, FileType, TaggedFile, TaggedFileExt};
use lofty::io::FileLike;
use lofty::picture::{Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagExt};

use super::DownloadInput;

// Lofty 写入 MP4 和 Ogg 时需要把整个文件读入内存，过大的文件只保留下载记录中的资料。
const MAX_BUFFERED_BYTES: u64 = 64 * 1024 * 1024;

// 只向独立的临时副本写标签，失败时调用方仍可发布未经改动的原文件。
pub(super) fn write_tags(
    source: &mut File,
    output: &mut File,
    extension: &str,
    input: &DownloadInput,
    cover: Option<&[u8]>,
) -> Result<(), String> {
    let bytes = source.metadata().map_err(|e| e.to_string())?.len();
    if matches!(extension, "m4a" | "ogg") && bytes > MAX_BUFFERED_BYTES {
        return Err("文件过大，跳过内嵌标签。".into());
    }
    // 裸 AAC 加上 ID3 前缀会使本地音频识别误判为 MP3。
    if extension == "aac" {
        return Err("裸 AAC 暂不内嵌标签。".into());
    }
    source.rewind().map_err(|e| e.to_string())?;
    if io::copy(source, output).map_err(|e| e.to_string())? != bytes {
        return Err("音频副本不完整。".into());
    }
    tag_copy(output, extension, input, cover)
}

// 从文件内容识别容器并严格解析已有标签，避免对损坏的文件执行改写。
fn read_audio(file: &mut impl FileLike, options: ParseOptions) -> Result<TaggedFile, String> {
    file.rewind().map_err(|e| e.to_string())?;
    Probe::new(BufReader::new(file))
        .options(options)
        .guess_file_type()
        .map_err(|e| e.to_string())?
        .read()
        .map_err(|e| e.to_string())
}

// 排除界面用的缺省文字，避免把占位符当作歌曲资料永久写入。
fn has_value(value: &str) -> bool {
    !matches!(
        value.trim(),
        "" | "—" | "未知歌手" | "未知专辑" | "未知歌曲"
    )
}

// 只补足主标签缺失的资料，保留原有封面、多个歌手、曲序及其他格式专属字段。
fn tag_copy(
    file: &mut impl FileLike,
    extension: &str,
    input: &DownloadInput,
    cover: Option<&[u8]>,
) -> Result<(), String> {
    let options = ParseOptions::new().parsing_mode(ParsingMode::Strict);
    let mut audio = read_audio(file, options)?;
    let format = audio.file_type();
    if !matches!(
        (extension, format),
        ("mp3", FileType::Mpeg)
            | ("flac", FileType::Flac)
            | ("m4a", FileType::Mp4)
            | ("wav", FileType::Wav)
            | ("ogg", FileType::Vorbis | FileType::Opus | FileType::Speex)
    ) || audio.properties().sample_rate().unwrap_or_default() == 0
        || audio.properties().channels().unwrap_or_default() == 0
    {
        return Err("音频格式或属性不匹配。".into());
    }

    let tag_type = format.primary_tag_type();
    let mut tag = audio.remove(tag_type).unwrap_or_else(|| Tag::new(tag_type));
    let mut changed = false;
    for (key, value) in [
        (ItemKey::TrackTitle, input.title.trim()),
        (ItemKey::TrackArtist, input.artist.trim()),
        (ItemKey::AlbumTitle, input.album.trim()),
    ] {
        if has_value(value) && !tag.get_strings(key).any(has_value) {
            changed |= tag.insert_text(key, value.to_owned());
        }
    }
    if let Some(mut bytes) = cover
        && !tag.pictures().iter().any(|picture| {
            matches!(
                picture.pic_type(),
                PictureType::CoverFront | PictureType::Other
            )
        })
        && let Ok(mut picture) = Picture::from_reader(&mut bytes)
    {
        picture.set_pic_type(PictureType::CoverFront);
        tag.push_picture(picture);
        changed = true;
    }
    if !changed {
        return Ok(());
    }

    file.rewind().map_err(|e| e.to_string())?;
    tag.save_to(file, WriteOptions::new().parse_options(options))
        .map_err(|e| e.to_string())?;
    // 回读确保副本仍包含可识别的原音轨，标签损坏时不替换下载原件。
    let saved = read_audio(file, options)?;
    if saved.file_type() != format
        || saved.properties().sample_rate() != audio.properties().sample_rate()
        || saved.properties().channels() != audio.properties().channels()
        || saved.primary_tag().is_none()
    {
        return Err("内嵌标签后音频校验未通过。".into());
    }
    Ok(())
}

// 构造 8 kHz 单声道的静音 PCM 容器，用于验证改写前后的音频内容。
#[cfg(test)]
pub(super) fn silent_wav() -> Vec<u8> {
    let mut wav = b"RIFF\x24\x08\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\0\x08\0\0".to_vec();
    wav.resize(44 + 2048, 0);
    wav
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    // 只构建写标签需要的普通元数据，不携带授权凭据。
    fn input() -> DownloadInput {
        serde_json::from_value(serde_json::json!({
            "platform": "netease", "id": "123", "title": "测试曲目",
            "artist": "测试歌手", "album": "测试专辑"
        }))
        .unwrap()
    }

    // 验证标签和嵌图能回读，音频数据区的内容保持不变。
    #[test]
    fn embeds_text_and_cover_without_changing_samples() {
        let original = silent_wav();
        let mut file = Cursor::new(original.clone());
        let mut cover = Cursor::new(Vec::new());
        image::RgbImage::new(1, 1)
            .write_to(&mut cover, image::ImageFormat::Png)
            .unwrap();
        tag_copy(&mut file, "wav", &input(), Some(cover.get_ref())).unwrap();
        let audio = read_audio(&mut file, ParseOptions::new()).unwrap();
        let tag = audio.primary_tag().unwrap();
        assert_eq!(tag.get_string(ItemKey::TrackTitle), Some("测试曲目"));
        assert_eq!(tag.get_string(ItemKey::TrackArtist), Some("测试歌手"));
        assert_eq!(tag.get_string(ItemKey::AlbumTitle), Some("测试专辑"));
        assert_eq!(tag.pictures()[0].pic_type(), PictureType::CoverFront);
        assert_eq!(tag.pictures()[0].data(), cover.get_ref());
        let data = &original[36..];
        assert!(
            file.get_ref()
                .windows(data.len())
                .any(|chunk| chunk == data)
        );
    }

    // 已有真实信息和其他标签应保留，占位符与失效封面不能影响有效字段的写入。
    #[test]
    fn keeps_existing_metadata_and_omits_placeholders() {
        let mut file = Cursor::new(silent_wav());
        let mut tag = Tag::new(FileType::Wav.primary_tag_type());
        tag.insert_text(ItemKey::TrackArtist, "原歌手".into());
        tag.insert_text(ItemKey::Genre, "原流派".into());
        tag.save_to(&mut file, WriteOptions::new()).unwrap();
        let mut input = input();
        input.album = " 未知专辑 ".into();
        tag_copy(&mut file, "wav", &input, Some(b"invalid")).unwrap();
        let audio = read_audio(&mut file, ParseOptions::new()).unwrap();
        let tag = audio.primary_tag().unwrap();
        assert_eq!(tag.get_string(ItemKey::TrackTitle), Some("测试曲目"));
        assert_eq!(tag.get_string(ItemKey::TrackArtist), Some("原歌手"));
        assert_eq!(tag.get_string(ItemKey::Genre), Some("原流派"));
        assert!(tag.get_string(ItemKey::AlbumTitle).is_none());
        assert!(tag.pictures().is_empty());
    }

    // 只有魔数的伪 FLAC 和扩展名不匹配的音频不能进入改写流程。
    #[test]
    fn rejects_invalid_and_mismatched_files() {
        let mut fake = b"fLaC".to_vec();
        fake.resize(2048, 0);
        for bytes in [fake, silent_wav()] {
            let mut file = Cursor::new(bytes.clone());
            assert!(tag_copy(&mut file, "flac", &input(), None).is_err());
            assert_eq!(file.into_inner(), bytes);
        }
    }
}
