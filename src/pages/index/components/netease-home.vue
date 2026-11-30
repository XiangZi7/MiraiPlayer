<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  useTemplateRef,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  getCatalogPlaylist,
  getCatalogTrack,
  type CatalogPlaylist,
  type CatalogTrack,
} from '@/api'
import { getNeteaseSimilarTracks } from '@/api/netease-home'
import { usePlayer } from '@/composables/usePlayer'
import NeteaseShortcuts from '@/pages/index/components/netease-shortcuts.vue'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { notify } from '@/services/notification'
import { usePlayerStore } from '@/stores/player'

const { state, tracks, controller } = usePlayer()
const { neteaseFavoriteIds, registerCatalogTracks } = usePlayerStore()
const route = useRoute()
const router = useRouter()
const root = useTemplateRef<HTMLElement>('root')
// 平台公开的雷达歌单使用各自的稳定编号，并从歌单接口读取最新内容。
const radarIds = ['5300458264', '5320167908', '5362359247']
const radar = reactive({
  // 公开预览包含真实标题、封面与曲数。
  lists: [] as CatalogPlaylist[],
  // 首页预读和原位重试共用加载状态。
  loading: true,
  // 部分来源失败时保留已成功的卡片并提供重试。
  incomplete: false,
  // 手动重试时重新读取缺失的预览。
  retry: 0,
  // 从歌单详情返回后恢复原卡片的键盘焦点。
  openedId: '',
})
const heartbeat = reactive({
  // 读取红心和相似推荐时，等待状态放在入口按钮内。
  pending: false,
})
let heartbeatRequest: AbortController | undefined

// 只使用播放器已经确认属于当前身份的网易云红心曲目。
const knownFavorites = computed(() =>
  tracks.flatMap((track, index) =>
    track.catalog?.platform === 'netease' && state.liked[index] ? [index] : []
  )
)
const heartbeatCover = computed(
  () => tracks[knownFavorites.value[0] ?? -1]?.cover
)

// 单份雷达失败时继续显示其它来源，离开首页时取消请求。
watch(
  [() => route.name, () => radar.retry],
  async ([page], _, onCleanup) => {
    if (page !== 'home') return
    const request = new AbortController()
    onCleanup(() => request.abort())
    radar.loading = true
    radar.incomplete = false
    const lists = new Map(radar.lists.map(list => [list.id, list]))
    const pending = radarIds.filter(id => !lists.has(id))
    await Promise.allSettled(
      pending.map(async id => {
        const list = await getCatalogPlaylist(
          'netease',
          id,
          1,
          1,
          request.signal
        )
        if (
          list.platform !== 'netease' ||
          list.id !== id ||
          !list.title ||
          !list.tracks.length
        )
          return
        lists.set(id, list)
      })
    )
    if (request.signal.aborted) return
    radar.lists = radarIds.flatMap(id => lists.get(id) ?? [])
    radar.incomplete = radar.lists.length < radarIds.length
    radar.loading = false
  },
  { immediate: true }
)

// 登录入口沿用播放器的路由历史，打开网易云的扫码弹窗。
function openLogin(): void {
  controller()?.navigate(
    'connect',
    undefined,
    false,
    '/connect?platform=netease'
  )
}

// 雷达的曲目与播放仍由已有完整歌单页读取。
function openRadar(id: string): void {
  radar.openedId = id
  const path = router.resolve({
    name: 'discovery',
    params: { platform: 'netease', id },
  }).fullPath
  controller()?.navigate('discovery', undefined, false, path)
}

// 返回首页时保留雷达入口的焦点，页面滚动位置沿用返回前的记录。
onActivated(async () => {
  if (!radar.openedId) return
  await nextTick()
  if (route.name !== 'home') return
  root.value
    ?.querySelector<HTMLElement>(`[data-netease-radar-id="${radar.openedId}"]`)
    ?.focus({ preventScroll: true })
  radar.openedId = ''
})

