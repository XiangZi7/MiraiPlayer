import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

const pagePath = '/__waveform-test.html'
const html = `<!doctype html><meta charset="utf-8"><div id="app" style="width:720px"></div>
<script type="module">
  import { createApp, h, reactive } from 'vue'
  import FullscreenWaveform from '/src/components/player/FullscreenWaveform.vue'
  import { toBrowserAudioTrack } from '/src/services/player/local-audio.ts'
  const duration = 4
  const rate = 8000
  const size = duration * rate * 2
  const buffer = new ArrayBuffer(44 + size)
  const bytes = new Uint8Array(buffer)
  const header = new DataView(buffer)
  const encoder = new TextEncoder()
  bytes.set(encoder.encode('RIFF'), 0)
  header.setUint32(4, size + 36, true)
  bytes.set(encoder.encode('WAVEfmt '), 8)
  header.setUint32(16, 16, true)
  header.setUint16(20, 1, true)
  header.setUint16(22, 1, true)
  header.setUint32(24, rate, true)
  header.setUint32(28, rate * 2, true)
  header.setUint16(32, 2, true)
  header.setUint16(34, 16, true)
  bytes.set(encoder.encode('data'), 36)
  header.setUint32(40, size, true)
  for (let i = 0; i < rate * duration; i++) {
    const amplitude = i < rate ? 0 : i < rate * 2 ? 8000 : 18000
    header.setInt16(44 + i * 2, amplitude * Math.sin(i / 4), true)
  }
  window.validTrack = () => toBrowserAudioTrack(new File([bytes], 'wave.wav', {type:'audio/wav'})).localAudio
  window.invalidTrack = toBrowserAudioTrack(new File(['invalid'], 'broken.wav', {type:'audio/wav'})).localAudio
  const state = window.waveformFixture = reactive({ source: window.validTrack(), now: 0, range: null, unavailable: 0, visible: true })
  createApp(() => state.visible ? h(FullscreenWaveform, {
    source: state.source,
    duration,
    currentTime: state.now,
    rangeStart: state.range?.[0] ?? null,
    rangeEnd: state.range?.[1] ?? null,
    onSeek: (time) => { state.now = time },
    onSelectRange: (start,end) => { state.range = [start,end] },
    onUnavailable: () => { state.unavailable++ },
  }) : null).mount('#app')
</script>`

const server = await createServer({
  configLoader: 'runner',
  cacheDir: '.tmp/fullscreen-waveform-vite',
  server: { host: '127.0.0.1', port: 0, hmr: false },
  plugins: [
    {
      name: 'fullscreen-waveform-fixture',
      configureServer(vite) {
        vite.middlewares.use(pagePath, (_request, response) => {
          void vite.transformIndexHtml(pagePath, html).then(
            page => {
              response
                .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
                .end(page)
            },
            error => response.writeHead(500).end(String(error))
          )
        })
      },
    },
  ],
})

let browser
let terminated
let targetSession
const callbacks = new Map()
let sequence = 0
let fragment = ''

// 用独立的浏览器调试管道执行操作，并为断连或失败提供明确超时。
function send(method, params = {}, sessionId = targetSession) {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => {
      callbacks.delete(id)
      reject(new Error(method + ' 超时'))
    }, 30000).unref()
    callbacks.set(id, ({ result, error }) => {
      clearTimeout(timer)
      callbacks.delete(id)
      if (error) reject(new Error(error.message))
      else resolve(result)
    })
    browser.stdio[3].write(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }) + '\0'
    )
  })
}

// 读取真实 DOM 或派发 WaveSurfer 插件的输入，并传播浏览器异常。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  if (exceptionDetails)
    throw new Error(
      exceptionDetails.exception?.description || exceptionDetails.text
    )
  return result.value
}

// 等待异步解码、重绘或更新受控选区。
async function wait(expression, reason) {
  for (const deadline = Date.now() + 12000; ;) {
    if (await evaluate(expression)) return
    assert.ok(Date.now() < deadline, reason)
    await delay(50)
  }
}

// 调用同一坐标上的浏览器鼠标输入，驱动真实的绘图和拖拽处理。
async function mouse(type, x, y) {
  await send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button: type === 'mouseMoved' ? 'none' : 'left',
    buttons: type === 'mouseReleased' ? 0 : 1,
    clickCount: type === 'mouseMoved' ? 0 : 1,
  })
}

