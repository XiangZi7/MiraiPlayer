import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import ts from 'typescript'

const mockName = '__miraiAudioResumeFixture'
const track = {
  platform: 'netease',
  id: '123',
  sourceUrl: 'https://example.test/track',
}
const relayUrl = 'https://example.test/relay.mp3'
const checkpoint = 37.25

// 在内存运行真实媒体控制器和 EQ，仅替换平台取源、设备路由和浏览器 API。
async function loadCatalogAudio() {
  const methods = {
    '@tauri-apps/api/core': ['convertFileSrc', 'invoke', 'isTauri'],
    '@/api': ['getCatalogAudioUrl', 'getCatalogPlayback'],
    '@/constants/music': ['isLinkedMusicPlatform', 'playbackQualityOptions'],
    '@/services/notification': ['notify'],
    '@/services/player/audio-output': ['routeAudioOutput'],
    '@/services/player/catalog': ['catalogKey'],
    '@/services/player/local-audio': [
      'localAudioKey',
      'openLocalAudio',
      'openLocalPcm',
    ],
    '@/services/player/local-audio-transition': ['createLocalAudioTransition'],
    '@/services/player/spectrum': ['createSpectrum'],
    '@/services/player/tuneweave-session': ['getTuneWeavePlayback'],
  }
  const file = new URL(
    '../src/services/player/catalog-audio.ts',
    import.meta.url
  )
  const { outputText } = ts.transpileModule(await readFile(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ESNext,
    },
  })
  const modules = new Map(
    Object.entries(methods).map(([dependency, exports]) => [
      dependency,
      dataModule(
        exports
          .map(
            name =>
              `export const ${name} = (...args) => globalThis.${mockName}.${name}(...args)`
          )
          .join('\n')
      ),
    ])
  )
  modules.set(
    '@/utils/http',
    dataModule('export const apiBaseUrl = "https://example.test/api"')
  )
  modules.set(
    '@/services/player/equalizer',
    new URL('../src/services/player/equalizer.ts', import.meta.url).href
  )
  return import(
    dataModule(
      outputText.replace(/from ['"]([^'"]+)['"]/g, (text, dependency) =>
        modules.has(dependency)
          ? `from ${JSON.stringify(modules.get(dependency))}`
          : text
      )
    )
  )
}

// 直接导入替身模块，测试不占用 Vite 端口。
function dataModule(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
}

// 提供生产 EQ 建图和设置增益需要的音频节点表面。
function audioNode() {
  const gain = {
    value: 1,
    cancelAndHoldAtTime() {},
    linearRampToValueAtTime(value) {
      this.value = value
    },
  }
  return {
    gain,
    frequency: { value: 0 },
    Q: { value: 1 },
    connect() {},
    disconnect() {},
  }
}

class MockContext extends EventTarget {
  currentTime = 0
  destination = audioNode()
  sampleRate = 48000
  state = 'suspended'

  // 媒体被图接管后，只有运行状态的 Context 才能出声。
  createMediaElementSource(audio) {
    audio.context = this
    return audioNode()
  }

  createGain = audioNode
  createBiquadFilter = audioNode

  // 点击播放授权 Web Audio 继续运行。
  async resume() {
    this.state = 'running'
  }

  // 释放旧图后不再允许其继续播放。
  async close() {
    this.state = 'closed'
  }
}

class MockAudio extends EventTarget {
  url = ''
  currentTime = 0
  readyState = 0
  paused = true
  volume = 1
  muted = false
  error = null
  crossOrigin = null
  duration = 180

  // 换元素或地址时先回到零，由真实处理器决定是否恢复原播放进度。
  set src(url) {
    this.url = url
    this.currentTime = 0
    this.readyState = 0
  }

  // 提供当前音源以允许恢复逻辑重新使用同一个地址。
  get src() {
    return this.url
  }

  // 允许挂起启动，随后按媒体顺序发布进度和实际播放状态。
  async play() {
    this.paused = false
    await globalThis[mockName].beforePlaying()
    if (this.paused)
      throw new DOMException('Playback interrupted', 'AbortError')
    this.readyState = 4
    this.dispatchEvent(new Event('loadedmetadata'))
    this.dispatchEvent(new Event('playing'))
  }

  // 只有播放到暂停的真实状态改变才发出媒体事件。
  pause() {
    if (this.paused) return
    this.paused = true
    this.dispatchEvent(new Event('pause'))
  }

  // 模拟清空当前地址或 CORS 设置。
  removeAttribute(name) {
    if (name === 'crossorigin') this.crossOrigin = null
    if (name === 'src') this.src = ''
  }

  load() {}
  remove() {}
}

const { createCatalogAudio } = await loadCatalogAudio()

