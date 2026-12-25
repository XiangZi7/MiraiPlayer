# 🎵 MiraiPlayer

MiraiPlayer 是一款桌面音乐播放器，支持在线曲库、本机音乐和全屏同步歌词。界面可在毛玻璃与液态玻璃之间切换，保留波普艺术点缀。

<p align="center"><a href="#-下载"><strong>下载桌面版 ↓</strong></a> · <a href="#-功能">功能</a> · <a href="#-本地开发">本地开发</a> · <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/XiangZi7/MiraiPlayer/releases"><img src="docs/images/badges/releases.svg" alt="GitHub 正式版" /></a>
  <a href="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml?query=branch%3Amain"><img src="docs/images/badges/dev-downloads.svg" alt="下载开发版" /></a>
  <a href="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml"><img src="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml/badge.svg?branch=main" alt="桌面构建状态" /></a>
  <a href="#-下载"><img src="docs/images/badges/windows.svg" alt="Windows x64" /></a>
  <a href="#-下载"><img src="docs/images/badges/macos.svg" alt="macOS Intel / Apple Silicon" /></a>
  <a href="#-下载"><img src="docs/images/badges/linux.svg" alt="Linux x64" /></a>
</p>

<p align="center">
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/tauri.svg" alt="Tauri 2" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/rust.svg" alt="Rust 2024" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/vue.svg" alt="Vue 3" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/typescript.svg" alt="TypeScript 6" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/vite.svg" alt="Vite 8" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/tailwind.svg" alt="Tailwind CSS 4" /></a>
</p>

## 📦 下载

| 系统 | 正式版 v0.1.21 |
| --- | --- |
| **Windows** | [![安装版 x64](docs/images/badges/windows-setup.svg)][windows-setup] [![免安装 ZIP x64](docs/images/badges/windows-portable.svg)][windows-portable] |
| **macOS** | [![DMG Apple Silicon](docs/images/badges/macos-arm64.svg)][macos-arm64] [![DMG Intel x64](docs/images/badges/macos-x64.svg)][macos-x64] |
| **Linux** | [![AppImage x64](docs/images/badges/linux-appimage.svg)][linux-appimage] [![DEB x64](docs/images/badges/linux-deb.svg)][linux-deb] |

[最新正式版][latest] · [历史版本][releases] · [开发构建][dev-builds]

## ✨ 功能

