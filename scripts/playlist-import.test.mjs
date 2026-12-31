import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPinia } from 'pinia'
import ts from 'typescript'
import { build } from 'vite'

// 直接执行生产导入模块，仅替换歌单 API 和默认封面。
async function loadPlaylistImport() {
  const requests = []
  const pages = new Map()
  const fixture = {
    load: (platform, id, pageNum, size) => {
      requests.push({ platform, id, pageNum, size })
      return Promise.resolve(pages.get(pageNum))
    },
  }
  const asModule = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
  const { outputText } = ts.transpileModule(
    await readFile(new URL('../src/services/player/catalog.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext } },
  )
  globalThis.miraiPlaylistImportFixture = fixture
  const app = await import(asModule(outputText
    .replace("'@/api'", JSON.stringify(asModule(`
      export const getCatalogPlaylist = (...args) => globalThis.miraiPlaylistImportFixture.load(...args)
      export const resolveCatalogPlaylist = (_, size, signal) => getCatalogPlaylist('netease', '66301', 1, size, signal)
    `)))
    .replace("'@/constants/music'", JSON.stringify(asModule("export const defaultCover = 'fixture-cover'")))))
  return { ...app, requests, pages }
}

// 构造真实页长、重复曲目和已知编号的占位记录，不依赖用户曲库或网络。
function addPlaylistPages(pages, total = 663) {
  const tracks = Array.from({ length: total }, (_, index) => ({
    id: String(index === 2 ? 1 : index + 1),
    platform: 'netease',
    title: index === 1 ? '曲目信息暂不可用' : `第 ${index + 1} 首`,
    sourceUrl: `https://music.163.com/song?id=${index === 2 ? 1 : index + 1}`,
    artists: [],
    ...(index === 1 ? { metadataUnavailable: true } : {}),
  }))
  for (let index = 0; index < total; index += 100) {
    const pageNum = index / 100 + 1
    pages.set(pageNum, { id: '66301', platform: 'netease', total, pageNum, pageSize: 100,
      orderRevision: 'snapshot-a', tracks: tracks.slice(index, index + 100) })
  }
  return tracks
}

test('导入 663 首保留已证实的原始位置、重复项和未取得资料的曲目', async () => {
  const { fetchPublicPlaylist, toSourceTrack, requests, pages } = await loadPlaylistImport()
  const expected = addPlaylistPages(pages)
  const progress = []
  const result = await fetchPublicPlaylist('https://music.163.com/playlist?id=66301', new AbortController().signal, count => progress.push(count))
  assert.deepEqual(result.tracks, expected)
  assert.deepEqual(progress, [100, 200, 300, 400, 500, 600, 663])
  assert.deepEqual(requests.map(({ pageNum }) => pageNum), [1, 2, 3, 4, 5, 6, 7])
  assert.equal(toSourceTrack(result.tracks[1]).catalog.metadataUnavailable, true)
  assert.equal(toSourceTrack(result.tracks[1]).catalog.id, '2')
})

test('相同总数但来源调整顺序时拒绝拼接', async () => {
  const { fetchLinkedPlaylist, pages } = await loadPlaylistImport()
  addPlaylistPages(pages, 103)
  pages.get(2).orderRevision = 'snapshot-b'
  await assert.rejects(fetchLinkedPlaylist('netease', '66301', new AbortController().signal), /歌单在读取期间发生变化/)
})

test('无法证明曲目原位置的短页仍拒绝导入', async () => {
  const { fetchLinkedPlaylist, pages } = await loadPlaylistImport()
  addPlaylistPages(pages, 103)
  pages.get(2).tracks.pop()
  await assert.rejects(fetchLinkedPlaylist('netease', '66301', new AbortController().signal), /分页不完整/)
})

// 加载真实播放器 store，使用 Node 中的内存存储模拟浏览器重启。
async function loadPlayerStore() {
  const externals = ['pinia', 'vue', '@vueuse/core']
  const [bundle] = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': fileURLToPath(new URL('../src/', import.meta.url)) } },
    build: {
      lib: { entry: fileURLToPath(new URL('../src/stores/player.ts', import.meta.url)), formats: ['es'] },
      rollupOptions: { external: externals },
      write: false,
    },
  })
  const entry = bundle.output.find(item => item.type === 'chunk' && item.isEntry)
  const code = entry.code.replace(/from\s*(["'])([^"']+)\1/g, (match, _quote, id) =>
    externals.includes(id) ? `from ${JSON.stringify(import.meta.resolve(id))}` : match,
  )
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

// 为每个重启测试提供独立内存存储，结束时归还原有全局对象。
function useMemoryStorage(t) {
  const memory = new Map()
  const globals = {
    location: new URL('http://127.0.0.1:1420'),
    localStorage: { getItem: key => memory.get(key) ?? null, setItem: (key, value) => memory.set(key, value) },
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key] })
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  return memory
}

test('独立设置窗恢复外观但不读取歌单或覆盖主窗的播放队列', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const prefs = 'miraiMusic.preferences.v1'
  const main = usePlayerStore(createPinia())
  const pages = new Map()
  addPlaylistPages(pages, 4)
  const list = main.saveImportedPlaylist(pages.get(1))
  main.state.settings.language = 'en'
  main.state.settings.motion = false
  main.state.settings.rememberPlayback = true
  main.state.queue = [...list.trackIndices]
  main.state.idx = list.trackIndices[0]
  assert.ok(main.savePreferences())
  const original = memory.get(prefs)
  const window = new EventTarget()
  window.__TAURI_INTERNALS__ = { metadata: { currentWindow: { label: 'settings' } } }
  for (const [key, value] of Object.entries({ window, isTauri: true })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => { if (previous) Object.defineProperty(globalThis, key, previous); else delete globalThis[key] })
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  const reads = t.mock.method(localStorage, 'getItem')
  const settings = usePlayerStore(createPinia())
  assert.equal(settings.state.settings.language, 'en')
  assert.equal(settings.state.settings.motion, false)
  assert.equal(settings.tracks.length, 0)
  assert.equal(settings.state.queue, null)
  assert.equal(settings.state.imported.length, 0)
  assert.deepEqual(reads.mock.calls.map(call => call.arguments[0]).filter(key => /Playlists\.v1$/.test(key)), [])
  assert.equal(settings.savePreferences(), false)
  assert.equal(memory.get(prefs), original)
})

