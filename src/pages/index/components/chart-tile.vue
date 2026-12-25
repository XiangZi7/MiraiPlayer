<script setup lang="ts">
import PreviewTracks from '@/pages/index/components/preview-tracks.vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import type { CatalogTrack, MusicPlatform } from '@/api'
import type { ChartTrackPage } from '@/api/charts'
import { toSourceTrack } from '@/services/player/catalog'

import { computed } from 'vue'
import type { SourceTrack } from '@/types/prototype'

const showChart = defineModel<boolean>('showChart', { required: true })
const props = defineProps<{
  songs: SourceTrack[]
  loading: boolean
  failed: boolean
  currentKey: string
  platform?: MusicPlatform
  chart?: ChartTrackPage
  phase: 'loading' | 'ready' | 'unsupported' | 'empty' | 'failed'
}>()
const emit = defineEmits<{
  play: [songs: CatalogTrack[], position: number]
  retry: []
  playDaily: [position: number]
  retryDaily: []
}>()
const { state, controller } = usePlayer()
const router = useRouter()

const status = computed(() =>
  showChart.value
    ? props.phase
    : props.loading
      ? 'loading'
      : props.songs.length
        ? 'ready'
        : props.failed
          ? 'failed'
          : 'empty'
)
// 只转换可见的四行，点击时仍用所属列表的完整顺序。
const rows = computed(() => {
  return showChart.value
    ? (props.chart?.tracks ?? []).map(({ rank, track }) => ({
        rank,
        song: toSourceTrack(track),
      }))
    : props.songs.slice(0, 4).map(song => ({ song, rank: undefined }))
})

// 点播按平台返回的当前预览顺序建立队列。
function playRow(position: number): void {
  if (!showChart.value) return emit('playDaily', position)
  if (props.chart)
    emit(
      'play',
      props.chart.tracks.map(row => row.track),
      position
    )
}

// 完整榜单保留当前平台和所见榜单，返回时仍沿用播放器导航历史。
function openCharts(): void {
  const path = router.resolve({
    name: 'charts',
    params: {
      platform: props.platform,
      id: props.chart?.chart.id,
    },
  }).fullPath
  controller()?.navigate('charts', undefined, false, path)
}
</script>

<template>
  <article
    class="chart-tile"
    :class="{ 'preview-motion': state.settings.motion }"
    aria-label="曲目预览"
    data-home-chart
  >
    <div class="deck-heading">
      <BaseButton
        class="preview-tab"
        data-daily-tab
        :aria-pressed="!showChart"
        @click="showChart = false"
        >今日曲目</BaseButton
      >
      <BaseButton
        class="preview-tab chart-name"
        data-chart-tab
        :aria-pressed="showChart"
        :title="chart?.chart.title || '榜单'"
        @click="showChart = true"
        >{{ chart?.chart.title || '榜单' }}</BaseButton
      >
      <BaseButton
        class="deck-more ml-auto"
        icon="chevron-right"
        :aria-label="showChart ? '全部榜单' : '查看全部曲目'"
        :data-open-charts="showChart || undefined"
        @click="showChart ? openCharts() : controller()?.navigate('daily')"
      />
    </div>
    <Transition
      name="chart-preview"
      mode="out-in"
      :css="state.settings.motion"
    >
      <div
        v-if="status === 'ready'"
        :key="showChart ? chart?.platform : 'daily'"
        class="chart-rows"
      >
        <PreviewTracks
          :picks="rows"
          :current-key="currentKey"
          @play="playRow"
        />
      </div>
      <div
        v-else
        :key="status + showChart"
        class="chart-empty"
        role="status"
      >
        <span v-if="status === 'loading'"
          >正在读取{{ showChart ? '榜单' : '推荐' }}…</span
        >
        <span v-else-if="status === 'unsupported'"
          >当前音乐服务暂未提供榜单。</span
        >
        <span v-else-if="status === 'empty'">{{
          showChart ? '暂无榜单曲目。' : '暂无推荐曲目。'
        }}</span>
        <template v-else>
          <span>{{ showChart ? '榜单' : '推荐' }}读取失败。</span>
          <BaseButton
            class="chart-more rounded-md px-2 py-1 hover:bg-white/10"
            @click="showChart ? emit('retry') : emit('retryDaily')"
            >重试</BaseButton
          >
        </template>
      </div>
    </Transition>
  </article>
</template>
<style scoped>
.chart-tile {
  min-width: 0;
  --cover: clamp(40px, 3.92cqw, 50px);
  --gap: clamp(8px, 0.86cqw, 12px);
}
.chart-tile .deck-heading .chart-name {
  margin-left: clamp(6px, 1vw, 15px);
}
.chart-tile .deck-heading {
  gap: clamp(10px, 1.5cqw, 26px);
}
.preview-tab {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #ffffffb8;
  font-size: var(--shell-nav);
  line-height: 1.4;
  font-weight: 500;
}
.preview-tab:first-child {
  flex: none;
}
.preview-tab:hover {
  color: white;
}
.chart-rows {
  display: grid;
  gap: var(--gap);
}
.chart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 155px;
  font-size: 14px;
  color: #ffffffc7;
}
button:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.chart-preview-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .preview-motion :is(.preview-tab, .deck-more) {
    transition:
      opacity 150ms ease,
      color 150ms ease,
      background-color 150ms ease;
  }
  .chart-preview-enter-active,
  .chart-preview-leave-active {
    transition: opacity 160ms ease;
  }
  .chart-preview-enter-from,
  .chart-preview-leave-to {
    opacity: 0;
  }
}
@container (max-width:799px) {
  .chart-tile {
    --cover: 46px;
    --gap: 10px;
  }
}
</style>
