# 🎵 MiraiPlayer

MiraiPlayer is a desktop player for online catalogs and local music, with synchronized fullscreen lyrics. Choose between frosted glass and Liquid Glass, both with Pop Art accents.

<p align="center"><a href="#-download"><strong>Download desktop app ↓</strong></a> · <a href="#-features">Features</a> · <a href="#-local-development">Local development</a> · <a href="README.md">简体中文</a></p>

<p align="center">
  <a href="https://github.com/XiangZi7/MiraiPlayer/releases"><img src="docs/images/badges/releases.svg" alt="GitHub Releases" /></a>
  <a href="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml?query=branch%3Amain"><img src="docs/images/badges/dev-downloads.svg" alt="Download development builds" /></a>
  <a href="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml"><img src="https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml/badge.svg?branch=main" alt="Desktop build status" /></a>
  <a href="#-download"><img src="docs/images/badges/windows.svg" alt="Windows x64" /></a>
  <a href="#-download"><img src="docs/images/badges/macos.svg" alt="macOS Intel / Apple Silicon" /></a>
  <a href="#-download"><img src="docs/images/badges/linux.svg" alt="Linux x64" /></a>
</p>

<p align="center">
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/tauri.svg" alt="Tauri 2" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/rust.svg" alt="Rust 2024" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/vue.svg" alt="Vue 3" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/typescript.svg" alt="TypeScript 6" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/vite.svg" alt="Vite 8" /></a>
  <a href="docs/FRONTEND_ARCHITECTURE.md"><img src="docs/images/badges/tailwind.svg" alt="Tailwind CSS 4" /></a>
</p>

## 📦 Download

| OS | Stable release v0.1.21 |
| --- | --- |
| **Windows** | [![Setup x64](docs/images/badges/windows-setup.svg)][windows-setup] [![Portable ZIP x64](docs/images/badges/windows-portable.svg)][windows-portable] |
| **macOS** | [![DMG Apple Silicon](docs/images/badges/macos-arm64.svg)][macos-arm64] [![DMG Intel x64](docs/images/badges/macos-x64.svg)][macos-x64] |
| **Linux** | [![AppImage x64](docs/images/badges/linux-appimage.svg)][linux-appimage] [![DEB x64](docs/images/badges/linux-deb.svg)][linux-deb] |

[Latest release][latest] · [Release history][releases] · [Development builds][dev-builds]

## ✨ Features

| Feature | What you can do |
| --- | --- |
| 🎵 [Online catalogs](docs/platforms.md) | Search NetEase Cloud Music, Kugou, and Kuwo. Look up tracks from QQ Music, Bilibili Audio, Migu, and Soda Music when enabled by the music service. Sources determine what can be played |
| 📂 [Content import and library](docs/platforms.md) | Import public playlist links in batches, choose playlists from authorized accounts, and build playlists from local music |
| 💬 [Discovery and comments](docs/playback.md#阅读和回复评论) | Browse daily recommendations, charts, podcasts, and MVs. Expand NetEase comment threads, and post, reply, or like with permission where supported |
| 🎧 [Playback and sound](docs/playback.md) | Search and reorder the playback queue, start song radio, use the 10-band equalizer, and set a sleep timer. Compatible local WAV tracks support gapless transitions or crossfade |
| 🎤 [Synchronized lyrics](docs/lyrics.md) | Follow word-by-word lyrics, translations, and romanization where available across four fullscreen layouts (Fashion, Handwritten, Subtitles, and Dialogue) |
| 🎨 [Appearance](docs/appearance.md) | Switch between frosted glass and Liquid Glass with album-based colors and a live audio visualizer |
| 🖥️ [Desktop windows](docs/desktop.md) | Open desktop lyrics, the desktop island, the mini player, and the media card. Windows supports system media controls and global shortcuts |
| 💾 [Downloads and cache](docs/storage.md) | Download audio made available by the source and manage desktop playback cache and download folders |

## 📷 Interface preview

Captured in the installed Windows v0.1.20 release, with account avatars, personal playlists, and comment author details obscured.

![Home during playback, with the audio visualizer and open playback queue](docs/images/home-playback.gif)

![Switching between Fashion, Handwritten, Subtitles, and Dialogue during playback](docs/images/fullscreen-lyrics.gif)

| Search | Public playlist |
| --- | --- |
| [![Search results](docs/images/feature-search.png)](docs/images/feature-search.png) | [![Public playlist details](docs/images/feature-playlist.png)](docs/images/feature-playlist.png) |
| **Playback queue** | **Content import** |
| [![Playback queue](docs/images/feature-queue.png)](docs/images/feature-queue.png) | [![Platform connections and content import](docs/images/feature-platforms.png)](docs/images/feature-platforms.png) |
| **Comments** | **Charts** |
| [![NetEase comments](docs/images/feature-comments.png)](docs/images/feature-comments.png) | [![Online charts](docs/images/feature-charts.png)](docs/images/feature-charts.png) |
| **General settings** | **Dialogue lyrics** |
| [![General settings and playback options](docs/images/feature-general.png)](docs/images/feature-general.png) | [![Dialogue lyrics layout](docs/images/feature-chat.png)](docs/images/feature-chat.png) |

## 💻 Local development

```sh
pnpm install --frozen-lockfile
pnpm tauri dev
```

For a browser-only preview, run `pnpm dev`. The browser preview and desktop development use `http://127.0.0.1:1420`, and online catalogs connect to MiraiMusic-Server.

[Development and testing](docs/DEVELOPMENT.md) · [Frontend architecture](docs/FRONTEND_ARCHITECTURE.md) · [Roadmap](docs/ROADMAP.md) · [Packaging and releases](docs/RELEASING.md) · [Report an issue](https://github.com/XiangZi7/MiraiPlayer/issues)

## ⚠️ Disclaimer

This project is for learning and research only. Use it at your own risk. Third parties provide the APIs and data sources. Follow applicable laws and their terms of use. **Commercial use is prohibited.** The project maintainers accept no responsibility for direct or indirect losses or legal liability arising from use of the project.

## 💬 Community and support

| QQ group 2 · 657282337 | QQ group · 442179941 |
| :---: | :---: |
| <img src="https://github.com/user-attachments/assets/d74218a8-8731-4f2a-9925-feb96ca46929" alt="QR code for QQ group 2" width="280" /> | <img src="https://github.com/user-attachments/assets/83786a34-cf75-4268-9f28-7ceb180cc329" alt="QR code for QQ group" width="280" /> |

## 🤝 Related projects

- [HotPulse](https://hotpulse.pages.dev/) · Trending topics aggregator
- [番剧](https://tv.yxcr.top/) · Anime

## 📈 Star history

<a href="https://www.star-history.com/?repos=XiangZi7%2FMiraiPlayer&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=XiangZi7%2FMiraiPlayer&amp;type=date&amp;theme=dark" />
    <img src="https://api.star-history.com/chart?repos=XiangZi7%2FMiraiPlayer&amp;type=date" alt="MiraiPlayer GitHub star history" />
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
