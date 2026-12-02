import type { CatalogTrack } from '@/api'
import type { SourceTrack } from '@/types/prototype'

export const uniPlaylistFormat = 'tuneweave_uni_playlist_v1'
export const uniPlaylistMaxBytes = 4 * 1024 * 1024
export const uniPlaylistMaxTracks = 3000
const encoder = new TextEncoder()
const documentId = /^[A-Za-z0-9_-]{16,64}$/
const numericId = /^[1-9]\d{0,19}$/
const control = /[\u0000-\u001f\u007f-\u009f]/u
const documentFields = ['format', 'id', 'name', 'description', 'item_count', 'created_at_ms', 'updated_at_ms', 'items', 'extensions']
const itemFields = ['id', 'position', 'kind', 'source_ref', 'snapshot', 'added_at_ms', 'extensions']
const snapshotFields = ['title', 'artists', 'album', 'duration_ms', 'isrc', 'cover_url', 'version_tags', 'extensions']
const itemExtensionFields = ['import_source_index', 'import_source_ref', 'import_source_type', 'imported_from_item_id']
const snapshotExtensionFields = ['canonical_ref', 'playable', 'available_qualities', 'mv_ref', 'video_kind', 'published_at', 'podcast_ref', 'audio_ref', 'serial_number', 'description', 'category', 'region', 'current_program', 'has_direct_stream']

type PortablePlatform = 'netease' | 'kuwo' | 'qq' | 'migu' | 'soda'
type PortableRef = `${PortablePlatform}:${string}`

interface UniSong {
  id: string
  position: number
  kind: 'track'
  source_ref: PortableRef
  snapshot: {
    title: string
    artists: string[]
    album: string | null
    duration_ms: number | null
    isrc: null
    cover_url: null
    version_tags: []
    extensions: { available_qualities: [] }
  }
  added_at_ms: number
  extensions: Record<string, never>
}

export interface UniPlaylistDocument {
  format: typeof uniPlaylistFormat
  id: string
  name: string
  description: string
  item_count: number
  created_at_ms: number
  updated_at_ms: number
  items: UniSong[]
  extensions: { duplicates_preserved: true }
}

// 检查 TuneWeave 已定义的字段，文件里的未知账户、URL 或媒体字段不能进入曲库。
function fields(value: unknown, allowed: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value) ||
    Object.keys(value).some(key => !allowed.includes(key))) throw new Error(`${label}包含未知或无效的字段。`)
  return value as Record<string, unknown>
}

// 以 UTF-8 字节上限检查交换格式的名称和展示文字。
function readText(value: unknown, maximum: number, label: string, empty = false): string {
  if (typeof value !== 'string' || value !== value.trim() || (!empty && !value) ||
    control.test(value) || encoder.encode(value).length > maximum) throw new Error(`${label}无效或过长。`)
  return value
}

// 校验独立的文档或条目 ID，条目 ID 与平台曲目编号用途不同。
function readId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !documentId.test(value)) throw new Error(`${label}无效。`)
  return value
}

// 封闭可移植来源的形状，只接收与固定版 TuneWeave 相同的平台曲目 ID。
function portableRef(value: unknown): PortableRef | undefined {
  if (typeof value !== 'string') return
  const split = value.indexOf(':')
  if (split < 1) return
  const platform = value.slice(0, split)
  const id = value.slice(split + 1)
  if ((platform === 'netease' || platform === 'kuwo' || platform === 'migu') && numericId.test(id))
    return `${platform}:${id}`
  if (platform === 'qq' && /^[A-Za-z0-9]{14}$/.test(id)) return `${platform}:${id}`
  if (platform === 'soda' && /^[1-9][0-9]{18}$/.test(id)) return `${platform}:${id}`
}

// 保存显示快照的最小子集。封面、版权编号、媒体和可播放状态在本机授权流程中另行读取。
function songSnapshot(title: string, artists: string[], album: string | null, duration: number | null): UniSong['snapshot'] {
  return {
    title, artists, album, duration_ms: duration, isrc: null, cover_url: null,
    version_tags: [], extensions: { available_qualities: [] },
  }
}