| 功能 | 支持内容 |
| --- | --- |
| 🎵 [在线曲库](docs/platforms.md) | 搜索网易云、酷狗和酷我。服务开放时可查询 QQ 音乐、哔哩哔哩音频、咪咕和汽水曲目，点播范围由来源决定 |
| 📂 [内容导入与音乐库](docs/platforms.md) | 批量导入公开歌单分享链接，从已授权账号选择歌单，也可导入本机音乐并创建歌单 |
| 💬 [发现与评论](docs/playback.md#阅读和回复评论) | 浏览每日推荐、榜单和 MV。网易云评论可展开楼中楼，授权后可在服务支持的范围内发表、回复和点赞 |
| 🎧 [播放与音效](docs/playback.md) | 搜索和整理播放队列、使用十段均衡器和睡眠定时。兼容的本机 WAV 可启用无缝衔接或交叉淡化 |
| 🎤 [同步歌词](docs/lyrics.md) | 时尚、构成、套印、切片、留白、流光、汽水七种全屏舞台。支持逐字歌词、译文和平台提供的罗马音，缺词时可选择本地 LRC |
| 🎨 [界面风格](docs/appearance.md) | 毛玻璃、液态玻璃、专辑配色和真实音频频谱 |
| 🖥️ [桌面小窗](docs/desktop.md) | 桌面歌词、灵动岛、迷你播放器和媒体控制卡片。Windows 支持系统媒体控制与全局快捷键 |
| 💾 [缓存与本机文件](docs/storage.md) | 管理桌面播放缓存、导入本机音乐、查看存储占用 |

## 📷 界面预览

以下画面取自 Windows v0.1.20 正式包，账号头像、私人歌单和评论用户信息已遮挡。

![播放中的首页、底栏频谱和展开的播放队列](docs/images/home-playback.gif)

![历史演示，v0.1.20 播放中切换时尚、手书、字幕和时尚歌词舞台](docs/images/fullscreen-lyrics.gif)

| 搜索 | 公开歌单 |
| --- | --- |
| [![搜索结果](docs/images/feature-search.png)](docs/images/feature-search.png) | [![公开歌单详情](docs/images/feature-playlist.png)](docs/images/feature-playlist.png) |
| **播放队列** | **内容导入** |
| [![播放队列](docs/images/feature-queue.png)](docs/images/feature-queue.png) | [![平台连接与内容导入](docs/images/feature-platforms.png)](docs/images/feature-platforms.png) |
| **评论** | **榜单** |
| [![网易云评论区](docs/images/feature-comments.png)](docs/images/feature-comments.png) | [![在线榜单](docs/images/feature-charts.png)](docs/images/feature-charts.png) |
| **通用设置** | **时尚歌词** |
| [![通用设置与播放选项](docs/images/feature-general.png)](docs/images/feature-general.png) | [![时尚歌词舞台](docs/images/feature-fashion.png)](docs/images/feature-fashion.png) |

## 💻 本地开发

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

仅预览前端时可运行 `pnpm dev`。浏览器预览和桌面开发使用 `http://127.0.0.1:1420`，在线曲库连接 MiraiMusic-Server。

[开发与验证](docs/DEVELOPMENT.md) · [前端架构](docs/FRONTEND_ARCHITECTURE.md) · [功能路线图](docs/ROADMAP.md) · [打包与发布](docs/RELEASING.md) · [反馈问题](https://github.com/XiangZi7/MiraiPlayer/issues)

## ⚠️ 免责声明

本项目仅用于学习和研究目的。使用该项目的用户需自行承担相关风险。本项目所使用的相关 API 和数据源均为第三方提供，使用时请遵循相关法律法规及第三方的使用条款。**本项目不得用于任何商业目的**，我们不对任何由于使用本项目而引起的直接或间接的损失或法律责任负责。

## 💬 交流与支持

| QQ 交流 2 群 · 657282337 | QQ 交流群 · 442179941 |
| :---: | :---: |
| <img src="https://github.com/user-attachments/assets/d74218a8-8731-4f2a-9925-feb96ca46929" alt="QQ 交流 2 群二维码" width="280" /> | <img src="https://github.com/user-attachments/assets/83786a34-cf75-4268-9f28-7ceb180cc329" alt="QQ 交流群二维码" width="280" /> |

## 🤝 友情链接

- [HotPulse](https://hotpulse.pages.dev/) · 全网热点聚合平台
- [番剧](https://tv.yxcr.top/)

## 📈 Star 趋势

<a href="https://www.star-history.com/?repos=XiangZi7%2FMiraiPlayer&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=XiangZi7%2FMiraiPlayer&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=XiangZi7%2FMiraiPlayer&amp;type=date" alt="MiraiPlayer 的 GitHub Star 趋势" />
  </picture>
</a>

[latest]: https://github.com/XiangZi7/MiraiPlayer/releases/latest
[releases]: https://github.com/XiangZi7/MiraiPlayer/releases
[dev-builds]: https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml?query=branch%3Amain
[windows-setup]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_windows_x64_setup.exe
[windows-portable]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_windows_x64_portable.zip
[macos-arm64]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_macos_arm64.dmg
[macos-x64]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_macos_x64.dmg
[linux-appimage]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_linux_x64.AppImage
[linux-deb]: https://github.com/XiangZi7/MiraiPlayer/releases/download/v0.1.21/MiraiPlayer_0.1.21_linux_x64.deb
