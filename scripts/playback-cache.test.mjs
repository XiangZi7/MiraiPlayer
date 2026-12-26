import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import ts from 'typescript'

const mockName = '__miraiPlaybackCacheFixture'
const backend = 'https://test-backend.example/api/v1'
const signedUrl = 'https://static.example/track.mp3?signature=temporary'
const cachedUrl = 'http://mirai-audio-cache.localhost/fixture-ticket'
const streamUrl = 'http://mirai-audio-stream.localhost/stream-1'
const track = { platform: 'netease', id: '123', sourceUrl: 'https://music.163.com/song?id=123' }

// 用可控的 IPC、网络与媒体替身运行实际的播放器服务，避免借助开发服务器或真实账户。
async function loadCatalogAudio() {
  const fixtureModules = {
    '@tauri-apps/api/core': ['convertFileSrc', 'invoke', 'isTauri'],
    '@/api': ['getCatalogAudioUrl', 'getCatalogPlayback'],
    '@/constants/music': ['isLinkedMusicPlatform', 'playbackQualityOptions'],
    '@/services/notification': ['notify'],
    '@/services/player/audio-output': ['routeAudioOutput'],
    '@/services/player/catalog': ['catalogKey'],
    '@/services/player/equalizer': ['createEqualizer', 'normalizeEqualizerConfig'],
    '@/services/player/local-audio': ['localAudioKey', 'openLocalAudio', 'openLocalPcm'],
    '@/services/player/local-audio-transition': ['createLocalAudioTransition'],
    '@/services/player/spectrum': ['createSpectrum'],
    '@/services/player/tuneweave-session': ['getTuneWeavePlayback'],
    '@/utils/http': ['apiBaseUrl'],
  }
  const file = new URL('../src/services/player/catalog-audio.ts', import.meta.url)
  let { outputText } = ts.transpileModule(await readFile(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  })
  for (const [dependency, names] of Object.entries(fixtureModules)) {
    const exports = names.map(name => {
      if (name === 'apiBaseUrl') return `export const apiBaseUrl = ${JSON.stringify(backend)}`
      return `export const ${name} = (...args) => globalThis.${mockName}.${name}(...args)`
    })
    const dataUrl = 'data:text/javascript;base64,' + Buffer.from(exports.join('\n')).toString('base64')
    outputText = outputText.replace(`'${dependency}'`, `'${dataUrl}'`)
  }
  return import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'))
}

// 媒体元素替身按真实事件顺序报告元数据和播放，允许测试指定启动或中途失败。
class MockAudio extends EventTarget {
  url = ''
  currentTime = 0
  duration = NaN
  readyState = 0
  paused = true
  volume = 1
  muted = false
  error = null
  crossOrigin = null

  // 切换地址时模拟浏览器清理旧媒体及错误状态。
  set src(url) {
    this.url = url
    this.error = null
    this.currentTime = 0
    this.readyState = 0
  }

  // 向播放器公开当前媒体地址。
  get src() { return this.url }

  // 把媒体启动交给测试控制，成功后以正常顺序发出事件。
  async play() {
    const fixture = globalThis[mockName]
    fixture.calls.push(['media', this.url, this.crossOrigin])
    await fixture.playMedia(this)
    this.readyState = 4
    this.duration = 180
    this.paused = false
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('playing'))
  }

  // 模拟暂停事件并保留当前媒体位置。
  pause() {
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }

  // 模拟播放器撤下 CORS 模式或清空媒体。
  removeAttribute(name) {
    if (name === 'crossorigin') this.crossOrigin = null
    if (name === 'src') this.src = ''
  }

  // 测试只记录换源及取消，浏览器原生的后续工作无需模拟。
  load() {}

  // 布局销毁时不会再访问该元素。
  remove() {}
}

