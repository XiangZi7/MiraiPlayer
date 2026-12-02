<script setup lang="ts">
import { reactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import type { CatalogTrack, MusicPlatform } from '@/api'
import { chartRouteUnavailable, getCharts, getChartTracks, type ChartTrackPage } from '@/api/charts'
import { platformNames } from '@/services/player/catalog'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  platform?: MusicPlatform
  enabled: boolean
}>()
const emit = defineEmits<{ play: [songs: CatalogTrack[], position: number] }>()
const { state, controller } = usePlayer()
const router = useRouter()
const view = reactive({
  // 只保留当前平台已经确认的榜单预览及名次。
  chart: null as ChartTrackPage | null,
  // 区分旧服务、空榜单、临时失败和正常请求。
  phase: 'loading' as 'loading' | 'ready' | 'unsupported' | 'empty' | 'failed',
  // 允许用户原位重试临时失败的请求。
  retry: 0,
})

// 首页独立读取当前平台的首个真实榜单，切换或离开时取消旧预览。
watch([() => props.enabled, () => props.platform, () => view.retry], async ([enabled, platform], _, onCleanup) => {
  view.chart = null
  view.phase = 'loading'
  if (!enabled) return
  if (!platform) {
    view.phase = 'empty'
    return
  }
  const request = new AbortController()
  onCleanup(() => request.abort())
  try {
    const charts = await getCharts(platform, request.signal)
    if (request.signal.aborted) return
    if (!charts) {
      view.phase = 'unsupported'
      return
    }
    const first = charts[0]
    if (!first) {
      view.phase = 'empty'
      return
    }
    const preview = await getChartTracks(platform, first.id, 1, 4, request.signal)
    if (request.signal.aborted) return
    view.chart = preview
    view.phase = preview.tracks.length ? 'ready' : 'empty'
  } catch (error) {
    if (!request.signal.aborted) view.phase = chartRouteUnavailable(error) ? 'unsupported' : 'failed'
  }
}, { immediate: true })

// 点播按平台返回的当前预览顺序建立队列。
function playRow(position: number): void {
  if (view.chart) emit('play', view.chart.tracks.map(row => row.track), position)
}

// 完整榜单保留当前平台和所见榜单，返回时仍沿用播放器导航历史。
function openCharts(): void {
  const path = router.resolve({ name: 'charts', params: {
    platform: props.platform,
    id: view.chart?.chart.id,
  } }).fullPath
  controller()?.navigate('charts', undefined, false, path)
}
</script>

<template>
  <article class="tile chart-tile" aria-labelledby="chart-tile-title" data-home-chart>
    <!-- 波普贴纸：全页唯一一枚，黄星粗描边加白边，轻微旋转压在 tile 右上角。 -->
    <span class="chart-sticker pop-sticker" aria-hidden="true">
      <svg viewBox="0 0 24 24">
        <path class="sticker-halo" d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z" />
        <path class="sticker-star" d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z" />
      </svg>
    </span>
    <!-- 榜单名称和完整浏览入口保留在卡片顶部。 -->
    <div class="chart-head">
      <h3 id="chart-tile-title">榜单</h3>
      <span v-if="view.chart" class="chart-name">{{ view.chart.chart.title }} · {{ platformNames[view.chart.platform] }}</span>
      <BaseButton class="chart-more ml-auto shrink-0 rounded-md px-2 py-1 text-xs hover:bg-white/10 focus-visible:outline-2"
        data-open-charts @click="openCharts">全部榜单</BaseButton>
    </div>
    <!-- 预览只使用来源平台给出的名次，加载和不可用时保留同一内容区。 -->
    <Transition name="chart-preview" mode="out-in" :css="state.settings.motion">
      <div v-if="view.phase === 'ready' && view.chart" :key="view.chart.platform" class="chart-rows">
        <BaseButton
          v-for="({ rank, track }, position) in view.chart.tracks"
          :key="rank + ':' + track.id + ':' + position"
          class="chart-row"
          :class="{ 'chart-row-motion': state.settings.motion }"
          :title="track.title + ' · ' + track.artists.join(' / ')"
          @click="playRow(position)"
        >
          <span class="chart-rank" :class="{ hot: rank <= 3 }" data-chart-rank>{{ rank }}</span>
          <span class="chart-text">
            <b>{{ track.title }}</b>
            <span>{{ track.artists.join(' / ') }}</span>
          </span>
          <span class="chart-dur">{{ track.durationMs ? formatTime(track.durationMs / 1000) : '—' }}</span>
        </BaseButton>
      </div>
      <div v-else :key="view.phase" class="chart-empty" role="status">
        <span v-if="view.phase === 'loading'">正在读取榜单…</span>
        <span v-else-if="view.phase === 'unsupported'">当前音乐服务暂未提供榜单。</span>
        <span v-else-if="view.phase === 'empty'">暂无榜单曲目。</span>
        <template v-else>
          <span>榜单读取失败。</span>
          <BaseButton class="chart-more rounded-md px-2 py-1 hover:bg-white/10 focus-visible:outline-2"
            @click="view.retry++">重试</BaseButton>
        </template>
      </div>
    </Transition>
  </article>
