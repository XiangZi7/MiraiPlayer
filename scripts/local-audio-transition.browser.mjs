import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'

// 将实际项目模块载入独立 Chromium，只有文件授权读取使用合成 PCM 夹具。
const file = new URL('../src/services/player/local-audio-transition.ts', import.meta.url)
const compiled = ts.transpileModule(await readFile(file, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
}).outputText
const moduleUrl = 'data:text/javascript;base64,' + Buffer.from(compiled).toString('base64')

// 使用 Chromium 实际的 OfflineAudioContext 验证每个采样与公开控制接口。
async function verify(moduleUrl) {
  const { createLocalAudioTransition } = await import(moduleUrl)
  const rate = 48000
  const lead = 256
  const left = 4097
  const initialOffset = 37
  const right = 3072
  // 断言保留上下文用于定位实际帧与命令状态。
  function assert(condition, description) {
    if (!condition) throw new Error(description)
  }

  // 每个曲目与声道有不同的波形，不连续、串轨或重新混声都会被检出。
  function sample(track, channel, frame) {
    const base = [4100, -16200, 18200, -7100][track * 2 + channel]
    return Math.round(base + 1200 * Math.sin((frame + 29 * track + 17 * channel) / 53)) / 32768
  }

  // 构造标准的整型 PCM WAV，并像授权媒体接口一样返回指定字节范围。
  function wav(key, frames, track = 0, channels = 2, sampleRate = rate) {
    const data = new Uint8Array(44 + frames * channels * 2)
    const view = new DataView(data.buffer)
    const ascii = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)))
    ascii(0, 'RIFF')
    view.setUint32(4, data.length - 8, true)
    ascii(8, 'WAVE')
    ascii(12, 'fmt ')
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, channels, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * channels * 2, true)
    view.setUint16(32, channels * 2, true)
    view.setUint16(34, 16, true)
    ascii(36, 'data')
    view.setUint32(40, data.length - 44, true)
    for (let i = 0; i < frames; i++)
      for (let c = 0; c < channels; c++)
        view.setInt16(44 + ((i * channels) + c) * 2, sample(track, c, i) * 32768, true)
    return {
      key,
      byteLength: data.length,
      async read(offset, length, signal) {
        signal.throwIfAborted()
        assert(length <= 256 * 1024, '读取范围超限')
        return data.slice(offset, offset + length)
      },
    }
  }

  // 样本接缝故意不在渲染块边界，验证逐样本的双声道数据与精确交接事件。
  async function compare(fade) {
    const handoffFrame = lead + left - fade
    const frames = handoffFrame + right + 32
    const context = new OfflineAudioContext(2, frames, rate)
    const output = context.createGain()
    const events = []
    output.connect(context.destination)
    const engine = createLocalAudioTransition(context, output, {
      handoff: value => events.push(['handoff', value]),
      ended: value => events.push(['ended', value]),
    })
    assert(await engine.prepareCurrent(wav('queue:7', left + initialOffset), initialOffset / rate) === 'ready', '首曲准备失败')
    assert(await engine.prepareNext(wav('queue:8', right, 1), fade / rate) === 'ready', '后继准备失败')
    assert(engine.play(), '未开始播放')
    const result = await context.startRendering()
    engine.snapshot()
    let maxError = 0
    for (let channel = 0; channel < 2; channel++) {
      const pcm = result.getChannelData(channel)
      for (let frame = 0; frame < frames; frame++) {
        const incoming = fade ? Math.max(0, Math.min(1, (frame - handoffFrame) / fade)) : Number(frame >= handoffFrame)
        const outgoingSample = frame >= lead && frame < lead + left
          ? sample(0, channel, initialOffset + frame - lead) * (1 - incoming) : 0
        const incomingSample = frame >= handoffFrame && frame < handoffFrame + right
          ? sample(1, channel, frame - handoffFrame) * incoming : 0
        maxError = Math.max(maxError, Math.abs(pcm[frame] - (outgoingSample + incomingSample)))
      }
    }
    const handoff = events.filter(([kind]) => kind === 'handoff')
    const ended = events.filter(([kind]) => kind === 'ended')
    assert(handoff.length === 1 && handoff[0][1].from === 'queue:7' && handoff[0][1].to === 'queue:8' && handoff[0][1].atFrame === handoffFrame && handoff[0][1].overlapFrames === fade, '交接事件重复或偏离计划帧')
    assert(ended.length === 1 && ended[0][1].key === 'queue:8' && ended[0][1].atFrame === handoffFrame + right, '旧尾音结束影响队列拥有者')
    assert(maxError <= (fade ? 2e-6 : 0), '波形误差超限 ' + maxError)
    engine.destroy()
    return { handoffFrame, fade, maxError }
  }

  // 在实际图暂停点定位和复播，已撤销的后继音轨保持静音。
  async function pauseAndSeek() {
    const context = new OfflineAudioContext(2, 13000, rate)
    const handoff = []
    const engine = createLocalAudioTransition(context, context.destination, { handoff: event => handoff.push(event) })
    const a = wav('active', 7000)
    await engine.prepareCurrent(a)
    await engine.prepareNext(wav('abandoned', 3000, 1), 600 / rate)
    assert(engine.play(), '暂停测试未开始')
    const interrupted = context.suspend(1024 / rate)
    const rendering = context.startRendering()
    await interrupted
    const capturedFrame = Math.round(context.currentTime * rate) - lead
    const paused = engine.pause()
    assert(paused.frame === capturedFrame && paused.key === 'active' && !paused.playing, '暂停进度和真实图位置不一致')
    assert(engine.snapshot().frame === capturedFrame, '暂停后的进度发生变化')
    const seeked = engine.seek(1703 / rate)
    assert(seeked.frame === 1703 && !seeked.playing, '暂停时定位不准确')
    assert(engine.play(), '定位后无法继续')
    const resumedAt = Math.round(context.currentTime * rate) + lead
    await context.resume()
    const rendered = await rendering
    engine.snapshot()
    assert(handoff.length === 0, '取消后仍然收到后继音轨交接')
    const pcm = rendered.getChannelData(0)
    assert(pcm[resumedAt] === sample(0, 0, 1703), '实际复播没有使用指定采样')
    assert(pcm[resumedAt - 1] === 0, '暂停期间生成了多余采样')
    engine.destroy()
    return { capturedFrame, resumedAt }
  }

  // 淡化开始就切换逻辑曲目，撤销尾音时从后继曲目的准确位置复播。
  async function pauseAfterHandoff() {
    const context = new OfflineAudioContext(2, 11500, rate)
    const output = context.createGain()
    output.gain.value = 0.5
    output.connect(context.destination)
    const announced = []
    const engine = createLocalAudioTransition(context, output, { handoff: event => announced.push(event) })
    await engine.prepareCurrent(wav('outgoing', 4097))
    const fade = 1472
    const handoffFrame = lead + 4097 - fade
    await engine.prepareNext(wav('incoming', 4097, 1), fade / rate)
    assert(engine.play(), '重叠中暂停测试未开始')
    const interrupted = context.suspend(3328 / rate)
    const rendering = context.startRendering()
    await interrupted
    assert(await engine.prepareNext(wav('third', 4097)) === 'busy', '淡化期间允许第三份解码文件')
    const paused = engine.pause()
    const pauseFrame = Math.round(context.currentTime * rate)
    const resumedAt = pauseFrame + lead
    assert(paused.key === 'incoming' && paused.frame === pauseFrame - handoffFrame, '淡化期间读点属于旧主曲目')
    assert(engine.play(), '后继音轨无法从暂停点继续')
    await context.resume()
    const rendered = await rendering
    engine.snapshot()
    const pcm = rendered.getChannelData(1)
    assert(pcm[resumedAt - 1] === 0, '已撤销的尾音仍往主图送样本')
    assert(pcm[resumedAt] === 0.5 * sample(1, 1, paused.frame), '后继曲目读点或主图增益丢失')
    assert(announced.length === 1 && announced[0].to === 'incoming', '暂停复播再次交接')
    engine.destroy()
    return { capturedFrame: paused.frame, resumedAt }
  }

  // 慢读取不能阻止新的选择，旧资源晚到也不能覆盖当前队列。
  async function cancellation() {
    const context = new OfflineAudioContext(2, 9000, rate)
    const handoff = []
    const engine = createLocalAudioTransition(context, context.destination, { handoff: event => handoff.push(event.to) })
    const accepted = wav('accepted', 3095, 1)
    await engine.prepareCurrent(wav('first', 4097))
    let release
    const readerStarted = Promise.withResolvers()
    const old = engine.prepareNext({ ...accepted, key: 'abandoned', read(offset, length, signal) {
      readerStarted.resolve()
      return new Promise(resolve => { release = () => resolve(accepted.read(offset, length, new AbortController().signal)) })
    } })
    await readerStarted.promise
    const latest = engine.prepareNext(accepted)
    assert(await old === 'cancelled' && await latest === 'ready', '取消未释放准备流程')
    release()
    assert(engine.play(), '新请求未进入可播放状态')
    await context.startRendering()
    engine.snapshot()
    assert(handoff.length === 1 && handoff[0] === 'accepted', '旧读取晚到后覆盖了最终请求')
    engine.destroy()
  }

  // 验证速率、通道与字节上限，过晚调度会返回明确结果而保留原音轨。
  async function bounds() {
    const context = new OfflineAudioContext(2, 5500, rate)
    const handoff = []
    const engine = createLocalAudioTransition(context, context.destination, { handoff: e => handoff.push(e) })
    assert(await engine.prepareCurrent(wav('wrong rate', 500, 0, 2, 44100)) === 'unsupported', '不符合图采样率的文件被接受')
    assert(await engine.prepareCurrent({ key: 'huge', byteLength: 80 * 1024 * 1024,
      read: async () => { throw new Error('超限时不应读取') },
    }) === 'unsupported', '未提前拒绝超限文件')
    assert(await engine.prepareCurrent(wav('first', 4097)) === 'ready', '边界测试未准备文件')
    assert(await engine.prepareNext(wav('first', 2000, 1)) === 'unsupported', '接受相同队列条目标识')
    assert(await engine.prepareNext(wav('too short', 900, 1), 950 / rate) === 'unsupported', '暂停时接受过长淡化')
    assert(await engine.prepareNext(wav('mono', 900, 1, 1)) === 'unsupported', '通道不相容时发生混声')
    assert(engine.play(), '边界测试未启动实际播放')
    const suspended = context.suspend(4224 / rate)
    const rendering = context.startRendering()
    await suspended
    assert(await engine.prepareNext(wav('late', 900, 1)) === 'late', '已错过交接时间却返回可无缝衔接')
    assert(engine.snapshot().key === 'first' && engine.snapshot().playing, '迟到准备影响当前曲目')
    await context.resume()
    await rendering
    engine.snapshot()
    assert(handoff.length === 0, '迟到解码仍触发交接')
    engine.destroy()
  }

  const result = { gapless: await compare(0), crossfade: await compare(971), pause: await pauseAndSeek(), pauseDuringFade: await pauseAfterHandoff() }
  await cancellation()
  await bounds()
  return result
}

