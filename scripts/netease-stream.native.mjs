import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { buildNativeFixture, createNativeFixture, withNativeFixture } from './native-webview-fixture.mjs'

// node scripts/netease-stream.native.mjs 以独立应用标识和本机限速服务验证真实协议与 Web Audio。
const fixture = await createNativeFixture('netease-stream')
const prefix = 'MiraiStreamTest:'
const seconds = 75
const rate = 96_000
const bitrateKbps = rate * 4 * 8 / 1000
const media = testSignal()
const requests = []
let interruption
let outage
let cancellationStarted = false
let cancellationClosed = false
let serviceFailure

// 生成双声道 PCM16 测试波形，以便比较 1 kHz 均衡器衰减前后的真实频谱。
function testSignal() {
  const size = seconds * rate * 4
  const wav = Buffer.alloc(size + 44)
  wav.write('RIFF')
  wav.writeUInt32LE(size + 36, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 4, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(size, 40)
  const cycle = Buffer.alloc(rate / 1000 * 4)
  for (let i = 0; i < cycle.length; i += 4) {
    const value = Math.round(9000 * Math.sin(2 * Math.PI * i / cycle.length))
    cycle.writeInt16LE(value, i)
    cycle.writeInt16LE(value, i + 2)
  }
  wav.fill(cycle, 44)
  return wav
}

// 保留外部设置的全部参数，仅在隔离的 WebView2 合并播放器和自动化安全选项。
function browserArguments(previous = '') {
  const disabled = new Set([
    'msWebOOUI', 'msPdfOOUI', 'msSmartScreenProtection', 'HardwareMediaKeyHandling',
    'AutofillAiWalletPrivatePasses', 'AutofillAmbientAutofill',
  ])
  const rest = previous.replace(/(^|\s)--disable-features=(?:"([^"]*)"|'([^']*)'|(\S+))/g,
    (_, space, doubleQuoted, singleQuoted, bare) => {
      for (const value of (doubleQuoted ?? singleQuoted ?? bare).split(',')) {
        if (value.trim()) disabled.add(value.trim())
      }
      return space
    })
  return [rest.trim(), '--disable-features=' + [...disabled].join(',')].filter(Boolean).join(' ')
}

// 只接受原生媒体读取，模拟断链、播放中停传 4.2 秒和直到取消都不返回正文。
async function serveAudio(request, response) {
  assert.ok(request.method === 'GET' && ['/signal.wav', '/seek.wav', '/cancel.wav'].includes(request.url))
  assert.ok(!request.headers.origin && !request.headers.authorization && !request.headers.cookie)
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '')
  assert.ok(range, 'Rust 未请求单段 Range')
  const start = Number(range[1])
  const end = range[2] ? Math.min(Number(range[2]), media.length - 1) : media.length - 1
  if (start > end) return response.writeHead(416, { 'Content-Range': 'bytes */' + media.length }).end()
  response.writeHead(206, {
    'Accept-Ranges': 'bytes', 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store',
    'Content-Length': end - start + 1, 'Content-Range': 'bytes ' + start + '-' + end + '/' + media.length,
    ETag: '"test-signal-v1"',
  })
  if (request.url === '/cancel.wav') {
    cancellationStarted = true
    response.on('close', () => { cancellationClosed = true })
    response.flushHeaders()
    return
  }
  if (request.url === '/seek.wav' && !start) {
    // 只够通过首包校验，随后让旧读点卡在上游等待，验证新读点无需排队。
    response.write(media.subarray(0, 8192))
    return
  }
  if (request.url === '/signal.wav') requests.push({ start, time: Date.now() })
  const chunk = 96 * 1024
  if (!interruption && end - start + 1 > chunk) {
    interruption = { start, next: start + chunk, index: requests.length }
    response.write(media.subarray(start, interruption.next))
    await delay(125)
    response.destroy()
    return
  }
  for (let offset = start; offset <= end && !response.destroyed; offset += chunk) {
    if (!outage && offset >= 4 * 1024 * 1024) {
      const began = Date.now()
      outage = { began, end: began + 4200, offset }
    }
    if (outage && Date.now() < outage.end) {
      await delay(outage.end - Date.now())
      if (response.destroyed) return
    }
    const stop = Math.min(end + 1, offset + chunk)
    response.write(media.subarray(offset, stop))
    if (stop <= end) await delay(90)
  }
  if (!response.destroyed) response.end()
}

