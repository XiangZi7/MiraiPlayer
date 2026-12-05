import { computed, onActivated, onMounted, reactive } from 'vue'
import {
  getCatalogPlatforms,
  getMvCapabilities,
  getPlaylistSearchPlatforms,
  musicPlatforms,
  linkedMusicPlatforms,
  type MusicPlatform,
  type MvCapabilities,
} from '@/api'
import {
  getSearchDiscoveryCapabilities,
  type SearchDiscoveryCapabilities,
} from '@/api/search-discovery'
import {
  getAccountRecommendationModes,
  type AccountRecommendationMode,
} from '@/api/netease-home'
import { getRecentHistoryPlatforms } from '@/api/recent-history'
import {
  getPlatformAccountCapabilities,
  getTrackCatalogCapabilities,
  type TrackCatalogCapability,
} from '@/api/catalog-capabilities'
import { getPodcastPlatforms } from '@/api/podcasts'
import {
  getAccountLibraryCapabilities,
  type AccountLibraryCapability,
} from '@/api/account-library'
import {
  getAccountCollectionsCapabilities,
  type AccountCollectionsCapability,
} from '@/api/account-collections'
import {
  getCommentActions,
  type CommentActionCapability,
} from '@/api/comment-actions'
import { catalogAccountDesktop } from '@/services/player/catalog-account-session'
import type { PlayerState } from '@/stores/player'

const discovery = reactive({
  // 在线服务公布的曲库，旧服务不可用时仍可使用客户端内置的平台。
  platforms: null as MusicPlatform[] | null,
  // 首次平台探测结束后允许请求对应在线列表。
  platformCheckFinished: false,
  // 独立的公开歌单搜索能力，空数组表示已明确关闭。
  playlistSearch: null as MusicPlatform[] | null,
  // 独立的 MV 目录能力，缺失的平台不影响曲库或歌词。
  mvs: null as Partial<Record<MusicPlatform, MvCapabilities>> | null,
  // 歌手、专辑和热搜能力有独立的上线计划，只有服务明确声明才显示。
  searchDiscovery: null as Partial<
    Record<MusicPlatform, SearchDiscoveryCapabilities>
  > | null,
  // 已发布的网易云账号推荐入口，独立于公开的歌曲电台和搜索。
  accountRecommendations: null as AccountRecommendationMode[] | null,
  // 已开放读取账号最近播放的平台，与账号是否已授权分开核对。
  recentHistory: null as MusicPlatform[] | null,
  // 单曲能力与歌单、榜单和账号无关，QQ 试听只在服务明确公布时开放。
  trackCatalog: null as Partial<
    Record<MusicPlatform, TrackCatalogCapability>
  > | null,
  // 只有后端确认账号网关及平台可用时才显示相应登录入口。
  accountAuth: null as MusicPlatform[] | null,
  // 播客目录有独立的公开能力，不影响歌曲电台。
  podcasts: null as MusicPlatform[] | null,
  // 仅服务明确公布时开放账号歌单管理和扫码授权。
  accountLibrary: null as AccountLibraryCapability[] | null,
  // 账号艺人关注与专辑收藏使用独立能力。
  accountCollections: null as AccountCollectionsCapability[] | null,
  // 匿名评论和登录后的发布能力分别探测。
  commentActions: null as CommentActionCapability[] | null,
})
type Feature = Exclude<keyof typeof discovery, 'platformCheckFinished'>
const requests = new Map<Feature, Promise<void>>()
const ACCOUNT_AUTH_REFRESH_INTERVAL = 15_000
let accountAuthCheckedAt = 0

