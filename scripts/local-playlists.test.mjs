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
        entry: fileURLToPath(
          new URL('../src/stores/player.ts', import.meta.url)
        ),
        formats: ['es'],
      },
      rollupOptions: { external: externals },
      write: false,
    },
  })
  const entry = bundle.output.find(
    item => item.type === 'chunk' && item.isEntry
  )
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
const thirdLocalId = 'c'.repeat(32)
const playlistsKey = 'miraiMusic.localPlaylists.v1'
const sidebarKey = 'miraiMusic.sidebarPlaylistOrder.v1'
const importedKey = 'miraiMusic.publicPlaylists.v1'
const preferencesKey = 'miraiMusic.preferences.v1'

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

function catalogRecord(id, title, extra = {}) {
  return {
    id,
    platform: 'netease',
    title,
    artists: ['在线歌手'],
    album: '在线专辑',
    durationMs: 120_000,
    coverUrl: null,
    sourceUrl: `https://music.163.com/song?id=${id}`,
    ...extra,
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
    catalogRecord('123', '在线歌曲'),
  ])
  const created = await first.createCustomPlaylist(localIndex)
  assert.equal(created.saved, true)
  const playlist = created.playlist
  assert.match(playlist.id, /^custom:/)
  assert.equal(playlist.count, 1)
  const added = await first.addTracksToCustomPlaylist(playlist.id, [
    catalogIndex,
  ])
  assert.equal(added.added, 1)
  assert.equal(added.saved, true)
  const existing = await first.addTracksToCustomPlaylist(playlist.id, [
    catalogIndex,
  ])
  assert.equal(existing.added, 0)
  assert.equal(existing.existing, 1)
  assert.equal(playlist.count, 2)
  assert.equal(
    (await first.renameCustomPlaylist(playlist.id, '通勤歌单')).saved,
    true
  )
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
  assert.equal(second.tracks[restored.trackIndices[1]].catalog.id, '123')
})

test('自建歌单可移除曲目和删除，损坏条目不会阻止启动', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [firstIndex, secondIndex] = first.registerLocalTracks([
    localRecord(localId, '第一首'),
    localRecord(otherLocalId, '第二首'),
  ])
  const playlist = (await first.createCustomPlaylist(firstIndex)).playlist
  assert.equal(
    (await first.addTracksToCustomPlaylist(playlist.id, [secondIndex])).added,
    1
  )
  assert.equal(
    (await first.removeTrackFromCustomPlaylist(playlist.id, firstIndex))
      .removed,
    true
  )
  assert.equal(playlist.count, 1)
  assert.deepEqual(playlist.trackIndices, [secondIndex])
  assert.equal((await first.removeCustomPlaylist(playlist.id)).removed, true)
  assert.equal(first.state.myLists.length, 0)
  assert.deepEqual(JSON.parse(memory.get(playlistsKey)), [])

  memory.set(
    playlistsKey,
    JSON.stringify([
      {
        id: 'custom:00000000-0000-4000-8000-000000000000',
        name: '',
        tracks: [],
      },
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
  const created = await first.createCustomPlaylist([a, b, a])
  assert.equal(created.saved, true)
  const playlist = created.playlist
  assert.equal(playlist.count, 2)
  assert.deepEqual(playlist.trackIndices, [a, b])
  assert.deepEqual(
    await first.addTracksToCustomPlaylist(playlist.id, [b, c, 999999]),
    {
      added: 1,
      existing: 1,
      skipped: 1,
      saved: true,
      reason: 'unsupported',
    }
  )
  assert.equal(playlist.count, 3)
  assert.equal(
    await first.addTracksToCustomPlaylist('custom:none', [a]),
    undefined
  )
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
})

test('不可保存曲目会被跳过，写入失败时返回明确的保存状态', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [localIndex] = first.registerLocalTracks([
    localRecord(localId, '本地歌曲'),
  ])
  const [browserIndex] = first.registerLocalTracks([
    {
      ...localRecord('browser-1', '网页临时文件'),
      available: true,
    },
  ])
  const manualIndex =
    first.tracks.push({
      title: '手动登记',
      artist: '未知歌手',
      album: '—',
      dur: 0,
      cover: '/images/music-placeholder.svg',
      q: '手动登记',
      glow: 'rgba(110,140,255,.55)',
      mine: true,
    }) - 1
  const rejected = await first.createCustomPlaylist([browserIndex])
  assert.equal(rejected.playlist, undefined)
  assert.equal(rejected.saved, false)
  assert.equal(rejected.reason, 'unsupported')
  assert.equal(rejected.skipped, 1)
  assert.equal(first.state.myLists.length, 0)

  const mixed = await first.createCustomPlaylist([
    localIndex,
    browserIndex,
    manualIndex,
  ])
  assert.equal(mixed.playlist.count, 1)
  assert.equal(mixed.saved, true)
  assert.equal(mixed.skipped, 2)
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey))[0].tracks.map(track => track.title),
    ['本地歌曲']
  )
  const rejectedAdd = await first.addTracksToCustomPlaylist(mixed.playlist.id, [
    browserIndex,
    manualIndex,
  ])
  assert.equal(rejectedAdd.added, 0)
  assert.equal(rejectedAdd.skipped, 2)
  assert.equal(rejectedAdd.reason, 'unsupported')

  const originalSetItem = globalThis.localStorage.setItem
  globalThis.localStorage.setItem = () => {
    throw new Error('quota exceeded')
  }
  const failed = await first.addTracksToCustomPlaylist(mixed.playlist.id, [
    first.registerLocalTracks([localRecord(otherLocalId, '另一首')])[0],
  ])
  assert.equal(failed.added, 0)
  assert.equal(failed.saved, false)
  assert.equal(failed.reason, 'storage')
  const failedCreate = await first.createCustomPlaylist()
  assert.equal(failedCreate.saved, false)
  assert.equal(failedCreate.reason, 'storage')
  assert.equal(failedCreate.playlist, undefined)
  assert.equal(first.state.myLists.length, 1)
  assert.deepEqual(mixed.playlist.trackIndices, [localIndex])
  globalThis.localStorage.setItem = originalSetItem
  const retry = await first.addTracksToCustomPlaylist(mixed.playlist.id, [
    first.registerLocalTracks([localRecord(otherLocalId, '另一首')])[0],
  ])
  assert.equal(retry.added, 1)
  assert.equal(retry.saved, true)
  assert.equal(usePlayerStore(createPinia()).state.myLists[0].count, 2)
})

