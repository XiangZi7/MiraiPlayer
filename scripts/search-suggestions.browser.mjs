import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// 运行 node scripts/search-suggestions.browser.mjs，可通过 MIRAI_TEST_BROWSER 指定 Chromium。
// 附加 --gallery-only 检查四类搜索卡片，通过 MIRAI_TEST_OUTPUT_DIR 保存双材质和窄窗截图。
const history = '上一条搜索'
const neteaseWord = '周杰伦'
const kugouWord = '周杰伦 晴天'
const kuwoWord = '安静 周杰伦'
const lateWord = '迟到的网易云联想'
const compatibilityWord = '兼容词的歌曲'
const suggestions = {
  netease: { 周杰: [neteaseWord, '周杰伦的歌'] },
  kugou: { 周杰: [kugouWord] },
  kuwo: { 安静: [kuwoWord] },
}
const pending = new Map()
const requests = []
const errors = []
const lateResponse = Promise.withResolvers()
const lateFinished = Promise.withResolvers()
let browser
let server
let session
let nextCommand = 0
let browserError
let catalogDeclaration
let announceCatalog
let searchDiscovery
let trackCapabilities
let wrongSodaScope = false
let gallery = false
const qqTrackId = '000ZZexampleYY'
const biliTrackId = 'au13598'
const biliLink = 'https://www.bilibili.com/audio/' + biliTrackId
const miguTrackId = '60054701812'
const sodaPreviewId = '7304719759323564095'
const sodaFullId = '6911353635137914887'
const sodaLink = 'https://www.qishui.com/track/' + sodaPreviewId
const qqPreview = Buffer.alloc(44 + 8000 * 12 * 2)
qqPreview.write('RIFF', 0)
qqPreview.writeUInt32LE(qqPreview.length - 8, 4)
qqPreview.write('WAVEfmt ', 8)
qqPreview.writeUInt32LE(16, 16)
qqPreview.writeUInt16LE(1, 20)
qqPreview.writeUInt16LE(1, 22)
qqPreview.writeUInt32LE(8000, 24)
qqPreview.writeUInt32LE(16000, 28)
qqPreview.writeUInt16LE(2, 32)
qqPreview.writeUInt16LE(16, 34)
qqPreview.write('data', 36)
qqPreview.writeUInt32LE(qqPreview.length - 44, 40)

// 用独立浏览器的调试管道交互，每条命令都有独立超时。
function send(method, params = {}, target = session) {
  if (browserError) return Promise.reject(browserError)
  const id = ++nextCommand
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(method + ' 超时'))
    }, 15000).unref()
    pending.set(id, ({ error, result }) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(method + ' ' + error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target }) + '\0')
  })
}