export const onlineCatalogPlatforms = computed(() =>
  linkedMusicPlatforms.filter(
    platform => !discovery.platforms || discovery.platforms.includes(platform)
  )
)
export const onlineTrackPlatforms = computed<MusicPlatform[]>(() => {
  const platforms: MusicPlatform[] = [...onlineCatalogPlatforms.value]
  const qq = discovery.trackCatalog?.qq
  if (
    discovery.platformCheckFinished &&
    discovery.platforms?.includes('qq') &&
    qq?.trackSearch === true &&
    qq.trackDetail === true &&
    qq.lyrics === true &&
    qq.playback === 'preview-only'
  )
    platforms.push('qq')
  const bilibili = discovery.trackCatalog?.bilibili
  if (
    discovery.platformCheckFinished &&
    discovery.platforms?.includes('bilibili') &&
    bilibili?.trackSearch === true &&
    bilibili.trackDetail === true &&
    bilibili.lyrics === true &&
    bilibili.playback === 'standard' &&
    bilibili.queryMode === 'identifier'
  )
    platforms.push('bilibili')
  const migu = discovery.trackCatalog?.migu
  if (
    discovery.platformCheckFinished &&
    discovery.platforms?.includes('migu') &&
    migu?.trackSearch === true &&
    migu.trackDetail === true &&
    migu.lyrics === true &&
    migu.playback === 'standard'
  )
    platforms.push('migu')
  const soda = discovery.trackCatalog?.soda
  if (
    discovery.platformCheckFinished &&
    discovery.platforms?.includes('soda') &&
    soda?.trackSearch === true &&
    soda.trackDetail === true &&
    soda.lyrics === true &&
    soda.playback === 'standard' &&
    soda.queryMode === 'identifier'
  )
    platforms.push('soda')
  return platforms
})
// 内容导入保留三个账号平台，再加入网关已开放的公开曲库，侧栏和卡片复用此顺序。
export const contentImportPlatforms = computed(() => [
  ...new Set<MusicPlatform>([
    ...linkedMusicPlatforms,
    ...onlineTrackPlatforms.value,
  ]),
])
export const catalogPlatformsReady = computed(
  () => discovery.platformCheckFinished
)
export const playlistSearchPlatforms = computed(() => discovery.playlistSearch)
export const platformAccountPlatforms = computed(() =>
  catalogAccountDesktop ? (discovery.accountAuth ?? []) : []
)
export const catalogMvCapabilities = computed(() => discovery.mvs)
export const catalogSearchDiscovery = computed(() => discovery.searchDiscovery)
export const accountRecommendationModes = computed(
  () => discovery.accountRecommendations ?? []
)
export const recentHistoryPlatforms = computed(
  () => discovery.recentHistory ?? []
)
export const podcastPlatforms = computed(() => discovery.podcasts ?? [])
export const accountLibraryCapability = computed(() =>
  discovery.accountLibrary?.find(
    item => item?.platform === 'netease' && item.playlistRead === true
  )
)
export const accountCollectionsCapability = computed(() =>
  discovery.accountCollections?.find(
    item =>
      item?.platform === 'netease' &&
      (item.albumRead === true || item.artistRead === true)
  )
)
export const neteaseCommentActions = computed(() =>
  discovery.commentActions?.find(
    item =>
      item?.platform === 'netease' &&
      Array.isArray(item.resourceKinds) &&
      (item.post === true || item.reply === true || item.like === true)
  )
)

// 保留实际公布且客户端能够处理的标识，维持既有的标签顺序。
function supportedPlatforms(value: unknown): MusicPlatform[] | null {
  if (
    !Array.isArray(value) ||
    !value.every(platform => typeof platform === 'string')
  )
    return null
  return musicPlatforms.filter(platform => value.includes(platform))
}

// 合并 MV 页面和搜索页取得的能力，旧服务缺少的新字段仍按未知处理。
export function rememberCatalogMvCapabilities(value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const result = value as Partial<Record<MusicPlatform, MvCapabilities>>
  const supported: Partial<Record<MusicPlatform, MvCapabilities>> = {}
  for (const platform of musicPlatforms) {
    const item = result[platform]
    if (
      item &&
      typeof item.search === 'boolean' &&
      typeof item.detail === 'boolean'
    )
      supported[platform] = item
  }
  discovery.mvs = supported
}

