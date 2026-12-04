# MiraiPlayer 打包与发布

在 GitHub Actions 的 **Desktop packages** 中选取分支、查看四个构建任务，或下载未发布的开发包。带版本标签的推送走同一组构建任务，全部通过后自动发布 GitHub Release。[云构建](https://github.com/XiangZi7/MiraiPlayer/actions/workflows/release.yml) · [已发布版本](https://github.com/XiangZi7/MiraiPlayer/releases)

## 平台与产物

GitHub Actions 使用四个构建任务，生成六个面向用户的文件。文件名以 `MiraiPlayer_<版本>_` 开头，后缀如下。

| 目标平台 | 文件后缀 | 用途 |
| --- | --- | --- |
| Windows x64 | `windows_x64_setup.exe` | 中英文可选的 NSIS 当前用户安装包 |
| Windows x64 | `windows_x64_portable.zip` | 含独立的 `miraiplayer.exe`，配置和歌单仍保存在系统应用数据目录 |
| macOS Intel | `macos_x64.dmg` | Intel 版应用磁盘映像 |
| macOS Apple Silicon | `macos_arm64.dmg` | Apple Silicon 版应用磁盘映像 |
| Ubuntu 22.04 x64 | `linux_x64.deb` | 由包管理器安装并处理运行依赖 |
| Ubuntu 22.04 x64 | `linux_x64.AppImage` | 独立运行，包含播放音频所需的 GStreamer 框架 |

推送触发的两个 macOS 任务都使用 `macos-15-intel`。Intel 包按本机架构构建，Apple Silicon 包通过 Tauri 的 `aarch64-apple-darwin` 目标交叉编译并生成 DMG。

Windows 免安装版需要系统具备 WebView2 Runtime，安装版可在缺少运行时时下载。当前流程生成的 Windows 文件没有 Authenticode 签名。macOS 包使用 ad-hoc 签名，未做 Developer ID 公证，Gatekeeper 可能要求用户确认来源。Linux AppImage 的兼容范围取决于目标系统的 glibc、FUSE 和桌面环境。Linux 音频依赖配置依据 [Tauri 的 AppImage 多媒体说明](https://v2.tauri.app/distribute/appimage/#multimedia-support-via-gstreamer)。

## 构建开发包

包含源码或构建配置的普通推送到达 `main` 时会自动打包并保留 Actions 附件。`pnpm release` 同时推送版本提交和标签时，由标签负责四个平台的构建，分支任务跳过。其他分支也可以手动触发同一流程。

1. 将源码、锁文件和工作流提交到 GitHub。手动运行按钮需要该工作流已存在于仓库默认分支。
2. 打开 **Actions → Desktop packages → Run workflow**，选择要打包的分支。`macos_arm64_runner` 默认使用 `macos-15` 做 Apple Silicon 原生构建。要使用 `macos-15-intel` 交叉编译，所选分支或标签需包含支持交叉编译的发布脚本。
3. 在完成的运行页面展开 **Artifacts**。四个按平台命名的归档保留 14 天，每个归档包含本平台安装文件和校验清单。

各平台先核对发行版本和元数据，再由 Tauri 执行前端类型检查、生产构建和原生打包。可在失败的任务日志中定位对应步骤。[发行工作流](../.github/workflows/release.yml)

### 找到要下载的文件

每个运行有四个 Actions 归档，名称后缀分别为 `windows_x64`、`macos_x64`、`macos_arm64`、`linux_x64`。从 Actions 下载后先解压外层 ZIP，再打开对应的安装文件或免安装 ZIP。GitHub Releases 可直接下载六个用户分发包，并提供汇总的 `version.json`、`SHA256SUMS.txt` 和应用内更新附件。

### 缓存和构建环境

前端依赖按 pnpm 锁文件安装，优先从已恢复的包缓存读取。Rust 复用各平台的 Cargo 依赖和已编译的第三方库。Windows 的 NSIS 和 Linux 的 AppImage 打包工具有独立缓存，缓存键包含平台和 `pnpm-lock.yaml` 的哈希。首次运行、缓存被回收或依赖变化后，构建可能需要重新下载或编译。新检出无需本机设计稿、用户歌单或后端源码目录。

## 发版命令

`package.json` 是桌面和安装器的版本来源，Tauri 配置引用这个文件。发版命令会同时更新 Rust manifest 和 Cargo 锁文件中 MiraiPlayer 的条目。先将准备发布的代码提交到目标分支，通常是 `main`。

| 操作 | 命令 | 结果 |
| --- | --- | --- |
| 预览 | `pnpm release --dry-run` | 查看下一版本和推送目标 |
| 发补丁版 | `pnpm release` | 递增修订号，提交版本，并一次推送当前分支和新标签 |
| 发次版本或主版本 | `pnpm release minor` 或 `pnpm release major` | 递增相应版本段，后续段归零 |
| 重试推送 | `pnpm release --retry vX.Y.Z` | 复用上次准备好的本地提交和标签 |
| 校验版本 | `pnpm version:check` | 检查应用、桌面配置和 Rust 版本来源 |
| 指定版本 | `pnpm version:set vX.Y.Z` | 仅更改本地版本文件；也支持 `-alpha.1`、`-beta.1` 和 `-rc.1` |

默认补丁版本从本地应用版本及远端、本地版本标签中的最高版本递增。如果要首次发布当前已设置的版本，先运行 `pnpm check:release`，在干净的发布提交上手动创建并推送与该版本一致的注解标签。

版本标签触发四个构建任务。发布任务核对每个平台的源提交、版本、架构和 SHA-256，根据上次公开版本以来的提交生成中文更新日志与安装包直链。全部附件上传完成后公开 Release。预发布标签会标为 *Pre-release*。

构建环境临时故障时可重跑失败任务，或在工作流手动运行时填写已推送的版本标签。手动重建 `v0.1.17` 等早于交叉编译改动的标签时，选择 `macos-15`，因为构建会读取对应标签中的原生打包脚本。如果修复涉及标签中的应用源码或发布脚本，先提交修复，再运行 `pnpm release` 创建指向新提交的标签。已有草稿可继续上传。普通主分支推送和留空标签的手动运行只产生开发包。

### 启用应用内更新

桌面应用从 GitHub Releases 的 `version.json` 检查正式版，用 `src-tauri/tauri.conf.json` 中内置的 MiraiPlayer 公钥验证更新包。支持应用内安装的分发形式包括 Windows x64 NSIS 安装版、已从 DMG 复制到磁盘的 macOS 应用和直接运行的 Linux x64 AppImage。发现更新后，可从右上角或「设置 → 关于」下载，验签完成后由用户确认安装。Windows 免安装版、Linux DEB 和浏览器预览通过发行页获取新版。

已安装的旧版本如果没有内置更新公钥，需要重新打包并覆盖安装一次，或从发行页下载安装一次包含公钥的版本。

正式版标签构建需要签名。在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中配置下表，沿用项目的现有密钥对，并离线备份私钥与密码。[Tauri 更新签名说明](https://v2.tauri.app/plugin/updater/#signing-updates)

| 名称 | 类型 | 填写内容 |
| --- | --- | --- |
| `TAURI_UPDATER_PUBLIC_KEY` | Variable | 与 `src-tauri/tauri.conf.json` 中的内置公钥一致的 `.pub` 文件内容 |
| `TAURI_SIGNING_PRIVATE_KEY` | Secret | 对应私钥文件的内容 |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Secret | 生成密钥时设置的密码，无密码时留空 |

版本标签构建时，工作流核对发布公钥与客户端内置公钥，再签名 Windows NSIS、两个架构的 macOS 应用归档和 Linux AppImage。发布任务用同一公钥验证各文件，并将签名记录的版本与 Git 标签核对。通过后，随版本上传四个签名、两个 macOS 更新归档和 `latest.json`，并在 `version.json` 标记 `updater: true`。正式版签名配置缺失或公钥不一致时，构建会报错。

### 排查失败步骤

| 现象 | 核对位置 | 处理 |
| --- | --- | --- |
| `Build macos_arm64` 排队后取消，未执行任何步骤 | 任务的 Annotations 出现 `The job was not acquired by Runner of type hosted` | 在原运行中选择 **Re-run failed jobs**，沿用已推送的标签和仍可用的成功产物 |
| 版本校验失败 | 标签、`package.json`、Rust manifest 与 lock 中的本项目条目 | 将目标版本同步后重新运行本地校验 |
| Linux 打包缺少桌面库或媒体组件 | apt 安装步骤、WebKitGTK 4.1、GStreamer | 使用工作流列出的依赖和构建发行版 |
| Windows 打包工具临时下载失败 | `Build desktop packages` 的 NSIS 下载日志 | 确认上游恢复后重试失败任务 |
| 同名标签已有正式版 | 发布步骤和已有附件 | 保留已发布文件，准备下一版本标签 |

安装器的系统代码签名、macOS 公证和文件 SHA-256 服务于不同的验证环节。SHA-256 可对照下载文件的字节内容；当前部署的签名状态见本文平台说明。

## 本机打包

在需要打包的平台上安装 Node.js 22.22.2、pnpm 10.33.0 和 Rust 1.96.0。Windows 需要 Visual Studio C++ Build Tools、Windows SDK、WebView2 以及系统自带的 `tar.exe`；macOS 需要 Xcode Command Line Tools。Ubuntu 22.04 的 apt 安装命令列在工作流的 **Install Linux desktop and media libraries** 步骤。[Tauri 开发环境](https://v2.tauri.app/start/prerequisites/) · [工作流](../.github/workflows/release.yml)

```sh
pnpm install --frozen-lockfile
pnpm tauri build
```

Windows 的 NSIS 安装包位于 `src-tauri/target/release/bundle/nsis/`。普通本机打包无需签名私钥，生成的安装版使用内置公钥接收官方签名更新。

使用 `pnpm release:build` 可按发行版命名归档安装包。该命令在未配置发布签名时也能生成支持应用内更新的 Windows 安装版。构建完成后，仓库根目录的 `release-output/` 包含以下文件。

| 文件 | 内容 |
| --- | --- |
| `MiraiPlayer_<版本>_windows_x64_setup.exe` | NSIS 安装器 |
| `MiraiPlayer_<版本>_windows_x64_portable.zip` | 解压可运行的 `miraiplayer.exe` |
| `version.json` | 应用版本、对应标签名、Git 提交、平台和架构 |
| `SHA256SUMS.txt` | 两个分发包和版本信息的 SHA-256 |

`release-output/` 按 MiraiHub 的约定由 Git 忽略。按版本与平台归档的副本位于 `src-tauri/target/distribution/<版本>/<平台>/`。本机打包默认使用当前系统和架构。在线曲库使用构建时配置的后端，自建服务可在打包前设置 `VITE_APP_BASE_API`。

## 核验下载

在 PowerShell 中执行 `Get-FileHash .\文件名 -Algorithm SHA256`，与清单中同名文件的值比较。在 macOS 使用 `shasum -a 256 文件名`，在 Linux 使用 `sha256sum 文件名`。如已下载全部附件，可在同一目录执行 `shasum -a 256 -c SHA256SUMS.txt` 或 `sha256sum -c SHA256SUMS.txt`。
