import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  isInstrumentalMarker,
  normalizeStageOffset,
  parseStageNotes,
  stageMediaRange,
  stageNotesKey,
  writeStageNotes,
} from '../src/services/player/stage-practice.ts'

const stagePractice = new URL(
  '../src/services/player/stage-practice.ts',
  import.meta.url
).href

// 复用真实运行时，替换跨应用和平台依赖，以便由测试精确推进媒体时钟。
async function loadRuntime() {
  const empty = `() => {}`
  const dependencies = {
    '@/services/player/fullscreen-motion': `export const createFullscreenMotion = () => ({
      animateFsTrackChange: ${empty}, animateFsEntrance: ${empty}, cancelFsStageAnims: ${empty}
    })`,
    '@/services/player/fullscreen-title': `export const fullscreenTitleClass = ${empty}`,
    '@/services/player/equalizer': `export const parseEqualizerGains = () => []`,
    '@/services/player/catalog-audio':
      'export const createCatalogAudio = (root, events) => root.makeAudio(events)',
    '@/services/player/catalog-lyrics': `export const readOnlyCatalogLyrics = platform => platform === 'qq'
      export const loadCachedCatalogLyrics = (_base, _key, signal, getLyrics) => getLyrics(signal)`,
    '@/services/player/song-radio': `export const createSongRadio = () => ({ reset: ${empty}, cancelAdvance: ${empty} })`,
    '@/utils/stable-seed': 'export const metaSeed = () => 0',
    '@/services/player/lyric-window': `export const createLyricWindow = ${empty}, lyricRow = ${empty}, mountedLyricRows = () => []`,
    '@/api': `export async function getCatalogLyrics(_platform, id) {
      if (id === '1') return [{ t: 1, o: '第一句' }, { t: 3, o: '第二句' }]
      if (id === '2') return [{ t: 0, o: '纯音乐，请欣赏' }]
      if (id === '3') throw new Error('离线')
      return []
    }`,
    '@/api/netease-home': `export const getNeteaseAccountMode = ${empty}`,
    '@/constants/music': `export const defaultCover = '', emptyTrack = { dur: 0, glow: '' }, isLinkedMusicPlatform = () => false, playbackQualityKeys = {}`,
    '@/services/notification': `export const notify = ${empty}`,
    '@/services/player/preferences': `export const catalogPlaybackKey = source => source.platform + ':' + source.id
      export const playbackPreferenceKey = track => catalogPlaybackKey(track.catalog)
      export const recentSearches = ${empty}`,
    '@/services/player/local-audio': `export const isPlayableTrack = track => Boolean(track?.catalog),
      isBrowserAudioFile = ${empty}, toBrowserAudioTrack = ${empty}`,
    '@/services/player/favorites': `export const favoriteHint = ${empty}, favoriteKey = ${empty}, favoriteTarget = ${empty}`,
    '@/utils/http': `export const apiBaseUrl = 'https://test.example/'`,
  }
  const source = await readFile(
    new URL('../src/services/player/runtime.js', import.meta.url),
    'utf8'
  )
  const modules = Object.fromEntries(
    Object.entries(dependencies).map(([key, value]) => [key, asModule(value)])
  )
  modules['@/services/player/stage-practice'] = stagePractice
  return import(
    asModule(
      source.replace(
        /from '([^']+)'/g,
        (_match, key) => `from '${modules[key] ?? key}'`
      )
    )
  )
}

// 通过数据模块导入测试替身，无需启动开发服务器或加载真实账户。
function asModule(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
}

const { mountSourcePlayer } = await loadRuntime()

// 构造支持定位、结束和路由切换的媒体事件替身。
function playerFixture(saved = new Map()) {
  const state = {
    idx: 0,
    stage: true,
    t: 0,
    catalogStatus: null,
    streamDuration: 0,
    stageLoop: null,
    stageLyricRange: null,
    settings: { weather: false, motion: false },
    recent: [],
  }
  let time = 0
  let media
  let nextTimer = 0
  const timers = new Map()
  const tracks = [1, 2, 3, 4].map(id => ({
    catalog: { platform: 'netease', id: String(id) },
    title: `曲目 ${id}`,
    dur: 7,
    glow: '',
  }))
  const events = new EventTarget()
  const noop = () => {}
  const root = {
    querySelector: () => null,
    querySelectorAll: () => [],
    getAnimations: () => [],
    ownerDocument: {
      body: { classList: { toggle: noop, remove: noop } },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      defaultView: {
        localStorage: {
          getItem: key => saved.get(key),
          setItem: (key, value) => saved.set(key, value),
        },
        addEventListener: noop,
        removeEventListener: noop,
        matchMedia: () => ({
          matches: false,
          addEventListener: noop,
          removeEventListener: noop,
        }),
        setTimeout: fn => {
          const id = ++nextTimer
          timers.set(id, fn)
          return id
        },
        clearTimeout: id => timers.delete(id),
      },
    },
    makeAudio(events) {
      media = events
      return {
        position: () => time,
        seek: seconds => {
          time = seconds
        },
        play() {
          events.status('full')
          events.playing(true)
          events.time(time, 7)
        },
        pause: () => events.playing(false),
        reset: () => {
          time = 0
        },
        destroy: noop,
        bindSpectrumViews: noop,
        setEqualizer: noop,
        setSpectrumMotion: noop,
        setLocalTransitionTarget: noop,
        setSpectrumArtwork: noop,
        setVolume: noop,
        setSpectrumPlayback: noop,
      }
    },
  }
  const controller = mountSourcePlayer(root, { state, tracks })
  return {
    state,
    controller,
    timers,
    saved,
    get time() {
      return time
    },
    advance(seconds) {
      time = seconds
      media.time(seconds, 7)
    },
    preview() {
      media.status('preview')
      media.time(time, 7)
    },
    end() {
      time = 7
      media.ended()
    },
  }
}