test('移除导入歌单只改本机副本，保留当前播放、重复队列和未选择的旧版条目', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const pages = new Map()
  addPlaylistPages(pages, 4)
  const key = 'miraiMusic.uniPlaylists.v1'
  const copy = { id: 'uni:94023973-8753-4401-a2ec-11961c20f292',
    document: { format: 'tuneweave_uni_playlist_v1', name: '早期本机副本', items: [] } }
  const unknown = { id: 'future', document: { format: 'unknown', items: [1] } }
  memory.set(key, JSON.stringify([copy, unknown]))
  const player = usePlayerStore(createPinia())
  const list = player.saveImportedPlaylist(pages.get(1))
  const { state } = player
  state.customPl = list
  state.queue = [list.trackIndices[0], list.trackIndices[3], list.trackIndices[0]]
  state.queuePosition = 2
  state.idx = state.queue[2]
  state.playing = true
  const queue = [...state.queue]
  assert.equal(player.removeImportedPlaylist('kuwo:66301'), false)
  assert.equal(player.removeImportedPlaylist(list.id), true)
  assert.equal(player.removeImportedPlaylist(list.id), false)
  assert.equal(state.customPl, null)
  assert.equal(state.playing, true)
  assert.equal(state.idx, queue[2])
  assert.equal(state.queuePosition, 2)
  assert.deepEqual(state.queue, queue)
  assert.deepEqual(state.queue.map(i => player.tracks[i].catalog.id), ['1', '4', '1'])
  assert.deepEqual(state.imported.map(item => item.id), [copy.id])
  assert.deepEqual(JSON.parse(memory.get(key)), [copy, unknown])
  assert.equal(player.removeImportedPlaylist(copy.id), true)
  assert.deepEqual(JSON.parse(memory.get(key)), [unknown])
  player.saveImportedPlaylist(pages.get(1))
  assert.deepEqual(state.imported.map(item => item.id), [list.id])
  assert.deepEqual(usePlayerStore(createPinia()).state.imported.map(item => item.id), [list.id])
})