// 在真实主窗口中只通过票据访问数据，检查跨域读取、起播、均衡器、暂停、定位和撤销。
async function runPage({ origin, prefix, bytes, seconds, bitrateKbps }) {
  const bridge = window.__TAURI_INTERNALS__
  if (bridge?.metadata?.currentWindow?.label !== 'main') return
  // 通过隔离窗口标题回报检查阶段，测试地址和票据不写入标题。
  const status = value => bridge.invoke('plugin:window|set_title', { label: 'main', value: prefix + value })
  // 在页面中将失败条件转成固定错误标识。
  const check = (condition, reason) => { if (!condition) throw new Error(reason) }
  // 让出事件循环，等待媒体时钟或原生传输更新。
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  // 仅将本次回环服务地址交给原生层签发播放票据。
  const open = path => bridge.invoke('open_netease_stream', { url: origin + path, bitrateKbps })
  // 主动撤销票据，释放读取任务。
  const close = ticket => bridge.invoke('close_netease_stream', { ticket })
  // 使用与播放器相同的 Tauri 媒体协议。
  const address = ticket => bridge.convertFileSrc(ticket, 'mirai-audio-stream')
  // 按单段范围探测 WebView 接收的响应。
  const part = (url, range) => fetch(url, { headers: { Range: 'bytes=' + range } })
  const audio = document.querySelector('audio')
  // 等待真实媒体时钟或频谱发生变化，解码出错时直接显示失败阶段。
  async function until(ready, reason) {
    const deadline = performance.now() + 18_000
    while (!ready()) {
      check(!audio.error, 'media-' + audio.error?.code)
      check(performance.now() < deadline, reason)
      await sleep(50)
    }
  }
  let phase = 'open'
  try {
    const ticket = await open('/signal.wav')
    check(ticket, 'no-ticket')
    const url = address(ticket)
    phase = 'range'
    const first = await part(url, '0-4095')
    check(first.status === 206 && first.headers.get('Content-Range') === 'bytes 0-4095/' + bytes, 'wrong-header')
    const header = new Uint8Array(await first.arrayBuffer())
    check(header.length === 4096 && String.fromCharCode(...header.slice(0, 4)) === 'RIFF', 'wrong-bytes')
    const beyond = await part(url, bytes + '-')
    check(beyond.status === 416 && beyond.headers.get('Content-Range') === 'bytes */' + bytes, 'past-end')

    // 暂不让媒体元素发出下一条请求，检查服务端能否在这段空档主动预取并恢复断点。
    await sleep(1500)
    const playAt = Date.now()
    phase = 'play'
    const context = new AudioContext()
    const equalizer = context.createBiquadFilter()
    equalizer.type = 'peaking'
    equalizer.frequency.value = 1000
    const spectrum = context.createAnalyser()
    spectrum.smoothingTimeConstant = 0
    const mute = context.createGain()
    mute.gain.value = 0
    context.createMediaElementSource(audio).connect(equalizer).connect(spectrum).connect(mute).connect(context.destination)
    const bins = new Float32Array(spectrum.frequencyBinCount)
    // 读取滤波器之后、静音节点之前的频谱峰值，避免把全静音误认为均衡成功。
    function peak() {
      spectrum.getFloatFrequencyData(bins)
      return Math.max(...bins)
    }
    audio.crossOrigin = 'anonymous'
    audio.src = url
    await context.resume()
    await audio.play()
    let waits = 0
    // 起播后的等待才计为卡顿，排除首次解码和用户主动拖动进度。
    const onWait = () => { waits++ }
    audio.addEventListener('waiting', onWait)
    const live = context.createAnalyser()
    live.smoothingTimeConstant = 0
    const captured = audio.captureStream()
    context.createMediaStreamSource(captured).connect(live)
    // 与现有底栏频谱一样，从媒体元素实际捕获的声音验证信号。
    function livePeak() {
      live.getFloatFrequencyData(bins)
      return Math.max(...bins)
    }
    await until(() => audio.currentTime > 2 && peak() > -30 && livePeak() > -30, 'no-audio')
    check(Math.abs(audio.duration - seconds) < 0.1, 'duration')
    phase = 'eq'
    const normal = peak()
    equalizer.gain.value = -18
    await until(() => Math.abs(normal - peak() - 18) < 2, 'no-filter-effect')
    equalizer.gain.value = 0
    await until(() => Math.abs(normal - peak()) < 2, 'no-filter-recovery')

    phase = 'rebuffer'
    // 实际播过约 11 秒处的断点，避免仅靠首段已缓冲的波形通过测试。
    await until(() => audio.currentTime > 14 && livePeak() > -30 && peak() > -30, 'did-not-survive-outage')
    audio.removeEventListener('waiting', onWait)
    check(!waits, 'unexpected-waiting-' + waits)
    phase = 'seek'
    audio.pause()
    const paused = audio.currentTime
    await sleep(250)
    check(audio.paused && Math.abs(audio.currentTime - paused) < 0.05, 'did-not-pause')
    const target = seconds * 0.8
    const seekAt = Date.now()
    audio.currentTime = target
    await audio.play()
    await until(() => !audio.seeking && audio.currentTime > target + 0.25 && peak() > -30, 'no-resume')
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    await context.close()
    await close(ticket)
    check((await part(url, '0-4095')).status === 404, 'old-ticket')

    phase = 'seek-race'
    const moving = await open('/seek.wav')
    const ranged = address(moving)
    check((await part(ranged, '0-4095')).ok, 'no-first-frame')
    const old = part(ranged, '0-').then(response => response.ok, () => false)
    await sleep(150)
    const began = performance.now()
    const next = await part(ranged, '23040000-')
    check(next.status === 206 && next.headers.get('Content-Range').startsWith('bytes 23040000-'), 'wrong-seek')
    check(performance.now() - began < 2400 && !(await old), 'stale-seek-blocked')
    await close(moving)

    phase = 'cancel'
    const pending = await open('/cancel.wav')
    check(pending, 'no-ticket')
    const blocked = part(address(pending), '0-4095').then(response => response.ok, () => false)
    await sleep(650)
    await close(pending)
    check(!(await blocked), 'cancelled-read-succeeded')
    check((await part(address(pending), '0-4095')).status === 404, 'ticket-still-valid')
    await status('ok:' + [playAt, seekAt].join(','))
  } catch (error) {
    await status('error:' + phase + ':' + (error instanceof Error ? error.message : 'ipc-rejected'))
  }
}