const profile = await mkdtemp(join(tmpdir(), 'mirai-local-transition-browser-'))
const browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--remote-debugging-pipe',
  '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
const closed = once(browser, 'close')
const pending = new Map()
let id = 0
let tail = ''
browser.stdio[4].setEncoding('utf8').on('data', data => {
  const messages = (tail + data).split('\0')
  tail = messages.pop()
  for (const message of messages) {
    const packet = JSON.parse(message)
    const entry = pending.get(packet.id)
    if (!entry) continue
    clearTimeout(entry.timer)
    pending.delete(packet.id)
    if (packet.error) entry.reject(new Error(packet.error.message))
    else entry.resolve(packet.result)
  }
})

// 在独占浏览器中执行测试，等待真实渲染结束并返回公开验证数据。
function send(method, params = {}, sessionId) {
  const next = ++id
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(method + ' 超时')), 15000)
    pending.set(next, { resolve, reject, timer })
    browser.stdio[3].write(JSON.stringify({ id: next, method, params, sessionId }) + '\0')
  })
}

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const result = await send('Runtime.evaluate', {
    expression: '(' + verify.toString() + ')(' + JSON.stringify(moduleUrl) + ')', awaitPromise: true, returnByValue: true,
  }, sessionId)
  assert.equal(result.exceptionDetails, undefined, result.exceptionDetails?.exception?.description)
  console.log(JSON.stringify(result.result.value))
  console.log('通过 Chromium 本机 PCM 无缝、交叉淡化、暂停、定位、取消与边界测试。')
} finally {
  browser.kill()
  await closed
}
