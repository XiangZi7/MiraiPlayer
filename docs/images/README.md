# 界面素材

中英文 README 和功能指南中带底部播放栏的主窗口截图、动图及双语头图已更新至 [v0.1.34](https://github.com/XiangZi7/MiraiPlayer/releases/tag/v0.1.34)。全屏歌词、评论、独立设置窗和灵动岛沿用 [v0.1.31](https://github.com/XiangZi7/MiraiPlayer/releases/tag/v0.1.31) 的画面。

截图和动图在 Windows 上用独立的 Chromium 会话采集，使用示例曲库、原创示例歌词和评论。设置窗与灵动岛使用模拟桌面事件，画面中的账号、播放进度和平台数据仅作演示。

| 素材 | 内容 |
| --- | --- |
| [home-playback.gif](home-playback.gif) | 在破框杂志首页展开和收起播放队列 |
| [底栏切歌](player-bar.gif)、[窄窗时间提示](player-bar-narrow.png) | 切歌时的封面取色过渡，以及窄窗口下的进度预览 |
| [fullscreen-lyrics.gif](fullscreen-lyrics.gif) | 同一首示例曲目依次切换七种全屏歌词舞台 |
| [desktop-island.gif](desktop-island.gif) | 展开灵动岛查看播放进度，再收回歌词胶囊 |
| [经典](feature-classic.png)、[破框杂志](feature-home.png)、[场景电台](feature-radio.png) | 两种首页主题与首页下半部分 |
| [搜索](feature-search.png)、[歌单](feature-playlist.png)、[队列](feature-queue.png)、[评论](feature-comments.png)、[榜单](feature-charts.png) | 查找和播放歌曲、查看楼中楼回复 |
| [平台对接](feature-platforms.png)、[选择歌单](feature-import.png) | 内容导入和公开主页歌单选择 |
| [全部歌曲](feature-library.png)、[发现歌单](feature-discover.png)、[最近播放](feature-recent.png) | 音乐库列表、筛选和播放记录 |
| [通用](feature-general.png)、[音质](feature-equalizer.png)、[外观](feature-appearance.png)、[桌面](feature-desktop.png) | 独立设置窗中的播放选项、均衡器、主题与桌面小窗 |
| [时尚](feature-fashion.png)、[构成](feature-swiss.png)、[套印](feature-riso.png)、[切片](feature-fragment.png)、[留白](feature-margin.png)、[流光](feature-flow.png)、[汽水](feature-soda.png) | 七种舞台的静态对照 |
| [中文头图](showcase-hero-zh.png)、[英文头图](showcase-hero-en.png) | 沿用 [showcase.html](showcase.html) 的首页与歌词组合展示 |

## 重新拍摄

1. 选择同一版本的前端和隔离数据。先确认歌曲、封面和歌词均已加载，避免录入真实账号、私人歌单、评论用户信息或桌面通知。
2. 主窗按 1360 × 860、设置窗按 860 × 740 取景。首页保留完整横幅与底栏，灵动岛预留展开空间。底栏近景保留进度条，切换两首封面颜色不同的歌。窄窗示例把窗口收至 940 像素宽，鼠标移到进度条上，等时间提示出现再截图。用同一首歌切换舞台，方便对照布局和歌词位置。
3. 截图保存为 PNG，动图保存为无声 GIF。检查首尾帧、文字清晰度和隐私信息，再同步更新中英文 README、对应功能指南与本页素材说明。
4. 双语头图使用本目录的 `showcase.html` 和 `showcase.html?lang=en`，按 1600 × 800 取景。两者共用首页和时尚舞台截图。

[中文 README](../../README.md) · [English README](../../README.en.md)
