import { reactive, shallowRef, toRaw, watch } from 'vue'
import { i18n } from '@/i18n'
import { defineStore } from 'pinia'
import { useLocalStorage } from '@vueuse/core'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { syncWindowAppearance } from '@/services/player/window-appearance'
import type { SourceTrack } from '@/types/prototype'
import { getNeteaseTrackMetadata } from '@/api'
import type { CatalogSearchKind } from '@/api/search-discovery'
import { publicAvatar } from '@/services/public-avatar'
import {
  defaultCover,
  normalizeDownloadQuality,
  normalizePlaybackQuality,
} from '@/constants/music'
import {
  catalogPlaybackKey,
  playbackPreferenceKey,
  preferenceTrackKey,
  readPlayerControls,
  readPlayerPreferences,
  saveableTrack,
  writePlayerControls,
  writePlaybackProgress,
  writePlayerPreferences,
} from '@/services/player/preferences'
import type {
  CatalogPlaylist,
  CatalogTrack,
  PlaybackStatus,
  MusicPlatform,
  PublicUserPlaylists,
} from '@/api'
import {
  catalogKey,
  catalogMvId,
  fetchLinkedPlaylist,
  platformNames,
  toSourceTrack,
} from '@/services/player/catalog'
import { normalizeBannerCharacter } from '@/services/player/banner-art'
import { useTrackFavorites } from '@/services/player/favorites'
import {
  currentKugouIdentity,
  readKugouAccountPlaylist,
  type KugouPlaylistSource,
} from '@/services/player/kugou-account-playlists'
import {
  isBrowserAudioKey,
  isPlayableTrack,
  listLocalAudio,
  toLocalSourceTrack,
  type LocalAudioTrack,
} from '@/services/player/local-audio'
import { trackArtistNames } from '@/services/player/library'
import type { AudioOutputState } from '@/services/player/audio-output'
import { notify } from '@/services/notification'
import {
  readSavedPlaylistCopies,
  removeSavedPlaylistCopy,
} from '@/services/player/saved-playlist-copies'
import {
  isKugouQrPlaylist,
  kugouQrTrackTitle,
  savedKugouQrPlaylist,
} from '@/services/player/saved-kugou-playlists'
import {
  createLocalPlaylistId,
  isLocalPlaylistId,
  maxLocalPlaylistTracks,
  maxLocalPlaylists,
  useLocalPlaylistStorage,
  type SavedLocalPlaylist,
} from '@/services/player/local-playlists'
import { useSidebarPlaylists } from '@/services/player/sidebar-playlists'

export interface Playlist {
  id?: string
  name: string
  source: string
  count: number
  cover?: string
  trackIndices?: number[]
  description?: string
  /** 本机副本可记录重复曲目，打开时无需同步在线歌单。 */
  localCopy?: boolean
}

type LocalPlaylist = Playlist & { id: string; trackIndices: number[] }

interface QueueRemoval {
  /** 本次移除曲目的会话内稳定索引。 */
  index: number
  /** 原队列位置，两个相邻曲目都已移走时使用。 */
  position: number
  /** 原前一首，后一首已移走时用它恢复相对顺序。 */
  previous?: number
  /** 原后一首，优先恢复到它之前。 */
  next?: number
}

const importedKey = 'miraiMusic.publicPlaylists.v1'
const profilesKey = 'miraiMusic.publicPlatformProfiles.v1'
interface ProfilePosition {
  userId: string
  index: number
}

type SavedPlaylist = CatalogPlaylist & {
  profilePosition?: ProfilePosition
  accountSource?: KugouPlaylistSource
}

export type LinkedProfile = Pick<
  PublicUserPlaylists,
  'userId' | 'displayName'
> & {
  syncedAt: number
  avatarUrl?: string | null
}
export type LinkedProfiles = Partial<Record<MusicPlatform, LinkedProfile>>

// 恢复本机关联记录，只读取公开 UID、昵称和同步时间。
function readLinkedProfiles(): LinkedProfiles {
  try {
    const saved: LinkedProfiles = JSON.parse(
      localStorage.getItem(profilesKey) || '{}'
    )
    const result: LinkedProfiles = {}
    for (const platform of ['netease', 'kugou', 'kuwo'] as const) {
      const profile = saved?.[platform]
      if (
        profile &&
        typeof profile.userId === 'string' &&
        /^(?:[1-9]\d{0,19})$/.test(profile.userId) &&
        Number.isFinite(profile.syncedAt)
      ) {
        result[platform] = {
          userId: profile.userId,
          displayName:
            typeof profile.displayName === 'string'
              ? profile.displayName.slice(0, 200)
              : null,
          syncedAt: profile.syncedAt,
          avatarUrl: publicAvatar(profile.avatarUrl),
        }
      }
    }
    return result
  } catch {
    return {}
  }
}

// 恢复导入歌单时只在内存中清理旧酷狗扫码曲名的音频后缀，保留其他来源的原始标题。
function readImportedPlaylists(): SavedPlaylist[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(importedKey) || '[]')
    if (!Array.isArray(saved)) return []
    const playlists: SavedPlaylist[] = saved.filter(
      item =>
        item &&
        Object.prototype.hasOwnProperty.call(platformNames, item.platform) &&
        typeof item.id === 'string' &&
        Array.isArray(item.tracks)
    )
    for (const playlist of playlists) {
      if (!isKugouQrPlaylist(playlist)) continue
      for (const track of playlist.tracks) {
        if (typeof track?.title === 'string')
          track.title = kugouQrTrackTitle(track.title)
      }
    }
    return playlists
  } catch {
    return []
  }
}

export interface UploadFile {
  name: string
  size: string
  ext: string
  folder?: string
  added?: boolean
  /** 由浏览器选择器授权，只在本次会话的待导入队列暂存。 */
  file?: File
}

export type PlayerPage =
  | 'home'
  | 'daily'
  | 'charts'
  | 'discovery'
  | 'search'
  | 'listen'
  | 'mv'
  | 'library'
  | 'playlists'
  | 'albums'
  | 'artists'
  | 'album'
  | 'artist'
  | 'liked'
  | 'recent'
  | 'smart'
  | 'playlist'
  | 'settings'
  | 'connect'
  | 'upload'
  | 'downloads'
  | 'hub'
export type SortMode = 'def' | 'title' | 'artist' | 'dur'