const phase = `document.querySelector('[data-stage-waveform]')?.dataset.stageWaveform`
const shadow = `document.querySelector('[data-stage-waveform] > div')?.firstElementChild?.shadowRoot`
try {
  await server.listen(0)
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port
  const response = await fetch(origin + pagePath, {
    signal: AbortSignal.timeout(15000),
  })
  assert.equal(response.status, 200, await response.text())
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/fullscreen-waveform-edge-'))
  browser = spawn(
    process.env.MIRAI_TEST_BROWSER ||
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    [
      '--headless=new',
      '--no-first-run',
      '--disable-gpu',
      '--disable-background-networking',
      '--disable-features=SpareRendererForSitePerProcess',
      '--remote-debugging-pipe',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
  )
  terminated = once(browser, 'close').catch(() => {})
  await once(browser, 'spawn')
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (fragment + chunk).split('\0')
    fragment = packets.pop()
    for (const packet of packets) {
      const event = JSON.parse(packet)
      callbacks.get(event.id)?.(event)
    }
  })
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  targetSession = (
    await send('Target.attachToTarget', { targetId, flatten: true })
  ).sessionId
  await send('Page.navigate', { url: origin + pagePath })
  await wait(`${phase} === 'ready'`, '本机 WAV 未成功离线解码')
  await wait(
    `!!(${shadow})?.querySelector('canvas')`,
    '真实 WaveSurfer 没有绘制画布'
  )
  const actual = await evaluate(`(() => {
    const root = ${shadow}
    const canvas = root.querySelector('canvas')
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    const count = pixels.filter((value, index) => index % 4 === 3 && value > 0).length
    const { left, top, width } = root.querySelector('[part="wrapper"]').getBoundingClientRect()
    return { left, width, y: top + 14, count }
  })()`)
  assert.ok(actual.count > 100, '真实音频波形应存在振幅像素')
  const xAt = percent => Math.round(actual.left + actual.width * percent)
  await mouse('mousePressed', xAt(0.6), actual.y)
  await mouse('mouseReleased', xAt(0.6), actual.y)
  await wait(
    'Math.abs(waveformFixture.now - 2.4) < .08',
    '波形点击未向主播放器发送定位'
  )
  await mouse('mousePressed', xAt(0.25), actual.y)
  await mouse('mouseMoved', xAt(0.3), actual.y)
  await mouse('mouseMoved', xAt(0.65), actual.y)
  await mouse('mouseReleased', xAt(0.65), actual.y)
  await wait(
    'waveformFixture.range?.[0] >= .85 && waveformFixture.range?.[1] >= 2.5',
    'Regions 未提交 A–B 选区'
  )
  await evaluate('waveformFixture.range = [.5,1.5]')
  await wait(
    `(${shadow})?.querySelectorAll('[part~="region"]').length === 1`,
    '受控选区渲染重复'
  )
  await evaluate(`(() => {
    const realFetch = window.fetch
    window.fetch = (input, options) => {
      if (!String(input).startsWith('blob:')) return realFetch(input, options)
      window.fetch = realFetch
      return new Promise((_resolve, reject) => {
        window.failOldWaveform = () => reject(new Error('模拟跳过取消的旧读取失败'))
      })
    }
    waveformFixture.source = invalidTrack
  })()`)
  await wait('!!window.failOldWaveform', '旧曲目未进入读取')
  await evaluate('waveformFixture.source = validTrack()')
  await wait(`${phase} === 'ready'`, '切歌后没有恢复最近曲目的波形')
  await evaluate('window.failOldWaveform()')
  assert.equal(await evaluate('waveformFixture.unavailable'), 0)
  await evaluate('waveformFixture.source = invalidTrack')
  await wait(`${phase} === 'unavailable'`, '损坏文件未回退普通时间轴')
  assert.equal(await evaluate('waveformFixture.unavailable'), 1)
  await evaluate('waveformFixture.visible = false')
  await wait(`!(${phase})`, '关闭波形后组件仍在页面中')
  console.log(
    '通过本机 WAV 真实波形绘制、点击定位、拖动选区、快速切歌、失败及关闭回退'
  )
} finally {
  if (browser?.pid && browser.exitCode === null) {
    void send('Browser.close', {}, null).catch(() => {})
    await Promise.race([terminated, delay(3000, undefined, { ref: false })])
    if (browser.exitCode === null) browser.kill()
    await terminated
  }
  await server.close()
}
