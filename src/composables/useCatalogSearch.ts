import { computed, reactive, toRef, toRefs, watch } from 'vue'
import {
  searchCatalog,
  searchCatalogPlaylists,
  searchMvs,
  type CatalogPage,
  type MusicPlatform,
  type MvSearchPage,
  type PlaylistSearchPage,
} from '@/api'
import {
  searchCatalogCollections,
  type CatalogSearchKind,
  type CollectionSearchPage,
} from '@/api/search-discovery'
import {
  catalogMvCapabilities,
  catalogPlatformsReady,
  catalogSearchDiscovery,
  markCatalogSearchUnavailable,
  playlistSearchPlatforms,
  useCatalogCapabilities,
  useSearchCatalogPlatform,
} from '@/composables/useCatalogCapabilities'
import type { PlayerState } from '@/stores/player'
import {
  catalogPageFreshnessMs,
  isLinkedMusicPlatform,
} from '@/constants/music'
import { notify } from '@/services/notification'
import { HttpError } from '@/utils/http'

export const searchPageSize = 10
type SearchResult =
  CatalogPage | PlaylistSearchPage | MvSearchPage | CollectionSearchPage

// 核对类型与资源身份，避免把别的平台或分类结果写进当前列表。
function matchesKind(
  result: SearchResult,
  kind: CatalogSearchKind,
  platform: MusicPlatform
): boolean {
  if (kind === 'mvs')
    return (
      'videos' in result &&
      Array.isArray(result.videos) &&
      result.videos.every(video => video?.platform === platform)
    )
  if (kind === 'playlists')
    return 'playlists' in result && Array.isArray(result.playlists)
  if (kind === 'tracks')
    return 'tracks' in result && Array.isArray(result.tracks)
  return (
    'items' in result &&
    Array.isArray(result.items) &&
    typeof result.hasMore === 'boolean' &&
    result.items.every(
      item =>
        typeof item?.id === 'string' &&
        /^[1-9]\d{0,19}$/.test(item.id) &&
        typeof item.title === 'string' &&
        !!item.title.trim() &&
        (item.description === null || typeof item.description === 'string') &&
        (item.coverUrl === null || typeof item.coverUrl === 'string')
    )
  )
}

// 按提交的搜索条件取数，切走时取消未完成请求并保留最近成功的结果页。
export function useCatalogSearch(player: PlayerState) {
  const platform = useSearchCatalogPlatform(player)
  useCatalogCapabilities('playlistSearch', 'mvs', 'searchDiscovery')
  const kind = toRef(player, 'searchKind')
  const state = reactive({
    /** 当前搜索页码。 */
    pageNum: 1,
    /** 仅保存最新请求对应的结果页。 */
    result: null as SearchResult | null,
    /** 等待当前结果页。 */
    loading: false,
    /** 请求失败时允许原位重试。 */
    failed: false,
    /** 重新请求同一页的次数。 */
    retry: 0,
  })
  let completedKey = ''
  let freshUntil = 0
  const query = computed(() => player.query.trim())
  const supportsPlaylists = computed(
    () =>
      platform.value !== 'local' &&
      !!playlistSearchPlatforms.value?.includes(platform.value)
  )
  const supportsMvs = computed(() => {
    if (platform.value === 'local') return false
    const capability = catalogMvCapabilities.value?.[platform.value]
    return capability?.search === true && capability.detail === true
  })
  const supportedKinds = computed(() => {
    const choices: CatalogSearchKind[] = ['tracks']
    if (platform.value !== 'local' && !isLinkedMusicPlatform(platform.value))
      return choices
    if (supportsPlaylists.value) choices.push('playlists')
    if (platform.value !== 'local') {
      const discovery = catalogSearchDiscovery.value?.[platform.value]
      if (discovery?.artists === true) choices.push('artists')
      if (discovery?.albums === true) choices.push('albums')
    }
    if (supportsMvs.value) choices.push('mvs')
    return choices
  })
  const activeKind = computed(() =>
    supportedKinds.value.includes(kind.value) ? kind.value : 'tracks'
  )
  watch(
    [() => player.queryRevision, platform, activeKind],
    () => {
      state.pageNum = 1
    },
    { flush: 'sync' }
  )

  watch(
    [
      () => player.page,
      platform,
      catalogPlatformsReady,
      query,
      () => state.pageNum,
      activeKind,
      () => player.queryRevision,
      () => state.retry,
    ],
    (
      [page, platform, ready, keyword, pageNum, kind, revision, retry],
      _previous,
      onCleanup
    ) => {
      if (page !== 'search') {
        state.loading = false
        return
      }
      const key = JSON.stringify([
        platform,
        keyword,
        pageNum,
        kind,
        revision,
        retry,
      ])
      if (state.result && key === completedKey && Date.now() < freshUntil)
        return
      state.result = null
      state.failed = false
      state.loading = platform !== 'local' && !!keyword
      if (platform === 'local' || !keyword || !ready) return

      const abort = new AbortController()
      // 仅在已提交搜索词、切换平台或操作分页时请求服务端，校验返回的身份及列表类型。
      async function load(platform: MusicPlatform) {
        try {
          const args = [keyword, pageNum, searchPageSize, abort.signal] as const
          const result =
            kind === 'artists' || kind === 'albums'
              ? await searchCatalogCollections(platform, kind, ...args)
              : await (
                  kind === 'playlists'
                    ? searchCatalogPlaylists
                    : kind === 'mvs'
                      ? searchMvs
                      : searchCatalog
                )(platform, ...args)
          if (abort.signal.aborted) return
          if (
            result.platform !== platform ||
            result.pageNum !== pageNum ||
            !matchesKind(result, kind, platform)
          )
            throw new Error('音乐服务返回的搜索结果不一致，请重试。')
          state.result = result
          completedKey = key
          freshUntil = Date.now() + catalogPageFreshnessMs
        } catch (error) {
          if (abort.signal.aborted) return
          if (
            kind === 'playlists' &&
            error instanceof Error &&
            error.name === 'playlist_search_unsupported'
          ) {
            markCatalogSearchUnavailable(platform, 'playlists')
            return
          }
          if (
            kind === 'mvs' &&
            error instanceof Error &&
            ['mv_capability_unsupported', 'route_not_found'].includes(
              error.name
            )
          ) {
            markCatalogSearchUnavailable(platform, 'mvs')
            return
          }
          if (
            (kind === 'artists' || kind === 'albums') &&
            error instanceof HttpError &&
            (error.name === 'route_not_found' || error.status === 501)
          ) {
            markCatalogSearchUnavailable(platform, kind)
            return
          }
          state.failed = true
          notify(
            error instanceof Error ? error.message : '搜索失败，请重试。',
            'error'
          )
        } finally {
          if (!abort.signal.aborted) state.loading = false
        }
      }
      onCleanup(() => abort.abort())
      void load(platform)
    },
    { immediate: true }
  )

  return {
    query,
    platform,
    kind,
    supportedKinds,
    activeKind,
    ...toRefs(state),
  }
}