// 只接受 JSON 能精确表示的非负时间戳、时长和计数。
function unsigned(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// 规范化文件或已保存的文档，同时保持相同来源多次出现和每次出现的身份。
export function normalizeUniPlaylist(value: unknown): UniPlaylistDocument {
  const input = fields(value, documentFields, '歌单文档')
  if (input.format !== uniPlaylistFormat) throw new Error('请选择 TuneWeave Uni Playlist v1 文件。')
  const id = readId(input.id, '歌单编号')
  const name = readText(input.name, 200, '歌单名称')
  const description = readText(input.description, 4000, '歌单描述', true)
  const created = input.created_at_ms
  const updated = input.updated_at_ms
  if (!unsigned(created) || !unsigned(updated) || updated < created) throw new Error('歌单时间无效。')
  const extensions = fields(input.extensions, ['duplicates_preserved'], '歌单扩展')
  if (extensions.duplicates_preserved !== true || !Array.isArray(input.items) ||
    input.items.length !== input.item_count) throw new Error('歌单项目数量或保序声明无效。')
  if (input.items.length > uniPlaylistMaxTracks) throw new Error(`每份歌单最多支持 ${uniPlaylistMaxTracks} 首，请拆分后再导入。`)

  const ids = new Set<string>()
  const items = input.items.map((raw, position): UniSong => {
    const label = `第 ${position + 1} 项`
    const item = fields(raw, itemFields, label)
    const id = readId(item.id, `${label}编号`)
    if (ids.has(id) || item.position !== position || !unsigned(item.added_at_ms) || item.added_at_ms > updated)
      throw new Error(`${label}的编号、顺序或时间无效。`)
    ids.add(id)
    if (item.kind !== 'track') throw new Error(`${label}不是歌曲，请移除不支持的项目后再导入。`)
    const source = portableRef(item.source_ref)
    if (!source) throw new Error(`${label}缺少可互通的音乐平台曲目编号。`)
    const snapshot = fields(item.snapshot, snapshotFields, `${label}快照`)
    fields(snapshot.extensions, snapshotExtensionFields, `${label}快照扩展`)
    fields(item.extensions, itemExtensionFields, `${label}扩展`)
    if (!Array.isArray(snapshot.artists) || snapshot.artists.length > 100 ||
      (snapshot.duration_ms != null && !unsigned(snapshot.duration_ms))) throw new Error(`${label}的曲目信息无效。`)
    return {
      id, position, kind: 'track', source_ref: source, added_at_ms: item.added_at_ms, extensions: {},
      snapshot: songSnapshot(
        readText(snapshot.title, 500, `${label}标题`),
        snapshot.artists.map(artist => readText(artist, 200, `${label}歌手`)),
        snapshot.album == null ? null : readText(snapshot.album, 500, `${label}专辑`, true),
        snapshot.duration_ms == null ? null : snapshot.duration_ms,
      ),
    }
  })
  return {
    format: uniPlaylistFormat, id, name, description, item_count: items.length,
    created_at_ms: created, updated_at_ms: updated, items, extensions: { duplicates_preserved: true },
  }
}

// 文件仅作为版本化文档读取，不发起网络请求或打开文件内的路径。
export function parseUniPlaylist(text: string): UniPlaylistDocument {
  if (encoder.encode(text).length > uniPlaylistMaxBytes) throw new Error('请选择 4 MiB 以内的 Uni Playlist 文件。')
  let raw: unknown
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')) } catch { throw new Error('文件不是有效的 JSON。') }
  return normalizeUniPlaylist(raw)
}

// 从固定平台入口构造曲目详情链接，保留节目点播时的正常鉴权流程。
export function uniPlaylistTracks(document: UniPlaylistDocument): CatalogTrack[] {
  return document.items.map(item => {
    const [platform, id] = item.source_ref.split(':') as [PortablePlatform, string]
    const { title, artists, album, duration_ms } = item.snapshot
    const makeSource = {
      netease: () => `https://music.163.com/#/song?id=${id}`,
      kuwo: () => `https://www.kuwo.cn/play_detail/${id}`,
      qq: () => `https://y.qq.com/n/ryqq/songDetail/${id}`,
      migu: () => `https://music.migu.cn/v5/#/playlist?${new URLSearchParams({ search: title, playlistType: 'ordinary' })}`,
      soda: () => `https://www.qishui.com/track/${id}`,
    }
    return { platform, id, title, artists, album, durationMs: duration_ms, sourceUrl: makeSource[platform](), coverUrl: null }
  })
}

// 让既有歌单标题和长署名能够导出成 TuneWeave 接受的 UTF-8 文档。
function safeLabel(value: string, maximum: number): string {
  let result = ''
  let bytes = 0
  for (const character of value.trim()) {
    const next = control.test(character) ? ' ' : character
    bytes += encoder.encode(next).length
    if (bytes > maximum) break
    result += next
  }
  return result.trim()
}

// 从当前队列或歌单生成有序文档，把不可移植的本机项和平台编号计入省略数。
export function createUniPlaylist(name: string, tracks: readonly SourceTrack[]): { document: UniPlaylistDocument; omitted: number } {
  const now = Date.now()
  const items: UniSong[] = []
  for (const track of tracks) {
    if (track.localAudio) continue
    const source = track.catalog && portableRef(`${track.catalog.platform}:${track.catalog.id}`)
    if (!source) continue
    const artists = (track.artists ?? [track.artist]).slice(0, 100).map(artist => safeLabel(artist, 200)).filter(Boolean)
    const durationMs = Math.round(track.dur * 1000)
    items.push({
      id: crypto.randomUUID(), position: items.length, kind: 'track', source_ref: source,
      snapshot: songSnapshot(safeLabel(track.title, 500) || '未命名歌曲', artists,
        safeLabel(track.album, 500) || null, unsigned(durationMs) ? durationMs : null),
      added_at_ms: now, extensions: {},
    })
  }
  return {
    omitted: tracks.length - items.length,
    document: {
      format: uniPlaylistFormat, id: crypto.randomUUID(), name: safeLabel(name, 200) || '未命名歌单',
      description: '', item_count: items.length, created_at_ms: now, updated_at_ms: now,
      items, extensions: { duplicates_preserved: true },
    },
  }
}

// 从用户点击触发本地 JSON 下载，输出仅包含校验后的交换字段。
export function downloadUniPlaylist(document: UniPlaylistDocument): void {
  const portable = normalizeUniPlaylist(document)
  const file = new Blob([JSON.stringify(portable, null, 2) + '\n'], { type: 'application/json' })
  if (file.size > uniPlaylistMaxBytes) throw new Error('交换文件超过 4 MiB，请拆分后再导出。')
  const href = URL.createObjectURL(file)
  const link = window.document.createElement('a')
  link.href = href
  const name = safeLabel(portable.name.replace(/[<>:"/\\|?*]/g, '_'), 180).replace(/[. ]+$/u, '')
  link.download = `${name || 'Uni Playlist'}.uni-playlist.json`
  window.document.body.append(link)
  try { link.click() } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(href), 1500)
  }
}