// 切换账号、歌曲或页面后，旧请求不得改写当前队列。
function cancelHeartbeat(): void {
  heartbeatRequest?.abort()
  heartbeatRequest = undefined
  heartbeat.pending = false
}
onBeforeUnmount(cancelHeartbeat)
onDeactivated(cancelHeartbeat)
watch(
  [
    () => route.name,
    () => state.queue,
    () => state.idx,
    playbackRevision,
    playbackAccount,
  ],
  cancelHeartbeat,
  { flush: 'sync' }
)

// 读取少量有真实红心记录的种子，用网易云相似曲目组建可播放队列。
async function startHeartbeat(): Promise<void> {
  if (heartbeat.pending) return
  const local = knownFavorites.value
  if (!local.length && !playbackAccount.value?.favorites) {
    openLogin()
    return
  }
  const request = new AbortController()
  heartbeatRequest = request
  heartbeat.pending = true
  const { signal } = request
  try {
    const savedIds = local.length < 3 ? await neteaseFavoriteIds() : []
    if (signal.aborted || (savedIds === null && !local.length)) return
    const localById = new Map(
      local.map(index => [tracks[index]!.catalog!.id, index])
    )
    const current = local.includes(state.idx)
      ? [tracks[state.idx]!.catalog!.id]
      : []
    const candidates = [
      ...new Set([...current, ...localById.keys(), ...(savedIds ?? [])]),
    ].slice(0, 4)
    if (!candidates.length) {
      notify('先红心一首网易云歌曲，再开启心动模式。')
      return
    }
    const remote = await Promise.allSettled(
      candidates
        .filter(id => !localById.has(id))
        .map(async id => {
          const song = await getCatalogTrack('netease', id, signal)
          if (song.platform === 'netease' && song.id === id) return song
        })
    )
    if (signal.aborted) return
    const fresh = remote.flatMap(result =>
      result.status === 'fulfilled' && result.value ? [result.value] : []
    )
    if (!fresh.length && !local.length) {
      notify('暂时无法读取红心歌曲，请稍后重试。', 'error')
      return
    }
    const freshById = new Map(fresh.map(song => [song.id, song]))
    const recommend = new Map<string, CatalogTrack>()
    let seedId: string | undefined
    for (const id of candidates) {
      const registered = localById.get(id)
      const seed =
        registered === undefined ? freshById.get(id) : tracks[registered]
      if (!seed) continue
      const songs = await getNeteaseSimilarTracks(id, seed.artists?.[0], signal)
      if (signal.aborted) return
      for (const song of songs)
        if (song.platform === 'netease' && !candidates.includes(song.id))
          recommend.set(song.id, song)
      if (recommend.size) {
        seedId = id
        break
      }
    }
    if (!seedId) {
      notify('这些红心歌曲暂时没有相似推荐。')
      return
    }
    const hydrated = registerCatalogTracks(fresh)
    fresh.forEach((song, position) =>
      localById.set(song.id, hydrated[position]!)
    )
    const seed = localById.get(seedId)
    if (seed === undefined) return
    const others = [...localById.values()]
      .filter(index => index !== seed)
      .slice(0, 3)
    const similar = registerCatalogTracks([...recommend.values()])
    const queue = [seed, ...similar.slice(0, 2), ...others, ...similar.slice(2)]
    controller()?.playTracks([...new Set(queue)], seed)
  } catch (error) {
    if (!signal.aborted)
      notify(
        error instanceof Error ? error.message : '心动模式暂时无法开启。',
        'error'
      )
  } finally {
    if (heartbeatRequest === request) cancelHeartbeat()
  }
}
</script>

<template>
  <div
    ref="root"
    class="min-w-0"
  >
    <NeteaseShortcuts
      :cover="heartbeatCover"
      :heartbeat-loading="heartbeat.pending"
      :radars="radar.lists"
      :radar-loading="radar.loading"
      :radar-incomplete="radar.incomplete"
      :motion="state.settings.motion"
      @heartbeat="startHeartbeat"
      @open-radar="openRadar"
      @retry-radar="radar.retry++"
    />
  </div>
</template>
