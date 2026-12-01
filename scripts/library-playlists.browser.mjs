import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 运行 node scripts/library-playlists.browser.mjs；加 --song-tables-only 只检查随机重温和电台歌曲表格。
// MIRAI_TEST_BROWSER 可指定 Chromium 浏览器，MIRAI_TEST_OUTPUT_DIR 可指定截图目录。
const platforms = { netease: '网易云音乐', kugou: '酷狗音乐', kuwo: '酷我音乐' }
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
let failedSearch = false
let legacyNeteaseHome = false

// 测试接口使用真实分页和标识格式，跨平台的搜索结果可以使用相同 ID。
function playlist(platform, id, title, pageNum = 1, pageSize = 100) {
  const sourceUrl = 'https://example.test/' + platform + '/playlists/' + id
  return { platform, id, title, pageNum, pageSize, total: 1, coverUrl: null, sourceUrl,
    tracks: [{ platform, id: id + '1', title: '歌曲 ' + title, artists: ['测试歌手'], album: null,
      durationMs: 164000, coverUrl: null, sourceUrl }] }
}

// 模拟一次平台失败和一个可控的迟到响应，保留真实路由、Axios 和 Pinia。
async function mockPlatform(method, url, headers) {
  const [, platform, api, first, last] = url.pathname.replace('/api/v1', '').split('/')
  if (method === 'OPTIONS') return [204]
  const pageNum = Number(url.searchParams.get('pageNum') || 1)
  const pageSize = Number(url.searchParams.get('pageSize') || 20)
  const query = url.searchParams.get('q')
  const category = url.searchParams.get('category')
  const order = url.searchParams.get('order') || 'hot'
  const hasAuthorization = Object.keys(headers).some(name => name.toLowerCase() === 'authorization')
  requests.push({ platform, api, first, last, pageNum, pageSize, query, category, order, hasAuthorization })
  if (platform === 'platforms') return [200, Object.keys(platforms)]
  if (platform === 'netease' && api === 'auth' && first === 'recommendations' && last === 'daily') {
    return [200, playlist(platform, dailyPlaylistId, '账号每日推荐测试').tracks]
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
    return [200, { platform, pageNum, pageSize, total: filtered ? 1 : null, hasMore: !filtered && pageNum === 1, playlists }]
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
    const title = titles.get(platform + ':' + first) ||
      platforms[platform] + '公开歌单 ' + (publicIds[platform].indexOf(first) + 1)
    return [200, playlist(platform, first, title, pageNum, pageSize)]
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
    return [200, { status: 'unavailable', url: null, quality: null,
      sourceUrl: 'https://music.163.com/song?id=' + first }]
  }
  if (api === 'tracks' && last === 'lyrics') return [200, { lrc: '', translatedLrc: '' }]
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


// 使用独立浏览器上下文，测试数据通过应用已有的存储入口载入。
async function open(width, height, theme, profiles, imports = [playlist('kuwo', '660', '本地导入样本')]) {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  interceptors.set(sessionId, async ({ requestId, request }) => {
    try {
      const [responseCode, body] = await mockPlatform(request.method, new URL(request.url), request.headers)
      await call('Fetch.fulfillRequest', {
        requestId, responseCode,
        responseHeaders: Object.entries({ 'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-allow-headers': 'accept, authorization', 'content-type': 'application/json' })
          .map(([name, value]) => ({ name, value })),
        body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)).toString('base64'),
      })
    } catch (error) {
      // Axios 取消旧请求后，Chromium 允许已拦截的请求失效。
      if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message))
        errors.push(error.message)
    }
  })
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Page.bringToFront')
  // 同一浏览上下文缩放时保留路由和筛选状态。
  function resize(width, height) {
    return call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  }
  await resize(width, height)
  // 从浏览器模拟系统减少动态效果，应用中的动效开关继续使用已保存值。
  function reduceMotion() {
    return call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  }
  const setup = {
    'miraiMusic.preferences.v1': { version: 1, settings: { glassStyle: theme, autoUpdate: false, weather: false } },
    'miraiMusic.publicPlatformProfiles.v1': profiles,
    'miraiMusic.publicPlaylists.v1': imports,
  }
  const source = "if (location.hostname === '127.0.0.1') { for (const [name, data] of Object.entries(" +
    JSON.stringify(setup) + ")) if (!localStorage.getItem(name)) localStorage.setItem(name, JSON.stringify(data)); }"
  await call('Page.addScriptToEvaluateOnNewDocument', { source })
  // 同一会话切换到指定应用路由，保留当前曲库与播放队列。
  function navigate(path) {
    return call('Page.navigate', { url: origin + '/#' + path })
  }
  await navigate('/')

  // 页面断言使用已挂载的真实应用，测试点击通过浏览器输入协议派发。
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  async function wait(label, expression) {
    for (const end = Date.now() + 15000; Date.now() < end;) {
      if (await evaluate(expression)) return
      await delay(50)
    }
    throw Error(label + '：' + await evaluate('location.hash + " / " + document.body.innerText.slice(-950)'))
  }
  async function click(expression) {
    await wait('等待控件', '!!(' + expression + ')')
    await evaluate('(' + expression + ').scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })')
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
      await delay(65)
    }
    assert.ok(ready, '控件无法点击：' + JSON.stringify(point))
    const button = { x: point.x, y: point.y, button: 'left', clickCount: 1 }
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...button })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button })
  }
  async function search(query) {
    await evaluate('{ const input = document.querySelector(\'[aria-label="筛选歌单"]\');' +
      'input.focus(); input.value = ' + JSON.stringify(query) + '; input.dispatchEvent(new InputEvent("input", { bubbles: true })); }')
  }

  // 用浏览器键盘事件验证默认按钮行为和菜单焦点，不直接修改页面选择。
  async function key(name) {
    const keyCode = { Enter: 13, Escape: 27, End: 35 }[name]
    const event = { key: name, code: name, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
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
  return { evaluate, wait, click, search, key, screenshot, resize, reduceMotion, navigate }
}

const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const control = (label, scope = 'document') => '[...((' + scope + ')?.querySelectorAll("button, a") ?? [])].find(element => ' +
  '(element.getAttribute("aria-label") || element.textContent).trim() === ' + JSON.stringify(label) + ')'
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
const home = select('[data-nav="home"]')
const dailyTile = select('.home-content .daily-tile')
const dailyTitle = select('.daily-tile #daily-tile-title')
const dailyDetail = select('.daily-tile .daily-ghost')
const dailyPreview = select('.daily-tile .daily-rows .daily-row:not(.daily-skeleton)')
const radar = select('.home-content .radar-tile')
const heartbeatTile = select('.home-content .heartbeat-tile')
const chartTile = select('.home-content .chart-tile')
const radioTile = select('.home-content .radio-tile')
const homeCardsAreUnique = `document.querySelectorAll('.home-content .radar-tile').length === 1 &&
  document.querySelectorAll('.home-content .heartbeat-tile').length === 1 &&
  !document.querySelector('[data-netease-shortcuts], [data-netease-radar]')`
const recommendationRail = select('[data-netease-recommended-rail]')
const recommendationPrevious = control('上一页推荐')
const recommendationNext = control('下一页推荐')
const recommendationSingleRow = `(() => {
  const rail = ${recommendationRail}
  if (!rail) return false
  const cards = [...rail.children].map(card => card.getBoundingClientRect())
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

// 按卡片边界核对宽屏两列独立排布及窄屏顺序堆叠。
function homeLayout(wide) {
  return `(() => {
    const cards = [${dailyTile}, ${heartbeatTile}, ${chartTile}, ${radioTile}, ${radar}]
    if (!cards.every(Boolean)) return false
    const boxes = cards.map(card => card.getBoundingClientRect())
    const [daily, heart, chart, radio, radar] = boxes
    if (!cards.every((_, index) => index === 0 ||
        (cards[index - 1].compareDocumentPosition(cards[index]) & Node.DOCUMENT_POSITION_FOLLOWING))) return false
    if (![heart, radar].every(card => card.height >= 189 && card.height <= 220)) return false
    const next = (previous, current) => Math.abs(current.top - previous.bottom - 16) <= 1 &&
      Math.abs(current.left - previous.left) <= 1
    if (!${wide}) return boxes.slice(1).every((card, index) => next(boxes[index], card))
    return Math.abs(daily.top - chart.top) <= 1 && daily.right <= chart.left &&
      next(daily, heart) && next(chart, radio) && next(radio, radar)
  })()`
}

// 心动模式从实际播放器队列读取曲目序列，验证红心种子和去重。
const queueMatches = expected => `(async () => {
  const { usePlayerStore } = await import('/src/stores/player.ts')
  const { state, tracks } = usePlayerStore()
  const ids = state.queue?.map(index => tracks[index]?.catalog?.id)
  return JSON.stringify(ids) === ${JSON.stringify(JSON.stringify(expected))}
})()`

// 用同一导入曲库验证随机重温和电台表头、空态、播放菜单以及真实队列排序。
async function checkSongTables() {
  const smart = '[data-panel="smart"] .smart-card'
  const smartToggle = select(smart + ' .smart-tog')
  const smartPlay = control('播放全部', select(smart))
  const smartRows = `[...document.querySelectorAll('${smart} [data-vue-tracklist] .trow')]`
  const radio = '[data-panel="radio"] [data-radio-list]'
  const radioRows = `[...document.querySelectorAll('${radio} .trow')]`
  const rowTitles = rows => `${rows}.map(row => row.querySelector('.track-row-play b').textContent.trim())`
  const tableHead = scope => `[...document.querySelectorAll('${scope} .table-head span')].map(cell => cell.textContent.trim()).filter(Boolean)`
  const expectedHead = ['#', '标题', '专辑', '时长']
  const menuNext = select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]')
  const empty = await open(1140, 840, 'frosted', {}, [])
  await empty.navigate('/smart')
  await empty.click(smartToggle)
  await empty.wait('无曲库时随机重温展开显示空态', `${select(smart + ' [data-empty-state]')}?.textContent.includes('暂无可推荐的曲目') && ${smartPlay}?.disabled`)
  assert.equal(await empty.evaluate(`${smartRows}.length`), 0)
  await empty.click(smartToggle)
  await empty.wait('收起后折叠随机重温内容', `${smartToggle}.getAttribute('aria-expanded') === 'false' && !${select(smart + ' [data-empty-state]')}`)

  const library = playlist('netease', '72120', '统一列表夹具')
  library.tracks = Array.from({ length: 10 }, (_, index) => ({
    ...library.tracks[0], id: String(721201 + index), title: `表格样本 ${index + 1}`,
    artists: ['表格歌手'], album: '表格专辑',
  }))
  library.total = library.tracks.length
  const member = await open(900, 720, 'liquid', {}, [library])
  await member.reduceMotion()
  await member.navigate('/smart')
  await member.click(smartToggle)
  await member.wait('随机重温用标准曲目行展示八首', `${smartRows}.length === 8`)
  assert.deepEqual(await member.evaluate(tableHead(smart)), expectedHead)
  assert.equal(await member.evaluate(`!${select(smart + ' .srow')}`), true)
  assert.equal(await member.evaluate(`${smartRows}.every(row => row.querySelector('.alb').textContent.trim() === '表格专辑' && row.querySelector('.dur').textContent === '2:44')`), true)
  const selectedTitles = await member.evaluate(rowTitles(smartRows))
  const selectedIds = selectedTitles.map(title => library.tracks.find(track => track.title === title).id)
  await member.click(smartPlay)
  await member.wait('播放全部沿用随机重温顺序', queueMatches(selectedIds))
  await member.wait('夹具点播请求已结束', `document.querySelector('.win-bottom [data-play]').getAttribute('aria-busy') === 'false'`)
  // 点播接口夹具不返回音源，直接驱动同一 Pinia 播放状态检查封面和时长列的 DOM。
  assert.deepEqual(await member.evaluate(`(async () => {
    const { usePlayerStore } = await import('/src/stores/player.ts')
    const { state } = usePlayerStore()
    const playingBefore = state.playing
    try {
      state.playing = true
      await new Promise(requestAnimationFrame)
      const row = ${smartRows}.find(element => element.classList.contains('on'))
      const playing = row.querySelector('.tt > .row-eq')
      const reducedMotion = playing && getComputedStyle(playing.firstElementChild).animationName === 'none'
      const playingWidth = playing?.getBoundingClientRect().width
      const playingHeight = row.getBoundingClientRect().height
      const right = row.querySelector('.dur').getBoundingClientRect().right
      const headerRight = document.querySelector('${smart} .table-head span:last-child').getBoundingClientRect().right
      state.playing = false
      await new Promise(requestAnimationFrame)
      const pausedCover = row.querySelector('.tt > img')
      return {
        coverIndicator: playing?.querySelectorAll('i').length,
        reducedMotion,
        pausedCover: !!pausedCover,
        coverWidthStable: playingWidth === pausedCover?.getBoundingClientRect().width,
        rowHeightStable: playingHeight === row.getBoundingClientRect().height,
        rightIndicator: ${smartRows}.some(element => element.querySelector('.bars')),
        columnsAligned: Math.abs(right - headerRight) < 1,
        durationStable: Math.abs(right - row.querySelector('.dur').getBoundingClientRect().right) < 1,
      }
    } finally { state.playing = playingBefore }
  })()`), { coverIndicator: 5, reducedMotion: true, pausedCover: true, coverWidthStable: true, rowHeightStable: true,
    rightIndicator: false, columnsAligned: true, durationStable: true })
  await member.click(control(`《${selectedTitles[2]}》的更多操作`, select(smart)))
  await member.wait('随机重温标准菜单提供下一首播放', `${menuNext}?.textContent.trim() === '下一首播放'`)
  await member.click(menuNext)
  await member.wait('从随机重温菜单调整真实队列顺序', queueMatches([selectedIds[0], selectedIds[2], selectedIds[1], ...selectedIds.slice(3)]))

  await member.navigate('/radio')
  await member.click(select('[data-panel="radio"] [data-radio-toggle]'))
  await member.wait('开启电台后节目单使用标准曲目行', `${radioRows}.length === 9`)
  assert.deepEqual(await member.evaluate(tableHead(radio)), expectedHead)
  assert.equal(await member.evaluate(`${radioRows}.every(row => row.closest('[draggable="true"]')?.textContent.includes('同专辑'))`), true)
  const upcomingTitles = await member.evaluate(rowTitles(radioRows))
  await member.evaluate(`(() => {
    const [first, second] = ${radioRows}.map(row => row.closest('[draggable="true"]'))
    const dataTransfer = new DataTransfer()
    first.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    const bounds = second.getBoundingClientRect()
    const after = { bubbles: true, cancelable: true, dataTransfer, clientY: bounds.bottom - 1 }
    second.dispatchEvent(new DragEvent('dragover', after))
    second.dispatchEvent(new DragEvent('drop', after))
  })()`)
  await member.wait('拖拽改变电台真实节目顺序', `${rowTitles(radioRows)}[0] === ${JSON.stringify(upcomingTitles[1])} && ${rowTitles(radioRows)}[1] === ${JSON.stringify(upcomingTitles[0])}`)
  await member.click(control(`《${upcomingTitles[0]}》的更多操作`, select(radio)))
  await member.wait('电台节目也提供标准曲目菜单', `${menuNext}?.textContent.trim() === '下一首播放'`)
  await member.key('Escape')
  console.log('通过随机重温和电台曲目表头、毛玻璃空态、液态窄窗八首回归、统一菜单与电台拖放')
}


try {
  if (!await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1500) }).then(response => response.ok, () => false)) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/library-playlists-vite-cache',
      server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await Promise.all([mkdir(resolve('.tmp'), { recursive: true }), mkdir(outputDir, { recursive: true })])
  const profile = await mkdtemp(resolve('.tmp/library-playlists-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess', '--remote-debugging-pipe',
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

  await checkSongTables()
  if (!process.argv.includes('--song-tables-only')) await checkLibraryPlaylists()
  assert.deepEqual(errors, [])
} finally {
  slowSearch.resolve()
  if (browser && !browser.killed && browser.exitCode === null && !launchError) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(250)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}

// 保留首页推荐、三平台歌单目录和心动模式的原有回归入口。
async function checkLibraryPlaylists() {
  const guest = await open(1360, 860, 'frosted', {})
  await guest.wait('游客首页的发现歌单', homeCards + '.length >= 2')
  assert.deepEqual(await guest.evaluate(homeCards), popularIds.netease.map(id => 'netease:' + id))
  await guest.wait('网易云首页保留今日主打、推荐区及一组心动雷达',
    `${dailyTitle}?.textContent.trim() === '今日主打歌单' && ${dailyPreview} && ${recommendationRail} && ${homeCardsAreUnique}`)
  await guest.resize(1560, 930)
  await guest.wait('毛玻璃宽窗两列独立排列，雷达在电台下方', homeLayout(true))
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
  await guest.wait('换位后歌曲电台仍保留键盘入口', `!!${radioTile}`)
  await guest.evaluate(`${radioTile}.focus()`)
  await guest.key('Enter')
  await guest.wait('回车进入歌曲电台', `!!${select('[data-panel="radio"].active')}`)
  await guest.click(home)
  await guest.click(more)
  await guest.wait('进入音乐库歌单页', `location.hash.startsWith("#/playlists") && ${hasPlaylist('netease')}`)
  await guest.wait('网易云提供分类条件', `${categoryTrigger}?.disabled === false && !${orderTrigger}`)
  assert.equal(await guest.evaluate(noOverflow), true)
  await guest.screenshot('frosted')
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
  await guest.click(card(match))
  await guest.wait('打开正确平台与 ID 的详情',
    'location.hash === "#/discovery/kugou/81001" && ' + select('[data-panel="discovery"] [data-pl-name]') + '?.textContent.includes("雨天测试结果")')
  await guest.click(control('后退'))
  await guest.wait('返回后保留歌单来源和搜索结果',
    'location.hash.startsWith("#/playlists") && ' + hasCard(match) + ' && document.activeElement === (' + card(match) + ')')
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
  await member.evaluate("(async () => { const session = await import('/src/services/player/playback-session.ts');" +
    "session.playbackAccount.value = { userId: '801', displayName: '网易云验证账号', favorites: false }; })()")
  await member.wait('已核验网易云身份切换默认热门平台', hasPlaylist('netease'))
  await member.click(select('[data-nav="home"]'))
  await member.wait('首页同步网易云账号平台', homeCards + '.every(key => key.startsWith("netease:")) && ' + homeCards + `.length === ${popularIds.netease.length}`)
  await member.wait('液态窄窗按今日主打、心动、榜单、电台及雷达顺序纵排', `(${homeLayout(false)}) && ${homeCardsAreUnique}`)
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
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '网易云验证账号', avatarUrl: null }, {
      token: 'T'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null,
    })
  })()`)
  await heartbeat.click(dailyDetail)
  await heartbeat.wait('已验证账号打开真实的网易云每日推荐曲单',
    `location.hash === '#/daily' && document.body.innerText.includes('账号每日推荐测试')`)
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'auth' &&
    request.first === 'recommendations' && request.last === 'daily' && request.hasAuthorization))
  legacyNeteaseHome = true
  const legacyStart = requests.length
  await heartbeat.click(home)
  await heartbeat.wait('旧接口推荐返回 422 时显示网易云热门精选',
    `document.body.innerText.includes('网易云热门精选') && ${homeCards}.length === ${popularIds.netease.length}`)
  const legacyRequests = requests.slice(legacyStart).filter(request => request.platform === 'netease' && request.api === 'playlists')
  const recommendationRequest = legacyRequests.findIndex(request => request.first === 'recommended')
  assert.ok(recommendationRequest >= 0 && legacyRequests.findIndex(request => request.first === 'popular') > recommendationRequest)
  await heartbeat.wait('首页恢复已验证账号的每日推荐', `${dailyPreview}?.textContent.includes('账号每日推荐测试')`)
  await heartbeat.evaluate(`${radar}.focus()`)
  await heartbeat.key('Enter')
  await heartbeat.wait('换位后的雷达仍从每日推荐查找相似歌曲并去重', queueMatches([similarTrackId]))
  const publicHomeRequests = requests.filter(request => request.platform === 'netease' && (
    request.api === 'playlists' || request.api === 'search' || request.last === 'similar'
  ))
  assert.ok(publicHomeRequests.every(request => !request.hasAuthorization))
  assert.ok(publicHomeRequests.every(request => request.api !== 'playlists' || !stationRadarIds.has(request.first)))
  console.log('通过首页卡片换位、单组心动与雷达、登录平台优先级、热门歌单分页和液态玻璃最小窗口')
}
