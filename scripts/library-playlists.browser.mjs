import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 运行 node scripts/library-playlists.browser.mjs，可单独使用 --local-only、--local-transition-only 或 --replay-gain-only。
// MIRAI_TEST_BROWSER 可指定 Chromium 浏览器，MIRAI_TEST_OUTPUT_DIR 可指定截图目录。
const platforms = { netease: '网易云音乐', kugou: '酷狗音乐', kuwo: '酷我音乐' }
const publicIds = { netease: ['3779629', '3778678'], kugou: ['9095716', '9183003'], kuwo: ['1082685104', '2952464073'] }
const popularIds = Object.fromEntries(Object.keys(platforms).map((platform, index) => [
  platform, Array.from({ length: 8 }, (_, cardIndex) => String(74101 + index * 100 + cardIndex)),
]))
const covers = ['pop-stage', 'pop-hero-pinkwave', 'pop-library', 'pop-hero-tealtwin',
  'pop-radio', 'pop-hero-mirai-blade', 'pop-hero-minttwin', 'pop-hero-whitehair']
const playlistNames = ['秋日逃离｜藏在街头的 Lo-Fi 回忆', '夜晚收音机',
  '风吹过海边之前｜适合黄昏、晚霞和散步的日系独立歌单', '日常听觉档案',
  '午后放空｜温柔爵士和氛围配乐', '城市漫游指南', '摇滚进行时', '假日电影配乐']
const stationRadarIds = new Set(['5300458264', '5320167908', '5362359247'])
const favoritePlaylistId = '71001'
const favoriteTrackId = favoritePlaylistId + '1'
const dailyPlaylistId = '71003'
const similarTrackId = '710021'
const captureNeteaseHome = process.env.MIRAI_CAPTURE_NETEASE_HOME === '1'
const outputDir = resolve(process.env.MIRAI_TEST_OUTPUT_DIR || '.tmp')
const hot = { value: 'hot', label: '热门' }
const browseFilters = {
  netease: { categoryOrders: true, orders: [hot],
    categories: [{ value: '民谣', label: '民谣' }, { value: '摇滚', label: '摇滚' }] },
  kuwo: { categoryOrders: false, orders: [hot, { value: 'new', label: '最新' }],
    categories: [{ value: '392', label: '民谣' }, { value: '389', label: '摇滚' }] },
  kugou: { categoryOrders: false, categories: [], orders: [
    { value: 'hot', label: '最热' }, { value: 'recommended', label: '推荐' },
    { value: 'collected', label: '热藏' }, { value: 'rising', label: '飙升' },
  ] },
}
const titles = new Map()
const requests = []
const slowSearch = Promise.withResolvers()
const delayedFm = Promise.withResolvers()
let delayPrivateFm = false
let allowRecentHistory = false
let allowPodcasts = false
let accountLibraryFixture
let failedSearch = false
let legacyNeteaseHome = false

// 测试接口使用真实分页和标识格式，跨平台的搜索结果可以使用相同 ID。
function playlist(platform, id, title, pageNum = 1, pageSize = 100) {
  const sourceUrl = 'https://example.test/' + platform + '/playlists/' + id
  return { platform, id, title, pageNum, pageSize, total: 1, coverUrl: null, sourceUrl,
    tracks: [{ platform, id: id + '1', title: '歌曲 ' + title, artists: ['测试歌手'], album: null,
      durationMs: 164000, coverUrl: null, sourceUrl }] }
}