// 设置弹窗重置和播放器首次启动共用原稿默认值，每次返回独立对象。
export function createDefaultSettings() {
  return {
    // 启动后及使用期间定时发现新版本，下载由用户触发。
    autoUpdate: true,
    // 已应用的更新下载线路。
    updateSource: 'auto',
    // 自定义 HTTPS 转发前缀。
    updateDownloadProxy: '',
    // 关闭主窗口时收起到系统托盘并继续播放。
    closeToTray: true,
    // 本机 PCM16 WAV 的实际衔接，旧示例开关不会迁移。
    localPcmGapless: false,
    localPcmCrossfade: false,
    normalize: false,
    weather: true,
    motion: true,
    // 经典深色与破框杂志布局独立于窗口玻璃材质。
    interfaceTheme: 'classic',
    glassStyle: 'match',
    language: 'zh-CN',
    // 首页横幅人物选择：'original' 原始人物 / 'mirai-blade' 栗山未来·血刃 /
    // 'pinkwave' 粉发波浪 / 'tealtwin' 青蓝双马尾 / 'custom' 自定义上传，
    // 选项列表与素材映射在 services/player/banner-art.ts，自定义图本体不进设置。
    bannerCharacter: 'original',
    localPcmFadeSeconds: 6,
    // 网易云播放请求档位，兼容旧偏好。
    quality: 'auto',
    // 酷狗账号点播优先请求的档位。
    kugouQuality: 'auto',
    // 酷我账号点播优先请求的档位。
    kuwoQuality: 'auto',
    // 主窗口底部频谱独立于首页横幅。
    bottomSpectrum: true,
    // 空串跟随系统，其他设备标识仅在本次窗口会话使用。
    output: '',
    eq: '平直',
    eqEnabled: false,
    eqPreamp: 0,
    eqGains: '0,0,0,0,0,0,0,0,0,0',
    eqAutoHeadroom: true,
    eqCustomPresets: '[]',
    downloadQuality: 'exhigh',
    cacheDirectory: '',
    downloadDirectory: '',
    rememberPlayback: true,
    // 仅在本次窗口会话内有效的睡眠定时档位。
    sleep: '关闭',
    deskLyrics: true,
    deskLock: false,
    // 灵动岛默认不启动：首次启动不创建桌面小窗，用户在设置里开启后才按需创建；
    // 已保存过偏好的用户仍以存量值为准（store 初始化时本地存储优先于此默认值）。
    lyricIsland: false,
    lyricIslandSnap: true,
    trayMini: true,
    smtc: false,
    // 系统快捷键缺省关闭，空值沿用可编辑的默认组合键。
    globalShortcuts: '',
  }
}