test('重启保留占位标记，当前曲和重复队列定位跳过这些位置', async (t) => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const pages = new Map()
  addPlaylistPages(pages, 4)
  memory.set('miraiMusic.publicPlaylists.v1', JSON.stringify([pages.get(1)]))
  const localId = 'a'.repeat(32)
  const localKey = `local:${localId}`
  const preferences = {
    version: 1,
    settings: { rememberPlayback: true },
    queue: ['netease:2', 'netease:4', 'netease:3', localKey, 'netease:4'],
    recent: ['netease:3'],
    catalogTracks: [{ title: '曲目信息暂不可用', artist: '未知歌手', cover: 'https://p1.music.126.net/cover.jpg',
      catalog: { platform: 'netease', id: '3', sourceUrl: 'https://music.163.com/song?id=3', metadataUnavailable: true } }],
    localTracks: [{ title: '旧本机文件', localAudio: { localId, available: false } }],
  }
  const preferencesKey = 'miraiMusic.preferences.v1'
  memory.set(preferencesKey, JSON.stringify({ ...preferences, current: { key: 'netease:3', time: 42 } }))
  const first = usePlayerStore(createPinia())
  assert.equal(first.state.idx, -1, '旧缓存的占位曲目不恢复为当前曲')
  assert.deepEqual(first.state.queue.map(index => first.tracks[index].catalog?.id ?? first.tracks[index].localAudio.localId), ['4', localId, '4'])
  assert.equal(first.state.imported[0].count, 4, '歌单原位仍保留')
  assert.equal(first.savePreferences(), true)
  const saved = JSON.parse(memory.get(preferencesKey))
  assert.equal(saved.catalogTracks.find(track => track.catalog.id === '3').catalog.metadataUnavailable, true)

  memory.set(preferencesKey, JSON.stringify({ ...preferences, current: { key: 'netease:4', time: 19, queuePosition: 4 } }))
  const second = usePlayerStore(createPinia())
  assert.equal(second.tracks[second.state.idx].catalog.id, '4')
  assert.equal(second.state.queuePosition, 2, '重复曲目定位到过滤后的原有队列位置')
  assert.equal(second.state.resumeTime, 19)
})

test('播放方式脱离曲目记忆即时保存，非法字段独立回退且无需重写曲库', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const key = 'miraiMusic.playerControls.v1'
  const prefs = 'miraiMusic.preferences.v1'
  const previous = JSON.stringify({ version: 1, settings: { rememberPlayback: false }, volume: 26 })
  memory.set(prefs, previous)
  const first = usePlayerStore(createPinia())
  assert.equal(first.state.shuffle, false)
  assert.equal(first.state.repeat, 0)
  first.state.sorts.ard = 'dur'
  first.state.sorts.lib = 'artist'
  first.state.lyricView.showTranslation = false
  for (const repeat of [1, 2, 0, 1]) {
    first.state.shuffle = !first.state.shuffle
    first.state.repeat = repeat
    const { state } = usePlayerStore(createPinia())
    assert.equal(state.shuffle, first.state.shuffle)
    assert.equal(state.repeat, repeat)
    assert.equal(state.settings.rememberPlayback, false)
    assert.equal(state.playing, false)
    assert.equal(state.lyricView.showTranslation, false)
    assert.deepEqual(state.sorts, { ard: 'dur', lib: 'artist' })
    assert.equal(memory.get(prefs), previous)
  }
  memory.set(key, JSON.stringify({ shuffle: 'true', repeat: 3, lyricView: { reading: 1 }, sorts: { lib: 'title', ard: 'x', unknown: 'dur' } }))
  const { state } = usePlayerStore(createPinia())
  assert.deepEqual([state.shuffle, state.repeat, state.lyricView.reading, state.vol], [false, 0, false, 26])
  assert.deepEqual(state.sorts, { lib: 'title' })
  memory.set(key, '{')
  assert.equal(usePlayerStore(createPinia()).state.repeat, 0)
})

