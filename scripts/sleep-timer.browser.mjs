import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/sleep-timer.browser.mjs 使用真实 Chromium 音频元素和可快进的时钟。
const trackId = '510201'
const track = { title: '定时测试曲目', artist: '测试歌手', album: '测试专辑', cover: '/images/music-placeholder.svg', dur: 30,
  catalog: { platform: 'netease', id: trackId, sourceUrl: `https://music.163.com/song?id=${trackId}` } }
const preference = { version: 1, settings: { sleep: '30 分钟', weather: false, autoUpdate: false, motion: false },
  current: { key: `netease:${trackId}`, time: 0 }, catalogTracks: [track], queue: [`netease:${trackId}`] }
const started = Promise.withResolvers()
const release = Promise.withResolvers()
const callbacks = new Map()
const failures = []
let deferPlayback = false
let browser
let server
let session
let serial = 0

// 合成标准 30 秒 PCM 音频，使用实际媒体解码而非替换 HTMLMediaElement。
function wavBytes() {
  const rate = 8_000
  const sound = Buffer.alloc(44 + rate * 30 * 2)
  sound.write('RIFF', 0)
  sound.writeUInt32LE(sound.length - 8, 4)
  sound.write('WAVEfmt ', 8)
  sound.writeUInt32LE(16, 16)
  sound.writeUInt16LE(1, 20)
  sound.writeUInt16LE(1, 22)
  sound.writeUInt32LE(rate, 24)
  sound.writeUInt32LE(rate * 2, 28)
  sound.writeUInt16LE(2, 32)
  sound.writeUInt16LE(16, 34)
  sound.write('data', 36)
  sound.writeUInt32LE(sound.length - 44, 40)
  return sound
}

// 通过测试独占的 DevTools 管道使用真实浏览器界面。
function send(method, params = {}) {
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { callbacks.delete(id); reject(new Error(`${method} 超时`)) }, 12_000)
    callbacks.set(id, packet => {
      clearTimeout(timeout)
      callbacks.delete(id)
      if (packet.error) reject(new Error(packet.error.message))
      else resolve(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + '\0')
  })
}

// 在网络边界延迟一次授权响应，验证睡眠暂停能取消还没有开始解码的播放。
async function respond({ requestId, request }) {
  const path = new URL(request.url).pathname
  let responseCode = 404
  let data = { detail: 'Not Found' }
  let audio = false
  if (path === '/api/v1/platforms') {
    responseCode = 200
    data = ['netease', 'kugou', 'kuwo']
  } else if (path.endsWith(`/tracks/${trackId}/playback`)) {
    responseCode = 200
    data = { status: 'full', url: 'https://public.example.test/song.wav', bitrateKbps: 128, quality: 'standard' }
    if (deferPlayback) {
      started.resolve()
      await release.promise
    }
  } else if (path.endsWith(`/tracks/${trackId}/audio`)) {
    responseCode = 200
    audio = true
  }
  try {
    await send('Fetch.fulfillRequest', { requestId, responseCode,
      responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: audio ? 'audio/wav' : 'application/json' }],
      body: (audio ? wavBytes() : Buffer.from(JSON.stringify(data))).toString('base64') })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier/.test(error.message)) throw error
  }
}

// 查询当前页面的可见状态和真实媒体元素，保留异常信息便于诊断。
async function evaluate(expression) {
  const output = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (output.exceptionDetails) throw new Error(output.exceptionDetails.exception?.description || output.exceptionDetails.text)
  return output.result.value
}

// 等待路由、媒体或设置草稿达到目标状态，避免依赖固定加载时长。
async function wait(label, expression) {
  for (let attempt = 0; attempt < 180; attempt++) {
    if (await evaluate(expression)) return
    await delay(60)
  }
  throw new Error(`${label} · ${await evaluate('location.href')}\n${await evaluate('document.body.innerText.slice(0, 1300)')}\n${failures.join('\n')}`)
}

// 用实际指针点击设置与播放按钮，先滚动到可命中的内容位置。
async function click(expression) {
  const point = await evaluate(`(async () => {
    const el = ${expression}; if (!el) return null;
    el.scrollIntoView({block:'center', behavior:'instant'});
    await new Promise(requestAnimationFrame);
    const r = el.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`)
  assert.ok(point, expression)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
}

const status = 'document.querySelector(\'[data-sleep-timer-status]\')'
const footer = name => `[...document.querySelectorAll('footer.panel-actions button')].find(button => button.textContent.trim() === ${JSON.stringify(name)})`
const choice = name => `${status}?.closest('.set-card')?.querySelector(${JSON.stringify(`[data-slide-value="${name}"]`)})`
const play = 'document.querySelector(\'.win-bottom [data-play]\')'
const media = 'document.querySelector(\'audio[src]\')'

