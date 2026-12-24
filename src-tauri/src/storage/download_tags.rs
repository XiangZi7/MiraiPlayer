use std::io::{BufReader, SeekFrom};

use lofty::config::{ParseOptions, ParsingMode, WriteOptions};
use lofty::file::{AudioFile, FileType, TaggedFile, TaggedFileExt};
use lofty::io::FileLike;
use lofty::picture::{Picture, PictureType};
use lofty::probe::Probe;
use lofty::tag::{ItemKey, Tag, TagExt};

use super::DownloadInput;

// Lofty 写入 MP4 和 Ogg 时需要把整个文件读入内存，过大的文件只保留下载记录中的资料。
const MAX_BUFFERED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_FIELD_BYTES: usize = 4096;

pub(super) struct AudioTags {
    // 主标签用于补写，源文件的格式、音频属性和其他标签保留供校验与回填。
    tag: Tag,
    source: TaggedFile,
}

// 从文件内容识别容器并严格解析已有标签，避免对损坏的文件执行改写。
fn read_audio(file: &mut impl FileLike) -> Result<TaggedFile, String> {
    file.rewind().map_err(|e| e.to_string())?;
    Probe::new(BufReader::new(file))
        .options(ParseOptions::new().parsing_mode(ParsingMode::Strict))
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

impl AudioTags {
    // 先读取原件的标签，容器不匹配或内存预算不足时保留原件。
    pub(super) fn read(file: &mut impl FileLike, extension: &str) -> Result<Self, String> {
        let bytes = file.seek(SeekFrom::End(0)).map_err(|e| e.to_string())?;
        let parsed = match extension {
            "m4a" | "ogg" if bytes > MAX_BUFFERED_BYTES => Err("文件过大，跳过内嵌标签。".into()),
            // 裸 AAC 加上 ID3 前缀会使本地音频识别误判为 MP3。
            "aac" => Err("裸 AAC 暂不内嵌标签。".into()),
            _ => read_audio(file),
        };
        file.rewind().map_err(|e| e.to_string())?;
        let mut source = parsed?;
        let format = source.file_type();
        if !matches!(
            (extension, format),
            ("mp3", FileType::Mpeg)
                | ("flac", FileType::Flac)
                | ("m4a", FileType::Mp4)
                | ("wav", FileType::Wav)
                | ("ogg", FileType::Vorbis | FileType::Opus | FileType::Speex)
        ) || source.properties().sample_rate().unwrap_or_default() == 0
            || source.properties().channels().unwrap_or_default() == 0
        {
            return Err("音频格式或属性不匹配。".into());
        }
        let tag_type = format.primary_tag_type();
        let tag = source
            .remove(tag_type)
            .unwrap_or_else(|| Tag::new(tag_type));
        Ok(Self { tag, source })
    }

    // 优先读取主标签，缺失的资料再从 ID3v1、RIFF INFO 等附加标签中查找。
    fn tags(&self) -> impl Iterator<Item = &Tag> {
        std::iter::once(&self.tag).chain(self.source.tags())
    }

    // 只回填界面没有提供的有效信息，多位歌手沿用曲库的分隔符。
    pub(super) fn fill_missing(&self, input: &mut DownloadInput) {
        for (key, field) in [
            (ItemKey::TrackTitle, &mut input.title),
            (ItemKey::TrackArtist, &mut input.artist),
            (ItemKey::AlbumTitle, &mut input.album),
        ] {
            if has_value(field) {
                continue;
            }
            for tag in self.tags() {
                let mut values = tag.get_strings(key).filter(|value| {
                    has_value(value)
                        && value.len() <= MAX_FIELD_BYTES
                        && !value.chars().any(char::is_control)
                });
                let Some(first) = values.next() else {
                    continue;
                };
                *field = first.trim().to_owned();
                if key == ItemKey::TrackArtist {
                    for artist in values.map(str::trim) {
                        if field.len() + 3 + artist.len() > MAX_FIELD_BYTES {
                            break;
                        }
                        field.push_str(" / ");
                        field.push_str(artist);
                    }
                }
                break;
            }
        }
    }

    // 优先读取专辑正面，其次读取未分类图片，不把封底或歌手照片当作专辑封面。
    pub(super) fn artwork(&self) -> Option<&[u8]> {
        for kind in [PictureType::CoverFront, PictureType::Other] {
            if let Some(picture) = self
                .tags()
                .flat_map(Tag::pictures)
                .find(|picture| picture.pic_type() == kind && !picture.data().is_empty())
            {
                return Some(picture.data());
            }
        }
        None
    }

    // 只补足主标签缺失的资料，封面和文字齐全时无需复制音频。
    pub(super) fn supplement(&mut self, input: &DownloadInput, cover: Option<&[u8]>) -> bool {
        let mut changed = false;
        for (key, value) in [
            (ItemKey::TrackTitle, input.title.trim()),
            (ItemKey::TrackArtist, input.artist.trim()),
            (ItemKey::AlbumTitle, input.album.trim()),
        ] {
            if has_value(value) && !self.tag.get_strings(key).any(has_value) {
                changed |= self.tag.insert_text(key, value.to_owned());
            }
        }
        if let Some(mut bytes) = cover
            && self.artwork().is_none()
            && let Ok(mut picture) = Picture::from_reader(&mut bytes)
        {
            picture.set_pic_type(PictureType::CoverFront);
            self.tag.push_picture(picture);
            changed = true;
        }
        changed
    }

    // 向独立副本写标签，回读校验音轨属性和每张嵌图，失败时由调用方保留原件。
    pub(super) fn save(self, file: &mut impl FileLike) -> Result<(), String> {
        file.rewind().map_err(|e| e.to_string())?;
        let options = ParseOptions::new().parsing_mode(ParsingMode::Strict);
        self.tag
            .save_to(file, WriteOptions::new().parse_options(options))
            .map_err(|e| e.to_string())?;
        let saved = read_audio(file)?;
        let saved_tag = saved.primary_tag().ok_or("无法回读内嵌标签。")?;
        if saved.file_type() != self.source.file_type()
            || saved.properties().sample_rate() != self.source.properties().sample_rate()
            || saved.properties().channels() != self.source.properties().channels()
            || !self
                .tag
                .pictures()
                .iter()
                .map(Picture::data)
                .eq(saved_tag.pictures().iter().map(Picture::data))
        {
            return Err("内嵌标签后音频校验未通过。".into());
        }
        Ok(())
    }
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

    // 生成仅一像素的 PNG，便于逐字节检查嵌图是否被替换。
    fn cover_png(value: u8) -> Vec<u8> {
        let mut cover = Cursor::new(Vec::new());
        image::RgbImage::from_pixel(1, 1, image::Rgb([value; 3]))
            .write_to(&mut cover, image::ImageFormat::Png)
            .unwrap();
        cover.into_inner()
    }

    // 先读原文件，仅在确有需要时才复制容器并保存补充后的标签。
    fn supplement_copy(
        file: &mut Cursor<Vec<u8>>,
        extension: &str,
        input: &DownloadInput,
        cover: Option<&[u8]>,
    ) -> Cursor<Vec<u8>> {
        let mut tags = AudioTags::read(file, extension).unwrap();
        assert_eq!(file.position(), 0);
        assert!(tags.supplement(input, cover));
        let mut output = file.clone();
        tags.save(&mut output).unwrap();
        output
    }

    // 验证标签和嵌图能回读，音频数据区的内容保持不变。
    #[test]
    fn embeds_text_and_cover_without_changing_samples() {
        let original = silent_wav();
        let mut file = Cursor::new(original.clone());
        let cover = cover_png(0);
        let mut output = supplement_copy(&mut file, "wav", &input(), Some(&cover));
        assert_eq!(file.get_ref(), &original);
        let audio = read_audio(&mut output).unwrap();
        let tag = audio.primary_tag().unwrap();
        assert_eq!(tag.get_string(ItemKey::TrackTitle), Some("测试曲目"));
        assert_eq!(tag.get_string(ItemKey::TrackArtist), Some("测试歌手"));
        assert_eq!(tag.get_string(ItemKey::AlbumTitle), Some("测试专辑"));
        assert_eq!(tag.pictures()[0].pic_type(), PictureType::CoverFront);
        assert_eq!(tag.pictures()[0].data(), cover);
        let data = &original[36..];
        assert!(
            output
                .get_ref()
                .windows(data.len())
                .any(|chunk| chunk == data)
        );
    }

    // 使用仅含 STREAMINFO 的空 FLAC 容器，验证补写专辑不会重置原有 PICTURE 块。
    #[test]
    fn keeps_flac_picture_when_adding_album() {
        let mut flac = b"fLaC\x80\0\0\x22\x10\0\x10\0".to_vec();
        flac.resize(18, 0);
        let properties = (44100_u64 << 44) | (1 << 41) | (15 << 36);
        flac.extend_from_slice(&properties.to_be_bytes());
        flac.resize(42, 0);
        let mut file = Cursor::new(flac);
        let original = cover_png(0);
        let mut initial = input();
        initial.album.clear();
        let mut tagged = supplement_copy(&mut file, "flac", &initial, Some(&original));
        let mut updated = supplement_copy(&mut tagged, "flac", &input(), Some(&cover_png(255)));
        let audio = read_audio(&mut updated).unwrap();
        let tag = audio.primary_tag().unwrap();
        assert_eq!(tag.get_string(ItemKey::AlbumTitle), Some("测试专辑"));
        assert_eq!(tag.pictures().len(), 1);
        assert_eq!(tag.pictures()[0].data(), original);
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
        let mut output = supplement_copy(&mut file, "wav", &input, Some(b"invalid"));
        let audio = read_audio(&mut output).unwrap();
        let tag = audio.primary_tag().unwrap();
        assert_eq!(tag.get_string(ItemKey::TrackTitle), Some("测试曲目"));
        assert_eq!(tag.get_string(ItemKey::TrackArtist), Some("原歌手"));
        assert_eq!(tag.get_string(ItemKey::Genre), Some("原流派"));
        assert!(tag.get_string(ItemKey::AlbumTitle).is_none());
        assert!(tag.pictures().is_empty());
    }

    // 原件已有完整资料时仅补齐记录，保留平台提供的标题，避免重复嵌图或改写。
    #[test]
    fn fills_missing_record_fields_without_rewriting_complete_audio() {
        let mut file = Cursor::new(silent_wav());
        let cover = cover_png(0);
        let mut output = supplement_copy(&mut file, "wav", &input(), Some(&cover));
        let mut tags = AudioTags::read(&mut output, "wav").unwrap();
        let mut record = input();
        record.artist = "未知歌手".into();
        record.album = "—".into();
        record.title = "平台标题".into();
        tags.fill_missing(&mut record);
        assert_eq!(record.artist, "测试歌手");
        assert_eq!(record.album, "测试专辑");
        assert_eq!(record.title, "平台标题");
        assert_eq!(tags.artwork(), Some(cover.as_slice()));
        assert!(!tags.supplement(&record, Some(&cover_png(255))));
        assert_eq!(tags.artwork(), Some(cover.as_slice()));
    }

    // 即使未分类图片排在前面，也优先使用专辑正面；封底不作为缩略图。
    #[test]
    fn prefers_front_cover_over_other_artwork() {
        let mut file = Cursor::new(silent_wav());
        let mut tags = AudioTags::read(&mut file, "wav").unwrap();
        for (kind, color) in [
            (PictureType::CoverBack, 0),
            (PictureType::Other, 100),
            (PictureType::CoverFront, 255),
        ] {
            let image = cover_png(color);
            let mut picture = Picture::from_reader(&mut image.as_slice()).unwrap();
            picture.set_pic_type(kind);
            tags.tag.push_picture(picture);
            if kind == PictureType::CoverBack {
                assert!(tags.artwork().is_none());
            } else {
                assert_eq!(tags.artwork(), Some(image.as_slice()));
            }
        }
    }

    // 标签中的控制字符和超长字段不能进入记录或文件名。
    #[test]
    fn ignores_unsafe_record_fields() {
        let mut file = Cursor::new(silent_wav());
        let mut tags = AudioTags::read(&mut file, "wav").unwrap();
        tags.tag
            .insert_text(ItemKey::TrackArtist, "包含\n换行".into());
        tags.tag
            .insert_text(ItemKey::AlbumTitle, "A".repeat(MAX_FIELD_BYTES + 1));
        tags.tag
            .insert_text(ItemKey::TrackTitle, " 有效标题 ".into());
        let mut record = input();
        record.artist.clear();
        record.album.clear();
        record.title.clear();
        tags.fill_missing(&mut record);
        assert_eq!(record.title, "有效标题");
        assert!(record.artist.is_empty());
        assert!(record.album.is_empty());
    }

    // 只有魔数的伪 FLAC 和扩展名不匹配的音频不能进入改写流程。
    #[test]
    fn rejects_invalid_and_mismatched_files() {
        let mut fake = b"fLaC".to_vec();
        fake.resize(2048, 0);
        for bytes in [fake, silent_wav()] {
            let mut file = Cursor::new(bytes.clone());
            assert!(AudioTags::read(&mut file, "flac").is_err());
            assert_eq!(file.position(), 0);
            assert_eq!(file.into_inner(), bytes);
        }
    }
}