// 为每个用例创建独立的浏览器和桌面缓存替身，记录关键调用顺序。
function setup() {
  const fixture = {
    native: true,
    result: { status: 'full', url: signedUrl, quality: 'lossless', bitrateKbps: 900, accountPlayback: false },
    calls: [],
    audio: null,
    createEqualizer: () => ({
      prepare() {}, setConfig() {}, setReplayGain() {}, cancel() {}, destroy() {}, releasePcm() {},
      setSourceSupported: supported => fixture.calls.push(['equalizer', supported]),
    }),
    normalizeEqualizerConfig: config => config,
    notify: (...args) => fixture.calls.push(['notify', ...args]),
    routeAudioOutput: async () => {},
    playbackQualityOptions: () => [{ value: 'auto' }, { value: 'lossless' }],
    isLinkedMusicPlatform: platform => ['netease', 'kugou', 'kuwo'].includes(platform),
    catalogKey: source => `${source.platform}:${source.id}`,
    localAudioKey: source => `local:${source.localId}`,
    openLocalAudio: async () => { throw new Error('目录音频测试不应打开本机文件。') },
    openLocalPcm: async () => { throw new Error('目录音频测试不应预读 PCM。') },
    createLocalAudioTransition: () => { throw new Error('目录音频测试不应使用 PCM 引擎。') },
    isTauri: () => fixture.native,
    getTuneWeavePlayback: async () => undefined,
    getCatalogPlayback: async (platform, id, _signal, quality) => {
      fixture.calls.push(['permission', platform, id, quality])
      return fixture.result
    },
    getCatalogAudioUrl: (platform, id, quality) => `${backend}/${platform}/tracks/${id}/audio${quality ? `?quality=${quality}` : ''}`,
    // 原生流与文件缓存使用不同的参数，便于确认授权信息不会透传给缓存。
    invoke: async (command, args) => {
      fixture.calls.push([command, args.input ?? args])
      if (command === 'open_netease_stream') return fixture.streamTicket ?? null
      return command === 'find_playback_cache' ? fixture.ticket : null
    },
    convertFileSrc: (ticket, protocol) => `http://${protocol}.localhost/${ticket}`,
    playMedia: async () => {},
    root: {
      querySelector: () => null,
      ownerDocument: { createElement: () => (fixture.audio = new MockAudio()) },
      append() {},
    },
    events: {
      loading: loading => fixture.calls.push(['loading', loading]),
      time: time => fixture.calls.push(['time', time]),
      status: status => fixture.calls.push(['status', status]),
      playing: playing => fixture.calls.push(['playing', playing]),
      ended: () => fixture.calls.push(['ended']),
    },
  }
  globalThis[mockName] = fixture
  return fixture
}

// 提取权限、媒体与缓存调用，排除播放事件及 EQ 状态回调。
function sourceCalls(fixture) {
  return fixture.calls.filter(([name]) => name === 'media' || name === 'permission' || name.includes('_playback_'))
}

test('首次点播先成功在线播放再写缓存，命中时仍检查权限并保留 EQ', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  const mediaStarted = Promise.withResolvers()
  const mediaReady = Promise.withResolvers()
  fixture.playMedia = () => {
    mediaStarted.resolve()
    return mediaReady.promise
  }
  const service = createCatalogAudio(fixture.root, fixture.events)
  const expectedInput = { apiBaseUrl: backend, platform: 'netease', id: '123', quality: 'lossless', actualQuality: 'lossless', bitrateKbps: 900 }
  const playback = service.play(track, 'lossless')
  await mediaStarted.promise
  assert.deepEqual(sourceCalls(fixture), [
    ['permission', 'netease', '123', 'lossless'],
    ['find_playback_cache', expectedInput],
    ['media', `${backend}/netease/tracks/123/audio?quality=lossless`, 'anonymous'],
  ])
  mediaReady.resolve()
  await playback
  assert.deepEqual(sourceCalls(fixture).at(-1), ['cache_playback_audio', expectedInput])

  service.destroy()
  fixture.calls.length = 0
  fixture.ticket = 'fixture-ticket'
  const restarted = createCatalogAudio(fixture.root, fixture.events)
  await restarted.play(track, 'lossless')
  assert.deepEqual(sourceCalls(fixture), [
    ['permission', 'netease', '123', 'lossless'],
    ['find_playback_cache', expectedInput],
    ['media', cachedUrl, 'anonymous'],
  ])
  assert.ok(fixture.calls.some(([name, value]) => name === 'equalizer' && value === true))
  restarted.destroy()
})