// 模拟一次平台失败和一个可控的迟到响应，保留真实路由、Axios 和 Pinia。
async function mockPlatform(method, url, headers, postData) {
  const [, platform, api, first, last, mode] = url.pathname.replace('/api/v1', '').split('/')
  if (method === 'OPTIONS') return [204]
  const pageNum = Number(url.searchParams.get('pageNum') || 1)
  const pageSize = Number(url.searchParams.get('pageSize') || 20)
  const query = url.searchParams.get('q')
  const category = url.searchParams.get('category')
  const order = url.searchParams.get('order') || 'hot'
  const hasAuthorization = Object.keys(headers).some(name => name.toLowerCase() === 'authorization')
  const historyOptIn = url.searchParams.get('history') === 'true'
  const libraryOptIn = url.searchParams.get('library') === 'true'
  const payload = first === 'library' && postData ? JSON.parse(postData) : undefined
  requests.push({ method, platform, api, first, last, mode, pageNum, pageSize, query, category, order, hasAuthorization, historyOptIn, libraryOptIn, payload })
  if (platform === 'platforms' && api === 'account-recommendations')
    return [200, { netease: ['heartbeat', 'private-fm'] }]
  if (platform === 'platforms' && api === 'recent-history')
    return allowRecentHistory ? [200, ['netease']] : [404, { detail: 'Not Found' }]
  if (platform === 'platforms' && api === 'podcasts')
    return allowPodcasts ? [200, ['netease']] : [404, { detail: 'Not Found' }]
  if (platform === 'platforms' && api === 'account-library')
    return accountLibraryFixture ? [200, [{ platform: 'netease', playlistRead: true, playlistCreate: true,
      playlistRename: true, playlistTrackAdd: true, playlistTrackRemove: true, playlistTrackReorder: true }]] : [404, { detail: 'Not Found' }]
  if (platform === 'platforms') return [200, Object.keys(platforms)]
  if (platform === 'netease' && api === 'auth' && first === 'library') {
    if (!hasAuthorization || !accountLibraryFixture) return [401, { detail: { code: 'login_required' } }]
    const { playlists, tracks } = accountLibraryFixture
    if (!mode && method === 'GET') return [200, { platform, pageNum, pageSize, hasMore: false, playlists }]
    if (!mode && method === 'POST') {
      const created = { id: '87012', title: payload.title, coverUrl: null, trackCount: 0, owned: true, editable: true, visibility: payload.visibility }
      playlists.push(created)
      return [201, { playlist: created, changed: true }]
    }
    const item = playlists.find(playlist => playlist.id === mode)
    if (!item) return [404, { detail: { code: 'not_found' } }]
    if (method === 'GET') {
      const items = tracks.get(mode) ?? []
      return [200, { platform, playlist: item, pageNum, pageSize, total: items.length, hasMore: false,
        orderRevision: (accountLibraryFixture.orderChanged && pageSize === 100 ? 'b' : 'a').repeat(64),
        trackIds: items.map(track => track.id), tracks: items }]
    }
    if (url.pathname.endsWith('/rename')) item.title = payload.title
    else if (url.pathname.endsWith('/tracks/order')) {
      const items = tracks.get(mode) ?? []
      const byId = new Map(items.map(track => [track.id, track]))
      tracks.set(mode, payload.trackIds.map(id => byId.get(id)))
    }
    else if (url.pathname.endsWith('/tracks')) {
      const items = tracks.get(mode) ?? []
      tracks.set(mode, items.filter(track => !payload.trackIds.includes(track.id)))
      item.trackCount = tracks.get(mode).length
      if (accountLibraryFixture.uncertainWrite) return [502, { detail: { code: 'playlist_write_unconfirmed' } }]
    }
    return [200, { playlist: item, changed: true }]
  }
  if (platform === 'netease' && api === 'podcasts') {
    const podcast = { id: '411', title: '公开播客样本', creator: '播客主播', category: '音乐',
      programCount: 21, sourceUrl: 'https://music.163.com/djradio?id=411', description: '节目样本', coverUrl: null }
    if (!first) return [200, { platform, pageNum, pageSize, hasMore: false, items: [podcast] }]
    const program = { id: pageNum === 1 ? '41101' : '41102', title: pageNum === 1 ? '播客第一期' : '下一页节目',
      publishedAt: 1769000000000, durationMs: 127000, sourceUrl: 'https://music.163.com/program?id=41101',
      track: playlist(platform, '91000', '节目音源').tracks[0] }
    return [200, { platform, pageNum, pageSize, podcast, hasMore: pageNum === 1, total: 21, items: [program] }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'qr' && method === 'POST') {
    if (last === 'cancel') return [204]
    if (last === 'status') return [200, { platform, status: 'waiting' }]
    return [200, { platform, status: 'waiting', sessionId: (historyOptIn ? 'H' : 'R').repeat(43),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      qrCodeUrl: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'history' && last === 'recent') {
    if (!hasAuthorization) return [401, { detail: { code: 'login_required' } }]
    const items = ['71010', '71009'].map((id, index) => ({
      track: playlist(platform, id, '账号历史样本').tracks[0],
      playedAt: index === 0 ? 1769000000000 : null,
    }))
    return [200, { platform, items }]
  }
  if (platform === 'netease' && api === 'auth' && first === 'recommendations' && last === 'daily') {
    return [200, playlist(platform, dailyPlaylistId, '账号每日推荐测试').tracks]
  }
  if (platform === 'netease' && api === 'auth' && first === 'recommendations' && last === 'modes') {
    if (!hasAuthorization) return [401, { detail: { code: 'login_required' } }]
    if (mode === 'heartbeat')
      return [200, ['71005', '71004'].flatMap(id => playlist(platform, id, '官方心动示例').tracks)]
    if (mode === 'private-fm') {
      if (delayPrivateFm) {
        await delayedFm.promise
        return [200, playlist(platform, '71008', '过期的私人 FM 批次').tracks]
      }
      return [200, ['71007', '71006'].flatMap(id => playlist(platform, id, '私人 FM 示例').tracks)]
    }
  }
  if (api === 'playlists' && first === 'filters') {
    return [200, { platform, ...browseFilters[platform] }]
  }
  if (api === 'search' && first === 'playlists') {
    if (query === '迟到') await slowSearch.promise
    if (query === '雨天' && !failedSearch) {
      failedSearch = true
      return [502, { detail: { code: 'upstream_error' } }]
    }
    const id = '81001'
    const title = platforms[platform] + ' ' + query + '测试结果'
    titles.set(platform + ':' + id, title)
    return [200, { platform, pageNum, pageSize, total: 1, playlists: [{ id, title, coverUrl: null, trackCount: 1 }] }]
  }
  if (api === 'playlists' && first === 'popular') {
    const selectedCategory = browseFilters[platform].categories.find(choice => choice.value === category)
    const selectedOrder = browseFilters[platform].orders.find(choice => choice.value === order)
    if (!selectedOrder || (category && !selectedCategory) || (platform === 'kuwo' && category && order !== 'hot')) {
      return [422, { detail: { code: 'unsupported_playlist_filters' } }]
    }
    const filtered = selectedCategory || order !== 'hot'
    const ids = filtered ? [popularIds[platform][0] + '3'] : pageNum === 1
      ? popularIds[platform].slice(0, pageSize) : [popularIds[platform][0] + '2']
    const playlists = ids.map((id, index) => {
      const title = filtered ? `${platforms[platform]}${selectedCategory?.label || '全部'}${selectedOrder.label}测试歌单`
        : pageNum === 1 ? playlistNames[index] : `${platforms[platform]}热门歌单 ${pageNum}-${index + 1}`
      titles.set(`${platform}:${id}`, title)
      return { id, title, coverUrl: `${origin}/images/${covers[index]}.webp`, trackCount: index === 3 ? null : 24 + index * 9 }
    })
    return [200, { platform, pageNum, pageSize, total: filtered ? 1 : null, hasMore: !filtered && pageNum === 1, playlists }]
  }
  if (platform === 'netease' && api === 'playlists' && first === 'recommended') {
    // 旧服务把推荐入口当作需要数字编号的普通歌单路由。
    if (legacyNeteaseHome) return [422, { detail: [{ loc: ['path', 'playlistId'], type: 'string_pattern_mismatch' }] }]
    return [200, popularIds.netease.slice(0, pageSize).map((id, index) => {
      const title = playlistNames[index]
      titles.set(`${platform}:${id}`, title)
      return { id, title, coverUrl: `${origin}/images/${covers[index]}.webp`, trackCount: 24 + index * 9 }
    })]
  }
  if (api === 'playlists') {
    const title = titles.get(platform + ':' + first) ||
      platforms[platform] + '公开歌单 ' + (publicIds[platform].indexOf(first) + 1)
    return [200, playlist(platform, first, title, pageNum, pageSize)]
  }
  if (platform === 'netease' && api === 'tracks' && first === favoriteTrackId && !last) {
    return [200, playlist(platform, favoritePlaylistId, '公开红心歌单').tracks[0]]
  }
  if (platform === 'netease' && api === 'tracks' && last === 'similar' &&
      (first === favoriteTrackId || first === dailyPlaylistId + '1')) {
    const related = playlist(platform, '71002', '相似歌曲测试').tracks[0]
    return [200, [related, related]]
  }
  if (api === 'tracks' && last === 'playback') {
    return [200, { status: 'unavailable', url: null, quality: null,
      sourceUrl: 'https://music.163.com/song?id=' + first }]
  }
  if (api === 'tracks' && last === 'lyrics') {
    if (platform === 'netease' && first === '865101')
      return [200, { lrc: '[00:00.00]原文样本', translatedLrc: '[00:00.00]译文样本',
        yrc: '[0,3000](0,3000,0)原文样本', yrlrc: '[00:00.00]romanized sample' }]
    return [200, { lrc: '', translatedLrc: '' }]
  }
  return [404, { detail: 'Not Found' }]
}

let server
let browser
let exited
let launchError
let origin = 'http://127.0.0.1:1420'
let nextId = 0
const pending = new Map()
const interceptors = new Map()
const errors = []

// 媒体数据经过真正的浏览器 WAV 解码，原生票据和文件选择使用隔离的 IPC 夹具。
const localAudioWav = Buffer.alloc(44 + 8000 * 30 * 2)
localAudioWav.write('RIFF', 0)
localAudioWav.writeUInt32LE(localAudioWav.length - 8, 4)
localAudioWav.write('WAVEfmt ', 8)
localAudioWav.writeUInt32LE(16, 16)
localAudioWav.writeUInt16LE(1, 20)
localAudioWav.writeUInt16LE(1, 22)
localAudioWav.writeUInt32LE(8000, 24)
localAudioWav.writeUInt32LE(16000, 28)
localAudioWav.writeUInt16LE(2, 32)
localAudioWav.writeUInt16LE(16, 34)
localAudioWav.write('data', 36)
localAudioWav.writeUInt32LE(localAudioWav.length - 44, 40)
for (let i = 0; i < (localAudioWav.length - 44) / 2; i++)
  localAudioWav.writeInt16LE(Math.round(7000 * Math.sin(i * Math.PI * 2 * 440 / 8000)), 44 + i * 2)

// 使用不同真实波形和非整渲染块长度，另备不兼容速率的媒体供回退测试。
function transitionWav(rate, frames, level) {
  const data = Buffer.alloc(44 + frames * 2)
  localAudioWav.copy(data, 0, 0, 44)
  data.writeUInt32LE(data.length - 8, 4)
  data.writeUInt32LE(rate, 24)
  data.writeUInt32LE(rate * 2, 28)
  data.writeUInt32LE(data.length - 44, 40)
  for (let frame = 0; frame < frames; frame++)
    data.writeInt16LE(Math.round(level + 2200 * Math.sin(frame * Math.PI * 2 * 440 / rate)), 44 + frame * 2)
  return data
}

const transitionWavs = {
  a: transitionWav(48000, 48000 * 6 + 17, 7200),
  c: transitionWav(48000, 48000 * 3 + 51, -6200),
  d: transitionWav(44100, 44100 * 7 + 29, 8400),
}

// 用确定的 PCM 和校验位构造标准 FLAC，让 Chromium 验证真实媒体和增益节点。
function replayGainFlac() {
  const rate = 8000
  const blockSize = 256
  const blocks = 320
  const stream = Buffer.alloc(34)
  stream.writeUInt16BE(blockSize, 0)
  stream.writeUInt16BE(blockSize, 2)
  stream.writeBigUInt64BE((BigInt(rate) << 44n) | (15n << 36n) | BigInt(blockSize * blocks), 10)
  const littleEndian = value => Buffer.from([value & 255, value >> 8 & 255, value >> 16 & 255, value >> 24 & 255])
  const text = value => Buffer.concat([littleEndian(Buffer.byteLength(value)), Buffer.from(value)])
  const comment = Buffer.concat([text('Mirai'), littleEndian(2), text('REPLAYGAIN_TRACK_GAIN=-6 dB'), text('REPLAYGAIN_TRACK_PEAK=0.22')])
  const frames = [Buffer.from([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 34]), stream,
    Buffer.from([0x84, comment.length >> 16, comment.length >> 8 & 255, comment.length & 255]), comment]
  const crc = (bytes, bits, polynomial) => {
    let value = 0
    const topBit = 1 << (bits - 1)
    const mask = (1 << bits) - 1
    for (const byte of bytes) {
      value ^= byte << (bits - 8)
      for (let bit = 0; bit < 8; bit++) value = ((value << 1) ^ (value & topBit ? polynomial : 0)) & mask
    }
    return value
  }
  for (let frame = 0; frame < blocks; frame++) {
    const number = frame < 128 ? [frame] : [0xc0 | frame >> 6, 0x80 | frame & 63]
    const header = Buffer.from([0xff, 0xf8, 0x60, 0x08, ...number, blockSize - 1])
    const data = Buffer.alloc(1 + blockSize * 2)
    data[0] = 2
    for (let offset = 0; offset < blockSize; offset++) {
      const sample = frame * blockSize + offset
      data.writeInt16BE(Math.round(7000 * Math.sin(sample * Math.PI * 2 * 440 / rate)), 1 + offset * 2)
    }
    const payload = Buffer.concat([header, Buffer.from([crc(header, 8, 0x07)]), data])
    const end = crc(payload, 16, 0x8005)
    frames.push(payload, Buffer.from([end >> 8, end & 255]))
  }
  return Buffer.concat(frames)
}
let localAudioFlac

// 读取进入与离开响度 GainNode 的真实 Web Audio 样本，分析输出保持静音。
function installReplayGainProbe() {
  const originalSource = AudioContext.prototype.createMediaElementSource
  window.replayGainProbe = null
  AudioContext.prototype.createMediaElementSource = function (element) {
    const source = originalSource.call(this, element)
    const connect = source.connect.bind(source)
    source.connect = (output, ...args) => {
      if (output instanceof GainNode && !window.replayGainProbe) {
        const before = this.createAnalyser()
        const after = this.createAnalyser()
        const mute = this.createGain()
        before.fftSize = after.fftSize = 512
        mute.gain.value = 0
        connect(before)
        output.connect(after)
        before.connect(mute)
        after.connect(mute)
        mute.connect(this.destination)
        const rms = analyzer => {
          const samples = new Float32Array(analyzer.fftSize)
          analyzer.getFloatTimeDomainData(samples)
          return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)
        }
        window.replayGainProbe = { output, ratio: () => rms(before) > 0.01 ? rms(after) / rms(before) : 0 }
      }
      return connect(output, ...args)
    }
    return source
  }
}

function installLocalAudioIpc(format = 'wav', transition = false) {
  const track = { id: 'a'.repeat(32), title: '本机测试 ' + format.toUpperCase(), artist: null, album: null, fileName: 'test.' + format,
    format, bytes: 480044, available: true, status: null }
  const current = () => ({ ...track, available: !sessionStorage.getItem('test-local-moved'),
    fileName: sessionStorage.getItem('test-local-relocated') ? 'relocated.wav' : track.fileName })
  const preview = { ...track, id: 'b'.repeat(32), title: '试听下载样本', format: 'wav', status: 'preview' }
  const second = { ...track, id: 'c'.repeat(32), title: '衔接测试 WAV', fileName: 'second.wav' }
  const fallback = { ...track, id: 'd'.repeat(32), title: '常规播放 WAV', fileName: 'fallback.wav' }
  const localTracks = () => transition ? [current(), second, fallback] : [current()]
  const downloaded = { key: 'test-preview', platform: 'netease', id: '6681', title: preview.title,
    artist: '测试歌手', album: '', fileName: 'download.wav', bytes: track.bytes, status: 'preview', quality: null }
  const callbacks = new Map()
  let callbackId = 0
  window.isTauri = true
  window.localAudioIpc = { opens: [], picks: [], downloads: [], relocations: [], mediaUpdates: [], cancelRelocation: true, moveBeforeNextOpen: false }
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) {
      if (format !== 'flac' && !transition) return 1
      callbacks.set(++callbackId, callback)
      return callbackId
    },
    convertFileSrc(ticket, protocol) {
      if (protocol !== 'mirai-local-audio' || !/^[abcd]{32}$/.test(ticket)) throw new Error('无效测试票据')
      return location.origin + '/mirai-test-local-audio/' + ticket
    },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') {
        if ((format === 'flac' || transition) && args.event === 'settings-change') {
          window.localAudioIpc.setNormalize = value => callbacks.get(args.handler)?.({
            payload: { kind: 'setting', key: 'normalize', value },
          })
          window.localAudioIpc.apply = settings => callbacks.get(args.handler)?.({
            payload: { kind: 'apply', settings, npOpen: false },
          })
        }
        return args.handler
      }
      if (command === 'list_local_audio_tracks')
        return sessionStorage.getItem('test-local-picked') ? localTracks() : []
      if (command === 'update_system_media_session') {
        window.localAudioIpc.mediaUpdates.push(args.playback)
        return null
      }
      if (command === 'pick_local_audio_tracks') {
        window.localAudioIpc.picks.push(args.kind)
        if (args.kind === 'folder') return { tracks: [], skippedCount: 0 }
        sessionStorage.setItem('test-local-picked', 'true')
        return { tracks: localTracks(), skippedCount: 0 }
      }
      if (command === 'relocate_local_audio_track') {
        window.localAudioIpc.relocations.push(args)
        if (args.id !== track.id || current().available) throw new Error('不可重新定位该曲目')
        if (window.localAudioIpc.cancelRelocation) return null
        sessionStorage.removeItem('test-local-moved')
        sessionStorage.setItem('test-local-relocated', 'true')
        return current()
      }
      if (command === 'list_downloads') return [downloaded]
      if (command === 'download_catalog_track') {
        const ticket = Promise.withResolvers()
        window.localAudioIpc.downloads.push({ id: args.taskId, ticket, input: args.input })
        args.onProgress.onmessage({ receivedBytes: 0, totalBytes: null })
        args.onProgress.onmessage({ receivedBytes: 512, totalBytes: 1024 })
        return ticket.promise
      }
      if (command === 'cancel_catalog_download') {
        const task = window.localAudioIpc.downloads.find(item => item.id === args.taskId)
        task?.ticket.reject('原生下载已取消')
        return !!task
      }
      if (command === 'register_downloaded_local_audio' && args.key === downloaded.key) return preview
      if (command !== 'open_local_audio') return null
      if (args.id !== preview.id && !localTracks().some(item => item.id === args.id)) throw new Error('本机清单没有这份音频')
      window.localAudioIpc.opens.push(args.id)
      if (args.id === track.id && window.localAudioIpc.moveBeforeNextOpen) {
        window.localAudioIpc.moveBeforeNextOpen = false
        sessionStorage.setItem('test-local-moved', 'true')
      }
      if (args.id === track.id && !current().available) return null
      if (args.id === track.id && format === 'flac')
        return { ticket: args.id, replayGain: { gainDb: -6, peak: 0.22 } }
      return args.id
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// 在真实图的输出节点旁路测量波形，记录调度参数而不替换 Web Audio 节点或解码。
function installLocalTransitionProbe() {
  const OriginalContext = window.AudioContext
  const start = AudioBufferSourceNode.prototype.start
  const stop = AudioBufferSourceNode.prototype.stop
  const connect = AudioNode.prototype.connect
  const origins = new WeakMap()
  const outputs = new WeakMap()
  window.AudioContext = class extends OriginalContext {
    constructor(options) { super({ ...options, sampleRate: 48000 }) }
  }
  const sinks = new WeakMap()
  for (const target of [HTMLMediaElement.prototype, window.AudioContext.prototype]) {
    Object.defineProperty(target, 'sinkId', { configurable: true, get() { return sinks.get(this) ?? '' } })
    Object.defineProperty(target, 'setSinkId', { configurable: true, async value(id) { sinks.set(this, id) } })
  }
  Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => [
    { deviceId: 'pcm-speaker', label: 'PCM 测试音箱', kind: 'audiooutput' },
  ] })
  const probe = { starts: [], activeAudio: undefined, rms() {
    const analyser = outputs.get(this.activeAudio)
    if (!analyser) return 0
    const samples = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(samples)
    return Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length)
  } }
  window.localTransitionProbe = probe
  AudioBufferSourceNode.prototype.start = function (when, offset, duration) {
    const record = { when, offset, duration, voice: Math.sign(this.buffer?.getChannelData(0)[0] ?? 0), stopped: false }
    probe.starts.push(record)
    probe.activeAudio = this.context
    origins.set(this, record)
    return start.call(this, when, offset, duration)
  }
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const record = origins.get(this)
    if (record) record.stopped = true
    return stop.call(this, ...args)
  }
  AudioNode.prototype.connect = function (target, ...args) {
    if (this instanceof GainNode && target === this.context.destination) {
      let analyser = outputs.get(this.context)
      if (!analyser) {
        analyser = this.context.createAnalyser()
        outputs.set(this.context, analyser)
      }
      connect.call(this, analyser)
    }
    return connect.call(this, target, ...args)
  }
}