// 生成含发行版本、歌手、专辑及封面的酷狗样本，额外字段模拟不应落盘的登录信息。
function cloudPlaylist(id, size = 1, offset = 0) {
  const tracks = Array.from({ length: size }, (_, index) => {
    const number = offset + index + 1
    const hash = number.toString(16).padStart(32, '0')
    return {
      platform: 'kugou', id: hash, kugouAlbumAudioId: String(number + 11000000),
      title: '已确认的酷狗歌曲 ' + number, artists: ['测试歌手'], album: '完整测试专辑',
      artistRefs: [{ id: '1234', name: '测试歌手', token: 'transient-secret' }],
      albumRef: { id: '90587', name: '完整测试专辑' }, durationMs: 218000,
      coverUrl: 'https://imge.kugou.com/stdmusic/400/20261130/' + hash + '.jpg',
      sourceUrl: 'https://example.test/audio?token=transient-secret', cookie: 'transient-secret',
    }
  })
  return { platform: 'kugou', id, title: '同名歌单', sourceUrl: '', coverUrl: null,
    pageNum: 1, pageSize: size || 1, total: size, tracks, sessionId: 'transient-secret' }
}

test('酷狗扫码的 29 张歌单和 3000 首歌曲一次写入，重启恢复且不调用公开歌单接口', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const player = usePlayerStore(createPinia())
  const key = 'miraiMusic.publicPlaylists.v1'
  player.setLinkedProfile('kugou', { userId: '805', displayName: '扫码样本', syncedAt: 1 })
  const writes = []
  // 以 UTF-16 模拟有限容量的本机存储，并记录实际执行的批量写入次数。
  localStorage.setItem = (name, text) => {
    const bytes = Buffer.byteLength(text, 'utf16le')
    if (bytes > 5 * 1024 * 1024) throw new DOMException('partial', 'QuotaExceededError')
    writes.push({ name, bytes })
    memory.set(name, text)
  }
  const lists = Array.from({ length: 29 }, (_, index) =>
    cloudPlaylist(`cloudlist:805:${index % 2}:${index + 1}`, index === 28 ? 200 : 100, index * 100))
  lists[0].favoriteOwnerId = '805'
  lists[1].favoriteOwnerId = '999'
  lists[1].coverUrl = 'https://imge.kugou.com/cover.jpg?token=transient-secret'
  lists[1].accountSource = { token: 'transient-secret' }
  player.saveKugouQrPlaylists('805', lists)
  assert.deepEqual(writes.map(item => item.name), [key])
  t.diagnostic('扫码歌单样本占用 ' + writes[0].bytes + ' 字节（UTF-16）')
  assert.equal(memory.get(key).includes('transient-secret'), false)
  const snapshot = JSON.parse(memory.get(key))
  assert.equal(snapshot[0].favoriteOwnerId, '805')
  assert.equal(snapshot[1].favoriteOwnerId, undefined)
  assert.equal(snapshot[0].sourceUrl, '')
  assert.equal(snapshot[0].tracks[0].sourceUrl, 'https://www.kugou.com/song/#hash=' + lists[0].tracks[0].id)
  const restored = usePlayerStore(createPinia())
  for (const store of [player, restored]) {
    assert.deepEqual(store.state.imported.map(list => list.id), lists.map(list => 'kugou:' + list.id))
    assert.equal(store.profileTracks('kugou', '805').length, 3000)
    assert.equal(store.tracks.length, 3000)
    assert.equal(store.tracks[store.state.imported.at(-1).trackIndices.at(-1)].catalog.kugouAlbumAudioId, '11003000')
    await store.refreshImportedPlaylist(store.state.imported[0].id, AbortSignal.abort())
  }
  assert.equal(writes.length, 1)
  assert.equal(restored.state.playing, false)
})