test('浏览器、试听、未知状态和无法确认公开版本的账号音源跳过音频缓存', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  for (const mode of ['browser', 'preview', 'unknown', 'account-no-quality', 'account-no-bitrate', 'tuneweave', 'unavailable']) {
    const fixture = setup()
    const service = createCatalogAudio(fixture.root, fixture.events)
    const nativeTrack = { ...track, platform: 'kuwo' }
    fixture.native = mode !== 'browser'
    fixture.result.accountPlayback = mode.startsWith('account-')
    if (mode === 'account-no-quality') fixture.result.quality = undefined
    if (mode === 'account-no-bitrate') fixture.result.bitrateKbps = 0
    if (['preview', 'unknown', 'unavailable'].includes(mode)) fixture.result.status = mode
    if (mode === 'tuneweave') fixture.getTuneWeavePlayback = async () => fixture.result
    fixture.ticket = 'fixture-ticket'
    await service.play(mode === 'tuneweave' ? nativeTrack : track, 'lossless')
    assert.equal(sourceCalls(fixture).some(([name]) => name.includes('_playback_')), false, mode)
    assert.equal(fixture.audio.src, (mode.startsWith('account-') || mode === 'tuneweave')
      ? signedUrl
      : mode === 'unavailable' ? '' : `${backend}/netease/tracks/123/audio?quality=lossless`, mode)
    service.destroy()
  }
})

test('网易云登录点播可命中相同版本的公开缓存，缺少缓存时照常播放账号音源', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  fixture.result.accountPlayback = true
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track, 'lossless')
  const calls = sourceCalls(fixture)
  assert.deepEqual(calls.map(([name]) => name), ['permission', 'find_playback_cache', 'media', 'cache_playback_audio'])
  assert.deepEqual(calls[2], ['media', signedUrl, 'anonymous'])
  assert.deepEqual(calls[3][1], {
    apiBaseUrl: backend, platform: 'netease', id: '123', quality: 'lossless', actualQuality: 'lossless', bitrateKbps: 900,
  })

  service.reset()
  fixture.calls.length = 0
  fixture.ticket = 'fixture-ticket'
  await service.play(track, 'lossless')
  assert.deepEqual(sourceCalls(fixture).map(([name]) => name), ['permission', 'find_playback_cache', 'media'])
  assert.equal(fixture.audio.src, cachedUrl)
  assert.ok(!fixture.calls.some(([name]) => name === 'open_netease_stream'))
  service.destroy()
})

// 生成已授权的桌面播放环境，默认可获得原生流票据。
function setupStream() {
  const fixture = setup()
  fixture.result.accountPlayback = true
  fixture.streamTicket = 'stream-1'
  return fixture
}

// 保留传输、权限、媒体和缓存相关动作，核对操作先后次序。
function transportCalls(fixture) {
  return fixture.calls.filter(([name]) =>
    ['permission', 'media', 'open_netease_stream', 'close_netease_stream', 'find_playback_cache', 'cache_playback_audio'].includes(name)
  )
}

test('桌面网易云先查公开缓存，原生流保留 EQ、频谱和暂停读点，不再并行下载缓存', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setupStream()
  fixture.root.querySelector = () => ({})
  fixture.createSpectrum = (_canvas, audio) => ({
    reset() {}, resume() {}, stop() {}, setPcmAnalyser() {}, destroy() {},
    update: () => fixture.calls.push(['spectrum', audio.src]),
  })
  const service = createCatalogAudio(fixture.root, fixture.events)
  const original = fixture.audio
  await service.play(track, 'lossless')
  assert.deepEqual(transportCalls(fixture), [
    ['permission', 'netease', '123', 'lossless'],
    ['find_playback_cache', { apiBaseUrl: backend, platform: 'netease', id: '123', quality: 'lossless', actualQuality: 'lossless', bitrateKbps: 900 }],
    ['open_netease_stream', { url: signedUrl, bitrateKbps: 900 }],
    ['media', streamUrl, 'anonymous'],
  ])
  assert.equal(fixture.audio, original)
  assert.ok(fixture.calls.some(([name, value]) => name === 'equalizer' && value === true))
  assert.ok(fixture.calls.some(([name, value]) => name === 'spectrum' && value === streamUrl))
  fixture.calls.length = 0
  service.seek(73.5)
  service.pause()
  await service.play(track, 'lossless')
  assert.equal(service.position(), 73.5)
  service.destroy()
  assert.deepEqual(transportCalls(fixture), [
    ['media', streamUrl, 'anonymous'],
    ['close_netease_stream', { ticket: 'stream-1' }],
  ])
})

