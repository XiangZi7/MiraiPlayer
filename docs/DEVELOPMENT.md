# MiraiPlayer 开发与验证

将 `ui/music-player-glass-vs-minimal.html` 的原稿迁入 Tauri 2、Vue 3、TypeScript 和 Tailwind CSS v4。沿用原稿字体、玻璃材质与播放器动效，标题栏按 Windows 调整。

## 代码组织

```text
src/
  layouts/player-layout.vue        # 公共播放器宿主、路由缓存和桌面通信
  pages/index/index.vue            # 首页和每日推荐详情
  pages/index/components/          # 首页横幅、推荐区、榜单和日推列表
  pages/index/use-home-feed.ts      # 首页请求、同一期缓存与取消
  pages/library/index.vue          # 音乐库
  pages/library/components/        # 音乐库专用智能歌单
  pages/search.vue                 # 其余独立页面按业务名直接放置
  pages/desktop.vue                # 独立歌词、迷你播放器和媒体卡片
  pages/lyric-island.vue           # 桌面灵动岛
  pages/tray.vue                   # Windows 托盘菜单
  pages/settings/index.vue         # 原生设置窗、分类导航、草稿与底栏提交
  pages/settings/components/      # 设置窗专用表单，复用原稿控件
  components/player/               # 跨页面播放器布局、曲目列表、队列及业务标签
  components/ui/                   # 公共按钮、v-model 标签条、分页和通知
  composables/usePlayer.ts         # 类型化播放器上下文
  composables/useSlidingPill.ts    # 标签和分页共用的原稿 FLIP 定位
  stores/player.ts                 # Pinia 中的唯一播放、队列和页面状态
  constants/music.ts               # 默认封面与空播放状态
  services/player/runtime.js       # 原稿播放时序、歌词跟随与动画协调
  services/player/fullscreen-motion.js # 原稿全屏分层切歌动画
  services/player/desktop-motion.js # 原稿桌面切歌与歌词动画
  services/desktop.ts              # Tauri 原生窗口调用
  utils/http.ts                    # Axios 请求工厂及统一错误处理
  api/                            # 公开曲库、账号、评论和其他后端接口
  styles/main.css                  # Tailwind 入口与宿主尺寸
  styles/theme.css                 # 原稿颜色和本地字体令牌
  styles/player-effects.css        # 玻璃材质、状态覆盖、伪元素及原始动画
src-tauri/src/
  lib.rs                          # 模块入口
  app.rs                          # 插件、命令和生命周期组装
  desktop/windows.rs              # 桌面窗口配置、创建、恢复和退出
  desktop/appearance.rs           # 原生系统版本检测与主窗口圆角、阴影
  desktop/settings.rs             # 设置原生窗口的创建、恢复与聚焦
  desktop/tray_menu.rs            # Windows 托盘菜单窗口、定位与原生回退
  desktop/media_session.rs        # Windows 系统媒体传输控件
  desktop/shadow_hit_test.rs      # Windows 10 透明阴影区的原生命中穿透
```

每个完整页面有真实 Vue Router 路由，切页保留播放和表单状态。需要私有组件的首页和音乐库使用 `pages/业务名/index.vue` 与就近的 `components/`；其余页面直接使用 `pages/业务名.vue`。歌曲、队列、导入、上传、下载和自建歌单由 Vue 列表渲染，公共标签与分页提供 `v-model`。

布局、尺寸、间距和常规排版使用模板中的 Tailwind utilities。复杂玻璃材质、主题覆盖、CSS 变量变换及动画保留原 CSS 级联。切歌继续使用原 Web Animations 关键帧、延迟和曲线；保留旧封面幽灵、连续切歌取消、歌词跟随、光带、视差和减少动态效果设置。

Windows 标题栏移除红黄绿装饰，使用最小化、最大化/还原、关闭按钮；顶栏搜索为 13px，宽度随窗口调整。原网页的 Manrope、Noto Sans SC 和 JetBrains Mono 本地打包，授权在 `public/font-licenses/`。五张原图以相同 WebP 数据保存在 `public/images/`。

Windows 10 主窗口使用 8px 圆角、透明阴影留白和柔和外阴影，保持原内容区域的默认尺寸；最大化时取消留白、圆角与自绘阴影，还原后恢复。Windows 11 按原生构建号识别，使用系统圆角和阴影。透明区域内侧补有八方向缩放入口。

