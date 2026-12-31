import type { CatalogSource, SourceTrack } from '@/types/prototype'
import type { CatalogRef } from '@/api'
import type { SortMode } from '@/stores/player'
import { defaultCover } from '@/constants/music'
import { isBrowserAudioKey, localAudioKey } from '@/services/player/local-audio'
import {
  isUpdateSource,
  isValidUpdateProxy,
} from '@/services/update-preferences'

type SettingValue = string | number | boolean
export interface PlayerPreferences<T extends Record<string, SettingValue>> {
  settings: T
  volume: number
  muted: boolean
  panelOpen: boolean
  current: { key: string; time: number; queuePosition?: number } | null
  queue: string[]
  liked: string[]
  recent: string[]
  searchHistory: string[]
  catalogTracks: SourceTrack[]
  localTracks?: SourceTrack[]
  listeningTracks?: SourceTrack[]
}
export const preferencesKey = 'miraiMusic.preferences.v1'
export const maxSavedTracks = 3000
const maxPreferenceLength = 4 * 1024 * 1024
const controlsKey = 'miraiMusic.playerControls.v1'
const progressKey = 'miraiMusic.playbackProgress.v1'

// 五秒进度只关联一次成功的完整保存，不重复写队列、曲目资料或文件路径。
export function writePlaybackProgress(id: string, time: number): boolean {
  if (!Number.isFinite(time)) return false
  try {
    localStorage.setItem(progressKey, JSON.stringify({ id, time }))
    return true
  } catch {
    return false
  }
}

// 仅采用当前快照对应的进度，同一首歌再次入队也不会套用上次的位置。
function restoredTime(id: unknown, fallback: number): number {
  if (typeof id !== 'string' || !id) return fallback
  try {
    const text = localStorage.getItem(progressKey)
    if (!text || text.length > 256) return fallback
    const progress = object(JSON.parse(text))
    if (
      progress.id === id &&
      typeof progress.time === 'number' &&
      Number.isFinite(progress.time)
    )
      return progress.time
  } catch {
    // 进度损坏或无法读取时仍可用完整快照恢复。
  }
  return fallback
}

interface PlayerControls {
  shuffle: boolean
  repeat: number
  sorts: Record<string, SortMode>
  lyricView: {
    /** 显示平台提供的译文。 */
    showTranslation: boolean
    /** 显示有罗马音的歌词轨道。 */
    showRomanization: boolean
    /** 全屏时使用居中阅读布局。 */
    reading: boolean
  }
}

// 播放方式和阅读偏好与大队列分开存放，即使不恢复歌曲或曲库快照超限也可读取。
export function readPlayerControls(): PlayerControls {
  const result: PlayerControls = {
    shuffle: false,
    repeat: 0,
    sorts: {},
    lyricView: {
      showTranslation: true,
      showRomanization: false,
      reading: false,
    },
  }
  try {
    const text = localStorage.getItem(controlsKey)
    if (!text || text.length > 4096) return result
    const saved = object(JSON.parse(text))
    result.shuffle = saved.shuffle === true
    if (saved.repeat === 1 || saved.repeat === 2) result.repeat = saved.repeat
    const sorts = object(saved.sorts)
    for (const key of [
      'lib',
      'pl',
      'liked',
      'recent',
      'ad',
      'ard',
      'daily',
      'discovery',
    ]) {
      const mode = sorts[key]
      if (mode === 'title' || mode === 'artist' || mode === 'dur')
        result.sorts[key] = mode
    }
    const lyrics = object(saved.lyricView)
    result.lyricView.showTranslation = lyrics.showTranslation !== false
    result.lyricView.showRomanization = lyrics.showRomanization === true
    result.lyricView.reading = lyrics.reading === true
  } catch {
    // 缺少存储权限或记录损坏时继续使用默认方式。
  }
  return result
}

// 只写显式的轻量字段，避免将播放器运行时对象或未应用的设置带入缓存。
export function writePlayerControls({
  shuffle,
  repeat,
  sorts,
  lyricView,
}: PlayerControls): boolean {
  try {
    localStorage.setItem(
      controlsKey,
      JSON.stringify({ shuffle, repeat, sorts, lyricView })
    )
    return true
  } catch {
    return false
  }
}