const server = createServer((request, response) => {
  serveAudio(request, response).catch(error => {
    serviceFailure ??= error
    response.destroy()
  })
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const previous = process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
try {
  const options = JSON.stringify({ prefix, origin, bytes: media.length, seconds, bitrateKbps })
  const page = '<!doctype html><meta charset="utf-8"><title>传输测试</title><audio></audio><script>(' +
    runPage + ')(' + options + ')</script>'
  await buildNativeFixture(fixture, page, ['core:window:allow-set-title'], { VITE_APP_BASE_API: origin })
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = browserArguments(previous)
  await withNativeFixture(fixture, prefix, async wait => {
    const times = await wait('ok:', 45_000).catch(error => { throw serviceFailure ?? error })
    if (serviceFailure) throw serviceFailure
    const [playAt, seekAt] = times.split(',').map(Number)
    assert.ok(interruption && requests.slice(interruption.index).some(({ start, time }) =>
      start > interruption.start && start <= interruption.next && time < playAt), '预取未在起播前按已接收偏移续传')
    assert.ok(outage && outage.began > playAt && outage.end < seekAt, '停传未发生在连续播放期间')
    assert.ok(requests.some(({ start, time }) => time >= outage.began && time < seekAt &&
      start === outage.offset), '停传后未按已收到的精确字节位置重连')
    assert.ok(requests.some(({ start, time }) => time >= seekAt && Math.abs(start / media.length - 0.8) < 0.1),
      '跨段定位未发起新的远端 Range 请求')
    await delay(300)
    assert.ok(cancellationStarted && cancellationClosed, '撤销后仍未释放挂起的上游连接')
  })
  console.log('Windows WebView2 通过 3072 kbps 测试，停传 4.2 秒无缓冲中断，已验证断点续传、EQ、实时频谱、暂停定位和中途取消。')
} finally {
  if (previous === undefined) delete process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  else process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = previous
  server.close()
  server.closeAllConnections()
}
