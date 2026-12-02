import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// 运行 node scripts/search-suggestions.browser.mjs，可通过 MIRAI_TEST_BROWSER 指定 Chromium。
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
  const [, , , platform, route, action] = pathname.split('/')
  const query = searchParams.get('q')
  const isLate = platform === 'netease' && action === 'suggestions' && query === '迟到'
  let status = request.method === 'OPTIONS' ? 204 : 404
  let body = { detail: 'Not Found' }
  if (request.method === 'GET') {
    requests.push({ platform, route, action, query })
    if (route === 'search' && action === 'suggestions') {
      if (isLate) await lateResponse.promise
      status = query === '接口失败' ? 502 : query === '兼容词' ? 404 : 200
      if (status === 200) body = isLate ? [lateWord] : (suggestions[platform]?.[query] ?? [])
    } else if (route === 'search' && !action) {
      const tracks = query === '兼容词' ? [{
        platform, id: '990', title: compatibilityWord, artists: ['歌手'],
        album: null, durationMs: 120000, coverUrl: null, sourceUrl: 'https://example.test/track/990',
      }] : []
      status = 200
      body = { platform, pageNum: 1, pageSize: Number(searchParams.get('pageSize')), total: tracks.length, tracks }
    } else if (platform === 'platforms' && route === 'playlist-search') {
      status = 200
      body = []
    } else if (platform === 'platforms' && route === 'mv') {
      status = 200
      body = {}
    }
  }
  try {
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [
        { name: 'access-control-allow-origin', value: '*' },
        { name: 'content-type', value: 'application/json' },
      ],
      ...(status !== 204 ? { body: Buffer.from(JSON.stringify(body)).toString('base64') } : {}),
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
  for (const end = Date.now() + 12000; Date.now() < end;) {
    if (await (typeof condition === 'string' ? evaluate(condition) : condition())) return
    await delay(35)
  }
  throw Error(label + '：' + await evaluate('document.body?.innerText.slice(-500)'))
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
    '--disable-features=SpareRendererForSitePerProcess',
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
      if (packet.method === 'Runtime.exceptionThrown') errors.push(packet.params.exceptionDetails.text)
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
        settings: { glassStyle: liquid ? 'liquid' : 'frosted', autoUpdate: false, weather: false, motion: true }
      }))
    }`,
  })
  await send('Page.navigate', { url: origin + '/#/search' })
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
  await wait('页内框跟随酷狗平台', `!!(${option(pageInput, kugouWord)})`)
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
  assert.deepEqual(errors, [])
  console.log('三平台搜索联想、最近搜索、键鼠提交、输入法、迟到响应及双材质验证通过')
} finally {
  lateResponse.resolve()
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
