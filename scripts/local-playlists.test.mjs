import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createPinia } from 'pinia'
import { build } from 'vite'

// 加载真实播放器 store，使用 Node 中的内存存储模拟浏览器重启。
async function loadPlayerStore() {
  const externals = ['pinia', 'vue', '@vueuse/core']
  const [bundle] = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: {
      alias: { '@': fileURLToPath(new URL('../src/', import.meta.url)) },
    },
    build: {
      lib: {
        entry: fileURLToPath(new URL('../src/stores/player.ts', import.meta.url)),
        formats: ['es'],
      },
      rollupOptions: { external: externals },
      write: false,
    },
  })
  const entry = bundle.output.find(item => item.type === 'chunk' && item.isEntry)
  const code = entry.code.replace(
    /from\s*(["'])([^"']+)\1/g,
    (match, _quote, id) =>
      externals.includes(id)
        ? `from ${JSON.stringify(import.meta.resolve(id))}`
        : match
  )
  return import(
    'data:text/javascript;base64,' + Buffer.from(code).toString('base64')
  )
}

// 为每个重启测试提供独立内存存储，结束时归还原有全局对象。
function useMemoryStorage(t) {
  const memory = new Map()
  const globals = {
    location: new URL('http://127.0.0.1:1420'),
    localStorage: {
      getItem: key => memory.get(key) ?? null,
      setItem: (key, value) => memory.set(key, value),
    },
  }
  for (const [key, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
    Object.defineProperty(globalThis, key, { value, configurable: true })
  }
  return memory
}

const localId = 'a'.repeat(32)
const otherLocalId = 'b'.repeat(32)
const playlistsKey = 'miraiMusic.localPlaylists.v1'

function localRecord(id, title) {
  return {
    id,
    title,
    artist: '本地歌手',
    album: '本地专辑',
    fileName: title + '.flac',
    format: 'flac',
    bytes: 128,
    available: true,
    status: 'full',
  }
}

test('自建歌单可加入本地曲目和在线曲目，重命名并在重启后恢复', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [localIndex] = first.registerLocalTracks([
    localRecord(localId, '本地歌曲'),
  ])
  const [catalogIndex] = first.registerCatalogTracks([
    {
      id: '123',
      platform: 'netease',
      title: '在线歌曲',
      artists: ['在线歌手'],
      album: '在线专辑',
      durationMs: 120_000,
      coverUrl: null,
      sourceUrl: 'https://music.163.com/song?id=123',
    },
  ])
  const playlist = first.createCustomPlaylist(localIndex)
  assert.match(playlist.id, /^custom:/)
  assert.equal(playlist.count, 1)
  assert.equal(
    first.addTrackToCustomPlaylist(playlist.id, catalogIndex),
    'added'
  )
  assert.equal(
    first.addTrackToCustomPlaylist(playlist.id, catalogIndex),
    'existing'
  )
  assert.equal(playlist.count, 2)
  assert.equal(first.renameCustomPlaylist(playlist.id, '通勤歌单'), true)
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey)).map(item => [
      item.name,
      item.tracks.length,
      item.tracks.map(track => track.title),
    ]),
    [['通勤歌单', 2, ['本地歌曲', '在线歌曲']]]
  )

  const second = usePlayerStore(createPinia())
  assert.equal(second.state.myLists.length, 1)
  const restored = second.state.myLists[0]
  assert.equal(restored.id, playlist.id)
  assert.equal(restored.name, '通勤歌单')
  assert.equal(restored.count, 2)
  assert.deepEqual(
    restored.trackIndices.map(index => second.tracks[index].title),
    ['本地歌曲', '在线歌曲']
  )
  assert.equal(
    second.tracks[restored.trackIndices[0]].localAudio.localId,
    localId
  )
  assert.equal(
    second.tracks[restored.trackIndices[1]].catalog.id,
    '123'
  )
})

test('自建歌单可移除曲目和删除，损坏条目不会阻止启动', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [firstIndex, secondIndex] = first.registerLocalTracks([
    localRecord(localId, '第一首'),
    localRecord(otherLocalId, '第二首'),
  ])
  const playlist = first.createCustomPlaylist(firstIndex)
  assert.equal(first.addTrackToCustomPlaylist(playlist.id, secondIndex), 'added')
  assert.equal(
    first.removeTrackFromCustomPlaylist(playlist.id, firstIndex),
    true
  )
  assert.equal(playlist.count, 1)
  assert.deepEqual(playlist.trackIndices, [secondIndex])
  assert.equal(first.removeCustomPlaylist(playlist.id), true)
  assert.equal(first.state.myLists.length, 0)
  assert.deepEqual(JSON.parse(memory.get(playlistsKey)), [])

  memory.set(
    playlistsKey,
    JSON.stringify([
      { id: 'custom:00000000-0000-4000-8000-000000000000', name: '', tracks: [] },
      { id: 'bad', name: '无效', tracks: [] },
      {
        id: 'custom:11111111-1111-4111-8111-111111111111',
        name: '保留歌单',
        tracks: [
          { title: '缺地址', catalog: { platform: 'netease', id: '1' } },
          {
            title: '有效在线曲',
            artist: '歌手',
            cover: 'https://example.test/cover.jpg',
            catalog: {
              platform: 'netease',
              id: '456',
              sourceUrl: 'https://music.163.com/song?id=456',
            },
          },
        ],
      },
    ])
  )
  const second = usePlayerStore(createPinia())
  assert.equal(second.state.myLists.length, 1)
  assert.equal(second.state.myLists[0].name, '保留歌单')
  assert.equal(second.state.myLists[0].count, 1)
  assert.equal(
    second.tracks[second.state.myLists[0].trackIndices[0]].catalog.id,
    '456'
  )
})

test('批量新建和批量添加自建歌单会去重且保存到本地', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [a, b, c] = first.registerLocalTracks([
    localRecord('a'.repeat(32), '第一首'),
    localRecord('b'.repeat(32), '第二首'),
    localRecord('c'.repeat(32), '第三首'),
  ])
  const playlist = first.createCustomPlaylist([a, b, a])
  assert.equal(playlist.count, 2)
  assert.deepEqual(playlist.trackIndices, [a, b])
  assert.deepEqual(
    first.addTracksToCustomPlaylist(playlist.id, [b, c, 999999]),
    { added: 1, existing: 1 }
  )
  assert.equal(playlist.count, 3)
  assert.equal(first.addTrackToCustomPlaylist(playlist.id, 999999), 'missing')
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey))[0].tracks.map(track => track.title),
    ['第一首', '第二首', '第三首']
  )

  const second = usePlayerStore(createPinia())
  const restored = second.state.myLists[0]
  assert.equal(restored.count, 3)
  assert.deepEqual(
    restored.trackIndices.map(index => second.tracks[index].title),
    ['第一首', '第二首', '第三首']
  )
  assert.equal(second.addTracksToCustomPlaylist('custom:none', [a]), undefined)
})