test('重扫按云歌单编号更新，缺失歌单、同名歌单和原生授权互不覆盖', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const key = 'miraiMusic.publicPlaylists.v1'
  const owner = { userId: '805', displayName: '酷狗账号', syncedAt: 1 }
  const first = cloudPlaylist('cloudlist:805:0:88')
  const second = cloudPlaylist('cloudlist:805:1:88', 2)
  const third = cloudPlaylist('cloudlist:805:0:89', 0)
  const native = { ...cloudPlaylist('concept:kugou:cloudlist:805:0:88'),
    accountSource: { uid: '805', edition: 'concept', reference: 'kugou:cloudlist:805:0:88' } }
  const original = [{ ...cloudPlaylist('88'), sourceUrl: 'https://www.kugou.com/playlist/88' }, native]
  memory.set(key, JSON.stringify(original))
  const player = usePlayerStore(createPinia())
  const { state } = player
  player.setLinkedProfile('kugou', { ...owner, avatarUrl: 'http://imge.kugou.com/kugouicon/{size}/1.jpg' })
  player.saveKugouQrPlaylists('805', [first, second, third])
  const retained = JSON.parse(memory.get(key))[3]
  state.customPl = state.imported[2]
  player.saveKugouQrPlaylists('805', [first])
  const updated = { ...first, title: '新名称', total: 2, pageSize: 2, tracks: [...first.tracks, ...first.tracks] }
  player.saveKugouQrPlaylists('805', [third, updated])
  assert.deepEqual(state.imported.map(list => list.id), [...original, third, second, first].map(list => 'kugou:' + list.id))
  assert.equal(state.customPl.name, '新名称')
  assert.deepEqual(state.customPl.trackIndices, [0, 0])
  assert.deepEqual(JSON.parse(memory.get(key)).slice(0, 2), original)
  assert.deepEqual(JSON.parse(memory.get(key))[3], retained)
  player.setLinkedProfile('kugou', { ...owner, syncedAt: 2, avatarUrl: null })
  assert.equal(state.linkedProfiles.kugou.avatarUrl, 'https://imge.kugou.com/kugouicon/165/1.jpg')
  player.setLinkedProfile('kugou', { ...owner, userId: '806', syncedAt: 3 })
  assert.equal(state.linkedProfiles.kugou.avatarUrl, null)
  assert.throws(() => player.saveKugouQrPlaylists('805', [first]), /切换/)
  const other = cloudPlaylist('cloudlist:806:0:88')
  player.saveKugouQrPlaylists('806', [other])
  assert.equal(state.imported.length, 6)
  assert.equal(player.removeImportedPlaylist('kugou:' + other.id), true)
  assert.equal(state.customPl.name, '新名称')
  assert.equal(usePlayerStore(createPinia()).state.imported.length, 5)
})