test('恢复时会用完整快照升级占位曲目，并过滤重复和损坏记录', async t => {
  const memory = useMemoryStorage(t)
  memory.set(
    preferencesKey,
    JSON.stringify({
      version: 1,
      settings: {},
      catalogTracks: [
        {
          title: '占位标题',
          artist: '未知歌手',
          album: '—',
          dur: 0,
          cover: '/images/music-placeholder.svg',
          q: '网易云音乐',
          glow: 'rgba(110,140,255,.55)',
          catalog: {
            platform: 'netease',
            id: '777',
            sourceUrl: 'https://music.163.com/song?id=777',
            metadataUnavailable: true,
          },
        },
      ],
      localTracks: [],
    })
  )
  const invalid = Array.from({ length: 200 }, () => ({
    id: 'bad',
    name: '损坏',
    tracks: [],
  }))
  const duplicateId = 'custom:11111111-1111-4111-8111-111111111111'
  const saved = [
    ...invalid,
    {
      id: duplicateId,
      name: '先出现的歌单',
      tracks: [
        {
          title: '完整标题',
          artist: '在线歌手',
          artists: ['在线歌手'],
          album: '在线专辑',
          dur: 60,
          cover: 'https://example.test/cover.jpg',
          q: '网易云音乐',
          glow: 'rgba(110,140,255,.55)',
          catalog: {
            platform: 'netease',
            id: '777',
            sourceUrl: 'https://music.163.com/song?id=777',
          },
        },
      ],
    },
    { id: duplicateId, name: '重复的歌单', tracks: [] },
  ]
  memory.set(playlistsKey, JSON.stringify(saved))
  const { usePlayerStore } = await loadPlayerStore()
  const store = usePlayerStore(createPinia())
  assert.equal(store.state.myLists.length, 1)
  assert.equal(store.state.myLists[0].name, '先出现的歌单')
  assert.equal(store.state.myLists[0].count, 1)
  const index = store.state.myLists[0].trackIndices[0]
  assert.equal(store.tracks[index].title, '完整标题')
  assert.equal(store.tracks[index].catalog.metadataUnavailable, undefined)
  assert.equal(store.tracks[index].dur, 60)
})

