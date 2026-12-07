import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build, preview } from 'vite'

const ids = ['66231001', '66231002', '66231003', '66231004']
const title = 'いつかこの恋を思い出してきっと泣いてしまう オリジナルサウンドトラック'
const tracks = ids.map((id, index) => ({ title: index ? `全屏测试 ${index}` : title, artist: '测试歌手', album: '测试专辑', subtitle: '作品信息', cover: '/images/music-placeholder.svg', dur: 32, catalog: { platform: 'netease', id, sourceUrl: `https://music.163.com/song?id=${id}` } }))
const preferences = { version: 1, settings: { weather: false, autoUpdate: false, motion: true, glassStyle: 'frosted' }, current: { key: `netease:${ids[0]}`, time: 0 }, catalogTracks: tracks, queue: ids.map(id => `netease:${id}`) }
const pending = new Map()
const pageErrors = []
let browser
let server
let session
let serial = 0

// 使用实际媒体解码器和捕获旁路，歌词和播放 API 由隔离夹具替代。
function audioFixture() {
  const rate = 8000
  const dataLength = rate * 32 * 2
  const wav = Buffer.alloc(44 + dataLength)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataLength, 40)
  for (let i = 0; i < dataLength / 2; i++) wav.writeInt16LE(Math.round(5000 * Math.sin(i * Math.PI * 2 * 330 / rate)), 44 + i * 2)
  return wav.toString('base64')
}
const wavBody = audioFixture()

// DevTools 命令走子进程专属管道，测试结束关闭本次会话和浏览器。
function send(method, params = {}) {
  const id = ++serial
  return new Promise((resolveCommand, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超时`)) }, 25_000)
    pending.set(id, packet => {
      clearTimeout(timer)
      pending.delete(id)
      if (packet.error) reject(new Error(packet.error.message))
      else resolveCommand(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + '\0')
  })
}

// 测试请求走本地响应，避免依赖平台网络与用户账号。
async function respond({ requestId, request }) {
  const pathname = new URL(request.url).pathname
  const index = ids.findIndex(id => pathname.includes(`/tracks/${id}/`))
  const audio = index >= 0 && pathname.endsWith('/audio')
  let body = null
  if (pathname.endsWith('/platforms')) body = ['netease', 'kugou', 'kuwo']
  if (index >= 0 && pathname.endsWith('/playback')) body = { status: 'full', url: `https://stage-fixture.test/${ids[index]}.wav`, bitrateKbps: 128, quality: 'standard' }
  if (index >= 0 && index < 3 && pathname.endsWith('/lyrics')) {
    body = { lrc: ['[00:00.00]第一句\n[00:06.00]第二句\n[00:14.00]第三句', '[00:00.00]纯音乐，请欣赏', ''][index], translatedLrc: '' }
  }
  const media = audio || ids.some(id => pathname.endsWith(`/${id}.wav`))
  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: media || body ? 200 : 404,
    responseHeaders: [{ name: 'Content-Type', value: media ? 'audio/wav' : 'application/json' }, { name: 'Access-Control-Allow-Origin', value: '*' }],
    body: media ? wavBody : Buffer.from(JSON.stringify(body ?? { detail: 'fixture not found' })).toString('base64'),
  })
}

// 等待真实页面的状态，失败时保留当前文字帮助重跑定位。
async function evaluate(expression) {
  const output = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (output.exceptionDetails) throw new Error(output.exceptionDetails.exception?.description || output.exceptionDetails.text)
  return output.result.value
}
async function wait(label, expression) {
  for (let attempt = 0; attempt < 190; attempt++) {
    if (await evaluate(expression)) return
    await delay(75)
  }
  throw new Error(`${label}\n${await evaluate('location.href + "\\n" + document.body?.innerText.slice(-1600)')}\n${pageErrors.slice(-12).join('\n')}`)
}

