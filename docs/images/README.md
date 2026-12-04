# 界面素材

中英文 README 的预览录自 Windows v0.1.20 正式包。首页动图保留实际播放频谱与队列，歌词动图使用许嵩《有何不可》的同步播放片段。新素材已遮挡账号头像、私人歌单和评论用户信息。

| 素材 | 内容 |
| --- | --- |
| `home-playback.gif` | 播放中的首页、底栏频谱和播放队列 |
| `fullscreen-lyrics.gif` | 时尚、手书、字幕、对话四款歌词舞台 |
| `feature-home.png`、`home.png`、`feature-charts.png` | 完整首页、首页内容近景和在线榜单 |
| `feature-search.png`、`feature-playlist.png`、`feature-queue.png` | 多来源搜索、公开歌单和播放队列 |
| `feature-platforms.png`、`feature-comments.png` | 内容导入页和展开后的歌曲评论回复 |
| `feature-fashion.png`、`feature-ink.png`、`feature-subtitles.png`、`feature-chat.png` | 四款歌词舞台的静态截图 |
| `feature-general.png` | 播放器的通用设置与睡眠定时选项 |

功能指南中的音乐库、账号选歌单、均衡器、桌面设置和灵动岛预览沿用此前的 Windows 桌面实拍。

## 重新拍摄

使用当前 Windows 正式包，选择可正常播放且含同步歌词的曲目。录制时保留进度条、频谱和歌词变化，截图在内容加载完成后采集。裁切至播放器窗口边界，主窗按 1360 × 860、设置窗按 860 × 740 取景，动图可缩放至约 1000 像素宽。逐帧检查动图和截图，确保桌面背景、可识别的账号信息和私人歌单内容已裁去或遮挡。

旧版双语头图可用 `node docs/images/capture.mjs` 从首页和时尚舞台截图重新生成。

[中文 README](../../README.md) · [English README](../../README.en.md)