test('自建歌单和歌单内曲目可重排并持久化顺序', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const first = usePlayerStore(createPinia())
  const [a, b, c] = first.registerLocalTracks([
    localRecord('a'.repeat(32), '第一首'),
    localRecord('b'.repeat(32), '第二首'),
    localRecord('c'.repeat(32), '第三首'),
  ])
  const p1 = (await first.createCustomPlaylist([a, b])).playlist
  const p2 = (await first.createCustomPlaylist([c])).playlist
  assert.equal((await first.moveCustomPlaylist(1, 0)).moved, true)
  assert.deepEqual(
    first.state.myLists.map(item => item.name),
    [p2.name, p1.name]
  )
  assert.equal((await first.moveCustomPlaylistTrack(p1.id, 0, 2)).moved, true)
  assert.deepEqual(p1.trackIndices, [b, a])
  assert.equal((await first.moveCustomPlaylistTrack(p1.id, 0, 1)).moved, false)
  assert.equal((await first.moveCustomPlaylistTrack(p1.id, 9, 0)).moved, false)
  assert.equal((await first.moveCustomPlaylist(9, 0)).moved, false)
  assert.deepEqual(p1.trackIndices, [b, a])
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey)).map(item => item.name),
    [p2.name, p1.name]
  )

  const second = usePlayerStore(createPinia())
  assert.deepEqual(
    second.state.myLists.map(item => item.name),
    [p2.name, p1.name]
  )
  assert.deepEqual(
    second.state.myLists[1].trackIndices.map(
      index => second.tracks[index].title
    ),
    ['第二首', '第一首']
  )
  assert.equal((await second.moveSidebarPlaylist(1, 0)).moved, true)
  assert.equal(memory.has(sidebarKey), false)
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey)).map(item => item.id),
    [p1.id, p2.id]
  )
})

// 只读取展示顺序，验证每项仍指向当前实际歌单。
function sidebarIds(store) {
  return store.sidebarPlaylists.map(list => list.id)
}

test('自建、同名导入和旧副本可混排，重启、更新、增删不更改导入顺序', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const copy = 'uni:94023973-8753-4401-a2ec-11961c20f292'
  memory.set(
    'miraiMusic.uniPlaylists.v1',
    JSON.stringify([
      {
        id: copy,
        document: {
          format: 'tuneweave_uni_playlist_v1',
          name: '旧副本',
          items: [],
        },
      },
    ])
  )
  const first = usePlayerStore(createPinia())
  const own = (await first.createCustomPlaylist()).playlist.id
  const album = { platform: 'netease', id: '81', title: '通勤', tracks: [] }
  const a = first.saveImportedPlaylist(album).id
  const b = first.saveImportedPlaylist({ ...album, platform: 'kugou' }).id
  const local = memory.get(playlistsKey)
  const imported = memory.get(importedKey)
  assert.deepEqual(sidebarIds(first), [own, a, b, copy])
  assert.deepEqual(await first.moveSidebarPlaylist(1, 2), {
    moved: false,
    saved: true,
  })
  assert.equal(memory.has(sidebarKey), false)
  first.state.customPl = first.state.imported[1]
  assert.deepEqual(await first.moveSidebarPlaylist(2, 0), {
    moved: true,
    saved: true,
  })
  assert.equal(first.sidebarPlaylists[0], first.state.customPl)
  assert.equal((await first.moveSidebarPlaylist(2, 4)).moved, true)
  assert.deepEqual(sidebarIds(first), [b, own, copy, a])
  assert.deepEqual(JSON.parse(memory.get(sidebarKey)), [b, own, copy, a])
  assert.equal(memory.get(playlistsKey), local)
  assert.equal(memory.get(importedKey), imported)

  const second = usePlayerStore(createPinia())
  assert.deepEqual(sidebarIds(second), [b, own, copy, a])
  second.saveImportedPlaylist({ ...album, title: '更新后的歌单' })
  assert.equal(second.sidebarPlaylists[3].name, '更新后的歌单')
  await second.renameCustomPlaylist(own, '自建改名')
  assert.equal(second.sidebarPlaylists[1].name, '自建改名')
  const next = (await second.createCustomPlaylist()).playlist.id
  const added = second.saveImportedPlaylist({ ...album, id: '82' }).id
  assert.deepEqual(sidebarIds(second), [b, own, copy, a, next, added])
  assert.equal(second.removeImportedPlaylist(b), true)
  assert.equal(second.removeImportedPlaylist(copy), true)
  assert.equal((await second.removeCustomPlaylist(own)).removed, true)
  assert.deepEqual(JSON.parse(memory.get(sidebarKey)), [a])
  second.saveImportedPlaylist({ ...album, platform: 'kugou' })
  assert.deepEqual(sidebarIds(usePlayerStore(createPinia())), [
    a,
    next,
    added,
    b,
  ])
})

