<script setup lang="ts">
import { computed, onDeactivated, onUnmounted, reactive, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import { getCatalogTrack, getSimilarTracks, type CatalogTrack } from '@/api'
import { getNeteaseAccountMode } from '@/api/netease-home'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { catalogKey } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { notify } from '@/services/notification'

const props = defineProps<{
  // 无红心种子时回退使用的今日推荐曲目。
  seeds: CatalogTrack[]
}>()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
useCatalogCapabilities('accountRecommendations')
const official = computed(
  () =>
    !!playbackAccount.value &&
    accountRecommendationModes.value.includes('heartbeat')
)
let pending: AbortController | undefined
const view = reactive({
  // 正在拉取种子详情与相似歌曲，期间禁用重复开启。
  building: false,
})
// 红心曲目里带网易云目录信息的数量，决定种子来源文案。
const likedCatalog = computed(() =>
  tracks.filter(
    (track, index) =>
      state.liked[index] && track.catalog?.platform === 'netease'
  )
)
// 未登录且没有红心时，说明实际采用的推荐来源。
const subtitle = computed(() =>
  official.value
    ? '网易云账号推荐'
    : likedCatalog.value.length
      ? '从喜欢的歌出发'
      : '从今日推荐出发'
)

// 组装心动种子：优先红心曲目的完整目录信息，不足时回退今日推荐。
async function collectSeeds(signal: AbortSignal): Promise<CatalogTrack[]> {
  const seeds: CatalogTrack[] = []
  for (const track of likedCatalog.value.slice(0, 3)) {
    try {
      seeds.push(await getCatalogTrack('netease', track.catalog!.id, signal))
    } catch {
      /* 单个种子失败不阻断其余种子 */
    }
  }
  if (seeds.length) return seeds
  return props.seeds.filter(track => track.platform === 'netease').slice(0, 3)
}

// 离开卡片或切换账号后取消推荐，防止已有曲目被旧请求替换。
function cancelHeartbeat(): void {
  pending?.abort()
  pending = undefined
  view.building = false
}
watch([playbackRevision, official], cancelHeartbeat, { flush: 'sync' })
onDeactivated(cancelHeartbeat)
onUnmounted(cancelHeartbeat)

// 带设备授权时播放平台原序，其他场景按本机红心和相似曲生成队列。
async function startHeartbeat(): Promise<void> {
  if (view.building) return
  view.building = true
  const request = new AbortController()
  pending = request
  const previousQueue = state.queue
  const previousTrack = state.idx
  const useOfficial = official.value
  try {
    if (useOfficial) {
      const songs = await getNeteaseAccountMode('heartbeat', request.signal)
      if (
        request.signal.aborted ||
        previousQueue !== state.queue ||
        previousTrack !== state.idx
      )
        return
      if (!songs.length) {
        notify('网易云暂无心动曲目，可以先收藏喜欢的歌曲')
        return
      }
      const indices = registerCatalogTracks(songs)
      if (indices[0] === undefined) throw new Error('没有可用的心动曲目')
      controller()?.playTracks(indices, indices[0])
      return
    }
    const seeds = await collectSeeds(request.signal)
    request.signal.throwIfAborted()
    if (!seeds.length) throw new Error('暂无可用种子')
    const queue: CatalogTrack[] = []
    const seen = new Set<string>()
    // 一首种子接三首相似，去重后保留交替顺序。
    function push(track: CatalogTrack): void {
      const key = catalogKey(track)
      if (seen.has(key)) return
      seen.add(key)
      queue.push(track)
    }
    for (const seed of seeds) {
      push(seed)
      try {
        const similar = await getSimilarTracks(seed.id, request.signal)
        similar.slice(0, 3).forEach(push)
      } catch {
        /* 相似拉取失败时只保留种子本身 */
      }
      request.signal.throwIfAborted()
    }
    if (previousQueue !== state.queue || previousTrack !== state.idx) return
    if (queue.length < 2) throw new Error('相似歌曲暂不可用')
    const indices = registerCatalogTracks(queue)
    controller()?.playTracks(indices, indices[0]!)
    notify(`心动模式已开启 · ${queue.length} 首`)
  } catch {
    if (!request.signal.aborted)
      notify(
        useOfficial
          ? '网易云心动推荐暂不可用，请稍后重试'
          : '心动模式暂时开启失败，请稍后重试',
        'error'
      )
  } finally {
    if (pending === request) {
      pending = undefined
      view.building = false
    }
  }
}
</script>

<template>
  <!-- 心动模式整张海报为可聚焦按钮，等待反馈仅占用播放图标的位置。 -->
  <BaseButton
    class="heartbeat-tile"
    :disabled="view.building"
    :aria-busy="view.building"
    aria-label="开启心动模式"
    @click="startHeartbeat"
  >
    <span class="mode-copy hb-text">
      <b>心动模式</b>
      <small>{{ subtitle }}</small>
      <span class="mode-action hb-action">
        <Icon
          :icon="view.building ? uiIcons['loader-circle'] : uiIcons.play"
          class="size-3.5"
          :class="{
            'fill-current': !view.building,
            'motion-safe:animate-spin': view.building && state.settings.motion,
          }"
          aria-hidden="true"
        />
        {{ view.building ? '生成中' : '开启心动' }}
      </span>
    </span>
  </BaseButton>
</template>
