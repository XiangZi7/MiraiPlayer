import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'
import { effectScope, reactive, ref } from 'vue'

const fixtureName = '__miraiTrackMvFixture'

class HttpError extends Error {
  constructor(status, name = 'Error') {
    super(`HTTP ${status}`)
    this.status = status
    this.name = name
  }
}

// 使用数据模块替换网络和播放器容器，保留实际 API、菜单业务与 Vue 响应式生命周期。
function dataModule(source) {
  return 'data:text/javascript;base64,' + Buffer.from(source).toString('base64')
}

// 直接执行生产 TypeScript 模块，仅替换所需的项目别名依赖。
async function loadModule(path, dependencies) {
  let { outputText } = ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext },
  })
  for (const [name, target] of Object.entries(dependencies))
    outputText = outputText.replace(`'${name}'`, `'${target}'`)
  return dataModule(outputText)
}

// 构建可重放的曲目 MV 接口与菜单动作。
async function loadLookup() {
  const fixture = `globalThis.${fixtureName}`
  globalThis[fixtureName] = { HttpError }
  const api = await loadModule('../src/api/mv.ts', {
    '@tauri-apps/api/core': dataModule('export const invoke = () => {}; export const isTauri = () => false'),
    '@/utils/http': dataModule(`export const HttpError = ${fixture}.HttpError; export const httpGet = (...args) => ${fixture}.httpGet(...args)`),
  })
  const i18n = await loadModule('../src/i18n.ts', { 'vue-i18n': import.meta.resolve('vue-i18n') })
  const feedback = await loadModule('../src/services/player/playlist-feedback.ts', {
    '@/i18n': i18n,
    '@/services/notification': dataModule(`export const notify = (...args) => ${fixture}.notices.push(args)`),
  })
  const context = await loadModule('../src/components/player/track-context.ts', {
    '@/i18n': i18n,
    '@/services/player/playlist-feedback': feedback,
    vue: import.meta.resolve('vue'),
    'vue-router': dataModule(`export const useRouter = () => ${fixture}.router`),
    '@/api/mv': api,
    '@/components/player/local-audio-location': dataModule('export const useLocalAudioLocation = () => ({ location: {}, canRelocate: () => false })'),
    '@/composables/useCatalogCapabilities': dataModule(`export const catalogMvCapabilities = { get value() { return ${fixture}.capabilities } }`),
    '@/composables/usePlayer': dataModule(`export const usePlayer = () => ${fixture}.player`),
    '@/services/notification': dataModule(`export const notify = (...args) => ${fixture}.notices.push(args)`),
    '@/services/player/catalog': dataModule('export const catalogMvId = ({ mvId }) => /^[1-9]\\d{0,19}$/.test(mvId) ? mvId : undefined'),
    // MV 菜单测试模拟未解锁的设备，授权下载由独立队列和浏览器测试覆盖。
    '@/services/player/download-queue': dataModule(`
      export const canDownloadTrack = () => false
      export const downloadQueue = {}
      export const requestedDownloadQuality = () => undefined
    `),
    '@/services/player/local-audio': dataModule('export const isPlayableTrack = track => !!track?.catalog || track?.localAudio?.available === true'),
    '@/services/player/preferences': dataModule('export const catalogPlaybackKey = song => [song.platform, song.id, song.kugouAlbumAudioId].join(":")'),
    '@/stores/player': dataModule(
      'export const usePlayerStore = () => ({ ' +
        'createCustomPlaylist: () => ({ saved: true, skipped: 0 }), ' +
        'addTracksToCustomPlaylist: () => ({ added: 1, existing: 0, skipped: 0, saved: true }), ' +
        'removeTrackFromCustomPlaylist: () => ({ removed: true, saved: true }) })'
    ),
  })
  return { ...await import(api), ...await import(context) }
}

// 为每个测试提供独立的列表、路由和请求记录。
function setup(useTrackContext) {
  const state = reactive({
    page: 'search',
    searchKind: 'tracks',
    searchPlatform: 'netease',
    queryRevision: 1,
    queue: [0],
    liked: {},
    idx: 0,
    myLists: [],
    customPl: null,
  })
  const fixture = {
    HttpError,
    calls: [],
    notices: [],
    navigations: [],
    router: {
      currentRoute: ref({ fullPath: '/search' }),
      resolve: ({ params }) => ({ fullPath: `/mv/${params.platform}/${params.id}` }),
    },
    player: {
      state,
      tracks: [],
      controller: () => ({ navigate: (...args) => fixture.navigations.push(args) }),
    },
    reply: async () => ({ id: '951' }),
    httpGet: async (url, config) => {
      fixture.calls.push([url, config])
      return fixture.reply()
    },
  }
  globalThis[fixtureName] = fixture
  globalThis.window = new EventTarget()
  const owner = effectScope()
  const menu = owner.run(useTrackContext)
  return { ...menu, fixture, owner, state }
}

// 生成用于不同平台和版本的列表曲目。
function song(platform = 'netease', catalog = {}) {
  return reactive({
    title: '测试曲目', artist: '测试歌手', album: '测试专辑',
    catalog: { platform, id: platform === 'kugou' ? 'a'.repeat(32) : '21', ...catalog },
  })
}

