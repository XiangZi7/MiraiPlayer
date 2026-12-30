import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'
import { renderSVG } from 'uqr'

// 可单独运行 --tooltip-only、--platform-connect-only、--profile-import-only、--public-share-only、--account-availability-only、--catalog-accounts-only 或 --browser-local-only。
// --account-menu-only 检查头像菜单的逐平台退出，MIRAI_CAPTURE_ACCOUNT_MENU=1 保存单一关联和多账号的双材质截图。
// --kugou-qr-only 合跑酷狗扫码断线恢复、头像与歌单勾选、账号能力和桌面授权，MIRAI_CAPTURE_KUGOU_QR=1 保存模拟扫码截图。
// --about-update-only 覆盖关于页检查、下载、安装与重试，使用隔离更新状态，不启动真实安装。
// --playlist-metadata-only 检查网易云歌单后台补全、保存、重复位置和补全后的授权点播。
// --artist-pages-only 验证网易云歌手短页、空页、错误提示与断点重试。
// --playlist-selection-only 在同一个浏览器进程验证酷狗、网易云勾选导入、侧栏右键及曲目多选。
// --library-multiselect-only 单独检查音乐库多选，MIRAI_CAPTURE_MULTISELECT=1 保存双材质宽窄截图。
// --lyric-intro-only 验证前奏定位、回拖、切歌、重新打开和首句按时填色。
// --fullscreen-header-only 检查全屏顶栏和舞台切换，MIRAI_CAPTURE_MULTISELECT=1 保存宽窄截图。
// --netease-playback-only 检查账号日推的点播授权、取源失败和时长未确认时的播放。
// --editorial-only 检查七个舞台与缺词版式，MIRAI_TEST_OUTPUT_DIR 保存截图，MIRAI_TEST_STAGE_COVER 可指定测试 PNG。
// --soda-only 只检查汽水英文曲名与方形封面，MIRAI_TEST_SODA_COVER 可为此用例指定本地 PNG。
// --sidebar-order-only 检查侧栏歌单混排，MIRAI_CAPTURE_MULTISELECT=1 保存两种材质下的默认与悬停截图。
// --content-import-ui-only 检查本地曲目与下载管理，MIRAI_CAPTURE_CONTENT_IMPORT=1 会保存页面截图。
// --download-only 同一浏览器进程覆盖独立设置窗验证、下载菜单、队列与锁定。
// --panel-spacing-only 覆盖下载管理、歌单详情和设置分组的布局与操作边界。
// MIRAI_TEST_BROWSER 可指定 Chromium 浏览器，MIRAI_TEST_OUTPUT_DIR 可指定截图目录。
// MIRAI_TEST_ISOLATED=1 时在临时端口运行，避免开发服务器的热更新干扰验证。
const platforms = { netease: '网易云音乐', kugou: '酷狗音乐', kuwo: '酷我音乐' }
const publicMusicPlatforms = ['qq', 'bilibili', 'migu', 'soda']
const configuredAccountAuth = [200, { platforms: ['kugou', 'kuwo', ...publicMusicPlatforms] }]
const publicPlatformQueries = {
  qq: { query: '试听测试', id: '003OUlho2HcRHC' },
  bilibili: { query: 'https://www.bilibili.com/audio/au13598', id: '13598' },
  migu: { query: '公开音乐测试', id: '1100112351' },
  soda: { query: '7156178782404093955', id: '7156178782404093955' },
}
const publicIds = { netease: ['3779629', '3778678'], kugou: ['9095716', '9183003'], kuwo: ['1082685104', '2952464073'] }
const popularIds = Object.fromEntries(Object.keys(platforms).map((platform, index) => [
  platform, Array.from({ length: 8 }, (_, cardIndex) => String(74101 + index * 100 + cardIndex)),
]))
const covers = ['pop-stage', 'pop-hero-pinkwave', 'pop-library', 'pop-hero-tealtwin',
  'pop-radio', 'pop-hero-mirai-blade', 'pop-hero-minttwin', 'pop-hero-whitehair']
const playlistNames = ['秋日逃离｜藏在街头的 Lo-Fi 回忆', '夜晚收音机',
  '风吹过海边之前｜适合黄昏、晚霞和散步的日系独立歌单', '日常听觉档案',
  '午后放空｜温柔爵士和氛围配乐', '城市漫游指南', '摇滚进行时', '假日电影配乐']
const stationRadarIds = new Set(['5300458264', '5320167908', '5362359247'])
const favoritePlaylistId = '71001'
const favoriteTrackId = favoritePlaylistId + '1'
const dailyPlaylistId = '71003'
const similarTrackId = '710021'
const captureNeteaseHome = process.env.MIRAI_CAPTURE_NETEASE_HOME === '1'
const outputDir = resolve(process.env.MIRAI_TEST_OUTPUT_DIR || '.tmp')
// 只用于截图的二维码没有登录凭据，扫码只会得到固定测试文字。
const testQrCode = 'data:image/svg+xml;base64,' + Buffer.from(renderSVG('mirai-test:fixture', { border: 4 })).toString('base64')
const kugouTestAvatar = '//imge.kugou.com/kugouicon/165/mirai-test-avatar.gif'
const hot = { value: 'hot', label: '热门' }
const browseFilters = {
  netease: { categoryOrders: true, orders: [hot],
    categories: [{ value: '民谣', label: '民谣' }, { value: '摇滚', label: '摇滚' }] },
  kuwo: { categoryOrders: false, orders: [hot, { value: 'new', label: '最新' }],
    categories: [{ value: '392', label: '民谣' }, { value: '389', label: '摇滚' }] },
  kugou: { categoryOrders: false, categories: [], orders: [
    { value: 'hot', label: '最热' }, { value: 'recommended', label: '推荐' },
    { value: 'collected', label: '热藏' }, { value: 'rising', label: '飙升' },
  ] },
}
const titles = new Map()
const requests = []
const slowSearch = Promise.withResolvers()
const delayedFm = Promise.withResolvers()
let delayPrivateFm = false
let allowRecentHistory = false
let enablePublicMusicPlatforms = false
let accountLibraryFixture
let kugouQrFixture
const publicShareAttempts = []
const delayedPublicShare = Promise.withResolvers()
const pendingPublicShare = Promise.withResolvers()
const slowPublicShareUrl = 'https://music.163.com/playlist?id=87022'
let failedSearch = false
let failNextStageLyrics = false
const neteasePlaybackTest = process.argv.includes('--netease-playback-only')
const editorialTest = process.argv.includes('--editorial-only')
const sodaOnly = process.argv.includes('--soda-only')
const testCovers = new Map()
if (editorialTest && process.env.MIRAI_TEST_STAGE_COVER)
  testCovers.set('/mirai-test-stage-cover.png', await readFile(process.env.MIRAI_TEST_STAGE_COVER, 'base64'))
if ((editorialTest || sodaOnly) && process.env.MIRAI_TEST_SODA_COVER)
  testCovers.set('/mirai-test-soda-cover.png', await readFile(process.env.MIRAI_TEST_SODA_COVER, 'base64'))
let legacyNeteaseHome = false
let metadataFixture
let artistFixture

// 测试接口使用真实分页和标识格式，跨平台的搜索结果可以使用相同 ID。
function playlist(platform, id, title, pageNum = 1, pageSize = 100) {
  const sourceUrl = 'https://example.test/' + platform + '/playlists/' + id
  return { platform, id, title, pageNum, pageSize, total: 1, coverUrl: null, sourceUrl,
    tracks: [{ platform, id: id + '1', title: '歌曲 ' + title, artists: ['测试歌手'], album: null,
      durationMs: 164000, coverUrl: null, sourceUrl }] }
}

// 模拟平台响应、扫码目录和全屏播放器音源，保留真实路由、Axios 和 Pinia。
async function mockPlatform(method, url, headers, postData, accountAuth) {
  const [, platform, api, first, last, mode] = url.pathname.replace('/api/v1', '').split('/')
  if (method === 'OPTIONS') return [204]
  const pageNum = Number(url.searchParams.get('pageNum') || 1)
  const pageSize = Number(url.searchParams.get('pageSize') || 20)
  const query = url.searchParams.get('q')
  const category = url.searchParams.get('category')
  const order = url.searchParams.get('order') || 'hot'
  const hasAuthorization = Object.keys(headers).some(name => name.toLowerCase() === 'authorization')
  const historyOptIn = url.searchParams.get('history') === 'true'
  const libraryOptIn = url.searchParams.get('library') === 'true'
  const payload = first === 'library' && postData ? JSON.parse(postData) : undefined
  requests.push({ method, platform, api, first, last, mode, pageNum, pageSize, query, category, order, hasAuthorization, historyOptIn, libraryOptIn, payload })
  if (artistFixture && platform === 'netease' && api === 'artists' && first === '852054')
    return artistFixture(pageNum, pageSize)
  if (metadataFixture && platform === 'netease') {
    if (api === 'playlists' && first === metadataFixture.list.id) return [200, metadataFixture.list]
    if (api === 'tracks' && last === 'playback' && hasAuthorization && ['1', '3'].includes(first))
      return [200, { status: first === '1' ? 'unknown' : 'full', url: origin + '/mirai-test-local-audio/track-' + first + '.wav' }]
    if (api === 'tracks' && first === 'metadata' && method === 'POST') {
      metadataFixture.calls.push(JSON.parse(postData).trackIds)
      return metadataFixture.response
    }
  }
  if (platform === 'playlists' && api === 'resolve' && method === 'POST') {
    const { url } = JSON.parse(postData)
    const attempt = publicShareAttempts.filter(value => value === url).length
    publicShareAttempts.push(url)
    if (url === 'https://www.kuwo.cn/playlist/87020')
      return attempt ? [200, playlist('kuwo', '87020', '酷我分享导入', 1, pageSize)] : [502, { detail: { code: 'upstream_error' } }]
    if (url === 'https://music.163.com/playlist?id=87021')
      return [200, playlist('netease', '87021', '网易云分享导入', 1, pageSize)]
    if (url === slowPublicShareUrl) {
      pendingPublicShare.resolve()
      await delayedPublicShare.promise
      return [200, playlist('netease', '87022', '迟到的分享导入', 1, pageSize)]
    }
    return [400, { detail: { code: 'invalid_playlist_url' } }]
  }
  if (platform === 'platforms' && api === 'account-recommendations')
    return [200, { netease: ['heartbeat', 'private-fm'] }]
  if (platform === 'platforms' && api === 'recent-history')
    return allowRecentHistory ? [200, ['netease']] : [404, { detail: 'Not Found' }]
  if (platform === 'platforms' && api === 'account-auth') return accountAuth
  if (platform === 'platforms' && api === 'account-library')
    return accountLibraryFixture ? [200, [{ platform: 'netease', playlistRead: true, playlistCreate: true,
      playlistRename: true, playlistTrackAdd: true, playlistTrackRemove: true, playlistTrackReorder: true }]] : [404, { detail: 'Not Found' }]
  if (platform === 'platforms' && api === 'catalog') {
    if (!enablePublicMusicPlatforms) return [404, { detail: 'Not Found' }]
    const trackCatalog = { trackSearch: true, trackDetail: true, lyrics: true, playlists: false, charts: false }
    return [200, {
      qq: { ...trackCatalog, playback: 'preview-only' },
      bilibili: { ...trackCatalog, playback: 'standard', queryMode: 'identifier' },
      migu: { ...trackCatalog, playback: 'standard' },
      soda: { ...trackCatalog, playback: 'standard', queryMode: 'identifier' },
    }]
  }
  if (platform === 'platforms') return [200, api || !enablePublicMusicPlatforms
    ? Object.keys(platforms) : [...Object.keys(platforms), ...publicMusicPlatforms]]
  if (platform === 'netease' && api === 'auth' && first === 'library') {
    if (!hasAuthorization || !accountLibraryFixture) return [401, { detail: { code: 'login_required' } }]
    const { playlists, tracks } = accountLibraryFixture
    if (!mode && method === 'GET') return [200, { platform, pageNum, pageSize, hasMore: false, playlists }]
    if (!mode && method === 'POST') {
      const created = { id: '87012', title: payload.title, coverUrl: null, trackCount: 0, owned: true, editable: true, visibility: payload.visibility }
      playlists.push(created)
      return [201, { playlist: created, changed: true }]
    }
    const item = playlists.find(playlist => playlist.id === mode)
    if (!item) return [404, { detail: { code: 'not_found' } }]
    if (method === 'GET') {
      const items = tracks.get(mode) ?? []
      return [200, { platform, playlist: item, pageNum, pageSize, total: items.length, hasMore: false,
        orderRevision: (accountLibraryFixture.orderChanged && pageSize === 100 ? 'b' : 'a').repeat(64),
        trackIds: items.map(track => track.id), tracks: items }]
    }
    if (url.pathname.endsWith('/rename')) item.title = payload.title
    else if (url.pathname.endsWith('/tracks/order')) {
      const items = tracks.get(mode) ?? []
      const byId = new Map(items.map(track => [track.id, track]))
      tracks.set(mode, payload.trackIds.map(id => byId.get(id)))
    }
    else if (url.pathname.endsWith('/tracks')) {
      const items = tracks.get(mode) ?? []
      tracks.set(mode, items.filter(track => !payload.trackIds.includes(track.id)))
      item.trackCount = tracks.get(mode).length
      if (accountLibraryFixture.uncertainWrite) return [502, { detail: { code: 'playlist_write_unconfirmed' } }]
    }
    return [200, { playlist: item, changed: true }]
  }
  if ((platform === 'netease' || platform === 'kugou') && api === 'auth' && first === 'qr' && method === 'POST') {
    if (platform === 'kugou' && kugouQrFixture) {
      const { calls, sessions, polls } = kugouQrFixture
      const body = last ? JSON.parse(postData) : undefined
      const sessionId = last ? body.sessionId : sessions.shift()
      calls.push(last === 'playlist' ? [last, sessionId, body.playlistId] : [last || 'create', sessionId])
      if (!last) return [200, { platform, sessionId, status: 'waiting', qrCodeUrl: testQrCode,
        expiresAt: new Date(Date.now() + 60_000).toISOString() }]
      if (last === 'playlists') return [200, kugouQrFixture.directory]
      if (last === 'playlist') return kugouQrFixture.responses.get(body.playlistId) ?? [404]
      if (last === 'status') {
        const result = polls.shift()
        if (result === 'offline') return [0]
        if (result === 'interrupted') return [502, { detail: { code: 'auth_poll_unavailable' } }]
        if (result === 'mismatch') return [502, { detail: { code: 'auth_identity_invalid' } }]
        if (result) return [200, { platform, ...result }]
      }
    }
    if (last === 'cancel') return [204]
    if (last === 'status') {
      if (platform === 'netease' && accountLibraryFixture?.authorize && JSON.parse(postData || '{}').sessionId === 'A'.repeat(43)) {
        return [200, { platform, status: 'authorized', profile: { userId: '801', displayName: '写回测试账号', avatarUrl: null },
          playback: { token: 'L'.repeat(43), expiresAt: new Date(Date.now() + 90000).toISOString(), isVip: false, vipLevel: null, library: true } }]
      }
      return [200, { platform, status: 'waiting' }]
    }
    return [200, { platform, status: 'waiting', sessionId: (platform === 'kugou' ? 'K' : libraryOptIn ? 'A' : historyOptIn ? 'H' : 'R').repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      qrCodeUrl: testQrCode }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'playback' && last === 'end' && method === 'POST')
    return [204]
  if (platform === 'netease' && api === 'auth' && first === 'playback' && last === 'restore')
    return [200, { platform, status: 'authorized', profile: { userId: '801', displayName: '我的账号', avatarUrl: null },
      playback: { token: 'P'.repeat(43), remembered: true, expiresAt: new Date(Date.now() + 120000).toISOString() } }]
  if (platform === 'netease' && api === 'users' && last === 'playlists' && ['801', '802'].includes(first)) {
    const displayName = first === '801' ? '我的账号' : '分享者'
    const id = first + pageNum
    return [200, { platform, userId: first, displayName, pageNum, pageSize, hasMore: pageNum === 1,
      playlists: [{ id, title: displayName + '的歌单 ' + pageNum, trackCount: 1, coverUrl: null }] }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'history' && last === 'recent') {
    if (!hasAuthorization) return [401, { detail: { code: 'login_required' } }]
    const items = ['71010', '71009'].map((id, index) => ({
      track: playlist(platform, id, '账号历史样本').tracks[0],
      playedAt: index === 0 ? 1769000000000 : null,
    }))
    return [200, { platform, items }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'recommendations' && last === 'daily') {
    if (neteasePlaybackTest) {
      const [sample] = playlist(platform, '98440', '日推取源失败').tracks
      return [200, [sample, { ...sample, id: '984402', title: 'Lovely Space', artists: ['Couple N'],
        album: 'Lovely Space', coverUrl: origin + '/images/pop-radio.webp', durationMs: 30000 }]]
    }
    return [200, playlist(platform, dailyPlaylistId, '账号每日推荐测试').tracks]
  }
  if (platform === 'netease' && api === 'auth' && first === 'recommendations' && last === 'modes') {
    if (!hasAuthorization) return [401, { detail: { code: 'login_required' } }]
    if (mode === 'heartbeat')
      return [200, ['71005', '71004'].flatMap(id => playlist(platform, id, '官方心动示例').tracks)]
    if (mode === 'private-fm') {
      if (delayPrivateFm) {
        await delayedFm.promise
        return [200, playlist(platform, '71008', '过期的私人 FM 批次').tracks]
      }
      return [200, ['71007', '71006'].flatMap(id => playlist(platform, id, '私人 FM 示例').tracks)]
    }
  }
  if (api === 'playlists' && first === 'filters') {
    return [200, { platform, ...browseFilters[platform] }]
  }
  if (api === 'search' && first === 'playlists') {
    if (query === '迟到') await slowSearch.promise
    if (query === '雨天' && !failedSearch) {
      failedSearch = true
      return [502, { detail: { code: 'upstream_error' } }]
    }
    const id = '81001'
    const title = platforms[platform] + ' ' + query + '测试结果'
    titles.set(platform + ':' + id, title)
    return [200, { platform, pageNum, pageSize, total: 1, playlists: [{ id, title, coverUrl: null, trackCount: 1 }] }]
  }
  if (enablePublicMusicPlatforms && api === 'search' && !first && publicPlatformQueries[platform]?.query === query) {
    const result = playlist(platform, publicPlatformQueries[platform].id, `平台入口 ${platform}`, pageNum, pageSize)
    result.tracks[0].id = publicPlatformQueries[platform].id
    return [200, result]
  }
  if (api === 'playlists' && first === 'popular') {
    const selectedCategory = browseFilters[platform].categories.find(choice => choice.value === category)
    const selectedOrder = browseFilters[platform].orders.find(choice => choice.value === order)
    if (!selectedOrder || (category && !selectedCategory) || (platform === 'kuwo' && category && order !== 'hot')) {
      return [422, { detail: { code: 'unsupported_playlist_filters' } }]
    }
    const filtered = selectedCategory || order !== 'hot'
    const ids = filtered ? [popularIds[platform][0] + '3'] : pageNum === 1
      ? popularIds[platform].slice(0, pageSize) : [popularIds[platform][0] + '2']
    const playlists = ids.map((id, index) => {
      const title = filtered ? `${platforms[platform]}${selectedCategory?.label || '全部'}${selectedOrder.label}测试歌单`
        : pageNum === 1 ? playlistNames[index] : `${platforms[platform]}热门歌单 ${pageNum}-${index + 1}`
      titles.set(`${platform}:${id}`, title)
      return { id, title, coverUrl: `${origin}/images/${covers[index]}.webp`, trackCount: index === 3 ? null : 24 + index * 9 }
    })
    // 网易云覆盖带总数的七槽页码，其他平台保留只有前后页的分支。
    const total = filtered ? 1 : platform === 'netease' ? 680 : null
    return [200, { platform, pageNum, pageSize, total, hasMore: total === null ? pageNum === 1 : pageNum * pageSize < total, playlists }]
  }
  if (platform === 'netease' && api === 'playlists' && first === 'recommended') {
    // 旧服务把推荐入口当作需要数字编号的普通歌单路由。
    if (legacyNeteaseHome) return [422, { detail: [{ loc: ['path', 'playlistId'], type: 'string_pattern_mismatch' }] }]
    return [200, popularIds.netease.slice(0, pageSize).map((id, index) => {
      const title = playlistNames[index]
      titles.set(`${platform}:${id}`, title)
      return { id, title, coverUrl: `${origin}/images/${covers[index]}.webp`, trackCount: 24 + index * 9 }
    })]
  }
  if (api === 'playlists') {
    if (platform === 'netease' && first === '96025') {
      const item = playlist(platform, first, '沿海公路', pageNum, pageSize)
      item.coverUrl = origin + '/images/pop-stage.webp'
      const songs = ['夜航列车', '风向标', 'Sunset Boulevard', '回声', '从明天起', '山海之间', 'After the Rain', '南方来信', '沿途', '玻璃花房', '候鸟', '岛屿']
      const covers = ['stage', 'radio', 'hero-pinkwave', 'boombox', 'library', 'hero-minttwin']
      item.total = songs.length
      item.tracks = songs.map((title, index) => ({
        ...item.tracks[0], id: String(960250 + index), title, durationMs: 225000 - index * 4000,
        artists: [['弦月', '远山', 'Arcade', 'Faye'][index % 4]], album: ['沿海公路', '夏日散步', 'Way Home'][index % 3],
        coverUrl: origin + '/images/pop-' + covers[index % covers.length] + '.webp',
      }))
      return [200, item]
    }
    if (accountLibraryFixture && platform === 'netease' && first === '87011') {
      if (pageNum === 2 && accountLibraryFixture.rejectPublicPage)
        return [502, { detail: { code: 'upstream_error' } }]
      const title = '收藏的公开歌单'
      const offset = (pageNum - 1) * pageSize
      const tracks = Array.from({ length: Math.min(pageSize, Math.max(0, 103 - offset)) }, (_, index) =>
        playlist(platform, String(89000 + offset + index), `公开导入样本 ${offset + index + 1}`).tracks[0])
      // 平台核实了第一首的编号和顺序，这一条只有歌单位置，没有曲目详情。
      if (pageNum === 1) tracks[0] = { ...tracks[0], title: '暂未获取曲目信息', artists: [], durationMs: null,
        sourceUrl: 'https://music.163.com/song?id=' + tracks[0].id, metadataUnavailable: true }
      if (pageNum === 2 && accountLibraryFixture.shortPublicPage) tracks.pop()
      return [200, { ...playlist(platform, first, title, pageNum, pageSize), tracks, total: 103, orderRevision: 'c'.repeat(64) }]
    }
    const title = titles.get(platform + ':' + first) ||
      platforms[platform] + '公开歌单 ' + (publicIds[platform].indexOf(first) + 1)
    return [200, playlist(platform, first, title, pageNum, pageSize)]
  }
  if (platform === 'netease' && api === 'tracks' && ['912345', '801911'].includes(first) && !last) {
    return [200, { platform, id: first, artists: ['测试歌手'], title: '资料补齐',
      coverUrl: origin + '/images/pop-boombox.webp', album: '目录专辑',
      playbackQualities: { standard: { available: true, bitrateKbps: 128, sizeBytes: 2097152 },
        higher: { available: false }, exhigh: { available: true, bitrateKbps: 320, sizeBytes: 5242880 } } }]
  }
  if (platform === 'netease' && api === 'tracks' && first === favoriteTrackId && !last) {
    return [200, playlist(platform, favoritePlaylistId, '公开红心歌单').tracks[0]]
  }
  if (platform === 'netease' && api === 'tracks' && last === 'similar' &&
      (first === favoriteTrackId || first === dailyPlaylistId + '1')) {
    const related = playlist(platform, '71002', '相似歌曲测试').tracks[0]
    return [200, [related, related]]
  }
  if (api === 'tracks' && last === 'playback') {
    if (platform === 'netease' && first === '984401') return [404, { detail: { code: 'not_found' } }]
    if (platform === 'netease' && first === '984402')
      return [200, { status: 'unknown', url: origin + '/mirai-test-local-audio/authorized.wav', quality: 'standard' }]
    if (platform === 'netease' && ['984201', '984202', '984301', '984302', '984311', '984511', '984521'].includes(first))
      return [200, { status: 'full', url: origin + '/mirai-test-local-audio/header-' + first + '.wav',
        accountPlayback: true, quality: 'standard', bitrateKbps: 128 }]
    return [200, { status: 'unavailable', url: null, quality: null,
      sourceUrl: 'https://music.163.com/song?id=' + first }]
  }
  if (api === 'tracks' && last === 'lyrics') {
    if (platform === 'netease' && first === '984402') return [200, { lrc: '[00:00.00]纯音乐，请欣赏' }]
    if (platform === 'netease' && first === '984302' && failNextStageLyrics) {
      failNextStageLyrics = false
      return [502, { detail: { code: 'upstream_error' } }]
    }
    // 短歌词和需要虚拟渲染的长歌词都在 15 秒后开始演唱。
    if (platform === 'netease' && ['984511', '984521'].includes(first)) {
      const count = first === '984511' ? 14 : 120
      const lines = Array.from({ length: count }, (_, i) => {
        const seconds = 15 + i
        return '[' + String(Math.floor(seconds / 60)).padStart(2, '0') + ':' +
          String(seconds % 60).padStart(2, '0') + '.00]定位样本第' + (i + 1) + '行'
      })
      return [200, {
        lrc: lines.join('\n'),
        translatedLrc: '[00:15.00]第一行译文',
        yrc: '[15000,1000](15000,500,0)定位样本(15500,500,0)第1行',
      }]
    }
    if (platform === 'netease' && first === '984301')
      return [200, {
        lrc: '[00:00.00]列车穿过漫长的隧道\n[00:05.00]蓝色忽然涌进车窗\n[00:10.00]下一站，海风会来\n[00:15.00]吹散你眉间的云\n[00:20.00]一封没寄出的信',
        translatedLrc: '[00:00.00]The train slips through a long tunnel\n[00:05.00]Blue rushes in through the window\n[00:10.00]At the next stop, the sea breeze will find us\n[00:15.00]And scatter the clouds above your eyes\n[00:20.00]A letter I never sent',
      }]
    // 英文标题复现混合大小写和连续标点，双语短句为排版测试原创文本。
    if (platform === 'netease' && first === '984311')
      return [200, {
        lrc: '[00:00.00]We missed the last train\n[00:05.00]The station lights blink twice\n[00:10.00]You take the long way home\n[00:15.00]I stay to watch the rain\n[00:20.00]Your scarf is on my seat',
        translatedLrc: '[00:00.00]我们错过了末班车\n[00:05.00]站台的灯闪了两下\n[00:10.00]你绕远路回家\n[00:15.00]我留下来看雨\n[00:20.00]座位上还放着你的围巾',
      }]
    if (platform === 'netease' && first === '984201')
      return [200, { lrc: '[00:00.00]我经过沿海的公路\n[00:06.00]白色的浪花在追逐\n[00:12.00]让晚风轻轻吹过\n[00:18.00]和海一起看日落',
        translatedLrc: '', yrc: '', yrlrc: '[00:00.00]wo jing guo yan hai de gong lu' }]
    if (platform === 'netease' && first === '865101')
      return [200, { lrc: '[00:00.00]原文样本', translatedLrc: '[00:00.00]译文样本',
        yrc: '[0,3000](0,3000,0)原文样本', yrlrc: '[00:00.00]romanized sample' }]
    return [200, { lrc: '', translatedLrc: '' }]
  }
  return [404, { detail: 'Not Found' }]
}

let server
let browser
let exited
let launchError
let origin = 'http://127.0.0.1:1420'
let nextId = 0
const pending = new Map()
const interceptors = new Map()
const errors = []

// 媒体数据经过真正的浏览器 WAV 解码，原生票据和文件选择使用隔离的 IPC 夹具。
const localAudioWav = Buffer.alloc(44 + 8000 * 30 * 2)
localAudioWav.write('RIFF', 0)
localAudioWav.writeUInt32LE(localAudioWav.length - 8, 4)
localAudioWav.write('WAVEfmt ', 8)
localAudioWav.writeUInt32LE(16, 16)
localAudioWav.writeUInt16LE(1, 20)
localAudioWav.writeUInt16LE(1, 22)
localAudioWav.writeUInt32LE(8000, 24)
localAudioWav.writeUInt32LE(16000, 28)
localAudioWav.writeUInt16LE(2, 32)
localAudioWav.writeUInt16LE(16, 34)
localAudioWav.write('data', 36)
localAudioWav.writeUInt32LE(localAudioWav.length - 44, 40)
for (let i = 0; i < (localAudioWav.length - 44) / 2; i++)
  localAudioWav.writeInt16LE(Math.round(7000 * Math.sin(i * Math.PI * 2 * 440 / 8000)), 44 + i * 2)

// 使用不同真实波形和非整渲染块长度，另备不兼容速率的媒体供回退测试。
function transitionWav(rate, frames, level) {
  const data = Buffer.alloc(44 + frames * 2)
  localAudioWav.copy(data, 0, 0, 44)
  data.writeUInt32LE(data.length - 8, 4)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt32LE(data.length - 44, 40)
  for (let frame = 0; frame < frames; frame++)
    data.writeInt16LE(Math.round(level + 2200 * Math.sin(frame * Math.PI * 2 * 440 / rate)), 44 + frame * 2)
  return data
}

const transitionWavs = {
  a: transitionWav(48000, 48000 * 6 + 17, 7200),
  c: transitionWav(48000, 48000 * 3 + 51, -6200),
  d: transitionWav(44100, 44100 * 7 + 29, 8400),
}

// 用确定的 PCM 和校验位构造标准 FLAC，让 Chromium 验证真实媒体和增益节点。
function replayGainFlac() {
  const rate = 8000
  const blockSize = 256
  const blocks = 320
  const stream = Buffer.alloc(34)
  stream.writeUInt16BE(blockSize, 0)
  stream.writeUInt16BE(blockSize, 2)
  stream.writeBigUInt64BE((BigInt(rate) << 44n) | (15n << 36n) | BigInt(blockSize * blocks), 10)
  const littleEndian = value => Buffer.from([value & 255, value >> 8 & 255, value >> 16 & 255, value >> 24 & 255])
  const text = value => Buffer.concat([littleEndian(Buffer.byteLength(value)), Buffer.from(value)])
  const comment = Buffer.concat([text('Mirai'), littleEndian(2), text('REPLAYGAIN_TRACK_GAIN=-6 dB'), text('REPLAYGAIN_TRACK_PEAK=0.22')])
  const frames = [Buffer.from([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 34]), stream,
    Buffer.from([0x84, comment.length >> 16, comment.length >> 8 & 255, comment.length & 255]), comment]
  const crc = (bytes, bits, polynomial) => {
    let value = 0
    const topBit = 1 << (bits - 1)
    const mask = (1 << bits) - 1
    for (const byte of bytes) {
      value ^= byte << (bits - 8)
      for (let bit = 0; bit < 8; bit++) value = ((value << 1) ^ (value & topBit ? polynomial : 0)) & mask
    }
    return value
  }
  for (let frame = 0; frame < blocks; frame++) {
    const number = frame < 128 ? [frame] : [0xc0 | frame >> 6, 0x80 | frame & 63]
    const header = Buffer.from([0xff, 0xf8, 0x60, 0x08, ...number, blockSize - 1])
    const data = Buffer.alloc(1 + blockSize * 2)
    data[0] = 2
    for (let offset = 0; offset < blockSize; offset++) {
      const sample = frame * blockSize + offset
      data.writeInt16BE(Math.round(7000 * Math.sin(sample * Math.PI * 2 * 440 / rate)), 1 + offset * 2)
    }
    const payload = Buffer.concat([header, Buffer.from([crc(header, 8, 0x07)]), data])
    const end = crc(payload, 16, 0x8005)
    frames.push(payload, Buffer.from([end >> 8, end & 255]))
  }
  return Buffer.concat(frames)
}
let localAudioFlac

// 读取进入与离开响度 GainNode 的真实 Web Audio 样本，分析输出保持静音。
function installReplayGainProbe() {
  const originalSource = AudioContext.prototype.createMediaElementSource
  window.replayGainProbe = null
  AudioContext.prototype.createMediaElementSource = function (element) {
    const source = originalSource.call(this, element)
    const connect = source.connect.bind(source)
    source.connect = (output, ...args) => {
      if (output instanceof GainNode && !window.replayGainProbe) {
        const before = this.createAnalyser()
        const after = this.createAnalyser()
        const mute = this.createGain()
        before.fftSize = after.fftSize = 512
        mute.gain.value = 0
        connect(before)
        output.connect(after)
        before.connect(mute)
        after.connect(mute)
        mute.connect(this.destination)
        const rms = analyzer => {
          const samples = new Float32Array(analyzer.fftSize)
          analyzer.getFloatTimeDomainData(samples)
          return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)
        }
        window.replayGainProbe = { output, ratio: () => rms(before) > 0.01 ? rms(after) / rms(before) : 0 }
      }
      return connect(output, ...args)
    }
    return source
  }
}

// 真实浏览器只使用隔离的本机文件与授权回调，既不接触系统凭据也不提交真实口令。
function installLocalAudioIpc(format = 'wav', transition = false, mode = 'local') {
  const track = { id: 'a'.repeat(32), title: '本机测试 ' + format.toUpperCase(), artist: null, album: null, fileName: 'test.' + format,
    format, bytes: 480044, available: true, status: null }
  if (mode === 'local-collection') Object.assign(track, { artist: '陆夏', album: '风的晴天' })
  const current = () => ({ ...track, available: !sessionStorage.getItem('test-local-moved'),
    fileName: sessionStorage.getItem('test-local-relocated') ? 'relocated.wav' : track.fileName })
  // 用本机色块模拟原生返回的离线封面，无需访问任何平台图片服务器。
  const art = document.createElement('canvas')
  art.width = art.height = 96
  const frame = art.getContext('2d')
  const paint = frame.createLinearGradient(0, 0, 96, 96)
  paint.addColorStop(0, '#fa926c')
  paint.addColorStop(1, '#6734a6')
  frame.fillStyle = paint
  frame.fillRect(0, 0, 96, 96)
  const preview = { ...track, id: 'b'.repeat(32), title: '试听下载样本', format: 'wav', status: 'preview',
    artist: '测试歌手', album: '本地测试专辑', coverUrl: art.toDataURL('image/jpeg') }
  const second = { ...track, id: 'c'.repeat(32), title: '衔接测试 WAV', fileName: 'second.wav' }
  const fallback = { ...track, id: 'd'.repeat(32), title: '常规播放 WAV', fileName: 'fallback.wav' }
  const localTracks = () => transition ? [current(), second, fallback] : [current()]
  const downloaded = { key: 'test-preview', platform: 'netease', id: '6681', title: preview.title,
    artist: preview.artist, album: preview.album, coverUrl: preview.coverUrl, fileName: 'download.wav', bytes: track.bytes, status: 'preview', quality: null }
  const callbacks = new Map()
  let callbackId = 0
  window.isTauri = true
  const label = mode === 'download-settings' ? 'settings' : 'main'
  window.localAudioIpc = { allowed: mode === 'local', attempts: 0, opens: [], picks: [], localReads: 0, downloads: [], downloadReads: 0, storageOpens: [],
    relocations: [], mediaUpdates: [], emptyDownloads: false, cancelRelocation: true, moveBeforeNextOpen: false,
    qualityReads: [], covers: [] }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { label } },
    transformCallback(callback) {
      callbacks.set(++callbackId, callback)
      return callbackId
    },
    convertFileSrc(ticket, protocol) {
      if (protocol !== 'mirai-local-audio' || !/^[abcd]{32}$/.test(ticket)) throw new Error('无效测试票据')
      return location.origin + '/mirai-test-local-audio/' + ticket
    },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') {
        if (args.event === 'download-access-changed')
          window.localAudioIpc.accessChanged = payload => callbacks.get(args.handler)?.({ payload })
        if (args.event === 'settings-snapshot')
          window.localAudioIpc.publish = () => callbacks.get(args.handler)?.({ payload: {
            settings: { ...JSON.parse(localStorage.getItem('miraiMusic.preferences.v1')).settings, output: '' },
            npOpen: false, track: { cover: '', title: '测试歌曲', artist: '测试歌手' },
          } })
        if ((format === 'flac' || transition) && args.event === 'settings-change') {
          window.localAudioIpc.setNormalize = value => callbacks.get(args.handler)?.({
            payload: { kind: 'setting', key: 'normalize', value },
          })
          window.localAudioIpc.apply = settings => callbacks.get(args.handler)?.({
            payload: { kind: 'apply', settings, npOpen: false },
          })
        }
        return args.handler
      }
      if (command === 'plugin:event|emit_to' && args.event === 'settings-ready') window.localAudioIpc.publish()
      if (command === 'download_access_status') return window.localAudioIpc.allowed
      if (command === 'get_storage_info') return {
        supported: true, cacheDirectory: 'cache', downloadDirectory: 'saved', audioCacheDirectory: 'cache',
        cacheBytes: 0, cacheFiles: 0, downloadBytes: 1024, downloadCount: 1,
      }
      if (command === 'unlock_downloads' || command === 'lock_downloads') {
        if (label !== 'settings') throw new Error('仅允许设置窗口验证')
        const unlocking = command === 'unlock_downloads'
        if (unlocking) {
          window.localAudioIpc.attempts++
          if (args.passphrase !== 'only-for-browser-fixture') throw '口令不正确。'
          await new Promise(resolve => { window.localAudioIpc.finishUnlock = resolve })
        }
        window.localAudioIpc.allowed = unlocking
        window.localAudioIpc.accessChanged(unlocking)
        return null
      }
      if (command === 'list_local_audio_tracks') {
        window.localAudioIpc.localReads++
        return sessionStorage.getItem('test-local-picked') ? localTracks() : []
      }
      if (command === 'update_system_media_session') {
        window.localAudioIpc.mediaUpdates.push(args.playback)
        return null
      }
      if (command === 'pick_local_audio_tracks') {
        window.localAudioIpc.picks.push(args.kind)
        if (args.kind === 'folder') return { tracks: [], skippedCount: 0 }
        sessionStorage.setItem('test-local-picked', 'true')
        return { tracks: localTracks(), skippedCount: 0 }
      }
      if (command === 'relocate_local_audio_track') {
        window.localAudioIpc.relocations.push(args)
        if (args.id !== track.id || current().available) throw new Error('不可重新定位该曲目')
        if (window.localAudioIpc.cancelRelocation) return null
        sessionStorage.removeItem('test-local-moved')
        sessionStorage.setItem('test-local-relocated', 'true')
        return current()
      }
      if (command === 'list_downloads') {
        window.localAudioIpc.downloadReads++
        if (window.localAudioIpc.historyRows) return window.localAudioIpc.historyRows
        if (window.localAudioIpc.legacyCovers) return [downloaded, ...[1, 2].map(i => ({
          ...downloaded, key: 'missing-' + i, id: '912345', title: '旧下载 ' + i, coverUrl: null,
        }))]
        return window.localAudioIpc.emptyDownloads ? [] : [downloaded]
      }
      if (command === 'cache_download_cover') {
        window.localAudioIpc.covers.push(args)
        if (window.localAudioIpc.cacheUnavailable) return null
        return preview.coverUrl
      }
      if (command === 'download_catalog_qualities') {
        const ipc = window.localAudioIpc
        if (!ipc.allowed) throw '未授权'
        ipc.qualityReads.push(args.input)
        if (ipc.qualityCase === 'denied') throw '网易云没有为当前账号开放下载。'
        if (ipc.qualityCase === 'empty') return { qualities: [] }
        if (ipc.qualityCase === 'legacy') return null
        if (ipc.qualityCase === 'delayed') {
          ipc.pendingQuality = Promise.withResolvers()
          return ipc.pendingQuality.promise
        }
        return { qualities: [
          { quality: 'standard', bitrateKbps: 128, sizeBytes: 3696475 },
          { quality: 'higher', bitrateKbps: 192, sizeBytes: 5544690 },
          { quality: 'exhigh', bitrateKbps: 320, sizeBytes: 9241121 },
          { quality: 'lossless', bitrateKbps: 1599, sizeBytes: 46155600 },
        ] }
      }
      if (command === 'open_storage_directory') {
        window.localAudioIpc.storageOpens.push(args.kind)
        return null
      }
      if (command === 'download_catalog_track') {
        if (!window.localAudioIpc.allowed) throw '仅允许已授权的设备下载。'
        const ticket = Promise.withResolvers()
        window.localAudioIpc.downloads.push({
          id: args.taskId, ticket, input: args.input, progress: args.onProgress,
        })
        args.onProgress.onmessage({ receivedBytes: 0, totalBytes: null })
        if (!window.localAudioIpc.deferDownload)
          args.onProgress.onmessage({ receivedBytes: 512, totalBytes: 1024 })
        return ticket.promise
      }
      if (command === 'cancel_catalog_download') {
        const task = window.localAudioIpc.downloads.find(item => item.id === args.taskId)
        task?.ticket.reject('原生下载已取消')
        return !!task
      }
      if (command === 'register_downloaded_local_audio' && args.key === downloaded.key) return preview
      if (command !== 'open_local_audio') return null
      if (args.id !== preview.id && !localTracks().some(item => item.id === args.id)) throw new Error('本机清单没有这份音频')
      window.localAudioIpc.opens.push(args.id)
      if (args.id === track.id && window.localAudioIpc.moveBeforeNextOpen) {
        window.localAudioIpc.moveBeforeNextOpen = false
        sessionStorage.setItem('test-local-moved', 'true')
      }
      if (args.id === track.id && !current().available) return null
      if (args.id === track.id && format === 'flac')
        return { ticket: args.id, replayGain: { gainDb: -6, peak: 0.22 } }
      return args.id
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// 在真实图的输出节点旁路测量波形，记录调度参数而不替换 Web Audio 节点或解码。
function installLocalTransitionProbe() {
  const OriginalContext = window.AudioContext
  const start = AudioBufferSourceNode.prototype.start
  const stop = AudioBufferSourceNode.prototype.stop
  const connect = AudioNode.prototype.connect
  const origins = new WeakMap()
  const outputs = new WeakMap()
  window.AudioContext = class extends OriginalContext {
    constructor(options) { super({ ...options, sampleRate: 48000 }) }
  }
  const sinks = new WeakMap()
  for (const target of [HTMLMediaElement.prototype, window.AudioContext.prototype]) {
    Object.defineProperty(target, 'sinkId', { configurable: true, get() { return sinks.get(this) ?? '' } })
    Object.defineProperty(target, 'setSinkId', { configurable: true, async value(id) { sinks.set(this, id) } })
  }
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [
    { deviceId: 'pcm-speaker', label: 'PCM 测试音箱', kind: 'audiooutput' },
  ] })
  const probe = { starts: [], activeAudio: undefined, rms() {
    const analyser = outputs.get(this.activeAudio)
    if (!analyser) return 0
    const samples = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(samples)
    return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)
  } }
  window.localTransitionProbe = probe
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    const record = { when, offset, duration, voice: Math.sign(this.buffer?.getChannelData(0)[0] ?? 0), stopped: false }
    probe.starts.push(record)
    probe.activeAudio = this.context
    origins.set(this, record)
    return start.call(this, when, offset, duration)
  }
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const record = origins.get(this)
    if (record) record.stopped = true
    return stop.call(this, ...args)
  }
  AudioNode.prototype.connect = function (target, ...args) {
    if (this instanceof GainNode && target === this.context.destination) {
      let analyser = outputs.get(this.context)
      if (!analyser) {
        analyser = this.context.createAnalyser()
        outputs.set(this.context, analyser)
      }
      connect.call(this, analyser)
    }
    return connect.call(this, target, ...args)
  }
}

// 暂缓模拟 Windows 凭据读取，让公开主页先返回，再完成原有账号的启动恢复。
function installPlaybackIpc() {
  const read = Promise.withResolvers()
  window.isTauri = true
  Object.defineProperty(navigator, 'userAgent', { value: 'Windows' })
  window.playbackIpc = { resume: read.resolve, writes: 0 }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback() { return 1 },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') return args.handler
      if (command === 'read_playback_credential') {
        await read.promise
        return { userId: '801', token: 'P'.repeat(43) }
      }
      if (command === 'write_playback_credential') window.playbackIpc.writes++
      return null
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// 模拟已启动的原生酷狗服务，仅对测试账号和指定云歌单提供有快照的真实 IPC 形状。
function installKugouPlaylistIpc() {
  const reference = 'kugou:cloudlist:404:0:11'
  const edition = 'standard'
  const trackSnapshot = 'kugou-cloudlist-v3-' + 'a'.repeat(32)
  const account = { uid: '404', edition, name: '酷狗测试账号', canAddFavorites: true }
  window.kugouPlaylistIpc = { calls: [], changed: false }
  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback() { return 1 },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') return args.handler
      if (command === 'tuneweave_account') return args.platform === 'kugou' ? account : null
      if (command === 'tuneweave_favorites') return { items: [], nextOffset: null, snapshotId: null }
      if (!command.startsWith('tuneweave_kugou_account_playlist')) return null
      if (args.uid !== account.uid || args.edition !== edition) throw new Error('当前账号不匹配')
      window.kugouPlaylistIpc.calls.push([command, args])
      if (command === 'tuneweave_kugou_account_playlists')
        return { uid: account.uid, edition, total: 1, nextOffset: null, snapshotId: '42',
          items: [{ reference, kind: 'created', title: '原生账号歌单样本', trackCount: 61, coverUrl: null }] }
      if (args.reference !== reference || args.offset > 0 && args.snapshotId !== trackSnapshot)
        throw new Error('原生歌单版本不匹配')
      const end = Math.min(61, args.offset + args.limit)
      const tracks = Array.from({ length: end - args.offset }, (_, index) => {
        const position = args.offset + index
        const id = (position + 1).toString(16).padStart(32, '0')
        return { platform: 'kugou', id, title: '账号歌曲 ' + position, artists: ['原生曲库'],
          kugouAlbumAudioId: String(101 + position), album: null, durationMs: 10000, coverUrl: null,
          sourceUrl: 'https://www.kugou.com/song/#hash=' + id }
      })
      return { uid: account.uid, edition, reference, tracks, total: 61, nextOffset: end < 61 ? end : null,
        snapshotId: args.offset && window.kugouPlaylistIpc.changed ? trackSnapshot + 'new' : trackSnapshot }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// 只模拟桌面进程 IPC；头像菜单测试可预置已登录会话，不发真实短信或连接认证接口。
function installCatalogAccountIpc(qrImage, preloadAccounts = false) {
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='
  const identities = { qq: { uid: '901', name: 'QQ 样本' }, bilibili: { uid: '902', name: 'B 站样本' },
    soda: { uid: '903', name: '汽水样本' }, migu: { uid: '904', name: '咪咕样本' } }
  const sessions = new Map(preloadAccounts ? Object.entries({ ...identities,
    kugou: { uid: '802', name: '酷狗收藏账号', edition: 'standard', canAddFavorites: true },
    kuwo: { uid: '804', name: '酷我收藏账号', canAddFavorites: true },
  }) : [])
  const active = new Map()
  const deferred = new Map()
  window.catalogAccountIpc = { calls: [], delayBilibili: true, delayed: false, delayBilibiliBegin: false,
    waitingForBilibiliBegin: false, failNextBilibiliBegin: false, holdQQPoll: true, expireNextSodaPoll: false,
    legacyBegins: [], legacyCancels: [],
    release() { for (const done of deferred.values()) done() } }
  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback() { return 1 },
    // 第一次退出酷狗时暂挂并模拟失败，以便检查重复点击和失败重试。
    async invoke(command, args) {
      if (command === 'plugin:event|listen') return args.handler
      if (command === 'tuneweave_account') return sessions.get(args.platform) ?? null
      if (command === 'tuneweave_favorites') return { items: [], nextOffset: null, snapshotId: null }
      if (command === 'tuneweave_logout') {
        const { calls } = window.catalogAccountIpc
        const fail = args.platform === 'kugou' && !calls.some(call => call.command === command)
        calls.push({ command, platform: args.platform })
        if (fail) {
          await new Promise(resolve => deferred.set('logout', resolve))
          deferred.delete('logout')
          throw new Error('模拟退出失败')
        }
        sessions.delete(args.platform)
        return
      }
      if (command === 'tuneweave_begin_login') {
        const starts = window.catalogAccountIpc.legacyBegins
        const transactionId = `legacy-mock-${starts.length + 1}`
        starts.push({ ...args, transactionId })
        return args.platform === 'kugou' ? { transactionId, qrUrl: 'mirai-test:kugou-' + args.edition, expiresIn: 60 }
          : { transactionId, expiresIn: 60 }
      }
      if (command === 'tuneweave_cancel_login') { window.catalogAccountIpc.legacyCancels.push(args); return }
      if (command === 'tuneweave_finish_login') return { status: 'waiting' }
      if (!command.startsWith('tuneweave_catalog_')) return null
      const { platform, flowId, mode, action, phone, code, answer } = args
      window.catalogAccountIpc.calls.push({ command, platform, flowId, mode, action, phone, code, answer })
      const identity = identities[platform]
      if (!identity) throw new Error('平台错误')
      if (command === 'tuneweave_catalog_account') return sessions.get(platform) ?? null
      if (command === 'tuneweave_catalog_logout') { sessions.delete(platform); active.delete(platform); return }
      if (command === 'tuneweave_catalog_cancel_login') {
        if (active.get(platform) === flowId) active.delete(platform)
        return
      }
      const expiresAt = new Date(Date.now() + 70_000).toISOString()
      if (command === 'tuneweave_catalog_begin_login') {
        if (!flowId) throw new Error('缺少事务标识')
        const fixture = window.catalogAccountIpc
        if (platform === 'bilibili' && fixture.failNextBilibiliBegin) {
          fixture.failNextBilibiliBegin = false
          throw new Error('测试二维码暂不可用。')
        }
        active.set(platform, flowId)
        if (platform === 'bilibili' && fixture.delayBilibiliBegin) {
          fixture.waitingForBilibiliBegin = true
          await new Promise(resolve => deferred.set(flowId, resolve))
          deferred.delete(flowId)
          fixture.waitingForBilibiliBegin = false
        }
        return platform === 'migu' ? { status: 'image', image, imagePrompt: 'arithmetic', expiresAt }
          : { status: 'waiting', qrImage, expiresAt }
      }
      if (command !== 'tuneweave_catalog_advance_login' || active.get(platform) !== flowId) throw new Error('事务已结束')
      if (platform === 'soda' && action === 'poll' && window.catalogAccountIpc.expireNextSodaPoll) {
        window.catalogAccountIpc.expireNextSodaPoll = false
        return { status: 'expired' }
      }
      if (platform === 'migu' && action === 'submit_image') {
        if (answer !== '9') throw new Error('图形验证码不正确，请重试。')
        return { status: 'sms_code', expiresAt }
      }
      if (platform === 'migu' && action === 'refresh_image') return { status: 'image', image, imagePrompt: 'arithmetic', expiresAt }
      if (platform === 'soda' && (action === 'poll' || action === 'send_sms'))
        return { status: 'qr_sms', smsOptions: ['sms'], maskedPhone: '138****0000', expiresAt }
      if ((platform === 'bilibili' && window.catalogAccountIpc.delayBilibili) ||
        (platform === 'qq' && window.catalogAccountIpc.holdQQPoll)) {
        if (platform === 'bilibili') window.catalogAccountIpc.delayed = true
        await new Promise(resolve => deferred.set(flowId, resolve))
        deferred.delete(flowId)
      }
      if (active.get(platform) === flowId) {
        sessions.set(platform, identity)
        active.delete(platform)
      }
      return { status: 'confirmed', account: identity }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// Chromium 的调试管道用 NUL 分隔消息，超时时告知正在运行的命令。
function send(method, params = {}, sessionId) {
  if (launchError) throw launchError
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(method + ' 超时')), 35000)
    pending.set(id, ({ error, result }) => {
      clearTimeout(timeout)
      pending.delete(id)
      if (error) reject(Error(error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
}


// 使用独立浏览器上下文，通过应用存储入口载入测试数据，拦截测试头像以免访问真实图床。
async function open(width, height, theme, profiles, imports = [playlist('kuwo', '660', '本地导入样本')], native = '', accountAuth = configuredAccountAuth, sharedContext) {
  const browserContextId = sharedContext ?? (await send('Target.createBrowserContext')).browserContextId
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  interceptors.set(sessionId, async ({ requestId, request }) => {
    try {
      const cover = request.url.startsWith(origin + '/') && testCovers.get(request.url.slice(origin.length))
      if (cover) {
        await call('Fetch.fulfillRequest', { requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: cover })
        return
      }
      if (request.url.endsWith(kugouTestAvatar)) {
        await call('Fetch.fulfillRequest', { requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/gif' }],
          body: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' })
        return
      }
      if (request.url.includes('/mirai-test-local-audio/')) {
        const flac = native.startsWith('local-replaygain') && request.url.endsWith('/' + 'a'.repeat(32))
        const first = request.url.split('/').at(-1)?.[0]
        const payload = flac ? (localAudioFlac ??= replayGainFlac())
          : (native === 'local-transition' && transitionWavs[first]) || localAudioWav
        const range = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'range')?.[1]
        const span = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
        const start = span ? Number(span[1]) : 0
        const end = span?.[2] ? Math.min(Number(span[2]), payload.length - 1) : payload.length - 1
        const bytes = payload.subarray(start, end + 1)
        await call('Fetch.fulfillRequest', { requestId, responseCode: span ? 206 : 200,
          responseHeaders: [
            { name: 'Content-Type', value: flac ? 'audio/flac' : 'audio/wav' }, { name: 'Accept-Ranges', value: 'bytes' },
            { name: 'Content-Length', value: String(bytes.length) },
            ...(span ? [{ name: 'Content-Range', value: `bytes ${start}-${end}/${payload.length}` }] : []),
          ],
          body: bytes.toString('base64') })
        return
      }
      const [responseCode, body] = await mockPlatform(request.method, new URL(request.url), request.headers, request.postData, accountAuth)
      // 用浏览器的连接失败模拟 Axios 没有收到响应，保留真实的 HTTP 错误处理分支。
      if (responseCode === 0) {
        await call('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' })
        return
      }
      await call('Fetch.fulfillRequest', {
        requestId, responseCode,
        responseHeaders: Object.entries({ 'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'accept, authorization, content-type', 'content-type': 'application/json' })
          .map(([name, value]) => ({ name, value })),
        body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)).toString('base64'),
      })
    } catch (error) {
      // Axios 取消旧请求后，Chromium 允许已拦截的请求失效。
      if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message))
        errors.push(error.message)
    }
  })
  await call('Fetch.enable', { patterns: [
    ...[...testCovers.keys()].map(path => ({ urlPattern: origin + path })),
    { urlPattern: '*/api/v1/*' }, { urlPattern: '*/mirai-test-local-audio/*' }, { urlPattern: '*:' + kugouTestAvatar },
  ] })
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Page.bringToFront')
  // 同一浏览上下文缩放时保留路由和筛选状态。
  function resize(width, height) {
    return call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  }
  await resize(width, height)
  // 从浏览器模拟系统减少动态效果，应用中的动效开关继续使用已保存值。
  function reduceMotion(value = true) {
    return call('Emulation.setEmulatedMedia', { features: value ? [{ name: 'prefers-reduced-motion', value: 'reduce' }] : [] })
  }
  const setup = {
    'miraiMusic.preferences.v1': { version: 1, settings: { glassStyle: theme, interfaceTheme: 'magazine', autoUpdate: false, weather: false, normalize: native === 'local-replaygain',
      ...(native === 'local-transition' ? { gapless: true, crossfadeOn: true, crossfade: 1 } : {}) } },
    'miraiMusic.publicPlatformProfiles.v1': profiles,
    'miraiMusic.publicPlaylists.v1': imports,
  }
  const source = "if (location.hostname === '127.0.0.1') { for (const [name, data] of Object.entries(" +
    JSON.stringify(setup) + ")) if (!localStorage.getItem(name)) localStorage.setItem(name, JSON.stringify(data)); }"
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: source + (native.startsWith('local-replaygain')
      ? `\n(${installLocalAudioIpc})('flac');\n(${installReplayGainProbe})()`
      : native === 'local-transition' ? `\n(${installLocalAudioIpc})('wav', true);\n(${installLocalTransitionProbe})()`
        : (native.startsWith('download-') || native === 'local-collection') ? `\n(${installLocalAudioIpc})('wav', false, ${JSON.stringify(native)})`
        : native === 'catalog-accounts' || native === 'account-menu'
          ? `\n(${installCatalogAccountIpc})(${JSON.stringify(testQrCode)}, ${native === 'account-menu'})`
          : native === 'playback' ? `\n(${installPlaybackIpc})()`
            : native ? '\n(' + (native === 'local' ? installLocalAudioIpc : installKugouPlaylistIpc).toString() + ')()' : ''),
  })
  // 同一会话切换到指定应用路由，保留当前曲库与播放队列。
  function navigate(path) {
    return call('Page.navigate', { url: origin + '/#' + path })
  }
  await navigate(native === 'download-settings' ? '/settings' : '/')

  // 页面断言使用已挂载的真实应用，测试点击通过浏览器输入协议派发。
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  async function wait(label, expression) {
    for (const end = Date.now() + 25000; Date.now() < end;) {
      try {
        if (await evaluate(expression)) return
      } catch (error) {
        if (!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) throw error
      }
      await delay(50)
    }
    throw Error(label + '：' + await evaluate('location.hash + " / " + document.body.innerText.slice(-950)') + '\n' + errors.join('\n'))
  }
  // 等目标在滚动后的可见位置稳定，再用同一命中点发送鼠标事件。
  async function pointAt(expression, block = 'center') {
    await wait('等待控件', '!!(' + expression + ')')
    await evaluate('(' + expression + ').scrollIntoView({ block: ' + JSON.stringify(block) + ', inline: "nearest", behavior: "instant" })')
    const inspectPoint = '(() => { const element = ' + expression + '; if (!element) return {};' +
      'const rect = element.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;' +
      'const hit = document.elementFromPoint(x, y); return { x, y, ready: element.contains(hit), ' +
      'hit: hit?.outerHTML.slice(0, 150), target: element.textContent.trim() }; })()'
    let previous
    let point
    let ready = false
    // 首屏横幅会随滚动收起，连续两次命中同一坐标后才发送鼠标事件。
    for (const end = Date.now() + 3500; Date.now() < end;) {
      point = await evaluate(inspectPoint)
      ready = point.ready && previous?.ready &&
        Math.abs(previous.x - point.x) < 0.5 && Math.abs(previous.y - point.y) < 0.5
      if (ready) break
      previous = point
      if (!point.ready)
        await evaluate('(' + expression + ')?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })')
      await delay(65)
    }
    assert.ok(ready, '指针无法命中控件：' + JSON.stringify(point))
    return { x: point.x, y: point.y }
  }
  // 通过真实指针触发浏览器悬停规则，不改动被测元素状态。
  async function hover(expression, block) {
    await call('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await pointAt(expression, block) })
  }
  // 在命中位置派发完整左右键事件，右键菜单走真实浏览器输入。
  async function click(expression, mouseButton = 'left') {
    const button = { ...await pointAt(expression), button: mouseButton, clickCount: 1 }
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...button })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button })
  }
  async function search(query) {
    await evaluate('{ const input = document.querySelector(\'[aria-label="筛选歌单"]\');' +
      'input.focus(); input.value = ' + JSON.stringify(query) + '; input.dispatchEvent(new InputEvent("input", { bubbles: true })); }')
  }

  // 用真实键盘事件验证默认按钮、Shift+F10 和菜单焦点，不直接修改页面选择。
  async function key(name, { shift = false } = {}) {
    const keyCode = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, F10: 121 }[name]
    const event = { key: name, code: name, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode, modifiers: shift ? 8 : 0 }
    const character = name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}
    await call('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...character })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
  }

  // 截图前等当前可见歌单有实际封面，避免截到占位图或进入过渡。
  async function screenshot(name, coversReady = cards + '.some(card => card.querySelector("img")?.naturalWidth > 0)') {
    await wait('等待歌单封面', coversReady)
    await delay(240)
    const { data } = await call('Page.captureScreenshot', { fromSurface: true })
    await writeFile(resolve(outputDir, `library-playlists-${name}.png`), Buffer.from(data, 'base64'))
  }
  // CDP 接受 reload 时旧页面可能仍然存在，等新文档开始加载后再点控件。
  async function reload() {
    const timeOrigin = await evaluate('performance.timeOrigin')
    await call('Page.reload')
    await wait('等待重新加载后的文档', `performance.timeOrigin !== ${timeOrigin} && document.readyState !== 'loading'`)
  }
  // 后台标签会暂停动画帧，交互检查前先将该页切到前台。
  function activate() {
    return call('Page.bringToFront')
  }
  return { browserContextId, activate, evaluate, wait, hover, click, search, key, screenshot, resize, reduceMotion, navigate, reload }
}

const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
// 过滤离场中的旧菜单，快速重开时只操作当前歌单。
const playlistAction = action => select(`.context-menu:not(.context-menu-leave-active) [data-action="${action}-playlist"]`)
// 在每个测试页面保留模块请求，避免调试协议等待期间动态导入被回收。
const loadPlaybackSession = `(window.miraiTestSessionModule ??= import(performance.getEntriesByType('resource')
  .find(({ name }) => new URL(name).pathname.endsWith('/src/services/player/playback-session.ts'))?.name
  ?? '/src/services/player/playback-session.ts'))`
const control = (label, scope = 'document') => '[...((' + scope + ')?.querySelectorAll("button, a") ?? [])].find(element => ' +
  '(element.getAttribute("aria-label") || element.textContent).trim() === ' + JSON.stringify(label) + ')'
const connectionPanel = select('[data-panel="connect"]')
const platformCards = '[...document.querySelectorAll(\'[data-panel="connect"] [data-plat-card]\')]'
const platformOptions = id => select(`[data-platform-options="${id}"]`)
const platformConnectionDialog = select('#platform-connection-dialog[open]:not([data-closing])')
const platformOptionsToggle = select('#platform-connection-dialog [data-platform-options-toggle]')
const connectionMode = mode => select(`#platform-connection-dialog [data-platform-connection-mode] button[data-slide-value="${mode}"]`)
const qqLoginMode = mode => select(`#platform-connection-dialog [data-catalog-methods] button[data-slide-value="${mode}"]`)
const kugouEdition = edition => select(`#platform-connection-dialog [data-kugou-editions] button[data-slide-value="${edition}"]`)
const qrStatus = select('#platform-connection-dialog [data-platform-qr-status]')
const noQrActionButtons = `!Array.from(${platformConnectionDialog}?.querySelectorAll('button') ?? []).some(button =>
  button.getClientRects().length && /(?:生成|获取|刷新|重新生成|重新获取|重试).*二维码|^停止验证$|^取消扫码$|^重新扫码$/.test(button.textContent.replace(/\\s+/g, '')))`
const sidebarAccountCount = select('[data-nav="connect"] .count')
const platformAccountCount = `([...${connectionPanel}.querySelectorAll('.platform-stats dt')]
  .find(label => label.textContent.trim() === '已关联账号')?.nextElementSibling?.textContent.replace(/\\s/g, ''))`
const panel = select('[data-panel="playlists"]')
const platformButton = value => select('[aria-label="歌单平台"] [data-slide-value="' + value + '"]')
const homeCards = '[...document.querySelectorAll("#home-recommend-albums [data-card-key]")].map(card => card.dataset.cardKey)'
const cards = '[...document.querySelectorAll(\'[data-panel="playlists"] [aria-label="歌单列表"] .playlist-card\')]'
const hasCard = title => cards + '.some(card => card.textContent.includes(' + JSON.stringify(title) + '))'
const card = title => cards + '.find(card => card.textContent.includes(' + JSON.stringify(title) + '))'
const hasPlaylist = (platform, index = 0) => `!!${select(`[data-panel="playlists"] [data-library-playlist="${popularIds[platform][index]}"]`)}`
const more = select('button[data-card-key="more-playlists"]')
const categoryTrigger = select('[data-panel="playlists"] button[aria-label^="歌单分类"]')
const orderTrigger = select('[data-panel="playlists"] button[aria-label^="歌单排序"]')
const popup = select('[role="listbox"]:not([inert])')
const option = value => select(`[role="listbox"]:not([inert]) [data-choice="${value}"]`)
const reset = control('重置筛选', panel)
const noOverflow = panel + '.scrollWidth <= ' + panel + '.clientWidth + 1'
const list = select('[data-panel="playlists"] [aria-label="歌单列表"]')
// 用列表下沿和播放栏上沿测量实际可见的分页空间，避免漏掉父容器的底部留白。
const playlistPagerCentered = `(() => {
  const pager = ${panel}?.querySelector('.playlist-pagination nav')
  if (!pager) return false
  const box = pager.getBoundingClientRect()
  const region = ${list}.getBoundingClientRect()
  const bottom = document.querySelector('.win-bottom').getBoundingClientRect().top
  const above = box.top - region.bottom
  const below = bottom - box.bottom
  return Math.abs(box.left + box.right - region.left - region.right) <= 2 &&
    Math.abs(above - below) <= 1 && below >= 8 && below <= 16
})()`
const home = select('[data-nav="home"]')
const dailyTile = select('.home-content .recommend-section-featured')
const dailyTitle = select('.home-topbar #home-banner-title')
const dailyDetail = select('.main:not(.compact) [data-open-daily], .main.compact [data-banner-mini-open]')
const dailyPreview = select('.magazine-deck button.daily-row')
const radar = select('.home-content .radar-tile')
const heartbeatTile = select('.home-content .heartbeat-tile')
const chartTile = select('.home-content .chart-tile')
const homeCardsAreUnique = `document.querySelectorAll('.home-content .radar-tile').length === 1 &&
  document.querySelectorAll('.home-content .heartbeat-tile').length === 1 &&
  !document.querySelector('[data-netease-shortcuts], [data-netease-radar]')`
const recommendationRail = select('[data-netease-recommended-rail]')
const recommendationPrevious = control('上一页推荐')
const recommendationNext = control('下一页推荐')
const recommendationSingleRow = `(() => {
  const rail = ${recommendationRail}
  if (!rail) return false
  const cards = [...rail.querySelectorAll('[data-card-key]')].map(card => card.getBoundingClientRect())
  return cards.length === ${popularIds.netease.length} &&
    cards.every((card, index) => Math.abs(card.top - cards[0].top) <= 1 &&
      (index === 0 || card.left > cards[index - 1].left)) &&
    rail.scrollWidth > rail.clientWidth + 4 && rail.getBoundingClientRect().right <= innerWidth + 1 &&
    document.documentElement.scrollWidth <= innerWidth + 1
})()`
const recommendationAtStart = `${recommendationRail}?.scrollLeft <= 4 &&
  ${recommendationPrevious}?.getAttribute('aria-disabled') === 'true' &&
  ${recommendationNext}?.getAttribute('aria-disabled') === 'false'`
const recommendationAtEnd = `(() => {
  const rail = ${recommendationRail}
  if (!rail) return false
  const viewport = rail.getBoundingClientRect()
  const last = rail.lastElementChild.getBoundingClientRect()
  return rail.scrollWidth - rail.clientWidth - rail.scrollLeft <= 4 && last.right <= viewport.right + 1 &&
    ${recommendationPrevious}?.getAttribute('aria-disabled') === 'false' &&
    ${recommendationNext}?.getAttribute('aria-disabled') === 'true'
})()`
const homeCoversReady = `!!${recommendationRail} && [...${recommendationRail}.querySelectorAll('img')].some(image => image.naturalWidth > 0)`
const loginDialog = select('dialog[open]')

// 核对宽窗主题卡片上下对齐，以及窄窗顺序和间距。
function homeLayout(wide) {
  return `(() => {
    const cards = [${dailyTile}, ${chartTile}, ${heartbeatTile}, ${radar}]
    if (!cards.every(Boolean)) return false
    const boxes = cards.map(card => card.getBoundingClientRect())
    const [daily, chart, heart, radar] = boxes
    if (!cards.every((_, index) => index === 0 ||
        (cards[index - 1].compareDocumentPosition(cards[index]) & Node.DOCUMENT_POSITION_FOLLOWING))) return false
    if (![heart, radar].every(card => card.height >= 145 && card.height <= 195)) return false
    const equal = (left, right) => Math.abs(left - right) <= 1
    const next = (previous, current) => current.top >= previous.bottom + 15 &&
      equal(current.left, previous.left) && equal(current.right, previous.right)
    const themeContent = [
      [cards[2], heart, '.hb-text b', '.hb-action'],
      [cards[3], radar, '.radar-text b', '.radar-action'],
    ].map(([card, bounds, heading, action]) => ({
      bounds,
      title: card.querySelector(heading)?.getBoundingClientRect(),
      button: card.querySelector(action)?.getBoundingClientRect(),
    }))
    const themeCardContentFits = themeContent.every(({ bounds, title, button }) =>
      title?.height > 0 && button?.height > 0 && title.bottom <= button.top + 1 &&
        [title, button].every(item => item.left >= bounds.left - 1 && item.right <= bounds.right + 1 &&
          item.top >= bounds.top - 1 && item.bottom <= bounds.bottom + 1))
    if (!themeCardContentFits) return false
    if (!${wide}) return boxes.slice(1).every((card, index) => next(boxes[index], card))
    const [heartContent, radarContent] = themeContent
    const aligned = (left, right) => equal(left.top, right.top) && equal(left.bottom, right.bottom)
    return equal(daily.top, chart.top) && chart.left >= daily.right + 20 &&
      aligned(heart, radar) && equal(heart.width,radar.width) && aligned(heartContent.title, radarContent.title) &&
      aligned(heartContent.button, radarContent.button) &&
      equal(daily.left,heart.left) && equal(chart.right,radar.right) && heart.top>=daily.bottom+20
  })()`
}

// 心动模式从实际播放器队列读取曲目序列，验证红心种子和去重。
const queueMatches = expected => `(async () => {
  const { usePlayerStore } = await import('/src/stores/player.ts')
  const { state, tracks } = usePlayerStore()
  const ids = state.queue?.map(index => tracks[index]?.catalog?.id)
  return JSON.stringify(ids) === ${JSON.stringify(JSON.stringify(expected))}
})()`

// 核对侧栏与首页移除的入口，并检查旧地址通过通用路由回到首页。
async function checkSidebar(view) {
  const activeHome = select('.sidebar [data-nav="home"].on')
  const removed = select('[data-nav="radio"], [data-nav="podcasts"], [data-nav="stats"], [data-nav="mood"], .radio-tile, [data-radio-quick]')
  await view.wait('首页和侧栏已加载', '!!' + activeHome)
  assert.equal(await view.evaluate('!!' + removed), false)
  for (const path of ['/stats', '/mood', '/radio', '/podcasts', '/podcasts/411']) {
    await view.navigate(path)
    await view.wait('已移除的旧地址返回首页 ' + path, `location.hash === '#/' && !!${activeHome} && !${removed}`)
  }
  assert.equal(requests.some(request => request.api === 'podcasts'), false)
}

// 在同一个隔离浏览器中复查本机详情播放和搜索栏窄窗切换。
async function checkPageControls() {
  const view = await open(1280, 780, 'frosted', {}, [], 'local-collection')
  await view.wait('本机曲库核验完成', '!!window.localAudioIpc && window.localAudioIpc.localReads === 1')
  await view.evaluate("location.hash = '/upload'")
  await view.click(select('[data-native-local-pick]'))
  await view.wait('已导入本机音频', '!!(' + control('播放《本机测试 WAV》') + ')')
  for (const page of ['artists', 'albums']) {
    await view.evaluate('location.hash = ' + JSON.stringify('/' + page))
    await view.click(select('[data-position="0"]'))
    const play = select('main .pl-head .banner-play')
    await view.wait('详情有歌曲时允许播放全部', `!!${play} && !${play}.disabled && document.querySelectorAll('main .track-table-row').length === 1`)
    await view.click(play)
    await view.wait('本机曲目可解码播放', "document.querySelector('audio[src]')?.currentTime > 0.05 && !document.querySelector('audio[src]').paused")
    await view.click(select('.win-bottom [data-play]'))
    await view.wait('暂停后切换到下一处入口', "document.querySelector('audio')?.paused")
  }
  await view.evaluate("location.hash = '/search'")
  for (const width of [1360, 900, 620, 410]) {
    await view.resize(width, 720)
    await view.wait('平台与类型一行内可见 ' + width, `(() => {
      const el = document.querySelector('[data-search-toolbar]')
      return el && el.clientHeight <= 40 && el.scrollWidth <= el.clientWidth + 1 &&
        document.querySelectorAll('form[role=search]').length === 1 && !!document.querySelector('[data-top-search][data-search-input]')
    })()`)
  }
  console.log('本机详情播放、单行搜索与窄窗检查通过')
}

// 用同一导入曲库验证随机重温的表头、空态、播放菜单以及真实队列排序。
async function checkSongTables() {
  const smart = '[data-panel="smart"] .smart-card'
  const smartToggle = select(smart + ' .smart-tog')
  const smartPlay = control('播放全部', select(smart))
  const smartRows = `[...document.querySelectorAll('${smart} [data-vue-tracklist] .trow')]`
  const rowTitles = rows => `${rows}.map(row => row.querySelector('.track-row-play b').textContent.trim())`
  const tableHead = scope => `[...document.querySelectorAll('${scope} .table-head span')].map(cell => cell.textContent.trim()).filter(Boolean)`
  const expectedHead = ['#', '标题', '专辑', '时长']
  const menuNext = select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]')
  // 比较同一行在时长、更多按钮和键盘焦点处的绘制与列宽。
  async function checkRowSurface(view) {
    const inner = `(${smartRows}[1])`
    const surface = `${inner}.closest('.track-table-row')`
    const more = `${surface}.querySelector('.context-trigger')`
    const duration = `${inner}.querySelector('.dur')`
    const noFill = 'rgba(0, 0, 0, 0)'
    const fill = `getComputedStyle(${surface}).backgroundColor`
    const geometry = `(() => {
      const row = ${surface}.getBoundingClientRect()
      const action = ${more}.getBoundingClientRect()
      const time = ${duration}.getBoundingClientRect()
      return { rowWidth: row.width, rowHeight: row.height, timeRight: time.right, actionRight: action.right,
        containsAction: action.right <= row.right && action.top >= row.top && action.bottom <= row.bottom }
    })()`
    await view.hover(duration)
    await view.wait('时长所在行显示完整悬停底色', `${fill} !== '${noFill}' && !${surface}.getAnimations().length`)
    const baseFill = await view.evaluate(fill)
    const before = await view.evaluate(geometry)
    assert.equal(before.containsAction, true)
    assert.equal(await view.evaluate(`getComputedStyle(${inner}).backgroundColor`), noFill)
    await view.hover(more)
    await view.wait('更多按钮悬停时仍保留同一行底色', `${more}.matches(':hover') && ${fill} === '${baseFill}'`)
    assert.deepEqual(await view.evaluate(geometry), before)
    await view.hover(smartToggle)
    await view.evaluate(`([...${surface}.querySelectorAll('button:enabled, a[href]')].filter(element =>
      element.getClientRects().length).at(-2)).focus()`)
    await view.key('Tab')
    await view.wait('更多按钮的键盘焦点高亮整行', `${more}.matches(':focus-visible') &&
      getComputedStyle(${surface}).outlineStyle === 'solid' && ${fill} !== '${noFill}'`)
    await view.key('Enter')
    await view.wait('更多菜单打开时行底色保留', `${more}.getAttribute('aria-expanded') === 'true' &&
      ${fill} !== '${noFill}' && !!${menuNext}`)
    assert.equal(await view.evaluate(`!!${select('.context-menu [data-action="radio"]')}`), false)
    await view.key('Escape')
    await view.wait('关闭更多菜单后焦点回到该行', `${more}.getAttribute('aria-expanded') === 'false' && document.activeElement === ${more}`)
  }
  // 取源夹具不提供音频，只模拟 Pinia 播放信号，检查真实封面、声波与列宽。
  async function checkPlaybackSignal(view, theme, narrow, reduced) {
    const current = `${smartRows}.find(element => element.classList.contains('on'))`
    await view.wait('当前行有三根声波', `${current}?.querySelectorAll('.bars i').length === 3`)
    await view.hover(`${smartRows}[1].querySelector('.dur')`)
    await view.evaluate(`(async () => {
      const { usePlayerStore } = await import('/src/stores/player.ts')
      const { state } = usePlayerStore()
      const row = ${current}
      window.signalProbe = { state, playing: state.playing, cover: row.querySelector('.tt > img'),
        height: row.offsetHeight, right: row.querySelector('.dur').getBoundingClientRect().right }
      state.playing = true
      document.querySelector('.win').classList.add('playing')
    })()`)
    try {
      await delay(240)
      const result = await view.evaluate(`(() => {
        const row = ${current}
        const signal = row.querySelector('.bars')
        const probe = window.signalProbe
        const bar = signal.getBoundingClientRect()
        const cover = probe.cover.getBoundingClientRect()
        const head = document.querySelector('${smart} .table-head span:last-child')
        const surface = getComputedStyle(row.parentElement)
        const hover = getComputedStyle(${smartRows}[1].parentElement)
        return {
          keepsCover: probe.cover === row.querySelector('.tt > img') && cover.width === 36,
          stable: probe.height === row.offsetHeight && probe.right === row.querySelector('.dur').getBoundingClientRect().right,
          aligned: !head.offsetWidth || Math.abs(head.getBoundingClientRect().right - probe.right) < 1,
          signalWidth: bar.width, numberHidden: getComputedStyle(row.querySelector('.num')).opacity === '0',
          inCover: bar.x >= cover.x && bar.right <= cover.right,
          animated: getComputedStyle(signal.firstElementChild).animationName !== 'none',
          distinct: surface.backgroundColor !== hover.backgroundColor && surface.boxShadow !== 'none',
          gradient: surface.backgroundImage !== 'none',
        }
      })()`)
      assert.deepEqual(result, { keepsCover: true, stable: true, aligned: true, signalWidth: 14, numberHidden: true,
        inCover: narrow, animated: !reduced, distinct: true, gradient: theme === 'liquid' })
      if (process.env.MIRAI_CAPTURE_SIGNALS === '1')
        await view.screenshot('signal-' + theme + (narrow ? '-narrow' : ''), `!!${current}`)
    } finally {
      await view.evaluate(`window.signalProbe.state.playing = window.signalProbe.playing
        document.querySelector('.win').classList.toggle('playing', window.signalProbe.playing)
        delete window.signalProbe`)
    }
    await view.wait('暂停时声波静止且封面可见', `getComputedStyle(${current}.querySelector('.bars i')).animationName === 'none' &&
      !!${current}.querySelector('.tt > img')?.offsetWidth`)
  }
  const empty = await open(1140, 840, 'frosted', {}, [])
  await checkSidebar(empty)
  await empty.navigate('/recent')
  await empty.wait('最近播放保留空态', `${select('[data-panel="recent"].active [data-empty-state]')}?.textContent.includes('还没有播放记录')`)
  await empty.navigate('/smart')
  await empty.wait('无可用歌曲时直接展示导入入口', `${select(smart + ' [data-empty-state]')}?.textContent.includes('暂无可推荐的曲目') && ${smartPlay}?.disabled && !!${select(smart + ' .empty-action')} && !${smartToggle}`)
  assert.equal(await empty.evaluate(`${smartRows}.length`), 0)

  const library = playlist('netease', '72120', '统一列表夹具')
  library.tracks = Array.from({ length: 10 }, (_, index) => ({
    ...library.tracks[0], id: String(721201 + index), title: `表格样本 ${index + 1}`,
    artists: ['表格歌手'], album: '表格专辑',
  }))
  library.total = library.tracks.length
  const frosted = await open(440, 620, 'frosted', {}, [library])
  await frosted.navigate('/smart')
  await frosted.wait('默认预览前四首', `${smartRows}.length === 4 && ${smartToggle}.getAttribute('aria-expanded') === 'false'`)
  await frosted.click(smartToggle)
  await frosted.wait('毛玻璃窄窗显示标准曲目行', `${smartRows}.length === 8`)
  await checkRowSurface(frosted)
  await frosted.click(smartPlay)
  await frosted.wait('窄窗点播结束', `document.querySelector('.win-bottom [data-play]').getAttribute('aria-busy') === 'false'`)
  await checkPlaybackSignal(frosted, 'frosted', true, false)
  await frosted.resize(1040, 760)
  await checkPlaybackSignal(frosted, 'frosted', false, false)
  const member = await open(900, 720, 'liquid', {}, [library])
  await checkSidebar(member)
  await member.reduceMotion()
  await member.navigate('/smart')
  await member.click(smartToggle)
  await member.wait('随机重温用标准曲目行展示八首', `${smartRows}.length === 8`)
  assert.deepEqual(await member.evaluate(tableHead(smart)), expectedHead)
  assert.equal(await member.evaluate(`!${select(smart + ' .srow')}`), true)
  assert.equal(await member.evaluate(`${smartRows}.every(row => row.querySelector('.alb').textContent.trim() === '表格专辑' && row.querySelector('.dur').textContent === '2:44')`), true)
  await checkRowSurface(member)
  const selectedTitles = await member.evaluate(rowTitles(smartRows))
  const selectedIds = selectedTitles.map(title => library.tracks.find(track => track.title === title).id)
  await member.click(smartPlay)
  await member.wait('播放全部沿用随机重温顺序', queueMatches(selectedIds))
  await member.wait('夹具点播请求已结束', `document.querySelector('.win-bottom [data-play]').getAttribute('aria-busy') === 'false'`)
  await checkPlaybackSignal(member, 'liquid', false, true)
  await member.click(control(`《${selectedTitles[2]}》的更多操作`, select(smart)))
  await member.wait('随机重温标准菜单提供下一首播放', `${menuNext}?.textContent.trim() === '下一首播放'`)
  await member.click(menuNext)
  await member.wait('从随机重温菜单调整真实队列顺序', queueMatches([selectedIds[0], selectedIds[2], selectedIds[1], ...selectedIds.slice(3)]))
  // 常规高度下副标题与歌名同排，强制缩短视口后再验证滚动槽与末行可达性。
  for (const view of [frosted, member]) {
    await view.evaluate(`(async () => {
      const { usePlayerStore } = await import('/src/stores/player.ts')
      const { tracks, state } = usePlayerStore()
      tracks.forEach(track => { track.subtitle = '现场版' })
      state.recent = Array.from({ length: 10 }, (_, index) => 9 - index)
    })()`)
    await view.navigate('/recent')
    await view.wait('最近播放的稳定滚动槽与时长列对齐', `(() => {
      const panel = document.querySelector('[data-panel="recent"].active')
      const list = panel?.querySelector('[data-vue-tracklist]')
      if (!list || list.clientHeight <= 0 || list.scrollHeight > list.clientHeight + 1) return false
      const header = panel.querySelector('.table-head')
      const time = list.querySelector('.dur')
      const title = list.querySelector('.track-row-play b')
      const sub = list.querySelector('.track-subtitle')
      return sub && title && sub.getBoundingClientRect().top < title.getBoundingClientRect().bottom &&
        panel.querySelector('[data-clear-recent]')?.textContent.trim() === '清空历史' &&
        list.querySelector('.num')?.textContent === '01' &&
        getComputedStyle(list, '::-webkit-scrollbar').width === '6px' &&
        getComputedStyle(list, '::-webkit-scrollbar-button').display === 'none' &&
        Math.abs(header.lastElementChild.getBoundingClientRect().right - time.getBoundingClientRect().right) < 1
    })()`)
    assert.ok(await view.evaluate(`(() => {
      const list = document.querySelector('[data-panel="recent"] [data-vue-tracklist]')
      list.style.maxHeight = '140px'
      list.scrollTop = list.scrollHeight
      if (!list.scrollTop) return false
      const last = list.querySelector('.track-table-row:last-child [aria-haspopup="menu"]')
      const bounds = list.getBoundingClientRect()
      const button = last.getBoundingClientRect()
      const reachable = button.bottom <= bounds.bottom + 1 && button.right <= bounds.left + list.clientWidth + 1
      list.style.maxHeight = ''
      return reachable
    })()`))
  }
  console.log('通过双材质侧栏与旧地址回退、最近播放、随机重温、曲目菜单及键盘焦点回归')
}


try {
  if (process.env.MIRAI_TEST_ISOLATED === '1' ||
      !await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1500) }).then(response => response.ok, () => false)) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/library-playlists-vite-cache',
      server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await Promise.all([mkdir(resolve('.tmp'), { recursive: true }), mkdir(outputDir, { recursive: true })])
  const profile = await mkdtemp(resolve('.tmp/library-playlists-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--mute-audio', '--no-first-run', '--disable-background-networking',
    '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  exited = once(browser, 'exit').catch(error => { launchError = error })
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const packets = (rest + data).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void interceptors.get(packet.sessionId)?.(packet.params)
      if (packet.method === 'Runtime.exceptionThrown')
        errors.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })

  if (process.argv.includes('--ui-review-only')) {
    await checkPageControls()
    await checkSongTables()
    await checkPlatformConnections()
  } else if (process.argv.includes('--tooltip-only')) await checkTooltips()
  else if (process.argv.includes('--platform-connect-only')) await checkPlatformConnections()
  else if (process.argv.includes('--profile-import-only')) await checkProfileImport()
  else if (process.argv.includes('--about-update-only')) await checkAboutUpdate()
  else if (process.argv.includes('--playlist-metadata-only')) await checkPlaylistMetadata()
  else if (process.argv.includes('--artist-pages-only')) await checkArtistPages()
  else if (process.argv.includes('--playlist-removal-only')) await checkPlaylistRemoval()
  else if (process.argv.includes('--library-multiselect-only')) await checkLibraryMultiSelect()
  else if (process.argv.includes('--fullscreen-header-only') || editorialTest || sodaOnly || neteasePlaybackTest) {
    if (process.argv.includes('--fullscreen-header-only')) await checkFullscreenHeader()
    if (editorialTest || sodaOnly) await checkEditorialStages()
    if (neteasePlaybackTest) await checkNeteasePlayback()
  }
  else if (process.argv.includes('--sidebar-order-only')) await checkSidebarOrder()
  else if (process.argv.includes('--playlist-selection-only')) {
    // 一次启动核对所有独立场景，某个场景失败也继续采集其余窗口的结果。
    const failures = []
    for (const check of [
      checkLibraryMultiSelect, checkFullscreenHeader, checkSidebarOrder,
      checkKugouQrRecovery, checkKugouQrLibrary, checkProfileImport,
      checkPlaylistRemoval, checkPlaylistMetadata, checkSharedPlaylists,
      ...['frosted', 'liquid'].map(theme => () => checkCustomPlaylistControls(theme)),
      checkLocalAudio,
    ]) {
      try {
        await check()
      } catch (error) {
        if (error.message.includes('ERR_CONNECTION_REFUSED')) throw error
        console.error(error)
        failures.push(error.message.split('\n')[0])
      }
    }
    assert.deepEqual(failures, [])
  }
  else if (process.argv.includes('--account-availability-only')) await checkAccountAvailability()
  else if (process.argv.includes('--kugou-qr-only')) {
    await checkKugouQrRecovery()
    await checkKugouQrLibrary()
    await checkAccountAvailability()
    await checkCatalogAccountLogin()
  }
  else if (process.argv.includes('--catalog-accounts-only')) await checkCatalogAccountLogin()
  else if (process.argv.includes('--lyric-intro-only')) await checkLyricIntro()
  else if (process.argv.includes('--romanization-only')) await checkRomanization()
  else if (process.argv.includes('--public-share-only')) await checkPublicShareImport()
  else if (process.argv.includes('--account-library-only')) await checkAccountLibrary()
  else if (process.argv.includes('--account-menu-only')) await checkAvatarLogout()
  else if (process.argv.includes('--content-import-ui-only')) await checkContentImportUi()
  else if (process.argv.includes('--panel-spacing-only')) await checkPanelSpacing()
  else if (process.argv.includes('--download-only')) {
    await checkDownloadAccess()
    await checkDownloadQueue()
    await checkContentImportUi()
  }
  else if (process.argv.includes('--library-playlists-only')) {
    await checkLibraryPlaylists()
    await checkLibraryMultiSelect()
  }
  else if (process.argv.includes('--language-only')) await checkLanguage()
  else if (process.argv.includes('--playback-modes-only')) await checkPlaybackModes()
  else if (process.argv.includes('--browser-local-only')) await checkBrowserLocalAudio()
  else if (process.argv.includes('--custom-playlists-only')) {
    await checkSidebarOrder()
    await checkSharedPlaylists()
    for (const theme of ['frosted', 'liquid']) await checkCustomPlaylistControls(theme)
    await checkLocalAudio()
  } else if (process.argv.includes('--local-only')) await checkLocalAudio()
  else if (process.argv.includes('--local-transition-only')) await checkLocalTransition()
  else if (process.argv.includes('--replay-gain-only')) await checkReplayGain()
  else if (process.argv.includes('--kugou-only')) await checkKugouAccountPlaylists()
  else {
    await checkSongTables()
    if (!process.argv.includes('--song-tables-only')) {
      await checkLibraryPlaylists()
      await checkLibraryMultiSelect()
      await checkFullscreenHeader()
      await checkSidebarOrder()
      await checkKugouAccountPlaylists()
      await checkBrowserLocalAudio()
      await checkPlaybackModes()
      await checkLocalAudio()
      await checkLocalTransition()
      await checkReplayGain()
      await checkContentImportUi()
      await checkDownloadAccess()
      await checkDownloadQueue()
      await checkLanguage()
      await checkTooltips()
      await checkRomanization()
      await checkPlatformConnections()
      await checkProfileImport()
      await checkPlaylistRemoval()
      await checkKugouQrRecovery()
      await checkKugouQrLibrary()
      await checkAccountAvailability()
      await checkAccountLibrary()
      await checkAvatarLogout()
      await checkCatalogAccountLogin()
    }
  }
  assert.deepEqual(errors, [])
} finally {
  slowSearch.resolve()
  delayedFm.resolve()
  delayedPublicShare.resolve()
  if (browser && !browser.killed && browser.exitCode === null && !launchError) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(250)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}

// 混排本机和导入歌单，分别验证键盘与模拟拖放、选中高亮、统一排版和重载恢复。
async function checkSidebarOrder() {
  const capture = process.env.MIRAI_CAPTURE_MULTISELECT === '1'
  const imported = ['傍晚的海风', '夜读时光 · 轻音乐与雨声，适合安静的夜晚'].map((title, index) => {
    const list = playlist('netease', String(94101 + index), title)
    list.coverUrl = origin + '/images/' + covers[index] + '.webp'
    list.tracks[0].coverUrl = origin + '/images/' + covers[index + 2] + '.webp'
    return list
  })
  const [ocean, rain] = imported.map(list => 'netease:' + list.id)
  const rows = "[...document.querySelectorAll('.sidebar .plist-row [data-custom]')]"
  const firstImport = select(`.sidebar [data-custom="${ocean}"]`)
  const importGrip = select(`.sidebar .pl-grip[data-move-id="${ocean}"]`)
  const orderKey = 'miraiMusic.sidebarPlaylistOrder.v1'
  const sources = `['miraiMusic.localPlaylists.v1', 'miraiMusic.publicPlaylists.v1'].map(key => localStorage.getItem(key))`

  for (const theme of ['frosted', 'liquid']) {
    const view = await open(1120, 800, theme, {}, imported)
    if (theme === 'liquid') await view.reduceMotion()
    await view.wait('载入已导入歌单', `!!${firstImport}`)
    const id = await view.evaluate(`(async () => {
      const { usePlayerStore } = await import('/src/stores/player.ts')
      const store = usePlayerStore()
      const { playlist } = await store.createCustomPlaylist([0])
      await store.renameCustomPlaylist(playlist.id, '午后散步')
      return playlist.id
    })()`)
    const local = select(`.sidebar [data-custom="${id}"]`)
    const original = [id, ocean, rain]
    const mixed = [ocean, id, rain]
    // 排序热区贴合封面，鼠标和键盘操作时均不遮盖图片或挤压标题。
    const aligned = `(() => {
      const items = ${rows}
      if (items.length !== 3) return false
      const coverLeft = items[0].querySelector('img').getBoundingClientRect().left
      const titleLeft = items[0].querySelector('span').getBoundingClientRect().left
      return items.every(button => {
        const row = button.closest('.plist-row')
        const grip = row.querySelector('.pl-grip')
        if (!row.draggable || !grip || grip.disabled || grip.dataset.moveId !== button.dataset.custom) return false
        const image = button.querySelector('img')
        const cover = image.getBoundingClientRect()
        const text = button.querySelector('span').getBoundingClientRect()
        const handle = grip.getBoundingClientRect()
        const rect = button.getBoundingClientRect()
        return image.naturalWidth && Math.abs(row.getBoundingClientRect().width - rect.width) < 2 &&
          Math.abs(cover.left - coverLeft) < 1 && Math.abs(text.left - titleLeft) < 1 && text.right <= rect.right + 1 &&
          !grip.querySelector('svg') && getComputedStyle(grip).backgroundColor === 'rgba(0, 0, 0, 0)' &&
          ['left', 'right', 'top', 'bottom'].every(edge => Math.abs(handle[edge] - cover[edge]) < 1)
      })
    })()`
    // 选中项的位置在其他歌单移动时也要同步，不能依赖固定行号。
    const inOrder = ids => `(() => {
      if (${rows}.map(el => el.dataset.custom).join() !== '${ids.join()}' || !${local}?.classList.contains('on')) return false
      const row = ${local}.closest('[data-playlist-anchor]').getBoundingClientRect()
      const pill = document.querySelector('.sidebar [data-collection-pill]')
      const active = pill.getBoundingClientRect()
      return getComputedStyle(pill).opacity === '1' && Math.abs(active.top - row.top) < 1 && Math.abs(active.bottom - row.bottom) < 1
    })()`
    await view.navigate('/playlist?playlist=' + encodeURIComponent(id))
    await view.hover(select('.windows-titlebar .player-brand'))
    const resting = `${inOrder(original)} && ${aligned}`
    await view.wait('默认不占位且自建、导入行封面和文字左对齐', resting)
    if (capture) await view.screenshot('sidebar-order-default-' + theme, resting)
    const before = await view.evaluate(sources)
    await view.hover(firstImport)
    assert.equal(await view.evaluate(`getComputedStyle(${firstImport}).cursor`), 'pointer')
    assert.equal(await view.evaluate(`!!document.querySelector('.app-tooltip[role="tooltip"]')`), false, '可完整展示的歌单不弹同名提示')
    await view.hover(importGrip)
    const hovering = `${aligned} && (() => {
      const grip = ${importGrip}
      return grip.matches(':hover') && getComputedStyle(grip).cursor === 'grab'
    })()`
    await view.wait('悬停封面只显示抓手光标且不挤压标题', hovering)
    if (capture) await view.screenshot('sidebar-order-hover-' + theme, hovering)
    await view.hover(`${rows}[2]`)
    await view.wait('被截断的歌单显示完整名称', `${select('.app-tooltip[role="tooltip"]')}?.textContent.trim() === ${rows}[2].textContent.trim()`)
    await view.hover(select('.windows-titlebar .player-brand'))
    await view.evaluate(`${firstImport}.focus()`)
    await view.key('Tab')
    await view.wait('Tab 聚焦封面时可见焦点框', `${importGrip}.matches(':focus-visible') &&
      getComputedStyle(${importGrip}).outlineStyle === 'solid' && ${aligned}`)
    await view.key('ArrowUp')
    await view.wait('导入歌单上移越过自建歌单并保持焦点', `${inOrder(mixed)} && document.activeElement === ${importGrip}`)
    await view.key('ArrowDown')
    await view.wait('向下跨来源移动后高亮跟随自建歌单', `${inOrder(original)} && document.activeElement === ${importGrip}`)
    // 仅派发标准拖放事件，由实际侧栏处理程序计算插入点与持久化顺序。
    await view.evaluate(`(() => {
      const source = ${local}.closest('.plist-row')
      const target = ${firstImport}.closest('.plist-row')
      const options = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer(),
        clientY: target.getBoundingClientRect().bottom - 2 }
      source.dispatchEvent(new DragEvent('dragstart', options))
      target.dispatchEvent(new DragEvent('dragover', options))
      target.dispatchEvent(new DragEvent('drop', options))
      source.dispatchEvent(new DragEvent('dragend', options))
    })()`)
    await view.wait('拖到导入歌单下半行后保存混排顺序', `${inOrder(mixed)} &&
      JSON.parse(localStorage.getItem('${orderKey}'))?.join() === '${mixed.join()}'`)
    assert.deepEqual(await view.evaluate(sources), before, '只写侧栏顺序，不改曲目和歌单来源')
    await view.reload()
    await view.wait('重载后顺序和高亮仍一致', `${inOrder(mixed)} && ${aligned}`)
    await view.resize(600, 580)
    await view.click(select('[data-compact-playlists] .choice-trigger'))
    await view.wait('窄窗歌单入口沿用相同混排顺序', `[...document.querySelectorAll('.choice-panel:not([inert]) [data-choice]')]
      .map(item => item.dataset.choice).slice(0, 3).join() === '${mixed.join()}'`)
    await view.key('Escape')
  }
  console.log('通过双材质侧栏封面抓手、统一对齐、键盘混排、模拟拖放、选中高亮、重载与窄窗顺序')
}

// 两个真实标签页同时保存，验证右键修改后的跨窗口同步与重新打开。
async function checkSharedPlaylists() {
  const first = await open(1040, 800, 'frosted', {}, [])
  const second = await open(1040, 800, 'frosted', {}, [], '', configuredAccountAuth, first.browserContextId)
  const create = select('[data-newpl]')
  const ids = "JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]').map(list => list.id)"
  const buttons = "document.querySelectorAll('.sidebar .plist-row [data-custom]')"
  await Promise.all([first, second].map(tab => tab.wait('可以新建歌单', '!!' + create)))
  // 将两个操作排在同一把写锁之后，强制两个标签都从空列表发起。
  await first.evaluate(`new Promise(ready => navigator.locks.request('miraiMusic.localPlaylists.v1', () =>
    new Promise(release => { window.releasePlaylistTest = release; ready(true) })))`)
  try {
    await Promise.all([first, second].map(tab => tab.evaluate(create + '.click()')))
    await first.wait('两次操作同时排队', "navigator.locks.query().then(info => info.pending.filter(l => l.name === 'miraiMusic.localPlaylists.v1').length === 2)")
  } finally {
    await first.evaluate('window.releasePlaylistTest()')
  }
  for (const tab of [first, second]) {
    await tab.wait('两个歌单都落盘并出现在侧栏', ids + '.length === 2 && ' + buttons + '.length === 2')
  }
  const order = await first.evaluate(ids)
  assert.equal(new Set(order).size, 2)
  await first.activate()
  await first.reload()
  await first.wait('重载后两个歌单仍可见', buttons + '.length === 2')
  assert.deepEqual(await first.evaluate(ids), order)
  await second.evaluate(buttons + '[0].click()')
  await second.wait('打开第一份歌单', "decodeURIComponent(location.hash).endsWith(" + JSON.stringify(order[0]) + ")")
  await first.click(buttons + '[0]', 'right')
  await first.click(playlistAction('rename'))
  await first.wait('重命名自动聚焦', "document.activeElement.matches('.plist-edit input')")
  await first.evaluate(`(() => {
    const input = document.activeElement
    input.value = '跨窗口更新的自建歌单'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    input.form.requestSubmit()
  })()`)
  await second.wait('另一窗口的详情同步改名', "document.querySelector('[data-pl-name]')?.textContent === '跨窗口更新的自建歌单'")
  await first.wait('编辑动画结束', "!document.querySelector('.playlist-edit-leave-active')")
  await first.click(buttons + '[0]', 'right')
  await first.click(playlistAction('delete'))
  await first.wait('删除先聚焦取消', "document.activeElement.matches('.plist-confirm [data-initial-focus]')")
  await first.key('Escape')
  await first.wait('取消恢复焦点', "document.activeElement.matches('[data-custom]') && !document.querySelector('.plist-confirm')")
  await first.key('F10', { shift: true })
  await first.wait('重开自建歌单菜单', `!!${playlistAction('delete')}`)
  await first.key('End')
  await first.wait('键盘再次选中删除', `document.activeElement === ${playlistAction('delete')}`)
  await first.key('Enter')
  await first.wait('显示删除操作', "!!document.querySelector('.plist-confirm .danger')")
  await first.evaluate("document.querySelector('.plist-confirm .danger').click()")
  await second.activate()
  await second.wait('被删除的歌单不再显示旧内容', "!document.querySelector('[data-pl-name]') && document.body.innerText.includes('当前窗口找不到这份歌单')")
  assert.deepEqual(await second.evaluate(ids), order.slice(1))
  console.log('通过两标签页并发新建、实时同步、取消、删除与刷新验证')
}

// 从首页两次点播同一账号的日推，曲目级 404 不能影响下一首的授权或播放。
async function checkNeteasePlayback() {
  for (const material of ['frosted', 'liquid']) {
    const page = await open(1360, 860, material, {})
    await page.wait('首页已经挂载', `!!${dailyDetail}`)
    await page.evaluate(`(async () => {
      const { acceptPlaybackGrant } = await ${loadPlaybackSession}
      await acceptPlaybackGrant({ userId: '801', displayName: '点播测试账号', avatarUrl: null }, {
        token: 'V'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: true, vipLevel: 1,
      })
    })()`)
    await page.wait('账号日推已就绪', `${dailyPreview}?.textContent.includes('日推取源失败')`)
    const start = requests.length
    // 推荐横幅收起会改变行位置，用键盘依次激活两首歌。
    await page.evaluate(`${dailyPreview}.focus()`)
    await page.key('Enter')
    await page.wait('点播失败不误报公开资源缺失', `document.body.innerText.includes('暂未获取到这首歌的播放地址') &&
      !document.body.innerText.includes('平台未找到该公开资源')`)
    await page.evaluate(`[...document.querySelectorAll('.daily-row')].find(row => row.textContent.includes('Lovely Space')).focus()`)
    await page.key('Enter')
    await page.wait('时长未核实的音源仍能播放', `${select('audio[src]')}?.currentTime > 0`)
    assert.deepEqual(requests.slice(start).filter(r => r.last === 'playback').map(r => [r.first, r.hasAuthorization]),
      [['984401', true], ['984402', true]])
    const compact = `(() => {
      const panel = document.querySelector('.win-body > .right')
      const title = panel?.querySelector('.r-ttl')
      return title?.innerText.includes('Lovely Space') && title.nextElementSibling?.matches('.q-secttl') &&
        !panel.querySelector('[data-lyricbtn], [data-lyric], button[aria-label^="歌曲输出设备"]') &&
        !panel.innerText.includes('打开原平台') && !document.querySelector('.win-bottom button[aria-label^="歌曲输出设备"]')
    })()`
    // 点播保留用户的侧栏开关，检查布局前先展开默认收起的面板。
    const toggle = select('[data-np-toggle]')
    if (await page.evaluate(`${toggle}.getAttribute('aria-expanded') === 'false'`))
      await page.click(toggle)
    await page.wait('右栏曲目信息后直接显示队列，底栏不再单列输出设备', compact)
    if (process.env.MIRAI_TEST_OUTPUT_DIR) await page.screenshot('now-playing-' + material, compact)
    await page.click(select('.win-bottom [data-stage-toggle]'))
    const original = `(() => {
      const root = document.querySelector('.fs-open [data-fs]')
      if (!root || root.dataset.lyricTheme !== 'magazine' || root.querySelector('.fs-poster-info, .fs-missing')) return false
      const cover = root.querySelector('.fs-cover').getBoundingClientRect()
      const title = root.querySelector('.fs-titleblock h4')
      const line = root.querySelector('.fs-lyrics .fl-line.on .fl-o')
      return title.innerText === 'Lovely Space' && Math.abs(cover.right - title.getBoundingClientRect().left - 58) < 1 &&
        root.querySelector('.fs-reflect').offsetHeight === 38 && !root.querySelector('.fs-dock').getAnimations().length &&
        line?.innerText.includes('纯音乐') && line.getBoundingClientRect().left > title.getBoundingClientRect().right
    })()`
    await page.wait('时尚纯音乐沿用跨封面标题、倒影与原歌词列', original)
    if (process.env.MIRAI_TEST_OUTPUT_DIR) await page.screenshot('magazine-instrumental-' + material, original)
    await page.click(select('.fs-dock [data-play]'))
    await page.click(select('.fs-topleft [data-stage-toggle]'))
  }
  console.log('通过网易云日推模拟会员点播、失败提示、授权保留和双材质时尚纯音乐布局')
}

// 用本地模拟音源、封面和歌词核对真实全屏顶栏的对齐、避让、舞台切换和返回。
async function checkFullscreenHeader() {
  const sample = playlist('netease', '98420', '周末电台')
  Object.assign(sample.tracks[0], {
    title: '沿海公路', artists: ['微风乐队'], album: '海岸线', durationMs: 30000,
    coverUrl: origin + '/images/pop-stage.webp',
  })
  sample.tracks.push({ ...sample.tracks[0], id: '984202', title: '夜航 Night Voyage', album: '月光来信',
    coverUrl: origin + '/images/pop-library.webp' })
  sample.total = sample.tracks.length
  const page = await open(1280, 800, 'frosted', {}, [sample])
  const stage = select('.fs-open [data-fs]')
  const bar = select('.fs-top .fs-themebar')
  const back = select('.fs-topleft [data-stage-toggle]')
  const swiss = select('.fs-themebar [data-slide-value="swiss"]')
  const magazine = select('.fs-themebar [data-slide-value="magazine"]')
  const soda = select('.fs-themebar [data-slide-value="soda"]')
  // 旧版主题迁移后，实际舞台、胶囊选中项和写回的偏好必须一致。
  const restored = `${stage}?.dataset.lyricTheme === 'magazine' &&
    ${magazine}?.getAttribute('aria-pressed') === 'true' &&
    localStorage.getItem('miraiMusic.lyricTheme') === 'magazine'`
  await page.navigate('/library')
  await page.click(control('播放《沿海公路》'))
  await page.wait('模拟歌曲开始播放', `${select('audio[src]')}?.currentTime > 0`)
  await page.click(control('《夜航 Night Voyage》的更多操作'))
  await page.click(select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]'))
  await page.wait('全屏切歌队列就绪', queueMatches(['984201', '984202']))
  // 舞台在首次进入全屏时挂载，提前写入旧偏好，核对界面和存储同步回退。
  await page.evaluate("localStorage.setItem('miraiMusic.lyricTheme', 'ink')")
  await page.click(select('.win-bottom [data-stage-toggle]'))
  await page.wait('旧版手书偏好回退到时尚并保存', restored)
  await page.wait('打开全屏并载入歌曲封面', `!!${stage} && ${stage}.querySelector('.fs-cover')?.naturalWidth > 0`)
  // 歌名直接作为标题区首行，歌手和专辑仅在下方出现一次，收藏只在底栏提供。
  const titleBlock = select('.fs-titleblock')
  const title = select('.fs-titleblock [data-title]')
  const artist = select('.fs-titleblock [data-artist]')
  const dockLike = select('.fs-dock [data-like]')
  const cleanTitle = `${titleBlock}?.firstElementChild === ${title} && getComputedStyle(${title}).marginTop === '0px' &&
    !${stage}.querySelector('[data-fs-spec], .fs-kicker, .fs-titleactions') &&
    ${stage}.querySelectorAll('[data-like]').length === 1 && ${dockLike}?.matches(':enabled') && ${dockLike}.offsetWidth > 0`
  const firstTrack = `${title}.textContent === '沿海公路' && ${artist}.textContent === '微风乐队 · 海岸线'`
  const secondTrack = `${title}.textContent === '夜航 Night Voyage' && ${artist}.textContent === '微风乐队 · 月光来信'`
  await page.wait('全屏标题无重复信息，底栏保留唯一的收藏按钮', `${cleanTitle} && ${firstTrack}`)
  // 各宽度检查实际可见控件矩形，窄窗允许舞台切换器自动换行。
  const aligned = `(() => {
    const header = document.querySelector('.fs-top')
    const label = header?.querySelector('.fs-topleft .fs-toptitle')
    const left = ${back}
    const tabs = ${bar}?.querySelector('.fs-theme-seg')
    const tools = [...(header?.querySelectorAll('.fs-topright button') ?? [])].filter(el => el.getClientRects().length)
    if (!left || !tabs || !label || tools.length < 3 ||
        label.textContent.trim() !== '正在播放 · NOW PLAYING') return false
    const buttons = [...tabs.querySelectorAll('button')]
    const options = buttons.map(el => el.dataset.slideValue + '/' + el.textContent.trim())
    if (options.join(',') !== 'magazine/时尚,swiss/构成,riso/套印,fragment/切片,margin/留白,flow/流光,soda/汽水') return false
    const frame = header.getBoundingClientRect()
    const segment = tabs.getBoundingClientRect()
    const exit = left.getBoundingClientRect()
    const items = buttons.map(el => el.getBoundingClientRect())
    if (items.some((r, i) => !r.width || !r.height || r.left < segment.left - 1 || r.right > segment.right + 1 ||
      (i > 0 && r.left < items[i - 1].right - 1))) return false
    if (Math.abs(segment.left + segment.right - frame.left - frame.right) > 2) return false
    if (innerWidth === 1280 && (Math.abs(segment.top + segment.bottom - exit.top - exit.bottom) > 2 ||
        label.scrollWidth > label.clientWidth + 1)) return false
    const boxes = [left, label, tabs, ...tools].map(el => el.getBoundingClientRect())
    return boxes.every((r, i) => r.width > 0 && r.height > 0 && r.left >= 0 && r.right <= innerWidth + 1 &&
      boxes.slice(i + 1).every(b => r.right <= b.left || b.right <= r.left || r.bottom <= b.top || b.bottom <= r.top))
  })()`
  for (const [width, height] of [[1280, 800], [900, 680], [600, 650]]) {
    await page.resize(width, height)
    await page.wait('全屏顶栏居中且操作互不遮挡 ' + width, `${cleanTitle} && ${aligned}`)
    if (process.env.MIRAI_CAPTURE_MULTISELECT === '1')
      await page.screenshot('fullscreen-header-' + width, aligned)
  }
  await page.click(swiss)
  await page.wait('构成主题生效', `${stage}?.dataset.lyricTheme === 'swiss' && ${swiss}?.getAttribute('aria-pressed') === 'true'`)
  await page.key('ArrowLeft')
  await page.wait('方向键只切换主题焦点', `document.activeElement === ${magazine} && ${stage}.dataset.lyricTheme === 'swiss'`)
  await page.key('End')
  await page.wait('End 聚焦最后一个舞台，当前舞台仍为构成', `document.activeElement === ${soda} && ${stage}.dataset.lyricTheme === 'swiss'`)
  await page.key('Enter')
  await page.wait('窄窗键盘切换到汽水', `${stage}?.dataset.lyricTheme === 'soda' && ${soda}?.getAttribute('aria-pressed') === 'true' && ${aligned}`)
  await page.key('Home')
  await page.wait('Home 聚焦时尚', `document.activeElement === ${magazine} && ${stage}.dataset.lyricTheme === 'soda'`)
  await page.key('Enter')
  await page.wait('回车切回时尚主题', `${stage}?.dataset.lyricTheme === 'magazine' && ${cleanTitle} && ${aligned}`)
  const next = select('.fs-dock [data-next]')
  await page.click(next)
  await page.wait('切歌时仅更新歌名和下方信息', `${cleanTitle} && ${secondTrack}`)
  await page.click(select('.fs-dock [data-prev]'))
  await page.wait('快速切回后无残留叠图或标题动画', `${cleanTitle} && ${firstTrack} &&
    !${stage}.querySelector('.fs-xghost') && !${title}.getAnimations().length`)
  await page.reduceMotion()
  await page.click(next)
  await page.wait('减动模式直接切换曲目信息', `${cleanTitle} && ${secondTrack} && !${title}.getAnimations().length`)
  await page.click(back)
  await page.wait('返回按钮退出全屏', `!${stage} && !!${select('[data-panel="library"].active')}`)
  for (const old of ['cinema', 'ticket', 'orbit', 'chat', 'book']) {
    await page.evaluate(`localStorage.setItem('miraiMusic.lyricTheme', '${old}')`)
    await page.reload()
    await page.click(select('.win-bottom [data-stage-toggle]'))
    await page.wait(`重载后旧版偏好 ${old} 回退到时尚并保存`, restored)
    await page.click(back)
    await page.wait('旧偏好迁移后仍可退出全屏', `!${stage}`)
  }
  console.log('通过全屏顶栏宽窄布局、七种舞台顺序、旧偏好回退、键盘切换和返回')
}

// 用双曲队列检查中文和缺词海报，另用隔离的英文单曲检查汽水排版，全程使用本地测试音。
async function checkEditorialStages() {
  const sample = playlist('netease', '98430', '海岸慢车')
  Object.assign(sample.tracks[0], {
    title: '海岸慢车', artists: ['七月放映室'], album: '蓝色时刻', durationMs: 30000,
    coverUrl: origin + (testCovers.has('/mirai-test-stage-cover.png') ? '/mirai-test-stage-cover.png' : '/images/pop-radio.webp'),
  })
  const longTitle = '当沿海列车穿过夏天最后一场雨（Acoustic Session）'
  sample.tracks.push({ ...sample.tracks[0], id: '984302', title: longTitle, coverUrl: null })
  sample.total = sample.tracks.length
  const english = playlist('netease', '98431', '英文曲名排版')
  Object.assign(english.tracks[0], {
    title: 'Rumors...?', artists: ['Nancy Kwai'], album: 'Huh?', durationMs: 30000,
    coverUrl: origin + (testCovers.has('/mirai-test-soda-cover.png') ? '/mirai-test-soda-cover.png' : '/images/pop-boombox.webp'),
  })
  const stage = select('.fs-open [data-fs]')
  const trigger = select('.win-bottom [data-stage-toggle]')
  const translate = select('.fs-top [aria-label="显示译文"]')
  const reading = select('.fs-top [aria-label="歌词阅读模式"]')
  const current = select('.fs-lyrics .fl-line.on')
  const original = `${current}?.querySelector('.fl-o')`
  const translated = `${current}?.querySelector('.fl-tr')`
  const cover = select('.fs-artwork .fs-cover')
  const tab = name => select(`.fs-themebar [data-slide-value="${name}"]`)
  const printThemes = ['riso', 'fragment', 'margin']
  const layoutThemes = [...printThemes, 'flow', 'soda']
  const themes = ['swiss', ...layoutThemes]
  // 主内容区以实际 DOM 坐标验收，切换期间先等稳定，再验证相邻文字和底栏不重叠。
  const settled = `!!${stage} && !${stage}.querySelector('.fs-main').getAnimations().length &&
    !${stage}.querySelector('.fs-xghost')`
  const lyricLayout = `(() => {
    if (!(${settled}) || ${stage}.classList.contains('fs-poster') ||
      !${original} || !${translated}) return false
    const a = ${original}.getBoundingClientRect(), b = ${translated}.getBoundingClientRect()
    const box = ${current}.closest('.fs-lyrics').getBoundingClientRect()
    return a.width > 0 && b.width > 0 && a.height > 0 && b.height > 0 &&
      b.top >= a.bottom - 2 && a.top >= box.top - 2 && b.bottom <= box.bottom + 2 &&
      b.bottom <= ${stage}.querySelector('.fs-dock').getBoundingClientRect().top + 1
  })()`
  const withLyrics = `${lyricLayout} && ${original}.textContent.includes('下一站') && ${translated}.textContent.includes('sea breeze')`
  const withArt = `${cover}?.naturalWidth > 0 && ${cover}.getBoundingClientRect().width > 0 && ${withLyrics}`
  const poster = `(${settled}) && ${stage}.classList.contains('fs-poster') &&
    ${stage}.querySelector('.fs-geometry')?.getBoundingClientRect().width > 0 &&
    ${stage}.querySelector('.fs-artwork')?.getClientRects().length &&
    ${stage}.querySelector('.fs-poster-info h4')?.getBoundingClientRect().width > 0 &&
    !${stage}.querySelector('.fs-titleblock')?.getClientRects().length &&
    ${stage}.innerText.includes('当沿海列车') && !${stage}.innerText.includes('sea breeze') &&
    !${stage}.innerText.includes('暂无歌词')`
  // 缺词和请求失败都保留时尚标题，操作留在原歌词栏。
  const missing = `(${settled}) && !${stage}.classList.contains('fs-poster') &&
    ${stage}.querySelector('.fs-titleblock h4')?.innerText.includes('当沿海列车') &&
    ${stage}.querySelector('.fs-missing')?.innerText.includes('暂无歌词') &&
    ${stage}.querySelector('.fs-missing button')?.innerText.includes('选择本地歌词') &&
    !${stage}.innerText.includes('纯音乐')`
  // 核对主封面、曲名和双语歌词或海报按钮的位置，允许装饰图层在内容背后叠放。
  const stageLayout = `(() => {
    const root = ${stage}
    const isPoster = root.classList.contains('fs-poster')
    const isFlow = root.dataset.lyricTheme === 'flow'
    const isSoda = root.dataset.lyricTheme === 'soda'
    const title = root.querySelector(isPoster ? '.fs-poster-info h4' : '.fs-titleblock h4')
    if (!title) return false
    if (isFlow) {
      const field = root.querySelector('.fs-flow-field:not(.flow-fade-leave-active)')
      const layers = [...(field?.querySelectorAll('.fs-flow-colors i') ?? [])]
      const hasCover = !root.querySelector('.fs-geometry')
      if (layers.length !== 2 || !layers.every(layer => {
        const style = getComputedStyle(layer)
        return style.backgroundImage.includes('url(') === hasCover &&
          (style.animationName === 'none' || style.animationPlayState === 'paused')
      })) return false
    } else if (!isSoda && !root.querySelector('.fs-print-art')) return false
    if (!isPoster && root.dataset.lyricTheme === 'margin' && innerWidth === 1440) {
      const mode = title.textContent === '海岸慢车' ? 'vertical-rl' : 'horizontal-tb'
      if (getComputedStyle(title).writingMode !== mode) return false
    }
    const top = root.querySelector('.fs-themebar').getBoundingClientRect().bottom
    const bottom = root.querySelector('.fs-dock').getBoundingClientRect().top
    const content = isPoster ? [] : ['.fs-lyrics .fl-line.on .fl-o', '.fs-lyrics .fl-line.on .fl-tr']
    if (isPoster && root.querySelector('.fs-poster-actions')) content.push('.fs-poster-actions')
    const boxes = [title, ...content.map(s => root.querySelector(s))]
      .map(el => el?.getBoundingClientRect())
    const art = root.querySelector('.fs-artwork .fs-coverkb')?.getBoundingClientRect()
    if (!art?.width || !art.height || art.right <= 0 || art.left >= innerWidth || art.bottom <= top || art.top >= bottom) return false
    if (isFlow && !isPoster && (innerWidth > 760 ? boxes[0].top < art.bottom - 1 : boxes[0].left < art.right - 1)) return false
    // 汽水保留完整方形封面。大窗文字在封面右侧，缩窄后沿用通用的上下布局。
    if (isSoda) {
      if (Math.abs(art.width - art.height) > 2) return false
      if (innerWidth > 760 && boxes.some(b => !b || b.left < art.right - 2)) return false
    }
    boxes.push(art)
    return boxes.every((a, i) => a?.width > 0 && a.height > 0 && a.left >= -1 && a.right <= innerWidth + 1 &&
      a.top >= top - 1 && a.bottom <= bottom + 1 && boxes.slice(i + 1).every(b => b &&
        (a.right <= b.left + 2 || b.right <= a.left + 2 || a.bottom <= b.top + 2 || b.bottom <= a.top + 2)))
  })()`
  const fixtures = sodaOnly ? [] : [[sample, 'frosted'], [sample, 'liquid']]
  fixtures.push([english, 'frosted'])
  for (const [library, material] of fixtures) {
    const page = await open(1440, 864, material, {}, [library])
    if (material === 'liquid') await page.reduceMotion()
    await page.navigate('/library')
    await page.click(control('播放《' + library.tracks[0].title + '》'))
    await page.wait('本地 WAV 夹具已开始解码', `${select('audio[src]')}?.currentTime > 0`)
    await page.click(select('.win-bottom [data-play]'))
    await page.wait('暂停以固定截图中的歌词位置', `${select('audio[src]')}?.paused`)
    if (library === sample) {
      await page.click(control('《' + longTitle + '》的更多操作'))
      await page.click(select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]'))
      await page.wait('加入缺少封面和歌词的第二首曲目', queueMatches(['984301', '984302']))
    }
    await page.click(trigger)
    await page.wait('初始舞台入场完成，当前句可见', `!!${stage} && !!${translated} && !${stage}.querySelector('.fs-dock').getAnimations().length && !${stage}.querySelector('.fs-titleblock h4').getAnimations().length`)
    await page.wait('初始歌词浏览已归位', `${stage}.querySelector('[data-lyrreturn]').hidden`)
    await page.evaluate(`{
      const seek = document.querySelector('.fs-dock [data-seek]')
      seek.value = '400'
      seek.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
    // 缩放后逐帧检查跟随状态，避免普通轮询等到手动浏览自动超时后才通过。
    async function resizeDuringLyrics(width, height) {
      await page.resize(width, height)
      const following = await page.evaluate(`new Promise(resolve => {
        const start = performance.now()
        // 覆盖重排后的滚动事件和歌词定位动画。
        function check(now) {
          if (!${stage}?.querySelector('[data-lyrreturn]')?.hidden) return resolve(false)
          if (now - start >= 350) return resolve(true)
          requestAnimationFrame(check)
        }
        requestAnimationFrame(check)
      })`)
      assert.equal(following, true, `${material} 缩放至 ${width}×${height} 不应触发歌词浏览`)
    }
    // 点击真实胶囊核对所选主题与可见内容，窄窗也必须能看见全部七个入口。
    async function display(name, content, suffix) {
      await page.click(tab(name))
      const ready = `${stage}?.dataset.lyricTheme === '${name}' && ${tab(name)}?.getAttribute('aria-pressed') === 'true' &&
        ${stage}.querySelectorAll('.fs-themebar [data-slide-value]').length === 7 &&
        [...${stage}.querySelectorAll('.fs-themebar [data-slide-value]')].every(el => {
          const rect = el.getBoundingClientRect()
          return rect.width && rect.left >= -1 && rect.right <= innerWidth + 1
        }) && ${content} && ${layoutThemes.includes(name) ? stageLayout : 'true'}`
      await page.wait(`${material} / ${name} / ${suffix}`, ready)
      if (process.env.MIRAI_TEST_OUTPUT_DIR)
        await page.screenshot(`editorial-${material}-${name}-${suffix}`, ready)
      if (name === 'magazine') {
        // 原时尚在宽窗让曲名跨入封面，窄窗改为并排，单独检查倒影与背景的边界。
        await page.wait('时尚恢复原版构图与双层极光', `(() => {
          const root = ${stage}
          const cover = root.querySelector('.fs-coverkb').getBoundingClientRect()
          const title = root.querySelector('.fs-titleblock').getBoundingClientRect()
          const reflection = root.querySelector('.fs-reflect').getBoundingClientRect()
          if (!root.querySelector('.fs-halftone') || root.querySelector('.fs-issue') ||
              !root.querySelector('.fs-scenery[data-scene="magazine"] .second')) return false
          if (!title.width || root.querySelector('.fs-poster-info')) return false
          if (innerWidth <= 640) return title.left > cover.right && !reflection.height
          return Math.abs(cover.width - 292) < 1 && Math.abs(reflection.height - (root.classList.contains('fs-nocover') ? 0 : 38)) < 1 &&
            Math.abs(cover.right - title.left - 58) < 1 &&
            ['.fs-index', '.fs-side'].every(selector => root.querySelector(selector)?.offsetWidth > 0)
        })()`)
      }
      if (name === 'swiss' && suffix === 'wide')
        await page.wait('构成使用真实队列序号', `${stage}.querySelector('.fs-imprint b')?.innerText === '01 / 02'`)
      if (name === 'soda' && suffix === 'wide')
        await page.wait('汽水显示当前歌手、曲名和专辑', `
          ${stage}.querySelector('.fs-soda-script')?.innerText === '七月放映室' &&
          ${stage}.querySelector('.fs-titleblock h4')?.innerText === '海岸慢车' &&
          ${stage}.querySelector('.fs-soda-caption')?.innerText.includes('蓝色时刻')`)
      if ((printThemes.includes(name) || name === 'soda') && (suffix === 'wide' || suffix === 'poster')) {
        const position = suffix === 'wide' ? '01 / 02' : '02 / 02'
        const caption = name === 'soda' ? '.fs-soda-caption' : name === 'riso' ? '.fs-print-art .proof' : '.fs-print-caption'
        await page.wait('图注使用实际曲序与时长', `(() => {
          const label = ${stage}.querySelector('${caption}')?.textContent
          return label?.includes('${position}') && ('${name}' === 'riso' || label.includes('0:30'))
        })()`)
        if (name === 'fragment')
          await page.wait('切片复用主封面，缺图时改用几何图案，减动时静止', `(() => {
            const slices = [...${stage}.querySelectorAll('.fs-print-art .slice')]
            return slices.length === 2 && slices.every(slice => {
              const style = getComputedStyle(slice, '::before')
              return ('${suffix}' === 'wide' ? style.backgroundImage.includes(${cover}.src) : style.backgroundImage.includes('gradient')) &&
                (!matchMedia('(prefers-reduced-motion: reduce)').matches || style.animationName === 'none' || style.animationPlayState === 'paused')
            })
          })()`)
      }
    }
    if (library === english) {
      // 既验证真实渲染后的大小写和标点，也检查标题行是否被裁掉或强行挤压。
      const englishLayout = `${lyricLayout} && ${original}.textContent.includes('You take the long way home') &&
        ${translated}.textContent.includes('你绕远路回家') && ${cover}?.naturalWidth > 0 &&
        ${cover}.currentSrc === ${JSON.stringify(english.tracks[0].coverUrl)} && (() => {
          const root = ${stage}
          const title = root.querySelector('.fs-titleblock h4')
          const style = getComputedStyle(title)
          if (title.innerText.trim() !== 'Rumors...?' || style.textTransform !== 'none' ||
            style.fontFamily.split(',')[0].includes('Impact') || title.scrollWidth > title.clientWidth + 1) return false
          if (innerWidth <= 760) return true
          const artist = root.querySelector('.fs-soda-script')
          const caption = root.querySelector('.fs-soda-caption')
          return artist?.innerText.trim() === 'Nancy Kwai' && caption?.innerText.includes('Huh?') &&
            caption.innerText.includes('01 / 01') && caption.innerText.includes('0:30') &&
            artist.getBoundingClientRect().bottom <= title.getBoundingClientRect().top + 2
        })()`
      await display('soda', englishLayout, 'english-wide')
      await resizeDuringLyrics(900, 680)
      await display('soda', englishLayout, 'english-medium')
      await resizeDuringLyrics(600, 680)
      await display('soda', englishLayout, 'english-narrow')
      console.log('通过汽水英文歌名、歌手和专辑、方形封面与双语歌词的宽中窄窗检查')
      continue
    }
    for (const name of ['magazine', ...themes]) {
      await display(name, withArt, 'wide')
      if (name !== 'flow' && name !== 'soda') continue
      await page.click(translate)
      await page.wait('原文仍在且隐藏译文', `${original}?.getClientRects().length && !${translated}?.getClientRects().length`)
      await page.click(translate)
      await page.wait('译文重新回到原文下方', withArt)
      await page.click(reading)
      await page.wait('阅读模式独立保留歌词', `${stage}.classList.contains('fs-reading') &&
        !${cover}?.getClientRects().length && ${withLyrics}`)
      await page.click(reading)
      await page.wait('退出阅读恢复封面', withArt)
    }
    await page.evaluate(`${tab('riso')}.click(); ${tab('fragment')}.click(); ${tab('margin')}.click(); ${tab('flow')}.click(); ${tab('soda')}.click(); ${tab('magazine')}.click()`)
    await page.wait('快速切换保留最后一次选择并移除上一舞台装饰', `${stage}.dataset.lyricTheme === 'magazine' &&
      !${stage}.querySelector('.fs-print-art, .fs-flow-field, .fs-soda-caption') && ${withArt}`)
    await resizeDuringLyrics(900, 680)
    for (const name of printThemes) await display(name, withArt, 'medium')
    await resizeDuringLyrics(600, 680)
    for (const name of ['flow', 'soda']) {
      await resizeDuringLyrics(900, 680)
      await display(name, withArt, 'medium')
      await resizeDuringLyrics(600, 680)
    }
    for (const name of ['magazine', ...themes]) await display(name, withArt, 'narrow')
    await page.wait('窄窗队列按钮与播放控制同排', `(() => {
      const play = ${stage}.querySelector('.dock-controls').getBoundingClientRect()
      const queue = ${stage}.querySelector('.dock-right').getBoundingClientRect()
      return queue.top >= play.top - 1 && queue.bottom <= play.bottom + 1 && play.right <= queue.left
    })()`)
    await resizeDuringLyrics(1440, 864)
    await page.click(select('.fs-dock [data-next]'))
    await page.wait('换曲后缺词海报与几何封面生效', poster)
    await page.click(select('.fs-dock [data-play]'))
    await page.wait('暂停第二首歌', `${select('audio[src]')}?.paused`)
    await display('magazine', missing, 'missing-wide')
    for (const name of themes) await display(name, poster, 'poster')
    await page.resize(900, 680)
    await display('soda', poster, 'medium-poster')
    await page.resize(600, 680)
    for (const name of themes) await display(name, poster, 'small-poster')
    await display('magazine', missing, 'missing-narrow')
    const retry = select('.fs-poster-actions button:last-child')
    failNextStageLyrics = true
    await page.click(retry)
    await page.wait('刷新失败后在歌词列提供重试入口', `${stage}.querySelector('.fs-missing')?.innerText.includes('歌词加载失败') && ${retry}?.innerText.includes('重试获取歌词')`)
    await page.click(retry)
    await page.wait('重新获取返回空歌词，恢复缺词状态', `${missing} && ${retry}?.innerText.includes('刷新歌词')`)
    // 用内存里的 LRC 验证真实文件读取及解析逻辑，测试文件不会保存到用户目录。
    const lrc = material === 'frosted' ? '[00:00.00]本地歌词，旅途的灯火沿着海岸亮起来，我们还在等下一班列车 | Local lyrics wrap across several lines without covering the original text.\n[00:10.00]第二句 | The next line' : '[00:00.00]纯音乐，请欣赏'
    await page.evaluate(`(() => {
      const files = new DataTransfer()
      files.items.add(new File([${JSON.stringify(lrc)}], 'sample.lrc', { type: 'text/plain' }))
      const input = document.querySelector('.fs-poster-actions input[type="file"]')
      input.files = files.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    if (material === 'frosted') {
      await page.wait('本地双语 LRC 激活后保留几何封面', `!${stage}.classList.contains('fs-poster') &&
        ${original}?.textContent.includes('本地歌词') && ${translated}?.textContent.includes('Local lyrics') &&
        ${stage}.querySelector('.fs-geometry')?.getBoundingClientRect().width > 0`)
      const localLyrics = `(${settled}) && ${original}?.textContent.includes('本地歌词') &&
        ${translated}?.textContent.includes('Local lyrics')`
      await display('soda', localLyrics, 'long-narrow')
      await display('magazine', localLyrics, 'long-narrow')
      await page.resize(1440, 864)
      await display('magazine', localLyrics, 'long-wide')
      for (const name of ['margin', 'flow', 'soda']) await display(name, localLyrics, 'long-wide')
    } else {
      const instrumental = `(${settled}) && ${original}?.innerText.includes('纯音乐，请欣赏') &&
        ${original}.getBoundingClientRect().width > 0 && !${stage}.querySelector('.fs-poster-actions')`
      await display('magazine', instrumental, 'instrumental-narrow')
      await page.resize(1440, 864)
      await display('magazine', instrumental, 'instrumental-wide')
      await display('soda', `${poster} && ${stage}.querySelector('.fs-poster-info')?.innerText.includes('INSTRUMENTAL') &&
        !${stage}.querySelector('.fs-poster-actions')`, 'instrumental')
    }
    await page.click(select('.fs-topleft [data-stage-toggle]'))
    await page.wait('返回曲库', `!${stage}`)
    await page.reload()
    await page.click(trigger)
    await page.wait('重载恢复汽水主题，不自动播放或持久化导入的歌词', `${stage}?.dataset.lyricTheme === 'soda' &&
      !document.querySelector('.win.playing') && ${poster} && !!${retry} && ${stageLayout}`)
  }
  if (!sodaOnly) console.log('通过双材质七种舞台的双语歌词与缺词海报、留白歌名排版、流光和汽水宽窄布局、缩窗歌词跟随、阅读模式、快速切换、失败重试、本地 LRC、纯音乐与主题恢复')
}

// 从默认浏览状态进入音乐库或本地曲目的多选模式，确认原生复选框按需出现。
async function enterTrackSelection(view, source, keyboard = false) {
  const panel = source === 'local' ? 'upload' : 'library'
  const toggle = select(`[data-${source}-multiselect]`)
  const all = select(`[data-${source}-select-all]`)
  const row = select(`[data-panel="${panel}"] .row-select input`)
  await view.wait('默认只显示多选入口', `${toggle}?.getAttribute('aria-pressed') === 'false' &&
    ${toggle}.textContent.trim() === '多选' && !${all} && !${row}`)
  if (keyboard) {
    await view.evaluate(`${toggle}.focus()`)
    await view.key('Enter')
  } else await view.click(toggle)
  await view.wait('开启多选后才出现全选和单行复选框', `${toggle}?.getAttribute('aria-pressed') === 'true' &&
    ${toggle}.textContent.trim() === '退出多选' && !!${all} && !${all}.checked && !${all}.indeterminate &&
    !!${row} && !${row}.checked`)
}

// 在真实音乐库里用模拟曲目核对双材质、键盘退出、批量菜单和窄窗减少动态效果。
async function checkLibraryMultiSelect() {
  const capture = process.env.MIRAI_CAPTURE_MULTISELECT === '1'
  const album = playlist('netease', '91234', '周末电台')
  const names = ['雾里的码头', '风经过的车站', '夜航电台', '再见，晴天', '小小星球', '晨间散步', '沿海公路', '月光来信']
  album.tracks = Array.from({ length: 14 }, (_, i) => ({
    ...album.tracks[0], id: String(912340 + i), title: names[i % names.length] + (i < names.length ? '' : ' (Live)'),
    artists: [['微风乐队'], ['小屿'], ['方糖与冰河']][i % 3], album: ['海岸线', '时光信箱', '晴雨之间'][i % 3],
    durationMs: 157000 + i * 9000, coverUrl: `${origin}/images/${covers[i % covers.length]}.webp`,
  }))
  album.total = album.tracks.length
  const toggle = select('[data-library-multiselect]')
  const bar = select('[data-library-selection-bar]')
  const all = select('[data-library-select-all]')
  const count = select('[data-library-selected-count]')
  const add = select('[data-library-selection-bar] .choice-trigger')
  const row = select('[data-panel="library"] .row-select input')
  const inactive = `${toggle}?.getAttribute('aria-pressed') === 'false' && !${all} && !${row} && !${bar}`
  for (const theme of ['frosted', 'liquid']) {
    const view = await open(1180, 840, theme, {}, [album])
    await view.navigate('/library')
    await view.wait('曲目默认浏览时没有选择列', `${inactive} && !!${select('[data-panel="library"] .track-table-row')} &&
      !${select('[data-panel="library"] .table-head.has-selection')}`)
    // 全部歌曲与其他分类共用顶部位置，切换时不因额外的横幅上下跳动。
    const tabs = select('.pg-tabs[aria-label="音乐库分类"]')
    const top = await view.evaluate(`${tabs}.getBoundingClientRect().top`)
    for (const target of ['albums', 'artists', 'playlists', 'liked', 'recent', 'smart', 'library']) {
      await view.click(select(`.pg-tabs [data-slide-value="${target}"]`))
      await view.wait('音乐库分类位置一致：' + target, `!!${select(`[data-panel="${target}"] .pg-tabs`)} &&
        Math.abs(${tabs}.getBoundingClientRect().top - ${top}) < 1`)
    }
    if (capture) await view.screenshot('multiselect-default-' + theme, inactive)
    const before = requests.length
    await enterTrackSelection(view, 'library', true)
    await view.wait('未选择时不能添加到歌单', `${add}?.disabled && ${count}?.textContent.includes('已选 0 首')`)
    await view.click(row)
    const single = `${row}?.checked && ${all}?.indeterminate && !${add}?.disabled && ${count}?.textContent.includes('已选 1 首')`
    await view.wait('单选显示半选和准确数量', single)
    if (capture) await view.screenshot('multiselect-active-' + theme, single)
    await view.click(add)
    await view.wait('批量添加菜单可用', `${add}?.getAttribute('aria-expanded') === 'true'`)
    await view.key('Escape')
    await view.wait('首次 Escape 只关闭菜单并保留选择', `document.activeElement === ${add} && ${single}`)
    await view.key('Escape')
    await view.wait('再次 Escape 清空选择并恢复多选入口焦点', `${inactive} && document.activeElement === ${toggle}`)
    await view.reduceMotion()
    await view.resize(480, 650)
    await enterTrackSelection(view, 'library')
    await view.click(all)
    const selected = `${all}?.checked && !${all}.indeterminate && ${count}?.textContent.includes('已选 14 首')`
    await view.wait('窄窗全选包含下一页曲目且操作栏不溢出', `${selected} && ${bar}.scrollWidth <= ${bar}.clientWidth + 1 &&
      ${bar}.getBoundingClientRect().right <= innerWidth && ${toggle}.getBoundingClientRect().right <= innerWidth`)
    assert.equal(await view.evaluate(`getComputedStyle(${all}.nextElementSibling).transitionDuration === '0s' &&
      !${bar}.getAnimations().length`), true, '系统减少动态效果时多选栏和复选框均不播放过渡')
    if (capture) await view.screenshot('multiselect-narrow-' + theme, selected)
    await view.click(toggle)
    await view.wait('主动退出多选后恢复浏览和焦点', `${inactive} && document.activeElement === ${toggle}`)
    await enterTrackSelection(view, 'library')
    assert.ok(!requests.slice(before).some(r => r.last === 'playback'), '切换和勾选不能意外点播')
  }
  console.log('通过音乐库双材质多选入口、半选、跨页全选、菜单与键盘退出、窄窗及减少动态效果')
}

// 用有分页的真实列表检查跨页操作、双材质菜单重命名、半选、存储重试和窄窗。
async function checkCustomPlaylistControls(theme) {
  const view = await open(1120, 800, theme, {}, [])
  if (theme === 'liquid') await view.reduceMotion()
  await view.wait('应用就绪', "!!document.querySelector('[data-newpl]')")
  const id = await view.evaluate(`(async () => {
    const { usePlayerStore } = await import('/src/stores/player.ts')
    const store = usePlayerStore()
    const indices = store.registerCatalogTracks(Array.from({ length: 13 }, (_, i) => ({
      platform: 'netease', id: String(81230 + i), title: '曲目 ' + (i + 1),
      artists: ['歌手'], album: '专辑', durationMs: 120000, coverUrl: null,
      sourceUrl: 'https://music.163.com/song?id=' + (81230 + i),
    })))
    const { playlist } = await store.createCustomPlaylist(indices.slice(0, 12))
    await store.createCustomPlaylist()
    return playlist.id
  })()`)
  await view.navigate('/playlist?playlist=' + encodeURIComponent(id))
  const handles = "document.querySelectorAll('[data-panel=playlist] .row-drag')"
  const label = "document.activeElement.getAttribute('aria-label')"
  const saved = `JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1')).find(p => p.id === "${id}").tracks`
  await view.wait('歌单默认每页十首', handles + '.length === 10')
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('detail-' + theme, handles + '.length === 10')
  await view.evaluate(handles + '[9].focus()')
  await view.key('ArrowDown')
  await view.wait('从十移至十一并聚焦下一页首行', `${handles}.length === 2 && document.activeElement === ${handles}[0] &&
    ${label}.includes('曲目 10') && ${saved}[10].title === '曲目 10'`)
  await view.key('ArrowUp')
  await view.wait('上移后返回第一页并保持聚焦', `document.activeElement === ${handles}[9] && ${label}.includes('曲目 10') && ${saved}[9].title === '曲目 10'`)
  const grips = "document.querySelectorAll('.sidebar .pl-grip')"
  await view.evaluate(grips + '[0].focus()')
  await view.key('ArrowDown')
  await view.wait('键盘重排侧栏并恢复焦点', `document.activeElement === ${grips}[1] && document.activeElement.dataset.moveId === "${id}"`)
  await view.key('ArrowDown')
  await view.key('ArrowUp')
  await view.wait('末行不能下移且可以向上移回', `document.activeElement === ${grips}[0] && document.activeElement.dataset.moveId === "${id}"`)
  // 高亮与歌单共用侧栏坐标，编辑、取消和保存后仍对齐原行。
  const activePlaylist = select('.playlist-slot [data-custom="' + id + '"]')
  const rename = playlistAction('rename')
  const input = select('.plist-edit input')
  const aligned = `(() => {
    const pill = document.querySelector('.sidebar [data-collection-pill]')
    const row = document.querySelector('.playlist-slot [data-custom="${id}"], [data-edit-id="${id}"]')?.closest('.playlist-slot')
    if (!row || document.querySelector('.playlist-edit-leave-active') || getComputedStyle(pill).opacity !== '1') return false
    const rect = row.getBoundingClientRect()
    const highlight = pill.getBoundingClientRect()
    return Math.abs(rect.top - highlight.top) < 1 && Math.abs(rect.bottom - highlight.bottom) < 1
  })()`
  await view.wait('侧栏高亮对齐当前歌单', aligned)
  await view.click(activePlaylist, 'right')
  await view.wait('自建歌单右键提供重命名和删除', `!!${rename} && !!${playlistAction('delete')} && !${playlistAction('remove')}`)
  await view.click(rename)
  await view.wait('重命名时焦点和高亮均在当前歌单', `document.activeElement === ${input} && ${aligned}`)
  const tooltip = select('.app-tooltip[role="tooltip"]')
  await view.hover(input)
  await view.hover(select('.plist-edit [type="submit"]'))
  await view.wait('保存按钮有文字提示', `${tooltip}?.textContent.trim() === '保存' && !${tooltip}.classList.contains('app-tooltip--measuring')`)
  await view.key('Escape')
  await view.wait('先关闭按钮提示并保留编辑状态', `!${tooltip} && document.activeElement === ${input}`)
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('sidebar-edit-' + theme, aligned)
  await view.key('Escape')
  await view.wait('取消重命名后高亮留在歌单行', `document.activeElement === ${activePlaylist} && ${aligned}`)
  await view.key('F10', { shift: true })
  await view.click(rename)
  await view.wait('再次重命名', `document.activeElement === ${input}`)
  await view.evaluate(`(() => {
    const field = ${input}
    field.value = '午后散步'
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await view.key('Enter')
  await view.wait('保存后高亮和焦点恢复到歌单行', `document.activeElement === ${activePlaylist} && ${activePlaylist}.textContent.trim() === '午后散步' && ${aligned}`)
  await view.hover(select('.windows-titlebar .player-brand'))
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('sidebar-selected-' + theme, aligned)
  await view.navigate('/library')
  await enterTrackSelection(view, 'library')
  const bar = select('[data-library-selection-bar]')
  const trigger = select('[data-library-selection-bar] .choice-trigger')
  const option = select('.choice-panel:not([inert]) [data-choice="' + id + '"]')
  const all = select('[data-library-select-all]')
  await view.click(select('[data-panel=library] .row-select input'))
  await view.wait('半选时原生复选框状态正确', all + '.indeterminate && !' + all + '.checked')
  await view.click(all)
  await view.wait('整份列表均已勾选', all + '.checked && !' + all + '.indeterminate')
  await view.click(trigger)
  await view.wait('动作菜单展开', '!!' + option)
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('custom-' + theme, '!!' + option)
  await view.key('Escape')
  await view.wait('关闭菜单恢复焦点', 'document.activeElement === ' + trigger)
  await view.evaluate(`window.realWrite = Storage.prototype.setItem
    Storage.prototype.setItem = function(key, value) {
      if (key === 'miraiMusic.localPlaylists.v1') throw new DOMException('quota', 'QuotaExceededError')
      return window.realWrite.call(this, key, value)
    }`)
  await view.click(trigger)
  await view.click(option)
  await view.wait('写入失败保留选择且可以直接重试', `document.body.innerText.includes('歌单未保存') && ${all}.checked && !${trigger}.disabled && ${saved}.length === 12`)
  await view.evaluate('Storage.prototype.setItem = window.realWrite')
  await view.click(trigger)
  await view.click(option)
  await view.wait('重试后加入第十三首', `!${all}.checked && ${saved}.length === 13`)
  await view.resize(440, 670)
  await view.click(all)
  await view.click(trigger)
  await view.wait('窄窗菜单可见', '!!' + option)
  await delay(230)
  assert.equal(await view.evaluate(`[${bar}, ${trigger}, ${option}].every(el => {
    const rect = el.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && rect.top >= 0
  })`), true)
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('custom-narrow-' + theme, '!!' + option)
  await view.key('Escape')
  await view.reload()
  await view.wait('重载后保留第十三首并恢复浏览', `!${bar} && ${saved}.length === 13`)
  await enterTrackSelection(view, 'library')
  const rows = "document.querySelectorAll('[data-panel=library] .track-table-row')"
  await view.wait('窄窗保留完整曲目行', `${rows}.length === 10 && ${rows}[9].offsetHeight >= 52`)
  await view.click(rows + '[9].querySelector(".row-select input")')
  await view.wait('窄窗可以滚到本页最后一首并勾选', all + '.indeterminate')
  await view.click(select('[data-compact-playlists] .choice-trigger'))
  await view.click(option)
  await view.wait('窄窗也能从导航打开自建歌单', handles + '.length === 10')
  await view.evaluate(`(async () => {
    const store = (await import('/src/stores/player.ts')).usePlayerStore()
    store.state.settings.language = 'en'
    store.state.settings.motion = false
    await store.renameCustomPlaylist(store.state.customPl.id, 'A long custom playlist name '.repeat(3))
  })()`)
  if (process.env.MIRAI_CAPTURE_PLAYLISTS === '1')
    await view.screenshot('detail-narrow-' + theme, handles + '.length === 10')
  await view.wait('关闭动效时保留英文与长标题布局', `${handles}[0]?.getAttribute('aria-label')?.includes('Reorder') &&
    document.querySelector('[data-pl-name]').textContent.length === 60 &&
    document.querySelector('main.main').scrollWidth <= document.querySelector('main.main').clientWidth + 1`)
  await view.click(select('[data-compact-playlists] .choice-trigger'))
  await view.wait('禁用动效时打开窄窗歌单菜单', `!!${option} && document.activeElement === ${option} &&
    ${option}.closest('.choice-panel').getBoundingClientRect().right <= innerWidth &&
    getComputedStyle(${option}.closest('.choice-panel')).transitionDuration === '0s'`)
  await view.key('Escape')
  console.log(theme, '通过跨页焦点、侧栏键盘排序、半选、保存失败重试和窄窗回归')
}

// 以真实目录的可见数量模拟短页，重试和跨空页后仍须顺序读取、不重复追加。
async function checkArtistPages() {
  const panel = select('[data-panel="artist"]')
  const retry = control('重新获取', panel)
  const meta = select('[data-ard-meta]')
  const play = select('[data-ard-play]')
  for (const theme of ['frosted', 'liquid']) {
    const sparse = theme === 'liquid'
    const sizes = sparse ? [2, 0, 0, 3] : [69, 100, 50, 46, 90, 84, 68, 100, 100, 46]
    const total = sparse ? 305 : 953
    const calls = []
    const failures = [0, 0, 502]
    // 毛玻璃用例模拟第二页三次不同失败，液态玻璃用例模拟跨空页的重复页。
    artistFixture = (pageNum, pageSize) => {
      calls.push(pageNum)
      if (!sparse && pageNum === 2 && failures.length) return [failures.shift(), {}]
      const repeated = sparse && pageNum === 4 && calls.length === 4
      const from = repeated ? 1 : pageNum
      const tracks = Array.from({ length: sizes[from - 1] }, (_, index) => ({
        platform: 'netease', id: String((from - 1) * pageSize + index + 1),
        title: '作品 ' + from + '-' + index, artists: ['R・O・N'], durationMs: 60000,
        album: null, coverUrl: null, sourceUrl: '',
      }))
      return [200, { platform: 'netease', id: '852054', name: 'R・O・N', kind: 'artist',
        total, pageNum, pageSize, tracks, hasMore: pageNum < sizes.length }]
    }
    const page = await open(1210, 720, theme, {})
    await page.wait('主窗口已挂载', '!!' + select('.sidebar [data-nav="home"]'))
    if (sparse) await page.reduceMotion()
    await page.navigate('/artist?platform=netease&id=852054')
    // 仅篡改隔离测试页的在线标志，真实 Axios 请求仍由同一假接口响应。
    const errors = sparse ? ['音乐平台未返回下一页作品'] :
      ['未收到音乐服务的响应', '当前设备已离线', '音乐服务暂时不可用（502）']
    for (const message of errors) {
      await page.wait(message, `${panel}?.innerText.includes(${JSON.stringify(message)}) && ${play}.disabled && !!(${retry})`)
      if (!sparse) await page.evaluate(`Object.defineProperty(navigator, 'onLine', {
        configurable: true, value: ${message !== errors[0]} }) && true`)
      await page.click(retry)
    }
    const count = sizes.reduce((sum, n) => sum + n, 0)
    await page.wait('收录数与可读作品数量分开显示', `${meta}?.textContent.includes('平台收录 ${total} 首 · 可读取 ${count} 首') &&
      !${play}.disabled && ${panel}.innerText.includes('作品 1-0')`)
    assert.deepEqual(calls, sparse ? [1, 2, 3, 4, 4] : [1, 2, 2, 2, 2, 3, 4, 5, 6, 7, 8, 9, 10])
    artistFixture = undefined
  }
  console.log('通过网易云歌手短页、过滤空页、重复页、断线和网关失败重试回归')
}

// 在真实页面重现旧歌单的空白资料，核验乱序回填、重复曲目和取消后的本地快照。
async function checkPlaylistMetadata() {
  const list = playlist('netease', '87561', '曲目资料测试')
  const normal = { ...list.tracks[0], title: '原有曲目', id: '3' }
  // 相同编号重复出现时，接口只需补查一次。
  const missing = id => ({ ...normal, id, title: '曲目信息暂不可用', artists: [], metadataUnavailable: true })
  list.tracks = [missing('1'), normal, missing('2'), missing('1'), missing('4')]
  list.total = list.tracks.length
  const trigger = select('[data-custom="netease:87561"]')
  const saved = "JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1'))[0].tracks"
  const rows = "[...document.querySelectorAll('[data-panel=playlist] .track-row-play')]"
  for (const theme of ['frosted', 'liquid']) {
    const response = Promise.withResolvers()
    metadataFixture = { list, calls: [], response: response.promise }
    const page = await open(1060, 740, theme, {}, [list])
    await page.wait('恢复旧歌单入口', '!!' + trigger)
    await page.click(trigger)
    await page.wait('慢速补查不阻塞原有曲目', `${rows}.length === 5 && !${rows}[1].disabled && ${rows}[0].disabled`)
    const before = await page.evaluate(`(async () => {
      const store = (await import('/src/stores/player.ts')).usePlayerStore()
      return store.state.customPl.trackIndices
    })()`)
    response.resolve([200, [
      { ...normal, id: '2', title: '主目录已恢复' },
      { ...normal, id: '4', platform: 'kuwo', title: '其他平台' },
      { ...normal, title: '本次没有请求的歌曲' },
      { ...normal, id: '1', title: '补全曲目', coverUrl: origin + '/src/assets/miraiplayer.png', metadataOnly: true },
    ]])
    await page.wait('补全后相同编号的两个位置都允许点播', `${rows}[0]?.innerText.includes('补全曲目') &&
      ${rows}[2]?.innerText.includes('主目录已恢复') && !${rows}[2].disabled &&
      !${rows}[0].disabled && !${rows}[3].disabled && ${rows}[4].disabled`)
    assert.deepEqual(metadataFixture.calls, [['1', '2', '4']])
    assert.deepEqual(await page.evaluate(`${saved}.map(t => t.title)`),
      ['补全曲目', '原有曲目', '主目录已恢复', '补全曲目', '曲目信息暂不可用'])
    assert.deepEqual(await page.evaluate(`(async () => {
      const store = (await import('/src/stores/player.ts')).usePlayerStore()
      return store.state.customPl.trackIndices
    })()`), before)
    metadataFixture.response = [404, { detail: 'Not Found' }]
    await page.reload()
    await page.wait('重启保留已补全的歌单资料', `${saved}[0].metadataOnly && ${saved}[2].title === '主目录已恢复' && !!${trigger}`)
    await page.click(trigger)
    await page.wait('补查接口不可用时仍可点播已保存的补全曲目', `${rows}[0]?.innerText.includes('补全曲目') && !${rows}[0].disabled`)
    const results = await page.evaluate(`(async () => {
      const store = (await import('/src/stores/player.ts')).usePlayerStore()
      const { canDownloadTrack } = await import('/src/services/player/download-queue.ts')
      const { isPlayableTrack } = await import('/src/services/player/local-audio.ts')
      const track = store.tracks[store.state.customPl.trackIndices[0]]
      return [isPlayableTrack(track), canDownloadTrack(track), track.cover, track.artist]
    })()`)
    assert.deepEqual(results, [true, false, origin + '/src/assets/miraiplayer.png', '测试歌手'])
    // 同一首补全曲目未取到音源时保留重试入口。模拟登录后先播放第二首，再切回第一首。
    const start = requests.length
    await page.click(rows + '[0]')
    await page.wait('匿名点播以平台的不可用响应为准', "document.body.innerText.includes('当前曲目没有可用的播放地址')")
    await page.evaluate(`(async () => {
      const { acceptPlaybackGrant } = await ${loadPlaybackSession}
      await acceptPlaybackGrant({ userId: '801', displayName: '点播测试账号', avatarUrl: null }, {
        token: 'V'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false,
      })
    })()`)
    await page.click(rows + '[1]')
    await page.wait('第二首已开始播放', "document.querySelector('audio[src$=\"/track-3.wav\"]')?.currentTime > 0")
    await page.evaluate(rows + '[0].focus()')
    await page.key('Enter')
    await page.wait('第一首补全曲目使用自己的授权音源播放', "document.querySelector('audio[src$=\"/track-1.wav\"]')?.currentTime > 0")
    assert.deepEqual(requests.slice(start).filter(r => r.last === 'playback').map(r => [r.first, r.hasAuthorization]),
      [['1', false], ['3', true], ['1', true]])
    // 在响应到达之前取消或删除歌单，即使请求返回仍不能恢复已删除记录。
    const pending = Promise.withResolvers()
    metadataFixture.response = pending.promise
    await page.evaluate(`(async () => {
      const store = (await import('/src/stores/player.ts')).usePlayerStore()
      window.abortMetadata = new AbortController()
      window.metadataDone = store.recoverPlaylistMetadata('netease:87561', window.abortMetadata.signal)
    })()`)
    await page.evaluate(`(async () => {
      if (${JSON.stringify(theme)} === 'liquid') window.abortMetadata.abort()
      else (await import('/src/stores/player.ts')).usePlayerStore().removeImportedPlaylist('netease:87561')
    })()`)
    pending.resolve([200, [{ ...normal, id:'4', title:'已过期的结果' }]])
    await page.evaluate('window.metadataDone')
    const snapshot = await page.evaluate("JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1'))")
    if (theme === 'liquid') assert.equal(snapshot[0].tracks[4].metadataUnavailable, true)
    else assert.equal(snapshot.length, 0)
    metadataFixture = undefined
  }
  console.log('通过网易云歌单双材质后台补查、乱序去重、本地恢复、不可用提示和授权切歌')
}

// 从侧栏右键菜单和窄窗详情移除同名歌单，验证键盘取消、保存失败、焦点与重启。
async function checkPlaylistRemoval() {
  const profile = { kuwo: { userId: '702', displayName: '原有账号', syncedAt: 1 } }
  const lists = ['netease', 'kuwo'].map(platform => playlist(platform, '87025', '同名歌单 · 旅行收藏'))
  // 详情自动同步时返回相同的同名歌单，独立校验移除前后的存储内容。
  titles.set('kuwo:87025', lists[1].title)
  const saved = "JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1'))"
  const first = select('[data-custom="netease:87025"]')
  const other = select('[data-custom="kuwo:87025"]')
  const remove = playlistAction('remove')
  const dialog = select('.playlist-removal[open]')
  const cancel = control('取消', dialog)
  const confirm = control('确认移除', dialog)
  const details = select('[data-panel="playlist"].active')

  for (const glass of ['frosted', 'liquid']) {
    const page = await open(1080, 720, glass, profile, lists)
    await page.wait('已恢复两份歌单', `!!${first} && !!${other}`)
    const start = requests.length
    assert.equal(await page.evaluate(`!!document.querySelector('.sidebar .pl-act, .sidebar .pl-acts')`), false)
    await page.evaluate(`${first}.focus()`)
    await page.key('F10', { shift: true })
    await page.wait('键盘菜单只提供本机移除', `document.activeElement === ${remove} &&
      !${playlistAction('rename')} && !${playlistAction('delete')}`)
    await page.key('Escape')
    await page.wait('菜单取消后恢复歌单焦点', `!${remove} && document.activeElement === ${first}`)
    await page.key('F10', { shift: true })
    await page.wait('快速重开后聚焦移除', `document.activeElement === ${remove}`)
    await page.key('Enter')
    await page.wait('确认默认聚焦取消', `!!${dialog} && document.activeElement === (${cancel})`)
    assert.match(await page.evaluate(`${dialog}.innerText`), /同名歌单.*旅行收藏/)
    assert.match(await page.evaluate(`${dialog}.innerText`), /网易云音乐.*共 1 首/)
    assert.equal(await page.evaluate(`getComputedStyle(${dialog}).backgroundImage.includes('gradient')`), glass === 'liquid')
    if (process.env.MIRAI_CAPTURE_PLAYLIST_REMOVAL === '1')
      await page.screenshot('removal-' + glass, `!!${dialog}`)
    await page.key('Escape')
    await page.wait('取消后原歌单恢复焦点', `!${dialog} && document.activeElement === ${first}`)
    assert.deepEqual(await page.evaluate(saved), lists)

    await page.click(other)
    await page.wait('另一份歌单正在展示', `!!${details} && ${other}?.classList.contains('on')`)
    await page.click(first, 'right')
    await page.wait('右键另一歌单不切换当前详情', `!!${remove} && ${other}?.classList.contains('on')`)
    await page.click(remove)
    await page.wait('再次打开确认', `!!${dialog}`)
    // 只在当前隔离上下文中模拟下一次歌单写入失败，随后的重试使用真实存储。
    await page.evaluate(`{
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, data) {
        if (key === 'miraiMusic.publicPlaylists.v1') {
          Storage.prototype.setItem = write
          throw new DOMException('storage full', 'QuotaExceededError')
        }
        return write.call(this, key, data)
      }
    }`)
    await page.click(confirm)
    await page.wait('存储失败保留原歌单和确认框', `!!${first} && ${dialog}?.innerText.includes('无法移除')`)
    assert.deepEqual(await page.evaluate(saved), lists)
    await page.click(confirm)
    await page.wait('另一平台同编号歌单保留且获得焦点', `!${first} && !${dialog} && document.activeElement === ${other}`)
    assert.deepEqual(await page.evaluate(saved), [lists[1]])
    await page.wait('高亮跟随保留的歌单且详情未切换', `!!${details} && !!(${control('移除歌单', details)}) &&
      Math.abs(${select('[data-collection-pill]')}.getBoundingClientRect().top - ${other}.getBoundingClientRect().top) < 1`)
    await page.reduceMotion()
    await page.resize(600, 510)
    await page.click(control('移除歌单', details))
    await page.wait('窄窗确认可用且没有入场动效', `!!${dialog} && !${dialog}.getAnimations().length`)
    await page.click(confirm)
    await page.wait('移除最后一份后回到首页', `location.hash === '#/' && !${dialog} && !${other}`)
    assert.deepEqual(await page.evaluate(saved), [])
    assert.deepEqual(await page.evaluate("JSON.parse(localStorage.getItem('miraiMusic.publicPlatformProfiles.v1'))"), profile)
    assert.equal(requests.slice(start).some(request => request.method === 'DELETE' || request.first === 'library'), false)
    await page.reload()
    await page.wait('重启后歌单未恢复', `!!${select('[data-nav="home"]')} && !${first} && !${other}`)
  }
  console.log('通过双材质歌单移除、键盘取消、写入失败重试、跨平台隔离及窄窗详情移除')
}

// 覆盖已有公开关联、仅有播放授权和启动恢复中的他人主页跨页导入。
async function checkProfileImport() {
  const linked = { userId: '801', displayName: '我的账号', avatarUrl: 'https://img.example.test/avatar.png', syncedAt: 1 }
  const profiles = "localStorage.getItem('miraiMusic.publicPlatformProfiles.v1')"
  const lists = "JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1'))"
  const picker = select('#platform-playlist-selection[open]:not([data-closing])')
  const input = select('#platform-connection-dialog input[type="text"]')
  const first = select('input[aria-label="选择更新 分享者的歌单 1"]')
  const second = select('input[aria-label="选择导入 分享者的歌单 2"]')

  // 从平台卡切到公开主页，通过回车提交链接或数字 UID。
  async function readProfile(page, value) {
    await page.click(platformOptions('netease'))
    await page.click(connectionMode('profile'))
    await page.wait('可以填写主页', `!!${input}`)
    await page.evaluate(`{ const input = ${input}; input.focus(); input.value = ${JSON.stringify(value)}
      input.dispatchEvent(new Event('input', { bubbles: true })) }`)
    await page.key('Enter')
    await page.wait('打开公开歌单选择', `!!${picker}`)
  }

  for (const scenario of ['linked', 'signed-in', 'restoring']) {
    const glass = scenario === 'linked' ? 'frosted' : 'liquid'
    const restoring = scenario === 'restoring'
    const saved = { ...playlist('netease', '8021', '已导入的同一歌单'), profilePosition: { userId: '801', index: 8 } }
    const page = await open(660, 560, glass, scenario === 'linked' ? { netease: linked } : {}, [saved], restoring ? 'playback' : '')
    if (glass === 'liquid') await page.reduceMotion()
    await page.navigate('/connect')
    await page.wait('平台对接已加载', `!!${platformOptions('netease')}`)
    if (!restoring) await page.evaluate(`(async () => {
      const { acceptPlaybackGrant } = await ${loadPlaybackSession}
      await acceptPlaybackGrant({ userId: '801', displayName: '我的账号', avatarUrl: null }, {
        token: 'P'.repeat(43), expiresAt: new Date(Date.now() + 120000).toISOString(), isVip: true, vipLevel: 3,
      })
    })()`)
    const before = await page.evaluate(profiles)
    const start = requests.length
    await readProfile(page, 'https://music.163.com/#/user/home?id=802')
    assert.equal(await page.evaluate(profiles), before, '读取其他主页不能替换原有公开关联')
    assert.deepEqual(await page.evaluate(`${lists}[0].profilePosition`), saved.profilePosition, '仅浏览不改变原歌单的来源')
    if (restoring) {
      await page.evaluate('window.playbackIpc.resume()')
      await page.wait('原账号恢复成功', `${platformOptions('netease')}.innerText.includes('已登录 · 我的账号')`)
      assert.equal(await page.evaluate('window.playbackIpc.writes'), 0)
    }
    assert.match(await page.evaluate(`${picker}.querySelector('header').innerText`), /分享者/)
    assert.equal(await page.evaluate(`!!(${control('取消关联', picker)})`), false)
    await page.click(first)
    await page.click(control('下一页', picker))
    await page.wait('翻页保持分享者 UID', `!!${second}`)
    await page.click(second)
    await page.click(control('刷新歌单', picker))
    await page.wait('刷新仍为分享者且保留选择', `${first}?.checked`)
    await page.click(control('导入 / 更新所选', picker))
    await page.wait('两页歌单均已保存', `${lists}.length === 2`)
    await page.key('Escape')
    await page.wait('关闭歌单选择', `!${picker}`)
    assert.deepEqual(await page.evaluate(`${lists}.map(item => [item.id, item.profilePosition.userId])`),
      [['8021', '802'], ['8022', '802']])
    assert.equal(await page.evaluate(profiles), before)
    assert.match(await page.evaluate(`${platformOptions('netease')}.innerText`), /已登录.*我的账号/)
    assert.equal(await page.evaluate(`${loadPlaybackSession}.then(session => session.playbackAccount.value?.userId === '801' &&
      session.playbackBearer() === 'P'.repeat(43))`), true, '原播放授权仍然有效')
    assert.equal(requests.slice(start).some(item => item.first === 'playback' && item.last === 'end'), false)
  }

  // 首次手动关联仍然可用，只有主动扫码确认才允许直接切到另一身份。
  const previous = accountLibraryFixture
  accountLibraryFixture = { authorize: false }
  try {
    const page = await open(660, 560, 'frosted', {}, [])
    await page.navigate('/connect')
    await readProfile(page, '802')
    assert.equal(await page.evaluate(`JSON.parse(${profiles}).netease.userId`), '802')
    assert.equal(await page.evaluate(`!!(${control('取消关联', picker)})`), true)
    await page.click(control('更换主页', picker))
    await page.wait('主页输入框保留关联的 UID', `${input}?.value === '802' && !${picker}`)
    accountLibraryFixture.authorize = true
    await page.click(connectionMode('login'))
    await page.wait('扫码确认后切换到已验证账号', `!!${picker} && JSON.parse(${profiles}).netease.userId === '801' &&
      ${platformOptions('netease')}.innerText.includes('已登录 · 写回测试账号')`)
  } finally {
    accountLibraryFixture = previous
  }
  console.log('通过他人主页跨页导入、登录恢复、首次关联和主动扫码切换账号')
}

// 双材质下检查退出按钮位于对应平台行右侧，核对独立的连接操作、授权撤销和本机歌单。
async function checkAvatarLogout() {
  const capture = process.env.MIRAI_CAPTURE_ACCOUNT_MENU === '1'
  const avatar = select('[data-account-menu] .account-avatar')
  const menu = select('.account-bubble:not(.account-bubble-leave-active)')
  const closed = `!${menu} && document.activeElement === ${avatar}`
  // 只定位当前展开菜单中的目标账号，避开旧菜单的离场动画。
  const logout = platform => `${menu}?.querySelector('[data-account-logout="${platform}"]')`
  const inlineActions = `[...${menu}.querySelectorAll('[data-account-logout]')].every(button => {
    const row = button.closest('[data-account-platform]')
    const connect = row?.querySelector('button:not([data-account-logout])')
    if (!connect || row.dataset.accountPlatform !== button.dataset.accountLogout) return false
    const left = connect.getBoundingClientRect()
    const right = button.getBoundingClientRect()
    return left.right <= right.left && Math.abs(left.top + left.bottom - right.top - right.bottom) < 2 &&
      right.right <= row.getBoundingClientRect().right + 1 && button.innerText.trim() === '退出'
  })`
  const linked = { userId: '801', displayName: '公开网易云账号', avatarUrl: 'https://img.example.test/avatar.png', syncedAt: 1 }
  const kugou = { userId: '802', displayName: '听好', avatarUrl: 'https:' + kugouTestAvatar, syncedAt: 2 }
  const kuwo = { userId: '803', displayName: '酷我公开主页', avatarUrl: null, syncedAt: 3 }
  const saved = playlist('netease', '87021', '已导入歌单')
  const profiles = "JSON.parse(localStorage.getItem('miraiMusic.publicPlatformProfiles.v1') || '{}')"
  const lists = "localStorage.getItem('miraiMusic.publicPlaylists.v1')"

  for (const glass of ['frosted', 'liquid']) {
    const single = await open(610, 500, glass, { kugou }, [saved])
    await single.click(avatar)
    await single.wait('只关联酷狗时仅有酷狗退出入口', `${menu}?.querySelectorAll('[data-account-logout]').length === 1 &&
      ${logout('kugou')}?.getAttribute('aria-label').includes('酷狗') && ${inlineActions}`)
    if (capture) await single.screenshot('account-menu-kugou-' + glass, `!!${menu}`)
    await single.click(logout('kugou'))
    await single.wait('退出酷狗关联后移除头像与昵称', `${closed} && !${profiles}.kugou && !${avatar}.querySelector('img')`)
    await single.reload()
    await single.click(avatar)
    await single.wait('重载后不恢复已退出的公开关联', `${menu}?.innerText.includes('访客') && !${menu}.querySelector('[data-account-logout]')`)

    const page = await open(610, 500, glass, { netease: linked }, [saved])
    await page.wait('已加载头像入口', `!!${avatar}`)
    const before = await page.evaluate(lists)
    await page.evaluate(`${avatar}.focus()`)
    await page.key('Enter')
    await page.wait('公开网易云关联也可退出', `${menu}?.innerText.includes('已关联') && !!${logout('netease')}`)
    await page.key('Escape')
    await page.wait('取消操作保留关联并归还焦点', `${closed} && ${profiles}.netease?.userId === '801'`)
    await page.evaluate(`(async () => {
      const { acceptPlaybackGrant } = await ${loadPlaybackSession}
      await acceptPlaybackGrant({ userId: '801', displayName: '已登录网易云账号', avatarUrl: null }, {
        token: 'L'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null,
      })
    })()`)
    await page.key('Enter')
    await page.wait('登录状态显示已登录和退出网易云入口', `${menu}?.innerText.includes('已登录网易云账号') &&
      ${menu}.querySelector('.account-status')?.textContent.trim() === '已登录' && !!${logout('netease')}`)
    await page.key('ArrowDown')
    await page.wait('可从键盘选中退出登录', `document.activeElement === ${logout('netease')}`)
    const firstRequest = requests.length
    await page.key('Enter')
    await page.wait('退出后关闭菜单，焦点返回头像', closed)
    for (const end = Date.now() + 8000; !requests.slice(firstRequest).some(request => request.api === 'auth' &&
      request.first === 'playback' && request.last === 'end') && Date.now() < end;) await delay(25)
    assert.equal(requests.slice(firstRequest).filter(request => request.method === 'POST' && request.platform === 'netease' &&
      request.api === 'auth' && request.first === 'playback' && request.last === 'end').length, 1)
    await page.key('Enter')
    await page.wait('退出后头像菜单恢复访客状态', `${menu}?.innerText.includes('访客') &&
      ${menu}.querySelector('.account-status')?.textContent.trim() === '扫码连接' && !${menu}.querySelector('[data-account-logout]')`)
    assert.equal(await page.evaluate(lists), before, '退出后已导入歌单保留')
    assert.deepEqual(await page.evaluate(profiles), {}, '退出后清除网易云公开关联')

    enablePublicMusicPlatforms = true
    try {
      const multiple = await open(880, 680, glass, { netease: linked, kugou, kuwo }, [saved], 'account-menu')
      await multiple.click(avatar)
      await multiple.wait('七个平台的登录或关联都有退出入口', `${menu}?.querySelectorAll('[data-account-logout]').length === 7 &&
        ${logout('kugou')}?.getAttribute('aria-label').includes('酷狗收藏账号') &&
        ${logout('kuwo')}?.getAttribute('aria-label').includes('酷我收藏账号') &&
        ${menu}.scrollWidth <= ${menu}.clientWidth && ${inlineActions}`)
      if (capture) await multiple.screenshot('account-menu-multiple-' + glass, `!!${menu}`)
      await multiple.click(select('[data-account-platform="qq"] button:not([data-account-logout])'))
      await multiple.wait('点击左侧平台只打开账号详情', `${platformConnectionDialog}?.querySelector('[data-catalog-account]')?.innerText.includes('QQ 样本') &&
        !window.catalogAccountIpc.calls.some(call => call.command.endsWith('_logout'))`)
      await multiple.key('Escape')
      await multiple.wait('关闭账号详情', `!${platformConnectionDialog}`)
      await multiple.reduceMotion()
      await multiple.resize(610, 400)
      await multiple.click(avatar)
      await multiple.key('End')
      await multiple.wait('窄窗键盘可达末行退出按钮', `document.activeElement === ${logout('soda')} &&
        ${logout('soda')}.getBoundingClientRect().bottom <= innerHeight && ${inlineActions}`)
      const button = logout('kugou')
      await multiple.evaluate(`{ const button = ${button}; button.focus(); button.click(); button.click() }`)
      await multiple.wait('退出等待期间防止重复提交', `${button}?.disabled && ${button}.getAttribute('aria-busy') === 'true'`)
      await multiple.evaluate('window.catalogAccountIpc.release()')
      await multiple.wait('桌面退出失败时保留公开关联并允许重试', `${select('.notification-toast')}?.textContent.includes('退出') &&
        ${button}?.disabled === false && ${profiles}.kugou?.userId === '802'`)

      // 酷我登录账号和已关联主页的 UID 不同，退出后还可单独解除主页关联。
      const remaining = ['kugou', 'kuwo', 'kuwo', 'netease', ...publicMusicPlatforms]
      while (remaining.length) {
        const platform = remaining.shift()
        await multiple.click(logout(platform))
        await multiple.wait('退出后焦点返回头像且未打开连接弹窗 ' + platform, `${closed} && !${platformConnectionDialog}`)
        await multiple.key('Enter')
        const visible = `[...${menu}.querySelectorAll('[data-account-logout]')].map(item => item.dataset.accountLogout).sort()`
        assert.deepEqual(await multiple.evaluate(visible), [...new Set(remaining)].sort(), '只影响当前账号 ' + platform)
        if (platform === 'kugou') assert.deepEqual(await multiple.evaluate(profiles), { netease: linked, kuwo })
        if (platform === 'kuwo' && remaining.includes('kuwo'))
          assert.equal(await multiple.evaluate(`${profiles}.kuwo?.userId`), '803')
      }
      assert.deepEqual(await multiple.evaluate(`window.catalogAccountIpc.calls.filter(call => call.command.endsWith('_logout'))
        .map(call => [call.command, call.platform])`), [
        ['tuneweave_logout', 'kugou'], ['tuneweave_logout', 'kugou'], ['tuneweave_logout', 'kuwo'],
        ...publicMusicPlatforms.map(platform => ['tuneweave_catalog_logout', platform]),
      ])
      assert.deepEqual(await multiple.evaluate(profiles), {})
      assert.equal(await multiple.evaluate(lists), before)
      assert.ok(await multiple.evaluate(`${menu}.innerText.includes('访客')`))
    } finally {
      enablePublicMusicPlatforms = false
    }
  }
  console.log('通过双材质七平台头像菜单的独立退出、失败重试、键盘焦点、授权撤销与歌单保留')
}

// 从单个卡片进入共享平台连接弹窗，账号操作已平铺可直接点击。
async function openPlatformOptions(page, platform) {
  await page.click(platformOptions(platform))
  await page.wait('共享平台连接弹窗已打开', `!!${platformConnectionDialog}`)
  await expandPlatformOptions(page)
}

// 保持已打开的弹窗，确认账号操作区直接可见且没有折叠开关。
async function expandPlatformOptions(page) {
  await page.wait('账号操作直接可见且无折叠开关', `!!${platformConnectionDialog} && !${platformOptionsToggle}`)
}

// 两种玻璃材质使用同一实际页面，验证能力过滤、卡片排列与点击后的搜索来源。
async function checkPlatformConnections() {
  const legacy = await open(1280, 780, 'frosted', {})
  await legacy.navigate('/connect')
  await legacy.wait('旧服务的三个账号平台仍在', `${platformCards}.length === 3`)
  assert.deepEqual(await legacy.evaluate(`${platformCards}.map(card => card.dataset.platCard)`), Object.keys(platforms))
  assert.equal(await legacy.evaluate(`${sidebarAccountCount}?.textContent.replace(/\\s/g, '')`), '0/3')
  assert.match(await legacy.evaluate(`${sidebarAccountCount}?.dataset.nativeTooltip`), /3 个可用音乐平台/)
  assert.equal(await legacy.evaluate(platformAccountCount), '0/3')
  await legacy.click(platformOptions('netease'))
  await legacy.wait('旧服务仍可打开统一平台连接入口', `!!${platformConnectionDialog}`)
  assert.equal(await legacy.evaluate(`!!(${control('授权网易云账号歌单', platformConnectionDialog)})`), false)
  const loginMode = connectionMode('login')
  const profileMode = connectionMode('profile')
  await legacy.wait('共享连接胶囊默认选中登录平台', `${loginMode}?.getAttribute('aria-pressed') === 'true'`)
  await legacy.evaluate(`${loginMode}.focus()`)
  await legacy.key('ArrowRight')
  await legacy.wait('右方向键切换并聚焦主页链接', `${profileMode}?.getAttribute('aria-pressed') === 'true' &&
    document.activeElement === ${profileMode} && !!${select('#platform-connection-dialog input[type="text"]')}`)
  await legacy.key('ArrowLeft')
  await legacy.wait('左方向键返回扫码方式并保持聚焦', `${loginMode}?.getAttribute('aria-pressed') === 'true' &&
    document.activeElement === ${loginMode}`)
  await legacy.key('Escape')

  enablePublicMusicPlatforms = true
  const expectedPlatforms = [...Object.keys(platforms), ...publicMusicPlatforms]
  const identifierLabels = { bilibili: '搜索 B 站音频编号或链接', soda: '搜索汽水音乐歌曲编号或链接' }
  try {
    for (const theme of ['frosted', 'liquid']) {
      const page = await open(1400, 860, theme, {
        kuwo: { userId: '907', syncedAt: 2, displayName: '酷我账号' },
      })
      await page.navigate('/connect')
      const material = select(theme === 'liquid' ? '.liquid-win' : '.glass-win')
      await page.wait('当前服务的七个已接入平台和对应玻璃材质可用 ' + theme,
        `${connectionPanel}?.getClientRects().length && ${material} && ${platformCards}.length === 7 && ${sidebarAccountCount}?.textContent.replace(/\\s/g, '') === '1/3'`)
      assert.deepEqual(await page.evaluate(`${platformCards}.map(card => card.dataset.platCard)`), expectedPlatforms)
      assert.match(await page.evaluate(`${sidebarAccountCount}?.dataset.nativeTooltip`), /7 个可用音乐平台/)
      assert.equal(await page.evaluate(platformAccountCount), '1/3')
      const artworkReady = `${platformCards}.every(card => {
        const logo = card.querySelector('.plat-logo')
        const surface = getComputedStyle(card)
        const hasArtwork = logo?.matches('svg') || (logo?.matches('img') && logo.naturalWidth > 0 && logo.src.endsWith('/' + card.dataset.platCard + '.png'))
        return hasArtwork && card.classList.contains('import-surface') && !!card.querySelector('.platform-caption') && (surface.backgroundColor !== 'rgba(0, 0, 0, 0)' || surface.backgroundImage !== 'none')
      })`
      await page.wait('平台图标、状态和共享玻璃衬底完整 ' + theme, artworkReady)
      const layout = `(() => {
        const cards = ${platformCards}
        const boxes = cards.map(card => card.getBoundingClientRect())
        if (boxes.some(box => !box.width || box.left < -1 || box.right > innerWidth + 1)) return 0
        if (document.documentElement.scrollWidth > innerWidth + 1) return 0
        return boxes.filter(box => Math.abs(boxes[0].top - box.top) < 1).length
      })()`
      assert.equal(await page.evaluate(layout), 4, '宽窗以四列对齐紧凑卡片')
      assert.equal(await page.evaluate(`${platformCards}.every(card => card.querySelectorAll('.plat-btn').length === 1 && card.querySelectorAll('a,button').length === 1)`), true)
      assert.equal(await page.evaluate(`${platformCards}.filter(card => card.querySelector('[data-platform-options]')).length`), 3)
      assert.equal(await page.evaluate(`document.querySelectorAll('[data-platform-account]').length`), 0)
      if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1')
        await page.screenshot('platform-connections-' + theme + '-wide', artworkReady)

      const moreOptions = platformOptions('netease')
      await page.evaluate(`${moreOptions}.focus()`)
      await page.key('Enter')
      await page.wait('键盘可打开共享平台连接弹窗', `!!${platformConnectionDialog}`)
      await page.key('Escape')
      await page.wait('关闭平台连接后焦点恢复', `!${platformConnectionDialog} && document.activeElement === ${moreOptions}`)

      await page.click(platformOptions('kuwo'))
      await page.wait('已关联酷我打开共享连接弹窗', `!!${platformConnectionDialog}`)
      assert.equal(await page.evaluate(`!!(${control('查看歌单', platformConnectionDialog)})`), false)
      await page.key('Escape')
      await page.wait('已收起已关联酷我面板', `!${platformConnectionDialog}`)

      await page.resize(620, 690)
      await page.wait('窄窗平台卡片自动折行且无横向溢出 ' + theme, `${layout} >= 1 && ${layout} <= 2`)
      if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1')
        await page.screenshot('platform-connections-' + theme + '-narrow', artworkReady)

      for (const platform of publicMusicPlatforms) {
        await page.click(select(`[data-platform-search="${platform}"]`))
        const pressed = select(`[data-panel="search"] [data-active-source="${platform}"]`)
        await page.wait('公开曲库卡片打开对应歌曲搜索 ' + platform,
          `location.hash === '#/search?platform=${platform}&kind=tracks' && !!${pressed}`)
        if (identifierLabels[platform]) {
          const input = select(`input[data-search-input][aria-label="${identifierLabels[platform]}"]`)
          await page.wait('编号或链接搜索输入与平台一致 ' + platform, `!!${input}`)
        }
        if (theme === 'frosted') {
          const input = select('[data-top-search][data-search-input]')
          const { query } = publicPlatformQueries[platform]
          await page.evaluate(`{
            const input = ${input}; input.focus(); input.value = ${JSON.stringify(query)};
            input.dispatchEvent(new InputEvent('input', { bubbles: true }));
          }`)
          await page.key('Enter')
          await page.wait('搜索通过面板选中的公开平台请求 ' + platform,
            `!!${select(`[data-panel="search"] button[aria-label="播放《歌曲 平台入口 ${platform}》"]`)}`)
          assert.ok(requests.some(request => request.platform === platform && request.api === 'search' && !request.first && request.query === query))
        }
        await page.navigate('/connect')
      }
    }
    assert.ok(!requests.some(request => publicMusicPlatforms.includes(request.platform) && request.api === 'auth'))
    console.log('通过七平台能力发现、侧栏账号计数与总量提示、旧网关回退、双材质宽窄布局、共享弹窗焦点和公开曲库搜索跳转')
  } finally {
    enablePublicMusicPlatforms = false
  }
}

// 旧网关扫码后丢失一次状态响应，确认仍可关联资料，关闭或过期后不会再关联旧身份。
async function checkKugouQrRecovery() {
  const image = select('#platform-connection-dialog [data-platform-qr-image]')
  const preview = select('[data-platform-qr-phase="scanned"] [data-platform-qr-scan-preview]')
  const retry = control('重新获取二维码', platformConnectionDialog)
  const favoriteMode = connectionMode('favorites')
  const saved = "JSON.parse(localStorage.getItem('miraiMusic.publicPlatformProfiles.v1'))?.kugou"
  const profile = { userId: '805', displayName: '酷狗扫码样本', avatarUrl: null }
  const first = 'K'.repeat(43)
  const expired = 'E'.repeat(43)
  const fresh = 'F'.repeat(43)
  for (const theme of ['frosted', 'liquid']) {
    const accountAuth = [200, { platforms: [] }]
    const page = await open(940, 680, theme, {}, [], 'catalog-accounts', accountAuth)
    if (theme === 'liquid') await page.reduceMotion()
    const calls = []
    // 实际酷狗回执可以只有已扫码状态，预览存在时也须保留到确认。
    const scanPreview = theme === 'liquid' ? { displayName: profile.displayName } : undefined
    const polls = [{ status: 'scanned', scanPreview }, 'offline', 'interrupted', { status: 'authorized', profile }]
    const expected = []
    // 撤销请求独立发送，等浏览器交给拦截器后再核对每次创建、查询与唯一一次回收。
    async function expectClosed(sessionId, checks) {
      expected.push(['create', sessionId], ...Array(checks).fill(['status', sessionId]), ['cancel', sessionId])
      for (const end = Date.now() + 2000; calls.length < expected.length && Date.now() < end;) await delay(25)
      assert.deepEqual(calls, expected)
    }
    kugouQrFixture = { calls, polls, sessions: [first, expired, fresh] }
    try {
      await page.navigate('/connect')
      await page.click(platformOptions('kugou'))
      await page.wait('未开通桌面账号时也能获取酷狗二维码', `${image}?.naturalWidth > 0 && !${favoriteMode}`)
      await page.evaluate(`window.originalKugouQr = ${image}.src`)
      const reconnecting = `${qrStatus}?.textContent.includes('已扫码，正在重新查询') && ${image}?.src === window.originalKugouQr &&
        ${scanPreview ? `${preview}?.textContent.includes('酷狗扫码样本')` : `!${preview}`} && !(${saved}) && !(${retry})`
      await page.wait('扫码后断线仍保留原二维码与已扫码预览', reconnecting)
      if (process.env.MIRAI_CAPTURE_KUGOU_QR === '1') await page.screenshot('kugou-qr-reconnect-' + theme, reconnecting)
      if (theme === 'frosted') {
        await page.wait('同一会话恢复后只关联已确认的公开身份', `!${platformConnectionDialog} &&
          (${saved})?.userId === '805' && ${platformOptions('kugou')}?.textContent.includes('酷狗扫码样本') &&
          ${select('.notification-toast')}?.textContent.includes('未提供歌单同步')`)
        await expectClosed(first, 4)
        continue
      }

      await page.key('Escape')
      await page.wait('关闭重连中的扫码弹窗并恢复入口焦点', `!${platformConnectionDialog} && document.activeElement === ${platformOptions('kugou')}`)
      await delay(2000)
      await expectClosed(first, 2)
      assert.equal(await page.evaluate(`!!(${saved})`), false, '关闭后不再查询和保存已扫码身份')
      polls.splice(0, polls.length, { status: 'expired' }, 'mismatch')
      await page.key('Enter')
      await page.wait('过期后清除二维码并允许重新获取', `!${image} && ${qrStatus}?.textContent.includes('过期') && !!(${retry})`)
      await expectClosed(expired, 1)
      accountAuth[1].platforms.push('kugou')
      await page.evaluate(`(${retry}).focus()`)
      await page.key('Enter')
      await page.wait('键盘重试后恢复播放与收藏入口，同时只生成新的网关二维码',
        `${image}?.naturalWidth > 0 && !!${favoriteMode} && !(${retry}) && window.catalogAccountIpc.legacyBegins.length === 0`)
      await page.wait('账号冲突立即终止，不自动重试或关联',
        `!${image} && ${qrStatus}?.textContent.includes('未能确认有效账号') && !!(${retry}) && !(${saved})`)
      await page.key('Escape')
      await page.wait('关闭重试后生成的二维码', `!${platformConnectionDialog}`)
      await expectClosed(fresh, 1)
    } finally {
      kugouQrFixture = undefined
    }
  }
  console.log('通过酷狗扫码后断线重查、原会话确认、关闭撤销、过期键盘重试与账号能力恢复')
}

// 重新扫码补齐头像，只在选择弹窗明确提交后读取被选歌单的曲目。
async function checkKugouQrLibrary() {
  const profile = { userId: '805', displayName: '概念版样本', avatarUrl: 'http:' + kugouTestAvatar }
  const linked = { kugou: { ...profile, avatarUrl: null, syncedAt: 1 } }
  const local = playlist('kuwo', '660', '其他平台歌单')
  const saved = "JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1'))"
  const savedProfile = "JSON.parse(localStorage.getItem('miraiMusic.publicPlatformProfiles.v1'))?.kugou"
  const avatar = select('[data-account-menu] .account-avatar img')
  const menuAvatar = select('.account-bubble .identity-icon img')
  const secureAvatar = JSON.stringify('https:' + kugouTestAvatar)
  const details = select('[data-panel="playlist"].active')

  // 账号歌单没有公开分享链接，曲目使用酷狗的哈希标识。
  function accountPlaylist(kind, id, title) {
    const item = playlist('kugou', `cloudlist:805:${kind}:${id}`, title, 1, 1)
    item.sourceUrl = ''
    item.tracks[0].id = id.repeat(32)
    item.tracks[0].sourceUrl = 'https://www.kugou.com/song/#hash=' + item.tracks[0].id
    return item
  }
  const created = accountPlaylist(0, '1', '自建云歌单')
  const collected = accountPlaylist(1, '2', '收藏云歌单')
  collected.tracks[0].title += '.mp3'
  collected.tracks.unshift({
    platform: 'kugou', id: 'unavailable:805:1:2:13', title: '此歌曲暂不可用',
    artists: [], album: null, durationMs: null, coverUrl: null, sourceUrl: '', metadataUnavailable: true,
  })
  collected.total = collected.pageSize = collected.tracks.length
  const original = { ...created, title: '已保存的旧版' }
  const previous = [local, original]
  const picker = select('#platform-playlist-selection[open]:not([data-closing])')
  const update = select('input[aria-label="选择更新 自建云歌单"]')
  const add = select('input[aria-label="选择导入 收藏云歌单"]')
  const commit = control('导入 / 更新所选', picker)
  const toggle = control('全选 / 取消本页', picker)
  const retry = control('重试未完成项（1）', picker)
  const first = select(`.sidebar [data-custom="kugou:${created.id}"]`)
  const second = select(`.sidebar [data-custom="kugou:${collected.id}"]`)
  const hasAvatar = `${avatar}?.naturalWidth > 0 && ${avatar}.src === ${secureAvatar}`
  const previouslySaved = `${saved}.find(item => item.id === '${created.id}')`

  for (const scenario of ['some', 'all', 'dismiss', 'cancel', 'expired', 'empty', 'legacy', 'mismatch']) {
    const theme = ['all', 'cancel', 'empty'].includes(scenario) ? 'liquid' : 'frosted'
    const page = await open(1020, 680, theme, linked, previous, 'catalog-accounts', [200, { platforms: [] }])
    if (theme === 'liquid') await page.reduceMotion()
    const before = requests.length
    const sessionId = 'S'.repeat(43)
    const calls = []
    const expected = [['create', sessionId], ['status', sessionId], ['playlists', sessionId]]
    const pending = Promise.withResolvers()
    const playlists = [created, collected].map(({ id, title, coverUrl, total }) => ({ id, title, coverUrl, trackCount: total }))
    if (scenario === 'some')
      playlists.splice(1, 0, ...Array.from({ length: 19 }, (_, i) => ({
        id: `cloudlist:805:0:${i + 3}`, title: `未选择的歌单 ${i + 1}`, coverUrl: null, trackCount: 4,
      })))
    if (scenario === 'empty') playlists.length = 0
    const directory = { userId: profile.userId, playlistIds: playlists.map(item => item.id), playlists }
    if (scenario === 'legacy') delete directory.playlists
    if (scenario === 'mismatch') directory.userId = '806'
    const responses = new Map([
      [created.id, scenario === 'all' ? [502, { detail: { code: 'upstream_error' } }] : [200, created]],
      [collected.id, scenario === 'cancel' ? pending.promise : scenario === 'expired' ? [403, { detail: { code: 'auth_expired' } }] : [200, collected]],
    ])
    kugouQrFixture = {
      calls, sessions: [sessionId], polls: [{ status: 'authorized', profile, kugouLibrary: true }], directory, responses,
    }
    try {
      await page.navigate('/connect')
      await page.click(platformOptions('kugou'))
      await page.wait('扫码前说明导入范围由用户选择', `${platformConnectionDialog}?.textContent.includes('扫码后选择要导入的歌单')`)
      await page.wait('手机确认后只保存头像资料', `!${platformConnectionDialog} && ${hasAvatar} &&
        (${savedProfile})?.avatarUrl === ${secureAvatar}`)
      if (scenario === 'legacy' || scenario === 'mismatch') {
        const message = scenario === 'legacy' ? '更新' : '目录读取失败'
        await page.wait('旧版只有编号或目录账号不符时提示并终止', `!${picker} &&
          ${select('.notification-toast')}?.textContent.includes('${message}')`)
      } else {
        await page.wait('进入歌单选择时默认不勾选且不能提交', `!!${picker} && (${commit})?.disabled &&
          Number(getComputedStyle(${commit}).opacity) < 0.7 && !${picker}.querySelector('input:checked')`)
        assert.equal(await page.evaluate(`getComputedStyle(${picker}).backgroundImage.includes('gradient')`), theme === 'liquid')
        assert.deepEqual(calls, expected, '打开目录不能提前读取曲目或释放本次授权')
        assert.deepEqual(await page.evaluate(saved), previous, '登录不改变原有歌单')
        if (scenario === 'empty') {
          await page.wait('空目录可关闭且无法全选', `${picker}.textContent.includes('没有可选择的酷狗歌单') && (${toggle})?.disabled`)
          await page.click(control('关闭歌单选择', picker))
        } else {
          await page.wait('已导入的歌单标为可更新', `!!${update} && !${update}.checked`)
          if (scenario === 'some') {
            if (process.env.MIRAI_CAPTURE_MULTISELECT === '1') await page.screenshot('kugou-select-frosted', `!!${update}`)
            await page.resize(600, 520)
            await page.click(control('下一页', picker))
            await page.wait('只显示目录第二页的收藏歌单', `!!${add} && !${update} && ${picker}.innerText.includes('2 首')`)
            await page.click(add)
            await page.click(control('上一页', picker))
            await page.wait('翻页后仍只选中收藏歌单', `!!${update} && !${update}.checked && ${picker}.innerText.includes('已选 1 份')`)
          } else if (scenario === 'all') {
            await page.click(toggle)
            await page.wait('全选包含已保存和未保存歌单', `${update}?.checked && ${add}?.checked`)
            if (process.env.MIRAI_CAPTURE_MULTISELECT === '1') await page.screenshot('kugou-select-liquid', `${update}?.checked && ${add}?.checked`)
            await page.click(toggle)
            await page.wait('取消全选后禁用提交', `!${update}.checked && !${add}.checked && (${commit})?.disabled`)
            await page.click(toggle)
          } else if (scenario === 'cancel' || scenario === 'expired') await page.click(add)
          assert.deepEqual(calls, expected, '只勾选或翻页不请求曲目')
          if (scenario !== 'dismiss') {
            await page.click(commit)
            if (scenario === 'all') expected.push(['playlist', sessionId, created.id])
            expected.push(['playlist', sessionId, collected.id])
            if (scenario === 'cancel') {
              for (const end = Date.now() + 3000; calls.length < expected.length && Date.now() < end;) await delay(25)
              assert.deepEqual(calls, expected)
            } else if (scenario === 'expired') {
              await page.wait('会话过期时显示未完成数量和重新扫码入口', `${picker}?.textContent.includes('扫码授权已过期') &&
                ${picker}.textContent.includes('剩余 1 份') && !!(${control('重新扫码', picker)}) && !(${retry}) && (${commit})?.disabled`)
            } else {
              if (scenario === 'all') {
                await page.wait('更新失败保留旧歌单，继续导入其余项', `!!(${retry}) && ${update}?.checked &&
                  ${previouslySaved}?.title === '已保存的旧版' && ${saved}.length === 3`)
                await page.click(update)
                await page.wait('取消勾选不再重试该项', `!(${retry}) && (${commit})?.disabled`)
                await page.click(update)
                await page.wait('重新勾选后可以重试', `!!(${retry})`)
                responses.set(created.id, [200, created])
                await page.click(retry)
                expected.push(['playlist', sessionId, created.id])
                await page.wait('只重试失败的歌单并原位更新', `${previouslySaved}?.title === '自建云歌单' && !(${retry})`)
              }
              await page.wait('所选歌单保存后清空勾选', `${saved}.length === 3 && !${picker}.querySelector('input:checked') && (${commit})?.disabled`)
            }
          }
          await page.key('Escape')
        }
        await page.wait('关闭选择弹窗', `!${picker}`)
      }
      for (const end = Date.now() + 3000; calls.at(-1)?.[0] !== 'cancel' && Date.now() < end;) await delay(25)
      pending.resolve([200, collected])
      if (scenario === 'cancel') await delay(150)
      assert.deepEqual(calls, [...expected, ['cancel', sessionId]], '只按确认的范围读取曲目并且只回收一次授权')
      const loginRequests = requests.slice(before).filter(r => r.platform === 'kugou' && r.first === 'qr')
      assert.ok(loginRequests[0]?.libraryOptIn && loginRequests.every(r => !r.hasAuthorization))
      assert.equal(await page.evaluate(`JSON.stringify([localStorage, sessionStorage]).includes('${sessionId}')`), false)
      if (scenario !== 'some' && scenario !== 'all') {
        assert.deepEqual(await page.evaluate(saved), previous, '未提交或已取消时不写入任何歌单')
        continue
      }
      if (scenario === 'some') assert.deepEqual(await page.evaluate(previouslySaved), original, '未选中的歌单保留原副本')
      assert.deepEqual(await page.evaluate(`${saved}.map(item => item.id)`), [local.id, created.id, collected.id])
      await page.resize(1020, 680)
      const firstName = scenario === 'all' ? created.title : original.title
      const restored = `${hasAvatar} && ${first}?.textContent.includes('${firstName}') && ${second}?.textContent.includes('收藏云歌单')`
      await page.wait('已导入的歌单显示在侧栏', restored)
      await page.hover(select('[data-account-menu] .account-avatar'))
      await page.wait('账号气泡加载同一张头像', `${menuAvatar}?.naturalWidth > 0 && ${menuAvatar}.src === ${secureAvatar}`)
      await page.reload()
      await page.wait('重载后保留头像和两张歌单', restored)
      const start = requests.length
      await page.click(second)
      await page.wait('打开收藏歌单时曲名去除文件后缀', `${details}?.querySelector('.track-row-play:not(:disabled) b')?.textContent === '歌曲 收藏云歌单'`)
      await page.wait('不可用条目保留原位置并禁用播放', `${details}?.querySelector('.track-row-play:disabled')?.textContent.includes('此歌曲暂不可用')`)
      await page.resize(600, 520)
      await page.click(select('[data-compact-playlists] .choice-trigger'))
      await page.click(select(`[data-choice="kugou:${created.id}"]`))
      await page.wait('从窄窗侧栏打开自建歌单', `${details}?.innerText.includes('歌曲 自建云歌单')`)
      assert.ok(!requests.slice(start).some(r => r.platform === 'kugou' &&
        (r.api === 'playlists' || r.first === 'qr')), '本机账号歌单不能再按公开编号读取或重用扫码流程')
    } finally {
      pending.resolve([200, collected])
      kugouQrFixture = undefined
    }
  }
  console.log('通过酷狗概念版双材质头像、跨页勾选、全选、失败重试、取消、重载、占位、空目录与旧网关兼容')
}

// 账号能力和公开曲库分别由网关声明。故障、待探测和未配置平台仍可从平台卡搜索。
async function checkAccountAvailability() {
  enablePublicMusicPlatforms = true
  const catalogLoginCards = `[...document.querySelectorAll('[data-panel="connect"] [data-platform-account]')].map(button => button.dataset.platformAccount)`
  const visibleAccountRatio = `${sidebarAccountCount}?.textContent.replace(/\\s/g, '')`
  const publicQr = select('#platform-connection-dialog img[alt*="登录二维码"]')
  const favoriteMode = connectionMode('favorites')
  const unsupportedHttp = [
    [404, { detail: 'Not Found' }],
    [503, { detail: { code: 'upstream_error' } }],
  ]
  // 平台卡的替代动作可用键盘操作，并真正进入对应平台的公开曲库。
  async function openPublicSearch(page, platform) {
    const entry = select(`[data-plat-card="${platform}"] [data-platform-search="${platform}"]`)
    await page.wait('没有账号能力时仍有可用的公开曲库入口 ' + platform,
      `!!${entry} && !${entry}.disabled && !${entry}.getAttribute('aria-haspopup')`)
    await page.evaluate(`${entry}.focus()`)
    await page.key('Enter')
    await page.wait('公开曲库入口从键盘直达当前平台 ' + platform,
      `location.hash === '#/search?platform=${platform}&kind=tracks' && !${platformConnectionDialog} &&
      !!${select(`[data-panel="search"] [data-active-source="${platform}"]`)}`)
    await page.navigate('/connect')
  }
  // 打开资料与歌单扫码，不应自动退到未配置的桌面播放与收藏登录。
  async function checkLegacyKugou(page, nativeAvailable) {
    await page.click(platformOptions('kugou'))
    await page.wait('酷狗资料与歌单扫码不依赖桌面连接配置', `${publicQr}?.naturalWidth > 0`)
    assert.equal(await page.evaluate(`!!${favoriteMode}`), nativeAvailable)
    await page.key('Escape')
    await page.wait('已关闭旧平台连接', `!${platformConnectionDialog}`)
  }
  // 公开链接和关闭面板不发起原生验证，尤其不会尝试发送验证码。
  async function expectNoNativeVerification(page) {
    assert.equal(await page.evaluate(`window.catalogAccountIpc.legacyBegins.length === 0 &&
      !window.catalogAccountIpc.calls.some(call => call.command === 'tuneweave_catalog_begin_login' || call.action === 'send_sms')`), true)
  }
  try {
    for (const response of unsupportedHttp) {
      const start = requests.length
      const page = await open(1020, 680, 'frosted', {}, [], 'catalog-accounts', response)
      await page.navigate('/connect')
      for (const end = Date.now() + 8000; !requests.slice(start).some(request => request.platform === 'platforms' && request.api === 'account-auth') && Date.now() < end;)
        await delay(30)
      assert.ok(requests.slice(start).some(request => request.platform === 'platforms' && request.api === 'account-auth'))
      await page.wait('账号配置接口不可用时七张卡片可见，但仅三家可关联', `${platformCards}.length === 7 &&
        ${visibleAccountRatio} === '0/3' && ${platformAccountCount} === '0/3'`)
      assert.deepEqual(await page.evaluate(catalogLoginCards), [])
      for (const platform of publicMusicPlatforms) await openPublicSearch(page, platform)
      await checkLegacyKugou(page, false)
      await page.click(platformOptions('netease'))
      await page.wait('网易云公开扫码不受桌面配置接口影响', `${publicQr}?.naturalWidth > 0`)
      await page.key('Escape')
      await page.wait('关闭网易云公开扫码', `!${platformConnectionDialog}`)
      await expectNoNativeVerification(page)
    }

    const capabilities = Promise.withResolvers()
    try {
      const page = await open(1020, 680, 'liquid', {
        kuwo: { userId: '907', syncedAt: 2, displayName: '酷我账号' },
      }, [], 'catalog-accounts', capabilities.promise)
      await page.navigate('/connect')
      await page.wait('网关还在探测时先提供公开入口并保留已关联数据', `${platformCards}.length === 7 &&
        ${visibleAccountRatio} === '1/3' && ${platformAccountCount} === '1/3'`)
      assert.deepEqual(await page.evaluate(catalogLoginCards), [])
      await openPublicSearch(page, 'qq')
      capabilities.resolve([200, { platforms: ['kugou', 'bilibili', 'migu'] }])
      await page.wait('已配置的 B 站和咪咕才提供账号入口，页内和侧栏分母同步', `${catalogLoginCards}.join() === 'bilibili,migu' &&
        ${visibleAccountRatio} === '1/5' && ${platformAccountCount} === '1/5'`)
      await openPublicSearch(page, 'soda')
      await checkLegacyKugou(page, true)
      await page.click(platformOptions('kuwo'))
      await page.wait('酷我没有桌面配置时保留已关联的公开资料入口', `${platformConnectionDialog}?.querySelector('input[type="text"]')?.value === '907'`)
      assert.equal(await page.evaluate(`!!${favoriteMode}`), false)
      await page.key('Escape')
      await page.wait('已关闭酷我公开资料', `!${platformConnectionDialog}`)
      await expectNoNativeVerification(page)
      await page.click(select('[data-platform-account="bilibili"]'))
      await page.wait('已配置的 B 站保留可用登录弹窗并能自动取码',
        `${platformConnectionDialog}?.querySelector('img[data-catalog-qr]')?.naturalWidth > 0`)
      await page.key('Escape')
      await page.wait('已关闭 B 站扫码', `!${platformConnectionDialog}`)
    } finally {
      capabilities.resolve([503, { detail: { code: 'upstream_error' } }])
    }
    console.log('通过账号能力旧服、故障、探测中与部分配置时的入口降级、账号计数及无原生验证请求')
  } finally {
    enablePublicMusicPlatforms = false
  }
}

// 复用真实页面、键盘和弹窗，仅替换原生 IPC，覆盖四种登录及事务取消。
async function checkCatalogAccountLogin() {
  enablePublicMusicPlatforms = true
  const dialog = platformConnectionDialog
  const start = select('[data-catalog-login-start]')
  const code = select('[data-catalog-code]')
  const phone = select('[data-catalog-phone]')
  const answer = select('[data-catalog-image-answer]')
  const qrImage = select('#platform-connection-dialog img[data-catalog-qr]')
  const qrIsReady = `${qrImage}?.naturalWidth > 0 && ${qrImage}.src.startsWith('data:image/svg+xml;base64,')`
  const beginRequests = platform => `window.catalogAccountIpc.calls.filter(call => call.command === 'tuneweave_catalog_begin_login' && call.platform === ${JSON.stringify(platform)})`
  const cancelled = (platform, index) => `window.catalogAccountIpc.calls.some(call => call.command === 'tuneweave_catalog_cancel_login' &&
    call.flowId === ${beginRequests(platform)}[${index}]?.flowId && call.platform === ${JSON.stringify(platform)})`
  const action = id => select(`[data-catalog-action="${id}"]`)
  const trigger = platform => select(`[data-platform-account="${platform}"]`)
  const connected = (platform, name) => `${select(`[data-plat-card="${platform}"]`)}?.innerText.includes(${JSON.stringify(name)})`
  try {
    const page = await open(940, 680, 'liquid', {}, [], 'catalog-accounts')
    await page.navigate('/connect')
    await page.reduceMotion()
    await page.wait('桌面七个平台均可进入账号连接', `${platformCards}.length === 7 && document.querySelectorAll('[data-platform-account]').length === 4 &&
      ${sidebarAccountCount}?.textContent.replace(/\\s/g, '') === '0/7'`)
    assert.equal(await page.evaluate(platformAccountCount), '0/7')
    assert.equal(await page.evaluate(`${platformCards}.every(card => card.querySelectorAll('.plat-btn').length === 1 && card.querySelectorAll('a,button').length === 1)`), true)
    // 填写隔离的模拟输入，不调用真实平台。
    async function fill(input, value) {
      await page.wait('等待认证表单', `!!${input}`)
      await page.evaluate(`{
        const input = ${input}; input.value = ${JSON.stringify(value)};
        input.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }`)
    }
    // 从平台卡片打开同一个连接面板，由平台决定验证启动方式。
    async function openAccount(platform) {
      const entry = publicMusicPlatforms.includes(platform) ? trigger(platform) : platformOptions(platform)
      await page.click(entry)
      const platformName = platforms[platform] ?? { qq: 'QQ 音乐', bilibili: 'B 站音频', migu: '咪咕音乐', soda: '汽水音乐' }[platform]
      await page.wait('统一账号弹窗切换到所选平台', `${dialog}?.querySelector('h2')?.textContent.includes(${JSON.stringify(platformName)})`)
    }
    // 关闭后同一原生对话框不会阻挡其他平台入口。
    async function closeAccount() {
      if (await page.evaluate(`!!${dialog}`)) await page.key('Escape')
      await page.wait('账号弹窗已收起', `!${dialog}`)
    }

    for (const platform of Object.keys(platforms)) {
      await openAccount(platform)
      if (platform === 'kugou') {
        const publicQrImage = select('#platform-connection-dialog img[alt*="登录二维码"]')
        await page.wait('酷狗资料与歌单入口自动取码，保留播放与收藏选项', `${publicQrImage}?.naturalWidth > 0 && ${noQrActionButtons} &&
          ${connectionMode('login')}?.textContent.includes('资料与歌单')`)
        await page.click(connectionMode('favorites'))
        const standard = kugouEdition('standard')
        const concept = kugouEdition('concept')
        const legacyBegins = `window.catalogAccountIpc.legacyBegins.filter(call => call.platform === 'kugou')`
        const editionImage = edition => select(`#platform-connection-dialog img[data-kugou-login-qr="${edition}"]`)
        const legacyCancelled = index => `window.catalogAccountIpc.legacyCancels.some(call => call.platform === 'kugou' && call.transactionId === ${legacyBegins}[${index}].transactionId)`
        await page.wait('酷狗标准版自动显示二维码', `${standard}?.getAttribute('aria-pressed') === 'true' &&
          ${editionImage('standard')}?.naturalWidth > 0 && ${legacyBegins}.length === 1 && ${noQrActionButtons}`)
        await page.evaluate(`${standard}.focus()`)
        await page.key('ArrowRight')
        await page.wait('酷狗右方向键换到概念版新码并取消原码', `document.activeElement === ${concept} &&
          ${concept}?.getAttribute('aria-pressed') === 'true' && ${editionImage('concept')}?.naturalWidth > 0 &&
          ${legacyBegins}.length === 2 && ${legacyCancelled(0)}`)
        await page.key('ArrowLeft')
        await page.wait('酷狗左方向键返回标准版并自动换码', `document.activeElement === ${standard} &&
          ${standard}?.getAttribute('aria-pressed') === 'true' && ${editionImage('standard')}?.naturalWidth > 0 &&
          ${legacyBegins}.length === 3 && ${legacyCancelled(1)}`)
        await page.key('Tab')
        await page.wait('键盘可以聚焦酷狗概念版', `document.activeElement === ${concept}`)
        await page.key('Enter')
        await page.wait('键盘选择酷狗概念版自动显示对应二维码', `${concept}?.getAttribute('aria-pressed') === 'true' &&
          ${editionImage('concept')}?.naturalWidth > 0 && ${legacyBegins}.length === 4 && ${legacyCancelled(2)} && ${noQrActionButtons}`)
        assert.deepEqual(await page.evaluate(`${legacyBegins}.map(call => [call.edition, call.forConceptFavorites])`),
          [['standard', false], ['concept', false], ['standard', false], ['concept', false]])
        if (process.env.MIRAI_CAPTURE_CATALOG_ACCOUNTS === '1')
          await page.screenshot('catalog-account-kugou-editions-liquid', `${editionImage('concept')}?.naturalWidth > 0`)
        await closeAccount()
        await page.wait('关闭酷狗面板撤销最后一张二维码', legacyCancelled(3))
      } else if (platform === 'kuwo') {
        await page.click(connectionMode('favorites'))
        const kuwoPhone = select('#platform-connection-dialog input[type="tel"]')
        const canCreate = select('#platform-connection-dialog input[type="checkbox"]')
        const sendCode = control('发送验证码', dialog)
        const kuwoSends = `window.catalogAccountIpc.legacyBegins.filter(call => call.platform === 'kuwo')`
        await fill(kuwoPhone, '13800138000')
        await page.wait('填写酷我手机号不发送短信且需勾选许可', `(${sendCode})?.disabled === true && ${kuwoSends}.length === 0`)
        await page.click(canCreate)
        assert.equal(await page.evaluate(`${kuwoSends}.length`), 0)
        await page.click(sendCode)
        await page.wait('用户点发送后才提交酷我短信请求', `${kuwoSends}.length === 1 &&
          !!${select('#platform-connection-dialog input[autocomplete="one-time-code"]')}`)
      }
      await closeAccount()
    }

    const qq = qqLoginMode('qq')
    const wechat = qqLoginMode('wechat')
    const qqBegins = beginRequests('qq')
    const noLoginSearch = `!${select('#platform-connection-dialog [data-platform-search]')} &&
      !(${control('搜索歌曲', dialog)}) && !(${control('打开音频', dialog)}) && !(${control('打开歌曲', dialog)})`
    await openAccount('qq')
    await page.wait('打开 QQ 即自动显示默认方式的二维码，不显示取码或搜索按钮',
      `${qrIsReady} && ${noQrActionButtons} && ${noLoginSearch} && ${qqBegins}.length === 1 && ${qqBegins}[0].mode === 'qq'`)
    await closeAccount()
    await page.wait('退出 QQ 扫码弹窗取消原事务', cancelled('qq', 0))

    await openAccount('qq')
    await page.wait('重新打开 QQ 只自动取一次默认二维码', `${qrIsReady} && ${qq}?.getAttribute('aria-pressed') === 'true' &&
      ${qqBegins}.length === 2 && ${qqBegins}[1].mode === 'qq'`)
    if (process.env.MIRAI_CAPTURE_CATALOG_ACCOUNTS === '1')
      await page.screenshot('catalog-account-qq-liquid', `${qrIsReady} && !!${wechat} && ${noQrActionButtons} && ${noLoginSearch}`)
    await page.evaluate(`${qq}.focus()`)
    await page.key('ArrowRight')
    await page.wait('QQ 右方向键自动换成微信二维码', `document.activeElement === ${wechat} && ${wechat}?.getAttribute('aria-pressed') === 'true' &&
      ${qrIsReady} && ${qqBegins}.length === 3 && ${qqBegins}[2].mode === 'wechat' && ${cancelled('qq', 1)}`)
    await page.key('ArrowLeft')
    await page.wait('QQ 左方向键自动换回 QQ 二维码', `document.activeElement === ${qq} && ${qq}?.getAttribute('aria-pressed') === 'true' &&
      ${qrIsReady} && ${qqBegins}.length === 4 && ${qqBegins}[3].mode === 'qq' && ${cancelled('qq', 2)}`)
    await page.key('Tab')
    await page.wait('键盘可聚焦 QQ 微信方式', `document.activeElement === ${wechat}`)
    await page.evaluate('window.catalogAccountIpc.holdQQPoll = false')
    await page.key('Enter')
    await page.wait('回车换微信二维码，等待扫码时不出现手动操作按钮', `${wechat}?.getAttribute('aria-pressed') === 'true' &&
      ${qq}?.getAttribute('aria-pressed') === 'false' && ${qrIsReady} && ${noQrActionButtons} &&
      ${qqBegins}.length === 5 && ${qqBegins}[4].mode === 'wechat' && ${cancelled('qq', 3)}`)
    await page.evaluate('window.catalogAccountIpc.release()')
    await page.wait('QQ 回读身份显示在平台卡片', connected('qq', 'QQ 样本'))
    assert.equal(await page.evaluate(`new Set(${qqBegins}.map(call => call.flowId)).size`), 5)
    await closeAccount()

    const bilibiliBegins = beginRequests('bilibili')
    await openAccount('bilibili')
    await page.wait('打开 B 站即渲染二维码，不出现手动二维码控件或搜索链接', `${qrIsReady} && ${noQrActionButtons} && ${noLoginSearch}`)
    assert.equal(await page.evaluate(`${bilibiliBegins}.length`), 1)
    if (process.env.MIRAI_CAPTURE_CATALOG_ACCOUNTS === '1')
      await page.screenshot('catalog-account-bilibili-qr-liquid', qrIsReady)
    await page.wait('B 站授权回调可控', 'window.catalogAccountIpc.delayed')
    await closeAccount()
    await page.wait('关闭弹窗只取消该次 B 站事务', cancelled('bilibili', 0))
    await page.evaluate('window.catalogAccountIpc.release()')
    assert.equal(await page.evaluate(connected('bilibili', 'B 站样本')), false)

    await page.evaluate('window.catalogAccountIpc.failNextBilibiliBegin = true')
    await openAccount('bilibili')
    await page.wait('自动获取失败只提示关闭重开，不提供取码按钮', `!${qrImage} && ${noQrActionButtons} &&
      ${bilibiliBegins}.length === 2 && ${qrStatus}?.innerText.includes('关闭后重新打开可重试')`)
    await closeAccount()
    await page.evaluate('window.catalogAccountIpc.delayBilibiliBegin = true')
    await openAccount('bilibili')
    await page.wait('关闭重开只请求一次，加载时无取码按钮', `window.catalogAccountIpc.waitingForBilibiliBegin &&
      ${bilibiliBegins}.length === 3 && !${qrImage} && ${noQrActionButtons}`)
    await closeAccount()
    await page.wait('关闭时可取消尚未返回二维码的事务', cancelled('bilibili', 2))
    await page.evaluate('window.catalogAccountIpc.delayBilibiliBegin = false; window.catalogAccountIpc.delayBilibili = false')
    await openAccount('bilibili')
    await page.wait('快速重新打开只获取一张新的二维码', `${qrIsReady} && ${bilibiliBegins}.length === 4`)
    await page.evaluate('window.catalogAccountIpc.release()')
    await page.wait('重新扫码只接受本次 B 站身份', connected('bilibili', 'B 站样本'))
    await closeAccount()
    await openAccount('bilibili')
    const biliAccount = select('#platform-connection-dialog [data-catalog-account]')
    await page.wait('已登录后重开 B 站只显示当前账号', `${biliAccount}?.innerText.includes('B 站样本') && !${start}`)
    assert.equal(await page.evaluate(`${bilibiliBegins}.length`), 4)
    assert.equal(await page.evaluate(`new Set(${bilibiliBegins}.map(call => call.flowId)).size`), 4)
    await closeAccount()

    const sodaBegins = beginRequests('soda')
    await page.evaluate('window.catalogAccountIpc.expireNextSodaPoll = true')
    await openAccount('soda')
    await page.wait('汽水打开时自动出码，没有手动取码或搜索控件', `${qrIsReady} && ${noQrActionButtons} && ${noLoginSearch} && ${sodaBegins}.length === 1`)
    await page.wait('汽水二维码过期只提示关闭重开', `!${qrImage} && ${qrStatus}?.innerText.includes('关闭后重新打开可重试') &&
      ${noQrActionButtons} && ${sodaBegins}.length === 1`)
    await closeAccount()
    await openAccount('soda')
    await page.wait('重新打开汽水仅自动取一次二维码', `${qrIsReady} && ${sodaBegins}.length === 2`)
    await page.wait('汽水扫码后进入原事务二次短信验证', `!!${action('send_sms')}`)
    assert.equal(await page.evaluate(`${sodaBegins}.length`), 2)
    assert.equal(await page.evaluate(`!!${start}`), false)
    assert.equal(await page.evaluate(`window.catalogAccountIpc.calls.some(call => call.platform === 'soda' && call.action === 'send_sms')`), false)
    await page.click(action('send_sms'))
    await fill(code, '123456')
    await page.click(action('submit_sms'))
    await page.wait('汽水验证码确认显示账号', connected('soda', '汽水样本'))
    const sodaRequests = await page.evaluate(`window.catalogAccountIpc.calls.filter(call => call.platform === 'soda' &&
      (call.action === 'send_sms' || call.action === 'submit_sms')).map(call => call.flowId)`)
    assert.deepEqual(sodaRequests, await page.evaluate(`[${sodaBegins}[1].flowId, ${sodaBegins}[1].flowId]`))
    await closeAccount()

    await openAccount('migu')
    await page.wait('咪咕登录不附带搜索，空手机号时不可发送短信', `${start}?.disabled === true && ${noLoginSearch}`)
    assert.equal(await page.evaluate(`${beginRequests('migu')}.length`), 0)
    await fill(phone, '13800138000')
    await page.click(start)
    await fill(answer, '8')
    await page.click(action('submit_image'))
    await page.wait('图形验证码错误后可以重新填写', `${answer}?.value === '' && document.body.innerText.includes('图形验证码不正确')`)
    await fill(answer, '9')
    await page.click(action('submit_image'))
    await fill(code, '123456')
    await page.click(action('submit_sms'))
    await page.wait('咪咕完成图形验证和短信后显示账号', connected('migu', '咪咕样本'))
    await closeAccount()
    assert.equal(await page.evaluate(platformAccountCount), '4/7')
    assert.equal(await page.evaluate(`${sidebarAccountCount}?.textContent.replace(/\\s/g, '')`), '4/7')
    assert.match(await page.evaluate(`${sidebarAccountCount}?.dataset.nativeTooltip`), /7 个可用音乐平台/)
    assert.equal(await page.evaluate(`Object.values(localStorage).some(value => /13800138000|咪咕样本|QQ 样本|汽水样本|twc1_/.test(value))`), false)

    await openAccount('qq')
    await page.click(select('[data-catalog-login-logout]'))
    await page.wait('退出仅清空所选 QQ 身份', `!(${connected('qq', 'QQ 样本')}) && ${connected('soda', '汽水样本')}`)
    await closeAccount()

    const narrow = await open(620, 640, 'frosted', {}, [], 'catalog-accounts')
    await narrow.navigate('/connect')
    await narrow.click(trigger('migu'))
    await narrow.wait('毛玻璃窄窗可操作咪咕账号面板', `!!${phone} && ${dialog}.getBoundingClientRect().bottom <= innerHeight &&
      ${start}.getBoundingClientRect().bottom <= ${dialog}.getBoundingClientRect().bottom`)
    if (process.env.MIRAI_CAPTURE_CATALOG_ACCOUNTS === '1')
      await narrow.screenshot('catalog-account-migu-frosted', `!!${phone}`)
    await narrow.key('Escape')
    await narrow.wait('窄窗关闭账号面板后把焦点还给原按钮', `!${dialog} && document.activeElement === ${trigger('migu')}`)
    console.log('通过平台自动二维码、换码事务取消、失败过期的重开提示、显式短信、侧栏计数和账号会话隔离')
  } finally {
    enablePublicMusicPlatforms = false
  }
}

// 保留首页推荐、三平台歌单目录和心动模式的原有回归入口。
async function checkLibraryPlaylists() {
  const guest = await open(1360, 860, 'frosted', {})
  await guest.wait('游客首页的发现歌单', homeCards + '.length >= 2')
  assert.deepEqual(await guest.evaluate(homeCards), popularIds.netease.map(id => 'netease:' + id))
  await guest.wait('网易云首页保留今日主打、推荐区及一组心动雷达',
    `${dailyTitle}?.textContent.includes('DAILY MIX') && ${dailyPreview} && ${recommendationRail} && ${homeCardsAreUnique}`)
  await guest.resize(1560, 930)
  await guest.wait('毛玻璃宽窗推荐歌单与曲目并排，心动和雷达对齐', homeLayout(true))
  await guest.wait('宽窗推荐区保持单排且能横向滚动', recommendationSingleRow)
  await guest.wait('推荐歌单处于起点，只能向右翻', recommendationAtStart)
  await guest.evaluate(`${recommendationNext}.focus()`)
  await guest.key('Enter')
  await guest.wait('键盘可向右翻推荐歌单', `${recommendationRail}.scrollLeft > 4 && document.activeElement === ${recommendationNext}`)
  await guest.evaluate(`${recommendationRail}.scrollTo({ left: ${recommendationRail}.scrollWidth, behavior: 'instant' })`)
  await guest.wait('推荐歌单滚到末张后向右按钮禁用', recommendationAtEnd)
  const recommendationEndOffset = await guest.evaluate(`${recommendationRail}.scrollLeft`)
  await guest.click(recommendationPrevious)
  await guest.wait('鼠标可向左翻推荐歌单', `${recommendationRail}.scrollLeft < ${recommendationEndOffset - 4}`)
  await guest.evaluate(`${recommendationRail}.scrollTo({ left: 0, behavior: 'instant' })`)
  await guest.wait('返回推荐起点后向左按钮禁用', recommendationAtStart)
  if (captureNeteaseHome) {
    await guest.evaluate(`${dailyTile}.scrollIntoView({ block: 'start' })`)
    await guest.screenshot('netease-cards-wide', homeLayout(true))
    await guest.evaluate(`${recommendationRail}.scrollIntoView({ block: 'start' })`)
    await guest.screenshot('netease-home-wide', homeCoversReady)
  }
  await guest.resize(1360, 860)
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'playlists' && request.first === 'recommended'))
  await guest.click(dailyDetail)
  await guest.wait('未登录仍可打开原有今日主打歌单', `location.hash === '#/daily' && !${loginDialog}`)
  await guest.click(home)
  await guest.click(more)
  await guest.wait('进入音乐库歌单页', `location.hash.startsWith("#/playlists") && ${hasPlaylist('netease')}`)
  await guest.wait('网易云提供分类条件', `${categoryTrigger}?.disabled === false && !${orderTrigger}`)
  await guest.wait('常规宽度下歌单筛选保持一行，重复页标题仅供读屏', `(() => {
    const toolbar = document.querySelector('[data-panel="playlists"] .playlist-toolbar')
    return toolbar?.clientHeight <= 40 && toolbar.scrollWidth <= toolbar.clientWidth &&
      toolbar.querySelector('h2')?.offsetHeight <= 1 && !!toolbar.querySelector('#playlist-query')
  })()`)
  await guest.wait('完整页码在列表和播放栏之间居中', playlistPagerCentered)
  assert.equal(await guest.evaluate(noOverflow), true)
  await guest.screenshot('frosted')
  await guest.click(control('下一页', panel))
  await guest.wait('翻页后仍居中', `${hasCard('网易云音乐热门歌单 2-1')} && ${playlistPagerCentered}`)
  await guest.click(categoryTrigger)
  await guest.screenshot('frosted-menu')
  const frostedMenuPaint = await guest.evaluate(`getComputedStyle(${popup}).backgroundImage`)
  await guest.click(option('民谣'))
  await guest.wait('选择民谣分类后只留下该分类的歌单', `${hasCard('网易云音乐民谣热门测试歌单')} && ${cards}.length === 1`)
  assert.ok(requests.some(request => request.platform === 'netease' && request.first === 'popular' && request.category === '民谣' && request.order === 'hot'))
  assert.equal(await guest.evaluate(`document.activeElement === ${categoryTrigger}`), true)

  await guest.click(categoryTrigger)
  await guest.wait('分类菜单保留已选值', `${option('民谣')}?.getAttribute('aria-selected') === 'true'`)
  await guest.key('Escape')
  await guest.wait('Escape 关闭分类并移回焦点', `!${popup} && document.activeElement === ${categoryTrigger}`)
  await guest.click(reset)
  await guest.wait('重置筛选后恢复热门目录首屏', `${hasPlaylist('netease')} && !(${hasCard('民谣热门测试歌单')})`)

  await guest.click(platformButton('kuwo'))
  await guest.wait('切换到酷我热门歌单', hasPlaylist('kuwo'))
  assert.equal(await guest.evaluate(hasPlaylist('netease')), false)
  assert.equal(requests.some(request => request.api === 'users'), false)
  await guest.wait('酷我分类和排序均可用', `${categoryTrigger}?.disabled === false && ${orderTrigger}?.disabled === false`)
  await guest.screenshot('kuwo-frosted')
  // 右侧栏占用空间时只折叠平台入口，分类、搜索、排序和重置保持同一排。
  const asideToggle = select('[data-np-toggle]')
  const platformMenu = select('[data-panel="playlists"] .playlist-platform .choice-trigger')
  await guest.resize(1024, 690)
  await guest.click(asideToggle)
  await guest.wait('右侧栏展开后两行工具各自不换行', `(() => {
    const panel = document.querySelector('[data-panel="playlists"]')
    const filters = panel.querySelector('.playlist-toolbar')
    return ${platformMenu}?.textContent.includes('酷我音乐') &&
      filters.clientHeight <= 40 && filters.scrollWidth <= filters.clientWidth &&
      panel.querySelector('.pg-tabs').clientHeight < 50 && !${orderTrigger}.disabled
  })()`)
  await guest.click(platformMenu)
  await guest.wait('紧凑入口勾选当前平台', `${option('kuwo')}?.getAttribute('aria-selected') === 'true'`)
  await guest.key('Escape')
  await guest.wait('关闭后恢复紧凑入口焦点', `document.activeElement === ${platformMenu}`)
  await guest.click(platformMenu)
  await guest.wait('再次打开平台列表', `!!${option('kuwo')}`)
  await guest.resize(1360, 860)
  await guest.wait('还原分段选择时焦点和当前平台一起保留', `!${platformMenu} &&
    document.activeElement === ${platformButton('kuwo')} && ${platformButton('kuwo')}.getAttribute('aria-pressed') === 'true'`)
  await guest.click(asideToggle)
  await guest.evaluate(`${orderTrigger}.focus()`)
  await guest.key('End')
  await guest.wait('键盘打开酷我排序并聚焦最新', 'document.activeElement.dataset.choice === "new"')
  await guest.key('Enter')
  await guest.wait('酷我最新排序生效', hasCard('酷我音乐全部最新测试歌单'))
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.category === null && request.order === 'new'))
  assert.equal(await guest.evaluate(`document.activeElement === ${orderTrigger}`), true)
  await guest.click(categoryTrigger)
  await guest.click(option('392'))
  await guest.wait('酷我分类保留平台固定顺序', `${hasCard('酷我音乐民谣热门测试歌单')} && ${orderTrigger}?.disabled === true`)
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.category === '392' && request.order === 'hot'))

  await guest.search('迟到')
  await guest.wait('公开搜索期间停用热门歌单筛选', `${categoryTrigger}?.disabled === true && ${orderTrigger}?.disabled === true`)
  for (const end = Date.now() + 8000; !requests.some(request => request.query === '迟到') && Date.now() < end;)
    await delay(50)
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.query === '迟到'))
  await guest.click(platformButton('kugou'))
  await guest.search('雨天')
  slowSearch.resolve()
  const retry = control('重试加载歌单', panel)
  await guest.wait('平台搜索失败显示重试', '!!' + retry)
  await guest.click(retry)
  const match = '酷狗音乐 雨天测试结果'
  await guest.wait('重试显示酷狗搜索结果', hasCard(match))
  assert.equal(await guest.evaluate(hasCard('迟到测试结果')), false)
  assert.equal(requests.filter(request => request.query === '雨天' && request.platform === 'kugou').length, 2)
  assert.equal(requests.some(request => request.query && request.category), false)
  // 路由直接替换主栏，详情出现时旧歌单页已退出主栏。
  await guest.click(card(match))
  await guest.wait('打开正确平台与 ID 的详情',
    'location.hash === "#/discovery/kugou/81001" && ' + select('[data-panel="discovery"] [data-pl-name]') + '?.textContent.includes("雨天测试结果")')
  assert.equal(await guest.evaluate(`!${select('main > [data-panel="playlists"]')} &&
    !${select('main > [data-panel="discovery"]')}.inert && !${select('main > .player-route-enter-active')}`), true)
  await guest.click(control('后退'))
  await guest.wait('返回后保留歌单来源和搜索结果',
    'location.hash.startsWith("#/playlists") && ' + hasCard(match) + ' && document.activeElement === (' + card(match) + ')')
  assert.equal(requests.filter(request => request.query === '雨天' && request.platform === 'kugou').length, 2)
  await guest.click(reset)
  await guest.wait('酷狗显示平台频道', `${hasPlaylist('kugou')} && ${orderTrigger}?.disabled === false && !${categoryTrigger}`)
  await guest.click(orderTrigger)
  await guest.click(option('rising'))
  await guest.wait('酷狗飙升频道查询生效', hasCard('酷狗音乐全部飙升测试歌单'))
  assert.ok(requests.some(request => request.platform === 'kugou' && request.first === 'popular' && request.category === null && request.order === 'rising'))
  console.log('通过游客首页、三平台真实查询条件、键盘与重置、取消旧搜索、失败重试和详情返回')

  const member = await open(900, 620, 'liquid', {
    // 附带旧关联的公开头像，标题栏无需额外发起头像补齐请求。
    netease: { userId: '801', syncedAt: 1, displayName: '网易云账号', avatarUrl: 'https://img.example.test/avatar.png' },
    kuwo: { userId: '907', syncedAt: 2, displayName: '酷我账号' },
  })
  await member.wait('已关联酷我首页热门歌单', homeCards + '.length >= 2')
  assert.deepEqual(await member.evaluate(homeCards), popularIds.kuwo.map(id => 'kuwo:' + id))
  assert.equal(await member.evaluate(`!!${dailyTitle} && ${homeCardsAreUnique} && !${recommendationRail}`), true)
  await member.click(more)
  await member.wait('酷我热门歌单第一页', hasPlaylist('kuwo'))
  await member.wait('未返回总数的前后页操作居中', playlistPagerCentered)
  await member.evaluate(`${list}.scrollTop = ${list}.scrollHeight`)
  await member.wait('窄窗列表末行可滚到', `(() => {
    const viewport = ${list}; const last = ${cards}.at(-1)
    return viewport.scrollTop > 0 && last.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom + 1
  })()`)
  await member.click(control('下一页', panel))
  await member.wait('酷我热门歌单下一页', hasCard('酷我音乐热门歌单 2-1'))
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.pageNum === 2))
  assert.equal(await member.evaluate('!!' + select('.liquid-win') + ' && ' + noOverflow), true)
  assert.equal(await member.evaluate(hasCard('本地导入样本')), false)
  assert.match(await member.evaluate('document.body.innerText'), /本地导入样本/)
  // 从已核验播放身份模块注入一份公开资料，确认活跃登录优先于较新的公开关联。
  await member.evaluate(`(async () => {
    const { playbackAccount } = await ${loadPlaybackSession}
    playbackAccount.value = { userId: '801', displayName: '网易云验证账号', favorites: false }
  })()`)
  await member.wait('已核验网易云身份切换默认热门平台', hasPlaylist('netease'))
  await member.click(select('[data-nav="home"]'))
  await member.wait('首页同步网易云账号平台', homeCards + '.every(key => key.startsWith("netease:")) && ' + homeCards + `.length === ${popularIds.netease.length}`)
  await member.wait('液态窄窗按推荐歌单、曲目、心动及雷达顺序纵排', `(${homeLayout(false)}) && ${homeCardsAreUnique}`)
  await member.wait('窄窗推荐区保持单排，页面没有横向溢出', recommendationSingleRow)
  await member.wait('窄窗推荐歌单从起点展示', recommendationAtStart)
  await member.click(recommendationNext)
  await member.wait('窄窗使用右箭头翻动推荐歌单', `${recommendationRail}.scrollLeft > 4`)
  await member.evaluate(`${recommendationRail}.scrollTo({ left: ${recommendationRail}.scrollWidth, behavior: 'instant' })`)
  await member.wait('窄窗可滚到最后一张封面', recommendationAtEnd)
  await member.evaluate(`${recommendationRail}.scrollTo({ left: 0, behavior: 'instant' })`)
  await member.wait('窄窗回到首张封面', recommendationAtStart)
  if (captureNeteaseHome) {
    await member.evaluate(`${dailyTile}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-cards-narrow-top', homeLayout(false))
    await member.evaluate(`${chartTile}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-cards-narrow-bottom', homeLayout(false))
    await member.evaluate(`${recommendationRail}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-home-narrow', homeCoversReady)
  }
  await member.click(more)
  await member.wait('更多歌单保留主动登录平台', hasPlaylist('netease', 1))
  await member.wait('液态玻璃窄窗的完整页码居中', playlistPagerCentered)
  await member.wait('窄窗分类可用', `${categoryTrigger}?.disabled === false`)
  await member.click(categoryTrigger)
  await member.wait('窄窗菜单在视口内', `!!${popup} && (() => {
    const { top, right, bottom, left } = ${popup}.getBoundingClientRect()
    return top >= 0 && right <= innerWidth && bottom <= innerHeight && left >= 0
  })()`)
  await member.screenshot('liquid-narrow')
  await member.key('Escape')
  await member.resize(1360, 860)
  assert.equal(await member.evaluate(noOverflow), true)
  await member.screenshot('liquid')
  await member.click(categoryTrigger)
  await member.screenshot('liquid-menu')
  assert.notEqual(await member.evaluate(`getComputedStyle(${popup}).backgroundImage`), frostedMenuPaint)
  await member.key('Escape')
  await member.reduceMotion()
  await member.click(categoryTrigger)
  await member.wait('减少动态效果时分类菜单仍即时可用', `${popup} && parseFloat(getComputedStyle(${popup}).transitionDuration) === 0`)
  await member.key('Escape')
  await member.click(home)
  await member.wait('减少动态效果时返回首页立即可操作', `${more} && !${more}.closest('[inert]') &&
    !document.querySelector('.main.route-motion, .player-route-enter-active, .player-route-leave-active')`)
  await member.click(more)
  await member.wait('减少动态效果时再次打开缓存的歌单列表', `${hasPlaylist('netease', 1)} && !${panel}.inert`)
  assert.equal(requests.some(request => request.api === 'users'), false)

  const heartbeat = await open(900, 620, 'liquid', {
    netease: { userId: '801', syncedAt: 1, displayName: '公开红心账号' },
  }, [{ ...playlist('netease', favoritePlaylistId, '公开红心歌单'), favoriteOwnerId: '801' }])
  await heartbeat.wait('已关联网易云的首页提供心动模式', `!!${heartbeatTile}`)
  await heartbeat.click(heartbeatTile)
  await heartbeat.wait('心动模式用已确认红心和真实相似歌曲建立队列', queueMatches([favoriteTrackId, similarTrackId]))
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'tracks' &&
    request.first === favoriteTrackId && request.last === 'similar'))
  // 使用验证过的临时授权公用入口，只在本地夹具中读取账号日推。
  await heartbeat.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await ${loadPlaybackSession}
    await acceptPlaybackGrant({ userId: '801', displayName: '网易云验证账号', avatarUrl: null }, {
      token: 'T'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null,
    })
  })()`)
  await heartbeat.click(dailyDetail)
  await heartbeat.wait('已验证账号打开真实的网易云每日推荐曲单',
    `location.hash === '#/daily' && document.body.innerText.includes('账号每日推荐测试')`)
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'auth' &&
    request.first === 'recommendations' && request.last === 'daily' && request.hasAuthorization))
  const homeReads = requests.filter(request => request.platform === 'netease' && request.first === 'recommended').length
  await heartbeat.click(home)
  await heartbeat.wait('首页恢复已验证账号的每日推荐', `${dailyPreview}?.textContent.includes('账号每日推荐测试')`)
  assert.equal(requests.filter(request => request.platform === 'netease' && request.first === 'recommended').length, homeReads)

  // 旧网关从独立会话首次加载，避免复用现代网关已经读到的当日推荐。
  legacyNeteaseHome = true
  const legacyStart = requests.length
  const legacyHome = await open(900, 620, 'liquid', {
    netease: { userId: '801', syncedAt: 1, displayName: '旧网关账号' },
  })
  await legacyHome.wait('旧接口推荐返回 422 时显示网易云热门精选',
    `document.body?.innerText.includes('网易云热门精选') && ${homeCards}.length === ${popularIds.netease.length}`)
  const legacyRequests = requests.slice(legacyStart).filter(request => request.platform === 'netease' && request.api === 'playlists')
  const recommendationRequest = legacyRequests.findIndex(request => request.first === 'recommended')
  assert.ok(recommendationRequest >= 0 && legacyRequests.findIndex(request => request.first === 'popular') > recommendationRequest)
  legacyNeteaseHome = false
  await heartbeat.evaluate(`${radar}.focus()`)
  await heartbeat.key('Enter')
  await heartbeat.wait('换位后的雷达仍从每日推荐查找相似歌曲并去重', queueMatches([similarTrackId]))
  const publicHomeRequests = requests.filter(request => request.platform === 'netease' && (
    request.api === 'playlists' || request.api === 'search' || request.last === 'similar'
  ))
  assert.ok(publicHomeRequests.every(request => !request.hasAuthorization))
  assert.ok(publicHomeRequests.every(request => request.api !== 'playlists' || !stationRadarIds.has(request.first)))
  console.log('通过首页卡片换位、单组心动与雷达、登录平台优先级、热门歌单分页和液态玻璃最小窗口')

  await heartbeat.wait('已授权的心动卡片标出账号来源', `${heartbeatTile}?.textContent.includes('网易云账号推荐')`)
  await heartbeat.evaluate(`${heartbeatTile}.focus()`)
  await heartbeat.key('Enter')
  await heartbeat.wait('网易云心动队列沿用平台顺序', queueMatches(['710051', '710041']))
  const privateFm = control('播放网易云私人 FM')
  const refreshPrivateFm = control('换一批私人 FM')
  await heartbeat.wait('首页可进入已授权的私人 FM', '!!' + privateFm)
  for (const width of [1660, 1440]) {
    await heartbeat.resize(width, 900)
    await heartbeat.wait('私人 FM 在推荐歌单首位，与其他封面等宽', `(() => {
      const fm = (${privateFm}).closest('.discover-card')
      const next = fm.nextElementSibling
      return fm === fm.parentElement.firstElementChild && next &&
        Math.abs(fm.offsetWidth-next.offsetWidth)<2 && fm.offsetTop===next.offsetTop
    })()`)
  }
  await heartbeat.resize(900, 620)
  const shuffle = select('.win-bottom [data-shuffle]')
  await heartbeat.click(shuffle)
  await heartbeat.click(privateFm)
  await heartbeat.wait('网易云私人 FM 点播当批节目原序', queueMatches(['710071', '710061']))
  await heartbeat.wait('FM 按节目顺序播放，暂时停用随机', `${shuffle}.disabled && ${shuffle}.getAttribute('aria-pressed') === 'false'`)
  await heartbeat.wait('窄窗私人 FM 操作均在卡片内', `${dailyTile}.querySelectorAll('.daily-fm-actions button').length === 2 &&
    ${dailyTile}.scrollWidth <= ${dailyTile}.clientWidth + 1`)
  // 等滚动触发的海报收展和刷新按钮入场结束，再按实际位置点击。
  await heartbeat.wait('换一批按钮已就位', `!${dailyTile}.querySelector('.daily-fm-actions .discovery-platform-enter-active') &&
    !document.querySelector('.home-topbar').getAnimations().some(animation => animation.transitionProperty === 'height')`)
  delayPrivateFm = true
  await heartbeat.click(refreshPrivateFm)
  await heartbeat.wait('换一批按钮显示等待状态', `(${refreshPrivateFm})?.getAttribute('aria-busy') === 'true'`)
  for (const end = Date.now() + 8000; requests.filter(request => request.mode === 'private-fm').length < 2 && Date.now() < end;)
    await delay(25)
  await heartbeat.evaluate(`(async () => {
    const { clearPlaybackGrant } = await ${loadPlaybackSession}
    clearPlaybackGrant()
  })()`)
  delayedFm.resolve()
  await heartbeat.wait('撤销会话后取消旧节目并撤下私人入口', `!(${privateFm}) && !(${refreshPrivateFm})`)
  await heartbeat.wait('退出 FM 自动恢复原随机偏好', `!${shuffle}.disabled && ${shuffle}.getAttribute('aria-pressed') === 'true'`)
  assert.equal(await heartbeat.evaluate(queueMatches(['710071'])), true)
  assert.equal(requests.filter(request => request.mode === 'private-fm').length, 2)
  assert.ok(requests.filter(request => request.mode === 'heartbeat' || request.mode === 'private-fm')
    .every(request => request.hasAuthorization))
  console.log('通过网易云官方心动、私人 FM 播放顺序和撤销授权取消')

  // 验证网关声明的账号历史权限随首次扫码申请，并与本机记录独立显示。
  allowRecentHistory = true
  const accountHistory = await open(950, 680, 'frosted', {})
  const accountTab = control('网易云账号', select('[aria-label="最近播放来源"]'))
  await accountHistory.evaluate('location.hash = "/recent"')
  await accountHistory.wait('默认使用本机历史', `!${select('[data-clear-recent]')} && !!${select('[data-panel="recent"] [data-empty-state]')} && !!(${accountTab})`)
  await accountHistory.click(accountTab)
  const prompt = control('前往扫码授权', select('[data-netease-recent]'))
  await accountHistory.wait('无独立授权时引导扫码', '!!' + prompt)
  assert.ok(!requests.some(request => request.first === 'history'))
  const historyStart = requests.length
  await accountHistory.click(prompt)
  await accountHistory.wait('扫码二维码就绪，无需单独勾选历史权限',
    `${platformConnectionDialog}?.querySelector('[data-platform-qr-image]')?.naturalWidth > 0 &&
      !${platformConnectionDialog}.querySelector('input[type="checkbox"]')`)
  const historyQr = requests.slice(historyStart).filter(request =>
    request.platform === 'netease' && request.first === 'qr' && !request.last)
  assert.equal(historyQr.length, 1)
  assert.equal(historyQr[0].historyOptIn, true, '首发二维码包含账号历史权限')
  await accountHistory.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await ${loadPlaybackSession}
    await acceptPlaybackGrant({ userId: '801', displayName: '最近播放账号', avatarUrl: null }, {
      token: 'H'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null, history: true,
    })
    location.hash = '/recent'
  })()`)
  await accountHistory.click(accountTab)
  const rows = select('[data-netease-recent] [data-vue-tracklist]')
  await accountHistory.wait('通过独立授权读取按平台顺序排列的历史', `${rows}?.innerText.includes('账号历史样本') &&
    ${rows}?.innerText.includes('播放于') && !${select('[data-clear-recent]')}`)
  assert.ok(requests.some(request => request.first === 'history' && request.last === 'recent' && request.hasAuthorization))
  await accountHistory.evaluate(`(async () => {
    const { clearPlaybackGrant } = await ${loadPlaybackSession}
    clearPlaybackGrant()
  })()`)
  await accountHistory.wait('撤销后移除账号曲目并恢复授权提示', `!${rows} && !!(${prompt})`)
  console.log('通过网易云最近播放的扫码申请、Bearer 读取及注销清屏')
}

// 原生服务使用模拟 IPC，真实 Chromium 完成选歌单、保存和失败后保留此前版本。
async function checkKugouAccountPlaylists() {
  const native = await open(860, 600, 'liquid', {}, [], 'kugou')
  await native.evaluate(`(async () => {
    const { refreshTuneWeaveAccount } = await import('/src/services/player/tuneweave-session.ts')
    await refreshTuneWeaveAccount('kugou')
    location.hash = '/connect'
  })()`)
  await openPlatformOptions(native, 'kugou')
  assert.equal(await native.evaluate(`!!(${control('打开酷狗账号歌单', platformConnectionDialog)})`), false)
  await native.key('Escape')
  await native.wait('连接弹窗不再提供酷狗账号歌单入口', `!${platformConnectionDialog}`)
  console.log('通过连接弹窗已移除酷狗账号歌单入口')
}

// 验证内容导入页在两种材质、窄窗和空状态下仍能找到并操作主要入口。
async function checkContentImportUi() {
  const capture = process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1'
  const upload = select('[data-panel="upload"]')
  const downloads = select('[data-panel="downloads"]')
  const importCard = select('.local-import-card')
  const localEmpty = select('.local-library-empty[data-empty-state]')
  const nativePick = select('[data-native-local-pick]')
  const nativeFolder = select('[data-native-local-folder-pick]')
  const currentDownload = select('[data-download-current]')
  const downloadRecords = select('[data-download-records]')
  const downloadEmpty = select('[data-panel="downloads"] [data-empty-state]')
  const downloadNow = control('下载当前歌曲', downloads)
  const downloadFolder = control('打开下载目录', downloads)
  const tab = value => select(`[data-content-import-tabs] [data-slide-value="${value}"]`)
  const controlsFit = (...targets) => `[${targets.join(', ')}].every(control => {
    if (!control) return false
    const { left, right, width, height } = control.getBoundingClientRect()
    return width > 0 && height >= 32 && left >= 0 && right <= innerWidth && control.scrollWidth <= control.clientWidth + 1
  })`
  const tabsFit = controlsFit(tab('connect'), tab('upload'), tab('downloads')) +
    ' && !document.querySelector(".content-import-header .pg-head, .content-import-header h3")'
  const filters = (...cards) => `[${cards.join(', ')}].map(card => getComputedStyle(card).backdropFilter)`
  const material = []

  // 窄窗断言使用较短的高度，预览加高以同时展示操作卡和空状态。
  async function capturePanel(page, name, ready, width, height) {
    if (!capture) return
    if (width < 500) await page.resize(width, 720)
    await page.screenshot(name, ready)
    if (width < 500) await page.resize(width, height)
  }

  for (const [theme, width, height] of [['frosted', 1120, 730], ['liquid', 460, 540]]) {
    const page = await open(width, height, theme, {}, [], 'local')
    if (theme === 'liquid') await page.reduceMotion()
    await page.navigate('/upload')
    await page.wait('本地曲库为空时，文件和文件夹入口可见且标签无裁切', `!!${localEmpty} && !!${importCard} &&
      !${nativePick}?.disabled && !${nativeFolder}?.disabled && ${controlsFit(nativePick, nativeFolder)} && ${tabsFit} &&
      ${tab('upload')}?.getAttribute('aria-selected') === 'true'`)
    const localFilter = await page.evaluate(filters(importCard))
    await capturePanel(page, `content-local-${theme}`, `!!${localEmpty}`, width, height)
    await page.click(nativeFolder)
    await page.wait('窄窗可滚动到文件夹按钮，取消后仍是空库', `window.localAudioIpc.picks.join() === 'folder' && !!${localEmpty}`)
    await page.evaluate('window.localAudioIpc.emptyDownloads = true')
    await page.evaluate(`${tab('upload')}.focus()`)
    await page.key('ArrowRight')
    await page.wait('方向键把焦点移到下载管理，页面仍是本地曲目', `document.activeElement === ${tab('downloads')} && location.hash === '#/upload'`)
    await page.key('Home')
    await page.wait('Home 将焦点移至内容导入首项', `document.activeElement === ${tab('connect')} && location.hash === '#/upload'`)
    await page.key('End')
    await page.wait('End 将焦点移至内容导入末项', `document.activeElement === ${tab('downloads')}`)
    await page.key('Enter')
    await page.wait('下载管理显示桌面空态，打开目录的操作在窄窗内', `!!${currentDownload} && !!${downloadRecords} &&
      ${downloadEmpty}?.textContent.includes('还没有下载记录') && ${tabsFit} && ${tab('downloads')}?.getAttribute('aria-selected') === 'true' &&
      ${controlsFit(downloadFolder)} && !(${downloadFolder}).disabled`)
    assert.equal(await page.evaluate(`!!(${downloadNow}) && !(${downloadNow}).disabled`), false)
    material.push([...localFilter, ...await page.evaluate(filters(currentDownload, downloadRecords))])
    await capturePanel(page, `content-downloads-${theme}`, `!!${downloadEmpty}`, width, height)
    await page.click(downloadFolder)
    await page.wait('下载管理入口将已配置的目录类型传给原生层', `window.localAudioIpc.storageOpens.join() === 'download'`)
    await page.evaluate(`${tab('downloads')}.focus()`)
    await page.key('ArrowLeft')
    await page.wait('方向键能返回本地曲目标签', `document.activeElement === ${tab('upload')} && location.hash === '#/downloads'`)
    await page.key('Enter')
    await page.wait('切回本地曲目仍显示空库和导入操作', `!!${upload} && !!${localEmpty} && !!${nativePick}`)
  }
  for (const [index, frosted] of material[0].entries()) {
    assert.notEqual(frosted, 'none')
    assert.notEqual(material[1][index], 'none')
    assert.notEqual(material[1][index], frosted)
  }

  const web = await open(460, 540, 'liquid', {}, [])
  const manualToggle = select('[data-local-manual-toggle]')
  const manual = select('#local-manual-entry')
  const manualTitle = select('[data-up-title]')
  await web.reduceMotion()
  await web.navigate('/upload')
  await web.wait('浏览器能选择音频和文件夹，手动登记默认收起', `!!${localEmpty} &&
    ${controlsFit(select('[data-pick-files]'), select('[data-pick-dir]'), manualToggle)} &&
    ${manualToggle}?.getAttribute('aria-expanded') === 'false' && !${manualTitle}?.getClientRects().length`)
  await web.evaluate(`${manualToggle}.focus()`)
  await web.key('Enter')
  await web.wait('键盘展开手动登记，并遵循系统减少动效', `${manualToggle}.getAttribute('aria-expanded') === 'true' &&
    ${manualToggle}.getAttribute('aria-controls') === ${manual}?.id && ${manualTitle}?.getClientRects().length &&
    ${manual}.getAnimations({ subtree: true }).length === 0`)
  await web.key('Enter')
  await web.key('Enter')
  await web.wait('快速收起和展开后保留最后一次操作与键盘焦点', `${manualTitle}?.getClientRects().length &&
    ${manualToggle}.getAttribute('aria-expanded') === 'true' && document.activeElement === ${manualToggle}`)
  await web.navigate('/downloads')
  await web.wait('网页版无下载入口，旧地址仍能访问本地播放', `location.hash === '#/upload' && !${tab('downloads')} &&
    !${downloads} && !!${localEmpty} && !!${importCard}`)
  console.log('通过本地曲目和下载管理双玻璃材质、窄窗操作、空态、键盘切换和减少动效')
}

// 在隔离曲库中让真实 WAV 自然结束，验证循环和随机续播不会依赖队列的物理尾部。
async function checkPlaybackModes() {
  const page = await open(1120, 840, 'frosted', {}, [])
  const media = select('audio[src]')
  const shuffle = select('.win-bottom [data-shuffle]')
  const repeat = select('.win-bottom [data-repeat]')
  const rows = '[...document.querySelectorAll(\'[data-panel="upload"] .trow\')]'
  const wav = Buffer.from(localAudioWav)
  wav.fill(0, 44)
  await page.navigate('/upload')
  await page.wait('可以选择本地文件', `!!${select('[data-file-input]')}`)
  await page.evaluate(`(() => {
    const input = document.querySelector('[data-file-input]')
    const selection = new DataTransfer()
    const bytes = Uint8Array.from(atob('${wav.toString('base64')}'), c => c.charCodeAt(0))
    for (const label of ['A', 'B', 'C', 'D'])
      selection.items.add(new File([bytes], label + '.wav', { type: 'audio/wav' }))
    input.files = selection.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
  })()`)
  await page.click(control('全部加入', select('[data-panel="upload"]')))
  await page.wait('四首曲目全部入库', `${rows}.length === 4`)
  await page.click(rows + '[0].querySelector(".track-row-play")')
  // 每步都要求选中位置、媒体时钟和真实播放状态一致。
  async function playing(position) {
    await page.wait('正在播放队列位置 ' + position, `${rows}[${position}].matches('.on') &&
      !!document.querySelector('.win.playing') && ${media}?.currentTime > 0.05 && ${media}.currentTime < 5 && !${media}.paused`)
  }
  // 跳到末尾附近，由浏览器自己触发 ended 和后续新媒体请求。
  async function finish() {
    await page.evaluate(`${media}.currentTime = ${media}.duration - 0.14`)
  }
  await playing(0)
  await page.evaluate('window.originalRandom = Math.random; Math.random = () => 0.99')
  await page.click(shuffle)
  await page.evaluate('Math.random = window.originalRandom')
  await page.wait('播放时序号位声波律动', `getComputedStyle(${rows}[0].querySelector('.bars i')).animationName !== 'none'`)
  if (process.env.MIRAI_CAPTURE_SIGNALS === '1')
    await page.screenshot('playing-wav', `!!document.querySelector('.win.playing')`)
  for (const position of [3, 1, 2]) {
    await finish()
    await playing(position)
  }
  await finish()
  await page.wait('本轮耗尽才停下', `${media}.paused && ${media}.currentTime < 0.1 && !document.querySelector('.win.playing')`)
  await page.click(repeat)
  await page.click(select('.win-bottom [data-play]'))
  await playing(2)
  await finish()
  await page.wait('循环全部开启新一轮，不紧接着重复上一项', `!${rows}[2].matches('.on') && !${media}.paused && ${media}.currentTime > 0`)
  const current = await page.evaluate(`${rows}.findIndex(row => row.matches('.on'))`)
  await page.click(repeat)
  await finish()
  await playing(current)
  await page.click(select('.win-bottom [data-play]'))
  await page.reload()
  await page.wait('临时歌曲释放后仍保留播放方式', `${shuffle}?.getAttribute('aria-pressed') === 'true' &&
    ${repeat}?.classList.contains('one') && !${media}`)
  console.log('通过 WAV 随机自然续播、轮末暂停、整表循环、单曲循环及空队列重载')
}

// 在实际浏览器会话中导入文件和子文件夹，检查播放、进度、切歌释放及重载边界。
async function checkBrowserLocalAudio() {
  const page = await open(1020, 760, 'frosted', {}, [])
  const upload = select('[data-panel="upload"]')
  const first = control('播放《网页第一首》', upload)
  const second = control('播放《网页子目录》', upload)
  const invalid = control('播放《网页损坏音频》', upload)
  const media = select('audio[src]')
  const librarySearch = select('[data-local-library-search]')
  const clearLibrarySearch = select('[data-local-library-search-clear]')
  const saved = `localStorage.getItem('miraiMusic.preferences.v1')`
  await page.navigate('/upload')
  await page.wait('网页本机曲库可使用', `${upload}?.getClientRects().length && !!${select('[data-file-input]')}`)
  await page.evaluate(`(() => {
    const bytes = Uint8Array.from(atob('${localAudioWav.toString('base64')}'), character => character.charCodeAt(0))
    for (const [selector, file, relativePath] of [
      ['[data-file-input]', new File([bytes], '网页第一首.wav', { type: 'audio/wav' }), ''],
      ['[data-dir-input]', new File([bytes], '网页子目录.wav', { type: 'audio/wav' }), '测试文件夹/子目录/网页子目录.wav'],
    ]) {
      if (relativePath) Object.defineProperty(file, 'webkitRelativePath', { value: relativePath })
      const selection = new DataTransfer()
      selection.items.add(file)
      selection.items.add(new File(['说明'], '不要导入.txt'))
      const input = document.querySelector(selector)
      input.files = selection.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    const dragged = new DataTransfer()
    dragged.items.add(new File(['invalid WAV contents'], '网页损坏音频.wav', { type: 'audio/wav' }))
    document.querySelector('[data-drop]').dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dragged }))
  })()`)
  const addAll = control('全部加入', upload)
  await page.wait('音频进入导入队列并拒绝非音频', `${upload}.textContent.includes('网页第一首.wav') && ${upload}.textContent.includes('文件夹「测试文件夹」') && !${upload}.textContent.includes('不要导入.txt')`)
  await page.evaluate(`(${addAll}).focus()`)
  await page.key('Enter')
  await page.wait('选择和拖放的文件进入同一曲库且避免重复提交', `!!(${first}) && !!(${second}) && !!(${invalid}) && (${addAll}).disabled`)
  await page.click(first)
  await page.wait('通过浏览器实际解码本机 WAV', `${media}?.src.startsWith('blob:') && ${media}?.duration === 30 && ${media}?.currentTime > 0.15`)
  const source = await page.evaluate(`${media}.src`)
  await page.evaluate(`{
    const input = ${librarySearch}
    input.value = '网页第一'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }`)
  await page.wait('搜索只显示匹配的本机音频，保持正在播放的歌曲', `!!(${first}) && !(${second}) && !(${invalid}) &&
    ${media}?.src === ${JSON.stringify(source)} && !${media}.paused`)
  await page.click(clearLibrarySearch)
  await page.wait('清空本机搜索后恢复列表和输入焦点', `!!(${first}) && !!(${second}) && !!(${invalid}) &&
    document.activeElement === ${librarySearch} && ${librarySearch}.value === ''`)
  await page.evaluate(`(() => {
    const seek = document.querySelector('.win-bottom [data-seek]')
    seek.value = '300'
    seek.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await page.wait('网页播放使用公共进度条定位', `${media}?.currentTime >= 8.9`)
  await page.click(select('.win-bottom [data-next]'))
  await page.wait('下一首进入同一播放器并释放前一地址', `(${second}).getAttribute('aria-current') === 'true' && ${media}?.src.startsWith('blob:') && ${media}.src !== ${JSON.stringify(source)} && ${media}.currentTime > 0.15`)
  assert.equal(await page.evaluate(`fetch(${JSON.stringify(source)}).then(() => false, () => true)`), true)
  await page.navigate('/downloads')
  await page.wait('网页下载旧地址回到本地曲目', `location.hash === '#/upload' && !${select('[data-panel="downloads"]')}`)
  await page.navigate('/upload')
  await page.wait('路由往返保持本机曲库和当前会话播放', `!!(${second}) && ${media}?.currentTime > 0.15`)
  assert.equal(await page.evaluate(`!/blob:|local:browser-|网页第一首|网页子目录/.test(${saved})`), true)
  await page.navigate('/radio')
  await page.wait('旧地址回到首页，本机音频继续播放',
    `location.hash === '#/' && !!${dailyTile} && !${media}?.paused`)
  await page.navigate('/upload')
  await page.click(invalid)
  await page.wait('损坏音频显示本机解码错误且清除旧音源', `document.body.textContent.includes('本机音频无法播放，请重新选择可解码的文件。') && !${media}`)
  await page.reload()
  await page.wait('重载后本机音频需要重新选择', `${upload}?.getClientRects().length && !(${first}) && !(${second}) && !${media}`)
  console.log('通过网页文件和目录导入、真实 WAV 播放、公共队列及时钟、对象 URL 释放和重载隔离')
}

// 模拟原生文件选择，检查真实解码、重新定位、队列恢复与本地曲目和音乐库的批量添加。
async function checkLocalAudio() {
  const native = await open(920, 650, 'liquid', {}, [], 'local')
  const media = select('audio[src]')
  const localTrack = control('播放《本机测试 WAV》')
  const bottomPlay = select('.win-bottom [data-play]')
  const localMenu = control('《本机测试 WAV》的更多操作')
  const relocateMenu = select('[data-action="relocate-local"]')
  const localId = 'a'.repeat(32)
  await native.evaluate('location.hash = "/upload"')
  await native.wait('文件页复用启动时的真实核验', `!!${control('检查文件')} && window.localAudioIpc.localReads === 1`)
  await native.click(control('检查文件'))
  await native.wait('手动检查重新读取本机曲库', 'window.localAudioIpc.localReads === 2')
  await native.click(control('选择文件夹'))
  await native.wait('取消系统目录选择后未加入曲目', 'window.localAudioIpc.picks[0] === "folder"')
  assert.ok(!(await native.evaluate('!!(' + localTrack + ')')))
  await native.click(select('[data-native-local-pick]'))
  await native.wait('通过系统选择器取得可播放曲目', '!!(' + localTrack + ')')
  await native.click(localTrack)
  await native.wait('使用本机媒体票据解码实际 WAV', `${media}?.currentTime > 0.2 && ${media}?.duration === 30`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), ['a'.repeat(32)])
  await native.evaluate(`(() => {
    const seek = document.querySelector('.win-bottom [data-seek]')
    seek.value = '300'
    seek.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await native.wait('本机音频使用播放器的拖动进度', `${media}?.currentTime >= 8.9`)
  await native.click(select('.win-bottom [data-like]'))
  await native.click(bottomPlay)
  await native.wait('暂停后保存本机曲目标识', `${media}?.paused &&
    (() => {
      const prefs = JSON.parse(localStorage.getItem('miraiMusic.preferences.v1'))
      const current = prefs.current
      return current?.key === 'local:' + 'a'.repeat(32) && current.time >= 8.9 && prefs.liked.includes(current.key)
    })()`)
  await native.reload()
  await native.wait('重新载入找到上次的本机音频', `!!(${localTrack}) && !!${bottomPlay} && !${bottomPlay}.disabled`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), [])
  await native.evaluate('window.localAudioIpc.moveBeforeNextOpen = true')
  await native.click(bottomPlay)
  await native.wait('文件移动后重新点播被原生确认不可用', `(${localTrack}).disabled && window.localAudioIpc.opens.length === 1`)
  await native.click(localMenu)
  await native.click(relocateMenu)
  await native.wait('取消重新定位保留失效条目', `window.localAudioIpc.relocations.length === 1 && (${localTrack}).disabled`)
  await native.evaluate('window.localAudioIpc.cancelRelocation = false')
  await native.click(localMenu)
  await native.click(relocateMenu)
  await native.wait('选中新位置后原曲目恢复并等待主动播放', `!(${localTrack}).disabled && !${bottomPlay}.disabled && !${media}`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.relocations'), [{ id: localId }, { id: localId }])
  assert.equal(await native.evaluate(`(() => {
    const prefs = JSON.parse(localStorage.getItem('miraiMusic.preferences.v1'))
    const key = 'local:' + 'a'.repeat(32)
    return prefs.current.key === key && prefs.current.time >= 8.9 && prefs.queue.includes(key) && prefs.liked.includes(key)
  })()`), true)
  await native.click(bottomPlay)
  await native.wait('重新定位后手动继续并恢复进度', `${media}?.currentTime >= 8.9 && !${media}.paused`)
  await native.evaluate('location.hash = "/downloads"')
  await native.click(control('播放试听《试听下载样本》'))
  await native.wait('试听下载仍由同一音频元素播放', `${media}?.src.endsWith('/' + 'b'.repeat(32)) && !${media}.paused`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), [localId, localId, 'b'.repeat(32)])
  await native.evaluate('location.hash = "/upload"')
  await enterTrackSelection(native, 'local')
  await native.wait('本地曲目页展示批量选择栏', `!!document.querySelector('[data-local-selection-bar]') &&
    document.querySelector('[data-local-selected-count]')?.textContent.includes('已选 0 首')`)
  await native.click(select('[data-local-select-all]'))
  await native.wait('全选勾选本机曲目', `document.querySelector('[data-local-selected-count]')?.textContent.includes('已选 2 首') &&
    document.querySelector('[data-local-selection-bar] input[type=checkbox]')?.checked`)
  await native.click(select('[data-local-selection-bar] .choice-trigger'))
  await native.wait('批量菜单展示新建歌单入口', `(() => {
    const item = document.querySelector('[data-choice="__new_playlist__"]')
    return item?.getAttribute('role') === 'menuitem' && !item.hasAttribute('aria-checked')
  })()`)
  await native.click(select('[data-choice="__new_playlist__"]'))
  await native.wait('批量新建歌单并持久化选中曲目', `(() => {
    const saved = JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]')
    return saved.length === 1 && saved[0].name === '新建歌单 1' && saved[0].tracks.length === 2 &&
      saved[0].tracks.some(track => track.title === '本机测试 WAV') &&
      document.querySelector('[data-local-selected-count]')?.textContent.includes('已选 0 首')
  })()`)
  await native.hover(select('.sidebar .plist-row [data-custom]'))
  await native.click(select('.sidebar .plist-row [data-custom]'))
  await native.wait('批量添加结果可在自建歌单打开', `decodeURIComponent(location.hash).includes('playlist=custom:') &&
    document.querySelector('[data-panel="playlist"]')?.textContent.includes('新建歌单 1') &&
    !!${control('播放《本机测试 WAV》', select('[data-panel="playlist"]'))}`)
  await native.click(
    "document.querySelectorAll('[data-panel=\"playlist\"] .track-table-row .context-trigger')[1]"
  )
  await native.wait('自建歌单曲目菜单提供移除入口', `!!document.querySelector('.context-menu [data-action="remove-from-playlist"]')`)
  await native.click(select('.context-menu [data-action="remove-from-playlist"]'))
  await native.wait('移除曲目后保存并恢复焦点', `document.querySelectorAll('[data-panel="playlist"] .track-table-row').length === 1 &&
    document.activeElement?.matches('.track-table-row .context-trigger') &&
    JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]')[0]?.tracks.length === 1`)
  await native.evaluate('location.hash = "/library"')
  await enterTrackSelection(native, 'library')
  await native.wait('音乐库展示批量选择栏', `!!document.querySelector('[data-library-selection-bar]') &&
    document.querySelector('[data-library-selected-count]')?.textContent.includes('已选 0 首')`)
  await native.click(select('[data-library-select-all]'))
  await native.wait('音乐库全选当前曲库', `document.querySelector('[data-library-selected-count]')?.textContent.includes('已选 2 首')`)
  await native.click(select('[data-library-selection-bar] .choice-trigger'))
  await native.wait('音乐库批量菜单含已有歌单与新建项', `document.querySelectorAll('.choice-panel:not([inert]) [data-choice]').length === 2`)
  await native.click(
    "document.querySelector('.choice-panel:not([inert]) [data-choice]:not([data-choice=\"__new_playlist__\"])')"
  )
  await native.wait('音乐库批量添加到已有歌单', `JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]')[0]?.tracks.length === 2 &&
    document.querySelector('[data-library-selected-count]')?.textContent.includes('已选 0 首')`)
  await native.wait('侧栏只有一个歌单时禁用排序', `document.querySelectorAll('.sidebar .plist-row').length === 1 &&
    !!document.querySelector('.sidebar .plist-row[draggable="false"] .pl-grip:disabled')`)
  await native.hover(select('.sidebar .plist-row [data-custom]'))
  await native.click(select('.sidebar .plist-row [data-custom]'))
  await native.wait('自建歌单展示拖动排序手柄', `decodeURIComponent(location.hash).includes('playlist=custom:') &&
    document.querySelectorAll('[data-panel="playlist"] .track-table-row .row-drag').length === 2`)
  await native.evaluate(`(() => {
    const handle = document.querySelector('[data-panel="playlist"] .track-table-row .row-drag')
    handle.focus()
    handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
  })()`)
  await native.wait('方向键重排曲目并保存', `(() => {
    const saved = JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]')[0]
    return saved?.tracks.map(track => track.title).join('|') === '试听下载样本|本机测试 WAV'
  })()`)
  await native.wait('重排后焦点回到移动曲目手柄', `document.activeElement?.matches('[data-panel="playlist"] .row-drag') &&
    document.activeElement?.getAttribute('aria-label')?.includes('本机测试 WAV')`)
  await native.evaluate(`(() => {
    const rows = [...document.querySelectorAll('[data-panel="playlist"] .track-table-row')]
    const data = new DataTransfer()
    const handle = rows[0].querySelector('.row-drag')
    handle.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: data }))
    const rect = rows[1].getBoundingClientRect()
    const y = rect.bottom - 2
    rows[1].dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: data, clientY: y }))
    rows[1].dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data, clientY: y }))
    handle.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: data }))
  })()`)
  await native.wait('拖动排序恢复原顺序并保存', `(() => {
    const saved = JSON.parse(localStorage.getItem('miraiMusic.localPlaylists.v1') || '[]')[0]
    return saved?.tracks.map(track => track.title).join('|') === '本机测试 WAV|试听下载样本'
  })()`)
  console.log('通过本机 WAV 解码、授权选择取消、重新定位、队列收藏进度保持、试听下载原生 IPC、批量歌单和拖动排序')
}

// 从上传队列正常点播 WAV，核对播放器曲名、音量、切曲时钟与不兼容格式回退。
async function checkLocalTransition() {
  const first = control('播放《本机测试 WAV》')
  const media = select('audio[src]')
  const bottomPlay = select('.win-bottom [data-play]')
  const bottomSeek = select('.win-bottom [data-seek]')
  const menuNext = select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]')
  const probe = 'window.localTransitionProbe'
  const starts = `${probe}.starts`
  const readState = `(async () => (await import('/src/stores/player.ts')).usePlayerStore())`
  const page = await open(900, 640, 'liquid', {}, [], 'local-transition')
  await page.navigate('/upload')
  await page.click(select('[data-native-local-pick]'))
  assert.deepEqual(await page.evaluate(`${readState}().then(({ state }) => [state.settings.localPcmGapless, state.settings.localPcmCrossfade, state.settings.localPcmFadeSeconds])`), [false, false, 6])
  await page.click(first)
  await page.wait('旧示例开关不启用 PCM 播放', `${media}?.currentTime > 0.15 && !${starts}.length`)
  await page.click(bottomPlay)

  // 通过独立设置窗口使用的应用事件提交偏好，两个实际播放模式复用同一队列入口。
  async function apply(crossfade, eqEnabled = false) {
    await page.evaluate(`${readState}().then(({ state }) => window.localAudioIpc.apply({
      ...state.settings, localPcmGapless: true, localPcmCrossfade: ${crossfade}, localPcmFadeSeconds: 1, smtc: true,
      eqEnabled: ${eqEnabled}, eqPreamp: -6,
    }))`)
  }

  await apply(false)
  await page.click(first)
  await page.wait('真实 Web Audio 排定两首本机 WAV', `${starts}.length === 2 && ${probe}.rms() > 0.07 && !${media}`)
  const gapless = await page.evaluate(starts)
  assert.equal(gapless[0].voice, 1)
  assert.equal(gapless[1].voice, -1)
  assert.ok(Math.abs(gapless[1].when - gapless[0].when - gapless[0].duration) < 1e-7)
  const mute = select('.win-bottom [data-volbtn]')
  await page.click(mute)
  await page.wait('本机缓冲路径实际静音', `${probe}.rms() < 0.001`)
  await page.click(mute)
  await page.wait('恢复音量后同一输出图实际有声音', `${probe}.rms() > 0.07`)
  const baseline = await page.evaluate(`${probe}.rms()`)
  await apply(false, true)
  await page.wait('本机输出实际通过 EQ 前级', `Math.abs(${probe}.rms() - ${baseline / 2}) < 0.012`)
  await apply(false)

  await page.click(mute, 'right')
  await page.click(select('.choice-panel:not([inert]) [data-choice="pcm-speaker"]'))
  await page.wait('设备 API 应用到实际 PCM 时钟的 Context', `${probe}.activeAudio.sinkId === 'pcm-speaker' && ${probe}.rms() > 0.07`)

  await page.click(control('《常规播放 WAV》的更多操作'))
  await page.click(menuNext)
  await page.wait('编辑队列后取消既有调度且当前曲继续播放', `${starts}[1].stopped && ${starts}.length === 2 && ${probe}.rms() > 0.07`)
  await page.click(control('《衔接测试 WAV》的更多操作'))
  await page.click(menuNext)
  await page.wait('恢复的队列顺序只重排一次接缝', `${starts}.length === 3 && ${starts}[2].voice === -1`)

  // 尚未到达接缝时撤销原调度，暂停后进度保持，定位重播排定新一次衔接。
  await page.click(bottomPlay)
  await page.wait('暂停撤销待播放的后继音轨', `${starts}.every(item => item.stopped)`)
  const paused = await page.evaluate(`${readState}().then(({ state }) => state.t)`)
  await delay(220)
  assert.equal(await page.evaluate(`${readState}().then(({ state }) => state.t)`), paused)
  await apply(true)
  await page.evaluate(`(() => { const progress = ${bottomSeek}; progress.value = '420'; progress.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await page.click(bottomPlay)
  await page.wait('定位复播重新排定交叉淡化', `${starts}.length === 5 && !${media}`)
  const faded = await page.evaluate(`${starts}.slice(3)`)
  assert.ok(faded[0].offset > 2)
  assert.ok(Math.abs(faded[1].when - faded[0].when - faded[0].duration + 1) < 1e-7)
  await page.wait('交接后同一播放状态和媒体会话同步第二首', `${readState}().then(({ state, tracks }) =>
    state.playing && tracks[state.idx]?.title === '衔接测试 WAV' && state.queuePosition === 1 && state.recent[0] === state.idx &&
    state.t > 0.08 && state.t < 1.4 && window.localAudioIpc.mediaUpdates.at(-1)?.track.title === '衔接测试 WAV')`)
  await page.wait('不匹配采样率的后继本机文件使用普通解码和原设备', `${media}?.src.endsWith('/' + 'd'.repeat(32)) && ${media}?.currentTime > 0.1 && ${media}.sinkId === 'pcm-speaker'`)
  assert.equal(await page.evaluate(`${starts}.length`), 5)
  assert.ok((await page.evaluate('window.localAudioIpc.opens')).includes('d'.repeat(32)))
  await page.click(bottomPlay)
  console.log('通过真实 Chromium 本机 WAV 顺序衔接、交叉淡化、暂停定位、媒体会话和普通解码回退')
}

// 用真实 FLAC 波形核对标签开启、切到无标签媒体和原声回退三条路径。
async function checkReplayGain() {
  const media = select('audio[src]')
  // 同一测试媒体在每个独立上下文打开，只有明确启用的设置请求响度增益。
  async function openTagged(mode, noWebAudio = false) {
    const page = await open(920, 650, 'liquid', {}, [], mode)
    if (noWebAudio) await page.evaluate('window.AudioContext = undefined; null')
    await page.evaluate('location.hash = "/upload"')
    await page.click(select('[data-native-local-pick]'))
    await page.click(control('播放《本机测试 FLAC》'))
    await page.wait('真实 FLAC 媒体成功解码', `${media}?.currentTime > 0.2 && ${media}?.duration > 10`)
    return page
  }

  const processed = await openTagged('local-replaygain')
  await processed.wait('关闭 EQ 时独立 ReplayGain 实际衰减波形',
    'Math.abs(window.replayGainProbe?.ratio() - 0.5012) < 0.05 && Math.abs(window.replayGainProbe.output.gain.value - 0.5012) < 0.01')
  await processed.evaluate('window.localAudioIpc.setNormalize(false); null')
  await processed.wait('播放中关闭立即渐回原声', 'Math.abs(window.replayGainProbe?.ratio() - 1) < 0.04')
  await processed.evaluate(`window.localAudioIpc.setNormalize(true); window.localAudioIpc.setNormalize(false);
    window.localAudioIpc.setNormalize(true); null`)
  await processed.wait('快速切换保留最后一次设置且播放进度继续',
    `${media}.currentTime > 0.3 && Math.abs(window.replayGainProbe?.ratio() - 0.5012) < 0.05`)
  await processed.evaluate('location.hash = "/downloads"')
  await processed.click(control('播放试听《试听下载样本》'))
  await processed.wait('切到无标签 WAV 后真实波形恢复到原始音量',
    `${media}?.src.endsWith('/' + 'b'.repeat(32)) && ${media}.currentTime > 0.2 && Math.abs(window.replayGainProbe?.ratio() - 1) < 0.04`)

  const disabled = await openTagged('local-replaygain-off')
  assert.equal(await disabled.evaluate('window.replayGainProbe'), null)
  const fallback = await openTagged('local-replaygain', true)
  assert.equal(await fallback.evaluate('window.replayGainProbe'), null)
  console.log('通过真实 FLAC 和 Web Audio 样本对照，验证 ReplayGain、无标签切换、默认关闭和原声回退')
}

// 通过首批界面控件真实选择语言，验证即时更新、取消和重载后的保存。
async function checkLanguage() {
  const page = await open(960, 710, 'liquid', {})
  await page.evaluate('location.hash = "/settings"')
  const appearance = select('[data-slide-value="appearance"]')
  const chinese = select('button[aria-label^="界面语言，"]')
  const english = select('button[aria-label^="Interface language，"]')
  const homeTitle = select('[data-chrome-title]')
  await page.click(appearance)
  await page.click(chinese)
  await page.click(select('[data-choice="en"]'))
  await page.wait('草稿即时更新界面和文档语言', `document.documentElement.lang === 'en' && !!${english}`)
  await page.click(control('Cancel'))
  await page.wait('取消保留简体中文', `document.documentElement.lang === 'zh-CN' && ${homeTitle}?.textContent.trim() === '首页'`)
  await page.evaluate('location.hash = "/settings"')
  await page.click(appearance)
  await page.click(chinese)
  await page.click(select('[data-choice="en"]'))
  await page.click(control('Save'))
  await page.wait('应用语言后导航使用英文', `${homeTitle}?.textContent.trim() === 'Home' &&
    document.querySelector('[data-nav="library"]')?.textContent.includes('Library')`)
  await page.reload()
  await page.wait('重载恢复语言并保留本机曲库', `document.documentElement.lang === 'en' &&
    ${homeTitle}?.textContent.trim() === 'Home' && document.body.innerText.includes('本地导入样本')`)
  console.log('通过语言切换、取消草稿、保存和重载后保持本机曲库')
}

// 关于页使用真实设置窗和组件，只替换更新命令及状态，避免触发外部下载或安装。
async function checkAboutUpdate() {
  const primary = select('.update-primary')
  const link = select('.release-notes')
  const progress = select('.update-actions[role="progressbar"]')
  const height = "document.querySelector('.update-summary').offsetHeight"
  const command = 'window.updateActions.at(-1)'
  for (const theme of ['frosted', 'liquid']) {
    const page = await open(860, 740, theme, {}, [], 'download-settings')
    if (theme === 'liquid') await page.reduceMotion()
    await page.click(select('[data-slide-value="about"]'))
    await page.wait('关于页面直接显示更新区域', `!!${primary} && !document.querySelector('.about-art')`)
    await page.evaluate(`(async () => {
      const updater = (await import('/src/stores/app-updater.ts')).useAppUpdaterStore()
      window.updateActions = []
      window.testUpdate = next => Object.assign(updater.state, { phase:'latest', reason:'', version:'', deferred:false,
        error:'', errorStage:'', downloaded:0, total:0 }, next)
      updater.command = key => window.updateActions.push(key)
      updater.openRelease = () => window.updateActions.push('release')
    })()`)
    // 实测按钮边界和标题换行，版本号与错误文本不能撑宽滚动容器。
    async function phase(next, expected) {
      await page.evaluate(`window.testUpdate(${JSON.stringify(next)})`)
      await page.wait('更新阶段 ' + next.phase, `${primary}.textContent.trim() === ${JSON.stringify(expected)} &&
        document.querySelector('.update-card').dataset.phase === ${JSON.stringify(next.phase)}`)
      assert.ok(await page.evaluate(`(() => {
        const card = document.querySelector('.update-card')
        const bounds = card.getBoundingClientRect()
        return card.scrollWidth <= card.clientWidth + 1 && [...card.querySelectorAll('button')].every(button => {
          const box = button.getBoundingClientRect()
          return box.left >= bounds.left && box.right <= bounds.right
        })
      })()`))
    }
    await phase({ phase: 'latest' }, '检查并下载更新')
    await page.wait('显示最新版本', "document.querySelector('.update-title')?.textContent.includes('最新版本')")
    await page.screenshot('about-' + theme, '!!' + primary)
    await page.click(link)
    assert.equal(await page.evaluate(command), 'release')
    await page.click(primary)
    assert.equal(await page.evaluate(command), 'check')
    await phase({ phase:'checking' }, '检查中')
    assert.ok(await page.evaluate(`${primary}.disabled && ${primary}.getAttribute('aria-busy') === 'true'`))
    await phase({ phase:'available', version:'0.2.0' }, '下载更新')
    await page.click(primary)
    assert.equal(await page.evaluate(command), 'download')
    const normalHeight = await page.evaluate(height)
    await phase({ phase:'downloading', version:'0.2.0', downloaded:13 * 1048576, total:25 * 1048576 }, '下载中52%13.0 / 25.0 MiB')
    await page.wait('进度反映真实字节', `${progress}?.getAttribute('aria-valuenow') === '52'`)
    await page.wait('切换为下载标题', "document.querySelector('.update-title')?.textContent.includes('正在下载')")
    assert.equal(await page.evaluate(height), normalHeight)
    assert.ok(await page.evaluate(`${primary}.disabled && ${primary}.getAttribute('aria-busy') === 'true' &&
      ${primary}.querySelector('.update-track')?.style.transform === 'scaleX(0.52)' && !${primary}.querySelector('.base-button-spinner')`))
    await page.screenshot('about-download-' + theme, '!!' + progress)
    await page.resize(680, 520)
    const narrowHeight = await page.evaluate(height)
    await phase({ phase:'downloading', version:'0.2.0', downloaded:1048576 }, '下载中已下载 1.0 MiB')
    assert.equal(await page.evaluate(height), narrowHeight)
    await page.screenshot('about-unknown-' + theme, '!!' + progress)
    assert.equal(await page.evaluate(`${progress}.hasAttribute('aria-valuenow')`), false)
    await phase({ phase:'ready', version:'0.2.0' }, '立即更新')
    await page.wait('就绪后结束进度显示', `!${progress} && !!document.querySelector('.update-later')`)
    await page.click(select('.update-later'))
    assert.equal(await page.evaluate(command), 'defer')
    await page.click(primary)
    assert.equal(await page.evaluate(command), 'install')
    await phase({ phase:'installing' }, '安装中')
    for (const errorStage of ['install', 'download', 'check']) {
      await phase({ phase:'error', errorStage, error:'模拟失败原因'.repeat(50) }, '重试')
      await page.click(primary)
      assert.equal(await page.evaluate(command), errorStage)
    }
    await page.click(select('.update-error summary'))
    await page.screenshot('about-error-' + theme, "!!document.querySelector('.update-error[open]')")
    await phase({ phase:'available', version:'0.2.0', reason:'manual' }, '前往下载')
    await page.click(primary)
    assert.equal(await page.evaluate(command), 'release')
  }
  console.log('通过关于页双材质、窄窗、下载进度、重试及安装操作回归')
}

// 在隔离上下文中验证口令入口、网易云会话、队列错误与主窗权限收回。
async function checkDownloadAccess() {
  const version = select('[data-about-version]')
  const modal = select('[data-download-access][open]')
  const input = select('#download-passphrase')
  const submit = select('[data-download-access-submit]')
  const about = select('[data-slide-value="about"]')
  const storage = select('[data-slide-value="storage"]')
  const action = select('.context-menu:not(.context-menu-leave-active) [data-action="download"]')
  const materials = []
  for (const theme of ['frosted', 'liquid']) {
    const settings = await open(720, 550, theme, {}, [], 'download-settings')
    if (theme === 'liquid') await settings.reduceMotion()
    await settings.click(storage)
    await settings.wait('未授权时只显示缓存设置', `document.body.innerText.includes('音频缓存目录') &&
      !document.body.innerText.includes('下载保存目录') && !document.body.innerText.includes('下载音质')`)
    await settings.click(about)
    await settings.click(version)
    for (let i = 0; i < 3; i++) await settings.key('Enter')
    assert.equal(await settings.evaluate(`!!${modal}`), false)
    await settings.key('Enter')
    await settings.wait('第 5 次打开授权框并聚焦口令', `!!${modal} && document.activeElement === ${input}`)
    materials.push(await settings.evaluate(`getComputedStyle(${modal}).backdropFilter`))
    if (theme === 'liquid') assert.equal(await settings.evaluate(`${modal}.getAnimations().length`), 0)
    if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
      await settings.screenshot('access-' + theme, `!!${modal}`)
    await settings.evaluate(`${input}.value = 'cancel-me'`)
    await settings.key('Escape')
    await settings.wait('取消后清空输入并恢复版本号焦点', `!${modal} && !${input}?.value && document.activeElement === ${version}`)
    for (let i = 0; i < 5; i++) await settings.key('Enter')
    await settings.wait('允许再次打开', `!!${modal} && document.activeElement === ${input}`)
    await settings.evaluate(`${input}.value = 'incorrect-fixture'`)
    await settings.key('Enter')
    await settings.wait('错误口令留在弹窗中并清空输入', `window.localAudioIpc.attempts === 1 &&
      document.activeElement === ${input} && !${input}.value && document.body.innerText.includes('口令不正确')`)
    await settings.evaluate(`${input}.value = 'only-for-browser-fixture'`)
    await settings.key('Enter')
    await settings.key('Enter')
    await settings.key('Escape')
    await settings.wait('验证期间拒绝重复提交，不泄漏输入', `!!window.localAudioIpc.finishUnlock && !!${modal} &&
      window.localAudioIpc.attempts === 2 && ${submit}.disabled && !${input}.value &&
      !JSON.stringify(localStorage).includes('only-for-browser-fixture')`)
    await settings.evaluate('window.localAudioIpc.finishUnlock()')
    await settings.wait('授权后关闭并显示下载设置', `!${modal} && ${storage}.innerText.includes('缓存与下载')`)
    await settings.click(storage)
    await settings.wait('授权后可配置下载目录和音质', "document.body.innerText.includes('下载保存目录') && document.body.innerText.includes('网易云音乐下载音质')")
    await settings.click(about)
    for (let i = 0; i < 5; i++) await settings.click(version)
    await settings.wait('已解锁时提供锁定确认', `!!${modal} && !${input} && ${submit}.innerText.includes('锁定')`)
    await settings.click(submit)
    await settings.wait('锁定本设备立即生效', `!${modal} && !window.localAudioIpc.allowed && ${storage}.innerText.trim() === '缓存'`)
  }
  assert.notEqual(materials[0], materials[1])
  const songList = playlist('netease', '80192', '指定曲目')
  songList.tracks[0].album = '下载测试专辑'
  songList.tracks[0].coverUrl = origin + '/images/pop-boombox.webp'
  const page = await open(980, 710, 'liquid', {}, [
    playlist('netease', '80191', '当前曲目'), songList,
  ], 'download-locked')
  await page.navigate('/downloads')
  await page.wait('未授权拒绝旧地址及页签', `location.hash === '#/upload' && !!${select('[data-content-import-tabs]')} &&
    !${select('[data-slide-value="downloads"]')} && !window.localAudioIpc.downloadReads`)
  await page.navigate('/library')
  const more = control('《歌曲 指定曲目》的更多操作')
  await page.click(control('播放《歌曲 当前曲目》'))
  await page.evaluate('window.localAudioIpc.accessChanged(true)')
  await page.click(more)
  await page.wait('事件本身不能授予权限', `!!${select('[data-action="play-next"]')} && !${action}`)
  await page.key('Escape')
  await page.evaluate('window.localAudioIpc.allowed = true; window.localAudioIpc.accessChanged(true)')
  await page.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await ${loadPlaybackSession}
    await acceptPlaybackGrant({ userId: '801', displayName: '下载验证账号', avatarUrl: null }, {
      token: 'P'.repeat(43), expiresAt: new Date(Date.now() + 120000).toISOString(), isVip: true,
    })
  })()`)
  await page.click(more)
  await page.click(action)
  const picker = select('[data-download-quality-dialog][open]')
  const confirmDownload = select('[data-download-quality-dialog][open] [data-confirm-download]')
  const qualityRadio = value => select('[data-download-quality-dialog][open] input[value="' + value + '"]')
  await page.wait('下载前仅查询指定曲目的账号许可，按设置预选极高', `!!${picker} &&
    window.localAudioIpc.qualityReads[0]?.id === '801921' && window.localAudioIpc.qualityReads[0].playback?.token === 'P'.repeat(43) &&
    !window.localAudioIpc.downloads.length && ${qualityRadio('exhigh')}?.checked &&
    ${picker}.querySelectorAll('input').length === 4 && !${qualityRadio('hires')} &&
    ${picker}.innerText.includes('320 kbps') && ${picker}.innerText.includes('8.8 MiB')`)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await page.screenshot('download-qualities-liquid', `!!${picker} && !${select('.notification-toast')}`)
  await page.evaluate('window.localAudioIpc.legacyCovers = true; window.localAudioIpc.cacheUnavailable = true')
  await page.click(confirmDownload)
  await page.wait('菜单下载指定曲目，绑定当前网易云会话且不切歌', `window.localAudioIpc.downloads.length === 1 &&
    window.localAudioIpc.downloads[0].input.id === '801921' && window.localAudioIpc.downloads[0].input.quality === 'exhigh' &&
    window.localAudioIpc.downloads[0].input.album === '下载测试专辑' &&
    window.localAudioIpc.downloads[0].input.coverUrl === location.origin + '/images/pop-boombox.webp' &&
    window.localAudioIpc.downloads[0].input.playback?.token === 'P'.repeat(43) &&
    window.localAudioIpc.downloads[0].input.playback.server.endsWith('/api/v1') &&
    !JSON.stringify(localStorage).includes('P'.repeat(43)) && !JSON.stringify(sessionStorage).includes('P'.repeat(43)) &&
    !('apiBaseUrl' in window.localAudioIpc.downloads[0].input) && (${control('播放《歌曲 当前曲目》')})?.getAttribute('aria-current') === 'true'`)
  const link = select('.notification-toast a.notification-link')
  const queueHeading = select('#download-queue-title')
  await page.wait('成功入队提供可定位的进度链接', `${link}?.hash === '#/downloads' && ${link}.textContent === '查看进度'`)
  await page.hover(link)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await page.screenshot('download-progress-link', `!!${link}`)
  await page.click(link)
  const running = select('[data-download-phase="running"]')
  const offline = select('[data-download-records] li')
  await page.wait('点击通知后定位下载队列，任务展示已选歌曲的封面、歌手与专辑', `
    location.hash === '#/downloads' && document.activeElement === ${queueHeading} &&
    ${running}?.innerText.includes('测试歌手 · 下载测试专辑') &&
    ${running}.querySelector('img')?.src.endsWith('pop-boombox.webp') &&
    ${running}.querySelector('img').naturalWidth > 0`)
  await page.wait('下载记录显示本地缩略图和专辑', `${offline}?.innerText.includes('测试歌手 · 本地测试专辑') &&
    ${offline}.querySelector('img')?.src.startsWith('data:image/jpeg;base64,') &&
    ${offline}.querySelector('img').naturalWidth === 96`)
  await page.wait('同曲目的两份旧记录首次补图失败时共用公开封面', `
    window.localAudioIpc.covers.length === 1 && window.localAudioIpc.covers[0].coverUrl.endsWith('pop-boombox.webp') &&
    [...document.querySelectorAll('[data-download-key^="missing-"] img')].filter(img => img.src.endsWith('pop-boombox.webp')).length === 2`)
  await page.evaluate('window.localAudioIpc.cacheUnavailable = false')
  await page.click(control('刷新记录'))
  await page.wait('刷新相同记录只补图一次并共享离线缩略图', `
    window.localAudioIpc.covers.length === 2 &&
    [...document.querySelectorAll('[data-download-key^="missing-"] img')].filter(img => img.naturalWidth === 96).length === 2`)
  await page.evaluate('window.localAudioIpc.legacyCovers = false')
  await page.evaluate('history.back()')
  await page.wait('从下载管理可返回原歌曲列表', `location.hash === '#/library' && !!(${more})`)
  await page.hover(more)
  await page.click(more)
  await page.wait('还有可选音质时仍能打开菜单', `${action}?.disabled === false`)
  await page.click(action)
  await page.wait('只禁用已排队的档位，关闭后不会重复提交', `${qualityRadio('exhigh')}?.disabled &&
    ${qualityRadio('higher')}?.checked && !${qualityRadio('standard')}.disabled`)
  await page.key('Escape')
  await page.wait('退出选档不提交', `!${picker} && window.localAudioIpc.downloads.length === 1`)
  await page.click(select('[data-bottom-queue-toggle]'))
  await page.click(select('.main-queue [data-queue-more]'))
  await page.wait('播放队列使用相同下载菜单', `!!${action}`)
  await page.key('Escape')
  await page.key('Escape')
  await page.navigate('/downloads')
  await page.wait('下载管理与歌曲菜单共用任务', `!!${running}`)
  const failure = '网易云没有提供该音质的下载文件，请检查下载权益或切换音质。（HTTP 409，网易云返回码 -120）'
  await page.evaluate(`window.localAudioIpc.downloads[0].ticket.reject(${JSON.stringify(failure)})`)
  const failed = select('[data-download-phase="failed"]')
  await page.wait('队列行内显示具体原因与平台返回码，不重复弹出相同错误', `
    ${failed}?.innerText.includes(${JSON.stringify(failure.split('（')[0])}) && ${failed}.innerText.includes('HTTP 409，网易云返回码 -120') &&
    ${failed}.innerText.includes('网易云音乐') && ${failed}.innerText.includes('极高') &&
    !${select('.notification-toast')}?.innerText.includes('网易云返回码') &&
    ${failed}.scrollWidth <= ${failed}.clientWidth`)
  await page.wait('封面与右侧操作垂直对齐，错误说明占据独立整行', `(() => {
    const row = ${failed}
    const cover = row.querySelector('img').getBoundingClientRect()
    const tools = row.querySelector('.download-entry-actions').getBoundingClientRect()
    const reason = row.querySelector('.download-error').getBoundingClientRect()
    return Math.abs((cover.top + cover.bottom) - (tools.top + tools.bottom)) < 2 &&
      reason.top > cover.bottom && reason.width >= row.clientWidth - 1
  })()`)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await page.screenshot('download-failure', `!!${failed} && !${select('.notification-toast')}`)
  const retryQuality = select('[data-download-retry-quality] button')
  const choices = '[role="menu"][aria-label="重试音质《歌曲 指定曲目》"]:not([inert])'
  await page.click(retryQuality)
  await page.wait('失败行单独提供较高及标准音质', `!!${select(choices + ' [data-choice="higher"]')} &&
    !!${select(choices + ' [data-choice="standard"]')} && !${select(choices + ' [data-choice="hires"]')}`)
  await page.key('Escape')
  await page.wait('取消选档恢复焦点，不触发下载', `document.activeElement === ${retryQuality} &&
    ${retryQuality}.getAttribute('aria-label').endsWith('，极高') && window.localAudioIpc.downloads.length === 1`)
  await page.click(retryQuality)
  await page.click(select(choices + ' [data-choice="standard"]'))
  await page.wait('只修改本次重试，保留失败时的请求档位和原设置', `
    ${retryQuality}.getAttribute('aria-label').endsWith('，标准') && ${failed}.innerText.includes('极高') &&
    ${select('#download-current-hint')}.innerText.includes('极高') && window.localAudioIpc.downloads.length === 1`)
  await page.click(control('重新下载《歌曲 指定曲目》'))
  await page.wait('重试保留网易云身份，重新申请选择的音质并清除旧错误', `window.localAudioIpc.downloads.length === 2 &&
    window.localAudioIpc.downloads[1].input.quality === 'standard' &&
    window.localAudioIpc.downloads[1].input.playback?.token === 'P'.repeat(43) &&
    ${running}?.innerText.includes('标准') && !document.body.innerText.includes('网易云返回码')`)
  await page.evaluate(`window.localAudioIpc.downloads[1].ticket.resolve({
    key: 'retry-success', platform: 'netease', id: '801921', title: '歌曲 指定曲目',
    artist: '测试歌手', album: '下载测试专辑', fileName: 'retry.wav', bytes: 2048, status: 'full', quality: 'standard'
  })`)
  await page.wait('授权通过后按实际音质入库，同一任务只留一份记录', `!${select('[data-download-task]')} &&
    ${offline}?.innerText.includes('下载测试专辑') && ${offline}.innerText.includes('标准')`)
  await checkDownloadRecords(page, 'liquid')
  await page.evaluate('window.localAudioIpc.allowed = false; window.localAudioIpc.accessChanged(false)')
  await page.wait('撤销后离开下载管理并隐藏旧入口', `location.hash === '#/upload' && !${select('[data-slide-value="downloads"]')}`)
  const longName = '雾中车站 · ' + 'Rain on the Platform (Original Instrumental Edition) '.repeat(3).trim()
  const longList = structuredClone(songList)
  longList.tracks[0].title = longName
  const keyboard = await open(760, 640, 'frosted', {}, [longList], 'local')
  await keyboard.reduceMotion()
  await keyboard.navigate('/library')
  await keyboard.click(control('《' + longName + '》的更多操作'))
  await keyboard.click(action)
  await keyboard.wait('长标题的音质对话框保留确认前的选择', `!!${picker} && ${qualityRadio('exhigh')}?.checked &&
    ${picker}.scrollWidth <= ${picker}.clientWidth && !window.localAudioIpc.downloads.length`)
  await keyboard.evaluate(`${qualityRadio('exhigh')}.focus()`)
  await keyboard.key('ArrowDown')
  await keyboard.wait('方向键选择无损', `${qualityRadio('lossless')}.checked`)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1') await keyboard.screenshot('download-qualities-frosted', `!!${picker}`)
  await keyboard.key('Enter')
  await keyboard.wait('按确认的档位入队', `window.localAudioIpc.downloads[0]?.input.quality === 'lossless' && !${picker}`)
  await keyboard.wait('键盘可聚焦通知链接', `!!${link} && ${link}.tabIndex === 0`)
  await keyboard.evaluate(`${link}.focus()`)
  await keyboard.key('Enter')
  await keyboard.wait('减少动效时回车同样定位队列', `location.hash === '#/downloads' &&
    document.activeElement === ${queueHeading} && !!${running} && !${link}`)
  await keyboard.evaluate(`window.localAudioIpc.downloads[0].ticket.reject(${JSON.stringify(failure)})`)
  await keyboard.wait('长标题不会挤掉状态、操作或原因', `!!${failed} && ${failed}.scrollWidth <= ${failed}.clientWidth &&
    ${failed}.querySelector('strong').textContent === ${JSON.stringify(longName)} &&
    ${failed}.querySelector('strong').scrollWidth > ${failed}.querySelector('strong').clientWidth &&
    ${failed}.innerText.includes('网易云返回码 -120') && ${retryQuality}.getAttribute('aria-label').endsWith('，无损')`)
  await keyboard.evaluate(`${failed}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await keyboard.screenshot('download-failure-long', `!!${failed}`)
  console.log('通过口令验证、双材质、权限收回、网易云会话、进度链接、封面专辑、错误详情与队列重试')
}

// 双材质复现侧栏折叠、滚动、歌单工具栏及设置分类顶部留白，全部使用隔离数据。
async function checkPanelSpacing() {
  for (const theme of ['frosted', 'liquid']) {
    const page = await open(1360, 760, theme, {}, [playlist('netease', '96025', '沿海公路')], 'local')
    if (theme === 'liquid') await page.reduceMotion()
    const toggle = select('[data-np-toggle]')
    const tools = select('[data-panel="downloads"] [aria-label="存储设置"]')
    const main = select('main.main')
    const ready = `!!${tools} && !${toggle}.getAnimations().length && !${main}.getAnimations().length &&
      !${toggle}.parentElement.getAnimations().length`
    await page.navigate('/downloads')
    await page.wait('下载页就绪', ready)
    const separate = `(() => {
      const arrow = ${toggle}.getBoundingClientRect()
      const settings = ${tools}.getBoundingClientRect()
      return arrow.left - settings.right >= 7 && Math.abs(arrow.top + arrow.bottom - settings.top - settings.bottom) <= 2 &&
        [${toggle}, ${tools}].every(button => {
          const box = button.getBoundingClientRect()
          return button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
        })
    })()`
    if (await page.evaluate(`${toggle}.getAttribute('aria-expanded') === 'false'`)) await page.click(toggle)
    await page.wait('侧栏展开时按钮对齐且可独立点击', `${ready} && ${toggle}.getAttribute('aria-expanded') === 'true' && ${separate}`)
    await page.click(toggle)
    const collapsed = `${ready} && ${toggle}.getAttribute('aria-expanded') === 'false' && ${separate}`
    await page.wait('收起侧栏后存储设置旁留出独立空间', collapsed)
    await page.hover(select('[data-content-import-tabs]'))
    await page.screenshot('spacing-downloads-' + theme, collapsed)
    await page.resize(1060, 410)
    await page.evaluate(`${main}.scrollTop = ${main}.scrollHeight`)
    await page.wait('下载页滚动时按钮不会被固定箭头遮挡', `${main}.scrollTop > 0 &&
      [...${main}.querySelectorAll('button')].every(button => button.getBoundingClientRect().right + 7 <= ${toggle}.getBoundingClientRect().left)`)
    await page.evaluate(`${main}.scrollTop = 0; ${toggle}.focus()`)
    for (let i = 0; i < 3; i++) await page.key('Enter')
    await page.wait('快速开合后保持焦点和最后的展开状态', `${ready} && document.activeElement === ${toggle} &&
      ${toggle}.getAttribute('aria-expanded') === 'true' && ${separate}`)
    await page.resize(980, 660)
    await page.wait('窄窗隐藏箭头并收回预留空间', `!${toggle}.getClientRects().length && getComputedStyle(${main}).paddingRight === '22px'`)

    await page.resize(1360, 760)
    await page.navigate('/playlist?playlist=netease%3A96025')
    const trigger = select('.playlist-layout .choice-trigger')
    const first = select('.playlist-layout .track-table-row')
    for (const width of [1360, 1120, 490]) {
      await page.resize(width, 760)
      const spaced = `(() => {
        const root = document.querySelector('.playlist-layout')
        if (!root?.querySelector('.pl-head-glow') || !root.querySelector('.pl-actions .playlist-filter') ||
            root.querySelectorAll('.track-table-row').length !== 10) return false
        const box = selector => root.querySelector(selector).getBoundingClientRect()
        const play = box('.banner-play'), sort = box('.choice-trigger'), filter = box('.playlist-filter')
        return Math.abs(sort.top + sort.bottom - filter.top - filter.bottom) < 2 &&
          sort.right + 7 <= filter.left && filter.right <= root.getBoundingClientRect().right + 1 &&
          box('.pl-head-glow').bottom - filter.bottom >= 11 &&
          box('.track-table-row').top - root.closest('main').getBoundingClientRect().top <= 230 &&
          (${width} > 640 ? Math.abs(sort.top + sort.bottom - play.top - play.bottom) < 2 &&
            Math.abs(box('.table-head').top - box('.pl-head').bottom) < 1 : filter.top > play.bottom)
      })()`
      await page.wait('排序和搜索并入操作区，标题栏下直接展示表头和歌曲 ' + width, spaced)
      const coversReady = `[...document.querySelectorAll('.playlist-layout .tt img')].every(img =>
        img.getBoundingClientRect().top >= ${main}.getBoundingClientRect().bottom || img.naturalWidth > 0)`
      await page.screenshot('spacing-playlist-' + theme + '-' + width, coversReady)
      if (width !== 1360) continue
      const visibleCount = await page.evaluate(`(() => {
        const rows = [...document.querySelectorAll('.playlist-layout .track-table-row')]
        const bottom = ${main}.getBoundingClientRect().bottom
        return rows.filter(row => row.getBoundingClientRect().bottom <= bottom).length
      })()`)
      assert.ok(visibleCount >= 8, '1360×760 首屏至少完整显示八首歌曲')
      await page.click(toggle)
      await page.wait('收起右栏后排序和搜索仍和播放按钮对齐', `${toggle}.getAttribute('aria-expanded') === 'false' &&
        !${toggle}.parentElement.getAnimations().length && ${spaced}`)
      await page.hover(select('.playlist-layout [data-pl-name]'))
      await page.screenshot('spacing-playlist-' + theme + '-collapsed', coversReady)
      await page.click(toggle)
      await page.wait('侧栏恢复后保持列表布局', `!${toggle}.parentElement.getAnimations().length && ${spaced}`)
      await page.click(trigger)
      const menu = select('[role="menu"][aria-label="列表排序"]:not([inert])')
      await page.wait('四个排序选项保留', `${menu}?.querySelectorAll('[data-choice]').length === 4`)
      await page.key('End')
      await page.key('Enter')
      await page.wait('按时长排列并恢复焦点', `${first}.innerText.includes('岛屿') && document.activeElement === ${trigger}`)
      await page.evaluate(`{
        const field = document.querySelector('.playlist-filter input')
        field.focus()
        field.value = '夜航'
        field.dispatchEvent(new InputEvent('input', { bubbles: true }))
      }`)
      await page.wait('搜索完整歌单', `${first}.innerText.includes('夜航列车') && document.querySelectorAll('.playlist-layout .track-table-row').length === 1`)
      await page.key('Escape')
      await page.wait('清空搜索仍按时长排序', `${first}.innerText.includes('岛屿')`)
      await page.click(trigger)
      await page.key('Home')
      await page.key('Enter')
      await page.wait('恢复默认顺序', `${first}.innerText.includes('夜航列车') && !${menu}`)
    }

    const settings = await open(860, 730, theme, {}, [], 'download-settings')
    if (theme === 'liquid') await settings.reduceMotion()
    for (const key of ['general', 'audio', 'storage', 'appearance', 'desktop', 'shortcuts', 'about']) {
      const tab = select('.settings-sidebar [data-slide-value="' + key + '"]')
      const body = select('.settings-body [data-section="' + key + '"]')
      await settings.click(tab)
      const compact = `!!${body} && !${body}.getAnimations().length && ${tab}.getAttribute('aria-current') === 'page' &&
        !document.querySelector('.settings-head, .settings-caption, [data-heading]') &&
        ${body}.closest('[role="region"]').getAttribute('aria-label') &&
        Math.abs(${body}.getBoundingClientRect().top - document.querySelector('.settings-chrome').getBoundingClientRect().bottom - 16) < 1 &&
        document.querySelector('.settings-main > .panel-actions').getBoundingClientRect().bottom <= innerHeight &&
        !document.querySelector('.draft-status')`
      await settings.wait('设置分类去掉重复标题并保留区域名称 ' + key, compact)
      if (key === 'storage') {
        await settings.wait('浏览缓存目录不更改草稿', `document.querySelector('#cache-directory')?.value &&
          !document.querySelector('.draft-status') && document.querySelector('.settings-main > footer .apply-settings').disabled`)
      }
      if (key === 'desktop') await settings.screenshot('spacing-desktop-' + theme, compact)
    }
    await settings.resize(600, 490)
    await settings.click(select('.settings-chrome .chrome-nav button'))
    await settings.wait('窄窗返回快捷键并能滚到最后', `!!${select('[data-section="shortcuts"]')} && (() => {
      const area = document.querySelector('.settings-main [role="region"]')
      area.scrollTop = area.scrollHeight
      return area.getBoundingClientRect().bottom <= document.querySelector('.settings-main > .panel-actions').getBoundingClientRect().top + 1 &&
        area.scrollHeight - area.scrollTop <= area.clientHeight + 1
    })()`)
    await settings.evaluate("document.querySelector('.settings-sidebar [aria-current=page]').focus()")
    await settings.key('ArrowDown')
    await settings.key('ArrowDown')
    await settings.wait('快速切换仅显示最终分类，焦点跟随所选按钮', `document.activeElement?.dataset.slideValue === 'general' &&
      !!document.querySelector('.settings-body [data-section="general"]') && document.querySelector('.settings-main > [role="region"]').scrollTop === 0`)
    const sleep = '.settings-body [aria-label="睡眠定时器"]'
    await settings.evaluate(`document.querySelector('${sleep} [aria-pressed="true"]').focus()`)
    await settings.key('ArrowRight')
    await settings.wait('睡眠定时器方向键更新待应用标记', `!!document.querySelector('.draft-status') && document.activeElement.ariaPressed === 'true'`)
    await settings.key('ArrowLeft')
    await settings.wait('回到已应用值时自动移除待应用标记', `!document.querySelector('.draft-status') && document.activeElement.ariaPressed === 'true'`)
  }
  console.log('通过侧栏收展、下载操作避让、歌单留白、设置七个分类与窄窗回退')
}

// 用本地插图和模拟文件核对两种材质下的长标题、列对齐、试听标记和窄窗操作。
async function checkDownloadRecords(page, theme) {
  const rows = [
    ['夜航列车', '弦月', '沿海公路', 'stage', 'lossless', 44.1],
    ['Sunset Boulevard (Original Instrumental Version)', 'Arcade', 'A Long Way Home · Original Soundtrack', 'hero-pinkwave', 'exhigh', 8.8],
    ['从明天起', '白露', '春日限定', 'radio', 'high', 6.5],
    ['After the Rain', 'Faye', 'After the Rain', 'hero-tealtwin', 'hires', 82.7],
    ['透明色', '弦月', '浅色海岸', 'library', 'standard', 3.2],
    ['玻璃花房', '远山', '浅色海岸', 'boombox', null, 1.1],
  ].map(([title, artist, album, art, quality, size], index) => ({
    key: 'fixture-' + index, id: String(90000 + index), platform: index === 2 ? 'kugou' : 'netease',
    title, artist, album, fileName: 'fixture-' + index + '.wav', bytes: Math.round(size * 1024 ** 2),
    coverUrl: '/images/pop-' + art + '.webp', status: index === 5 ? 'preview' : 'full', quality,
  }))
  await page.evaluate('window.localAudioIpc.historyRows = ' + JSON.stringify(rows))
  await page.click(control('刷新记录'))
  const panel = select('[data-panel="downloads"]')
  const list = select('[data-download-records]')
  const first = select('[data-download-key="fixture-0"]')
  await page.wait('刷新后汇总所有文件和容量', `${list}?.innerText.includes('6 个文件') &&
    ${list}.innerText.includes('146.4 MiB') && ${first}?.querySelector('img').naturalWidth > 0 &&
    !!(${control('播放试听《玻璃花房》')})`)
  for (const width of [1500, 1230, 760, 460]) {
    await page.resize(width, 820)
    await page.evaluate(`${panel}.closest('.main').scrollTo({ top: 0, behavior: 'instant' })`)
    await page.wait('封面、音质与播放键对齐，长名称不撑宽下载页', `(() => {
      const panel = ${panel}
      const rows = [...panel.querySelectorAll('[data-download-key]')]
      const anchor = rows[0].querySelector('.download-play').getBoundingClientRect()
      const album = rows[0].querySelector('.download-album')
      const credits = rows[0].querySelector('.download-credits')
      // 以下载内容区的容器断点为准，折叠侧栏后同一窗口宽度能显示更多列。
      const showAlbum = parseFloat(getComputedStyle(panel).width) > 810
      return (album.clientWidth > 0) === showAlbum && (credits.clientWidth > 0) !== showAlbum &&
        panel.scrollWidth <= panel.clientWidth + 1 && rows.every(row => {
        const button = row.querySelector('.download-play').getBoundingClientRect()
        const art = row.querySelector('img').getBoundingClientRect()
        return Math.abs(button.left - anchor.left) < 1 && button.right <= innerWidth &&
          Math.abs((button.top + button.bottom) - (art.top + art.bottom)) < 2 && row.scrollWidth <= row.clientWidth + 1
      })
    })()`)
    if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
      await page.screenshot('download-records-' + theme + '-' + width, `!!${first} && !${select('.notification-toast')}`)
  }
  const search = select('[aria-label="搜索下载记录"]')
  await page.evaluate(`{
    const input = ${search}
    input.focus()
    input.value = '没有这首歌'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }`)
  await page.wait('未命中时保留清空操作并重算数量', `!!${select('[data-download-no-results]')} &&
    ${list}.innerText.includes('0 个文件') && !${list}.innerText.includes('146.4 MiB')`)
  await page.key('Escape')
  await page.wait('退出搜索恢复记录数量和容量', `!!${first} && document.activeElement === ${search} &&
    ${list}.innerText.includes('146.4 MiB')`)
}

// 模拟原生请求超时、自动重试、恢复传输与取消，不能重复入队或继承旧进度。
async function checkDownloadQueue() {
  const native = await open(980, 720, 'frosted', {}, [playlist('netease', '80191', '队列测试')], 'local')
  await native.evaluate('location.hash = "/library"')
  await native.click(control('播放《歌曲 队列测试》'))
  await native.evaluate('location.hash = "/downloads"')
  await native.wait('提示下载前可选本曲音质', `
    ${select('#download-current-hint')}?.innerText.includes('下载前可选择') &&
    ${select('#download-current-hint')}.innerText.includes('极高')`)
  await native.evaluate('window.localAudioIpc.deferDownload = true')
  const picker = select('[data-download-quality-dialog][open]')
  const confirmDownload = select('[data-download-quality-dialog][open] [data-confirm-download]')
  await native.evaluate("window.localAudioIpc.qualityCase = 'delayed'")
  await native.click(control('下载当前歌曲'))
  await native.wait('未查到档位前不能提交', `!!window.localAudioIpc.pendingQuality && ${confirmDownload}?.disabled`)
  await native.key('Escape')
  await native.wait('取消选择不发起下载', `!${picker} && !window.localAudioIpc.downloads.length`)
  await native.evaluate("window.localAudioIpc.qualityCase = 'denied'")
  await native.click(control('下载当前歌曲'))
  await native.wait('账号拒绝时不使用公开音质替代', `${picker}?.innerText.includes('没有为当前账号开放下载') && ${confirmDownload}.disabled`)
  await native.evaluate("window.localAudioIpc.pendingQuality.resolve({qualities:[{ quality:'hires' }]}); window.localAudioIpc.qualityCase = 'empty'")
  await native.click(control('重新查询', picker))
  await native.wait('无档位时保留空态，取消的旧请求不覆盖', `${picker}?.innerText.includes('暂未查到') && ${confirmDownload}.disabled && !window.localAudioIpc.downloads.length`)
  await native.evaluate("window.localAudioIpc.qualityCase = 'legacy'")
  await native.click(control('重新查询', picker))
  await native.wait('老服务只展示公开目录中明确存在的音质', `${picker}?.innerText.includes('曲库提供') &&
    ${picker}.querySelectorAll('input').length === 2 && ${picker}.querySelector('input:checked')?.value === 'exhigh'`)
  await native.click(confirmDownload)
  const task = select('[data-download-task]')
  const running = select('[data-download-phase="running"]')
  await native.wait('启动同一首歌的单个任务', 'window.localAudioIpc.downloads.length === 1')
  for (const attempt of [1, 2]) {
    await native.evaluate(`window.localAudioIpc.downloads[0].progress.onmessage({
      receivedBytes: 0, totalBytes: null, retryAttempt: ${attempt}
    })`)
    await native.wait('超时后显示本次重试次数且允许取消', `${running}?.innerText.includes('超时重试 ${attempt}/2') &&
      (${control('取消下载《歌曲 队列测试》')})?.disabled === false &&
      document.querySelectorAll('[data-download-task]').length === 1 && window.localAudioIpc.downloads.length === 1`)
  }
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await native.screenshot('download-retrying', `!!${running} && !${select('.notification-toast')}`)
  await native.evaluate(`{
    window.localAudioIpc.deferDownload = false
    window.localAudioIpc.downloads[0].progress.onmessage({ receivedBytes: 512, totalBytes: 1024 })
  }`)
  await native.wait('进度来自原生实际写入回调', `${task}?.querySelector('progress')?.value === 512 &&
    ${task}?.querySelector('progress')?.max === 1024 && !!${running} &&
    !${task}.innerText.includes('超时重试') &&
    ${task}.innerText.includes('50%') && ${task}.innerText.includes('512 B')`)
  assert.equal(await native.evaluate("'playback' in window.localAudioIpc.downloads[0].input"), false)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1') {
    await native.screenshot('content-downloads-running', `!!${running} && !${select('.notification-toast')}`)
  }
  await native.click(control('暂停队列'))
  await native.click(control('取消下载《歌曲 队列测试》'))
  await native.wait('原生确认取消后保留可重试的任务', `${task}?.innerText.includes('已取消')`)
  await native.click(control('重新下载《歌曲 队列测试》'))
  assert.equal(await native.evaluate('window.localAudioIpc.downloads.length'), 1)
  await native.click(control('继续队列'))
  await native.wait('继续队列从头启动新的任务标识', 'window.localAudioIpc.downloads.length === 2')
  assert.ok(await native.evaluate('window.localAudioIpc.downloads[0].id !== window.localAudioIpc.downloads[1].id'))
  await native.evaluate(`window.localAudioIpc.downloads[1].ticket.resolve({
    key: 'download-fixture-new', platform: 'netease', id: '801911', title: '队列测试完成记录',
    artist: '测试歌手', album: '新入库专辑', fileName: 'queue.wav', bytes: 1024, status: 'full', quality: null,
  })`)
  await native.wait('只在原生提交完成后加入下载记录', `!${task} && document.body.innerText.includes('队列测试完成记录')`)
  const search = select('[aria-label="搜索下载记录"]')
  const clearSearch = control('清空下载搜索')
  const preview = control('播放试听《试听下载样本》')
  await native.wait('保存的文件可筛选，试听记录仍有清晰标记', `!!${search} && !!(${preview})`)
  await native.evaluate(`{
    const input = ${search}
    input.focus()
    input.value = '新入库专辑'
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
  }`)
  await native.wait('按专辑搜索只显示匹配的下载记录', `!(${preview}) && document.body.innerText.includes('队列测试完成记录') && !!(${clearSearch})`)
  await native.click(clearSearch)
  await native.wait('清空搜索恢复全部记录与搜索焦点', `!!(${preview}) && ${search}.value === '' && document.activeElement === ${search}`)
  assert.equal(await native.evaluate('window.localAudioIpc.downloadReads'), 1)
  await native.evaluate('location.hash = "/connect"')
  await native.wait('平台对接直接显示标签栏', `${select('[data-panel="connect"]')}?.getClientRects().length &&
    !!${select('[data-content-import-tabs]')} && !${select('.content-import-header h3')}`)
  await native.evaluate('location.hash = "/downloads"')
  await native.wait('重新进入下载页读取当前记录', 'window.localAudioIpc.downloadReads === 2')
  await native.resize(510, 700)
  await native.evaluate("window.localAudioIpc.qualityCase = ''")
  await native.click(control('下载当前歌曲'))
  await native.wait('窄窗确认区可见', `!!${picker} && !${confirmDownload}.disabled &&
    ${confirmDownload}.getBoundingClientRect().bottom < innerHeight`)
  await native.click(confirmDownload)
  await native.wait('窄窗重新发起匿名下载', 'window.localAudioIpc.downloads.length === 3')
  await native.evaluate("window.localAudioIpc.downloads[2].ticket.reject('音源未返回可保存的文件，请稍后重试。（HTTP 502，音源 HTTP 403）')")
  await native.wait('窄窗完整展示音源失败原因和请求档位', `${task}?.innerText.includes('音源 HTTP 403') &&
    ${task}.innerText.includes('极高') && ${task}.scrollWidth <= ${task}.clientWidth`)
  await native.click(select('[data-download-retry-quality] button'))
  await native.wait('窄窗键盘可选择重试档位', `!!${select('[role="menu"]:not([inert]) [data-choice="exhigh"]')}`)
  await native.key('Home')
  await native.key('Enter')
  await native.wait('窄窗选档保持单次手动重试', `${select('[data-download-retry-quality] button')}.getAttribute('aria-label').endsWith('，标准') &&
    window.localAudioIpc.downloads.length === 3`)
  await native.evaluate(`${task}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  if (process.env.MIRAI_CAPTURE_CONTENT_IMPORT === '1')
    await native.screenshot('download-failure-narrow', `!!${task}`)
  await native.click(control('移除任务《歌曲 队列测试》'))
  await native.wait('移除失败行仍保留重新进入时读取的本机记录', `!${task} && !!(${preview})`)
  await checkDownloadRecords(native, 'frosted')
  console.log('通过确认选档、旧服务兼容、超时重试、恢复传输、取消、暂停接续、下载记录与重入刷新')
}

// 在真实首页验证浮层交互，再用贴边的长文本按钮覆盖旧 title 和位置边界。
async function checkTooltips() {
  const imports = [
    playlist('netease', '87911', '气泡歌曲甲'),
    playlist('kuwo', '87912', '气泡歌曲乙'),
    playlist('kugou', '87913', '气泡歌曲丙'),
  ]
  const rows = '[...document.querySelectorAll(".magazine-deck button.daily-row[data-tooltip]")]'
  const first = `${rows}[0]`
  const second = `${rows}[1]`
  const bubble = select('.app-tooltip[role="tooltip"]')
  const shown = `!!${bubble}?.getClientRects().length && getComputedStyle(${bubble}).visibility === 'visible' && +getComputedStyle(${bubble}).opacity > 0`
  const heading = select('.magazine-deck [data-daily-tab]')
  const edge = select('#tooltip-edge-fixture')
  const longText = '这是一段较长的气泡内容，用来确认长标题在靠近窗口右侧时依然可以按字换行。'.repeat(4)
  // 获取与播放器同一个主题根下的真实指针目标，测试按钮模拟旧控件动态写入 title。
  const makeEdge = `(() => {
    const root = document.querySelector('[data-player]')
    const control = document.createElement('button')
    const help = document.createElement('span')
    help.id = 'tooltip-previous-help'
    help.className = 'sr-only'
    help.textContent = '保留的说明'
    control.id = 'tooltip-edge-fixture'
    control.type = 'button'
    control.setAttribute('aria-describedby', help.id)
    control.style.cssText = 'position:fixed;bottom:12px;right:10px;width:26px;height:24px;z-index:95;background:#303344'
    control.title = '旧提示'
    root.append(help, control)
  })()`
  for (const material of ['glass', 'liquid']) {
    const page = await open(900, 620, material === 'glass' ? 'frosted' : 'liquid', {}, imports)
    if (material === 'liquid') await page.reduceMotion()
    await page.wait('首页真实歌曲行提供自定义提示', `${rows}.length >= 2 && !${first}.hasAttribute('title')`)
    await page.hover(first)
    await page.wait('指针显示歌曲名与歌手，材质跟随所属窗口', `${shown} && ${bubble}.textContent.trim() === ${first}.dataset.tooltip && ${bubble}.dataset.material === ${JSON.stringify(material)}`)
    if (process.env.MIRAI_CAPTURE_TOOLTIPS === '1') await page.screenshot('tooltip-' + material, shown)
    await page.key('Escape')
    await page.wait('Escape 关闭悬停提示', `!(${shown})`)
    // 竖排预览保持滚动位置，让指针实际移过相邻两行，避免每次居中把按钮送到同一像素。
    await page.hover(heading, 'nearest')
    await page.hover(first, 'nearest')
    await page.hover(second, 'nearest')
    await page.wait('快速划过后只展示最后一首歌曲的气泡', `${shown} && ${bubble}.textContent.trim() === ${second}.dataset.tooltip && document.querySelectorAll('.app-tooltip[role="tooltip"]').length === 1`)
    await page.evaluate(`${second}.closest('main').scrollTop = ${second}.closest('main').scrollHeight`)
    await page.wait('锚点滚出时隐藏气泡', `!(${shown})`)
    // 滚动收起横幅后，先将指针移出会移动的歌曲行，再单独验证键盘聚焦。
    await page.hover(select('[data-nav="home"]'))
    await page.evaluate(makeEdge)
    await page.wait('旧控件的原生标题迁移为自定义提示，保留可访问名称', `${edge}?.dataset.nativeTooltip === '旧提示' && !${edge}.getAttribute('title') && ${edge}.getAttribute('aria-label') === '旧提示'`)
    await page.key('Tab')
    await page.evaluate(`${edge}.focus()`)
    await page.wait('键盘打开旧控件的气泡', `${shown} && ${bubble}.textContent.trim() === '旧提示'`)
    await page.evaluate(`${edge}.title = ${JSON.stringify(longText)}`)
    await page.wait('业务动态更新的 title 也被接管', `${edge}.dataset.nativeTooltip === ${JSON.stringify(longText)} && !${edge}.getAttribute('title')`)
    await page.wait('贴边气泡实时换成更长的文案，上翻换行并保留原说明', `(() => {
      const bubble = ${bubble}
      if (!(${shown}) || document.activeElement !== ${edge} || bubble.textContent.trim() !== ${JSON.stringify(longText)}) return false
      const bounds = bubble.getBoundingClientRect()
      const control = ${edge}.getBoundingClientRect()
      const describedBy = (${edge}.getAttribute('aria-describedby') ?? '').split(/\\s+/)
      return bubble.dataset.side === 'top' && bounds.bottom <= control.top + 1 && bounds.right <= innerWidth + 1 &&
        bounds.left >= 0 && bounds.top >= 0 && bounds.height > 42 &&
        describedBy.includes(bubble.id) && describedBy.includes('tooltip-previous-help')
    })()`)
    if (material === 'liquid') assert.equal(await page.evaluate(`${bubble}.getAnimations().length`), 0)
    await page.key('Escape')
    await page.wait('Escape 关闭键盘提示，焦点与既有说明保持', `!(${shown}) && document.activeElement === ${edge} && ${edge}.getAttribute('aria-describedby') === 'tooltip-previous-help'`)
    if (material === 'liquid') {
      const dialog = select('#tooltip-dialog-fixture')
      const dialogButton = select('#tooltip-dialog-fixture button')
      // 原生模态窗口作为浏览器顶层边界，控件的提示仍由应用自绘。
      await page.evaluate(`(() => {
        const dialog = document.createElement('dialog')
        const button = document.createElement('button')
        dialog.id = 'tooltip-dialog-fixture'
        dialog.style.cssText = 'width:240px;margin:auto;padding:18px;border:1px solid #5c6481;background:#222638;color:white'
        button.type = 'button'
        button.textContent = '弹窗内按钮'
        button.title = '原生弹窗内的自绘说明'
        dialog.append(button)
        document.querySelector('[data-player]').append(dialog)
        dialog.showModal()
      })()`)
      await page.hover(dialogButton)
      await page.wait('模态窗口里的提示使用同一个自绘气泡且在顶层显示', `${shown} && ${dialog}.open && ${dialog}.contains(${bubble}) && ${bubble}.textContent.trim() === '原生弹窗内的自绘说明'`)
      await page.key('Escape')
      await page.wait('第一次 Escape 仅隐藏气泡，模态窗口仍打开', `!(${shown}) && ${dialog}.open`)
      await page.key('Escape')
      await page.wait('第二次 Escape 关闭模态窗口', `!${dialog}.open`)
    }
  }
  console.log('通过首页气泡悬停、键盘、快速切换、滚动隐藏、模态顶层、两种玻璃材质和长提示边界回归')
}

// 通过真实进度条复现前奏中残留上一滚动位置的场景，检查位置和演唱状态相互独立。
async function checkLyricIntro() {
  const samples = [playlist('netease', '98451', '前奏短词'), playlist('netease', '98452', '前奏长词')]
  for (const sample of samples) sample.tracks[0].durationMs = 30000
  const page = await open(1214, 690, 'frosted', {}, samples)
  const viewport = select('.fs-open [data-fs-lyrics]')
  const first = `${viewport}?.querySelector('[data-lj="0"]')`
  const ready = `!!${first}?.querySelector('.fl-tr') && ${viewport}.clientHeight > 0`
  const centered = `(() => {
    const box = ${viewport}, row = ${first}
    if (!row || !box.clientHeight) return false
    const expected = Math.max(0, row.offsetTop + (row.offsetHeight - box.clientHeight) / 2)
    return Math.abs(box.scrollTop - expected) <= 2
  })()`
  const intro = `(${ready}) && ${centered} && !${viewport}.querySelector('.on, .fl-word, [aria-current=true]') &&
    ${first}.tabIndex === 0 && document.querySelector('[data-lyrreturn]').hidden`
  // 复用全屏进度条的真实输入通路，按 30 秒媒体总长换算。
  async function seek(value) {
    await page.evaluate(`{
      const seek = document.querySelector('.fs-dock [data-seek]')
      seek.value = '${value}'
      seek.dispatchEvent(new Event('input', { bubbles: true }))
    }`)
  }
  await page.navigate('/library')
  for (const [i, sample] of samples.entries()) {
    if (i) await page.reduceMotion()
    await page.click(control('播放《' + sample.tracks[0].title + '》'))
    await page.wait('测试音源开始播放', `${select('audio[src]')}?.currentTime > 0 && !${select('audio[src]')}.paused`)
    await page.click(select('.win-bottom [data-play]'))
    await page.click(select('.win-bottom [data-stage-toggle]'))
    await page.wait('前奏已载入对应的真实歌词', `(${ready}) && !!${viewport}.querySelector('.fl-group') === ${!!i}`)
    await page.wait('首句提前就位并保持未唱状态', intro)
    await page.wait('等待全屏入场稳定', `!${select('.fs-open .fs-dock')}.getAnimations().length &&
      !${select('.fs-open .fs-titleblock h4')}.getAnimations().length`)
    if (process.env.MIRAI_TEST_OUTPUT_DIR) await page.screenshot('intro-' + i, intro)
    const position = await page.evaluate(`${first}.getBoundingClientRect().top`)
    await seek(510)
    await page.wait('第 15 秒后才开始逐字填色', `${first}?.matches('.on[aria-current=true]') &&
      parseFloat(${first}.querySelector('.fl-word')?.style.getPropertyValue('--sung')) > 0`)
    assert.ok(Math.abs(await page.evaluate(`${first}.getBoundingClientRect().top`) - position) <= 3, '首句开唱不跳位')
    if (process.env.MIRAI_TEST_OUTPUT_DIR) await page.screenshot('singing-' + i, centered)
    await seek(920)
    await page.wait('进入靠后的唱句', `!!${viewport}.querySelector('.on[data-lj="12"]') && ${viewport}.scrollTop > 300`)
    await seek(400)
    await page.wait('拖回前奏后未提前高亮', `!${viewport}.querySelector('.on')`)
    assert.ok(await page.evaluate(intro), '拖回前奏应立即定位首句')
    await page.resize(1000, 670)
    await page.wait('缩窗后仍对齐首句', intro)
    await page.click(select('[data-fs] [data-stage-toggle]'))
    await page.click(select('.win-bottom [data-stage-toggle]'))
    await page.wait('重新打开保持首句位置', intro)
    await seek(920)
    await page.wait('切换下一首前保留靠后的滚动位置', `${viewport}.scrollTop > 300`)
    await page.click(select('[data-fs] [data-stage-toggle]'))
  }
  console.log('通过全屏前奏首句定位、准时填色、回拖、缩窗、重新打开及长歌词切换')
}

// 经过普通播放和全屏入口验证原文、译文、罗马音的独立显示。
async function checkRomanization() {
  const page = await open(970, 680, 'frosted', {}, [playlist('netease', '86510', '罗马音测试'), playlist('netease', '86511', '普通歌词测试')])
  await page.navigate('/library')
  await page.click(control('播放《歌曲 罗马音测试》'))
  const trigger = select('.win-bottom [data-stage-toggle]')
  await page.click(trigger)
  const stage = select('[data-fs]')
  const romanButton = control('显示罗马音', stage)
  const translate = control('显示译文', stage)
  const row = `${stage}?.querySelector('.fl-line.on')`
  const roman = `${row}?.querySelector('.fl-romanized')`
  const translation = `${row}?.querySelector('.fl-tr')`
  await page.wait('默认保留译文并隐藏罗马音行', `!!(${romanButton}) && ${row}?.innerText.includes('译文样本') && ${roman}?.getClientRects().length === 0`)
  await page.click(romanButton)
  await page.wait('罗马音单独显示且保留译文', `${roman}?.getClientRects().length > 0 && ${translation}?.getClientRects().length > 0`)
  await page.reduceMotion()
  await page.click(translate)
  await page.wait('隐藏译文后罗马音和原文仍可读', `${translation}?.getClientRects().length === 0 && ${roman}?.innerText.includes('romanized sample')`)
  const reading = control('歌词阅读模式', stage)
  await page.click(reading)
  await page.reload()
  await page.click(trigger)
  await page.wait('重载恢复阅读、罗马音和译文开关，不自动播放', `(${reading})?.getAttribute('aria-pressed') === 'true' &&
    ${roman}?.getClientRects().length > 0 && ${translation}?.getClientRects().length === 0 && !document.querySelector('.win.playing')`)
  await page.click(reading)
  await page.evaluate(`(${romanButton}).focus()`)
  await page.key('Enter')
  await page.wait('键盘可关闭罗马音', `(${romanButton})?.getAttribute('aria-pressed') === 'false' && ${roman}?.getClientRects().length === 0`)
  await page.click(select('[data-fs] [data-stage-toggle]'))
  await page.click(control('播放《歌曲 普通歌词测试》'))
  await page.click(trigger)
  await page.wait('切换曲目立即收起旧罗马音入口', `!(${romanButton}) && !${stage}?.innerText.includes('romanized sample')`)
  console.log('通过原文、译文与罗马音独立渲染、键盘切换和减少动态效果')
}

// 复用独立浏览器和模拟网关验证公开分享入口、双材质弹窗及批次重试。
async function checkPublicShareImport(existingPage) {
  const page = existingPage ?? await open(440, 380, 'liquid', {})
  if (!existingPage) await page.navigate('/connect')
  const shareTrigger = select('[data-share-import-trigger]')
  const shareDialog = select('#public-playlist-import[open]:not([data-closing])')
  const shareInput = select('#public-playlist-link')
  const shareSubmit = control('导入 / 更新歌单', shareDialog)
  const closedShare = `${shareTrigger}?.getClientRects().length > 0 && !${shareDialog} && !${shareInput}?.getClientRects().length`
  // 校验模态边界与固定操作栏，正文挤压时仍留在自己的滚动区内。
  const shareLayout = `(() => {
    const dialog = ${shareDialog}
    const input = ${shareInput}
    const submit = ${shareSubmit}
    const scroll = dialog?.querySelector('.panel-scroll')
    const actions = dialog?.querySelector('.panel-actions')
    if (!dialog || !input || !submit || !scroll || !actions) return false
    const panel = dialog.getBoundingClientRect()
    const field = input.getBoundingClientRect()
    const action = submit.getBoundingClientRect()
    const body = scroll.getBoundingClientRect()
    const footer = actions.getBoundingClientRect()
    return scroll.contains(input) && actions.contains(submit) && input.form === submit.form &&
      panel.left >= 0 && panel.top >= 0 && panel.right <= innerWidth + 1 && panel.bottom <= innerHeight + 1 &&
      field.width > 0 && field.left >= panel.left && field.right <= panel.right + 1 &&
      body.height > 0 && body.bottom <= footer.top + 1 && getComputedStyle(scroll).overflowY === 'auto' &&
      action.width > 0 && action.top >= footer.top && action.bottom <= panel.bottom + 1 && action.right <= panel.right + 1
  })()`
  // 测试文字走实际表单绑定，触发器本身不展示常驻的文本框。
  function enterShare(text) {
    return `${shareInput}.value = ${JSON.stringify(text)}; ${shareInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`
  }
  const firstLink = 'https://www.kuwo.cn/playlist/87020'
  const secondLink = 'https://music.163.com/playlist?id=87021'
  const shareText = `「分享歌单」${firstLink}\n${secondLink}\n${secondLink}`
  const savedShares = `JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1') || '[]').filter(item => /^8702[01]$/.test(item.id)).map(item => item.id)`
  const frosted = await open(1120, 740, 'frosted', {})
  await frosted.navigate('/connect')
  await frosted.wait('毛玻璃页面只保留分享导入入口', closedShare)
  if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1') {
    await frosted.screenshot('connect-share-entry', closedShare)
  }
  await frosted.evaluate(`${shareTrigger}.focus()`)
  await frosted.key('Enter')
  await frosted.wait('键盘打开毛玻璃弹窗，输入区自动聚焦', `${shareLayout} && document.activeElement === ${shareInput}`)
  assert.equal(await frosted.evaluate(`${shareSubmit}.disabled`), true)
  const frostedMaterial = await frosted.evaluate(`getComputedStyle(${shareDialog}).backdropFilter`)
  await frosted.evaluate(enterShare(shareText))
  if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1') {
    await frosted.screenshot('connect-share-frosted', shareLayout)
  }
  await frosted.key('Escape')
  await frosted.wait('关闭弹窗后焦点恢复到入口', `${closedShare} && document.activeElement === ${shareTrigger}`)
  await frosted.key('Enter')
  await frosted.wait('重新打开保留未提交草稿', `${shareLayout} && ${shareInput}.value === ${JSON.stringify(shareText)}`)
  await frosted.key('Escape')

  await page.resize(440, 380)
  await page.reduceMotion()
  await page.wait('窄窗的分享入口可见，正文默认收起', closedShare)
  await page.click(shareTrigger)
  await page.wait('短窄窗中，液态玻璃面板和操作栏均在视口内', `${shareLayout} && document.activeElement === ${shareInput}`)
  const liquidMaterial = await page.evaluate(`getComputedStyle(${shareDialog}).backdropFilter`)
  assert.notEqual(liquidMaterial, frostedMaterial)
  assert.notEqual(liquidMaterial, 'none')
  assert.equal(await page.evaluate(`${shareDialog}.getAnimations().length`), 0)
  await page.evaluate(enterShare(slowPublicShareUrl))
  await page.click(shareSubmit)
  await page.wait('提交时底栏提供进度和停止入口', `!!${shareDialog}?.querySelector('.panel-actions [role="status"]') && !!(${control('停止导入', shareDialog)})`)
  await Promise.race([pendingPublicShare.promise, delay(5000)])
  assert.ok(publicShareAttempts.includes(slowPublicShareUrl))
  await page.key('Escape')
  await page.wait('取消正在进行的导入后恢复入口焦点', `${closedShare} && document.activeElement === ${shareTrigger}`)
  delayedPublicShare.resolve()
  await page.key('Enter')
  const retryShare = control('重试未完成项（1）', shareDialog)
  await page.wait('关闭期间的迟到结果未保存，取消项可重试', `!!(${retryShare}) && ${shareInput}.value === ${JSON.stringify(slowPublicShareUrl)} && !JSON.parse(localStorage.getItem('miraiMusic.publicPlaylists.v1') || '[]').some(item => item.id === '87022')`)
  await page.evaluate(enterShare(shareText))
  await page.click(shareSubmit)
  await page.wait('失败项可重试，成功项已保存', `!!(${retryShare}) && (${savedShares}).join() === '87021'`)
  assert.equal(await page.evaluate(`getComputedStyle(${retryShare}).fontSize + '/' + getComputedStyle(${retryShare}).lineHeight`), '13px/20px')
  if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1') {
    await page.screenshot('connect-share-narrow-liquid', shareLayout)
  }
  await page.click(retryShare)
  await page.wait('重试成功后清空原输入并恢复导入次序', `(${shareInput}?.value ?? '') === '' && (${savedShares}).join() === '87020,87021'`)
  assert.deepEqual(publicShareAttempts, [slowPublicShareUrl, firstLink, secondLink, firstLink])
  if (await page.evaluate(`!!${shareDialog}`)) await page.key('Escape')
  await page.wait('恢复到只显示分享入口的平台页', closedShare)
  if (existingPage) await page.reduceMotion(false)
  console.log('通过分享导入双材质弹窗、短窄窗、键盘、减少动效和批次部分失败重试')
}

// 使用正常扫码授权入口和模拟网关，验证目录、写入确认、读回、撤销和旧服务。
async function checkAccountLibrary() {
  const libraryButton = control('授权网易云账号歌单', platformConnectionDialog)
  const page = await open(760, 620, 'liquid', {})
  await page.navigate('/connect')
  await page.wait('旧网关的内容导入页面可用', `!!${select('[data-share-import-trigger]')}`)
  await page.click(platformOptions('netease'))
  await page.wait('旧网关统一平台连接弹窗已打开', `!!${platformConnectionDialog}`)
  assert.equal(await page.evaluate(`!!(${libraryButton})`), false)
  await page.key('Escape')
  await page.wait('已关闭平台连接', `!${platformConnectionDialog}`)
  await checkPublicShareImport(page)
  await page.resize(760, 620)
  accountLibraryFixture = {
    playlists: [
      { id: '87010', title: '自己的私密歌单', coverUrl: null, trackCount: 2, owned: true, editable: true, visibility: 'private' },
      { id: '87011', title: '收藏的公开歌单', coverUrl: null, trackCount: 0, owned: false, editable: false, visibility: 'public' },
    ],
    tracks: new Map([['87010', [...playlist('netease', '88110', '写回样本').tracks, ...playlist('netease', '88111', '重新排列样本').tracks]]]),
  }
  await page.reload()
  const firstRequest = requests.length
  await page.click(platformOptions('netease'))
  const collapsedLogin = `(() => {
    const dialog = ${platformConnectionDialog}
    if (!dialog || ${platformOptionsToggle}) return false
    return !(${libraryButton})
  })()`
  await page.wait('普通登录直接显示二维码且无账号操作按钮', collapsedLogin)
  const qrImage = select('#platform-connection-dialog img[alt*="登录二维码"]')
  await page.wait('网易云打开时自动出码，无获取或刷新按钮', `${qrImage}?.naturalWidth > 0 && ${noQrActionButtons}`)
  const qrRequests = () => requests.slice(firstRequest).filter(request =>
    request.platform === 'netease' && request.first === 'qr' && !request.last)
  assert.equal(qrRequests().length, 1)
  assert.equal(qrRequests()[0].libraryOptIn, true, '首发二维码包含账号歌单权限')
  assert.equal(qrRequests()[0].historyOptIn, allowRecentHistory, '按网关声明申请最近播放权限')
  if (process.env.MIRAI_CAPTURE_PLATFORM_CONNECTIONS === '1') {
    await page.screenshot('platform-connection-netease-standard', `${collapsedLogin} && ${qrImage}?.naturalWidth > 0`)
  }
  assert.equal(qrRequests().length, 1, '打开弹窗不重复生成二维码')
  await page.key('Escape')
  await page.wait('已关闭平台连接', `!${platformConnectionDialog}`)
  console.log('通过网易云普通扫码直接出码、二维码权限申请与连接弹窗无账号操作按钮')
}