// 整理搜索历史，过滤无效值并保留最近使用的十二个不同关键词。
export function recentSearches(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const result: string[] = []
  const seen = new Set<string>()
  for (const item of value) {
    const word = typeof item === 'string' ? item.trim() : ''
    const key = word.toLowerCase()
    if (!word || word.length > 100 || seen.has(key)) continue
    result.push(word)
    seen.add(key)
    if (result.length === 12) break
  }
  return result
}

// 兼容旧版本机红心和队列使用的平台 ID；本机曲目按内容标识。
export function preferenceTrackKey(track: SourceTrack): string {
  if (track.listening) return track.listening.kind + ':' + track.listening.id
  if (track.localAudio) return localAudioKey(track.localAudio)
  return track.catalog
    ? `${track.catalog.platform}:${track.catalog.id}`
    : `demo:${encodeURIComponent([track.title, track.artist, track.album].join('|'))}`
}

// 双向白名单排除媒体地址、带参数的私有订阅链接和账号凭据。
function listeningTrack(value: unknown): SourceTrack | undefined {
  const row = object(value)
  const source = object(row.listening)
  const id = source.id
  if (typeof id !== 'string' || typeof row.title !== 'string' || !row.title)
    return
  // 封面与节目地址仅保留公开 HTTPS 路径。
  const publicUrl = (url: unknown) =>
    typeof url === 'string' &&
    /^https:\/\/[a-z0-9.-]+\.[a-z]{2,63}\/[^\\?#\s]*$/i.test(url) &&
    url.length <= 2048
      ? url
      : ''
  const feed = publicUrl(source.feed)
  let listening: SourceTrack['listening']
  if (source.kind === 'podcast' && feed && /^[a-f0-9]{64}$/.test(id))
    listening = { kind: 'podcast', id, feed }
  else if (source.kind === 'apple' && /^\d{1,20}$/.test(id))
    listening = { kind: 'apple', id }
  else return
  return {
    listening,
    title: row.title.slice(0, 300),
    artist: typeof row.artist === 'string' ? row.artist.slice(0, 200) : '',
    album: typeof row.album === 'string' ? row.album.slice(0, 200) : '',
    cover: publicUrl(row.cover),
    dur: typeof row.dur === 'number' && row.dur > 0 ? row.dur : 0,
    q: listening.kind === 'podcast' ? '播客' : 'Apple Music',
    glow: '#80659f',
  }
}

// 保存真正在原生曲库里登记的稳定标识和显示资料，路径与播放票据由原生端管理。
function localTrack(value: unknown): SourceTrack | undefined {
  const row = object(value)
  const local = object(row.localAudio)
  if (
    typeof local.localId !== 'string' ||
    !/^[\da-f]{32}$/.test(local.localId) ||
    typeof row.title !== 'string' ||
    !row.title.trim()
  )
    return
  const available = local.available === true
  return {
    title: row.title.slice(0, 500),
    artist:
      typeof row.artist === 'string' ? row.artist.slice(0, 500) : '未知歌手',
    album: typeof row.album === 'string' ? row.album.slice(0, 500) : '—',
    q: typeof row.q === 'string' ? row.q.slice(0, 100) : '本机音频',
    subtitle: available ? null : '文件不可用，可重新选择原始音频',
    dur:
      typeof row.dur === 'number' && Number.isFinite(row.dur)
        ? Math.max(0, Math.min(86400, row.dur))
        : 0,
    cover: defaultCover,
    glow: 'rgba(110,140,255,.55)',
    mine: true,
    localAudio: {
      localId: local.localId,
      status:
        local.status === 'full' ||
        local.status === 'preview' ||
        local.status === 'unknown'
          ? local.status
          : null,
      available,
    },
  }
}

// 酷狗文件可在不同专辑重复收录；优先用专辑曲目编号区分，缺失时使用已知专辑编号。
export function catalogPlaybackKey(source: CatalogSource): string {
  if (source.platform !== 'kugou') return `${source.platform}:${source.id}`
  const hash = 'kugou:' + source.id.toLowerCase()
  if (source.kugouAlbumAudioId)
    return hash + ':audio:' + source.kugouAlbumAudioId
  if (source.albumRef?.id) return hash + ':album:' + source.albumRef.id
  return hash
}

// 队列、进度和最近播放都定位到用户实际选中的发行版本。
export function playbackPreferenceKey(track: SourceTrack): string {
  return track.catalog
    ? catalogPlaybackKey(track.catalog)
    : preferenceTrackKey(track)
}

// 只接受普通对象，防止损坏缓存或原型字段污染播放器偏好。
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// 只持久化可用于目录查询的公开编号和显示名称。
function publicCatalogRef(value: unknown): CatalogRef | undefined {
  const ref = object(value)
  if (
    typeof ref.id === 'string' &&
    /^[1-9]\d{0,19}$/.test(ref.id) &&
    typeof ref.name === 'string' &&
    ref.name.trim() &&
    ref.name.length <= 500
  )
    return { id: ref.id, name: ref.name.trim() }
}

// 恢复曲目仅保留公开展示字段，绝不缓存临时音频 URL、Cookie 或 token。
function publicTrack(value: unknown): SourceTrack | undefined {
  const row = object(value),
    catalog = object(row.catalog)
  if (
    !['netease', 'kugou', 'kuwo', 'qq', 'bilibili', 'migu', 'soda'].includes(
      String(catalog.platform)
    ) ||
    typeof catalog.id !== 'string' ||
    catalog.id.length > 40 ||
    !catalog.id.length
  )
    return
  if (
    typeof row.title !== 'string' ||
    typeof row.artist !== 'string' ||
    typeof row.cover !== 'string' ||
    typeof catalog.sourceUrl !== 'string'
  )
    return
  const cover =
    row.cover === '/images/night-drive.webp' ? defaultCover : row.cover
  try {
    for (const text of cover === defaultCover
      ? [catalog.sourceUrl]
      : [cover, catalog.sourceUrl]) {
      const url = new URL(text)
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password
      )
        return
    }
  } catch {
    return
  }
  return {
    title: row.title.slice(0, 500),
    artist: row.artist.slice(0, 500),
    artists:
      Array.isArray(row.artists) &&
      row.artists.length <= 100 &&
      row.artists.every(
        name => typeof name === 'string' && name.length <= 500
      ) &&
      row.artists.join(' / ').length <= 500
        ? row.artists
        : undefined,
    album: typeof row.album === 'string' ? row.album.slice(0, 500) : '—',
    subtitle:
      typeof row.subtitle === 'string'
        ? row.subtitle.slice(0, 1000)
        : undefined,
    cover,
    dur:
      typeof row.dur === 'number' && Number.isFinite(row.dur)
        ? Math.max(0, Math.min(86400, row.dur))
        : 0,
    q:
      typeof row.q === 'string'
        ? row.q.slice(0, 100)
        : String(catalog.platform),
    glow:
      typeof row.glow === 'string' && /^rgba?\([\d.,\s]+\)$/.test(row.glow)
        ? row.glow
        : 'rgba(110,140,255,.55)',
    catalog: {
      platform: catalog.platform as CatalogSource['platform'],
      id: catalog.id,
      sourceUrl: catalog.sourceUrl,
      metadataUnavailable: catalog.metadataUnavailable === true || undefined,
      metadataOnly: catalog.metadataOnly === true || undefined,
      artistRefs: Array.isArray(catalog.artistRefs)
        ? catalog.artistRefs
            .slice(0, 100)
            .map(publicCatalogRef)
            .filter((ref): ref is CatalogRef => !!ref)
        : undefined,
      albumRef: publicCatalogRef(catalog.albumRef),
      kugouAlbumAudioId:
        catalog.platform !== 'kugou'
          ? undefined
          : catalog.kugouAlbumAudioId === null
            ? null
            : typeof catalog.kugouAlbumAudioId === 'string' &&
                /^[1-9][0-9]{0,19}$/.test(catalog.kugouAlbumAudioId)
              ? catalog.kugouAlbumAudioId
              : undefined,
    },
  }
}