Windows 10 阴影留白通过原生鼠标命中计算切换穿透，点击交给下面的窗口；内容区恢复正常操作，拖动或缩放捕获期间保持交互。设置窗口复用同一套外框处理。全屏播放页顶部增加原生拖动区域，返回和队列按钮保留点击行为。

全屏胶囊依次提供时尚、构成、套印、切片、留白、流光、汽水七种舞台。首次进入全屏时，已下架的舞台偏好统一回退到时尚并写回 `magazine`。时尚舞台宽窗使用跨封面标题与倒影，窄窗将曲目信息放在封面旁。纯音乐和缺词时保留同一布局，歌词栏显示原文标记或缺词操作。封面使用固定的专辑色投影，在线封面可复用频谱取色缓存。缺图时用歌名和歌手生成几何封面。

套印、切片、留白共用 `FullscreenPrintArt.vue`。套印将封面明度映射到当前曲目的双色调，切片复用主封面地址并按曲目调整取景，留白只在宽窗下将 8 字以内的中日文歌名竖排。图注使用真实曲序和曲目时长。

流光的 `.fs-flow-field` 复用封面缩略图的两处取景，换曲时交叠淡出，缺图时使用曲目生成的配色。曲名在宽窗下位于封面下方，窄窗下与封面并排。

汽水在宽窗左侧完整展示方形封面，右侧显示歌手、曲名和同步歌词。纸色随封面变化，标题用深墨色并保留原始大小写与标点。`.fs-soda-caption` 使用当前专辑、曲序和时长，缺词时专辑移到曲目信息海报中。

七种舞台共用歌词时间轴与分层切歌动画。平台提供词段时按进度逐字填色，浅色背景上使用深色字，深色背景上使用白色字。只有逐行 LRC 时按句同步。网易云提供罗马音时可独立切换。改动全屏时核对首尾歌词留白、手动浏览后恢复跟随、歌词键盘焦点和减少动态效果时的静态布局。[全屏播放与逐字歌词](lyrics.md)

设置使用独立 Tauri 原生窗口，主界面继续播放并保留当前页面。窗口按“通用、音质、缓存与下载、外观、桌面、快捷键、关于”分类，右侧内容独立滚动，底栏固定。原稿卡片、开关、滑动标签和字体保持不变；重置修改本窗口草稿，应用将整份偏好同步回主播放器，保存应用后关闭，取消放弃未应用的改动。

在线搜索、公开歌单导入及曲目点播使用 MiraiMusic-Server。在线搜索、标题栏联想和公开歌单浏览读取服务声明，歌单搜索、MV 与评论各自读取对应能力。导入歌单保存在当前设备，播放权限以原平台当次返回为准。初次启动曲库为空。桌面文件选取、音频票据及下载记录通过原生命令接入。

在标题栏或搜索页输入后按回车或点击放大镜提交。「平台对接」按平台和服务能力提供公开资料关联、分享链接导入、账号歌单导入及桌面账号授权。关联记录和完整导入的公开歌单保存在本机。[平台连接与公开歌单](platforms.md)

无需登录也可在「粘贴分享内容」直接粘贴 App 分享文字或多行公开歌单详情链接，每批最多 50 个；自动提取链接、去重并逐份完整保存。已导入歌单仍可勾选更新，账号歌单通过独立选择弹窗展示，支持全选/取消本页、部分选择并保留其他分页选择，列表标题统一为 13px。单项失败不阻断后续歌单，统一通知批次结果并可仅重试未完成项；主动停止或离开页面不会丢失已保存的歌单，旧请求不能写入新批次。每份歌单完整读取成功后才覆盖旧版本。批量导入留在当前页，单链接全部成功时自动打开歌单。网易云 `163cn.tv` 歌单短链由服务端解析。重试队列属于当前页面会话，刷新应用后不保留。

