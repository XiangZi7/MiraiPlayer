# 前端目录与播放状态

## 从一次点播看代码

```text
搜索 / 公开歌单详情 / 本机音乐库
  → 页面将目标曲目或曲单交给播放器
  → Pinia 登记曲目标识、当前索引和队列
  → 播放控制器请求音源并驱动媒体元素
  → 响应媒体事件，更新底栏、歌词和桌面窗口
```

在线列表可以先展示公开资料。点播时才获取该曲当次可用的播放地址；切换歌曲会取消或忽略上一轮结果。地址和短期授权与可长期保存的歌曲身份分开处理。

上游歌单确认了曲目编号、但暂时缺少公开详情时，导入结果可用 `metadataUnavailable` 保留该曲目的位置与身份。界面标明资料暂缺，播放与加入队列会跳过该项。后续同步取得完整资料时，可按同一曲目标识补齐。[播放器 Store](../src/stores/player.ts) · [歌曲行](../src/components/player/TrackRow.vue)

## 从目录找到入口

| 要改的内容 | 主要入口 | 负责的边界 |
| --- | --- | --- |
| 主窗口和跨页播放 | [主布局](../src/layouts/player-layout.vue)、[播放器上下文](../src/composables/usePlayer.ts) | 挂载控制器，向页面传递播放器状态和操作 |
| 搜索和公开歌单 | [搜索页](../src/pages/search.vue)、[公开歌单加载](../src/pages/index/public-playlists.ts)、[发现详情](../src/pages/discovery.vue) | 关键词、平台分页、取消请求、完整列表和重试 |
| 首页和日推 | [首页](../src/pages/index/index.vue)、[首页数据加载](../src/pages/index/use-home-feed.ts) | 推荐、热门歌单和榜单预览的加载、复用与重试 |
| 当前队列和音乐库 | [播放器 Store](../src/stores/player.ts)、[曲库服务](../src/services/player/library.ts) | 当前歌曲、队列位置、导入和播放状态 |
| 渲染与音频 | [播放器运行时](../src/services/player/runtime.js)、[均衡器](../src/services/player/equalizer.ts) | 媒体事件、时钟、过渡和音频处理 |
| 账号与能力 | [顶栏账号气泡](../src/components/player/AccountMenu.vue)、[平台能力](../src/composables/useCatalogCapabilities.ts)、[账号会话](../src/services/player/catalog-account-session.ts) | 菜单状态、支持的公开曲库和操作、平台网关会话 |
| 评论 | [共享评论视图](../src/components/player/comments/music-comments.vue)、[评论写接口](../src/api/comment-actions.ts) | 评论分页、回复层级、独立授权、平台回执与点赞状态 |
| 设置 | [设置窗](../src/pages/settings/index.vue) | 分类导航、草稿、应用、保存和取消 |
| 原生操作 | [桌面服务](../src/services/desktop.ts)、[Rust 命令注册](../src-tauri/src/app.rs) | 窗口、托盘、存储和设备授权 |

## 路由、复用与恢复

Vue Router 使用 hash 路由。首页和每日推荐详情复用页面组件。发现详情把平台与 ID 放在路由里，从详情返回时可恢复到原歌单卡片。本机导入的歌单从自己的列表读取，发现详情则从平台分页读取；仅浏览公开详情不用写入用户音乐库。[路由表](../src/router/index.ts)

主窗口在 RouterView 的插槽内用 Transition 切换页面，KeepAlive 保留普通页面实例。标题栏和浏览器共用前进与后退记录，共享主栏按最近 24 个地址恢复滚动位置。搜索、榜单、歌单和作品详情等普通目录在当前窗口复用最近 5 分钟内的结果。离开 MV 页面时释放视频播放器。

首页的公开推荐与榜单预览按平台和本机日期复用。网易云账号日推同时按用户、授权变更和北京时间 06:00 划分的推荐日区分。关闭全屏后可以复用同一目标已经完成的请求。换平台或换账号时，旧目标的请求会取消，旧结果不会覆盖新页面。

全屏歌词覆盖当前页面，首次打开时加载舞台，再次打开时复用。被覆盖的首页暂停时钟和封面取色。关闭舞台会将焦点交还入口，并保留所在页面的滚动位置。

跨页面组件放在 `src/components/player/` 与 `src/components/ui/`。首页、音乐库、设置的私有组件在各自页面目录下。模板保留界面的键盘和焦点契约，复杂动画的取消与时序由已有运行时统一协调。

## 浏览器与原生窗口

主播放器管理音频和播放进度，桌面表面接收状态并将控制意图送回主窗。设置窗使用草稿，应用或保存时才同步偏好。浏览器预览走网页路径；系统目录选择、下载文件写入、托盘菜单与系统凭据依赖 Tauri 命令。[窗口实现](../src-tauri/src/desktop/) · [偏好持久化](../src/services/player/preferences.ts)

## 核对变更

`pnpm build` 会运行 Vue 类型检查和 Vite 生产构建。改队列时核对虚拟行的绝对位置，改全屏时检查连续切歌与歌词跟随，改原生窗口时打开相应窗口核对行为。[性能与窗口验证](PERFORMANCE.md)