// 按曲目来源选择长期保存白名单，浏览器临时文件和非曲库条目不会写入歌单。
export function saveableTrack(value: unknown): SourceTrack | undefined {
  const row = object(value)
  if (row.listening !== undefined) return listeningTrack(row)
  if (row.localAudio !== undefined) return localTrack(row)
  return publicTrack(row)
}

// 限制缓存中的键数量和长度，恢复缺失曲目时由 store 忽略而不是伪造曲库。
function keys(value: unknown, ordered = false): string[] {
  if (!Array.isArray(value)) return []
  const valid = value.filter(
    (item): item is string =>
      typeof item === 'string' && item.length > 0 && item.length <= 2000
  )
  return (ordered ? valid : [...new Set(valid)]).slice(0, maxSavedTracks)
}

// 使用默认值白名单恢复偏好。独立设置窗只取设置和面板状态，不转换整份曲库快照。
export function readPlayerPreferences<T extends Record<string, SettingValue>>(
  defaults: T,
  settingsOnly = false
): PlayerPreferences<T> {
  const result: PlayerPreferences<T> = {
    settings: { ...defaults },
    volume: 70,
    muted: false,
    panelOpen: false,
    current: null,
    queue: [],
    liked: [],
    recent: [],
    searchHistory: [],
    catalogTracks: [],
    localTracks: [],
  }
  try {
    const text = localStorage.getItem(preferencesKey)
    if (!text || text.length > maxPreferenceLength) return result
    const saved = object(JSON.parse(text))
    if (saved.version !== 1) return result
    const settings = object(saved.settings)
    for (const key of Object.keys(defaults)) {
      // 睡眠定时和音频设备均从会话缺省值开始，忽略旧版写入的展示名称。
      if (key === 'sleep' || key === 'output') continue
      const value = settings[key]
      if (
        key === 'localPcmFadeSeconds' &&
        (typeof value !== 'number' || value < 0 || value > 12)
      )
        continue
      if (
        key === 'interfaceTheme' &&
        value !== 'classic' &&
        value !== 'magazine'
      )
        continue
      if (key === 'language' && value !== 'zh-CN' && value !== 'en') continue
      if (
        typeof value !== typeof defaults[key] ||
        (typeof value === 'number' && !Number.isFinite(value)) ||
        (typeof value === 'string' && value.length > 65536)
      )
        continue
      Object.assign(result.settings, { [key]: value })
    }
    if (
      'updateSource' in defaults &&
      (!isUpdateSource(String(result.settings.updateSource)) ||
        (result.settings.updateSource === 'custom' &&
          !isValidUpdateProxy(String(result.settings.updateDownloadProxy))))
    )
      Object.assign(result.settings, { updateSource: defaults.updateSource })
    if (
      'updateDownloadProxy' in defaults &&
      !isValidUpdateProxy(String(result.settings.updateDownloadProxy))
    ) {
      Object.assign(result.settings, { updateDownloadProxy: '' })
    }
    if (typeof saved.volume === 'number' && Number.isFinite(saved.volume))
      result.volume = Math.max(0, Math.min(100, saved.volume))
    result.muted = saved.muted === true
    if (typeof saved.panelOpen === 'boolean') result.panelOpen = saved.panelOpen
    if (settingsOnly) return result
    const current = object(saved.current)
    if (
      typeof current.key === 'string' &&
      !isBrowserAudioKey(current.key) &&
      current.key.length <= 2000 &&
      typeof current.time === 'number' &&
      Number.isFinite(current.time)
    )
      result.current = {
        key: current.key,
        time: Math.max(
          0,
          Math.min(86400, restoredTime(current.progressId, current.time))
        ),
        queuePosition:
          typeof current.queuePosition === 'number' &&
          Number.isSafeInteger(current.queuePosition) &&
          current.queuePosition >= 0
            ? current.queuePosition
            : undefined,
      }
    result.queue = keys(saved.queue, true)
    result.liked = keys(saved.liked)
    result.recent = keys(saved.recent)
    result.searchHistory = recentSearches(saved.searchHistory)
    if (Array.isArray(saved.catalogTracks))
      result.catalogTracks = saved.catalogTracks
        .slice(0, maxSavedTracks)
        .map(publicTrack)
        .filter((track): track is SourceTrack => !!track)
    if (Array.isArray(saved.listeningTracks))
      result.listeningTracks = saved.listeningTracks
        .slice(0, maxSavedTracks)
        .map(listeningTrack)
        .filter((track): track is SourceTrack => !!track)
    if (Array.isArray(saved.localTracks))
      result.localTracks = saved.localTracks
        .slice(0, maxSavedTracks)
        .map(localTrack)
        .filter((track): track is SourceTrack => !!track)
  } catch {
    /* 无本机存储权限或损坏 JSON 时维持默认设置。 */
  }
  return result
}