test('原生流只在桌面网易云非试听账号音源生效，未确认整曲时不操作文件缓存', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  for (const mode of ['browser', 'preview', 'unknown', 'anonymous', 'unavailable']) {
    const fixture = setupStream()
    fixture.native = mode !== 'browser'
    fixture.result.accountPlayback = mode !== 'anonymous'
    if (['preview', 'unknown', 'unavailable'].includes(mode)) fixture.result.status = mode
    if (mode === 'unknown') fixture.result.bitrateKbps = null
    const service = createCatalogAudio(fixture.root, fixture.events)
    await service.play(track, 'lossless')
    if (mode === 'unknown') {
      assert.deepEqual(transportCalls(fixture), [
        ['permission', 'netease', '123', 'lossless'],
        ['open_netease_stream', { url: signedUrl, bitrateKbps: null }],
        ['media', streamUrl, 'anonymous'],
      ])
    } else {
      assert.ok(!fixture.calls.some(([name]) => name === 'open_netease_stream'), mode)
    }
    service.destroy()
  }
})

test('原生流启动失败时关闭票据并先尝试支持 EQ 的直链，再回退到无跨域要求的原声', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setupStream()
  fixture.playMedia = async element => {
    if (element.crossOrigin) throw new DOMException('测试解码失败', 'NotSupportedError')
  }
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track, 'lossless')
  assert.deepEqual(transportCalls(fixture).slice(3, 7), [
    ['media', streamUrl, 'anonymous'],
    ['close_netease_stream', { ticket: 'stream-1' }],
    ['media', signedUrl, 'anonymous'],
    ['media', signedUrl, null],
  ])
  assert.equal(fixture.calls.some(([name]) => name === 'notify'), false)
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'equalizer').at(-1), ['equalizer', false])
  service.destroy()
})

test('原生媒体启动一直不完成时释放票据并用授权直链继续，迟到事件不再触发重试', async t => {
  const { createCatalogAudio } = await loadCatalogAudio()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fixture = setupStream()
  const stalled = Promise.withResolvers()
  fixture.playMedia = element => element.src === streamUrl ? stalled.promise : Promise.resolve()
  const service = createCatalogAudio(fixture.root, fixture.events)
  const starting = service.play(track, 'lossless')
  await drain()
  assert.equal(fixture.audio.src, streamUrl)
  t.mock.timers.tick(12_000)
  await starting
  assert.equal(fixture.audio.src, signedUrl)
  assert.equal(fixture.audio.paused, false)
  stalled.reject(new DOMException('迟到', 'NotSupportedError'))
  await drain()
  assert.equal(fixture.calls.filter(([name]) => name === 'close_netease_stream').length, 1)
  assert.equal(fixture.calls.filter(([name]) => name === 'permission').length, 1)
  assert.equal(fixture.calls.some(([name]) => name === 'notify'), false)
  service.destroy()
})

test('原生流读错先按原音质刷新一次，第二次读错切回直链且始终恢复真实进度', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setupStream()
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track, 'lossless')
  fixture.calls.length = 0
  for (const attempt of [1, 2]) {
    fixture.audio.currentTime = attempt * 30
    fixture.audio.dispatchEvent(new Event('timeupdate'))
    fixture.audio.currentTime = 0
    fixture.audio.error = { code: 2 }
    fixture.result.url = signedUrl + attempt
    fixture.streamTicket = 'stream-' + (attempt + 1)
    fixture.audio.dispatchEvent(new Event('error'))
    await drain()
    assert.equal(service.position(), attempt * 30)
  }
  assert.deepEqual(transportCalls(fixture), [
    ['close_netease_stream', { ticket: 'stream-1' }],
    ['permission', 'netease', '123', 'lossless'],
    ['open_netease_stream', { url: signedUrl + '1', bitrateKbps: 900 }],
    ['media', streamUrl.replace('stream-1', 'stream-2'), 'anonymous'],
    ['close_netease_stream', { ticket: 'stream-2' }],
    ['permission', 'netease', '123', 'lossless'],
    ['media', signedUrl + '2', 'anonymous'],
  ])
  fixture.audio.error = { code: 2 }
  fixture.audio.dispatchEvent(new Event('error'))
  await drain()
  assert.equal(fixture.calls.filter(([name]) => name === 'permission').length, 2)
  assert.equal(fixture.calls.filter(([name]) => name === 'notify').length, 1)
  service.destroy()
})

