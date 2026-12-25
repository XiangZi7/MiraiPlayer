import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/recent-history-collections.browser.mjs 用真实 Chromium 验证账号历史、切换和旧网关。
const song = { id: '906', title: '账号歌曲样本', platform: 'netease', artists: ['样本歌手'],
  album: null, coverUrl: null, durationMs: 160000, sourceUrl: 'https://example.test/track' }
const album = { id: '701', title: '账号专辑样本', playedAt: 1700000000123, coverUrl: null }
const playlist = { id: '721', title: '账号歌单样本', playedAt: null, coverUrl: null }
const requests = []
const pending = new Map()
const fixtures = new Map()
const failures = []
let browser
let exited
let server
let nextId = 0
let origin = process.env.MIRAI_TEST_ORIGIN || 'http://127.0.0.1:1420'

// 使用浏览器进程的 DevTools 管道操作真实页面，避免连接任何用户浏览器。
function send(method, params = {}, sessionId) {
  const id = ++nextId
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' 超时')) }, 15000)
    pending.set(id, packet => {
      clearTimeout(timer)
      pending.delete(id)
      if (packet.error) reject(new Error(method + ' ' + packet.error.message))
      else accept(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
}

// 提供专辑、歌单及旧网关的最小响应，记录每个私有请求的实际授权和路径。
async function respond(sessionId, { requestId, request }) {
  const fixture = fixtures.get(sessionId)
  const url = new URL(request.url)
  const path = url.pathname.replace('/api/v1/', '')
  const token = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  let status = 404
  let data = { detail: 'Not Found' }
  if (request.method === 'OPTIONS') status = 204
  else if (path === 'platforms' || path === 'platforms/recent-history') [status, data] = [200, ['netease']]
  else if (path === 'platforms/recent-history-resources' && fixture.modern)
    [status, data] = [200, [{ platform: 'netease', kinds: ['album', 'playlist'] }]]
  else if (path.startsWith('netease/auth/history/recent')) {
    requests.push({ path, token, query: url.searchParams.toString(), modern: fixture.modern })
    if (token !== `Bearer ${'H'.repeat(43)}`) [status, data] = [401, { detail: { code: 'login_required' } }]
    else if (path.endsWith('albums')) {
      if (fixture.albumGate) {
        const gate = fixture.albumGate
        fixture.albumGate = undefined
        gate.started()
        await gate.done
      }
      [status, data] = [200, { platform: 'netease', items: [album, { ...album, playedAt: null }] }]
    } else if (path.endsWith('playlists')) {
      if (fixture.failPlaylist) {
        fixture.failPlaylist = false
        status = 502
        data = { detail: { code: 'upstream_error' } }
      } else [status, data] = [200, { platform: 'netease', items: [playlist] }]
    } else [status, data] = [200, { platform: 'netease', items: [{ track: song, playedAt: null }] }]
  }
  try {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: status,
      responseHeaders: Object.entries({
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'accept, authorization, content-type',
        'content-type': 'application/json',
      }).map(([name, value]) => ({ name, value })),
      body: status === 204 ? undefined : Buffer.from(JSON.stringify(data)).toString('base64'),
    }, sessionId)
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message))
      failures.push(error.message)
  }
}

// 挂载隔离浏览器上下文，沿用播放器真实主题、路由和本地偏好。
async function open(modern, glassStyle, width = 940) {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const fixture = { modern, failPlaylist: false, albumGate: undefined }
  fixtures.set(sessionId, fixture)
  const call = (method, params) => send(method, params, sessionId)
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Page.bringToFront')
  await call('Emulation.setDeviceMetricsOverride', { width, height: 580, deviceScaleFactor: 1, mobile: false })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.hostname === '127.0.0.1')
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
        version: 1, settings: { glassStyle: ${JSON.stringify(glassStyle)}, motion: true, autoUpdate: false, weather: false }
      }))
  ` })
  await call('Page.navigate', { url: origin + '/#/recent' })
  // 查询渲染结果，测试动作仍走真实页面的点击和键盘处理。
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text)
    return result.value
  }
  // 等待阶段完成并在失败时输出实际可见页面状态。
  async function wait(expression) {
    for (const end = Date.now() + 15000; Date.now() < end;) {
      if (await evaluate(expression)) return
      await delay(50)
    }
    const calls = requests.slice(-8).map(request => request.path).join(', ')
    throw new Error(expression + '\n' + calls + '\n' + failures.join('\n') + '\n' +
      await evaluate('location.hash + " " + document.body.innerText.slice(-800)'))
  }
  // 普通按钮的点击和键盘激活通过浏览器事件触发。
  async function click(selector) {
    await wait(`!!document.querySelector(${JSON.stringify(selector)})`)
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`)
  }
  return { fixture, evaluate, wait, click, call, close: () => send('Target.disposeBrowserContext', { browserContextId }) }
}

const account = '[aria-label="最近播放来源"] [data-slide-value="netease"]'
const group = '[aria-label="网易云最近播放类别"]'
const rowList = '[...document.querySelectorAll("[data-recent-collection]")]'

