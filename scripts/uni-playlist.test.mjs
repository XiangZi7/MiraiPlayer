import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

const source = await readFile(new URL('../src/services/player/uni-playlist.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText
const { createUniPlaylist, normalizeUniPlaylist, parseUniPlaylist, uniPlaylistTracks, uniPlaylistMaxBytes } =
  await import('data:text/javascript;base64,' + Buffer.from(compiled).toString('base64'))

// 固定 TuneWeave 序列化夹具，模拟已有歌单、保留的重复项和上游快照附带的来源。
function fixture() {
  const refs = ['netease:301', 'qq:003OUlho2HcRHC', 'netease:301', 'kuwo:7157184', 'migu:1000086339', 'soda:7304719759323564095']
  return {
    format: 'tuneweave_uni_playlist_v1', id: 'portable-document-1', name: '交换合辑', description: '',
    item_count: refs.length, created_at_ms: 1, updated_at_ms: 2, extensions: { duplicates_preserved: true },
    items: refs.map((source_ref, position) => ({
      id: `portable-entry-0${position}`, position, kind: 'track', source_ref, added_at_ms: 2,
      snapshot: {
        title: '歌曲' + position, artists: ['歌手'], album: null, duration_ms: 180000,
        cover_url: 'https://untrusted.example/cover?signature=volatile', version_tags: ['live'], isrc: null,
        extensions: { available_qualities: ['lossless'], playable: true, canonical_ref: source_ref },
      },
      extensions: { import_source_index: 0, import_source_type: 'playlist', import_source_ref: 'netease:633' },
    })),
  }
}

test('互通文档读取、导出时保持原始身份、顺序和重复项，同时仅保留展示字段', () => {
  const input = fixture()
  const document = parseUniPlaylist('\uFEFF' + JSON.stringify(input))
  assert.equal(document.id, input.id)
  assert.deepEqual(document.items.map(({ id, source_ref }) => ({ id, source_ref })),
    input.items.map(({ id, source_ref }) => ({ id, source_ref })))
  assert.deepEqual(normalizeUniPlaylist(document), document)
  assert.doesNotMatch(JSON.stringify(document), /signature|untrusted|lossless|netease:633/)
  const tracks = uniPlaylistTracks(document)
  assert.deepEqual(tracks.map(({ platform, id }) => `${platform}:${id}`), input.items.map(item => item.source_ref))
  assert.ok(tracks.every(track => track.sourceUrl.startsWith('https://') && track.coverUrl === null))
  assert.equal(tracks.at(-1).sourceUrl, 'https://www.qishui.com/track/7304719759323564095')
})

test('非法版本、类型、来源、顺序和超大文件会整体拒绝', () => {
  for (const [change, expected] of [
    [document => { document.format = 'future' }, /v1/],
    [document => { document.items[1].position = 0 }, /顺序/],
    [document => { document.items[1].id = document.items[0].id }, /编号/],
    [document => { document.items[1].kind = 'radio_station' }, /歌曲/],
    [document => { document.items[1].source_ref = 'kuwo:fm:359' }, /曲目编号/],
    [document => { document.items[1].source_ref = 'kugou:366367' }, /曲目编号/],
    [document => { document.items[1].source_ref = 'bilibili:au714785' }, /曲目编号/],
    [document => { document.items[1].source_ref = 'soda:123' }, /曲目编号/],
    [document => { document.items[1].source_ref = 'https://example.test/clip' }, /曲目编号/],
    [document => { document.items[1].snapshot.url = 'blob:demo' }, /未知/],
    [document => { document.items[1].snapshot.artists = ['长'.repeat(100)] }, /过长/],
    [document => { document.items[1].added_at_ms = 3 }, /时间/],
  ]) {
    const input = fixture()
    change(input)
    assert.throws(() => parseUniPlaylist(JSON.stringify(input)), expected)
  }
  assert.throws(() => parseUniPlaylist(' '.repeat(uniPlaylistMaxBytes + 1)), /4 MiB/)
  const oversized = fixture()
  oversized.items = Array(3001).fill(oversized.items[0])
  oversized.item_count = oversized.items.length
  assert.throws(() => normalizeUniPlaylist(oversized), /3000 首/)
})

test('从普通队列导出时跳过本地文件和不能互通的标识，同时保留重复项', () => {
  const track = {
    catalog: { platform: 'netease', id: '301' }, title: '标题\n长', artist: '歌手', album: '专辑',
    dur: 180, cover: 'https://example.test/audio?signature=volatile',
  }
  const output = createUniPlaylist('新的歌单', [track, { ...track, localAudio: { localId: 'a'.repeat(32) } }, track,
    { ...track, catalog: { platform: 'soda', id: '7304719759323564095' } },
    { ...track, catalog: { platform: 'kugou', id: '0123456789abcdef'.repeat(2), kugouAlbumAudioId: '321' } }])
  assert.equal(output.omitted, 2)
  assert.deepEqual(output.document.items.map(({ position, source_ref }) => [position, source_ref]),
    [[0, 'netease:301'], [1, 'netease:301'], [2, 'soda:7304719759323564095']])
  assert.notEqual(output.document.items[0].id, output.document.items[1].id)
  assert.deepEqual(parseUniPlaylist(JSON.stringify(output.document)), output.document)
  assert.doesNotMatch(JSON.stringify(output.document), /signature|localId/)
})