// 取出 BaseContextMenu 实际执行的 MV 菜单动作。
function mvAction(context, track, index) {
  return context.sections(track, () => {}, index).flat().find(entry => entry.id === 'mv')
}

test('打开菜单不请求，已知 MV 直接导航，酷狗查询携带准确发行版', async () => {
  const { useTrackContext } = await loadLookup()
  const context = setup(useTrackContext)
  const { fixture, owner } = context
  const known = mvAction(context, song('netease', { mvId: '306' }))
  assert.equal(known.label, '观看 MV')
  assert.deepEqual(fixture.calls, [])
  await known.action()
  assert.deepEqual(fixture.navigations[0], ['mv', undefined, false, '/mv/netease/306'])
  assert.deepEqual(fixture.calls, [])

  const kugou = song('kugou', { kugouAlbumAudioId: '123' })
  const lookup = mvAction(context, kugou, 0)
  assert.equal(lookup.label, '查找 MV')
  assert.deepEqual(fixture.calls, [])
  await lookup.action()
  assert.equal(fixture.calls[0][0], `/kugou/tracks/${kugou.catalog.id}/mv`)
  assert.deepEqual(fixture.calls[0][1].params, { kugouAlbumAudioId: '123' })
  assert.deepEqual(fixture.navigations.at(-1), ['mv', undefined, false, '/mv/kugou/951'])
  assert.equal(mvAction(context, song('kugou', { kugouAlbumAudioId: null })), undefined)
  fixture.capabilities = { kuwo: { trackLookup: false } }
  assert.equal(mvAction(context, song('kuwo')), undefined)
  assert.equal(mvAction(context, song('kuwo', { mvId: '304' })).label, '观看 MV')
  owner.stop()
})

test('无关联、旧服务与坏编号留在当前页，并分别通过通知反馈', async () => {
  const { useTrackContext } = await loadLookup()
  const context = setup(useTrackContext)
  const { fixture, owner } = context
  const cases = [
    [() => ({ id: null }), /没有返回这首歌曲关联/, undefined],
    [() => { throw new HttpError(404, 'not_found') }, /没有返回这首歌曲关联/, undefined],
    [() => { throw new HttpError(404, 'route_not_found') }, /暂不支持/, undefined],
    [() => { throw new HttpError(501) }, /暂不支持/, undefined],
    [() => ({ id: '../304' }), /没有返回有效/, 'error'],
    [() => { throw new HttpError(502) }, /HTTP 502/, 'error'],
  ]
  for (const [reply, message, type] of cases) {
    fixture.reply = reply
    await mvAction(context, song()).action()
    const [actualMessage, actualType] = fixture.notices.at(-1)
    assert.match(actualMessage, message)
    assert.equal(actualType, type)
  }
  assert.deepEqual(fixture.navigations, [])
  owner.stop()
})

test('切换菜单、路由、搜索、队列、发行版、Escape 与卸载都会取消旧查询', async () => {
  const { useTrackContext } = await loadLookup()
  for (const mode of ['menu', 'route', 'search', 'queue', 'edition', 'escape', 'dispose']) {
    const context = setup(useTrackContext)
    const { fixture, owner, state } = context
    const response = Promise.withResolvers()
    fixture.reply = () => response.promise
    const track = song('kugou', { kugouAlbumAudioId: '123' })
    const pending = mvAction(context, track, 0).action()
    const { signal } = fixture.calls[0][1]
    assert.equal(signal.aborted, false)
    if (mode === 'menu') mvAction(context, song('kuwo'))
    if (mode === 'route') fixture.router.currentRoute.value = { fullPath: '/playlist' }
    if (mode === 'search') state.queryRevision++
    if (mode === 'queue') state.queue = [1]
    if (mode === 'edition') track.catalog.kugouAlbumAudioId = null
    if (mode === 'escape') {
      const event = new Event('keydown')
      Object.defineProperty(event, 'key', { value: 'Escape' })
      assert.ok(window.dispatchEvent(event))
    }
    if (mode === 'dispose') owner.stop()
    assert.equal(signal.aborted, true, mode)
    response.resolve({ id: '951' })
    await pending
    assert.deepEqual(fixture.navigations, [], mode)
    assert.deepEqual(fixture.notices, [], mode)
    owner.stop()
  }
})

test('仅当前自建歌单页提供移除入口，切到其他页面后菜单恢复', async () => {
  const { useTrackContext } = await loadLookup()
  const context = setup(useTrackContext)
  const { fixture, owner, state } = context
  const track = song()
  fixture.player.tracks.push(track)
  state.myLists = [
    {
      id: 'custom:11111111-1111-4111-8111-111111111111',
      name: '我的歌单',
      source: '本地自建',
      count: 1,
      trackIndices: [0],
    },
  ]
  state.customPl = state.myLists[0]
  state.page = 'playlist'
  const removeEntry = () =>
    context
      .sections(track, () => {})
      .flat()
      .find(entry => entry.id === 'remove-from-playlist')
  assert.ok(removeEntry())
  state.page = 'search'
  assert.equal(removeEntry(), undefined)
  assert.ok(
    context
      .sections(track, () => {})
      .flat()
      .some(entry => entry.id === 'add-to-new-playlist')
  )
  owner.stop()
})