// 快速连点用 DOM 事件触发同一个真实入口，浮层定位额外检查命中与焦点。
const select = selector => `document.querySelector(${JSON.stringify(selector)})`
const buttonText = (scope, text) => `[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find(el => el.textContent.trim() === ${JSON.stringify(text)})`
const stage = select('[data-fs]')
const openStage = select('.win-bottom [data-stage-toggle]')
const stageOptions = select('[data-fs] button[aria-label="舞台选项"]')
const popup = select('.fs-stage-panel')
const next = select('[data-fs] [data-next]')
const renderer = select('[data-stage-renderer]')
const pure = select('input[name="stage-layout"][value="pure"]')
const auto = select('input[name="stage-layout"][value="auto"]')
// 发送真实键盘事件，覆盖公用的 Escape 成层关闭逻辑。
async function escape() {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}

try {
  await mkdir('.tmp', { recursive: true })
  let origin = process.env.MIRAI_STAGE_ORIGIN || 'http://127.0.0.1:1420'
  const suppliedBuild = process.env.MIRAI_STAGE_BUILD
  if (!process.env.MIRAI_STAGE_ORIGIN && (suppliedBuild || !(await fetch(`${origin}/@vite/client`, { signal: AbortSignal.timeout(1200) }).then(result => result.ok, () => false)))) {
    const outDir = suppliedBuild || await mkdtemp(resolve('.tmp/fullscreen-stage-build-'))
    if (!suppliedBuild) await build({ configLoader: 'runner', logLevel: 'warn', build: { outDir, emptyOutDir: false } })
    server = await preview({ configLoader: 'runner', build: { outDir }, preview: { port: 0 } })
    origin = `http://127.0.0.1:${server.httpServer.address().port}`
  }
  const profile = await mkdtemp(resolve('.tmp/fullscreen-stage-browser-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-background-networking', '--no-first-run', '--disable-gpu', '--autoplay-policy=no-user-gesture-required', '--remote-debugging-pipe', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const closed = once(browser, 'close')
  let remainder = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (remainder + chunk).split('\0')
    remainder = packets.pop()
    for (const packet of packets.map(JSON.parse)) {
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => console.error(error))
      if (packet.method === 'Runtime.exceptionThrown') pageErrors.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
    }
  })
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Page.bringToFront')
    await send('Emulation.setDeviceMetricsOverride', { width: 1320, height: 850, mobile: false, deviceScaleFactor: 1 })
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: 'https://stage-fixture.test/*' }] })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)} && !sessionStorage.stageFixture) {
      sessionStorage.stageFixture = '1'
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify(${JSON.stringify(preferences)}))
    }` })
    await send('Page.navigate', { url: origin })
    await wait('底栏与测试曲目已经加载', `${openStage}?.getClientRects().length && document.body.innerText.includes('いつかこの恋')`)
    await evaluate(`${openStage}.click()`)
    await wait('全屏打开且歌词可见', `${stage}?.getClientRects().length && ${select('[data-fs-lyrics]')}?.textContent.includes('第一句')`)
    await evaluate(`${stageOptions}.click()`)
    await wait('舞台选项完成入场并获得焦点', `${popup} && ${popup}.contains(document.activeElement) && getComputedStyle(${popup}).opacity === '1'`)
    const frosted = await evaluate(`getComputedStyle(${popup}).backdropFilter`)
    const frostedCapture = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(resolve(profile, 'frosted-stage-options.png'), Buffer.from(frostedCapture.data, 'base64'))
    await evaluate(`${pure}.click()`)
    await wait('纯享与静态频谱可见', `${stage}.classList.contains('fs-pure') && ${renderer}.dataset.stageRenderer === 'static'`)
    await evaluate(`${auto}.click(); ${pure}.click(); true`)
    await wait('快速切换后最后一次选择生效', `${pure}.checked && ${stage}.classList.contains('fs-pure')`)
    await evaluate(`${auto}.click()`)
    await escape()
    await wait('Escape 只关闭选项并恢复入口焦点', `!${popup} && document.activeElement === ${stageOptions} && ${stage}.getClientRects().length`)
    await evaluate(`${select('[data-fs] button[aria-label="查看完整曲目信息"]')}.click()`)
    await wait('完整曲目信息不被视觉标题截断', `${popup}?.textContent.includes(${JSON.stringify(title)})`)
    await escape()
    await evaluate(`${select('[data-fs] [data-play]')}.click()`)
    await wait('实际媒体经过全屏真实频谱', `${renderer}?.dataset.stageRenderer === 'spectrum' && ${select('audio[src]')}?.currentTime > 0.15`)
    await evaluate(`${buttonText('[data-fs]', '对话')}.click()`)
    await wait('对话只显示当前句时间戳', `${stage}.dataset.lyricTheme === 'chat' && document.querySelectorAll('[data-fs] .stage-chat-stamp').length === 1`)
    await evaluate(`document.querySelector('[data-fs] .fl-line.on').dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))`)
    await wait('歌词键盘菜单包含单句复读', `${popup}?.textContent.includes('复读这一句')`)
    await evaluate(`${buttonText('.fs-stage-panel', '复读这一句')}.click()`)
    await wait('单句复读在进度条展示区间', `document.querySelectorAll('[data-fs] [data-mark="loop"]').length === 2`)
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await evaluate(`${next}.click()`)
    await wait('平台纯音乐自动采用静态观赏布局', `${stage}.classList.contains('fs-pure') && ${stage}.textContent.includes('纯音乐') && ${renderer}?.dataset.stageRenderer === 'static'`)
    await evaluate(`${next}.click()`)
    await wait('缺少歌词单独呈现', `!${stage}.classList.contains('fs-pure') && ${stage}.textContent.includes('暂无歌词')`)
    await evaluate(`${next}.click()`)
    await wait('加载失败独立提供重试', `${buttonText('[data-fs]', '重试歌词')}?.getClientRects().length`)
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
      const key = 'miraiMusic.preferences.v1'; const prefs = JSON.parse(localStorage[key]);
      prefs.settings.glassStyle = 'liquid'; localStorage[key] = JSON.stringify(prefs);
    }` })
    await send('Page.reload', { ignoreCache: true })
    await wait('恢复到液态玻璃窗口', `${openStage}?.getClientRects().length && !!document.querySelector('.liquid-win')`)
    await evaluate(`${openStage}.click()`)
    await wait('全屏重新进入', `${stageOptions}?.getClientRects().length`)
    await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 340, mobile: false, deviceScaleFactor: 1 })
    await evaluate(`${stageOptions}.click()`)
    await wait('窄窗舞台选项显示', `${popup}?.getClientRects().length`)
    assert.notEqual(await evaluate(`getComputedStyle(${popup}).backdropFilter`), frosted)
    const capture = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    await writeFile(resolve(profile, 'liquid-stage-options.png'), Buffer.from(capture.data, 'base64'))
    const viewport = await evaluate(`(() => {
      const rect = ${popup}.getBoundingClientRect(); const scroll = ${popup}.querySelector('.panel-scroll'); scroll.scrollTop = scroll.scrollHeight;
      return { height: innerHeight, width: innerWidth, bottom: rect.bottom, right: rect.right, top: scroll.scrollTop,
        end: scroll.querySelector('fieldset:last-child').getBoundingClientRect().bottom };
    })()`)
    assert.ok(viewport.bottom <= viewport.height + 1 && viewport.right <= viewport.width + 1 && viewport.top > 0 && viewport.end <= viewport.bottom + 1, JSON.stringify(viewport))
    console.log(`全屏集成通过。截图 ${resolve(profile, 'liquid-stage-options.png')}`)
  } finally {
    session = undefined
    await send('Browser.close').catch(() => undefined)
    await Promise.race([closed, delay(5000)])
  }
} finally {
  browser?.kill()
  await server?.close()
}