网易云与酷狗扫码使用 MiraiMusic-Server 的短期身份接口。平台确认 UID 后才接受公开资料。网易云继续读取同一 UID 的公开歌单，读取失败可在已确认身份面板重试。酷狗和酷我的桌面收藏授权通过 MiraiMusic-Server 的平台账号网关，原生进程只保留当前授权标识。验证账号切换和收藏写回的步骤见[平台连接说明](platforms.md#桌面版连接酷狗或酷我的收藏账号)。

酷狗「资料与歌单」用 `POST /api/v1/kugou/auth/qr?library=true` 申请本次扫码的只读授权。确认响应含 `kugouLibrary: true` 后，向同一流程的 `/playlists` 请求歌单摘要。翻页和勾选只用目录数据。确认导入时只为勾选的歌单请求 `/playlist`，关闭或过期时调用 `/cancel`。旧服务缺少摘要时仍可关联资料，不会自动导入全部歌单。已保存的 `cloudlist` 副本只能重新扫码更新，不能作为公开歌单 ID 访问。

运行 `node --test scripts/public-avatar.test.mjs scripts/playlist-import.test.mjs` 检查头像、导入顺序及旧歌单的曲名显示。运行 `node scripts/library-playlists.browser.mjs --playlist-selection-only` 检查两种材质下的多选、酷狗与网易云模拟账号勾选导入、侧栏右键菜单和全屏顶栏。

顶栏账号气泡的头像优先使用当前网易云登录资料，其次使用最近关联的公开资料。气泡常驻网易云、酷狗和酷我，其他平台登录后显示。每行左侧打开平台连接弹窗，右侧为已登录或已关联的账号提供退出按钮。酷狗和酷我的收藏账号与公开主页 UID 不同时，先退出收藏账号，保留的公开主页可单独解除关联。悬停、点击或方向键可打开气泡，Home/End 可跳至首尾，Escape 将焦点交回头像。

网易云播放授权通过 `POST /api/v1/netease/auth/playback/end` 撤销。其余六个平台的桌面账号由 Tauri 清除本机会话，再通过 `POST /api/v1/platform-account/request` 在后台请求 `DELETE auth/session?platform=平台标识`。仅有公开资料时，解除关联只更新本机记录，短期扫码会话由扫码或选歌弹窗单独回收。

运行 `node scripts/library-playlists.browser.mjs --account-menu-only`，用模拟账号和原生 IPC 回执检查七个平台的退出、失败重试、键盘焦点和本机歌单保留。设置 `MIRAI_CAPTURE_ACCOUNT_MENU=1` 可保存两种玻璃材质的菜单截图。

Windows 客户端通过 HTTPS 或环回地址连接服务时，可以将服务端确认可跨重启的网易云设备播放授权保存到 Windows 凭据管理器。启动恢复和回到前台时重新核验已保存的授权，一分钟内重复聚焦合并请求。临时会话和已保存授权的到期时间均由服务端返回。头像旁显示平台确认的会员等级，实际音质、整曲或试听由网易云决定。

Windows 托盘右键优先打开播放器自己的菜单，窗口创建或展示失败时回退到原生菜单。左键恢复主窗。托盘入口可打开迷你播放器、桌面歌词、媒体控制卡片和设置。小窗操作回送主播放器。媒体控制卡片由应用绘制，Windows 系统媒体传输控件则由主窗独立发布曲目信息和播放状态并接收媒体按键。[桌面窗口与系统托盘](desktop.md)

空曲库引导用户搜索歌曲或导入歌单。底部频谱采用不超过 2px 的细条并跟随歌曲封面主色，播放时使用真实音频分析数据。减少动态效果会停止动画。

平台标识以本地 Iconify SVG 渲染。网易云图形来自 [Simple Icons](https://github.com/simple-icons/simple-icons/blob/develop/icons/neteasecloudmusic.svg)，酷狗和酷我图形参考其应用图标绘制。 [酷狗音乐](https://apps.apple.com/cn/app/id472208016) · [酷我音乐](https://apps.apple.com/cn/app/id588673713)

## 用户当前位置天气

标题栏与全屏复用同一个天气驱动，使用宿主的 `getCurrentPosition` 获取本次位置，再请求 Open-Meteo 当前天气。温度先显示，附近地名由设备上的离线索引匹配，超过 40 公里时仅显示天气。地点名称仅用于当前会话。不会用固定城市、IP 推测、固定 19° 或演示数据兜底。只有新鲜有效的结果才显示温度。当定位被拒绝、暂不可用或天气接口失败时，胶囊显示原因并支持点击重试。成功以 200ms 淡入/轻移呈现，减少动态效果时不做过渡。

离线索引取自 [GeoNames 城市与中文地名数据](https://download.geonames.org/export/dump/)，依据 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 提取、筛选和舍入城市中心坐标。开发时可用 `python scripts/build-weather-cities.py cities15000.zip CN.zip HK.zip MO.zip TW.zip` 重建，后四个 ZIP 取自该目录的 `alternatenames/`。

权限查询、一次定位、以及「天气 HTTP + JSON」各有 8 秒预算；约每 15 分钟刷新，两个组件及重复刷新不会叠加请求。权限撤销或宿主明确拒绝时立即隐藏并停止自动重试。位置不落盘、不进入 HMR 快照或日志，发给天气服务前经纬度舍入到约一公里网格；请求不带 Cookie，不发送 referrer，不接受重定向。天气仍依赖用户在宿主/Windows 中允许定位以及可用网络，点击「定位未授权」后，Windows 桌面端将当前播放器来源的定位权限恢复为询问，再请求一次位置。系统禁用位置时，需要在 Windows 的位置设置中开启。Open-Meteo 数据用于当前天气展示，不是本地气象站的精确实测保证。

## 运行和验证

`node --test scripts/song-radio.test.mjs scripts/track-mv-lookup.test.mjs` 验证网易云私人 FM 取消、队尾续播和 MV 关联查询。`node scripts/search-suggestions.browser.mjs` 和 `node scripts/mv.browser.mjs` 使用独立浏览器配置与模拟服务，验证平台声明、旧服务、焦点和键盘操作。

桌面包使用 `pnpm release:build`，版本一致性可单独运行 `pnpm check:release`。[跨平台打包说明](RELEASING.md)

播放器默认连接 `https://music-api.yxcr.top`。本地联调时，在 MiraiMusic-Server 仓库运行 `uv run --locked uvicorn main:app`，将播放器的 `VITE_APP_BASE_API` 设为 `http://127.0.0.1:8000`，再启动或重新构建播放器。

歌手和专辑详情需要配套服务的 `GET /api/v1/{platform}/artists/{id}` 和 `GET /api/v1/{platform}/albums/{id}`。可分别在网易云、酷狗、酷我搜索《敢爱敢做》，点播后从底栏进入林子祥详情，确认平台标签、后续分页和「播放全部」。已有歌单缺少歌手或专辑编号时，播放器会回查该平台的原曲。

验证侧栏歌单同步时，先导入公开歌单，进入详情并等待同步完成。从其他页面返回同一份歌单，五分钟内沿用刚同步的结果。再点一次侧栏已选歌单会立即同步。中途断网应保留上次保存的内容，恢复网络后可点「重新同步」。

```sh
pnpm install
pnpm tauri dev
pnpm build
cargo check --manifest-path src-tauri/Cargo.toml
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
pnpm tauri build --debug --no-bundle
```

前端单独预览使用 `pnpm dev`。浏览器与 Tauri 开发都使用 `127.0.0.1:1420`，FastAPI 按此来源放行跨域请求。`pnpm tauri dev` 会自动启动 Vite。Windows 调试应用输出为 `src-tauri/target/debug/miraiplayer.exe`。


## 新增队列、EQ 与存储

- 底栏播放队列在主窗口右下角展开，不改变页面或全屏状态。可点击播放、下一首播放、拖动排序，支持方向键、Home/End、Escape 和焦点返回；全屏页保留自己的队列面板。
- 阅读模式与译文切换使用可打断的 120ms 淡出和 180ms 淡入。弹窗与设置分类也有短淡入淡出；系统减少动态效果或关闭动效时静态显示。[项目约定](../AGENTS.md)
- EQ 默认关闭。十个频段为 31/62/125/250/500/1k/2k/4k/8k/16kHz，范围 ±12dB，0.5dB 步进，前级 ±12dB。内置平直、流行、摇滚、电子、爵士、古典、人声、低音增强、明亮、温暖、轻音乐、深夜 12 个预设，每项有用途说明。可双击归零单段、重置曲线、保存最多 20 个自定义预设并确认删除。
- EQ 应用后接入真实 Web Audio 图，参数用 20–80ms 斜坡平滑。自动余量根据相邻滤波器的叠加响应估算并降低前级，不是砖墙 Limiter 或硬件校准。无 CORS、音频权限/Context 失败时明确报告并保持原声，不伪造 EQ 生效；只有一个活动媒体时钟。
- 主窗口缓存已应用偏好、音量、静音、稳定曲目键、队列、收藏、最近播放和公开曲目元数据。恢复位置但不自动播放；设置窗口未应用草稿不覆盖缓存。临时音频 URL、Cookie/token 不进入偏好文件，Windows 的网易云设备授权由系统凭据管理器保管。
- 桌面版可选择/打开缓存与下载目录，目录先作为草稿、应用/保存后生效。配置落盘，切换目录不迁移或删除旧文件。清理只处理带所有权标记的应用专有音频缓存子目录，不递归删除用户选的目录，也不删除下载、歌单、账号或 EQ。
- 下载默认关闭。设置窗直接调用原生命令验证口令，不经过设置快照。Windows 凭据管理器按应用标识和服务地址独立存储授权，其他平台仅在当前进程保留。授权最长 30 天，锁定、改密或停用后不得发起新下载。此授权与音乐账号无关，知道口令的人都可以授权设备。
- 桌面端使用编译时的 `VITE_APP_BASE_API`，只接受 HTTPS 或回环 HTTP。服务端须先支持 `/api/v1/downloads` 并在对应的数据库中启用下载。没有凭据或授权被拒绝时，下载任务不能回退到公开播放路由。公开播放仍然可用，该限制不控制旧版或第三方客户端对播放音频的使用。
- 网易云在查询音质和队列任务启动时分别读取当前播放会话。原生端校验平台及完整服务前缀，仅向对应下载服务发送 `X-Mirai-Playback-Token`，设备授权使用 `Authorization`。确认弹窗与队列不保留凭据。请先更新服务端并确认反向代理透传两个请求头，禁止记录其值。平台会话过期的 HTTP 409 不撤销设备下载权限。
- 主窗调用 `download_catalog_qualities`，通过 `GET /api/v1/downloads/netease/tracks/{id}/qualities` 查询当前账号可下载的档位。每项包含 `quality`，可附带 `bitrateKbps` 和 `sizeBytes`。查询不取音频，也不占用下载队列。用户确认后才按所选档位入队，单曲选择不写回偏好。酷狗和酷我仅确认平台默认档，下载时省略 `quality`。
- 仅当音质查询返回 HTTP 404 或 405 且缺少 `detail.code` 时，原生命令返回 `null` 表示兼容旧服务。前端只展示曲库 `playbackQualities` 明确标为可用的受支持档位，下载仍走授权接口。空列表、权限拒绝、业务错误和网络失败均不触发回退。
- 下载开始前若连接超时、等待首块音频超时或收到 HTTP 408 / 504，原生端最多自动重试两次。每次等待首块上限 50 秒，全部请求与传输共用 180 秒。退避时通过进度事件中的 `retryAttempt` 更新当前行，取消或授权变化会阻止重试。已收到正文后发生中断则停止写入，保留手动重试入口。
- 歌曲列表、队列和下载管理共用串行队列。原生端校验音频类型、文件头和长度后原子写入，不覆盖既有文件。单次限制为 512 MiB 和 180 秒。试听与范围未知的文件保留标记，实际音质以服务端响应为准。
- 网易云下载时，配套服务按账号对当前曲目的下载上限和已知档位请求平台播放接口，核验返回的实际音质与时长。试听、超出权限和明确禁止保存的资源会被拒绝。失败任务可从入队时的候选档位中选档重试，授权拒绝不会触发自动循环。
- 新下载先读取原有音频标签。缺图时原生端仅向对应平台的图片域名匿名请求封面，不携带下载或登录凭据。需要补写标签时在独立副本上处理，回读校验后才发布。进度使用传输字节，下载记录使用最终文件大小和本地 JPEG 缩略图，不保存平台图片地址。
- 原生封面请求只用 HTTPS，限制响应为 4 MiB，兼容网易云返回的 `image/jpg`，仍校验文件头、尺寸并解码。仅网易云地址的查询串恰为 `param=640y640` 且未取得有效图片时，允许去掉尺寸参数重试一次原图。
- 临近可视区的旧记录缺图时，先匹配曲库中的平台和曲目 ID，再按需查公开曲目详情。主窗调用 `cache_download_cover`，原生端在请求和写入前核对设备授权、下载记录和实际文件。下载目录中的 `.mirai-music-downloads-v1/cover-{platform}-{id}.jpg` 保存最长边不超过 96 像素的 JPEG。同一平台的同一曲目共用缩略图，离线读取时可复用，原音频和记录 JSON 保持不变。

桌面端对符合条件的公开整曲音源使用持久缓存。浏览器可验证歌词缓存和在线播放，原生缓冲、音频缓存、目录与下载在桌面端验收。[下载、缓存与本机数据](storage.md)

网易云桌面端带播放授权时，`catalog-audio.ts` 优先复用符合条件的现有公开缓存。未命中的 `full` 或 `unknown` 音源由 `storage/netease_stream.rs` 限定官方媒体域名并签发仅主窗口可用的内存票据。`mirai-audio-stream` 为原有媒体元素提供带 CORS 的单段 Range 响应。Rust 通过同一条上游连接按码率预读约 30 秒，前瞻目标为 2–16 MiB，另保留 1 MiB 回看区，单次媒体响应最多 512 KiB。换曲立即撤销旧票据，暂停时允许填满已有预读窗口，空闲 30 分钟后释放。

读取连续 2.5 秒没有数据时按已接收偏移重试，连续失败最多重试两次。播放器处于等待状态且 8 秒没有播放进展或收到媒体错误时，重新核对播放权限并尝试在原位置恢复一次原生流。再次出错会按最新授权回退直链。起播或恢复的原生媒体请求有 12 秒上限。开发模式在终端显示 CDN 主机、区间接收均速、内存窗口和断点重试，媒体等待时在 WebView 控制台显示剩余可播秒数。不要记录完整地址或令牌。

- `node --test scripts/playback-cache.test.mjs` 模拟音频服务和 Tauri 调用，验证点播、缓存命中、授权变化、EQ 路径和读取失败回退。
- `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib storage::netease_stream` 验证响应范围、资源版本、内存窗口、拖动及票据撤销。
- `node scripts/netease-stream.native.mjs` 在隔离的 Windows WebView2 内播放本机生成的 3072 kbps 测试信号，验证断点续传、预读后停传 4.2 秒、EQ 衰减、实时频谱、暂停定位和取消。仅隔离的调试包允许本次编译指定的回环服务，测试无需登录或外部音乐。
- `node scripts/lyrics-cache.browser.mjs` 用同一独立测试配置重启 Chromium，验证歌词实际落盘、到期、容量与请求取消。
- `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib storage::playback_cache::tests` 检查 Rust 文件和媒体响应逻辑。桌面实测可从「设置 → 缓存」查看占用，重启后用同一曲目验证命中与进度拖动。
- `node --test scripts/download-queue.test.mjs` 模拟原生回调，检查曲目信息传递、会话恢复、改档重试、去重、暂停和取消。
- `node scripts/library-playlists.browser.mjs --download-only` 在真实 Chromium 中模拟原生命令，验证设置解锁与锁定、双材质、键盘操作、未授权路由、音质确认与取消、空列表、权限拒绝、旧服务回退、下载进度和重复记录共享补图。
- `cargo test --locked --manifest-path src-tauri/Cargo.toml --lib storage::download` 使用回环服务和本地样本检查授权、音质响应、音频标签、封面类型、原图回退及缩略图读写。
- `node scripts/download-access.native.mjs` 使用隔离的 Windows 应用标识、原生主窗与设置窗、临时目录和模拟服务，检查命令来源限制、凭据管理器、音质查询不启动下载、音频写入与本机锁定。测试无需真实下载口令。
- `node scripts/playback-cache.native.mjs` 使用带真实原生命令的独立 Windows WebView2，首次从公开接口缓存一首明确许可的整曲，重启后恢复所选目录，并读取 Range、解码和拖动。首次运行需要联网。
- `node scripts/global-shortcuts.native.mjs` 验证原生注册成功后，独立窗口收到 `WM_HOTKEY` 并将播放／暂停事件发给最小化 WebView2。物理按键到系统消息的链路仍待在交互式 Windows 实机上验收。
- `node scripts/single-instance.native.mjs` 用两种真实的 Windows 启动模式检查并行运行、配置路径隔离，以及同类重复启动恢复已有的最小化窗口。桌面开发版应用标识带 `.dev`，正式版沿用原标识。开发版首次使用自己的默认下载目录 `MiraiPlayer Dev`。

这些原生检查共用 `.tmp` 内的 Cargo 构建缓存，请顺序运行。每次使用专属应用标识和独立 WebView 数据目录。缓存、下载及测试二进制均在 `.tmp`，缓存与下载检查的初始目录配置写入专属测试标识的 Windows 应用数据目录。已安装应用的配置、账号和歌单不参与测试。

若 Windows MSVC 下的 Rust 测试程序启动时报 `0xc0000139`，并确认缺少 `TaskDialogIndirect`，可仅在本次 PowerShell 测试期间为测试程序嵌入 Common Controls v6 清单。单独指定本包的调试信息级别可以避免复用旧测试程序。

```powershell
$previousLink = $env:_LINK_
try {
  $env:_LINK_ = "$previousLink /MANIFEST:EMBED /MANIFESTDEPENDENCY:`"type='win32' name='Microsoft.Windows.Common-Controls' version='6.0.0.0' processorArchitecture='*' publicKeyToken='6595b64144ccf1df' language='*'`""
  cargo test --locked --manifest-path src-tauri/Cargo.toml --config 'profile.test.package.miraiplayer.debug=1' --lib
} finally {
  $env:_LINK_ = $previousLink
}
```

睡眠定时应用后计时，到期暂停当前曲目并取消待播。浏览器回归使用 `node scripts/sleep-timer.browser.mjs`。本机 WAV 解码、拖动和恢复使用 `node scripts/library-playlists.browser.mjs --local-only`，原生文件选择和媒体票据由 IPC 夹具提供。带 ReplayGain 和峰值标签的 FLAC 音量标准化使用 `--replay-gain-only` 验证实际响度。下载队列回归使用 `node --test scripts/download-queue.test.mjs`。断点续传等续验内容记录在路线图。[功能路线图](ROADMAP.md)

`node scripts/library-playlists.browser.mjs --song-tables-only` 检查两种玻璃材质下歌曲电台及播客入口的移除、旧地址回退、曲目表头和菜单焦点。按钮可直接传入 `icon="search"`，名称来自本地图标表。

`node scripts/charts.browser.mjs --home-preview-only` 使用模拟榜单检查首页 0～4 首的双材质排版、窄窗高度、长标题、缺失封面及键盘焦点。设置 `MIRAI_CHART_SCREENSHOTS` 为截图目录可保留预览。

`node scripts/charts.browser.mjs --language-only` 验证榜单、最近播放以及共享控件的英文界面。`node scripts/track-comments.browser.mjs --with-actions` 覆盖评论独立授权、提交回执、主评论与楼中楼回复和点赞读回。账号授权可用 `--ordinary-qr-only` 或 `--authorization-only` 单独检查。写操作全部由浏览器夹具提供响应。

`node --test scripts/home-feed.test.mjs scripts/playlist-import.test.mjs` 检查首页请求复用、账号切换、旧请求取消，以及只返回部分公开曲目资料时的歌单导入。测试使用模拟服务。

`node --test scripts/local-playlists.test.mjs` 检查本地自建歌单添加、去重、移除、重命名、删除、批量加入，快照恢复、损坏记录过滤、多窗口顺序写入和保存失败后的重试。侧栏混排仅将稳定编号写入 `miraiMusic.sidebarPlaylistOrder.v1`，不调整在线目录和曲目顺序。

`node scripts/library-playlists.browser.mjs --playlist-selection-only` 在同一个浏览器进程中用模拟账号核对酷狗和网易云选单导入、右键管理、侧栏混排、曲目多选与全屏顶栏。设置 `MIRAI_CAPTURE_MULTISELECT=1` 可保存宽窄窗口截图，`MIRAI_TEST_OUTPUT_DIR` 可指定截图目录。

`node scripts/library-playlists.browser.mjs --netease-playback-only` 通过模拟授权从首页日推点播，检查单曲取源失败后的授权保留、时长未确认的音源及双材质纯音乐布局。可与 `--fullscreen-header-only`、`--editorial-only` 同时传入，复用浏览器进程。

`node scripts/library-playlists.browser.mjs --fullscreen-header-only` 检查七种舞台顺序、旧偏好回退、键盘切换和三种窗口宽度下的顶栏布局。`node scripts/library-playlists.browser.mjs --editorial-only` 用模拟曲目检查双材质下的七种舞台，覆盖缩窗后歌词跟随、双语歌词、曲序和封面取景、留白歌名横竖排、流光和汽水的宽窄布局、快速切换、重载恢复、阅读模式、缺词海报、失败重试、本地 LRC 长句和纯音乐标记。设置 `MIRAI_TEST_OUTPUT_DIR` 保存舞台截图。

`node scripts/library-playlists.browser.mjs --soda-only` 单独运行上述回归中的汽水英文曲名用例，在 1440、900 和 600 像素宽度核对方形封面、大小写、连续标点和双语歌词。测试使用本地音频夹具和原创测试短句。设置 `MIRAI_TEST_SODA_COVER` 可用本地 PNG 替换此用例的默认封面，`MIRAI_TEST_STAGE_COVER` 仅影响中文曲目。

`node scripts/library-playlists.browser.mjs --custom-playlists-only` 使用同一浏览器进程的两个标签页验证并发创建与跨页同步。另用两种材质检查键盘重排、跨页焦点、存储失败重试、窄窗长标题和减少动效，并用模拟原生接口验证本机曲目与批量操作。设置 `MIRAI_CAPTURE_PLAYLISTS=1` 可保存界面截图。

`node scripts/context-menu.browser.mjs --local-playlist-routes` 检查自建歌单的重命名、前进后退、删除与重载。

`node scripts/context-menu.browser.mjs --saved-playlist-only` 验证旧版已保存的歌单可通过原地址打开，覆盖重复曲目、顺序、重启恢复和原始记录保留。`node scripts/context-menu.browser.mjs` 检查两种材质下的菜单及队列，包含 733 首队列的虚拟渲染。

`node scripts/library-playlists.browser.mjs --browser-local-only` 使用浏览器实际解码本机 WAV，验证文件加入、正常点播和重载后的会话清理。`--account-library-only` 使用模拟网关覆盖批量分享导入和失败重试、独立扫码、公开歌单完整分页、歌单写入读回和授权撤销。

`node scripts/library-playlists.browser.mjs --catalog-accounts-only` 用 Chromium 和模拟原生 IPC 验证 QQ、B 站和汽水扫码、咪咕短信、补充验证、退出及取消后的迟到回执。原生平台账号网关沿用构建时的 `VITE_APP_BASE_API`。真实账号联调需要在 MiraiMusic-Server 配置私有 TuneWeave 服务，汽水还需要相应的服务端签名链。

`node scripts/library-playlists.browser.mjs --account-availability-only` 验证旧网关、网关故障和仅部分平台开放时的平台卡、公开搜索与侧栏计数。桌面主窗通过 `GET /api/v1/platforms/account-auth` 读取已就绪的平台登录方式。

### 本机 PCM 播放衔接引擎

桌面端可在设置中启用本机顺序队列的过渡。引擎通过已有原生媒体票据按范围读取当前和下一条队列条目，逐次核对响应格式、长度和范围，再将两个音源送入同一个 Web Audio 上下文和音量、十段 EQ 与输出图。支持 8–96 kHz、采样率和声道数匹配的单声道或双声道 PCM16 WAV，每条使用独立队列标识。每首最多 360 秒和 64 MiB 解码样本，最多保留两份样本。直接衔接使用精确采样帧，交叉淡化最多 12 秒。文件自带的静音保留，其他格式沿用普通媒体元素。

`handoff` 在传入曲目首个调度帧交接逻辑曲目及媒体会话，暂停和定位从交接后的曲目保留读点，撤销旧调度。`ended` 交回自然结束的当前条目。事件在 JavaScript 主线程观察，波形由音频上下文按帧调度。

运行 `node scripts/local-audio-transition.browser.mjs`，用 Chromium 的 `OfflineAudioContext` 对照双声道逐样本波形。运行 `node scripts/library-playlists.browser.mjs --local-transition-only`，从应用本机曲库验证真实 Web Audio 调度、队列重排、音量、EQ、暂停、定位和原声回退。该场景用夹具模拟文件、输出设备 API 和 Windows 媒体会话，桌面原生协议和物理设备另行验收。可通过 `MIRAI_TEST_BROWSER` 指定 Chromium 可执行文件。

## 开发产物与用户数据

- `dist/` 和 `src-tauri/target/` 保存可重新构建的产物。清理前先核对绝对路径，关闭使用这些文件的进程。
- 根目录 `ui/` 保存本机设计原稿，由 Git 忽略。修改动画时可在本机与原稿对照。
- 已导入歌单、公开账号关联、播放偏好、自定义 EQ 和下载文件均属于用户数据，清理开发产物时应保留。
- 已移除内置演示曲库与封面、歌词和模拟播放统计。首页主打使用曲库中的在线歌曲，封面加载失败时显示通用封面。

原生新命令需要重新启动或构建桌面程序后使用。