// 模拟先勾选靠后的歌单，重启后再补选前面的歌单，目录以外和未勾选的副本保持不动。
test('酷狗扫码逐张导入按目录补位，重选仅覆盖相同账号和编号的歌单', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const key = 'miraiMusic.publicPlaylists.v1'
  const owner = { userId: '805', displayName: '扫码样本', syncedAt: 1 }
  const first = cloudPlaylist('cloudlist:805:0:88')
  const middle = cloudPlaylist('cloudlist:805:1:88', 2)
  const last = cloudPlaylist('cloudlist:805:0:90', 3)
  const outside = cloudPlaylist('cloudlist:805:0:99')
  const other = cloudPlaylist('cloudlist:806:0:88')
  const directory = Object.freeze([first.id, 'cloudlist:805:0:89', middle.id, last.id])
  const player = usePlayerStore(createPinia())
  player.setLinkedProfile('kugou', owner)
  player.saveKugouQrPlaylists('805', [last], directory)
  assert.deepEqual(JSON.parse(memory.get(key)).map(item => item.id), [last.id])
  const pages = new Map()
  addPlaylistPages(pages, 1)
  player.saveImportedPlaylist(pages.get(1))
  player.saveKugouQrPlaylists('805', [outside])
  player.setLinkedProfile('kugou', { ...owner, userId: '806' })
  player.saveKugouQrPlaylists('806', [other], [other.id])
  const [previous, netease, absent, separate] = JSON.parse(memory.get(key))
  player.setLinkedProfile('kugou', owner)
  const restored = usePlayerStore(createPinia())
  restored.saveKugouQrPlaylists('805', [middle], directory)
  restored.saveKugouQrPlaylists('805', [first], directory)
  restored.saveKugouQrPlaylists('805', [{ ...middle, title: '重选后更新' }], directory)
  const saved = JSON.parse(memory.get(key))
  assert.deepEqual(saved.map(item => item.id), [first.id, netease.id, outside.id, other.id, middle.id, last.id])
  assert.deepEqual(saved.slice(1, 4), [netease, absent, separate])
  assert.deepEqual(saved[5], previous)
  assert.equal(saved[4].title, '重选后更新')
  assert.deepEqual([0, 4, 5].map(i => saved[i].profilePosition.index), [0, 2, 3])
  assert.deepEqual(restored.state.imported.map(list => list.id), saved.map(list => list.platform + ':' + list.id))
  const before = memory.get(key)
  for (const invalid of [[], [last.id], [first.id, first.id], [first.id, other.id]]) {
    assert.throws(() => restored.saveKugouQrPlaylists('805', [first], invalid), /目录/)
  }
  assert.equal(memory.get(key), before)
})

// 旧扫码快照中的曲名可能来自文件名，同平台公开歌单和桌面版副本仍使用原始曲名。
test('重启只清理酷狗扫码歌单的音频后缀，保留括号、其他来源和原始存储', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const key = 'miraiMusic.publicPlaylists.v1'
  const qr = cloudPlaylist('cloudlist:805:0:88', 3)
  qr.tracks[0].title = '歌曲（现场版）.mp3'
  qr.tracks[1].title = '歌曲 (Live).FLAC'
  qr.tracks[2].title = '歌曲.mp3（翻唱）'
  const shared = cloudPlaylist('88', 1, 3)
  const native = cloudPlaylist('concept:kugou:cloudlist:805:0:88', 1, 4)
  const pages = new Map()
  addPlaylistPages(pages, 1)
  const others = [shared, native, pages.get(1)]
  for (const list of others) list.tracks[0].title = '保留原名.mp3'
  const before = JSON.stringify([qr, ...others])
  memory.set(key, before)
  const player = usePlayerStore(createPinia())
  assert.deepEqual(player.tracks.map(track => track.title),
    ['歌曲（现场版）', '歌曲 (Live)', '歌曲.mp3（翻唱）', ...others.map(() => '保留原名.mp3')])
  assert.equal(memory.get(key), before)
})

test('收藏源屏蔽的歌曲按原位置保存，不生成曲目链接，也不能移用其他歌单的占位编号', async t => {
  useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const player = usePlayerStore(createPinia())
  player.setLinkedProfile('kugou', { userId: '805', displayName: '扫码样本', syncedAt: 1 })
  const list = cloudPlaylist('cloudlist:805:1:9', 46)
  list.tracks[0] = { ...list.tracks[0], id: 'unavailable:805:1:9:1', metadataUnavailable: true }
  list.tracks[17] = { ...list.tracks[17], id: 'unavailable:805:1:9:18', metadataUnavailable: true }
  player.saveKugouQrPlaylists('805', [list])
  const restored = usePlayerStore(createPinia())
  const indices = restored.state.imported[0].trackIndices
  assert.equal(indices.length, 46)
  for (const position of [0, 17]) {
    const track = restored.tracks[indices[position]]
    assert.equal(track.catalog.metadataUnavailable, true)
    assert.equal(track.catalog.sourceUrl, '')
    assert.equal(track.title, '此歌曲暂不可用')
  }
  assert.equal(restored.tracks[indices[1]].title, list.tracks[1].title)
  assert.throws(() => player.saveKugouQrPlaylists('805', [{ ...list, id: 'cloudlist:805:1:10' }]), /酷狗/)
  list.tracks[0].metadataUnavailable = false
  assert.throws(() => player.saveKugouQrPlaylists('805', [list]), /酷狗/)
})