// 复用已确认的平台和功能声明；账号网关状态随进入页面或重新聚焦更新。
function discoverFeature(
  feature: Feature,
  force = false
): Promise<void> | undefined {
  if (feature === 'accountAuth' && !catalogAccountDesktop) return
  const existing = requests.get(feature)
  if (existing) return existing
  const ready = discovery[feature] !== null
  if (
    ready &&
    (feature !== 'accountAuth' ||
      (!force &&
        Date.now() - accountAuthCheckedAt < ACCOUNT_AUTH_REFRESH_INTERVAL))
  )
    return
  const signal = AbortSignal.timeout(2_200)
  // 每条能力独立更新，服务未部署或临时失败时保持当前默认行为。
  async function load(): Promise<void> {
    if (feature === 'platforms')
      discovery.platforms = supportedPlatforms(
        await getCatalogPlatforms(signal)
      )
    else if (feature === 'playlistSearch')
      discovery.playlistSearch = supportedPlatforms(
        await getPlaylistSearchPlatforms(signal)
      )
    else if (feature === 'mvs')
      rememberCatalogMvCapabilities(await getMvCapabilities(signal))
    else if (feature === 'recentHistory')
      discovery.recentHistory = supportedPlatforms(
        await getRecentHistoryPlatforms(signal)
      )
    else if (feature === 'podcasts')
      discovery.podcasts = supportedPlatforms(await getPodcastPlatforms(signal))
    else if (feature === 'accountAuth') {
      const capabilities = await getPlatformAccountCapabilities(signal)
      discovery.accountAuth = supportedPlatforms(capabilities?.platforms)
      accountAuthCheckedAt = Date.now()
    } else if (feature === 'accountLibrary') {
      const capabilities = await getAccountLibraryCapabilities(signal)
      if (Array.isArray(capabilities)) discovery.accountLibrary = capabilities
    } else if (feature === 'accountCollections') {
      const capabilities = await getAccountCollectionsCapabilities(signal)
      if (Array.isArray(capabilities))
        discovery.accountCollections = capabilities
    } else if (feature === 'commentActions') {
      const capabilities = await getCommentActions(signal)
      if (Array.isArray(capabilities)) discovery.commentActions = capabilities
    } else if (feature === 'trackCatalog') {
      const capabilities = await getTrackCatalogCapabilities(signal)
      if (
        capabilities &&
        typeof capabilities === 'object' &&
        !Array.isArray(capabilities)
      )
        discovery.trackCatalog = capabilities
    } else if (feature === 'accountRecommendations') {
      const capabilities = await getAccountRecommendationModes(signal)
      if (Array.isArray(capabilities?.netease))
        discovery.accountRecommendations = capabilities.netease.filter(
          mode => mode === 'heartbeat' || mode === 'private-fm'
        )
    } else {
      const capabilities = await getSearchDiscoveryCapabilities(signal)
      if (
        capabilities &&
        typeof capabilities === 'object' &&
        !Array.isArray(capabilities)
      )
        discovery.searchDiscovery = capabilities
    }
  }
  const request = load()
    .catch(() => {
      if (feature === 'accountAuth') discovery.accountAuth = null
    })
    .finally(() => {
      if (feature === 'platforms') discovery.platformCheckFinished = true
      requests.delete(feature)
    })
  requests.set(feature, request)
  return request
}

// 主动核对账号网关可跳过短缓存，窗口焦点更新仍复用刚取得的结果。
export async function refreshPlatformAccountPlatforms(
  force = true
): Promise<void> {
  await discoverFeature('accountAuth', force)
}

// 等待指定能力的探测完成，复用页面已发起的请求和已确认的结果。
export async function loadCatalogCapabilities(
  ...features: Feature[]
): Promise<void> {
  await Promise.all(features.map(feature => discoverFeature(feature)))
}

// 页面只读取自己依赖的能力，返回页面时可重新探测临时失败的接口。
export function useCatalogCapabilities(...features: Feature[]): void {
  // 同次挂载和激活共用正在运行的请求。
  function refresh(): void {
    features.forEach(feature => discoverFeature(feature))
  }
  onMounted(refresh)
  onActivated(refresh)
}

// 标题栏、搜索页和结果请求共用有效的曲库，保留本地搜索与用户原有偏好。
export function useSearchCatalogPlatform(
  player: Pick<PlayerState, 'searchPlatform'>
) {
  useCatalogCapabilities('platforms', 'trackCatalog')
  return computed({
    // 当前平台下线时只回退查询范围，保留已有的平台偏好值。
    get: () => {
      const selected = player.searchPlatform
      if (selected === 'local' || onlineTrackPlatforms.value.includes(selected))
        return selected
      return onlineTrackPlatforms.value[0] ?? 'local'
    },
    // 限定为当前可选的曲库，过渡期间的旧选项不能被再次写入。
    set: (value: PlayerState['searchPlatform']) => {
      if (value === 'local' || onlineTrackPlatforms.value.includes(value))
        player.searchPlatform = value
    },
  })
}

// 路由与能力声明不同步时撤下具体搜索入口，其余平台能力继续可用。
export function markCatalogSearchUnavailable(
  platform: MusicPlatform,
  kind: 'playlists' | 'mvs' | 'artists' | 'albums'
): void {
  if (kind === 'playlists' && discovery.playlistSearch)
    discovery.playlistSearch = discovery.playlistSearch.filter(
      source => source !== platform
    )
  if (kind === 'mvs') {
    const capability = discovery.mvs?.[platform]
    if (capability) capability.search = false
  }
  if (kind === 'artists' || kind === 'albums') {
    const capability = discovery.searchDiscovery?.[platform]
    if (capability) capability[kind] = false
  }
}
