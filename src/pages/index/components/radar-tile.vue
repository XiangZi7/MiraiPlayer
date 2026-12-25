<script setup lang="ts">
import { onDeactivated, onUnmounted, reactive } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import { getSimilarTracks, type CatalogTrack } from '@/api'
import { catalogKey } from '@/services/player/catalog'
import { notify } from '@/services/notification'

const props = defineProps<{
  // 雷达种子：今日推荐曲目，按口味现算相似歌单。
  seeds: CatalogTrack[]
}>()
const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const view = reactive({
  // 正在扫描生成歌单，期间禁用重复生成。
  building: false,
})
let pending: AbortController | undefined
// 离开首页时停止扫描，避免迟到的推荐替换当前播放队列。
function cancelRadar(): void {
  pending?.abort()
  pending = undefined
  view.building = false
}
onDeactivated(cancelRadar)
onUnmounted(cancelRadar)

// 生成私人雷达：多颗种子的相似歌曲合并去重，排除种子本身后整队播放。
async function startRadar(): Promise<void> {
  if (view.building) return
  const seeds = props.seeds
    .filter(track => track.platform === 'netease')
    .slice(0, 3)
  if (!seeds.length) {
    notify('雷达暂无可用种子，等今日推荐加载后再试', 'error')
    return
  }
  view.building = true
  const request = new AbortController()
  pending = request
  const previousQueue = state.queue
  const previousTrack = state.idx
  try {
    const seen = new Set(seeds.map(catalogKey))
    const queue: CatalogTrack[] = []
    for (const seed of seeds) {
      request.signal.throwIfAborted()
      try {
        const similar = await getSimilarTracks(seed.id, request.signal)
        for (const track of similar) {
          const key = catalogKey(track)
          if (seen.has(key)) continue
          seen.add(key)
          queue.push(track)
          if (queue.length >= 24) break
        }
      } catch {
        /* 单颗种子失败不阻断其余种子 */
      }
      if (queue.length >= 24) break
    }
    if (
      request.signal.aborted ||
      previousQueue !== state.queue ||
      previousTrack !== state.idx
    )
      return
    if (!queue.length) throw new Error('相似歌曲暂不可用')
    const indices = registerCatalogTracks(queue)
    controller()?.playTracks(indices, indices[0]!)
    notify(`私人雷达已生成 · ${queue.length} 首`)
  } catch {
    if (!request.signal.aborted)
      notify('私人雷达暂时生成失败，请稍后重试', 'error')
  } finally {
    if (pending === request) {
      pending = undefined
      view.building = false
    }
  }
}
</script>

<template>
  <!-- 雷达歌单整张海报为可聚焦按钮，等待反馈仅占用播放图标的位置。 -->
  <BaseButton
    class="radar-tile"
    :disabled="view.building"
    :aria-busy="view.building"
    aria-label="生成私人雷达歌单"
    @click="startRadar"
  >
    <span class="mode-copy radar-text">
      <b>雷达歌单</b>
      <small>发现相似好歌</small>
      <span class="mode-action radar-action">
        <Icon
          :icon="view.building ? uiIcons['loader-circle'] : uiIcons.play"
          class="size-3.5"
          :class="{
            'fill-current': !view.building,
            'motion-safe:animate-spin': view.building && state.settings.motion,
          }"
          aria-hidden="true"
        />
        {{ view.building ? '扫描中' : '开始扫描' }}
      </span>
    </span>
  </BaseButton>
</template>