// 主窗口和浏览器预览恢复曲库，独立设置窗只初始化草稿，当前曲目由主窗快照提供。
export const usePlayerStore = defineStore('player', () => {
  const settingsOnly = isTauri() && getCurrentWindow().label === 'settings'
  const tracks = reactive<SourceTrack[]>([])
  const preferences = readPlayerPreferences(
    createDefaultSettings(),
    settingsOnly
  )
  const controls = readPlayerControls()
  preferences.settings.quality = normalizePlaybackQuality(
    'netease',
    preferences.settings.quality
  )
  preferences.settings.kugouQuality = normalizePlaybackQuality(
    'kugou',
    preferences.settings.kugouQuality
  )
  preferences.settings.kuwoQuality = normalizePlaybackQuality(
    'kuwo',
    preferences.settings.kuwoQuality
  )
  preferences.settings.downloadQuality = normalizeDownloadQuality(
    preferences.settings.downloadQuality
  )
  // 存量人物的选项已下线时（如侧脸版 'mirai'）回退原始人物，各窗口共用这一处校验。
  preferences.settings.bannerCharacter = normalizeBannerCharacter(
    preferences.settings.bannerCharacter
  )
  const islandPreferences = useLocalStorage('miraiMusic.lyricIsland', {
    lyricIsland: preferences.settings.lyricIsland,
    lyricIslandSnap: preferences.settings.lyricIslandSnap,
  })
  const catalogIndices = new Map<string, number>()
  const localIndices = new Map<string, number>()
  let localLibraryRevision = 0
  let localLibraryRead: Promise<void> | undefined
  let localLibraryFreshUntil = 0
  const kugouVersions = new Map<
    string,
    { known?: string | null; unresolved: Set<number> }
  >()
  const profilePages = new Map<string, Map<string, number>>()
  const savedPlaylists = shallowRef(settingsOnly ? [] : readImportedPlaylists())
  const linkedProfiles = shallowRef(readLinkedProfiles())
  const favorites = useTrackFavorites(
    tracks,
    preferences.liked,
    linkedProfiles,
    savedPlaylists,
    updateImportedFavorite,
    registerCatalogTracks
  )
  const state = reactive({
    /** 当前曲目索引，-1 表示没有选中歌曲。 */ idx: -1,
    /** 播放和进度状态。 */ playing: false,
    /** 当前播放进度。 */ t: 0,
    /** 主窗口和桌面灵动岛共用的当前歌词，无对应句时显示曲名。 */ capsuleLyric:
      '',
    /** 首次媒体就绪时恢复的位置，明确切歌后清零。 */ resumeTime: 0,
    /** EQ 状态只反映当前真实音频管线，不写入用户偏好。 */ equalizerStatus:
      'bypassed' as 'active' | 'bypassed' | 'pending' | 'unavailable',
    /** 当前在线音频的实际时长与播放状态。 */
    streamDuration: 0,
    /** 实际输出状态独立于设置草稿，设备标识不进持久化偏好。 */
    audioOutput: {
      supported: false,
      canRequest: false,
      devices: [],
      active: '',
      busy: false,
    } as AudioOutputState,
    /** 系统快捷键是否已被当前原生进程实际注册。 */
    globalShortcutsActive: false,
    /** 当前播放请求正在取源或等待媒体启动，供播放按钮显示加载状态。 */
    audioLoading: false,
    // 主播放器共享的本次睡眠定时截止时间，仅在内存内保留。
    sleepDeadline: null as number | null,
    /** 服务端为本曲实际返回的音质或码率。 */
    actualQuality: '',
    /** 当前音源返回的码率，用于估算音频数据量。 */
    actualBitrateKbps: null as number | null,
    catalogStatus: null as PlaybackStatus | 'loading' | 'error' | null,
    /** 当前平台账号及本机曲目实际显示的红心。 */ liked: favorites.liked,
    /** 正在向平台账号写回的歌曲，以平台与曲目 ID 标识。 */ pendingFavorites:
      favorites.pending,
    /** 是否按随机顺序播放普通队列。 */ shuffle: controls.shuffle,
    /** 循环方式，0 关闭，1 全部，2 单曲。 */ repeat: controls.repeat,
    /** 全屏歌词上次使用的阅读、译文和罗马音开关。 */ lyricView:
      controls.lyricView,
    /** 音量及静音前音量。 */ vol: preferences.volume,
    muted: preferences.muted,
    lastVol: preferences.volume || 70,
    /** 全屏、队列和右侧栏展开状态。 */ fsQ: false,
    npOpen: preferences.panelOpen,
    stage: false,
    /** 当前歌词是否有平台提供的罗马音。 */ hasRomanization: false,
    /** 当前曲目的歌词结果，仅供本次播放布局使用，缺词不等同于纯音乐。 */
    lyricsStatus: 'missing' as
      'loading' | 'ready' | 'instrumental' | 'missing' | 'error',
    /** 首次打开全屏时正在加载舞台组件，可再次点击或按 Escape 取消。 */ stageLoading: false,
    /** 当前页面和选中的歌单、专辑或歌手。 */ page: 'home' as PlayerPage,
    playlistIdx: 0,
    /** 全局搜索词。 */ query: '',
    /** 搜索页当前曲库，快捷搜索歌名时跟随歌曲来源。 */
    searchPlatform: 'netease' as MusicPlatform | 'local',
    /** 当前搜索类别，手动提交关键词时保留用户的选择。 */
    searchKind: 'tracks' as CatalogSearchKind,
    /** 输入草稿与提交次数，编辑不触发搜索。 */
    queryDraft: '',
    queryRevision: 0,
    /** 本机最近提交的搜索词，按最近使用顺序排列。 */
    searchHistory: preferences.searchHistory,
    /** 最近播放记录。 */ recent: [] as number[],
    /** 原稿播放、外观及桌面窗口设置。 */ settings: {
      ...preferences.settings,
      // 专用存储中有有效开关时优先采用，缺失时沿用已校验的播放器偏好。
      lyricIsland:
        typeof islandPreferences.value?.lyricIsland === 'boolean'
          ? islandPreferences.value.lyricIsland
          : preferences.settings.lyricIsland,
      lyricIslandSnap: islandPreferences.value?.lyricIslandSnap !== false,
    },
    /** 已关联的公开资料，搜索或链接导入不会创建关联。 */
    linkedProfiles,
    /** 按导入顺序保留的平台歌单和本机副本。 */ imported: [] as Playlist[],
    /** 按本机保存顺序展示的自建歌单。 */ myLists: [] as LocalPlaylist[],
    customPl: null as Playlist | null,
    /** 重选当前导入歌单时触发一次平台刷新。 */
    playlistReload: 0,
    /** 上传队列与已加入曲库的数量。 */ uploads: [] as UploadFile[],
    upAdded: 0,
    /** 下载暂停状态和原稿流程反馈。 */ dlPaused: {} as Record<number, boolean>,
    upMsg: '',
    /** 各列表的分页及排序。 */ pg: {} as Record<string, number>,
    /** 各列表独立记住上次选择的排序。 */ sorts: controls.sorts,
    /** 按实际播放顺序排列的曲库索引。 */ queue: null as number[] | null,
    /** 当前歌曲在队列中的出现位置，同一首可出现多次。 */ queuePosition: -1,
    /** 当前队列最近一次可撤销的移除，仅在本次会话保留。 */
    queueRemoval: null as QueueRemoval | null,
    /** 私人 FM 是否拥有当前播放队列。 */ radioOn: false,
    smartOpen: null as string | null,
    /** 原稿导航、编辑和渲染缓存；不另建一套播放状态。 */
    _lyrKey: '',
    _util: null as string | null,
    _pageKey: '',
    _srcKey: '',
    _renameP: null as HTMLElement | null,
    /** 最近一次新建成功的歌单编号。 */ _plSeq: 0,
    _lyrHoldUntil: 0,
  })

  // 语言和气泡动画随当前窗口草稿同步，根组件不再为所有辅助窗口创建播放器。
  watch(
    [() => state.settings.language, () => state.settings.motion],
    () => syncWindowAppearance(state.settings),
    { immediate: true, flush: 'sync' }
  )

  // 离散操作即时保存，避免快速切换后从托盘退出时丢失最后一次选择。
  let controlsSaveFailed = false
  watch(
    () => [state.shuffle, state.repeat, state.sorts, state.lyricView],
    () => {
      const saved = writePlayerControls(state)
      if (!saved && !controlsSaveFailed)
        notify(
          '播放方式与显示偏好未能保存，请检查本机存储空间或权限。',
          'error'
        )
      controlsSaveFailed = !saved
    },
    { deep: true, flush: 'sync' }
  )

  // 点播其他列表或开启私人 FM 会替换整个队列，立即丢弃上一队列的撤销记录。
  watch(
    () => state.queue,
    () => {
      state.queueRemoval = null
    },
    { flush: 'sync' }
  )

  // 已知专辑曲目编号只属于其自身；缺编号的旧记录在同一文件有多个版本时保留歧义。
  function recordKugouVersion(index: number, declared?: string | null): void {
    const source = tracks[index]?.catalog
    if (source?.platform !== 'kugou') return
    const hash = source.id.toLowerCase()
    const versions = kugouVersions.get(hash) ?? {
      known: undefined,
      unresolved: new Set<number>(),
    }
    kugouVersions.set(hash, versions)
    if (!source.kugouAlbumAudioId) versions.unresolved.add(index)
    if (
      declared === null ||
      (declared && versions.known && versions.known !== declared)
    ) {
      versions.known = null
      for (const unresolved of versions.unresolved)
        tracks[unresolved]!.catalog!.kugouAlbumAudioId = null
    } else if (declared && versions.known === undefined) {
      versions.known = declared
    }
    if (!source.kugouAlbumAudioId && versions.known === null)
      source.kugouAlbumAudioId = null
  }

  // 资料只向更完整的状态升级，展示快照不能覆盖已确认的曲目或改变队列索引。
  function registerCatalogTracks(
    items: CatalogTrack[],
    refreshDetails = false
  ): number[] {
    return items.map(item => {
      const key = catalogPlaybackKey(item)
      const existing = catalogIndices.get(key)
      if (existing !== undefined) {
        const track = tracks[existing]!
        if (item.metadataUnavailable) return existing
        if (
          item.metadataOnly &&
          !track.catalog?.metadataUnavailable &&
          !track.catalog?.metadataOnly
        )
          return existing
        if (
          track.catalog?.metadataUnavailable ||
          (track.catalog?.metadataOnly && !item.metadataOnly)
        ) {
          Object.assign(track, toSourceTrack(item))
          recordKugouVersion(existing, item.kugouAlbumAudioId)
          return existing
        }
        if (refreshDetails) {
          track.title = item.title
          if (item.album) track.album = item.album
          if (item.coverUrl) track.cover = item.coverUrl
          if (item.durationMs != null)
            track.dur = Math.max(0, item.durationMs / 1000)
        }
        if (item.kugouAlbumAudioId === null) recordKugouVersion(existing, null)
        if (
          item.artists.length &&
          (track.artists?.length !== item.artists.length ||
            item.artists.some((name, i) => name !== track.artists?.[i]))
        ) {
          track.artists = item.artists
          track.artist = item.artists.join(' / ')
        }
        if (item.subtitle) track.subtitle = item.subtitle
        if ((!track.album || track.album === '—') && item.album)
          track.album = item.album
        if (track.catalog && item.artistRefs?.length)
          track.catalog.artistRefs = item.artistRefs
        if (track.catalog && item.albumRef?.name === track.album)
          track.catalog.albumRef = item.albumRef
        if (track.catalog && item.playbackQualities)
          track.catalog.playbackQualities = {
            ...item.playbackQualities,
            ...track.catalog.playbackQualities,
          }
        if (
          track.catalog &&
          (item.mvId !== undefined || item.mvid !== undefined)
        )
          track.catalog.mvId = catalogMvId(item)
        if ((!track.cover || track.cover === defaultCover) && item.coverUrl)
          track.cover = item.coverUrl
        return existing
      }
      const index = tracks.length
      tracks.push(toSourceTrack(item))
      catalogIndices.set(key, index)
      recordKugouVersion(index, item.kugouAlbumAudioId)
      return index
    })
  }

  // 将保存的曲目转换为当前会话的播放器索引，并维持上游排列顺序。
  function buildImportedPlaylist(item: SavedPlaylist): Playlist {
    return {
      id: catalogKey(item),
      name: item.title || `歌单 ${item.id}`,
      source:
        platformNames[item.platform] +
        (item.accountSource || isKugouQrPlaylist(item) ? ' · 账号副本' : ''),
      count: item.tracks.length,
      cover: item.coverUrl || item.tracks[0]?.coverUrl || undefined,
      trackIndices: registerCatalogTracks(item.tracks, true),
    }
  }

  // 原生清单用稳定曲目 ID 合并，索引保持不动，已有队列和红心仍指向同一文件。
  function registerLocalTracks(items: LocalAudioTrack[]): number[] {
    localLibraryRevision++
    localLibraryFreshUntil = 0
    localLibraryRead = undefined
    return items.map(item => {
      const next = toLocalSourceTrack(item)
      const index = localIndices.get(item.id)
      if (index !== undefined) {
        const track = tracks[index]!
        Object.assign(track, { ...next, dur: track.dur })
        return index
      }
      const added = tracks.length
      tracks.push(next)
      localIndices.set(item.id, added)
      return added
    })
  }

  // 启动与本地曲目页共用最近一次文件核验；用户点按检查时始终重新读取系统清单。
  async function loadLocalAudioLibrary(force = false): Promise<void> {
    if (localLibraryRead) return localLibraryRead
    if (!force && Date.now() < localLibraryFreshUntil) return
    const version = localLibraryRevision
    const request = listLocalAudio().then(records => {
      if (version !== localLibraryRevision) return
      const ids = new Set(records.map(item => item.id))
      for (const [id, index] of localIndices) {
        const track = tracks[index]!
        if (!ids.has(id) && track.localAudio) {
          track.localAudio.available = false
          track.subtitle = '文件不可用，可重新选择原始音频'
        }
      }
      registerLocalTracks(records)
      localLibraryFreshUntil = Date.now() + 60_000
    })
    localLibraryRead = request
    try {
      await request
    } finally {
      if (localLibraryRead === request) localLibraryRead = undefined
    }
  }

  // 只重排本次来源涉及的槽位，整批写入成功后再更新侧栏和已打开的歌单。
  function commitPlaylists(
    items: SavedPlaylist[],
    order: string[],
    updates: SavedPlaylist[] = []
  ): void {
    const ranks = new Map(order.map((key, index) => [key, index]))
    const matches = items.filter(item => ranks.has(catalogKey(item)))
    matches.sort(
      (a, b) => ranks.get(catalogKey(a))! - ranks.get(catalogKey(b))!
    )
    let cursor = 0
    const sorted = items.map(item =>
      ranks.has(catalogKey(item)) ? matches[cursor++]! : item
    )
    localStorage.setItem(importedKey, JSON.stringify(sorted))
    savedPlaylists.value = sorted
    const views = new Map(state.imported.map(list => [list.id, list]))
    for (const updated of updates) {
      const list = buildImportedPlaylist(updated)
      views.set(list.id, list)
      if (state.customPl?.id === list.id) state.customPl = list
    }
    state.imported = [
      ...sorted.map(item => views.get(catalogKey(item))!),
      ...state.imported.filter(list => list.localCopy),
    ]
  }

  // 平台确认红心后更新该账号已导入的系统喜欢歌单，普通歌单和当前队列保留原序。
  function updateImportedFavorite(
    owner: string,
    track: SourceTrack,
    liked: boolean
  ): void {
    const source = track.catalog
    if (!source) return
    const native =
      source.platform === 'kugou' ? currentKugouIdentity() : undefined
    const saved = savedPlaylists.value.find(
      list =>
        list.platform === source.platform &&
        list.favoriteOwnerId === owner &&
        !isKugouQrPlaylist(list) &&
        (!list.accountSource ||
          (native?.uid === list.accountSource.uid &&
            native.edition === list.accountSource.edition))
    )
    if (!saved) return
    const { platform, id, kugouAlbumAudioId } = source
    // 酷狗的同一音频可对应不同收藏条目，只修改平台已经确认的那一版。
    function matchesEntry(item: CatalogTrack): boolean {
      if (item.platform !== platform) return false
      if (platform !== 'kugou') return item.id === id
      if (kugouAlbumAudioId) return item.kugouAlbumAudioId === kugouAlbumAudioId
      return (
        !item.kugouAlbumAudioId && item.id.toLowerCase() === id.toLowerCase()
      )
    }
    if (saved.tracks.some(matchesEntry) === liked) return
    const items = saved.tracks.filter(item => !matchesEntry(item))
    if (liked) {
      items.unshift({
        ...source,
        title: track.title,
        artists: trackArtistNames(track),
        album: track.album,
        subtitle: track.subtitle,
        durationMs: track.dur ? track.dur * 1000 : null,
        coverUrl: track.cover,
      })
    }
    const updated = {
      ...saved,
      tracks: items,
      total:
        saved.total == null
          ? null
          : Math.max(0, saved.total + items.length - saved.tracks.length),
    }
    try {
      commitPlaylists(
        savedPlaylists.value.map(list => (list === saved ? updated : list)),
        [],
        [updated]
      )
    } catch {
      notify(
        platformNames[source.platform] +
          '已确认红心变更，本机歌单副本保存失败。',
        'error'
      )
    }
  }

  // 从已见过的来源页得到跨页顺序，后导入的前页歌单也能排回前面。
  function profileOrder(
    items: SavedPlaylist[],
    platform: MusicPlatform,
    userId: string
  ): string[] {
    return items
      .filter(
        item =>
          item.platform === platform && item.profilePosition?.userId === userId
      )
      .sort((a, b) => a.profilePosition!.index - b.profilePosition!.index)
      .map(catalogKey)
  }

  // 记录各主页的跨页顺序，仅在查看已关联主页时自动补齐本机歌单的来源和位置。
  function syncPublicPlaylistPage(page: PublicUserPlaylists): void {
    const owner = page.platform + ':' + page.userId
    const positions = profilePages.get(owner) ?? new Map<string, number>()
    profilePages.set(owner, positions)
    page.playlists.forEach((item, index) =>
      positions.set(item.id, (page.pageNum - 1) * page.pageSize + index)
    )
    if (state.linkedProfiles[page.platform]?.userId !== page.userId) return
    const summaries = new Map(page.playlists.map(item => [item.id, item]))
    const next = savedPlaylists.value.map(item => {
      const index = positions.get(item.id)
      if (item.platform !== page.platform || index === undefined) return item
      const favoriteOwnerId =
        summaries.get(item.id)?.favoriteOwnerId ?? item.favoriteOwnerId
      if (
        item.profilePosition?.userId === page.userId &&
        item.profilePosition.index === index &&
        favoriteOwnerId === item.favoriteOwnerId
      )
        return item
      return {
        ...item,
        favoriteOwnerId,
        profilePosition: { userId: page.userId, index },
      }
    })
    const order = profileOrder(next, page.platform, page.userId)
    const current = next.filter(
      item =>
        item.platform === page.platform &&
        item.profilePosition?.userId === page.userId
    )
    if (
      next.some((item, index) => item !== savedPlaylists.value[index]) ||
      current.some((item, index) => catalogKey(item) !== order[index])
    )
      commitPlaylists(next, order)
  }

  // 平台只返回占位或展示快照时，按同一发行版本保留已核实的更完整资料。
  function keepSavedTrackDetails(
    item: SavedPlaylist,
    current?: SavedPlaylist
  ): SavedPlaylist {
    if (
      !current ||
      !item.tracks.some(
        track => track.metadataUnavailable || track.metadataOnly
      )
    )
      return item
    const known = new Map(
      current.tracks
        .filter(track => !track.metadataUnavailable)
        .map(track => [catalogPlaybackKey(track), track])
    )
    return {
      ...item,
      tracks: item.tracks.map(track => {
        if (!track.metadataUnavailable && !track.metadataOnly) return track
        const previous = known.get(catalogPlaybackKey(track))
        if (!previous) return track
        if (track.metadataUnavailable || !previous.metadataOnly) return previous
        return { ...track, coverUrl: track.coverUrl || previous.coverUrl }
      }),
    }
  }

  // 完整导入成功后一次写入内容和顺序，失败重试沿用原账号位置或链接次序。
  function saveImportedPlaylist(
    item: SavedPlaylist,
    userId?: string,
    linkOrder: string[] = []
  ): Playlist {
    const id = catalogKey(item)
    const index = savedPlaylists.value.findIndex(
      playlist => catalogKey(playlist) === id
    )
    const next = [...savedPlaylists.value]
    const rank = userId
      ? profilePages.get(item.platform + ':' + userId)?.get(item.id)
      : undefined
    const profilePosition =
      userId && rank !== undefined
        ? { userId, index: rank }
        : next[index]?.profilePosition
    const saved = {
      ...keepSavedTrackDetails(item, next[index]),
      profilePosition,
    }
    if (index === -1) next.push(saved)
    else next[index] = saved
    const order = userId ? profileOrder(next, item.platform, userId) : linkOrder
    commitPlaylists(next, order, [saved])
    return state.imported.find(list => list.id === id)!
  }

  // 逐张导入时用本轮目录核对归属和位置，仅保存勾选的完整副本。未传目录时沿用整批顺序。
  function saveKugouQrPlaylists(
    userId: string,
    playlists: CatalogPlaylist[],
    directoryIds?: readonly string[]
  ): void {
    if (state.linkedProfiles.kugou?.userId !== userId)
      throw new Error('酷狗关联账号已切换，请重新扫码同步歌单。')
    if (!playlists.length) return
    const directory = new Map<string, number>()
    for (const [index, id] of (directoryIds ?? []).entries()) {
      if (
        typeof id !== 'string' ||
        !id.startsWith(`cloudlist:${userId}:`) ||
        !/^cloudlist:\d+:[01]:[1-9]\d{0,19}$/.test(id)
      )
        throw new Error('酷狗歌单目录与当前账号不一致，请重新扫码。')
      const key = catalogKey({ platform: 'kugou', id })
      if (directory.has(key)) throw new Error('酷狗歌单目录包含重复编号。')
      directory.set(key, index)
    }
    const next = [...savedPlaylists.value]
    const positions = new Map(next.map((item, i) => [catalogKey(item), i]))
    const selected = new Set<string>()
    const updates = playlists.map((item, offset) => {
      const snapshot = savedKugouQrPlaylist(userId, item)
      const id = catalogKey(snapshot)
      const index = directoryIds ? directory.get(id) : offset
      if (index === undefined)
        throw new Error('所选歌单不在本次酷狗扫码目录中，请重新扫码。')
      if (selected.has(id))
        throw new Error('酷狗返回了重复的歌单编号，请重新同步。')
      selected.add(id)
      const position = positions.get(id) ?? next.length
      const saved = {
        ...keepSavedTrackDetails(snapshot, next[position]),
        profilePosition: { userId, index },
      }
      next[position] = saved
      return saved
    })
    try {
      const order = directoryIds ? [...directory.keys()] : [...selected]
      commitPlaylists(next, order, updates)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'QuotaExceededError')
        throw new Error('本机存储空间不足，未更新酷狗歌单。')
      throw error
    }
  }

  // 按稳定编号移除本机歌单，写入成功后才更新视图。共享曲目索引和播放队列保持不变。
  function removeImportedPlaylist(id: string): boolean {
    const item = state.imported.find(list => list.id === id)
    if (!item) return false
    if (item.localCopy) {
      if (!removeSavedPlaylistCopy(id)) return false
      state.imported = state.imported.filter(list => list.id !== id)
    } else {
      const next = savedPlaylists.value.filter(list => catalogKey(list) !== id)
      if (next.length !== savedPlaylists.value.length - 1) return false
      commitPlaylists(next, [])
    }
    sidebar.forget(id)
    if (state.customPl?.id === id) state.customPl = null
    return true
  }

  // 重新进入来源歌单时读取所有分页，完整成功后原位替换；期间有红心写入则重读最新版本。
  async function refreshImportedPlaylist(
    id: string,
    signal: AbortSignal
  ): Promise<void> {
    let saved = savedPlaylists.value.find(list => catalogKey(list) === id)
    while (saved) {
      // 扫码副本没有公开歌单地址，再次扫码同步时才更新。
      if (isKugouQrPlaylist(saved)) return
      let fresh: SavedPlaylist
      if (saved.accountSource) {
        const active = currentKugouIdentity()
        if (
          active?.uid !== saved.accountSource.uid ||
          active.edition !== saved.accountSource.edition
        )
          return
        const tracks = await readKugouAccountPlaylist(
          saved.accountSource,
          signal
        )
        fresh = {
          ...saved,
          tracks,
          total: tracks.length,
          pageSize: tracks.length || 1,
        }
      } else fresh = await fetchLinkedPlaylist(saved.platform, saved.id, signal)
      signal.throwIfAborted()
      const current = savedPlaylists.value.find(list => catalogKey(list) === id)
      if (!current) return
      if (current.tracks !== saved.tracks) {
        saved = current
        continue
      }
      const updated = {
        ...keepSavedTrackDetails(fresh, current),
        favoriteOwnerId: fresh.favoriteOwnerId ?? current.favoriteOwnerId,
        profilePosition: current.profilePosition,
      }
      commitPlaylists(
        savedPlaylists.value.map(list => (list === current ? updated : list)),
        [],
        [updated]
      )
      if (updated.favoriteOwnerId)
        void favorites.refreshPlaylistFavorites(updated)
      return
    }
  }

  // 打开歌单后在后台合并剩余的占位项，普通同步和播放都不必等待补查。
  async function recoverPlaylistMetadata(
    id: string,
    signal: AbortSignal
  ): Promise<void> {
    const saved = savedPlaylists.value.find(list => catalogKey(list) === id)
    if (saved?.platform !== 'netease' || signal.aborted) return
    const missing = [
      ...new Set(
        saved.tracks
          .filter(
            track =>
              track.platform === 'netease' &&
              track.metadataUnavailable &&
              /^[1-9]\d{0,19}$/.test(track.id)
          )
          .map(track => track.id)
      ),
    ]
    if (!missing.length) return

    const recovered = new Map<string, CatalogTrack>()
    for (let offset = 0; offset < missing.length; offset += 100) {
      const batch = missing.slice(offset, offset + 100)
      try {
        const details = await getNeteaseTrackMetadata(batch, signal)
        if (signal.aborted || !Array.isArray(details)) return
        for (const track of details) {
          if (
            track?.platform !== 'netease' ||
            !batch.includes(track.id) ||
            track.metadataUnavailable ||
            !track.title?.trim() ||
            !Array.isArray(track.artists)
          )
            continue
          recovered.set(track.id, track)
        }
      } catch {
        // 旧服务端、离线或限流时停止后续批次，其他已核实的结果仍可保存。
        break
      }
    }
    if (signal.aborted || !recovered.size) return
    const current = savedPlaylists.value.find(list => catalogKey(list) === id)
    // 同步、取消收藏、删除或重新导入都可能替换清单，旧请求不能复活已移除的曲目。
    if (!current || current.tracks !== saved.tracks) return
    const updated = {
      ...current,
      tracks: current.tracks.map(track =>
        track.metadataUnavailable && track.platform === 'netease'
          ? (recovered.get(track.id) ?? track)
          : track
      ),
    }
    try {
      commitPlaylists(
        savedPlaylists.value.map(list => (list === current ? updated : list)),
        [],
        [updated]
      )
    } catch {
      // 存储空间不足时只更新本次会话的原有索引，不覆盖磁盘中的完整歌单。
      registerCatalogTracks([...recovered.values()])
    }
  }

  // 保存或取消一个平台的公开资料关联，已导入歌单仍可在曲库中打开。
  function setLinkedProfile(
    platform: MusicPlatform,
    profile: LinkedProfile | null
  ): void {
    if (!Object.prototype.hasOwnProperty.call(platformNames, platform))
      throw new Error('无效音乐平台。')
    const next = { ...state.linkedProfiles }
    if (profile) {
      if (
        typeof profile.userId !== 'string' ||
        !/^[1-9]\d{0,19}$/.test(profile.userId) ||
        !Number.isFinite(profile.syncedAt)
      )
        throw new Error('无效公开账号资料。')
      // 重新扫码未带头像时，只能沿用同一酷狗账号曾经确认的头像。
      const previous = next[platform]
      // 即使输入带额外字段，也只保存公开白名单，不保存 Cookie/token 或流程 ID。
      next[platform] = {
        userId: profile.userId,
        displayName:
          typeof profile.displayName === 'string'
            ? profile.displayName.slice(0, 200)
            : null,
        syncedAt: profile.syncedAt,
        avatarUrl:
          publicAvatar(profile.avatarUrl) ??
          (platform === 'kugou' && previous?.userId === profile.userId
            ? publicAvatar(previous.avatarUrl)
            : null),
      }
    } else delete next[platform]
    localStorage.setItem(profilesKey, JSON.stringify(next))
    state.linkedProfiles = next
  }

  // 只保存已应用的灵动岛设置，设置窗口的草稿仍可取消。
  function saveIslandPreferences(): void {
    islandPreferences.value = {
      lyricIsland: state.settings.lyricIsland,
      lyricIslandSnap: state.settings.lyricIslandSnap,
    }
  }

  state.imported = savedPlaylists.value.map(buildImportedPlaylist)

  // 只读取可确认属于当前平台与 UID 的导入歌单，切号时沿用各自的歌手偏好。
  function profileTracks(
    platform: MusicPlatform,
    userId: string
  ): CatalogTrack[] {
    return savedPlaylists.value
      .filter(
        list =>
          list.platform === platform && list.profilePosition?.userId === userId
      )
      .flatMap(list => list.tracks)
  }
  // 旧版只保存文件 hash；用其随附的曲目快照识别原先选中的专辑版本。
  const restoredIndices = new Map<string, number | null>()
  tracks.forEach((track, index) => {
    const legacy = preferenceTrackKey(track)
    restoredIndices.set(legacy, restoredIndices.has(legacy) ? null : index)
  })
  // 先恢复已保存歌单，再补缓存中的搜索曲目，保留每个发行版本自身的元数据。
  for (const track of preferences.catalogTracks) {
    if (!track.catalog) continue
    const key = catalogPlaybackKey(track.catalog)
    let index = catalogIndices.get(key)
    if (index === undefined) {
      index = tracks.length
      catalogIndices.set(key, index)
      tracks.push(track)
    } else if (!tracks[index]!.subtitle && track.subtitle) {
      tracks[index]!.subtitle = track.subtitle
    }
    recordKugouVersion(index, track.catalog.kugouAlbumAudioId)
    restoredIndices.set(preferenceTrackKey(track), index)
  }
  for (const copy of settingsOnly ? [] : readSavedPlaylistCopies()) {
    // 本机快照填补未登记曲目，已从平台获取的元数据优先。
    const trackIndices = copy.tracks.map(
      track =>
        catalogIndices.get(catalogPlaybackKey(track)) ??
        registerCatalogTracks([track])[0]!
    )
    state.imported.push({
      id: copy.id,
      name: copy.name,
      description: copy.description,
      source: '本机副本',
      count: trackIndices.length,
      trackIndices,
      localCopy: true,
    })
  }
  const listeningIndices = new Map<string, number>()
  // 只在点播时登记当前列表，用稳定编号复用已有曲库位置。
  function registerListeningTracks(items: SourceTrack[]): number[] {
    return items.map(track => {
      const key = preferenceTrackKey(track)
      const previous = listeningIndices.get(key)
      if (previous !== undefined) {
        Object.assign(tracks[previous]!, track)
        return previous
      }
      const index = tracks.push(track) - 1
      listeningIndices.set(key, index)
      return index
    })
  }
  registerListeningTracks(preferences.listeningTracks ?? [])
  for (const track of preferences.localTracks ?? []) {
    const id = track.localAudio?.localId
    if (!id || localIndices.has(id)) continue
    localIndices.set(id, tracks.push(track) - 1)
  }
  // 更新侧栏顺序，复用已有对象，使打开的详情同步显示重命名、增删和排序结果。
  function applyLocalPlaylists(next: LocalPlaylist[]): void {
    const previous = new Map(state.myLists.map(list => [list.id, list]))
    state.myLists = next.map(item => {
      const current = previous.get(item.id)
      if (!current || current === item) return item
      Object.assign(current, item)
      return current
    })
    const openId = state.customPl?.id
    if (isLocalPlaylistId(openId))
      state.customPl = state.myLists.find(list => list.id === openId) ?? null
  }

  // 启动及跨窗口同步共用稳定标识映射，不替换曲库或已建立的播放队列。
  function restoreLocalPlaylists(playlists: SavedLocalPlaylist[]): void {
    const next: LocalPlaylist[] = []
    for (const saved of playlists) {
      const indices = new Set<number>()
      for (const track of saved.tracks) {
        const localId = track.localAudio?.localId
        const catalog = track.catalog
        let index: number | undefined
        if (localId) {
          index = localIndices.get(localId)
          if (index === undefined) {
            index = tracks.length
            localIndices.set(localId, index)
            tracks.push(track)
          }
        } else if (track.listening) {
          index = registerListeningTracks([track])[0]
        } else if (catalog) {
          const key = catalogPlaybackKey(catalog)
          index = catalogIndices.get(key)
          if (index === undefined) {
            index = tracks.length
            catalogIndices.set(key, index)
            recordKugouVersion(index, catalog.kugouAlbumAudioId)
            tracks.push(track)
          } else {
            const existing = tracks[index]!
            if (
              (existing.catalog?.metadataUnavailable ||
                (existing.catalog?.metadataOnly && !catalog.metadataOnly)) &&
              !catalog.metadataUnavailable
            ) {
              Object.assign(existing, track)
              recordKugouVersion(index, catalog.kugouAlbumAudioId)
            }
          }
        }
        if (index !== undefined) indices.add(index)
      }
      const trackIndices = [...indices]
      next.push({
        id: saved.id,
        name: saved.name,
        source: '本地自建',
        count: trackIndices.length,
        trackIndices,
      })
    }
    applyLocalPlaylists(next)
  }
  const playlistStorage = useLocalPlaylistStorage(
    restoreLocalPlaylists,
    !settingsOnly
  )
  const sidebar = useSidebarPlaylists(() => [
    ...state.myLists,
    ...state.imported,
  ])
  tracks.forEach((track, index) =>
    restoredIndices.set(playbackPreferenceKey(track), index)
  )
  // 队列与播放进度沿用点播时的编号和资料检查，本机文件仍按原始清单恢复。
  function unplayableCatalogTrack(track: SourceTrack | undefined): boolean {
    return !!track?.catalog && !isPlayableTrack(track)
  }

  // 保留每个可恢复曲目的真实索引和重复位置。
  function restoredQueueIndex(key: string): number | undefined {
    const index = restoredIndices.get(key)
    return index == null || unplayableCatalogTrack(tracks[index])
      ? undefined
      : index
  }

  // 缓存不自动播放，失效或只有编号的曲目不恢复为当前曲目。
  const currentIndex = preferences.current
    ? restoredQueueIndex(preferences.current.key)
    : undefined
  if (currentIndex != null && state.settings.rememberPlayback) {
    state.idx = currentIndex
    state.t = Math.min(
      preferences.current!.time,
      tracks[currentIndex]!.dur || preferences.current!.time
    )
    state.resumeTime = isPlayableTrack(tracks[currentIndex]) ? state.t : 0
  }
  const queued = preferences.queue
    .map(restoredQueueIndex)
    .filter((index): index is number => index != null)
  if (queued.length) {
    state.queue = queued
    const position = preferences.current?.queuePosition
    if (
      position !== undefined &&
      preferences.queue[position] === preferences.current?.key &&
      state.idx === currentIndex
    ) {
      state.queuePosition = preferences.queue
        .slice(0, position)
        .filter(key => restoredQueueIndex(key) !== undefined).length
    } else state.queuePosition = queued.indexOf(state.idx)
  }
  state.recent = preferences.recent
    .map(key => restoredIndices.get(key))
    .filter((index): index is number => index != null)

  let preferencesSaveFailed = false
  // 仅持有最近成功保存的曲目和队列位置，完整写入失败后禁止沿用旧进度。
  let checkpoint: { id: string; key: string; position: number } | undefined

  // 播放时钟单独更新极小的进度记录，切歌、重排或存储异常时回退到完整保存。
  function savePlaybackProgress(): boolean {
    const current = tracks[state.idx]
    if (
      !state.settings.rememberPlayback ||
      !current ||
      unplayableCatalogTrack(current)
    )
      return true
    const key = playbackPreferenceKey(current)
    if (isBrowserAudioKey(key)) return true
    if (
      checkpoint?.key === key &&
      checkpoint.position === state.queuePosition &&
      writePlaybackProgress(checkpoint.id, state.t)
    )
      return true
    return savePreferences()
  }

  // 桌面设置窗由主窗接收草稿后保存，禁止用缺少队列和曲库的局部状态覆盖完整快照。
  function savePreferences(): boolean {
    if (settingsOnly) return false
    // 快照只在本次同步写入中读取原始对象，避免为每首歌的目录字段逐层创建响应式代理。
    const library = toRaw(tracks)
    const current = library[state.idx]
    const queue = toRaw(state.queue) ?? []
    const recent = toRaw(state.recent)
    const liked = toRaw(favorites.localKeys)
    const used = new Set([state.idx, ...queue, ...recent])
    if (liked.size) {
      library.forEach((track, index) => {
        if (liked.has(preferenceTrackKey(track))) used.add(index)
      })
    }
    const catalogTracks: SourceTrack[] = []
    const localTracks: SourceTrack[] = []
    const listeningTracks: SourceTrack[] = []
    for (const index of used) {
      const track = library[index]
      if (track?.catalog) catalogTracks.push(track)
      if (track?.localAudio) localTracks.push(track)
      if (track?.listening) listeningTracks.push(track)
    }
    // 过滤缺失的曲目时同步记录真实队列位置，保留重复歌曲的先后顺序。
    const queueKeys: string[] = []
    let queuePosition: number | undefined
    const selected = state.queuePosition
    queue.forEach((index, position) => {
      const track = library[index]
      if (!track || unplayableCatalogTrack(track)) return
      if (position === selected && index === state.idx)
        queuePosition = queueKeys.length
      const key = playbackPreferenceKey(track)
      if (key) queueKeys.push(key)
    })
    const key =
      current &&
      !unplayableCatalogTrack(current) &&
      state.settings.rememberPlayback
        ? playbackPreferenceKey(current)
        : ''
    const id =
      key && !isBrowserAudioKey(key)
        ? globalThis.crypto?.randomUUID?.()
        : undefined
    const saved = writePlayerPreferences(
      {
        settings: { ...state.settings },
        volume: state.vol,
        muted: state.muted,
        panelOpen: state.npOpen,
        current: key ? { key, time: state.t, queuePosition } : null,
        queue: queueKeys,
        liked: [...liked],
        recent: recent
          .map(index =>
            library[index] ? playbackPreferenceKey(library[index]!) : ''
          )
          .filter(Boolean),
        searchHistory: state.searchHistory,
        catalogTracks,
        listeningTracks,
        localTracks,
      },
      id
    )
    checkpoint = saved && id ? { id, key, position: selected } : undefined
    if (!saved && !preferencesSaveFailed)
      notify(
        '队列、进度或设置未能保存，数据可能过大或本机存储不可用。',
        'error'
      )
    preferencesSaveFailed = !saved
    return saved
  }

  // 先持久化完整快照再更新响应式列表，任何一首曲目无法序列化都不能静默丢弃。
  function commitLocalPlaylists(next: LocalPlaylist[]): boolean {
    const saved: SavedLocalPlaylist[] = []
    for (const item of next) {
      const entries: SourceTrack[] = []
      for (const index of item.trackIndices) {
        const track = saveableTrack(tracks[index])
        if (!track) return false
        entries.push(track)
      }
      saved.push({ id: item.id, name: item.name, tracks: entries })
    }
    if (!playlistStorage.write(saved)) return false
    applyLocalPlaylists(next)
    return true
  }

  // 用副本替换一项，保存完成前不触碰详情页正在引用的对象和曲目数组。
  function replaceLocalPlaylist(item: LocalPlaylist): boolean {
    return commitLocalPlaylists(
      state.myLists.map(list => (list.id === item.id ? item : list))
    )
  }

  // 新建和追加共用去重及上限检查，保持当前输入顺序并统计未能加入的曲目。
  function collectTracks(current: number[], requested: readonly number[]) {
    const indices = [...current]
    const seen = new Set(current)
    let existing = 0
    let skipped = 0
    let reason: 'unsupported' | 'limit' | undefined
    for (const index of requested) {
      if (seen.has(index)) {
        existing++
      } else if (!Number.isInteger(index) || !saveableTrack(tracks[index])) {
        skipped++
        reason ??= 'unsupported'
      } else if (indices.length >= maxLocalPlaylistTracks) {
        skipped++
        reason = 'limit'
      } else {
        indices.push(index)
        seen.add(index)
      }
    }
    return { indices, existing, skipped, reason }
  }

  // 锁内按最新名称分配编号，保存失败时不占用编号，也不返回未保存的歌单。
  function createCustomPlaylist(
    trackIndex?: number | number[],
    suggestedName = ''
  ) {
    const requested =
      trackIndex === undefined
        ? []
        : Array.isArray(trackIndex)
          ? trackIndex
          : [trackIndex]
    const failure = {
      saved: false,
      skipped: requested.length,
      reason: 'storage' as const,
    }
    return playlistStorage.edit<{
      playlist?: LocalPlaylist
      saved: boolean
      skipped: number
      reason?: 'storage' | 'limit' | 'unsupported'
    }>(() => {
      if (state.myLists.length >= maxLocalPlaylists)
        return { ...failure, reason: 'limit' }
      const { indices, existing, skipped, reason } = collectTracks(
        [],
        requested
      )
      if (requested.length && !indices.length)
        return { ...failure, reason: 'unsupported' }
      let seq = state._plSeq
      let name: string
      do {
        name = i18n.global.t('playlist.defaultName', { number: ++seq })
      } while (state.myLists.some(list => list.name === name))
      name = suggestedName.trim().slice(0, 60) || name
      const playlist: LocalPlaylist = {
        id: createLocalPlaylistId(),
        name,
        source: '本地自建',
        count: indices.length,
        trackIndices: indices,
      }
      if (!commitLocalPlaylists([...state.myLists, playlist])) return failure
      state._plSeq = seq
      return { playlist, saved: true, skipped: skipped + existing, reason }
    }, failure)
  }

  // 只修改稳定编号匹配的自建歌单，写入失败时保留旧名称。
  function renameCustomPlaylist(id: string, name: string) {
    return playlistStorage.edit(
      () => {
        const item = state.myLists.find(list => list.id === id)
        const next = name.trim().slice(0, 60)
        if (!item || !next) return { renamed: false, saved: true }
        const saved = replaceLocalPlaylist({ ...item, name: next })
        return { renamed: saved, saved }
      },
      { renamed: false, saved: false }
    )
  }

  // 删除前重新核对目标，其他窗口已删除的歌单不重复写入。
  function removeCustomPlaylist(id: string) {
    return playlistStorage.edit(
      () => {
        const lists = state.myLists.filter(item => item.id !== id)
        if (lists.length === state.myLists.length)
          return { removed: false, saved: true }
        const saved = commitLocalPlaylists(lists)
        if (saved) sidebar.forget(id)
        return { removed: saved, saved }
      },
      { removed: false, saved: false }
    )
  }

  // 在目标歌单的最新曲目后面追加，失败时新增数量为零，允许直接重试。
  function addTracksToCustomPlaylist(
    id: string,
    trackIndices: readonly number[]
  ) {
    const failure = {
      added: 0,
      existing: 0,
      skipped: 0,
      saved: false,
      reason: 'storage' as const,
    }
    return playlistStorage.edit<
      | {
          added: number
          existing: number
          skipped: number
          saved: boolean
          reason?: 'storage' | 'limit' | 'unsupported'
        }
      | undefined
    >(() => {
      const item = state.myLists.find(list => list.id === id)
      if (!item) return
      const { indices, existing, skipped, reason } = collectTracks(
        item.trackIndices,
        trackIndices
      )
      const added = indices.length - item.trackIndices.length
      if (
        added &&
        !replaceLocalPlaylist({
          ...item,
          trackIndices: indices,
          count: indices.length,
        })
      )
        return failure
      return { added, existing, skipped, saved: true, reason }
    }, failure)
  }

  // 从最新歌单按曲库索引移除目标，不会误删已移到原位置的另一首曲目。
  function removeTrackFromCustomPlaylist(id: string, trackIndex: number) {
    return playlistStorage.edit(
      () => {
        const item = state.myLists.find(list => list.id === id)
        if (!item?.trackIndices.includes(trackIndex))
          return { removed: false, saved: true }
        const indices = item.trackIndices.filter(index => index !== trackIndex)
        const saved = replaceLocalPlaylist({
          ...item,
          trackIndices: indices,
          count: indices.length,
        })
        return { removed: saved, saved }
      },
      { removed: false, saved: false }
    )
  }

  // 按操作时的来源与相邻目标定位插入点。另一窗口已移除任一项时取消本次移动。
  function reordered<T>(
    original: T[],
    latest: T[],
    from: number,
    to: number
  ): T[] | undefined {
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      from >= original.length
    )
      return
    const after = to > from
    const target = Math.max(
      0,
      Math.min(original.length - 1, after ? to - 1 : to)
    )
    if (target === from) return
    const source = latest.indexOf(original[from]!)
    const anchor = latest.indexOf(original[target]!)
    if (source < 0 || anchor < 0) return
    const position = anchor + Number(after) - Number(source < anchor)
    if (source === position) return
    const result = [...latest]
    result.splice(source, 1)
    result.splice(position, 0, latest[source]!)
    return result
  }

  // 移动自建歌单中的一首曲目，返回实际位置供列表切页并恢复焦点。
  function moveCustomPlaylistTrack(id: string, from: number, to: number) {
    const original = state.myLists.find(item => item.id === id)?.trackIndices
    return playlistStorage.edit(
      () => {
        const item = state.myLists.find(list => list.id === id)
        const indices =
          original && item && reordered(original, item.trackIndices, from, to)
        if (!indices || !item || !original) return { moved: false, saved: true }
        const saved = replaceLocalPlaylist({ ...item, trackIndices: indices })
        return {
          moved: saved,
          saved,
          position: saved ? indices.indexOf(original[from]!) : undefined,
        }
      },
      { moved: false, saved: false }
    )
  }

  // 侧栏按稳定歌单身份移动，持锁期间其他标签页新增的歌单也会保留。
  function moveCustomPlaylist(from: number, to: number) {
    const original = state.myLists
    return playlistStorage.edit(
      () => {
        const lists = reordered(original, state.myLists, from, to)
        if (!lists) return { moved: false, saved: true }
        const saved = commitLocalPlaylists(lists)
        return { moved: saved, saved }
      },
      { moved: false, saved: false }
    )
  }

  // 侧栏跨来源移动按稳定编号和插入间隙定位；纯自建且没有混排记录时兼容旧版顺序。
  function moveSidebarPlaylist(from: number, to: number) {
    const original = sidebar.items.value.map(item => item.id)
    const failure = { moved: false, saved: false }
    return playlistStorage.edit(() => {
      if (!sidebar.refresh()) return failure
      const latest = sidebar.items.value.map(item => item.id)
      const ids = reordered(original, latest, from, to)
      if (!ids) return { moved: false, saved: true }
      if (!state.imported.length && !sidebar.order.value.length) {
        const local = new Map(state.myLists.map(item => [item.id, item]))
        const saved = commitLocalPlaylists(ids.map(id => local.get(id)!))
        return { moved: saved, saved }
      }
      const saved = sidebar.write(ids)
      return { moved: saved, saved }
    }, failure)
  }

  return {
    state,
    tracks,
    registerCatalogTracks,
    registerListeningTracks,
    registerLocalTracks,
    loadLocalAudioLibrary,
    refreshFavorites: favorites.refreshFavorites,
    neteaseFavoriteIds: favorites.neteaseFavoriteIds,
    refreshImportedPlaylist,
    recoverPlaylistMetadata,
    toggleFavorite: favorites.toggleFavorite,
    observeFavoritePlaylist: favorites.observeFavoritePlaylist,
    legacyFavoriteIndices: favorites.legacyIndices,
    profileTracks,
    saveImportedPlaylist,
    saveKugouQrPlaylists,
    removeImportedPlaylist,
    syncPublicPlaylistPage,
    setLinkedProfile,
    saveIslandPreferences,
    savePreferences,
    savePlaybackProgress,
    createCustomPlaylist,
    renameCustomPlaylist,
    removeCustomPlaylist,
    addTracksToCustomPlaylist,
    removeTrackFromCustomPlaylist,
    moveCustomPlaylistTrack,
    moveCustomPlaylist,
    sidebarPlaylists: sidebar.items,
    moveSidebarPlaylist,
  }
})

export type PlayerState = ReturnType<typeof usePlayerStore>['state']
export type PlayerSettings = PlayerState['settings']