// 保留 Axios 和三平台搜索接口的真实路径，仅替换网络响应并控制迟到请求。
async function respond({ requestId, request }) {
  const { pathname, searchParams } = new URL(request.url)
  const [, , , platform, route, action, resource] = pathname.split('/')
  const query = searchParams.get('q')
  const pageNum = Number(searchParams.get('pageNum')) || 1
  const pageSize = Number(searchParams.get('pageSize')) || 10
  const isLate = platform === 'netease' && action === 'suggestions' && query === '迟到'
  let status = request.method === 'OPTIONS' ? 204 : 404
  let body = { detail: 'Not Found' }
  if (request.method === 'GET') {
    requests.push({ platform, route, action, query, pageNum, scope: searchParams.get('scope') })
    if (platform === 'platforms' && !route && catalogDeclaration) {
      await announceCatalog?.promise
      status = 200
      body = catalogDeclaration
    } else if (gallery && route === 'search' && ['playlists', 'albums', 'artists', 'mvs'].includes(action)) {
      status = 200
      const images = ['pop-radio.webp', 'pop-hero-minttwin.webp', 'private-fm.jpg', 'vinyl-modes.jpg',
        'pop-hero-whitehair.webp', 'pop-library.webp', 'radio-scenes.jpg', 'pop-hero-pinkwave.webp', 'pop-stage.webp']
      const titles = ['往返', '往返 · 清晨电台', '往返于海岸和夏天之间，沿途有风和一场久违的雨', '日落前往返', '山海往返', '单程与往返',
        '往返的列车', '午夜往返', '往返 Round Trip (Live Session)', '往返计划']
      const items = titles.map((title, i) => ({
        id: String(i + 301), title, platform, coverUrl: images[i] ? '/images/' + images[i] : null,
        description: i === 9 ? null : '城市放映室', trackCount: i === 9 ? null : (i + 1) * 13,
        artists: ['城市放映室'], playCount: i === 9 ? null : (i + 1) * 1132, durationMs: i === 9 ? null : 168000,
      }))
      body = { platform, pageNum, pageSize, total: 175, hasMore: true,
        [action === 'mvs' ? 'videos' : action === 'playlists' ? 'playlists' : 'items']: items }
    } else if (route === 'search' && action === 'suggestions') {
      if (isLate) await lateResponse.promise
      status = query === '接口失败' ? 502 : query === '兼容词' ? 404 : 200
      if (status === 200) body = isLate ? [lateWord] : (suggestions[platform]?.[query] ?? [])
    } else if (platform === 'platforms' && route === 'search-discovery' && searchDiscovery) {
      status = 200
      body = searchDiscovery
    } else if (platform === 'platforms' && route === 'catalog' && trackCapabilities) {
      status = 200
      body = trackCapabilities
    } else if (platform === 'qq' && route === 'tracks' && action === qqTrackId) {
      status = 200
      if (resource === 'playback') body = {
        status: 'preview', url: 'https://example.test/official-preview', quality: null, previewSizeBytes: qqPreview.length,
      }
      else if (resource === 'audio') body = qqPreview
      else if (resource === 'lyrics') body = { lrc: '[00:01.000]整曲歌词，仅供阅读', translatedLrc: '' }
    } else if (platform === 'bilibili' && route === 'tracks' && action === biliTrackId) {
      status = 200
      if (resource === 'playback') body = {
        status: 'full', url: 'https://example.test/public-audio', quality: null,
      }
      else if (resource === 'audio') body = qqPreview
      else if (resource === 'lyrics') body = { lrc: '[00:01.000]公开音频歌词', translatedLrc: '' }
    } else if (platform === 'migu' && route === 'tracks' && action === miguTrackId) {
      status = 200
      if (resource === 'playback') body = { status: 'full', url: 'https://example.test/free-migu', quality: null }
      else if (resource === 'audio') body = qqPreview
      else if (resource === 'lyrics') body = { lrc: '[00:01.000]咪咕样本歌词', translatedLrc: '' }
    } else if (platform === 'soda' && route === 'tracks' && [sodaPreviewId, sodaFullId].includes(action)) {
      status = 200
      const scope = action === sodaPreviewId ? 'preview' : 'full'
      if (resource === 'playback') body = { status: scope, quality: null,
        url: `/api/v1/soda/tracks/${action}/audio?scope=${wrongSodaScope ? 'full' : scope}` }
      else if (resource === 'audio' && searchParams.get('scope') === scope) body = qqPreview
      else if (resource === 'lyrics') body = { lrc: '[00:00.000]汽水同步样本歌词', translatedLrc: '' }
    } else if (route === 'search' && action === 'trending' && searchDiscovery?.[platform]?.trending) {
      status = 200
      body = { platform, keywords: [history, '平台热搜', '平台热搜', '另一条热搜'] }
    } else if (route === 'search' && action === 'default' && searchDiscovery?.[platform]?.defaultKeyword) {
      status = 200
      body = { platform, keyword: '平台默认词' }
    } else if (route === 'search' && ['artists', 'albums'].includes(action) && searchDiscovery?.[platform]?.[action]) {
      status = 200
      const artists = action === 'artists'
      const item = artists
        ? { id: pageNum === 1 ? '101' : '102', title: pageNum === 1 ? '首位歌手' : '下一页歌手' }
        : { id: '201', title: '一张专辑' }
      body = { platform, pageNum, pageSize, total: artists ? null : 1, hasMore: artists && pageNum === 1,
        items: [{ ...item, coverUrl: null, description: null }] }
    } else if (route === 'albums' && action === '201') {
      status = 200
      body = { platform, kind: 'album', id: '201', name: '一张专辑详情', coverUrl: null, description: null,
        sourceUrl: 'https://example.test/album/201', pageNum, pageSize, total: 0, tracks: [], hasMore: false }
    } else if (route === 'search' && !action) {
      const tracks = platform === 'soda' ? [{
        platform, id: query === sodaLink ? sodaPreviewId : sodaFullId, title: query === sodaLink ? '汽水试听样本' : '汽水整曲样本',
        artists: ['样本歌手'], album: null, durationMs: 180000, coverUrl: null, sourceUrl: sodaLink,
      }] : platform === 'migu' ? [{
        platform, id: miguTrackId, title: pageNum === 1 ? '咪咕公开样本' : '咪咕分页样本', artists: ['样本歌手'], album: null,
        durationMs: 12000, coverUrl: null, sourceUrl: 'https://music.migu.cn/v3/music/song/' + miguTrackId,
      }] : platform === 'bilibili' && query === biliLink ? [{
        platform, id: biliTrackId, title: 'B 站公开音频样本', artists: ['音频上传者'], album: null,
        durationMs: 12000, coverUrl: null, sourceUrl: biliLink,
      }] : platform === 'qq' ? [{
        platform, id: qqTrackId, title: 'QQ 官方试听样本', artists: ['曲库歌手'], album: '样本专辑',
        durationMs: 360000, coverUrl: null, sourceUrl: 'https://y.qq.com/n/ryqq/songDetail/' + qqTrackId,
      }] : query === '兼容词' ? [{
        platform, id: '990', title: compatibilityWord, artists: ['歌手'],
        album: null, durationMs: 120000, coverUrl: null, sourceUrl: 'https://example.test/track/990',
      }] : []
      status = 200
      body = platform === 'migu'
        ? { platform, pageNum, pageSize, total: null, hasMore: pageNum === 1, tracks }
        : { platform, pageNum: 1, pageSize: Number(searchParams.get('pageSize')), total: tracks.length, tracks }
    } else if (platform === 'platforms' && route === 'playlist-search') {
      status = 200
      body = gallery ? ['kuwo'] : []
    } else if (platform === 'platforms' && route === 'mv') {
      status = 200
      body = catalogDeclaration ? { kuwo: { search: true, detail: true } } : {}
    } else if (route === 'playlists' && action === 'filters') {
      status = 200
      body = { platform, categories: [], orders: [], categoryOrders: true }
    } else if (route === 'playlists' && action === 'popular') {
      status = 200
      body = { platform, pageNum: 1, pageSize: 20, total: 0, hasMore: false, playlists: [] }
    }
  }
  try {
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'content-type', value: Buffer.isBuffer(body) ? 'audio/wav' : 'application/json' },
      ],
      ...(status !== 204 ? { body: (Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))).toString('base64') } : {}),
    })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message)) throw error
  } finally {
    if (isLate) lateFinished.resolve()
  }
}