try {
  let origin = process.env.MIRAI_SLEEP_TIMER_ORIGIN || 'http://127.0.0.1:1420'
  if (!process.env.MIRAI_SLEEP_TIMER_ORIGIN &&
    !(await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1400) }).then(result => result.ok, () => false))) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/sleep-timer-vite-cache', server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = `http://127.0.0.1:${server.httpServer.address().port}`
  }
  await mkdir('.tmp', { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/sleep-timer-browser-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--remote-debugging-pipe',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const closed = once(browser, 'close')
  let remainder = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const parts = (remainder + chunk).split('\0')
    remainder = parts.pop()
    for (const packet of parts.map(JSON.parse)) {
      callbacks.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => failures.push(String(error)))
      if (packet.method === 'Runtime.exceptionThrown') failures.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
    }
  })
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 840, mobile: false, deviceScaleFactor: 1 })
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
      if (!sessionStorage.getItem('sleep-fixture-loaded')) {
        sessionStorage.setItem('sleep-fixture-loaded', '1');
        localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify(${JSON.stringify(preference)}));
      }
      window.sleepFixtureOffset = 0;
      const actualNow = Date.now;
      Date.now = () => actualNow() + window.sleepFixtureOffset;
    }` })
    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('旧版保存值不会开启计时', `${choice('关闭')}?.getAttribute('aria-pressed') === 'true' && ${status}.innerText.includes('开始计时')`)
    await click(choice('15 分钟'))
    await wait('选择 15 分钟只修改设置草稿', `${choice('15 分钟')}?.getAttribute('aria-pressed') === 'true'`)
    assert.ok(await evaluate(`${status}.innerText.includes('开始计时')`))
    await click(footer('取消'))
    await wait('取消后恢复播放器页面', `!!${play}`)
    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('关闭未应用草稿并保留旧状态', `${choice('关闭')}?.getAttribute('aria-pressed') === 'true'`)
    await click(choice('30 分钟'))
    await click(footer('应用'))
    await wait('应用设置时显示真实截止时刻', `${status}?.innerText.includes('预计')`)
    await evaluate('window.sleepFixtureOffset = 4 * 60_000')
    await click(footer('保存设置'))
    await wait('设置保存后可以正常播放同一首歌', `!!${play} && !${play}.disabled`)
    await click(play)
    await wait('实际 Chromium 音频时钟运行', `${media}?.currentTime > 0 && !${media}.paused`)
    await evaluate("window.sleepFixtureOffset = 31 * 60_000; window.dispatchEvent(new Event('focus'))")
    await wait('截止时立即暂停播放，未因再次保存延长', `${media}.paused && ${play}.getAttribute('aria-label') === '播放'`)
    assert.ok(await evaluate(`${media}.currentTime > 0`))

    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('到期后档位回到关闭', `${choice('关闭')}?.getAttribute('aria-pressed') === 'true'`)
    await click(choice('15 分钟'))
    await click(footer('保存设置'))
    await wait('新设置生效后进入可点播页', `!!${play} && !${play}.disabled`)
    deferPlayback = true
    await click(play)
    await started.promise
    await wait('取源仍在等待', `${play}.getAttribute('aria-busy') === 'true'`)
    await evaluate("window.sleepFixtureOffset += 16 * 60_000; window.dispatchEvent(new Event('focus'))")
    await wait('到期取消正在等待的取源', `${play}.getAttribute('aria-busy') === 'false'`)
    release.resolve()
    await delay(180)
    assert.equal(await evaluate(`!!${media} && !${media}.paused`), false)

    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('可以重新选择定时', `!!${choice('15 分钟')}`)
    await click(choice('15 分钟'))
    await click(footer('应用'))
    await wait('重新开启定时有截止时刻', `${status}?.innerText.includes('预计')`)
    await send('Page.reload')
    await wait('刷新进程后不恢复已开启时间', `${choice('关闭')}?.getAttribute('aria-pressed') === 'true' && ${status}.innerText.includes('开始计时')`)
    assert.equal(await evaluate(`JSON.parse(localStorage.getItem('miraiMusic.preferences.v1')).settings.sleep`), undefined)
    assert.deepEqual(failures, [])
    console.log('睡眠定时 Chromium 验证通过：草稿、应用、实际暂停、取消取源与重新启动。')
  } finally {
    release.resolve()
    browser.kill()
    await closed
  }
} finally {
  await server?.close()
}