// 固定同一个已选设备，并让每个用例控制暂停、路由和媒体启动的时序。
async function setup(t) {
  const events = { playing: [], loading: [], notices: [], lookups: 0 }
  const fixture = {
    isTauri: () => false,
    getCatalogAudioUrl: () => relayUrl,
    getCatalogPlayback: async () => {
      events.lookups++
      return { status: 'full', url: relayUrl }
    },
    playbackQualityOptions: () => [],
    catalogKey: source => source.platform + ':' + source.id,
    routeAudioOutput: async (target, device) => {
      await fixture.beforeRoute(target)
      target.sinkId = device
    },
    notify: message => events.notices.push(message),
    beforeRoute: () => {},
    beforePlaying: () => {},
  }
  globalThis[mockName] = fixture
  const ownerDocument = {
    defaultView: { AudioContext: MockContext },
    createElement: () => Object.assign(new MockAudio(), { ownerDocument }),
  }
  const root = {
    ownerDocument,
    querySelector: () => null,
    append(element) {
      this.audio = element
    },
  }
  const controller = createCatalogAudio(root, {
    time() {},
    status() {},
    ended() {},
    playing: value => events.playing.push(value),
    loading: value => events.loading.push(value),
  })
  t.after(() => {
    controller.destroy()
    delete globalThis[mockName]
  })
  controller.setEqualizer({
    enabled: true,
    preamp: 0,
    gains: [],
    autoHeadroom: true,
  })
  assert.equal(await controller.setOutputDevice('headphones'), true)
  await controller.play(track)
  await drain()
  const original = root.audio
  assert.equal(original.context?.state, 'running', '先让实际 EQ 接管可听媒体')
  assert.equal(original.sinkId, 'headphones')
  controller.seek(checkpoint)
  return { controller, root, original, events, fixture }
}

// 核对恢复后的声音路径、唯一播放位置、设备和界面状态。
function assertResumed({ root, controller, events }) {
  assert.equal(root.audio.paused, false)
  assert.equal(root.audio.sinkId, 'headphones')
  assert.ok(!root.audio.context || root.audio.context.state === 'running')
  assert.equal(controller.position(), checkpoint)
  assert.equal(events.playing.at(-1), true)
  assert.equal(events.lookups, 1, '原媒体仍可播放时不重新取源')
  assert.deepEqual(events.notices, [])
}

test('先收到外部暂停，EQ 中断通知迟到时一次点击即可有声续播', async t => {
  const session = await setup(t)
  const { original, controller, events } = session
  original.context.state = 'suspended'
  original.pause()
  assert.equal(events.playing.at(-1), false)

  await controller.play(track)
  original.context.dispatchEvent(new Event('statechange'))
  await drain()
  assertResumed(session)
})

test('EQ 先通知中断、旧元素稍后才发出暂停时，仍把按钮同步到可播放状态', async t => {
  const session = await setup(t)
  const { original, controller, events } = session
  original.paused = true
  original.context.state = 'suspended'
  original.context.dispatchEvent(new Event('statechange'))
  original.dispatchEvent(new Event('pause'))
  await drain()
  assert.equal(events.playing.at(-1), false)

  await controller.play(track)
  await drain()
  assertResumed(session)
})

test('恢复等待耳机输出时再次暂停，迟到的路由不会重新发声', async t => {
  const session = await setup(t)
  const { original, controller, events, root, fixture } = session
  original.context.state = 'closed'
  original.pause()
  const route = Promise.withResolvers()
  let routing = false
  let mediaStarts = 0
  fixture.beforeRoute = () => {
    routing = true
    return route.promise
  }
  fixture.beforePlaying = () => {
    mediaStarts++
  }
  const recovery = controller.play(track)
  await drain()
  const reachedDeferredRoute = routing
  controller.pause()
  route.resolve()
  await recovery
  await drain()
  assert.equal(reachedDeferredRoute, true, '复原已开始并正在等待实际输出')
  assert.equal(mediaStarts, 0, '取消后不会尝试启动旧的播放请求')
  assert.equal(root.audio.paused, true)
  assert.equal(events.playing.at(-1), false)
  assert.equal(events.loading.at(-1), false)
  assert.deepEqual(events.notices, [])

  await controller.play(track)
  await drain()
  assert.equal(mediaStarts, 1)
  assertResumed(session)
})

test('媒体启动被外部暂停中断时保留音源和原进度，下一次点击可继续', async t => {
  const session = await setup(t)
  const { controller, root, events, fixture } = session
  controller.pause()
  const loading = Promise.withResolvers()
  fixture.beforePlaying = () => loading.promise
  const start = controller.play(track)
  await drain()
  root.audio.pause()
  loading.resolve()
  await start
  assert.equal(root.audio.src, relayUrl)
  assert.equal(controller.position(), checkpoint)
  assert.equal(events.playing.at(-1), false)
  assert.deepEqual(events.notices, [])

  await controller.play(track)
  await drain()
  assertResumed(session)
})