// 在真实页面核对无障碍属性及计算样式。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

// 等待浏览器或请求记录达到给定状态，超时时给出浏览器当前内容。
async function wait(label, condition) {
  for (const end = Date.now() + 25000; Date.now() < end;) {
    if (await (typeof condition === 'string' ? evaluate(condition) : condition())) return
    await delay(35)
  }
  throw Error(label + '：' + await evaluate('document.body?.innerText.slice(-500)') + '\n' + errors.join('\n'))
}

// 通过 Chromium 输入协议点击实际可见的元素。
async function click(expression) {
  await wait('等待控件可点击', `Boolean((${expression})?.getClientRects().length)`)
  const point = await evaluate(`(() => {
    const element = (${expression})
    const rect = element.getBoundingClientRect()
    const x = rect.x + rect.width / 2
    const y = rect.y + rect.height / 2
    const hit = document.elementFromPoint(x, y)
    return { x, y, ready: element.contains(hit), hit: hit?.outerHTML.slice(0, 120) }
  })()`)
  assert.ok(point.ready, '控件被遮挡：' + point.hit)
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { x: point.x, y: point.y, type, button: 'left', clickCount: 1 })
  }
}

// 在原生文本框内替换内容，保留浏览器的 input 与聚焦行为。
async function typeText(input, value) {
  await evaluate(`(${input}).focus(); (${input}).select()`)
  await send('Input.insertText', { text: value })
}

// 经由浏览器发送方向键、确认键与关闭键。
async function press(key) {
  const keyCode = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27, Backspace: 8 }[key]
  const event = { key, code: key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown', ...event, ...(key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}),
  })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}

const topInput = 'document.querySelector("[data-top-search]")'
const pageInput = 'document.querySelector("[data-search-input]")'
// 由输入框的 aria-controls 定位传送后的列表。
const listOf = input => `document.getElementById((${input})?.getAttribute("aria-controls"))`
// 依据完整显示文本定位当前输入框中的候选词。
const option = (input, word) => `[...((${listOf(input)})?.querySelectorAll('[role="option"]') ?? [])]
  .find(item => item.textContent.trim() === ${JSON.stringify(word)})`
// 在搜索页的曲库选择组定位平台按钮。
const platformButton = label => `[...document.querySelectorAll('[role="group"][aria-label="搜索曲库"] button')]
  .find(item => item.textContent.includes(${JSON.stringify(label)}))`
// 通过可读的标签定位歌手和专辑搜索入口。
const kindButton = label => `[...document.querySelectorAll('[aria-label="搜索类型"] button')]
  .find(item => item.textContent.trim() === ${JSON.stringify(label)})`
// 检查联想或提交搜索是否使用预期平台及关键词。
const requested = (platform, action, query) => requests.some(item =>
  item.platform === platform && item.route === 'search' && item.action === action && item.query === query)