</template>

<style scoped>
.chart-tile {
  position: relative;
  display: flex;
  flex-direction: column;
}
/* 贴纸徽章：外圈白星作贴纸白边，内星黄底粗黑描边；倾斜与投影走共享 .pop-sticker，这里只管位置与尺寸，压住 tile 右上角。 */
.chart-sticker {
  position: absolute;
  pointer-events: none;
  top: -11px;
  right: 18px;
  z-index: 2;
  width: 37px;
  height: 37px;
}
.chart-sticker svg {
  display: block;
  width: 100%;
  height: 100%;
}
.chart-sticker .sticker-halo {
  fill: #fff;
}
.chart-sticker .sticker-star {
  fill: var(--pop-yellow);
  stroke: var(--pop-ink);
  stroke-width: 1.4;
  transform: scale(0.76);
  transform-origin: center;
}
.chart-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.chart-head h3 {
  margin: 0;
  flex: none;
  font-size: 15px;
  font-weight: 750;
  color: #fff;
}
.chart-name {
  overflow: hidden;
  font-size: 12px;
  color: rgb(255 255 255 / 58%);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chart-rows {
  display: flex;
  min-height: 176px;
  flex: 1;
  flex-direction: column;
  justify-content: space-evenly;
  margin-top: 8px;
}
/* 行间发丝线分隔，与主打 tile 迷你行同一语言。 */
.chart-row + .chart-row {
  border-top: 1px solid rgb(255 255 255 / 7%);
}
/* 榜单行：名次列定宽，歌名歌手截断，时长右对齐。 */
.chart-row {
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  min-height: 44px;
  padding: 4px 8px;
  border-radius: 10px;
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.chart-rank {
  width: 18px;
  flex: none;
  font: 700 14px var(--font-mono);
  color: rgb(255 255 255 / 45%);
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.chart-rank.hot {
  color: #ffb86b;
}
.liquid-win .chart-rank.hot {
  color: #ffd9a0;
}
.chart-text {
  min-width: 0;
  flex: 1;
}
.chart-text b,
.chart-text span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chart-text b {
  font-size: 13px;
  font-weight: 650;
  line-height: 1.35;
}
.chart-text span {
  font-size: 11.5px;
  color: rgb(255 255 255 / 58%);
}
.chart-dur {
  flex: none;
  min-width: 32px;
  font: 11px var(--font-mono);
  color: rgb(255 255 255 / 58%);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
.chart-more { color: rgb(255 255 255 / 72%); }
.chart-row:hover,
.chart-row:focus-visible {
  background: rgb(255 255 255 / 8%);
}
.chart-row:focus-visible {
  outline: 2px solid white;
  outline-offset: -2px;
}
.chart-row-motion {
  transition: background-color 150ms ease;
}
.chart-empty {
  display: flex;
  min-height: 176px;
  flex: 1;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 14px 2px;
  font-size: 12.5px;
  line-height: 1.6;
  color: rgb(255 255 255 / 58%);
  text-align: center;
}
.chart-preview-enter-active, .chart-preview-leave-active { transition: opacity 170ms ease; }
.chart-preview-leave-active { pointer-events: none; }
.chart-preview-enter-from, .chart-preview-leave-to { opacity: 0; }
@media (prefers-reduced-motion: reduce) {
  .chart-row, .chart-preview-enter-active, .chart-preview-leave-active { transition: none; }
}
</style>
