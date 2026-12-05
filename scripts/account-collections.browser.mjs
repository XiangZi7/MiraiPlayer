import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 使用真实 Chromium 与本地模拟网关，所有订阅写入只改变夹具内存。
const requests = []
const fixtures = new Map()
const pending = new Map()
const errors = []
const button = '[data-netease-collection-subscription]'
const modal = 'dialog.account-collections-dialog[open]'
let browser
let exited
let server
let sequence = 0
let origin = process.env.MIRAI_TEST_ORIGIN || 'http://127.0.0.1:1420'

// DevTools 仅连接本次启动的隔离浏览器。
function send(method, params = {}, sessionId) {
  const id = ++sequence
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' timeout')) }, 15000)
    pending.set(id, packet => {
      clearTimeout(timer)
      pending.delete(id)
      if (packet.error) reject(new Error(method + ' ' + packet.error.message))
      else accept(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
}

// 模拟真实接口以及回包丢失、迟到读取和两台设备状态差异。
async function respond(sessionId, { requestId, request }) {
  const fixture = fixtures.get(sessionId)
  const url = new URL(request.url)
  const path = url.pathname.slice('/api/v1/'.length)
  const { method } = request
  const auth = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  const query = Object.fromEntries(url.searchParams)
  const body = request.postData ? JSON.parse(request.postData) : undefined
  let status = 404
  let data = { detail: 'Not Found' }
  if (method === 'OPTIONS') status = 204
  else if (path === 'platforms' || path === 'platforms/recent-history') [status, data] = [200, ['netease']]
  else if (path === 'platforms/account-library') {
    if (fixture.capabilityGate) {
      fixture.capabilityGate.started()
      await fixture.capabilityGate.done
    }
    [status, data] = [200, [{ platform: 'netease', playlistRead: true }]]
  }
  else if (path === 'platforms/account-collections' && fixture.modern)
    [status, data] = [200, [{ platform: 'netease', albumRead: true, albumWrite: true, artistRead: true, artistWrite: true }]]
  else if (path === 'netease/auth/qr') {
    requests.push({ path, method, query, body, auth })
    status = 200
    data = { platform: 'netease', sessionId: (query.collections ? 'C' : 'Q').repeat(43), status: 'waiting',
      qrCodeUrl: 'data:image/png;base64,aGVsbG8=', expiresAt: new Date(Date.now() + 60000).toISOString() }
  } else if (path === 'netease/auth/qr/status') {
    status = 200
    data = { platform: 'netease', status: 'waiting' }
    if (fixture.scan && body?.sessionId === 'C'.repeat(43)) {
      fixture.scan = false
      data = { platform: 'netease', status: 'authorized',
        profile: { userId: '501', displayName: '账号样本 A', avatarUrl: null },
        playback: { token: 'A'.repeat(43), expiresAt: new Date(Date.now() + 120000).toISOString(),
          collections: true, isVip: false, vipLevel: null } }
    }
  }
  else if (path === 'netease/auth/qr/cancel' || path === 'netease/auth/playback/end') status = 204
  else if (path === 'netease/users/501/playlists') {
    status = 200
    data = { platform: 'netease', userId: '501', displayName: '账号样本 A', avatarUrl: null,
      pageNum: Number(query.pageNum), pageSize: Number(query.pageSize), hasMore: false, playlists: [] }
  }
  else if (/^netease\/(albums|artists)\/\d+$/.test(path)) {
    fixture.catalogReads++
    const [, kind, id] = path.split('/')
    status = 200
    data = { platform: 'netease', kind: kind === 'albums' ? 'album' : 'artist', id, name: '真实目录样本 ' + id,
      coverUrl: null, sourceUrl: 'https://example.test/collection', total: 0, tracks: [], hasMore: false,
      pageNum: Number(query.pageNum), pageSize: Number(query.pageSize) }
  } else if (path.startsWith('netease/auth/collections/')) {
    requests.push({ path, method, query, body, auth })
    assert.ok(auth === `Bearer ${'A'.repeat(43)}` || auth === `Bearer ${'B'.repeat(43)}`)
    const [, , , kind, id] = path.split('/')
    if (!id) {
      const pageNum = Number(query.pageNum)
      const pageSize = Number(query.pageSize)
      const ids = kind === 'artists' ? ['811'] : pageNum === 2 ? ['777'] :
        Array.from({ length: 50 }, (_, index) => String(720 + index))
      status = 200
      data = { platform: 'netease', kind, pageNum, pageSize, hasMore: kind === 'albums' && pageNum === 1,
        items: ids.map(item => ({ id: item, title: `${kind === 'artists' ? '关注艺人' : '收藏专辑'} ${item}`, coverUrl: null })) }
    } else {
      const key = `${auth}:${kind}:${id}`
      let subscribed = fixture.states.get(key) ?? false
      let changed = false
      if (method === 'GET' && fixture.readGate && auth.endsWith('A'.repeat(43))) {
        const gate = fixture.readGate
        fixture.readGate = undefined
        gate.started()
        await gate.done
        subscribed = true
      } else if (method === 'POST') {
        assert.deepEqual(Object.keys(body), ['subscribed'])
        changed = subscribed !== body.subscribed
        subscribed = body.subscribed
        fixture.states.set(key, subscribed)
        if (fixture.writeGate) {
          const gate = fixture.writeGate
          fixture.writeGate = undefined
          gate.started()
          await gate.done
        }
      }
      if (method === 'POST' && fixture.unconfirmed) {
        fixture.unconfirmed = false
        status = 502
        data = { detail: { code: 'collection_write_unconfirmed' } }
      } else {
        status = 200
        data = { id, subscribed, ...(method === 'POST' ? { changed } : {}) }
      }
    }
  }
  try {
    await send('Fetch.fulfillRequest', { requestId, responseCode: status,
      responseHeaders: Object.entries({ 'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type, accept',
        'content-type': 'application/json' }).map(([name, value]) => ({ name, value })),
      body: status === 204 ? undefined : Buffer.from(JSON.stringify(data)).toString('base64'),
    }, sessionId)
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message))
      errors.push(error.message)
  }
}