// 比较搜索浮层在实际玻璃根层上的背景、模糊与窗口边界。
async function checkMaterial(input, liquid) {
  const style = await evaluate(`(() => {
    const list = ${listOf(input)}
    const root = list.closest('[data-player]')
    let popup = list
    while (popup.parentElement !== root) popup = popup.parentElement
    const computed = getComputedStyle(popup)
    const bounds = popup.getBoundingClientRect()
    const frame = root.getBoundingClientRect()
    return {
      material: !!root.closest('${liquid ? '.liquid-win' : '.glass-win'}'),
      filter: computed.backdropFilter,
      gradient: computed.backgroundImage.includes('gradient'),
      withinFrame: bounds.left >= frame.left && bounds.right <= frame.right &&
        bounds.top >= frame.top && bounds.bottom <= frame.bottom,
      animation: computed.transitionDuration,
    }
  })()`)
  assert.ok(style.material && style.withinFrame)
  assert.equal(style.gradient, liquid)
  assert.match(style.filter, liquid ? /blur.*saturate/ : /^blur\([\d.]+px\)$/)
  if (liquid) assert.match(style.animation, /^0s(?:, 0s)*$/)
}

// 启动真实播放器，通过两处搜索入口验证平台、键盘、输入法和材质。
// 比较四类结果的封面、窄窗换列和缺图占位。保持真实搜索提交流程，测试不请求外部图片。
async function checkSearchGallery(origin) {
  gallery = true
  catalogDeclaration = ['kuwo']
  searchDiscovery = { kuwo: { artists: true, albums: true } }
  for (const material of ['frosted', 'liquid']) {
    await send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 880, deviceScaleFactor: 1, mobile: false })
    await send('Page.navigate', { url: origin + '/?gallery=1&material=' + material + '#/search' })
    await wait('四类搜索入口可用', `location.search.includes('material=${material}') &&
      !!(${kindButton('歌单')}) && !!(${kindButton('歌手')}) && !!(${kindButton('专辑')}) && !!(${kindButton('MV')})`)
    await typeText(topInput, '往返')
    await press('Enter')
    await wait('等待关键词提交和搜索页入场完成', `document.body.innerText.includes('没有找到匹配的歌曲') &&
      !document.querySelector('[data-panel=search]').getAnimations().length`)
    for (const label of ['歌单', '歌手', '专辑', 'MV']) {
      await evaluate(`(${kindButton(label)}).focus()`)
      await press('Enter')
      await wait(label + '分类激活', `(${kindButton(label)})?.getAttribute('aria-pressed') === 'true'`)
      const list = `document.querySelector('[aria-label="${label === 'MV' ? 'MV 搜索结果' : label + '搜索结果'}"]')`
      await wait(label + '十条结果完成布局', `${list}?.children.length === 10 &&
        !${list}.parentElement.getAnimations().length && [...${list}.querySelectorAll('img')].every(img => img.naturalWidth > 0)`)
      for (const width of [1340, 765]) {
        if (width === 765)
          await send('Emulation.setDeviceMetricsOverride', { width, height: 780, deviceScaleFactor: 1, mobile: false })
        await wait(label + '图片比例正确且标题不会撑宽卡片', `(() => {
          const list = ${list}
          const art = list?.querySelector('.result-art')
          if (!art || list.scrollWidth > list.clientWidth + 1) return false
          const ratio = art.clientWidth / art.clientHeight
          const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length
          if (innerWidth === 1340 && columns !== 5) return false
          return Math.abs(ratio - ${label === 'MV' ? 16/9 : 1}) < 0.03 &&
            list.firstElementChild.offsetWidth < 350 &&
            [...list.children].every(tile => tile.scrollWidth <= tile.clientWidth + 1 &&
              tile.querySelector('strong').offsetHeight <= 41)
        })()`)
        if (process.env.MIRAI_TEST_OUTPUT_DIR && (width === 1340 || material === 'liquid')) {
          await delay(200)
          const { data } = await send('Page.captureScreenshot', { fromSurface: true })
          await writeFile(resolve(process.env.MIRAI_TEST_OUTPUT_DIR, 'search-' + label + '-' + material + '-' + width + '.png'), Buffer.from(data, 'base64'))
        }
      }
      await send('Emulation.setDeviceMetricsOverride', { width: 1340, height: 880, deviceScaleFactor: 1, mobile: false })
    }
  }
  console.log('四类搜索结果的宽窄窗口、双材质与长标题回归通过')
}