// 模拟扫码返回的临时授权，使用应用正常的账号入口。
async function authorize(page) {
  await page.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '历史测试账号', avatarUrl: null }, {
      token: 'H'.repeat(43), expiresAt: new Date(Date.now() + 90000).toISOString(), history: true, isVip: false,
    })
  })()`)
}

// 检查同一个类别控件在玻璃材质、账号授权和导航生命周期下的行为。
async function inspectModern(glassStyle, width) {
  const page = await open(true, glassStyle, width)
  await page.wait(`!!document.querySelector(${JSON.stringify(account)}) && !document.querySelector('[data-clear-recent]') && !!document.querySelector('[data-panel="recent"] [data-empty-state]')`)
  assert.equal(await page.evaluate(`!!document.querySelector(${JSON.stringify(group)})`), false)
  const before = requests.length
  await page.click(account)
  await page.wait(`document.querySelector(${JSON.stringify(group)})?.children.length === 4 &&
    document.querySelector('[data-netease-recent]')?.innerText.includes('前往扫码授权')`)
  assert.equal(requests.length, before)
  const paint = await page.evaluate(`getComputedStyle(document.querySelector(${JSON.stringify(group)})).backgroundImage`)
  await authorize(page)
  await page.wait("document.querySelector('[data-netease-recent]')?.innerText.includes('账号歌曲样本')")

  const albumButton = group + ' [data-slide-value="album"]'
  await page.evaluate(`document.querySelector(${JSON.stringify(albumButton)}).focus()`)
  const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }
  await page.call('Input.dispatchKeyEvent', { type: 'keyDown', ...enter, text: '\r', unmodifiedText: '\r' })
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...enter })
  await page.wait(`${rowList}.length === 2`)
  const rows = await page.evaluate(`${rowList}.map(row => ({
    href: row.getAttribute('href'), text: row.innerText, date: row.querySelector('time')?.dateTime
  }))`)
  assert.ok(rows.every(row => row.href === '#/album?platform=netease&id=701' && row.text.includes(album.title)))
  assert.equal(rows[0].date, new Date(album.playedAt).toISOString())
  assert.ok(rows[1].text.includes('播放时间未知'))
  const historyReads = requests.length
  await page.evaluate("location.hash = '/library'")
  await page.wait("!!document.querySelector('[data-panel=library]')")
  await page.evaluate("location.hash = '/recent'")
  await page.wait(`${rowList}.length === 2`)
  assert.equal(requests.length, historyReads)

  await page.click(group + ' [data-slide-value="track"]')
  await page.wait("document.querySelector('[data-netease-recent]')?.innerText.includes('账号歌曲样本')")
  let releaseAlbum
  let startAlbum
  const started = new Promise(resolve => { startAlbum = resolve })
  const done = new Promise(resolve => { releaseAlbum = resolve })
  page.fixture.albumGate = { started: startAlbum, done }
  try {
    await page.click(group + ' [data-slide-value="album"]')
    await Promise.race([started, delay(8000).then(() => { throw new Error('未发出专辑请求') })])
    page.fixture.failPlaylist = true
    await page.click(group + ' [data-slide-value="playlist"]')
    releaseAlbum()
    await page.wait("document.querySelector('[data-netease-recent]')?.innerText.includes('暂时无法读取')")
    await page.evaluate("[...document.querySelectorAll('[data-netease-recent] button')].find(button => button.textContent === '重新读取').click()")
    await page.wait(`${rowList}[0]?.innerText.includes('账号歌单样本')`)
  } finally {
    releaseAlbum()
  }
  assert.equal(await page.evaluate(`${rowList}[0]?.getAttribute('href')`), '#/discovery/netease/721')
  assert.ok(await page.evaluate(`${rowList}[0]?.innerText.includes('播放时间未知')`))
  await page.call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await page.evaluate(`(async () => {
    const { clearPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    clearPlaybackGrant()
  })()`)
  await page.wait(`!${rowList}.length && document.querySelector('[data-netease-recent]')?.innerText.includes('前往扫码授权')`)
  assert.ok(requests.slice(before).every(req => req.token === `Bearer ${'H'.repeat(43)}` && req.query === 'limit=100'))
  await page.close()
  return paint
}

try {
  if (!await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1500) }).then(reply => reply.ok, () => false)) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/recent-history-vite-cache',
      server: { host: '127.0.0.1', port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/recent-history-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  exited = once(browser, 'exit').catch(error => failures.push(error.message))
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const packets = (rest + data).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused')
        void respond(packet.sessionId, packet.params).catch(error => failures.push(error.message))
      if (packet.method === 'Runtime.exceptionThrown') {
        const error = packet.params.exceptionDetails
        failures.push([
          error.exception?.description || error.text,
          ...error.stackTrace?.callFrames.map(frame => `${frame.functionName} ${frame.url}:${frame.lineNumber + 1}`) ?? [],
        ].join('\n'))
      }
    }
  })
  const frosted = await inspectModern('frosted', 940)
  const liquid = await inspectModern('liquid', 700)
  assert.notEqual(liquid, frosted)
  const legacy = await open(false, 'frosted')
  await legacy.click(account)
  await authorize(legacy)
  await legacy.wait("document.querySelector('[data-netease-recent]')?.innerText.includes('账号歌曲样本')")
  assert.equal(await legacy.evaluate(`!!document.querySelector(${JSON.stringify(group)})`), false)
  assert.ok(requests.filter(request => !request.modern).every(request => request.path.endsWith('/recent')))
  await legacy.close()
  assert.deepEqual(failures, [])
  console.log('通过账号历史专辑、歌单、真实时间、旧响应取消、重新读取、授权撤销、双材质和旧网关')
} finally {
  if (browser?.exitCode === null) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(300)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}