// 新会话使用自己的材质及授权，不读取现有用户浏览器配置。
async function open(modern, glassStyle, width) {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const fixture = { modern, states: new Map(), unconfirmed: false, catalogReads: 0,
    capabilityGate: modern ? gate() : undefined }
  fixtures.set(sessionId, fixture)
  const call = (method, params) => send(method, params, sessionId)
  const navigate = path => call('Page.navigate', { url: origin + '/#' + path })
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Page.bringToFront')
  await call('Emulation.setDeviceMetricsOverride', { width, height: 560, deviceScaleFactor: 1, mobile: false })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.hostname === '127.0.0.1')
    localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({ version: 1,
      settings: { glassStyle: ${JSON.stringify(glassStyle)}, autoUpdate: false, weather: false } }))` })
  await navigate('/album?platform=netease&id=701')

  // 测试从渲染树读取真实状态，并通过 DOM 触发控件。
  async function evaluate(expression) {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text)
    return response.result.value
  }
  // 等待界面或接口事件，在失败时输出可复现的上下文。
  async function wait(expression) {
    for (const end = Date.now() + 20000; Date.now() < end;) {
      if (await evaluate(expression)) return
      await delay(50)
    }
    const calls = requests.slice(-8).map(request => request.method + ' ' + request.path).join(', ')
    throw new Error(expression + '\n' + calls + '\n' + errors.join('\n') + '\n' + await evaluate('location.hash + " " + document.body.innerText.slice(-900)'))
  }
  return { fixture, navigate: path => evaluate(`location.hash = ${JSON.stringify(path)}`), evaluate, wait, call,
    close: () => send('Target.disposeBrowserContext', { browserContextId }) }
}

// 通过播放器自己的会话入口模拟同设备授权或换号。
async function authorize(page, mark) {
  await page.evaluate(`(async () => {
    const path = '/src/services/player/playback-session.ts'
    const loaded = performance.getEntriesByType('resource').find(entry => new URL(entry.name).pathname === path)
    const { acceptPlaybackGrant } = await import(loaded?.name || path)
    await acceptPlaybackGrant({ userId: '${mark === 'A' ? '501' : '502'}', displayName: '账号样本 ${mark}', avatarUrl: null },
      { token: '${mark}'.repeat(43), expiresAt: new Date(Date.now()+120000).toISOString(),
        collections: true, isVip: false })
  })()`)
}

const find = selector => `document.querySelector(${JSON.stringify(selector)})`
const action = find(button)
const ready = value => `${action}?.dataset.subscriptionState === 'ready' && ${action}?.getAttribute('aria-pressed') === '${value}'`

// 使用浏览器的原生键盘事件验证按钮及模态层的按键行为。
async function key(page, name) {
  const code = name === 'Enter' ? 13 : 27
  const info = { key: name, code: name, windowsVirtualKeyCode: code, nativeVirtualKeyCode: code }
  const text = name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}
  await page.call('Input.dispatchKeyEvent', { type: 'keyDown', ...info, ...text })
  await page.call('Input.dispatchKeyEvent', { type: 'keyUp', ...info })
}

// 控制慢请求的发送时机，验证界面即时切换和旧结果清理。
function gate() {
  let started, release
  const waiting = new Promise(resolve => { started = resolve })
  const done = new Promise(resolve => { release = resolve })
  return { waiting, done, started, release }
}

// 覆盖授权、真实状态回读、目录与取消流程，比较相同控件的双材质。
async function inspect(theme, width) {
  const page = await open(true, theme, width)
  const start = requests.length
  await page.wait(`${action}?.textContent.trim() === '授权收藏专辑'`)
  assert.equal(requests.slice(start).filter(item => item.path.includes('auth/collections')).length, 0)
  const paint = await page.evaluate(`getComputedStyle(${action}).backgroundImage`)
  await page.evaluate(`${action}.click()`)
  const connection = find('#platform-connection-dialog[open]')
  const scopeToggle = find('#platform-connection-dialog[open] [data-platform-scope-toggle]')
  try {
    await page.wait(`!!${connection}`)
    await Promise.race([page.fixture.capabilityGate.waiting,
      delay(3000).then(() => { throw new Error('账号歌单能力请求没有发出') })])
    await delay(250)
    assert.equal(requests.slice(start).some(item => item.path.endsWith('/qr')), false, '等待能力响应时不生成缺少权限的二维码')
  } finally {
    page.fixture.capabilityGate.release()
  }
  await page.wait(`${scopeToggle}?.getAttribute('aria-expanded') === 'false' &&
    ${connection}.querySelector('[data-platform-qr-image]') && !${connection}.querySelector('input[type="checkbox"]')`)
  const scopes = requests.slice(start).filter(item => item.path.endsWith('/qr')).map(item => item.query)
  assert.equal(scopes.length, 1, '首次进入收藏授权时只创建一个二维码')
  assert.equal(scopes[0].collections, 'true')
  assert.equal(scopes[0].history, 'true')
  assert.equal(scopes[0].library, 'true')
  assert.equal(scopes[0].comments, undefined, '未声明评论能力的网关不收到评论权限参数')

  page.fixture.scan = true
  await page.wait(`${find(modal)}?.textContent.includes('账号样本 A')`)
  await page.navigate('/album?platform=netease&id=701')
  await page.wait(ready(false))
  const write = gate()
  page.fixture.writeGate = write
  try {
    await page.evaluate(`${action}.click()`)
    await Promise.race([write.waiting, delay(8000).then(() => { throw new Error('订阅请求没有发出') })])
    assert.equal(await page.evaluate(`${action}.getAttribute('aria-pressed')`), 'false')
    assert.equal(await page.evaluate(`${action}.disabled`), true)
  } finally {
    write.release()
  }
  await page.wait(ready(true))

  const readsAfterWrite = requests.length
  const catalogReads = page.fixture.catalogReads
  await page.navigate('/library')
  await page.wait("!!document.querySelector('[data-panel=library]')")
  await page.navigate('/album?platform=netease&id=701')
  await page.wait(ready(true))
  assert.equal(requests.length, readsAfterWrite)
  assert.equal(page.fixture.catalogReads, catalogReads)

  page.fixture.unconfirmed = true
  const uncertain = requests.length
  await page.evaluate(`${action}.click()`)
  await page.wait(ready(false))
  assert.deepEqual(requests.slice(uncertain).map(item => item.method), ['POST', 'GET'])

  const read = gate()
  page.fixture.readGate = read
  try {
    await page.navigate('/album?platform=netease&id=702')
    await Promise.race([read.waiting, delay(8000).then(() => { throw new Error('旧账号请求没有发出') })])
    await authorize(page, 'B')
    read.release()
    await page.wait(ready(false))
    assert.ok(requests.some(item => item.path.includes('/702/subscription') && item.auth === `Bearer ${'B'.repeat(43)}`))
  } finally {
    read.release()
  }
  await page.navigate('/connect')
  const options = find('[data-platform-options="netease"]')
  const optionsToggle = find('#platform-connection-dialog[open]:not([data-closing]) [data-platform-options-toggle]')
  const browse = `[...document.querySelectorAll('#platform-connection-dialog[open]:not([data-closing]) button')].find(item => item.textContent.trim() === '查看网易云收藏与关注')`
  // 从统一平台弹窗展开账号选项，再打开账号目录。
  async function openCollections() {
    await page.wait(`!!${options}`)
    await page.evaluate(`${options}.click()`)
    await page.wait(`!!${optionsToggle}`)
    if (await page.evaluate(`${optionsToggle}.getAttribute('aria-expanded') === 'false'`))
      await page.evaluate(`${optionsToggle}.click()`)
    await page.wait(`${optionsToggle}?.getAttribute('aria-expanded') === 'true'`)
    await page.wait(`!!(${browse})`)
    await page.evaluate(`(${browse}).click()`)
  }
  await openCollections()
  const rows = `[...document.querySelectorAll('${modal} a[data-netease-account-collection]')]`
  await page.wait(`${rows}.length === 50`)
  await key(page, 'Escape')
  await page.wait(`!${find(modal)}`)
  await openCollections()
  const next = find(modal + ' [aria-label="下一页"]')
  await page.wait(`${rows}.length === 50 && ${next}?.disabled === false`)
  await page.evaluate(`${next}.click()`)
  await page.wait(`${rows}.length === 1 && ${rows}[0]?.textContent.includes('777')`)
  await page.evaluate(`${find(modal + ' [data-slide-value="artists"]')}.click()`)
  await page.wait(`${rows}[0]?.getAttribute('href') === '#/artist?platform=netease&id=811'`)
  await page.evaluate(`${rows}[0].click()`)
  await page.wait(`location.hash === '#/artist?platform=netease&id=811' && (${ready(false)})`)
  await page.evaluate(`${action}.focus()`)
  await key(page, 'Enter')
  await page.wait(ready(true))
  assert.ok(await page.evaluate(`${action}.textContent.includes('已关注')`))
  assert.ok(requests.slice(start).filter(item => item.path.includes('auth/collections'))
    .every(item => !('uid' in item.query) && !('userId' in item.query)))
  await page.close()
  return paint
}

try {
  if (!await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1500) }).then(reply => reply.ok, () => false)) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/account-collections-vite-cache',
      server: { host: '127.0.0.1', port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/account-collections-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  exited = once(browser, 'exit').catch(error => errors.push(error.message))
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const packets = (rest + data).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused')
        void respond(packet.sessionId, packet.params).catch(error => errors.push(error.message))
      if (packet.method === 'Runtime.exceptionThrown')
        errors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
    }
  })
  const frosted = await inspect('frosted', 960)
  const liquid = await inspect('liquid', 700)
  assert.notEqual(liquid, frosted)
  const legacy = await open(false, 'frosted', 900)
  await legacy.wait("document.querySelector('[data-ad-name]')?.textContent.includes('真实目录样本')")
  await authorize(legacy, 'A')
  await delay(300)
  assert.equal(await legacy.evaluate(`!!${action}`), false)
  await legacy.close()
  assert.deepEqual(errors, [])
  console.log('通过默认申请全部可用权限、真实回读、写入不确定刷新、换号、分页、专辑与艺人详情、双材质和旧网关')
} finally {
  if (browser?.exitCode === null) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(300)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}