try {
  let origin = process.env.MIRAI_SEARCH_SUGGESTIONS_ORIGIN || 'http://127.0.0.1:1420'
  if (!process.env.MIRAI_SEARCH_SUGGESTIONS_ORIGIN &&
      !await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1000) }).then(response => response.ok, () => false)) {
    const { createServer } = await import('vite')
    server = await createServer({
      configLoader: 'runner', cacheDir: '.tmp/search-suggestions-vite-cache', server: { port: 0, hmr: false },
    })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/search-suggestions-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
    '--remote-debugging-pipe', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  browser.once('error', error => { browserError = error })
  let rest = ''
  browser.stdio[3].on('error', error => { browserError = error })
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (rest + chunk).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => errors.push(error.message))
      if (packet.method === 'Runtime.exceptionThrown')
        errors.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Page.bringToFront')
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.origin === ${JSON.stringify(origin)}) {
      const liquid = new URL(location.href).searchParams.get('material') === 'liquid'
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
        version: 1, searchHistory: [${JSON.stringify(history)}],
        settings: { interfaceTheme: 'magazine', glassStyle: liquid ? 'liquid' : 'frosted', autoUpdate: false, weather: false, motion: true }
      }))
    }`,
  })
  if (process.argv.includes('--gallery-only')) {
    await checkSearchGallery(origin)
    assert.deepEqual(errors, [])
  } else await checkSearchSuggestions(origin)
} finally {
  lateResponse.resolve()
  announceCatalog?.resolve()
  if (browser?.pid && browser.exitCode === null) {
    if (!browserError) {
      const closed = once(browser, 'close').catch(() => {})
      await Promise.race([send('Browser.close', {}, null).catch(() => {}), delay(250)])
      await Promise.race([closed, delay(1200)])
    }
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}

// 搜索建议、历史、平台切换和详情跳转在同一隔离会话中验证。
async function checkSearchSuggestions(origin) {
  await send('Page.navigate', { url: origin + '/#/search' })
  await wait('搜索页只保留一个输入框，来源和类型共用一行', `(() => {
    const top = ${topInput}
    const page = ${pageInput}
    if (!top || !page) return false
    const topStyle = getComputedStyle(top)
    const toolbar = document.querySelector('[data-search-toolbar]')
    if (!toolbar || toolbar.offsetHeight > 40 || top !== page || document.querySelectorAll('form[role=search]').length !== 1) return false
    const windowsFrame = !!top.closest('.windows-titlebar')
    return topStyle.fontSize === (windowsFrame && innerWidth > 640 ? '14px' : windowsFrame ? '13px' : '12px') &&
      topStyle.lineHeight === (windowsFrame ? '20px' : '16px') &&
      !document.querySelector('[data-panel=search] h2')
  })()`)
  await click(topInput)
  await wait('空输入显示最近搜索', `!!(${option(topInput, history)})`)
  assert.equal(requests.filter(item => item.action === 'suggestions').length, 0)
  await typeText(topInput, '周杰')
  await wait('网易云返回关键词联想', `!!(${option(topInput, neteaseWord)})`)
  await checkMaterial(topInput, false)
  assert.ok(requested('netease', 'suggestions', '周杰'))
  assert.ok(!requested('netease', undefined, '周杰'), '输入候选词时不可提前提交完整搜索')
  await press('ArrowDown')
  await wait('方向键选中第一条联想', `(${option(topInput, neteaseWord)})?.getAttribute('aria-selected') === 'true'
    && (${topInput}).getAttribute('aria-activedescendant') === (${option(topInput, neteaseWord)}).id`)
  await press('Enter')
  await wait('Enter 在网易云搜索选中的候选词', () => requested('netease', undefined, neteaseWord))
  await wait('提交后候选框关闭', `(${topInput}).getAttribute('aria-expanded') === 'false'`)

  await typeText(pageInput, '迟到')
  await wait('已经发出将迟到的网易云请求', () => requested('netease', 'suggestions', '迟到'))
  await press('Escape')
  await wait('平台按钮上方的联想已关闭', `(${pageInput}).getAttribute('aria-expanded') === 'false'`)
  await click(platformButton('酷狗'))
  await typeText(pageInput, '周杰')
  await wait('统一输入框跟随酷狗平台', `!!(${option(pageInput, kugouWord)})`)
  lateResponse.resolve()
  await wait('迟到响应已完成', () => Promise.race([lateFinished.promise.then(() => true), delay(25, false)]))
  await delay(260)
  assert.ok(await evaluate(`!(${option(pageInput, lateWord)}) && !!(${option(pageInput, kugouWord)})`))
  await click(option(pageInput, kugouWord))
  await wait('点击候选词在酷狗提交搜索', () => requested('kugou', undefined, kugouWord))
  await typeText(topInput, '周杰')
  await wait('标题栏复用搜索页所选酷狗平台', `!!(${option(topInput, kugouWord)})`)
  await press('Escape')
  await wait('Escape 关闭联想且保留焦点', `(${topInput}).getAttribute('aria-expanded') === 'false'
    && document.activeElement === (${topInput})`)

  await click(platformButton('酷我'))
  await evaluate(`(${pageInput}).focus(); (${pageInput}).select()`)
  await send('Input.imeSetComposition', { text: 'anjing', selectionStart: 6, selectionEnd: 6 })
  await delay(350)
  assert.ok(!requests.some(item => item.action === 'suggestions' && item.query?.includes('anjing')))
  await send('Input.insertText', { text: '安静' })
  await wait('输入法上屏后在酷我查询', `!!(${option(pageInput, kuwoWord)})`)
  await typeText(pageInput, '接口失败')
  await wait('联想错误降级为提示', `/(暂时|失败|不可用)/.test((${listOf(pageInput)})?.closest('.search-history')?.textContent ?? '')`)
  assert.ok(requested('kuwo', 'suggestions', '接口失败'))
  await press('Enter')
  await wait('联想错误后仍能直接提交关键词', () => requested('kuwo', undefined, '接口失败'))
  await typeText(pageInput, '兼容词')
  await wait('旧服务端从同平台曲库取得联想', `!!(${option(pageInput, compatibilityWord)})`)
  assert.ok(requested('kuwo', 'suggestions', '兼容词') && requested('kuwo', undefined, '兼容词'))

  await press('Escape')
  await wait('联想关闭后切换到本地曲库', `(${pageInput}).getAttribute('aria-expanded') === 'false'`)
  await click(platformButton('本地曲库'))
  await typeText(pageInput, '本地词')
  await delay(420)
  assert.ok(!requests.some(item => item.query === '本地词'), '本地曲库的输入不应离开设备')

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 900, height: 675, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: origin + '/?material=liquid#/search' })
  await wait('进入液态材质', `Boolean((${topInput})?.closest('.liquid-win'))`)
  await click(topInput)
  await wait('减少动态效果时打开历史', `!!(${option(topInput, history)})`)
  assert.ok(await evaluate('matchMedia("(prefers-reduced-motion: reduce)").matches'))
  await checkMaterial(topInput, true)
  await typeText(topInput, '周杰')
  await wait('液态玻璃显示同一联想列表', `!!(${option(topInput, neteaseWord)})`)
  await checkMaterial(topInput, true)
  await evaluate(`(${topInput}).select()`)
  await press('Backspace')
  await wait('清空关键词后恢复最近搜索', `!!(${option(topInput, history)})`)

  // 新服务只公布酷我，独立功能声明关闭歌单搜索但保留 MV。
  catalogDeclaration = ['unknown-platform', 'kuwo', 'kuwo']
  searchDiscovery = { kuwo: { artists: true, albums: true, trending: true, defaultKeyword: false } }
  announceCatalog = Promise.withResolvers()
  await send('Page.navigate', { url: origin + '/?platforms=subset#/search' })
  await wait('等待平台探测时保留原曲库按钮', `!!(${platformButton('网易云')})`)
  await evaluate(`(${platformButton('网易云')}).focus()`)
  announceCatalog.resolve()
  await wait('只展示受支持的酷我与本地曲库并恢复焦点',
    `!(${platformButton('网易云')}) && !(${platformButton('酷狗')}) &&
    document.activeElement === (${platformButton('酷我')}) &&
    (${platformButton('酷我')})?.getAttribute('aria-pressed') === 'true'`)
  await wait('MV 能力独立于歌单搜索',
    `document.querySelector('[aria-label="搜索类型"]')?.textContent.includes('MV') &&
    !document.querySelector('[aria-label="搜索类型"]')?.textContent.includes('歌单')`)
  await wait('后端声明歌手和专辑能力', `!!(${kindButton('歌手')}) && !!(${kindButton('专辑')})`)
  const start = requests.length
  await click(topInput)
  await wait('空输入保留历史并加载当前平台热搜', `!!(${option(topInput, history)}) && !!(${option(topInput, '平台热搜')})`)
  assert.equal(await evaluate(`(${listOf(topInput)}).querySelectorAll('[role="option"]').length`), 3)
  await typeText(topInput, '安静')
  await wait('标题栏使用当前服务公布的曲库', `!!(${option(topInput, kuwoWord)})`)
  await press('Enter')
  await wait('搜索结果使用同一曲库', () => requested('kuwo', undefined, '安静'))
  assert.ok(requests.slice(start).filter(item => item.route === 'search').every(item => item.platform === 'kuwo'))
  await click(kindButton('歌手'))
  await wait('歌手搜索显示真实结果', `document.querySelector('[aria-label="歌手搜索结果"]')?.innerText.includes('首位歌手')`)
  await click(`document.querySelector('[aria-label="歌手 分页"] button:last-child')`)
  await wait('未知总量按 hasMore 翻页', `document.querySelector('[aria-label="歌手搜索结果"]')?.innerText.includes('下一页歌手')`)
  assert.ok(requests.some(item => item.platform === 'kuwo' && item.action === 'artists' && item.pageNum === 2))
  await click(kindButton('专辑'))
  await wait('切换类型时重置页码', `document.querySelector('[aria-label="专辑搜索结果"]')?.innerText.includes('一张专辑')`)
  assert.ok(requests.some(item => item.platform === 'kuwo' && item.action === 'albums' && item.pageNum === 1))
  await click(`[...document.querySelectorAll('[aria-label="专辑搜索结果"] button.playlist-hit')].find(button =>
    button.querySelector('strong')?.textContent.trim() === '一张专辑')`)
  await wait('专辑使用平台和稳定编号进入详情', `location.hash.startsWith('#/album?') && location.hash.includes('platform=kuwo') &&
    location.hash.includes('id=201') && document.body.innerText.includes('一张专辑详情')`)
  await evaluate('location.hash = "/playlists"')
  await wait('歌单目录保留热门浏览并关闭未提供的搜索',
    `document.querySelector('#playlist-query')?.disabled &&
    document.querySelector('[aria-label="歌单平台"]')?.textContent.trim() === '酷我音乐'`)

  // 支持默认词的平台允许按键选择，空输入本身不会自动提交默认词。
  catalogDeclaration = ['netease']
  searchDiscovery = { netease: { artists: true, albums: true, trending: false, defaultKeyword: true } }
  await send('Page.navigate', { url: origin + '/?platforms=default#/search' })
  await click(topInput)
  await wait('默认词可主动选择', `(${topInput}).placeholder.includes('平台默认词') && !!(${option(topInput, '平台默认词')})`)
  assert.ok(!requested('netease', undefined, '平台默认词'))
  await press('ArrowDown')
  await press('ArrowDown')
  await press('Enter')
  await wait('从下拉框提交平台默认词', () => requested('netease', undefined, '平台默认词'))

  // 只有曲库和试听能力均已声明时才出现 QQ，使用实际媒体时长显示并保留试听标记。
  catalogDeclaration = ['netease', 'qq']
  searchDiscovery = undefined
  await send('Page.navigate', { url: origin + '/?platforms=qq-unconfirmed#/search' })
  await wait('只有平台列表不能开启 QQ', `!!(${platformButton('网易云')}) && !(${platformButton('QQ 音乐')})`)
  trackCapabilities = { qq: { trackSearch: true, trackDetail: true, lyrics: true, playback: 'preview-only', playlists: false, charts: false } }
  await send('Page.navigate', { url: origin + '/?platforms=qq#/search' })
  await wait('服务声明后显示 QQ 试听入口', `(${platformButton('QQ 音乐')})?.textContent.includes('试听')`)
  await click(platformButton('QQ 音乐'))
  await typeText(pageInput, '试听样本')
  await press('Enter')
  const qqPlay = `document.querySelector('button[aria-label="播放《QQ 官方试听样本》"]')`
  await wait('QQ 歌曲搜索结果不开放未支持的目录类型', `!!${qqPlay} && !(${kindButton('歌单')}) && !(${kindButton('专辑')})`)
  await click(qqPlay)
  await wait('真实试听媒体时长与界面标志', `document.querySelector('audio[src]')?.duration === 12 &&
    document.querySelector('audio[src]')?.currentTime > 0 &&
    document.querySelector('[aria-label^="QQ 音乐试听"]')`)
  assert.ok(requested('qq', undefined, '试听样本'))
  assert.ok(requests.some(item => item.platform === 'qq' && item.route === 'tracks' && item.action === qqTrackId))

  catalogDeclaration = ['netease', 'bilibili']
  trackCapabilities = { bilibili: { trackSearch: true, trackDetail: true, lyrics: true, playback: 'standard', playlists: false, charts: false,
    queryMode: 'identifier' } }
  await send('Page.navigate', { url: origin + '/?platforms=bilibili#/search' })
  await wait('按能力显示 B 站音频链接入口', `(${platformButton('B 站音频')})?.textContent.includes('编号/链接')`)
  await click(platformButton('B 站音频'))
  await typeText(pageInput, biliLink)
  await wait('来源清楚提示用音频编号或链接', `(${pageInput}).placeholder.includes('编号或链接')`)
  await press('Enter')
  await wait('音频链接得到该平台曲目', `document.body.innerText.includes('B 站公开音频样本')`)
  await click(`document.querySelector('button[aria-label="播放《B 站公开音频样本》"]')`)
  await wait('B 站样本进入实际播放器', `document.querySelector('audio[src]')?.src.includes('/bilibili/tracks/') &&
    document.querySelector('audio[src]')?.currentTime > 0`)
  assert.ok(requested('bilibili', undefined, biliLink))
  assert.ok(!requests.some(item => item.platform === 'bilibili' && item.action === 'suggestions'))

  catalogDeclaration = ['netease', 'migu']
  trackCapabilities = { migu: { trackSearch: true, trackDetail: true, lyrics: true, playback: 'standard', playlists: false, charts: false } }
  await send('Page.navigate', { url: origin + '/?platforms=migu#/search' })
  await wait('咪咕目录能力开启选项', `!!(${platformButton('咪咕音乐')})`)
  await click(platformButton('咪咕音乐'))
  await typeText(pageInput, '咪咕歌曲')
  await press('Enter')
  const miguPlay = `document.querySelector('button[aria-label="播放《咪咕公开样本》"]')`
  const nextMigu = `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === '下一页' && !button.disabled)`
  await wait('咪咕总数未知时按服务的下一页标记显示翻页', `!!${miguPlay} && !!(${nextMigu})`)
  await click(miguPlay)
  await wait('咪咕样本进入真实音频播放器', `document.querySelector('audio[src]')?.src.includes('/migu/tracks/') && document.querySelector('audio[src]')?.currentTime > 0`)
  await click(nextMigu)
  await wait('咪咕下一页返回真实页码', `document.body.innerText.includes('咪咕分页样本')`)
  assert.ok(requests.some(item => item.platform === 'migu' && item.route === 'search' && item.pageNum === 2))

  catalogDeclaration = ['netease', 'soda']
  trackCapabilities = { soda: { trackSearch: true, trackDetail: true, lyrics: true, playback: 'standard', playlists: false, charts: false, queryMode: 'identifier' } }
  await send('Page.navigate', { url: origin + '/?platforms=soda#/search' })
  await wait('汽水能力开启编号和链接入口', `(${platformButton('汽水音乐')})?.textContent.includes('编号/链接')`)
  await click(platformButton('汽水音乐'))
  await typeText(pageInput, sodaLink)
  await press('Enter')
  const sodaPlay = title => `document.querySelector('button[aria-label="播放《${title}》"]')`
  await wait('汽水链接返回试听曲目', `!!${sodaPlay('汽水试听样本')}`)
  wrongSodaScope = true
  await click(sodaPlay('汽水试听样本'))
  await wait('试听授权拒绝整曲代理地址', `document.body.innerText.includes('未确认此音频的播放范围')`)
  assert.ok(!requests.some(item => item.action === sodaPreviewId && item.scope))
  wrongSodaScope = false
  await click(sodaPlay('汽水试听样本'))
  await wait('汽水试听按实际媒体时长显示', `document.querySelector('audio[src]')?.duration === 12 &&
    document.querySelector('audio[src]')?.src.endsWith('scope=preview') && document.querySelector('audio[src]')?.currentTime > 0`)
  assert.ok(requests.some(item => item.action === sodaPreviewId && item.scope === 'preview'))
  const stageToggle = `document.querySelector('.win-bottom [data-stage-toggle]')`
  await click(stageToggle)
  await wait('汽水试听歌词作为文本阅读', `!!document.querySelector('.lyrics-preview-text [data-lj]') && !document.querySelector('.lyrics-preview-text button[data-lj]')`)
  await click(`document.querySelector('[data-fs] [data-stage-toggle]')`)
  await typeText(pageInput, sodaFullId)
  await press('Enter')
  await wait('汽水数字编号返回整曲', `!!${sodaPlay('汽水整曲样本')}`)
  await click(sodaPlay('汽水整曲样本'))
  await wait('汽水整曲使用匹配的播放范围', `document.querySelector('audio[src]')?.src.endsWith('scope=full') && document.querySelector('audio[src]')?.currentTime > 0`)
  await click(stageToggle)
  await wait('汽水整曲歌词可按句同步', `!!document.querySelector('[data-fs] button[data-lj].on')`)
  assert.ok(requests.some(item => item.action === sodaFullId && item.scope === 'full'))
  assert.ok(!requests.some(item => item.platform === 'soda' && item.action === 'suggestions'))

  // 明确的空平台列表仍保留离线曲库，歌单页显示无平台状态。
  catalogDeclaration = []
  searchDiscovery = undefined
  trackCapabilities = undefined
  await send('Page.navigate', { url: origin + '/?platforms=empty#/search' })
  await wait('服务无在线平台时只显示本地曲库',
    `document.querySelectorAll('[data-search-source]').length === 1 &&
    (${platformButton('本地曲库')})?.getAttribute('aria-pressed') === 'true'`)
  await evaluate('location.hash = "/playlists"')
  await wait('无平台歌单状态', `document.body.innerText.includes('当前服务暂无可浏览的歌单平台')`)
  assert.deepEqual(errors, [])
  console.log('搜索联想、键盘、输入法、双材质、歌手与专辑分页、热搜、QQ 试听、B 站、咪咕和汽水点播验证通过')
}
