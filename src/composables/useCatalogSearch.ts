import { computed, reactive, toRef, toRefs, watch } from 'vue'
import {
  getPlaylistSearchPlatforms,
  getMvCapabilities,
  searchCatalog,
  searchCatalogPlaylists,
  searchMvs,
  type CatalogPage,
  type MusicPlatform,
  type MvCapabilities,
  type MvSearchPage,
  type PlaylistSearchPage,
} from '@/api'
import type { PlayerState } from '@/stores/player'
import { notify } from '@/services/notification'

export const searchPageSize = 10

// 在搜索页按平台和页码取结果，离开页面及更改查询时取消过期请求。
export function useCatalogSearch(player: PlayerState) {
  const platform = toRef(player, 'searchPlatform')
  const kind = toRef(player, 'searchKind')
  const state = reactive({
    /** 服务端声明支持歌单搜索的平台。 */
    playlistPlatforms: null as MusicPlatform[] | null,
    /** 服务端声明的 MV 平台能力，包含搜索与详情。 */
    mvCapabilities: null as Record<MusicPlatform, MvCapabilities> | null,
    /** 当前搜索页码。 */
    pageNum: 1,
    /** 仅保存最新请求对应的结果页。 */
    result: null as CatalogPage | PlaylistSearchPage | MvSearchPage | null,
    /** 等待当前结果页。 */
    loading: false,
    /** 请求失败时允许原位重试。 */
    failed: false,
    /** 重新请求同一页的次数。 */
    retry: 0,
  })
  const query = computed(() => player.query.trim())
  const supportsPlaylists = computed(
    () =>
      platform.value !== 'local' &&
      !!state.playlistPlatforms?.includes(platform.value)
  )
  const supportsMvs = computed(() => {
    if (platform.value === 'local') return false
    const capability = state.mvCapabilities?.[platform.value]
    return capability?.search === true && capability.detail === true
  })
  const activeKind = computed(() => {
    if (kind.value === 'playlists' && supportsPlaylists.value)
      return 'playlists'
    if (kind.value === 'mvs' && supportsMvs.value) return 'mvs'
    return 'tracks'
  })
  // 两类能力独立读取，旧版服务端或暂时失败时保留当前可用的搜索入口。
  watch(
    () => player.page,
    (page, _, onCleanup) => {
      if (page !== 'search') return
      const abort = new AbortController()
      onCleanup(() => abort.abort())
      if (state.playlistPlatforms === null)
        void getPlaylistSearchPlatforms(abort.signal)
          .then(platforms => {
            if (!abort.signal.aborted && Array.isArray(platforms))
              state.playlistPlatforms = platforms
          })
          .catch(() => undefined)
      if (state.mvCapabilities === null)
        void getMvCapabilities(abort.signal)
          .then(capabilities => {
            if (!abort.signal.aborted && capabilities)
              state.mvCapabilities = capabilities
          })
          .catch(() => undefined)
    },
    { immediate: true }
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
      query,
      () => state.pageNum,
      activeKind,
      () => player.queryRevision,
      () => state.retry,
    ],
    ([page, platform, keyword, pageNum, kind], _previous, onCleanup) => {
      state.result = null
      state.failed = false
      state.loading = page === 'search' && platform !== 'local' && !!keyword
      if (page !== 'search' || platform === 'local' || !keyword) return

      const abort = new AbortController()
      // 仅在已提交搜索词、切换平台或操作分页时请求服务端，校验返回的身份及列表类型。
      async function load(platform: MusicPlatform) {
        try {
          const search =
            kind === 'playlists'
              ? searchCatalogPlaylists
              : kind === 'mvs'
                ? searchMvs
                : searchCatalog
          const result = await search(
            platform,
            keyword,
            pageNum,
            searchPageSize,
            abort.signal
          )
          if (abort.signal.aborted) return
          if (
            result.platform !== platform ||
            result.pageNum !== pageNum ||
            (kind === 'mvs'
              ? !('videos' in result) ||
                !Array.isArray(result.videos) ||
                result.videos.some(video => video.platform !== platform)
              : kind === 'playlists'
                ? !('playlists' in result)
                : !('tracks' in result))
          )
            throw new Error('音乐服务返回的搜索结果不一致，请重试。')
          state.result = result
        } catch (error) {
          if (abort.signal.aborted) return
          if (
            kind === 'playlists' &&
            error instanceof Error &&
            error.name === 'playlist_search_unsupported'
          ) {
            state.playlistPlatforms =
              state.playlistPlatforms?.filter(source => source !== platform) ??
              []
            return
          }
          if (
            kind === 'mvs' &&
            state.mvCapabilities &&
            error instanceof Error &&
            ['mv_capability_unsupported', 'route_not_found'].includes(
              error.name
            )
          ) {
            state.mvCapabilities[platform].search = false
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
    supportsPlaylists,
    supportsMvs,
    activeKind,
    ...toRefs(state),
  }
}