// 保存用户偏好与公开曲目元数据，写入失败返回 false，不影响正在播放或删除旧数据。
export function writePlayerPreferences<T extends Record<string, SettingValue>>(
  preferences: PlayerPreferences<T>,
  progressId?: string
): boolean {
  try {
    const catalogTracks = preferences.catalogTracks
      .slice(0, maxSavedTracks)
      .map(publicTrack)
      .filter((track): track is SourceTrack => !!track)
    const current = preferences.current
    const queue = preferences.queue.filter(key => !isBrowserAudioKey(key))
    // 网页本机曲目随文档结束释放，混合队列保留其余曲目的相对位置。
    const queuePosition =
      current?.queuePosition === undefined
        ? undefined
        : preferences.queue
            .slice(0, current.queuePosition)
            .filter(key => !isBrowserAudioKey(key)).length
    const serialized = JSON.stringify({
      version: 1,
      settings: Object.fromEntries(
        Object.entries(preferences.settings).filter(([key]) =>
          [
            'closeToTray',
            'autoUpdate',
            'updateSource',
            'updateDownloadProxy',
            'localPcmGapless',
            'localPcmCrossfade',
            'normalize',
            'weather',
            'motion',
            'glassStyle',
            'interfaceTheme',
            'language',
            'bannerCharacter',
            'localPcmFadeSeconds',
            'quality',
            'kugouQuality',
            'kuwoQuality',
            'bottomSpectrum',
            'eq',
            'eqEnabled',
            'eqPreamp',
            'eqGains',
            'eqAutoHeadroom',
            'eqCustomPresets',
            'downloadQuality',
            'cacheDirectory',
            'downloadDirectory',
            'rememberPlayback',
            'deskLyrics',
            'deskLock',
            'lyricIsland',
            'lyricIslandSnap',
            'trayMini',
            'smtc',
            'globalShortcuts',
          ].includes(key)
        )
      ),
      volume: preferences.volume,
      muted: preferences.muted,
      panelOpen: preferences.panelOpen,
      current:
        current && !isBrowserAudioKey(current.key)
          ? {
              key: current.key,
              time: current.time,
              progressId,
              queuePosition,
            }
          : null,
      queue: keys(queue, true),
      liked: keys(preferences.liked.filter(key => !isBrowserAudioKey(key))),
      recent: keys(preferences.recent.filter(key => !isBrowserAudioKey(key))),
      searchHistory: recentSearches(preferences.searchHistory),
      catalogTracks,
      listeningTracks: (preferences.listeningTracks ?? [])
        .slice(0, maxSavedTracks)
        .map(listeningTrack)
        .filter((track): track is SourceTrack => !!track),
      localTracks: (preferences.localTracks ?? [])
        .filter(
          track =>
            !track.localAudio ||
            !isBrowserAudioKey(localAudioKey(track.localAudio))
        )
        .slice(0, maxSavedTracks)
        .map(localTrack)
        .filter((track): track is SourceTrack => !!track),
    })
    if (serialized.length > maxPreferenceLength) return false
    localStorage.setItem(preferencesKey, serialized)
    return true
  } catch {
    return false
  }
}