test('短暂等待、仍在播放的 stalled、拖动和暂停不换源，持续无进展才按最后位置重连', async t => {
  const { createCatalogAudio } = await loadCatalogAudio()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fixture = setupStream()
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track, 'lossless')
  const audio = fixture.audio
  fixture.calls.length = 0
  audio.dispatchEvent(new Event('stalled'))
  audio.currentTime = 8
  t.mock.timers.tick(8000)
  assert.ok(!fixture.calls.some(([key, value]) => key === 'loading' && value))
  audio.dispatchEvent(new Event('waiting'))
  assert.deepEqual(fixture.calls.at(-1), ['loading', true])
  t.mock.timers.tick(2500)
  audio.dispatchEvent(new Event('playing'))
  assert.deepEqual(fixture.calls.filter(([key]) => key === 'loading').at(-1), ['loading', false])
  audio.dispatchEvent(new Event('waiting'))
  service.seek(18)
  t.mock.timers.tick(9000)
  audio.dispatchEvent(new Event('waiting'))
  service.pause()
  t.mock.timers.tick(9000)
  assert.deepEqual(transportCalls(fixture), [])
  await service.play(track)
  fixture.calls.length = 0
  audio.dispatchEvent(new Event('waiting'))
  t.mock.timers.tick(5000)
  audio.dispatchEvent(new Event('stalled'))
  t.mock.timers.tick(3000)
  service.seek(58)
  await drain()
  assert.deepEqual(transportCalls(fixture).map(([name]) => name), [
    'close_netease_stream', 'permission', 'open_netease_stream', 'media',
  ])
  assert.equal(service.position(), 58)
  assert.equal(fixture.calls.some(([name]) => name === 'notify'), false)
  service.destroy()
})

test('取消等待中的票据后快速切歌，只关闭迟到的旧票据，重置时关闭当前票据', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setupStream()
  const pendingTicket = Promise.withResolvers()
  fixture.streamTicket = pendingTicket.promise
  const service = createCatalogAudio(fixture.root, fixture.events)
  const old = service.play(track, 'lossless')
  await drain()
  assert.equal(transportCalls(fixture).at(-1)[0], 'open_netease_stream')
  service.pause()
  fixture.streamTicket = 'stream-2'
  await service.play({ ...track, id: '456' })
  pendingTicket.resolve('stream-1')
  await old
  assert.equal(fixture.audio.src, streamUrl.replace('stream-1', 'stream-2'))
  assert.equal(fixture.audio.paused, false)
  service.reset()
  service.destroy()
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'close_netease_stream'), [
    ['close_netease_stream', { ticket: 'stream-1' }],
    ['close_netease_stream', { ticket: 'stream-2' }],
  ])
})

test('取消首包等待会停止原生预取，迟到的媒体错误不能启动旧地址或弹错', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setupStream()
  const start = Promise.withResolvers()
  fixture.playMedia = () => start.promise
  const service = createCatalogAudio(fixture.root, fixture.events)
  const old = service.play(track, 'lossless')
  await drain()
  assert.equal(fixture.audio.src, streamUrl)
  service.pause()
  assert.deepEqual(transportCalls(fixture).at(-1), ['close_netease_stream', { ticket: 'stream-1' }])
  assert.equal(fixture.audio.src, '')
  fixture.streamTicket = 'stream-2'
  fixture.playMedia = async () => {}
  await service.play({ ...track, id: '456' })
  start.reject(new DOMException('首包已取消', 'NotSupportedError'))
  await old
  assert.equal(fixture.audio.src, streamUrl.replace('stream-1', 'stream-2'))
  assert.equal(fixture.calls.some(([name]) => name === 'notify'), false)
  service.destroy()
})

test('断流后按新授权播放，试听不复用整曲读点，不可播时停止且不请求旧地址', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  for (const status of ['preview', 'unavailable']) {
    const fixture = setupStream()
    const service = createCatalogAudio(fixture.root, fixture.events)
    await service.play(track, 'lossless')
    service.seek(78)
    fixture.calls.length = 0
    fixture.result = { ...fixture.result, status, url: status === 'preview' ? signedUrl + 'preview' : null }
    fixture.audio.error = { code: 2 }
    fixture.audio.dispatchEvent(new Event('error'))
    await drain()
    assert.deepEqual(transportCalls(fixture), [
      ['close_netease_stream', { ticket: 'stream-1' }],
      ['permission', 'netease', '123', 'lossless'],
      ...(status === 'preview' ? [['media', signedUrl + 'preview', 'anonymous']] : []),
    ])
    assert.equal(fixture.audio.currentTime, 0)
    assert.equal(fixture.audio.paused, status === 'unavailable')
    service.destroy()
  }
})