test('酷狗扫码批次校验或存储失败时不写入部分歌单，也不改变原有曲库', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const player = usePlayerStore(createPinia())
  player.setLinkedProfile('kugou', { userId: '805', displayName: '扫码样本', syncedAt: 1 })
  const first = cloudPlaylist('cloudlist:805:0:1')
  const next = cloudPlaylist('cloudlist:805:0:2', 3)
  player.saveKugouQrPlaylists('805', [first])
  const before = new Map(memory)
  const view = player.state.imported
  for (const bad of [
    next, { ...first, total: 2 }, { ...first, hasMore: true }, { ...first, platform: 'netease' },
    { ...first, id: 'cloudlist:806:0:1' }, { ...first, id: 'cloudlist:805:2:1' },
    { ...first, id: 'cloudlist:805:0:0' }, { ...first, tracks: [{ ...first.tracks[0], id: 'invalid' }] },
  ]) assert.throws(() => player.saveKugouQrPlaylists('805', [next, bad]), /酷狗/)
  // 模拟真实容量超限异常，不清理其他已保存的用户数据。
  localStorage.setItem = () => { throw new DOMException('full', 'QuotaExceededError') }
  assert.throws(() => player.saveKugouQrPlaylists('805', [next]), /空间不足/)
  assert.deepEqual(memory, before)
  assert.equal(player.state.imported, view)
  assert.equal(player.tracks.length, 1)
})

test('长队列只更新进度，重启保留重复曲目位置，旧进度不会覆盖下一份快照', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const player = usePlayerStore(createPinia())
  const songs = Array.from({ length: 700 }, (_, index) => ({
    platform: 'netease', id: String(index + 1), title: '测试曲目 ' + index, artists: ['测试歌手'],
    durationMs: 210000, sourceUrl: 'https://example.test/song/' + (index + 1),
    coverUrl: 'https://example.test/cover.jpg',
  }))
  const indices = player.registerCatalogTracks(songs)
  player.state.settings.rememberPlayback = true
  player.state.queue = [...indices, indices[0]]
  player.state.queuePosition = indices.length
  player.state.idx = indices[0]
  player.state.t = 3
  const prefs = 'miraiMusic.preferences.v1'
  const progress = 'miraiMusic.playbackProgress.v1'
  assert.ok(player.savePreferences())
  const initial = memory.get(prefs)
  for (const time of [10, 20, 7]) {
    player.state.t = time
    assert.ok(player.savePlaybackProgress())
    assert.equal(memory.get(prefs), initial)
    assert.ok(memory.get(progress).length < 128)
  }
  const restored = usePlayerStore(createPinia())
  assert.equal(restored.state.t, 7)
  assert.equal(restored.state.queuePosition, 700)
  assert.equal(restored.state.playing, false)
  player.state.queuePosition = 0
  player.state.t = 1
  assert.ok(player.savePreferences())
  assert.equal(usePlayerStore(createPinia()).state.t, 1)
  memory.set(progress, '{')
  assert.equal(usePlayerStore(createPinia()).state.t, 1)
  const write = localStorage.setItem
  localStorage.setItem = (key, value) => {
    if (key === progress) throw new Error('进度记录不可写')
    write(key, value)
  }
  player.state.t = 22
  assert.ok(player.savePlaybackProgress())
  assert.equal(usePlayerStore(createPinia()).state.t, 22)
  player.state.settings.rememberPlayback = false
  assert.ok(player.savePreferences())
  player.state.t = 45
  assert.ok(player.savePlaybackProgress())
  assert.equal(usePlayerStore(createPinia()).state.idx, -1)
})