// 模拟已启动的原生酷狗服务，仅对测试账号和指定云歌单提供有快照的真实 IPC 形状。
function installKugouPlaylistIpc() {
  const reference = 'kugou:cloudlist:404:0:11'
  const edition = 'standard'
  const trackSnapshot = 'kugou-cloudlist-v3-' + 'a'.repeat(32)
  const account = { uid: '404', edition, name: '酷狗测试账号', canAddFavorites: true }
  window.kugouPlaylistIpc = { calls: [], changed: false }
  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback() { return 1 },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') return args.handler
      if (command === 'tuneweave_account') return args.platform === 'kugou' ? account : null
      if (command === 'tuneweave_favorites') return { items: [], nextOffset: null, snapshotId: null }
      if (!command.startsWith('tuneweave_kugou_account_playlist')) return null
      if (args.uid !== account.uid || args.edition !== edition) throw new Error('当前账号不匹配')
      window.kugouPlaylistIpc.calls.push([command, args])
      if (command === 'tuneweave_kugou_account_playlists')
        return { uid: account.uid, edition, total: 1, nextOffset: null, snapshotId: '42',
          items: [{ reference, kind: 'created', title: '原生账号歌单样本', trackCount: 61, coverUrl: null }] }
      if (args.reference !== reference || args.offset > 0 && args.snapshotId !== trackSnapshot)
        throw new Error('原生歌单版本不匹配')
      const end = Math.min(61, args.offset + args.limit)
      const tracks = Array.from({ length: end - args.offset }, (_, index) => {
        const position = args.offset + index
        const id = (position + 1).toString(16).padStart(32, '0')
        return { platform: 'kugou', id, title: '账号歌曲 ' + position, artists: ['原生曲库'],
          kugouAlbumAudioId: String(101 + position), album: null, durationMs: 10000, coverUrl: null,
          sourceUrl: 'https://www.kugou.com/song/#hash=' + id }
      })
      return { uid: account.uid, edition, reference, tracks, total: 61, nextOffset: end < 61 ? end : null,
        snapshotId: args.offset && window.kugouPlaylistIpc.changed ? trackSnapshot + 'new' : trackSnapshot }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
}