test('准确区分纯音乐标记、普通歌词、空结果和带校准的实际播放范围', () => {
  assert.equal(isInstrumentalMarker([{ o: '纯音乐， 请欣赏。' }]), true)
  assert.equal(isInstrumentalMarker([{ o: '纯音乐，请欣赏其他美景' }]), false)
  assert.equal(
    isInstrumentalMarker([{ o: '纯音乐，请欣赏' }, { o: '歌词' }]),
    false
  )
  assert.equal(isInstrumentalMarker([]), false)
  assert.equal(normalizeStageOffset(-5250), -5000)
  assert.equal(normalizeStageOffset(123), 100)
  assert.deepEqual(stageMediaRange(-0.2, 20, 9), { start: 0, end: 9 })
  assert.equal(stageMediaRange(10, 11, 9), null)
})

test('舞台记录仅保存稳定曲目标识与数值，并忽略损坏存量', () => {
  const saved = new Map()
  writeStageNotes(
    { setItem: (key, value) => saved.set(key, value) },
    new Map([
      ['netease:1', { offset: 200, bookmarks: [2, 1, 1] }],
      ['local:browser-1', { offset: 0, bookmarks: [3] }],
      [
        'netease:https://source.example/?token=secret',
        { offset: 0, bookmarks: [4] },
      ],
    ])
  )
  assert.deepEqual(
    [...parseStageNotes(saved.get(stageNotesKey))],
    [['netease:1', { offset: 200, bookmarks: [1, 2] }]]
  )
  assert.equal(parseStageNotes('损坏的存储').size, 0)
})

test('复读、选区回跳、边界和歌词校准使用同一真正可定位的媒体时间', async () => {
  const fixture = playerFixture()
  const { state, controller, timers } = fixture
  try {
    assert.equal(state.stageLyricsStatus, 'loading')
    await Promise.resolve()
    assert.equal(state.stageLyricsStatus, 'ready')
    controller.dispatch({ type: 'play' })
    fixture.advance(1.1)
    assert.deepEqual(state.stageLyricRange, { start: 1, end: 3 })
    controller.setStageLyricOffset(300)
    assert.equal(state.stageLyricRange, null)
    fixture.advance(1.4)
    assert.deepEqual(state.stageLyricRange, { start: 1.3, end: 3.3 })
    assert.deepEqual(controller.getStageLyricRange(1), { start: 3.3, end: 7 })
    controller.loopStageLyric()
    fixture.advance(3.35)
    assert.equal(fixture.time, 1.3)
    controller.loopStageLyric()
    assert.equal(state.stageLoop, null)
    assert.equal(timers.size, 0)

    fixture.advance(1.5)
    controller.setStageLoopPoint('start')
    assert.deepEqual(state.stageLoop, { start: 1.5, end: null })
    fixture.advance(2.5)
    controller.setStageLoopPoint('end')
    assert.deepEqual(state.stageLoop, { start: 1.5, end: 2.5 })
    assert.equal(fixture.time, 1.5)
    controller.seekStage(4)
    assert.equal(state.stageLoop, null)
    assert.equal(fixture.time, 4)

    controller.setStageLoopRange(5, 9)
    assert.deepEqual(state.stageLoop, { start: 5, end: 7 })
    fixture.end()
    assert.equal(fixture.time, 5)
    controller.addStageBookmark()
    assert.deepEqual(state.stageBookmarks, [5])
    const oldTimer = [...timers.values()][0]
    controller.closeStage()
    assert.equal(state.stageLoop, null)
    assert.equal(timers.size, 0)
    oldTimer()
    assert.equal(fixture.time, 5)
  } finally {
    controller.destroy()
  }
  const restored = playerFixture(fixture.saved)
  try {
    assert.equal(restored.state.stageLyricOffset, 300)
    assert.deepEqual(restored.state.stageBookmarks, [5])
    restored.controller.removeStageBookmark(5)
    assert.deepEqual(restored.state.stageBookmarks, [])
  } finally {
    restored.controller.destroy()
  }
})

test('切曲及歌词失败清理旧循环和时间书签，试听仍只读歌词', async () => {
  const { state, controller, advance, preview } = playerFixture()
  try {
    await Promise.resolve()
    controller.dispatch({ type: 'play' })
    advance(1.25)
    controller.addStageBookmark()
    controller.setStageLoopRange(1, 2)
    preview()
    assert.equal(state.stageLyricsStatus, 'preview')
    assert.equal(state.stageLyricRange, null)
    controller.selectTrack(1)
    assert.equal(state.stageLoop, null)
    assert.deepEqual(state.stageBookmarks, [])
    await Promise.resolve()
    assert.equal(state.stageLyricsStatus, 'instrumental')
    controller.selectTrack(2)
    await Promise.resolve()
    assert.equal(state.stageLyricsStatus, 'error')
    controller.retryStageLyrics()
    assert.equal(state.stageLyricsStatus, 'loading')
    controller.selectTrack(3)
    await Promise.resolve()
    assert.equal(state.stageLyricsStatus, 'empty')
  } finally {
    controller.destroy()
  }
})