test('缓存启动失败时尝试原在线链，播放后读盘失败时复核权限并恢复进度', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  fixture.ticket = 'fixture-ticket'
  fixture.playMedia = async element => {
    if (element.src === cachedUrl) throw new DOMException('缓存无法解码', 'NotSupportedError')
  }
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track)
  assert.deepEqual(sourceCalls(fixture).map(([name]) => name), ['permission', 'find_playback_cache', 'media', 'media'])
  assert.equal(fixture.audio.src, `${backend}/netease/tracks/123/audio`)

  service.reset()
  fixture.playMedia = async () => {}
  await service.play(track)
  fixture.calls.length = 0
  fixture.audio.currentTime = 37
  fixture.audio.dispatchEvent(new Event('timeupdate'))
  fixture.audio.currentTime = 0
  fixture.audio.error = { code: 2 }
  const recovered = Promise.withResolvers()
  fixture.playMedia = async () => recovered.resolve()
  fixture.audio.dispatchEvent(new Event('error'))
  await recovered.promise
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sourceCalls(fixture).map(([name]) => name), ['permission', 'media'])
  assert.equal(fixture.audio.src, `${backend}/netease/tracks/123/audio`)
  assert.equal(fixture.audio.currentTime, 37)
  assert.equal(fixture.calls.some(([name]) => name === 'notify'), false)
  service.destroy()
})

test('放弃已失效缓存后，当前授权不可用时清空旧媒体与播放状态', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  fixture.ticket = 'fixture-ticket'
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track)
  fixture.calls.length = 0
  fixture.result = { ...fixture.result, status: 'unavailable', url: null }
  fixture.audio.error = { code: 2 }
  fixture.audio.dispatchEvent(new Event('error'))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sourceCalls(fixture), [['permission', 'netease', '123', undefined]])
  assert.equal(fixture.audio.src, '')
  assert.equal(fixture.audio.paused, true)
  assert.equal(service.position(), undefined)
  assert.deepEqual(fixture.calls.filter(([name]) => name === 'playing').at(-1), ['playing', false])
  service.destroy()
})

test('在线代理失败且公开直链成功时继续填充缓存，保持原声播放', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  fixture.playMedia = async element => {
    if (element.src.startsWith(backend)) throw new DOMException('代理失败', 'NotSupportedError')
  }
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track)
  const calls = sourceCalls(fixture)
  assert.deepEqual(calls.map(([name]) => name), [
    'permission', 'find_playback_cache', 'media', 'media', 'cache_playback_audio',
  ])
  assert.deepEqual(calls[3], ['media', signedUrl, null])
  assert.deepEqual(calls.at(-1)[1], calls[1][1])
  service.destroy()
})

test('暂停取消缓存查找，迟到的命中无法覆盖之后的点播', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  const lookupStarted = Promise.withResolvers()
  const oldLookup = Promise.withResolvers()
  const originalInvoke = fixture.invoke
  fixture.invoke = async (command, args) => {
    if (command !== 'find_playback_cache' || args.input.id !== '123') return originalInvoke(command, args)
    lookupStarted.resolve()
    return oldLookup.promise
  }
  const service = createCatalogAudio(fixture.root, fixture.events)
  const pending = service.play(track)
  await lookupStarted.promise
  service.pause()
  await service.play({ ...track, id: '456' })
  oldLookup.resolve('fixture-ticket')
  await pending
  assert.equal(fixture.audio.src, `${backend}/netease/tracks/456/audio`)
  assert.equal(sourceCalls(fixture).some(([, value]) => value === cachedUrl), false)
  service.destroy()
})

test('暂停在当前媒体结束事件之前发生时不会触发自动下一首', async () => {
  const { createCatalogAudio } = await loadCatalogAudio()
  const fixture = setup()
  fixture.native = false
  const service = createCatalogAudio(fixture.root, fixture.events)
  await service.play(track)
  fixture.audio.ended = true
  service.pause()
  fixture.audio.dispatchEvent(new Event('ended'))
  assert.equal(fixture.calls.some(([name]) => name === 'ended'), false)

  await service.play(track)
  fixture.audio.dispatchEvent(new Event('ended'))
  assert.equal(fixture.calls.filter(([name]) => name === 'ended').length, 1)
  service.destroy()
})