// Chromium 的调试管道用 NUL 分隔消息，超时时告知正在运行的命令。
function send(method, params = {}, sessionId) {
  if (launchError) throw launchError
  const id = ++nextId
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error(method + ' 超时')), 35000)
    pending.set(id, ({ error, result }) => {
      clearTimeout(timeout)
      pending.delete(id)
      if (error) reject(Error(error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
}


// 使用独立浏览器上下文，测试数据通过应用已有的存储入口载入。
async function open(width, height, theme, profiles, imports = [playlist('kuwo', '660', '本地导入样本')], native = '') {
  const { browserContextId } = await send('Target.createBrowserContext')
  const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true })
  const call = (method, params) => send(method, params, sessionId)
  interceptors.set(sessionId, async ({ requestId, request }) => {
    try {
      if (request.url.includes('/mirai-test-local-audio/')) {
        const flac = native.startsWith('local-replaygain') && request.url.endsWith('/' + 'a'.repeat(32))
        const first = request.url.split('/').at(-1)?.[0]
        const payload = flac ? (localAudioFlac ??= replayGainFlac())
          : (native === 'local-transition' && transitionWavs[first]) || localAudioWav
        const range = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'range')?.[1]
        const span = /^bytes=(\d+)-(\d*)$/.exec(range ?? '')
        const start = span ? Number(span[1]) : 0
        const end = span?.[2] ? Math.min(Number(span[2]), payload.length - 1) : payload.length - 1
        const bytes = payload.subarray(start, end + 1)
        await call('Fetch.fulfillRequest', { requestId, responseCode: span ? 206 : 200,
          responseHeaders: [
            { name: 'Content-Type', value: flac ? 'audio/flac' : 'audio/wav' }, { name: 'Accept-Ranges', value: 'bytes' },
            { name: 'Content-Length', value: String(bytes.length) },
            ...(span ? [{ name: 'Content-Range', value: `bytes ${start}-${end}/${payload.length}` }] : []),
          ],
          body: bytes.toString('base64') })
        return
      }
      const [responseCode, body] = await mockPlatform(request.method, new URL(request.url), request.headers, request.postData)
      await call('Fetch.fulfillRequest', {
        requestId, responseCode,
        responseHeaders: Object.entries({ 'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'accept, authorization, content-type', 'content-type': 'application/json' })
          .map(([name, value]) => ({ name, value })),
        body: body === undefined ? undefined : Buffer.from(JSON.stringify(body)).toString('base64'),
      })
    } catch (error) {
      // Axios 取消旧请求后，Chromium 允许已拦截的请求失效。
      if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message))
        errors.push(error.message)
    }
  })
  await call('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: '*/mirai-test-local-audio/*' }] })
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Page.bringToFront')
  // 同一浏览上下文缩放时保留路由和筛选状态。
  function resize(width, height) {
    return call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
  }
  await resize(width, height)
  // 从浏览器模拟系统减少动态效果，应用中的动效开关继续使用已保存值。
  function reduceMotion() {
    return call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  }
  const setup = {
    'miraiMusic.preferences.v1': { version: 1, settings: { glassStyle: theme, autoUpdate: false, weather: false, normalize: native === 'local-replaygain',
      ...(native === 'local-transition' ? { gapless: true, crossfadeOn: true, crossfade: 1 } : {}) } },
    'miraiMusic.publicPlatformProfiles.v1': profiles,
    'miraiMusic.publicPlaylists.v1': imports,
  }
  const source = "if (location.hostname === '127.0.0.1') { for (const [name, data] of Object.entries(" +
    JSON.stringify(setup) + ")) if (!localStorage.getItem(name)) localStorage.setItem(name, JSON.stringify(data)); }"
  await call('Page.addScriptToEvaluateOnNewDocument', {
    source: source + (native.startsWith('local-replaygain')
      ? `\n(${installLocalAudioIpc})('flac');\n(${installReplayGainProbe})()`
      : native === 'local-transition' ? `\n(${installLocalAudioIpc})('wav', true);\n(${installLocalTransitionProbe})()`
        : native ? '\n(' + (native === 'local' ? installLocalAudioIpc : installKugouPlaylistIpc).toString() + ')()' : ''),
  })
  // 同一会话切换到指定应用路由，保留当前曲库与播放队列。
  function navigate(path) {
    return call('Page.navigate', { url: origin + '/#' + path })
  }
  await navigate('/')

  // 页面断言使用已挂载的真实应用，测试点击通过浏览器输入协议派发。
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }
  async function wait(label, expression) {
    for (const end = Date.now() + 25000; Date.now() < end;) {
      try {
        if (await evaluate(expression)) return
      } catch (error) {
        if (!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) throw error
      }
      await delay(50)
    }
    throw Error(label + '：' + await evaluate('location.hash + " / " + document.body.innerText.slice(-950)') + '\n' + errors.join('\n'))
  }
  async function click(expression) {
    await wait('等待控件', '!!(' + expression + ')')
    await evaluate('(' + expression + ').scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })')
    const inspectPoint = '(() => { const element = ' + expression + '; if (!element) return {};' +
      'const rect = element.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;' +
      'const hit = document.elementFromPoint(x, y); return { x, y, ready: element.contains(hit), ' +
      'hit: hit?.outerHTML.slice(0, 150), target: element.textContent.trim() }; })()'
    let previous
    let point
    let ready = false
    // 首屏横幅会随滚动收起，连续两次命中同一坐标后才发送鼠标事件。
    for (const end = Date.now() + 3500; Date.now() < end;) {
      point = await evaluate(inspectPoint)
      ready = point.ready && previous?.ready &&
        Math.abs(previous.x - point.x) < 0.5 && Math.abs(previous.y - point.y) < 0.5
      if (ready) break
      previous = point
      if (!point.ready)
        await evaluate('(' + expression + ')?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })')
      await delay(65)
    }
    assert.ok(ready, '控件无法点击：' + JSON.stringify(point))
    const button = { x: point.x, y: point.y, button: 'left', clickCount: 1 }
    await call('Input.dispatchMouseEvent', { type: 'mousePressed', ...button })
    await call('Input.dispatchMouseEvent', { type: 'mouseReleased', ...button })
  }
  async function search(query) {
    await evaluate('{ const input = document.querySelector(\'[aria-label="筛选歌单"]\');' +
      'input.focus(); input.value = ' + JSON.stringify(query) + '; input.dispatchEvent(new InputEvent("input", { bubbles: true })); }')
  }

  // 用浏览器键盘事件验证默认按钮行为和菜单焦点，不直接修改页面选择。
  async function key(name) {
    const keyCode = { Enter: 13, Escape: 27, End: 35 }[name]
    const event = { key: name, code: name, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode }
    const character = name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}
    await call('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...character })
    await call('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
  }

  // 截图前等当前可见歌单有实际封面，避免截到占位图或进入过渡。
  async function screenshot(name, coversReady = cards + '.some(card => card.querySelector("img")?.naturalWidth > 0)') {
    await wait('等待歌单封面', coversReady)
    await delay(240)
    const { data } = await call('Page.captureScreenshot', { fromSurface: true })
    await writeFile(resolve(outputDir, `library-playlists-${name}.png`), Buffer.from(data, 'base64'))
  }
  return { evaluate, wait, click, search, key, screenshot, resize, reduceMotion, navigate, reload: () => call('Page.reload') }
}

const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const control = (label, scope = 'document') => '[...((' + scope + ')?.querySelectorAll("button, a") ?? [])].find(element => ' +
  '(element.getAttribute("aria-label") || element.textContent).trim() === ' + JSON.stringify(label) + ')'
const panel = select('[data-panel="playlists"]')
const platformButton = value => select('[aria-label="歌单平台"] [data-slide-value="' + value + '"]')
const homeCards = '[...document.querySelectorAll("#home-recommend-albums [data-card-key]")].map(card => card.dataset.cardKey)'
const cards = '[...document.querySelectorAll(\'[data-panel="playlists"] [aria-label="歌单列表"] .playlist-card\')]'
const hasCard = title => cards + '.some(card => card.textContent.includes(' + JSON.stringify(title) + '))'
const card = title => cards + '.find(card => card.textContent.includes(' + JSON.stringify(title) + '))'
const hasPlaylist = (platform, index = 0) => `!!${select(`[data-panel="playlists"] [data-library-playlist="${popularIds[platform][index]}"]`)}`
const more = select('button[data-card-key="more-playlists"]')
const categoryTrigger = select('[data-panel="playlists"] button[aria-label^="歌单分类"]')
const orderTrigger = select('[data-panel="playlists"] button[aria-label^="歌单排序"]')
const popup = select('[role="listbox"]:not([inert])')
const option = value => select(`[role="listbox"]:not([inert]) [data-choice="${value}"]`)
const reset = control('重置筛选', panel)
const noOverflow = panel + '.scrollWidth <= ' + panel + '.clientWidth + 1'
const list = select('[data-panel="playlists"] [aria-label="歌单列表"]')
const home = select('[data-nav="home"]')
const dailyTile = select('.home-content .daily-tile')
const dailyTitle = select('.daily-tile #daily-tile-title')
const dailyDetail = select('.daily-tile .daily-ghost')
const dailyPreview = select('.daily-tile .daily-rows .daily-row:not(.daily-skeleton)')
const radar = select('.home-content .radar-tile')
const heartbeatTile = select('.home-content .heartbeat-tile')
const chartTile = select('.home-content .chart-tile')
const radioTile = select('.home-content .radio-tile')
const homeCardsAreUnique = `document.querySelectorAll('.home-content .radar-tile').length === 1 &&
  document.querySelectorAll('.home-content .heartbeat-tile').length === 1 &&
  !document.querySelector('[data-netease-shortcuts], [data-netease-radar]')`
const recommendationRail = select('[data-netease-recommended-rail]')
const recommendationPrevious = control('上一页推荐')
const recommendationNext = control('下一页推荐')
const recommendationSingleRow = `(() => {
  const rail = ${recommendationRail}
  if (!rail) return false
  const cards = [...rail.children].map(card => card.getBoundingClientRect())
  return cards.length === ${popularIds.netease.length} &&
    cards.every((card, index) => Math.abs(card.top - cards[0].top) <= 1 &&
      (index === 0 || card.left > cards[index - 1].left)) &&
    rail.scrollWidth > rail.clientWidth + 4 && rail.getBoundingClientRect().right <= innerWidth + 1 &&
    document.documentElement.scrollWidth <= innerWidth + 1
})()`
const recommendationAtStart = `${recommendationRail}?.scrollLeft <= 4 &&
  ${recommendationPrevious}?.getAttribute('aria-disabled') === 'true' &&
  ${recommendationNext}?.getAttribute('aria-disabled') === 'false'`
const recommendationAtEnd = `(() => {
  const rail = ${recommendationRail}
  if (!rail) return false
  const viewport = rail.getBoundingClientRect()
  const last = rail.lastElementChild.getBoundingClientRect()
  return rail.scrollWidth - rail.clientWidth - rail.scrollLeft <= 4 && last.right <= viewport.right + 1 &&
    ${recommendationPrevious}?.getAttribute('aria-disabled') === 'false' &&
    ${recommendationNext}?.getAttribute('aria-disabled') === 'true'
})()`
const homeCoversReady = `!!${recommendationRail} && [...${recommendationRail}.querySelectorAll('img')].some(image => image.naturalWidth > 0)`
const loginDialog = select('dialog[open]')

// 按卡片边界核对宽屏两列独立排布及窄屏顺序堆叠。
function homeLayout(wide) {
  return `(() => {
    const cards = [${dailyTile}, ${heartbeatTile}, ${chartTile}, ${radioTile}, ${radar}]
    if (!cards.every(Boolean)) return false
    const boxes = cards.map(card => card.getBoundingClientRect())
    const [daily, heart, chart, radio, radar] = boxes
    if (!cards.every((_, index) => index === 0 ||
        (cards[index - 1].compareDocumentPosition(cards[index]) & Node.DOCUMENT_POSITION_FOLLOWING))) return false
    if (![heart, radar].every(card => card.height >= 189 && card.height <= 220)) return false
    const next = (previous, current) => Math.abs(current.top - previous.bottom - 16) <= 1 &&
      Math.abs(current.left - previous.left) <= 1
    if (!${wide}) return boxes.slice(1).every((card, index) => next(boxes[index], card))
    return Math.abs(daily.top - chart.top) <= 1 && daily.right <= chart.left &&
      next(daily, heart) && next(chart, radio) && next(radio, radar)
  })()`
}

// 心动模式从实际播放器队列读取曲目序列，验证红心种子和去重。
const queueMatches = expected => `(async () => {
  const { usePlayerStore } = await import('/src/stores/player.ts')
  const { state, tracks } = usePlayerStore()
  const ids = state.queue?.map(index => tracks[index]?.catalog?.id)
  return JSON.stringify(ids) === ${JSON.stringify(JSON.stringify(expected))}
})()`

// 确认两项已移除的功能不再进入侧栏，保留歌曲电台入口。
async function checkSidebar(view) {
  await view.wait('新版侧栏已加载', `!!${select('.sidebar [data-nav="radio"]')}`)
  assert.equal(await view.evaluate(`!!${select('.sidebar [data-nav="stats"], .sidebar [data-nav="mood"]')}`), false)
}

// 用同一导入曲库验证随机重温和电台表头、空态、播放菜单以及真实队列排序。
async function checkSongTables() {
  const smart = '[data-panel="smart"] .smart-card'
  const smartToggle = select(smart + ' .smart-tog')
  const smartPlay = control('播放全部', select(smart))
  const smartRows = `[...document.querySelectorAll('${smart} [data-vue-tracklist] .trow')]`
  const radio = '[data-panel="radio"] [data-radio-list]'
  const radioRows = `[...document.querySelectorAll('${radio} .trow')]`
  const rowTitles = rows => `${rows}.map(row => row.querySelector('.track-row-play b').textContent.trim())`
  const tableHead = scope => `[...document.querySelectorAll('${scope} .table-head span')].map(cell => cell.textContent.trim()).filter(Boolean)`
  const expectedHead = ['#', '标题', '专辑', '时长']
  const menuNext = select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]')
  const empty = await open(1140, 840, 'frosted', {}, [])
  await checkSidebar(empty)
  for (const path of ['/stats', '/mood']) {
    await empty.navigate(path)
    await empty.wait('已移除的旧地址返回首页', `location.hash === '#/' && !!${select('.sidebar [data-nav="home"].on')}`)
  }
  await empty.navigate('/recent')
  await empty.wait('最近播放保留空态', `${select('[data-panel="recent"].active [data-empty-state]')}?.textContent.includes('还没有播放记录')`)
  await empty.navigate('/smart')
  await empty.click(smartToggle)
  await empty.wait('无曲库时随机重温展开显示空态', `${select(smart + ' [data-empty-state]')}?.textContent.includes('暂无可推荐的曲目') && ${smartPlay}?.disabled`)
  assert.equal(await empty.evaluate(`${smartRows}.length`), 0)
  await empty.click(smartToggle)
  await empty.wait('收起后折叠随机重温内容', `${smartToggle}.getAttribute('aria-expanded') === 'false' && !${select(smart + ' [data-empty-state]')}`)

  const library = playlist('netease', '72120', '统一列表夹具')
  library.tracks = Array.from({ length: 10 }, (_, index) => ({
    ...library.tracks[0], id: String(721201 + index), title: `表格样本 ${index + 1}`,
    artists: ['表格歌手'], album: '表格专辑',
  }))
  library.total = library.tracks.length
  const member = await open(900, 720, 'liquid', {}, [library])
  await checkSidebar(member)
  await member.reduceMotion()
  await member.navigate('/smart')
  await member.click(smartToggle)
  await member.wait('随机重温用标准曲目行展示八首', `${smartRows}.length === 8`)
  assert.deepEqual(await member.evaluate(tableHead(smart)), expectedHead)
  assert.equal(await member.evaluate(`!${select(smart + ' .srow')}`), true)
  assert.equal(await member.evaluate(`${smartRows}.every(row => row.querySelector('.alb').textContent.trim() === '表格专辑' && row.querySelector('.dur').textContent === '2:44')`), true)
  const selectedTitles = await member.evaluate(rowTitles(smartRows))
  const selectedIds = selectedTitles.map(title => library.tracks.find(track => track.title === title).id)
  await member.click(smartPlay)
  await member.wait('播放全部沿用随机重温顺序', queueMatches(selectedIds))
  await member.wait('夹具点播请求已结束', `document.querySelector('.win-bottom [data-play]').getAttribute('aria-busy') === 'false'`)
  // 点播接口夹具不返回音源，直接驱动同一 Pinia 播放状态检查封面和时长列的 DOM。
  assert.deepEqual(await member.evaluate(`(async () => {
    const { usePlayerStore } = await import('/src/stores/player.ts')
    const { state } = usePlayerStore()
    const playingBefore = state.playing
    try {
      state.playing = true
      await new Promise(requestAnimationFrame)
      const row = ${smartRows}.find(element => element.classList.contains('on'))
      const playing = row.querySelector('.tt > .row-eq')
      const reducedMotion = playing && getComputedStyle(playing.firstElementChild).animationName === 'none'
      const playingWidth = playing?.getBoundingClientRect().width
      const playingHeight = row.getBoundingClientRect().height
      const right = row.querySelector('.dur').getBoundingClientRect().right
      const headerRight = document.querySelector('${smart} .table-head span:last-child').getBoundingClientRect().right
      state.playing = false
      await new Promise(requestAnimationFrame)
      const pausedCover = row.querySelector('.tt > img')
      return {
        coverIndicator: playing?.querySelectorAll('i').length,
        reducedMotion,
        pausedCover: !!pausedCover,
        coverWidthStable: playingWidth === pausedCover?.getBoundingClientRect().width,
        rowHeightStable: playingHeight === row.getBoundingClientRect().height,
        rightIndicator: ${smartRows}.some(element => element.querySelector('.bars')),
        columnsAligned: Math.abs(right - headerRight) < 1,
        durationStable: Math.abs(right - row.querySelector('.dur').getBoundingClientRect().right) < 1,
      }
    } finally { state.playing = playingBefore }
  })()`), { coverIndicator: 5, reducedMotion: true, pausedCover: true, coverWidthStable: true, rowHeightStable: true,
    rightIndicator: false, columnsAligned: true, durationStable: true })
  await member.click(control(`《${selectedTitles[2]}》的更多操作`, select(smart)))
  await member.wait('随机重温标准菜单提供下一首播放', `${menuNext}?.textContent.trim() === '下一首播放'`)
  await member.click(menuNext)
  await member.wait('从随机重温菜单调整真实队列顺序', queueMatches([selectedIds[0], selectedIds[2], selectedIds[1], ...selectedIds.slice(3)]))

  await member.navigate('/radio')
  await member.click(select('[data-panel="radio"] [data-radio-toggle]'))
  await member.wait('开启电台后节目单使用标准曲目行', `${radioRows}.length === 9`)
  assert.deepEqual(await member.evaluate(tableHead(radio)), expectedHead)
  assert.equal(await member.evaluate(`${radioRows}.every(row => row.closest('[draggable="true"]')?.textContent.includes('同专辑'))`), true)
  const upcomingTitles = await member.evaluate(rowTitles(radioRows))
  await member.evaluate(`(() => {
    const [first, second] = ${radioRows}.map(row => row.closest('[draggable="true"]'))
    const dataTransfer = new DataTransfer()
    first.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer }))
    const bounds = second.getBoundingClientRect()
    const after = { bubbles: true, cancelable: true, dataTransfer, clientY: bounds.bottom - 1 }
    second.dispatchEvent(new DragEvent('dragover', after))
    second.dispatchEvent(new DragEvent('drop', after))
  })()`)
  await member.wait('拖拽改变电台真实节目顺序', `${rowTitles(radioRows)}[0] === ${JSON.stringify(upcomingTitles[1])} && ${rowTitles(radioRows)}[1] === ${JSON.stringify(upcomingTitles[0])}`)
  await member.click(control(`《${upcomingTitles[0]}》的更多操作`, select(radio)))
  await member.wait('电台节目也提供标准曲目菜单', `${menuNext}?.textContent.trim() === '下一首播放'`)
  await member.key('Escape')
  console.log('通过双材质侧栏、移除页面的旧地址、最近播放、随机重温、歌曲电台与队列拖放回归')
}


try {
  if (!await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1500) }).then(response => response.ok, () => false)) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/library-playlists-vite-cache',
      server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await Promise.all([mkdir(resolve('.tmp'), { recursive: true }), mkdir(outputDir, { recursive: true })])
  const profile = await mkdtemp(resolve('.tmp/library-playlists-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  exited = once(browser, 'exit').catch(error => { launchError = error })
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const packets = (rest + data).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void interceptors.get(packet.sessionId)?.(packet.params)
      if (packet.method === 'Runtime.exceptionThrown')
        errors.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })

  if (process.argv.includes('--podcast-only')) await checkPodcasts()
  else if (process.argv.includes('--radio-alignment-only')) await checkRadioAlignment()
  else if (process.argv.includes('--romanization-only')) await checkRomanization()
  else if (process.argv.includes('--account-library-only')) await checkAccountLibrary()
  else if (process.argv.includes('--download-only')) await checkDownloadQueue()
  else if (process.argv.includes('--language-only')) await checkLanguage()
  else if (process.argv.includes('--local-only')) await checkLocalAudio()
  else if (process.argv.includes('--local-transition-only')) await checkLocalTransition()
  else if (process.argv.includes('--replay-gain-only')) await checkReplayGain()
  else if (process.argv.includes('--kugou-only')) await checkKugouAccountPlaylists()
  else {
    await checkSongTables()
    if (!process.argv.includes('--song-tables-only')) {
      await checkLibraryPlaylists()
      await checkKugouAccountPlaylists()
      await checkLocalAudio()
      await checkLocalTransition()
      await checkReplayGain()
      await checkDownloadQueue()
      await checkLanguage()
      await checkPodcasts()
      await checkRadioAlignment()
      await checkRomanization()
      await checkAccountLibrary()
    }
  }
  assert.deepEqual(errors, [])
} finally {
  slowSearch.resolve()
  delayedFm.resolve()
  if (browser && !browser.killed && browser.exitCode === null && !launchError) {
    await Promise.race([send('Browser.close').catch(() => {}), delay(250)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}

// 保留首页推荐、三平台歌单目录和心动模式的原有回归入口。
async function checkLibraryPlaylists() {
  const guest = await open(1360, 860, 'frosted', {})
  await guest.wait('游客首页的发现歌单', homeCards + '.length >= 2')
  assert.deepEqual(await guest.evaluate(homeCards), popularIds.netease.map(id => 'netease:' + id))
  await guest.wait('网易云首页保留今日主打、推荐区及一组心动雷达',
    `${dailyTitle}?.textContent.trim() === '今日主打歌单' && ${dailyPreview} && ${recommendationRail} && ${homeCardsAreUnique}`)
  await guest.resize(1560, 930)
  await guest.wait('毛玻璃宽窗两列独立排列，雷达在电台下方', homeLayout(true))
  await guest.wait('宽窗推荐区保持单排且能横向滚动', recommendationSingleRow)
  await guest.wait('推荐歌单处于起点，只能向右翻', recommendationAtStart)
  await guest.evaluate(`${recommendationNext}.focus()`)
  await guest.key('Enter')
  await guest.wait('键盘可向右翻推荐歌单', `${recommendationRail}.scrollLeft > 4 && document.activeElement === ${recommendationNext}`)
  await guest.evaluate(`${recommendationRail}.scrollTo({ left: ${recommendationRail}.scrollWidth, behavior: 'instant' })`)
  await guest.wait('推荐歌单滚到末张后向右按钮禁用', recommendationAtEnd)
  const recommendationEndOffset = await guest.evaluate(`${recommendationRail}.scrollLeft`)
  await guest.click(recommendationPrevious)
  await guest.wait('鼠标可向左翻推荐歌单', `${recommendationRail}.scrollLeft < ${recommendationEndOffset - 4}`)
  await guest.evaluate(`${recommendationRail}.scrollTo({ left: 0, behavior: 'instant' })`)
  await guest.wait('返回推荐起点后向左按钮禁用', recommendationAtStart)
  if (captureNeteaseHome) {
    await guest.evaluate(`${dailyTile}.scrollIntoView({ block: 'start' })`)
    await guest.screenshot('netease-cards-wide', homeLayout(true))
    await guest.evaluate(`${recommendationRail}.scrollIntoView({ block: 'start' })`)
    await guest.screenshot('netease-home-wide', homeCoversReady)
  }
  await guest.resize(1360, 860)
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'playlists' && request.first === 'recommended'))
  await guest.click(dailyDetail)
  await guest.wait('未登录仍可打开原有今日主打歌单', `location.hash === '#/daily' && !${loginDialog}`)
  await guest.click(home)
  await guest.wait('换位后歌曲电台仍保留键盘入口', `!!${radioTile}`)
  await guest.evaluate(`${radioTile}.focus()`)
  await guest.key('Enter')
  await guest.wait('回车进入歌曲电台', `!!${select('[data-panel="radio"].active')}`)
  await guest.click(home)
  await guest.click(more)
  await guest.wait('进入音乐库歌单页', `location.hash.startsWith("#/playlists") && ${hasPlaylist('netease')}`)
  await guest.wait('网易云提供分类条件', `${categoryTrigger}?.disabled === false && !${orderTrigger}`)
  assert.equal(await guest.evaluate(noOverflow), true)
  await guest.screenshot('frosted')
  await guest.click(categoryTrigger)
  await guest.screenshot('frosted-menu')
  const frostedMenuPaint = await guest.evaluate(`getComputedStyle(${popup}).backgroundImage`)
  await guest.click(option('民谣'))
  await guest.wait('选择民谣分类后只留下该分类的歌单', `${hasCard('网易云音乐民谣热门测试歌单')} && ${cards}.length === 1`)
  assert.ok(requests.some(request => request.platform === 'netease' && request.first === 'popular' && request.category === '民谣' && request.order === 'hot'))
  assert.equal(await guest.evaluate(`document.activeElement === ${categoryTrigger}`), true)

  await guest.click(categoryTrigger)
  await guest.wait('分类菜单保留已选值', `${option('民谣')}?.getAttribute('aria-selected') === 'true'`)
  await guest.key('Escape')
  await guest.wait('Escape 关闭分类并移回焦点', `!${popup} && document.activeElement === ${categoryTrigger}`)
  await guest.click(reset)
  await guest.wait('重置筛选后恢复热门目录首屏', `${hasPlaylist('netease')} && !(${hasCard('民谣热门测试歌单')})`)

  await guest.click(platformButton('kuwo'))
  await guest.wait('切换到酷我热门歌单', hasPlaylist('kuwo'))
  assert.equal(await guest.evaluate(hasPlaylist('netease')), false)
  assert.equal(requests.some(request => request.api === 'users'), false)
  await guest.wait('酷我分类和排序均可用', `${categoryTrigger}?.disabled === false && ${orderTrigger}?.disabled === false`)
  await guest.screenshot('kuwo-frosted')
  await guest.evaluate(`${orderTrigger}.focus()`)
  await guest.key('End')
  await guest.wait('键盘打开酷我排序并聚焦最新', 'document.activeElement.dataset.choice === "new"')
  await guest.key('Enter')
  await guest.wait('酷我最新排序生效', hasCard('酷我音乐全部最新测试歌单'))
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.category === null && request.order === 'new'))
  assert.equal(await guest.evaluate(`document.activeElement === ${orderTrigger}`), true)
  await guest.click(categoryTrigger)
  await guest.click(option('392'))
  await guest.wait('酷我分类保留平台固定顺序', `${hasCard('酷我音乐民谣热门测试歌单')} && ${orderTrigger}?.disabled === true`)
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.category === '392' && request.order === 'hot'))

  await guest.search('迟到')
  await guest.wait('公开搜索期间停用热门歌单筛选', `${categoryTrigger}?.disabled === true && ${orderTrigger}?.disabled === true`)
  for (const end = Date.now() + 8000; !requests.some(request => request.query === '迟到') && Date.now() < end;)
    await delay(50)
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.query === '迟到'))
  await guest.click(platformButton('kugou'))
  await guest.search('雨天')
  slowSearch.resolve()
  const retry = control('重试加载歌单', panel)
  await guest.wait('平台搜索失败显示重试', '!!' + retry)
  await guest.click(retry)
  const match = '酷狗音乐 雨天测试结果'
  await guest.wait('重试显示酷狗搜索结果', hasCard(match))
  assert.equal(await guest.evaluate(hasCard('迟到测试结果')), false)
  assert.equal(requests.filter(request => request.query === '雨天' && request.platform === 'kugou').length, 2)
  assert.equal(requests.some(request => request.query && request.category), false)
  await guest.click(card(match))
  await guest.wait('打开正确平台与 ID 的详情',
    'location.hash === "#/discovery/kugou/81001" && ' + select('[data-panel="discovery"] [data-pl-name]') + '?.textContent.includes("雨天测试结果")')
  await guest.click(control('后退'))
  await guest.wait('返回后保留歌单来源和搜索结果',
    'location.hash.startsWith("#/playlists") && ' + hasCard(match) + ' && document.activeElement === (' + card(match) + ')')
  await guest.click(reset)
  await guest.wait('酷狗显示平台频道', `${hasPlaylist('kugou')} && ${orderTrigger}?.disabled === false && !${categoryTrigger}`)
  await guest.click(orderTrigger)
  await guest.click(option('rising'))
  await guest.wait('酷狗飙升频道查询生效', hasCard('酷狗音乐全部飙升测试歌单'))
  assert.ok(requests.some(request => request.platform === 'kugou' && request.first === 'popular' && request.category === null && request.order === 'rising'))
  console.log('通过游客首页、三平台真实查询条件、键盘与重置、取消旧搜索、失败重试和详情返回')

  const member = await open(900, 620, 'liquid', {
    // 附带旧关联的公开头像，标题栏无需额外发起头像补齐请求。
    netease: { userId: '801', syncedAt: 1, displayName: '网易云账号', avatarUrl: 'https://img.example.test/avatar.png' },
    kuwo: { userId: '907', syncedAt: 2, displayName: '酷我账号' },
  })
  await member.wait('已关联酷我首页热门歌单', homeCards + '.length >= 2')
  assert.deepEqual(await member.evaluate(homeCards), popularIds.kuwo.map(id => 'kuwo:' + id))
  assert.equal(await member.evaluate(`!!${dailyTitle} && ${homeCardsAreUnique} && !${recommendationRail}`), true)
  await member.click(more)
  await member.wait('酷我热门歌单第一页', hasPlaylist('kuwo'))
  await member.evaluate(`${list}.scrollTop = ${list}.scrollHeight`)
  await member.wait('窄窗列表末行可滚到', `(() => {
    const viewport = ${list}; const last = ${cards}.at(-1)
    return viewport.scrollTop > 0 && last.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().bottom + 1
  })()`)
  await member.click(control('下一页', panel))
  await member.wait('酷我热门歌单下一页', hasCard('酷我音乐热门歌单 2-1'))
  assert.ok(requests.some(request => request.platform === 'kuwo' && request.first === 'popular' && request.pageNum === 2))
  assert.equal(await member.evaluate('!!' + select('.liquid-win') + ' && ' + noOverflow), true)
  assert.equal(await member.evaluate(hasCard('本地导入样本')), false)
  assert.match(await member.evaluate('document.body.innerText'), /本地导入样本/)
  // 从已核验播放身份模块注入一份公开资料，确认活跃登录优先于较新的公开关联。
  await member.evaluate("(async () => { const session = await import('/src/services/player/playback-session.ts');" +
    "session.playbackAccount.value = { userId: '801', displayName: '网易云验证账号', favorites: false }; })()")
  await member.wait('已核验网易云身份切换默认热门平台', hasPlaylist('netease'))
  await member.click(select('[data-nav="home"]'))
  await member.wait('首页同步网易云账号平台', homeCards + '.every(key => key.startsWith("netease:")) && ' + homeCards + `.length === ${popularIds.netease.length}`)
  await member.wait('液态窄窗按今日主打、心动、榜单、电台及雷达顺序纵排', `(${homeLayout(false)}) && ${homeCardsAreUnique}`)
  await member.wait('窄窗推荐区保持单排，页面没有横向溢出', recommendationSingleRow)
  await member.wait('窄窗推荐歌单从起点展示', recommendationAtStart)
  await member.click(recommendationNext)
  await member.wait('窄窗使用右箭头翻动推荐歌单', `${recommendationRail}.scrollLeft > 4`)
  await member.evaluate(`${recommendationRail}.scrollTo({ left: ${recommendationRail}.scrollWidth, behavior: 'instant' })`)
  await member.wait('窄窗可滚到最后一张封面', recommendationAtEnd)
  await member.evaluate(`${recommendationRail}.scrollTo({ left: 0, behavior: 'instant' })`)
  await member.wait('窄窗回到首张封面', recommendationAtStart)
  if (captureNeteaseHome) {
    await member.evaluate(`${dailyTile}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-cards-narrow-top', homeLayout(false))
    await member.evaluate(`${chartTile}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-cards-narrow-bottom', homeLayout(false))
    await member.evaluate(`${recommendationRail}.scrollIntoView({ block: 'start' })`)
    await member.screenshot('netease-home-narrow', homeCoversReady)
  }
  await member.click(more)
  await member.wait('更多歌单保留主动登录平台', hasPlaylist('netease', 1))
  await member.wait('窄窗分类可用', `${categoryTrigger}?.disabled === false`)
  await member.click(categoryTrigger)
  await member.wait('窄窗菜单在视口内', `!!${popup} && (() => {
    const { top, right, bottom, left } = ${popup}.getBoundingClientRect()
    return top >= 0 && right <= innerWidth && bottom <= innerHeight && left >= 0
  })()`)
  await member.screenshot('liquid-narrow')
  await member.key('Escape')
  await member.resize(1360, 860)
  assert.equal(await member.evaluate(noOverflow), true)
  await member.screenshot('liquid')
  await member.click(categoryTrigger)
  await member.screenshot('liquid-menu')
  assert.notEqual(await member.evaluate(`getComputedStyle(${popup}).backgroundImage`), frostedMenuPaint)
  await member.key('Escape')
  await member.reduceMotion()
  await member.click(categoryTrigger)
  await member.wait('减少动态效果时分类菜单仍即时可用', `${popup} && parseFloat(getComputedStyle(${popup}).transitionDuration) === 0`)
  await member.key('Escape')
  assert.equal(requests.some(request => request.api === 'users'), false)

  const heartbeat = await open(900, 620, 'liquid', {
    netease: { userId: '801', syncedAt: 1, displayName: '公开红心账号' },
  }, [{ ...playlist('netease', favoritePlaylistId, '公开红心歌单'), favoriteOwnerId: '801' }])
  await heartbeat.wait('已关联网易云的首页提供心动模式', `!!${heartbeatTile}`)
  await heartbeat.click(heartbeatTile)
  await heartbeat.wait('心动模式用已确认红心和真实相似歌曲建立队列', queueMatches([favoriteTrackId, similarTrackId]))
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'tracks' &&
    request.first === favoriteTrackId && request.last === 'similar'))
  // 使用验证过的临时授权公用入口，只在本地夹具中读取账号日推。
  await heartbeat.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '网易云验证账号', avatarUrl: null }, {
      token: 'T'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null,
    })
  })()`)
  await heartbeat.click(dailyDetail)
  await heartbeat.wait('已验证账号打开真实的网易云每日推荐曲单',
    `location.hash === '#/daily' && document.body.innerText.includes('账号每日推荐测试')`)
  assert.ok(requests.some(request => request.platform === 'netease' && request.api === 'auth' &&
    request.first === 'recommendations' && request.last === 'daily' && request.hasAuthorization))
  legacyNeteaseHome = true
  const legacyStart = requests.length
  await heartbeat.click(home)
  await heartbeat.wait('旧接口推荐返回 422 时显示网易云热门精选',
    `document.body.innerText.includes('网易云热门精选') && ${homeCards}.length === ${popularIds.netease.length}`)
  const legacyRequests = requests.slice(legacyStart).filter(request => request.platform === 'netease' && request.api === 'playlists')
  const recommendationRequest = legacyRequests.findIndex(request => request.first === 'recommended')
  assert.ok(recommendationRequest >= 0 && legacyRequests.findIndex(request => request.first === 'popular') > recommendationRequest)
  await heartbeat.wait('首页恢复已验证账号的每日推荐', `${dailyPreview}?.textContent.includes('账号每日推荐测试')`)
  await heartbeat.evaluate(`${radar}.focus()`)
  await heartbeat.key('Enter')
  await heartbeat.wait('换位后的雷达仍从每日推荐查找相似歌曲并去重', queueMatches([similarTrackId]))
  const publicHomeRequests = requests.filter(request => request.platform === 'netease' && (
    request.api === 'playlists' || request.api === 'search' || request.last === 'similar'
  ))
  assert.ok(publicHomeRequests.every(request => !request.hasAuthorization))
  assert.ok(publicHomeRequests.every(request => request.api !== 'playlists' || !stationRadarIds.has(request.first)))
  console.log('通过首页卡片换位、单组心动与雷达、登录平台优先级、热门歌单分页和液态玻璃最小窗口')

  await heartbeat.wait('已授权的心动卡片标出账号来源', `${heartbeatTile}?.textContent.includes('网易云账号推荐')`)
  await heartbeat.evaluate(`${heartbeatTile}.focus()`)
  await heartbeat.key('Enter')
  await heartbeat.wait('网易云心动队列沿用平台顺序', queueMatches(['710051', '710041']))
  await heartbeat.click(select('[data-nav="radio"]'))
  const privateFm = control('播放网易云私人 FM')
  await heartbeat.wait('歌曲电台可进入已授权的私人 FM', '!!' + privateFm)
  await heartbeat.click(privateFm)
  await heartbeat.wait('网易云私人 FM 点播当批节目原序', queueMatches(['710071', '710061']))
  delayPrivateFm = true
  await heartbeat.click(privateFm)
  for (const end = Date.now() + 8000; requests.filter(request => request.mode === 'private-fm').length < 2 && Date.now() < end;)
    await delay(25)
  await heartbeat.evaluate(`(async () => {
    const { clearPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    clearPlaybackGrant()
  })()`)
  delayedFm.resolve()
  await heartbeat.wait('撤销会话后取消旧节目并撤下私人入口', '!' + privateFm)
  assert.equal(await heartbeat.evaluate(queueMatches(['710071'])), true)
  assert.equal(requests.filter(request => request.mode === 'private-fm').length, 2)
  assert.ok(requests.filter(request => request.mode === 'heartbeat' || request.mode === 'private-fm')
    .every(request => request.hasAuthorization))
  console.log('通过网易云官方心动、私人 FM 播放顺序和撤销授权取消')

  // 针对新网关单独验证默认私有权限、扫码申请和账号历史与本机记录的切换。
  allowRecentHistory = true
  const accountHistory = await open(950, 680, 'frosted', {})
  const accountTab = control('网易云账号', select('[aria-label="最近播放来源"]'))
  await accountHistory.evaluate('location.hash = "/recent"')
  await accountHistory.wait('默认使用本机历史', `!!${select('[data-clear-recent]')} && !!(${accountTab})`)
  await accountHistory.click(accountTab)
  const prompt = control('前往扫码授权', select('[data-netease-recent]'))
  await accountHistory.wait('无独立授权时引导扫码', '!!' + prompt)
  assert.ok(!requests.some(request => request.first === 'history'))
  await accountHistory.click(prompt)
  const consent = select('#platform-connection-dialog input[type="checkbox"]')
  await accountHistory.wait('打开扫码面板，历史权限默认关闭', `${consent}?.checked === false`)
  for (const end = Date.now() + 8000; !requests.some(request => request.first === 'qr' && !request.last) && Date.now() < end;)
    await delay(30)
  assert.ok(requests.some(request => request.first === 'qr' && !request.last && !request.historyOptIn))
  await accountHistory.click(consent)
  for (const end = Date.now() + 8000; !requests.some(request => request.historyOptIn) && Date.now() < end;)
    await delay(30)
  assert.ok(requests.some(request => request.first === 'qr' && !request.last && request.historyOptIn))
  await accountHistory.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '最近播放账号', avatarUrl: null }, {
      token: 'H'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(), isVip: false, vipLevel: null, history: true,
    })
    location.hash = '/recent'
  })()`)
  await accountHistory.click(accountTab)
  const rows = select('[data-netease-recent] [data-vue-tracklist]')
  await accountHistory.wait('通过独立授权读取按平台顺序排列的历史', `${rows}?.innerText.includes('账号历史样本') &&
    ${rows}?.innerText.includes('播放于') && !${select('[data-clear-recent]')}`)
  assert.ok(requests.some(request => request.first === 'history' && request.last === 'recent' && request.hasAuthorization))
  await accountHistory.evaluate(`(async () => {
    const { clearPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    clearPlaybackGrant()
  })()`)
  await accountHistory.wait('撤销后移除账号曲目并恢复授权提示', `!${rows} && !!(${prompt})`)
  console.log('通过网易云最近播放的独立同意、Bearer 读取及注销清屏')
}

// 原生服务使用模拟 IPC，真实 Chromium 完成选歌单、保存和失败后保留此前版本。
async function checkKugouAccountPlaylists() {
  const native = await open(860, 600, 'liquid', {}, [], 'kugou')
  await native.evaluate(`(async () => {
    const { refreshTuneWeaveAccount } = await import('/src/services/player/tuneweave-session.ts')
    await refreshTuneWeaveAccount('kugou')
    location.hash = '/connect'
  })()`)
  const nativeDialog = select('dialog:has([data-kugou-account-playlists])')
  await native.click(control('打开酷狗账号歌单'))
  const nativeImport = control('导入 原生账号歌单样本', nativeDialog)
  await native.wait('展示酷狗桌面帐号的真实歌单来源', `${nativeDialog}?.innerText.includes('标准版 · 酷狗测试账号') && !!(${nativeImport})`)
  await native.click(nativeImport)
  const savedNative = '(JSON.parse(localStorage.getItem("miraiMusic.publicPlaylists.v1") || "[]")[0])'
  await native.wait('两页完整读取后一次保存原生副本', `${savedNative}?.tracks.length === 61`)
  const saved = await native.evaluate(savedNative)
  assert.deepEqual(saved.accountSource, { uid: '404', edition: 'standard', reference: 'kugou:cloudlist:404:0:11' })
  assert.equal(saved.tracks[60].title, '账号歌曲 60')
  const update = control('更新 原生账号歌单样本', nativeDialog)
  await native.evaluate('window.kugouPlaylistIpc.changed = true')
  await native.click(update)
  await native.wait('快照变化后保留上一份副本', `!(${update})?.disabled && window.kugouPlaylistIpc.calls.length >= 5`)
  assert.deepEqual(await native.evaluate(savedNative), saved)
  await native.key('Escape')
  await native.wait('原生目录可键盘关闭', `!${nativeDialog}?.open`)
  assert.ok(!requests.some(request => request.platform === 'kugou' && request.first?.includes('cloudlist')))
  console.log('通过酷狗原生账号歌单的 IPC 分页、快照校验和本机完整副本')
}

// 从选择文件开始检查真实解码、文件移走和重新定位后的队列恢复。
async function checkLocalAudio() {
  const native = await open(920, 650, 'liquid', {}, [], 'local')
  const media = select('audio[src]')
  const localTrack = control('播放《本机测试 WAV》')
  const bottomPlay = select('.win-bottom [data-play]')
  const localMenu = control('《本机测试 WAV》的更多操作')
  const relocateMenu = select('[data-action="relocate-local"]')
  const localId = 'a'.repeat(32)
  await native.evaluate('location.hash = "/upload"')
  await native.click(control('选择文件夹'))
  await native.wait('取消系统目录选择后未加入曲目', 'window.localAudioIpc.picks[0] === "folder"')
  assert.ok(!(await native.evaluate('!!(' + localTrack + ')')))
  await native.click(select('[data-native-local-pick]'))
  await native.wait('通过系统选择器取得可播放曲目', '!!(' + localTrack + ')')
  await native.click(localTrack)
  await native.wait('使用本机媒体票据解码实际 WAV', `${media}?.currentTime > 0.2 && ${media}?.duration === 30`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), ['a'.repeat(32)])
  await native.evaluate(`(() => {
    const seek = document.querySelector('.win-bottom [data-seek]')
    seek.value = '300'
    seek.dispatchEvent(new Event('input', { bubbles: true }))
  })()`)
  await native.wait('本机音频使用播放器的拖动进度', `${media}?.currentTime >= 8.9`)
  await native.click(select('.win-bottom [data-like]'))
  await native.click(bottomPlay)
  await native.wait('暂停后保存本机曲目标识', `${media}?.paused &&
    (() => {
      const prefs = JSON.parse(localStorage.getItem('miraiMusic.preferences.v1'))
      const current = prefs.current
      return current?.key === 'local:' + 'a'.repeat(32) && current.time >= 8.9 && prefs.liked.includes(current.key)
    })()`)
  await native.reload()
  await native.wait('重新载入找到上次的本机音频', `!!(${localTrack}) && !!${bottomPlay} && !${bottomPlay}.disabled`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), [])
  await native.evaluate('window.localAudioIpc.moveBeforeNextOpen = true')
  await native.click(bottomPlay)
  await native.wait('文件移动后重新点播被原生确认不可用', `(${localTrack}).disabled && window.localAudioIpc.opens.length === 1`)
  await native.click(localMenu)
  await native.click(relocateMenu)
  await native.wait('取消重新定位保留失效条目', `window.localAudioIpc.relocations.length === 1 && (${localTrack}).disabled`)
  await native.evaluate('window.localAudioIpc.cancelRelocation = false')
  await native.click(localMenu)
  await native.click(relocateMenu)
  await native.wait('选中新位置后原曲目恢复并等待主动播放', `!(${localTrack}).disabled && !${bottomPlay}.disabled && !${media}`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.relocations'), [{ id: localId }, { id: localId }])
  assert.equal(await native.evaluate(`(() => {
    const prefs = JSON.parse(localStorage.getItem('miraiMusic.preferences.v1'))
    const key = 'local:' + 'a'.repeat(32)
    return prefs.current.key === key && prefs.current.time >= 8.9 && prefs.queue.includes(key) && prefs.liked.includes(key)
  })()`), true)
  await native.click(bottomPlay)
  await native.wait('重新定位后手动继续并恢复进度', `${media}?.currentTime >= 8.9 && !${media}.paused`)
  await native.evaluate('location.hash = "/downloads"')
  await native.click(control('播放试听《试听下载样本》'))
  await native.wait('试听下载仍由同一音频元素播放', `${media}?.src.endsWith('/' + 'b'.repeat(32)) && !${media}.paused`)
  assert.deepEqual(await native.evaluate('window.localAudioIpc.opens'), [localId, localId, 'b'.repeat(32)])
  console.log('通过本机 WAV 解码、授权选择取消、重新定位、队列收藏进度保持和试听下载原生 IPC')
}

// 从上传队列正常点播 WAV，核对播放器曲名、音量、切曲时钟与不兼容格式回退。
async function checkLocalTransition() {
  const first = control('播放《本机测试 WAV》')
  const media = select('audio[src]')
  const bottomPlay = select('.win-bottom [data-play]')
  const bottomSeek = select('.win-bottom [data-seek]')
  const menuNext = select('.context-menu:not(.context-menu-leave-active) [data-action="play-next"]')
  const probe = 'window.localTransitionProbe'
  const starts = `${probe}.starts`
  const readState = `(async () => (await import('/src/stores/player.ts')).usePlayerStore())`
  const page = await open(900, 640, 'liquid', {}, [], 'local-transition')
  await page.navigate('/upload')
  await page.click(select('[data-native-local-pick]'))
  assert.deepEqual(await page.evaluate(`${readState}().then(({ state }) => [state.settings.localPcmGapless, state.settings.localPcmCrossfade, state.settings.localPcmFadeSeconds])`), [false, false, 6])
  await page.click(first)
  await page.wait('旧示例开关不启用 PCM 播放', `${media}?.currentTime > 0.15 && !${starts}.length`)
  await page.click(bottomPlay)

  // 通过独立设置窗口使用的应用事件提交偏好，两个实际播放模式复用同一队列入口。
  async function apply(crossfade, eqEnabled = false) {
    await page.evaluate(`${readState}().then(({ state }) => window.localAudioIpc.apply({
      ...state.settings, localPcmGapless: true, localPcmCrossfade: ${crossfade}, localPcmFadeSeconds: 1, smtc: true,
      eqEnabled: ${eqEnabled}, eqPreamp: -6,
    }))`)
  }

  await apply(false)
  await page.click(first)
  await page.wait('真实 Web Audio 排定两首本机 WAV', `${starts}.length === 2 && ${probe}.rms() > 0.07 && !${media}`)
  const gapless = await page.evaluate(starts)
  assert.equal(gapless[0].voice, 1)
  assert.equal(gapless[1].voice, -1)
  assert.ok(Math.abs(gapless[1].when - gapless[0].when - gapless[0].duration) < 1e-7)
  const mute = select('.win-bottom [data-volbtn]')
  await page.click(mute)
  await page.wait('本机缓冲路径实际静音', `${probe}.rms() < 0.001`)
  await page.click(mute)
  await page.wait('恢复音量后同一输出图实际有声音', `${probe}.rms() > 0.07`)
  const baseline = await page.evaluate(`${probe}.rms()`)
  await apply(false, true)
  await page.wait('本机输出实际通过 EQ 前级', `Math.abs(${probe}.rms() - ${baseline / 2}) < 0.012`)
  await apply(false)

  await page.click(select('.win-bottom button[aria-label^="歌曲输出设备"]'))
  await page.click(select('.choice-panel:not([inert]) [data-choice="pcm-speaker"]'))
  await page.wait('设备 API 应用到实际 PCM 时钟的 Context', `${probe}.activeAudio.sinkId === 'pcm-speaker' && ${probe}.rms() > 0.07`)

  await page.click(control('《常规播放 WAV》的更多操作'))
  await page.click(menuNext)
  await page.wait('编辑队列后取消既有调度且当前曲继续播放', `${starts}[1].stopped && ${starts}.length === 2 && ${probe}.rms() > 0.07`)
  await page.click(control('《衔接测试 WAV》的更多操作'))
  await page.click(menuNext)
  await page.wait('恢复的队列顺序只重排一次接缝', `${starts}.length === 3 && ${starts}[2].voice === -1`)

  // 尚未到达接缝时撤销原调度，暂停后进度保持，定位重播排定新一次衔接。
  await page.click(bottomPlay)
  await page.wait('暂停撤销待播放的后继音轨', `${starts}.every(item => item.stopped)`)
  const paused = await page.evaluate(`${readState}().then(({ state }) => state.t)`)
  await delay(220)
  assert.equal(await page.evaluate(`${readState}().then(({ state }) => state.t)`), paused)
  await apply(true)
  await page.evaluate(`(() => { const progress = ${bottomSeek}; progress.value = '420'; progress.dispatchEvent(new Event('input', { bubbles: true })); })()`)
  await page.click(bottomPlay)
  await page.wait('定位复播重新排定交叉淡化', `${starts}.length === 5 && !${media}`)
  const faded = await page.evaluate(`${starts}.slice(3)`)
  assert.ok(faded[0].offset > 2)
  assert.ok(Math.abs(faded[1].when - faded[0].when - faded[0].duration + 1) < 1e-7)
  await page.wait('交接后同一播放状态和媒体会话同步第二首', `${readState}().then(({ state, tracks }) =>
    state.playing && tracks[state.idx]?.title === '衔接测试 WAV' && state.queuePosition === 1 && state.recent[0] === state.idx &&
    state.t > 0.08 && state.t < 1.4 && window.localAudioIpc.mediaUpdates.at(-1)?.track.title === '衔接测试 WAV')`)
  await page.wait('不匹配采样率的后继本机文件使用普通解码和原设备', `${media}?.src.endsWith('/' + 'd'.repeat(32)) && ${media}?.currentTime > 0.1 && ${media}.sinkId === 'pcm-speaker'`)
  assert.equal(await page.evaluate(`${starts}.length`), 5)
  assert.ok((await page.evaluate('window.localAudioIpc.opens')).includes('d'.repeat(32)))
  await page.click(bottomPlay)
  console.log('通过真实 Chromium 本机 WAV 顺序衔接、交叉淡化、暂停定位、媒体会话和普通解码回退')
}

// 用真实 FLAC 波形核对标签开启、切到无标签媒体和原声回退三条路径。
async function checkReplayGain() {
  const media = select('audio[src]')
  // 同一测试媒体在每个独立上下文打开，只有明确启用的设置请求响度增益。
  async function openTagged(mode, noWebAudio = false) {
    const page = await open(920, 650, 'liquid', {}, [], mode)
    if (noWebAudio) await page.evaluate('window.AudioContext = undefined; null')
    await page.evaluate('location.hash = "/upload"')
    await page.click(select('[data-native-local-pick]'))
    await page.click(control('播放《本机测试 FLAC》'))
    await page.wait('真实 FLAC 媒体成功解码', `${media}?.currentTime > 0.2 && ${media}?.duration > 10`)
    return page
  }

  const processed = await openTagged('local-replaygain')
  await processed.wait('关闭 EQ 时独立 ReplayGain 实际衰减波形',
    'Math.abs(window.replayGainProbe?.ratio() - 0.5012) < 0.05 && Math.abs(window.replayGainProbe.output.gain.value - 0.5012) < 0.01')
  await processed.evaluate('window.localAudioIpc.setNormalize(false); null')
  await processed.wait('播放中关闭立即渐回原声', 'Math.abs(window.replayGainProbe?.ratio() - 1) < 0.04')
  await processed.evaluate(`window.localAudioIpc.setNormalize(true); window.localAudioIpc.setNormalize(false);
    window.localAudioIpc.setNormalize(true); null`)
  await processed.wait('快速切换保留最后一次设置且播放进度继续',
    `${media}.currentTime > 0.3 && Math.abs(window.replayGainProbe?.ratio() - 0.5012) < 0.05`)
  await processed.evaluate('location.hash = "/downloads"')
  await processed.click(control('播放试听《试听下载样本》'))
  await processed.wait('切到无标签 WAV 后真实波形恢复到原始音量',
    `${media}?.src.endsWith('/' + 'b'.repeat(32)) && ${media}.currentTime > 0.2 && Math.abs(window.replayGainProbe?.ratio() - 1) < 0.04`)

  const disabled = await openTagged('local-replaygain-off')
  assert.equal(await disabled.evaluate('window.replayGainProbe'), null)
  const fallback = await openTagged('local-replaygain', true)
  assert.equal(await fallback.evaluate('window.replayGainProbe'), null)
  console.log('通过真实 FLAC 和 Web Audio 样本对照，验证 ReplayGain、无标签切换、默认关闭和原声回退')
}

// 通过首批界面控件真实选择语言，验证即时更新、取消和重载后的保存。
async function checkLanguage() {
  const page = await open(960, 710, 'liquid', {})
  await page.evaluate('location.hash = "/settings"')
  const appearance = select('[data-slide-value="appearance"]')
  const chinese = select('button[aria-label^="界面语言，"]')
  const english = select('button[aria-label^="Interface language，"]')
  const homeTitle = select('[data-chrome-title]')
  await page.click(appearance)
  await page.click(chinese)
  await page.click(select('[data-choice="en"]'))
  await page.wait('草稿即时更新界面和文档语言', `document.documentElement.lang === 'en' && !!${english}`)
  await page.click(control('Cancel'))
  await page.wait('取消保留简体中文', `document.documentElement.lang === 'zh-CN' && ${homeTitle}?.textContent.trim() === '首页'`)
  await page.evaluate('location.hash = "/settings"')
  await page.click(appearance)
  await page.click(chinese)
  await page.click(select('[data-choice="en"]'))
  await page.click(control('Save'))
  await page.wait('应用语言后导航使用英文', `${homeTitle}?.textContent.trim() === 'Home' &&
    document.querySelector('[data-nav="library"]')?.textContent.includes('Library')`)
  await page.reload()
  await page.wait('重载恢复语言并保留本机曲库', `document.documentElement.lang === 'en' &&
    ${homeTitle}?.textContent.trim() === 'Home' && document.body.innerText.includes('本地导入样本')`)
  console.log('通过语言切换、取消草稿、保存和重载后保持本机曲库')
}

// 使用原生回调夹具验证实际下载按钮、字节进度与取消后的任务行。
async function checkDownloadQueue() {
  const native = await open(980, 720, 'frosted', {}, [playlist('netease', '80191', '队列测试')], 'local')
  await native.evaluate('location.hash = "/library"')
  await native.click(control('播放《歌曲 队列测试》'))
  await native.evaluate('location.hash = "/downloads"')
  await native.click(control('下载当前歌曲'))
  const task = select('[data-download-task]')
  await native.wait('进度来自原生实际写入回调', `${task}?.querySelector('progress')?.value === 512 &&
    ${task}?.querySelector('progress')?.max === 1024`)
  await native.click(control('暂停队列'))
  await native.click(control('取消下载《歌曲 队列测试》'))
  await native.wait('原生确认取消后保留可重试的任务', `${task}?.innerText.includes('已取消')`)
  await native.click(control('重新下载《歌曲 队列测试》'))
  assert.equal(await native.evaluate('window.localAudioIpc.downloads.length'), 1)
  await native.click(control('继续队列'))
  await native.wait('继续队列从头启动新的任务标识', 'window.localAudioIpc.downloads.length === 2')
  assert.ok(await native.evaluate('window.localAudioIpc.downloads[0].id !== window.localAudioIpc.downloads[1].id'))
  await native.evaluate(`window.localAudioIpc.downloads[1].ticket.resolve({
    key: 'download-fixture-new', platform: 'netease', id: '801911', title: '队列测试完成记录',
    artist: '测试歌手', album: '', fileName: 'queue.wav', bytes: 1024, status: 'full', quality: null,
  })`)
  await native.wait('只在原生提交完成后加入下载记录', `!${task} && document.body.innerText.includes('队列测试完成记录')`)
  console.log('通过下载队列真实回调字节显示、取消、暂停接续、重试和完成记录')
}

// 通过能力发现进入公开播客，按上游节目原序点播并保留目录返回路径。
async function checkPodcasts() {
  allowPodcasts = true
  const page = await open(960, 700, 'liquid', {})
  const podcastNav = select('[data-nav="podcasts"]')
  const podcastCard = select('[data-panel="podcasts"] button[title="公开播客样本"]')
  await page.wait('离线播客图标可见且沿用侧栏尺寸', `(() => {
    const svg = ${podcastNav}?.querySelector('svg[aria-hidden="true"]')
    return !!svg?.firstElementChild && svg.getBoundingClientRect().width === 17
  })()`)
  await page.click(podcastNav)
  await page.click(podcastCard)
  await page.wait('节目详情按源播客编号打开', `location.hash === '#/podcasts/411' && document.body.innerText.includes('播客第一期')`)
  await page.click(control('播放节目《播客第一期》'))
  await page.wait('点播时交给原播放器，而非把节目编号当作音频', queueMatches(['910001']))
  await page.click(control('下一页', select('[aria-label="节目分页"]')))
  await page.wait('节目真实分页接续', `document.body.innerText.includes('下一页节目')`)
  assert.ok(requests.some(item => item.api === 'podcasts' && item.first === '411' && item.pageNum === 2))
  await page.click(control('返回播客目录'))
  await page.wait('返回公开播客目录', `location.hash === '#/podcasts' && !!${podcastCard}`)
  console.log('通过公开播客能力、真实节目编号、点播音源和分页返回')
}

// 经过普通播放和全屏入口验证原文、译文、罗马音的独立显示。
async function checkRomanization() {
  const page = await open(970, 680, 'frosted', {}, [playlist('netease', '86510', '罗马音测试'), playlist('netease', '86511', '普通歌词测试')])
  await page.navigate('/library')
  await page.click(control('播放《歌曲 罗马音测试》'))
  const trigger = select('.win-bottom [data-stage-toggle]')
  await page.click(trigger)
  const stage = select('[data-fs]')
  const romanButton = control('显示罗马音', stage)
  const translate = control('显示译文', stage)
  const row = `${stage}?.querySelector('.fl-line.on')`
  const roman = `${row}?.querySelector('.fl-romanized')`
  const translation = `${row}?.querySelector('.fl-tr')`
  await page.wait('默认保留译文并隐藏罗马音行', `!!(${romanButton}) && ${row}?.innerText.includes('译文样本') && ${roman}?.getClientRects().length === 0`)
  await page.click(romanButton)
  await page.wait('罗马音单独显示且保留译文', `${roman}?.getClientRects().length > 0 && ${translation}?.getClientRects().length > 0`)
  await page.reduceMotion()
  await page.click(translate)
  await page.wait('隐藏译文后罗马音和原文仍可读', `${translation}?.getClientRects().length === 0 && ${roman}?.innerText.includes('romanized sample')`)
  await page.evaluate(`(${romanButton}).focus()`)
  await page.key('Enter')
  await page.wait('键盘可关闭罗马音', `(${romanButton})?.getAttribute('aria-pressed') === 'false' && ${roman}?.getClientRects().length === 0`)
  await page.click(select('[data-fs] [data-stage-toggle]'))
  await page.click(control('播放《歌曲 普通歌词测试》'))
  await page.click(trigger)
  await page.wait('切换曲目立即收起旧罗马音入口', `!(${romanButton}) && !${stage}?.innerText.includes('romanized sample')`)
  console.log('通过原文、译文与罗马音独立渲染、键盘切换和减少动态效果')
}

// 核对实际文字边界，封面、长歌名和操作列在两种玻璃材质下共用同一网格。
async function checkRadioAlignment() {
  const list = playlist('netease', '86620', '节目单对齐')
  const baseTrack = list.tracks[0]
  list.tracks = [
    baseTrack,
    { ...baseTrack, id: '866202', title: '一首很长很长的歌名用于检查封面和标题列的独立空间', subtitle: '示例曲目的副标题', album: '测试专辑' },
    { ...baseTrack, id: '866203', title: '第三首', album: '同一专辑' },
  ]
  list.total = list.tracks.length
  const grid = select('[data-panel="radio"] .radio-grid')
  const row = select('[data-radio-list] .trow')
  const aligned = `(() => {
    const grid = ${grid}
    const row = ${row}
    const head = grid?.querySelector('.table-head')
    if (!head?.getClientRects().length || !row) return false
    const text = element => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return range.getBoundingClientRect()
    }
    const [position, title, album, duration] = head.children
    const together = (first, second) => Math.abs(first - second) <= 1
    const firstField = text(row.querySelector('.num'))
    const tableTop = head.getBoundingClientRect().top
    const sideTop = grid.querySelector('.radio-side').getBoundingClientRect().top
    const stacked = getComputedStyle(grid).flexDirection === 'column'
    return !grid.textContent.includes('节目单 · 接下来') && (stacked || together(tableTop, sideTop)) &&
      together(text(position).left, firstField.left) &&
      together(text(title).left, text(row.querySelector('.track-row-play b')).left) &&
      together(text(album).left, text(row.querySelector('.alb')).left) &&
      together(text(duration).right, text(row.querySelector('.dur')).right)
  })()`
  for (const glass of ['frosted', 'liquid']) {
    const page = await open(1260, 800, glass, {}, [list])
    await page.navigate('/library')
    await page.click(control('播放《歌曲 节目单对齐》'))
    await page.navigate('/radio')
    await page.click(select('[data-panel="radio"] [data-radio-toggle]'))
    await page.wait('表头从右栏顶部开始且列名与内容对齐 ' + glass, aligned)
    if (process.env.MIRAI_CAPTURE_RADIO_LAYOUT === '1') await page.screenshot('radio-alignment-' + glass, aligned)
    await page.resize(1000, 720)
    await page.wait('改为单列后表头仍对齐 ' + glass, aligned + ` && ${grid}.querySelector('.radio-main').getBoundingClientRect().top > ${grid}.querySelector('.radio-side').getBoundingClientRect().bottom`)
    await page.resize(620, 720)
    await page.wait('窄窗省略表头与专辑，操作列完整可见 ' + glass, `(() => {
      const grid = ${grid}
      const row = ${row}
      const more = row?.parentElement.querySelector('.context-trigger')
      return row && !grid.querySelector('.table-head').getClientRects().length && !row.querySelector('.alb').getClientRects().length &&
        more.getClientRects().length && more.getBoundingClientRect().right <= grid.getBoundingClientRect().right + 1
    })()`)
  }
  console.log('通过歌曲电台双材质分栏、单列与窄窗的表头和曲目列对齐')
}

// 使用正常扫码授权入口和模拟网关，验证目录、写入确认、读回、撤销和旧服务。
async function checkAccountLibrary() {
  const libraryButton = control('授权网易云账号歌单')
  const manage = control('管理网易云账号歌单')
  const page = await open(760, 620, 'liquid', {})
  await page.navigate('/connect')
  await page.wait('旧网关的内容导入页面可用', `!!${select('#public-playlist-link')}`)
  assert.equal(await page.evaluate(`!!(${libraryButton})`), false)
  accountLibraryFixture = {
    playlists: [
      { id: '87010', title: '自己的私密歌单', coverUrl: null, trackCount: 2, owned: true, editable: true, visibility: 'private' },
      { id: '87011', title: '收藏的公开歌单', coverUrl: null, trackCount: 0, owned: false, editable: false, visibility: 'public' },
    ],
    tracks: new Map([['87010', [...playlist('netease', '88110', '写回样本').tracks, ...playlist('netease', '88111', '重新排列样本').tracks]]]),
  }
  await page.reload()
  await page.click(libraryButton)
  const consent = `([...${loginDialog}.querySelectorAll('label')].find(label => label.textContent.includes('允许查看账号歌单'))?.querySelector('input'))`
  await page.wait('歌单授权默认为关闭', `${consent}?.checked === false`)
  const firstRequest = requests.length
  await page.click(consent)
  for (const end = Date.now() + 8000; !requests.slice(firstRequest).some(request => request.libraryOptIn) && Date.now() < end;)
    await delay(30)
  assert.ok(requests.slice(firstRequest).some(request => request.first === 'qr' && request.last === undefined && request.libraryOptIn && !request.historyOptIn))
  assert.equal(requests.filter(request => request.first === 'library').length, 0)
  await page.evaluate(`(async () => {
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '写回测试账号', avatarUrl: null }, {
      token: 'L'.repeat(43), expiresAt: new Date(Date.now() + 90000).toISOString(), isVip: false, vipLevel: null, library: true,
    })
  })()`)
  await page.key('Escape')
  await page.wait('扫码弹窗已关闭', `!${loginDialog}`)
  await page.click(manage)
  await page.wait('私密歌单目录显示已授权的账号', `${loginDialog}?.innerText.includes('UID 801') && ${loginDialog}?.innerText.includes('自己的私密歌单')`)
  assert.equal(await page.evaluate(`${loginDialog}.getBoundingClientRect().bottom <= innerHeight`), true)
  await page.click(control('查看 收藏的公开歌单', loginDialog))
  await page.wait('收藏歌单只读', `${loginDialog}?.innerText.includes('当前页没有可显示的歌曲')`)
  assert.equal(await page.evaluate(`!!${select('[aria-label="歌单新名称"]')}`), false)
  await page.click(control('返回歌单', loginDialog))
  await page.click(control('查看 自己的私密歌单', loginDialog))
  const nameInput = select('[aria-label="歌单新名称"]')
  await page.wait('自建歌单支持改名和按行移除', `!!${nameInput} && ${loginDialog}?.innerText.includes('写回样本')`)
  await page.evaluate(`${nameInput}.value = '刷新后的歌单'; ${nameInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await page.click(control('改名', loginDialog))
  assert.ok(!requests.some(request => request.first === 'library' && request.method === 'POST'))
  await page.click(control('取消', loginDialog))
  assert.ok(!requests.some(request => request.first === 'library' && request.method === 'POST'))
  await page.click(control('改名', loginDialog))
  await page.click(control('确认写入网易云', loginDialog))
  await page.wait('改名读回后更新标题', `${loginDialog}?.querySelector('h2')?.textContent.trim() === '刷新后的歌单' && ${loginDialog}?.innerText.includes('写回样本')`)
  const moveInput = select('[aria-label="移动到的位置"]')
  async function moveFirstTrack() {
    await page.click(control('移动第 1 首歌', loginDialog))
    await page.wait('显示移动位置表单', `!!${moveInput}`)
    await page.evaluate(`${moveInput}.value = '2'; ${moveInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
    await page.click(control('核对位置', loginDialog))
    await page.wait('确认精确的源和目标位置', `${loginDialog}?.innerText.includes('第 1 首歌移到第 2 位')`)
    await page.click(control('确认写入网易云', loginDialog))
  }
  accountLibraryFixture.orderChanged = true
  await moveFirstTrack()
  await page.wait('移动前检出新版本并刷新', `document.body.innerText.includes('歌单顺序已变化') && !!(${control('移动第 1 首歌', loginDialog)})`)
  assert.equal(requests.filter(request => request.first === 'library' && request.method === 'POST').length, 1)
  accountLibraryFixture.orderChanged = false
  await moveFirstTrack()
  await page.wait('写入后从真实读取顺序显示移动结果', `${loginDialog}?.querySelector('li:first-child')?.innerText.includes('重新排列样本') &&
    !${loginDialog}?.innerText.includes('确认将')`)
  accountLibraryFixture.uncertainWrite = true
  await page.click(control('移除 歌曲 写回样本', loginDialog))
  await page.wait('移除确认显示目标曲目和歌单', `${loginDialog}?.innerText.includes('确认从《刷新后的歌单》移除《歌曲 写回样本》')`)
  await page.click(control('确认写入网易云', loginDialog))
  await page.wait('写入不明时重新读取且没有自动重试', `${loginDialog}?.innerText.includes('重新排列样本') && !${loginDialog}?.innerText.includes('写回样本')`).catch(error => {
    throw new Error(error.message + '\n' + JSON.stringify(requests.filter(request => request.first === 'library').slice(-7)))
  })
  await page.click(control('返回歌单', loginDialog))
  const createInput = select('[aria-label="新建私密歌单名称"]')
  await page.wait('新建私密歌单表单可用', `!!${createInput} && ${loginDialog}?.innerText.includes('刷新后的歌单')`)
  await page.evaluate(`${createInput}.value = '新歌单样本'; ${createInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await page.click(control('创建私密歌单', loginDialog))
  await page.click(control('确认写入网易云', loginDialog))
  await page.wait('创建后从目录读回新私密歌单', `${loginDialog}?.innerText.includes('新歌单样本')`)
  const writes = requests.filter(request => request.first === 'library' && request.method === 'POST')
  assert.deepEqual(writes.map(request => request.payload), [
    { title: '刷新后的歌单' }, { trackIds: ['881111', '881101'], orderRevision: 'a'.repeat(64) },
    { action: 'remove', trackIds: ['881101'] }, { title: '新歌单样本', visibility: 'private' },
  ])
  assert.ok(writes.every(request => request.hasAuthorization))
  await page.evaluate(`(async () => {
    const { clearPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    clearPlaybackGrant()
  })()`)
  await page.wait('退出账号立即清除私密目录', `!${loginDialog} && !document.body.innerText.includes('新歌单样本') && !!(${libraryButton})`)
  assert.equal(await page.evaluate(`Object.values(localStorage).some(entry => entry.includes('新歌单样本') || entry.includes('自己的私密歌单'))`), false)
  console.log('通过网易云歌单独立授权、只读收藏、写入确认与读回、未确认刷新和撤销清屏')
}