test('侧栏忽略缺失或重复编号，写满时保留原序，跨窗口按最新相邻项移动', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const a = 'netease:1'
  const b = 'netease:2'
  const c = 'netease:3'
  const saved = JSON.stringify([b, null, b, '已删除', a])
  memory.set(sidebarKey, saved)
  memory.set(
    importedKey,
    JSON.stringify(
      ['1', '2', '3'].map(id => ({
        platform: 'netease',
        id,
        title: id,
        tracks: [],
      }))
    )
  )
  const first = usePlayerStore(createPinia())
  const second = usePlayerStore(createPinia())
  assert.deepEqual(sidebarIds(first), [b, a, c])
  assert.equal(memory.get(sidebarKey), saved)
  const write = localStorage.setItem
  localStorage.setItem = (key, value) => {
    if (key === sidebarKey) throw new Error('quota')
    write(key, value)
  }
  assert.deepEqual(await first.moveSidebarPlaylist(2, 0), {
    moved: false,
    saved: false,
  })
  assert.deepEqual(sidebarIds(first), [b, a, c])
  assert.equal(memory.get(sidebarKey), saved)
  localStorage.setItem = write
  assert.equal((await first.moveSidebarPlaylist(2, 0)).moved, true)
  assert.deepEqual(sidebarIds(first), [c, b, a])
  // 第二个窗口尚未收到存储事件，将它看到的 a 放到 b 前，保留另一窗口已置顶的 c。
  assert.equal((await second.moveSidebarPlaylist(1, 0)).moved, true)
  assert.deepEqual(sidebarIds(second), [c, a, b])
  assert.deepEqual(JSON.parse(memory.get(sidebarKey)), [c, a, b])

  memory.set(sidebarKey, '[invalid')
  const restored = usePlayerStore(createPinia())
  assert.deepEqual(sidebarIds(restored), [a, b, c])
  assert.equal(memory.get(sidebarKey), '[invalid')
  assert.equal((await restored.moveSidebarPlaylist(1, 0)).moved, true)
  assert.deepEqual(JSON.parse(memory.get(sidebarKey)), [b, a, c])
})

test('重命名、删除、移除与两种排序写入失败时均保持原列表和选中详情', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const store = usePlayerStore(createPinia())
  const indices = store.registerLocalTracks([
    localRecord(localId, '甲'),
    localRecord(otherLocalId, '乙'),
  ])
  const list = (await store.createCustomPlaylist(indices)).playlist
  await store.createCustomPlaylist()
  store.state.customPl = store.state.myLists[0]
  const before = memory.get(playlistsKey)
  const order = store.state.myLists.map(item => item.id)
  const write = localStorage.setItem
  localStorage.setItem = () => {
    throw new Error('quota')
  }
  assert.deepEqual(await store.renameCustomPlaylist(list.id, '修改失败'), {
    saved: false,
    renamed: false,
  })
  assert.equal(
    (await store.moveCustomPlaylistTrack(list.id, 0, 2)).moved,
    false
  )
  assert.equal((await store.moveCustomPlaylist(0, 2)).moved, false)
  assert.deepEqual(
    await store.removeTrackFromCustomPlaylist(list.id, indices[0]),
    { saved: false, removed: false }
  )
  assert.deepEqual(await store.removeCustomPlaylist(list.id), {
    saved: false,
    removed: false,
  })
  assert.deepEqual(
    store.state.myLists.map(item => item.id),
    order
  )
  assert.equal(store.state.customPl.name, '新建歌单 1')
  assert.deepEqual(store.state.customPl.trackIndices, indices)
  assert.equal(memory.get(playlistsKey), before)
  localStorage.setItem = write
  assert.equal(
    (await store.renameCustomPlaylist(list.id, '重试成功')).renamed,
    true
  )
  assert.equal(store.state.customPl.name, '重试成功')
})

test('未收到 storage 事件时按最新快照追加，保留另一窗口的新建、改名和删除', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  const a = usePlayerStore(createPinia())
  const b = usePlayerStore(createPinia())
  const [i] = a.registerLocalTracks([localRecord(localId, '甲')])
  const [j] = b.registerLocalTracks([localRecord(otherLocalId, '乙')])
  const one = (await a.createCustomPlaylist(i)).playlist
  const two = (await b.createCustomPlaylist(j)).playlist
  assert.notEqual(one.name, two.name)
  await a.renameCustomPlaylist(one.id, '已改名')
  await b.addTracksToCustomPlaylist(one.id, [j])
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey)).map(p => [
      p.name,
      p.tracks.map(track => track.title),
    ]),
    [
      ['已改名', ['甲', '乙']],
      [two.name, ['乙']],
    ]
  )
  await a.removeCustomPlaylist(one.id)
  assert.equal(await b.addTracksToCustomPlaylist(one.id, [j]), undefined)
  assert.deepEqual(
    b.state.myLists.map(p => p.id),
    [two.id]
  )
  assert.deepEqual(
    JSON.parse(memory.get(playlistsKey)).map(p => p.id),
    [two.id]
  )
})

test('整份歌单无法读取时禁止覆盖，存储恢复后可以继续操作', async t => {
  const memory = useMemoryStorage(t)
  const { usePlayerStore } = await loadPlayerStore()
  memory.set(playlistsKey, '[invalid')
  const store = usePlayerStore(createPinia())
  assert.equal((await store.createCustomPlaylist()).saved, false)
  assert.equal(memory.get(playlistsKey), '[invalid')
  memory.set(playlistsKey, '[]')
  assert.equal((await store.createCustomPlaylist()).saved, true)
})
