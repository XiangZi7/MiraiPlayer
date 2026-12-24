<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import { useRouter } from 'vue-router'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { uiIcons } from '@/components/ui/icon-data'
import { usePlayer } from '@/composables/usePlayer'
import type { CatalogTrack, MusicPlatform } from '@/api'
import type { ChartTrackPage } from '@/api/charts'
import { defaultCover } from '@/constants/music'
import { platformNames } from '@/services/player/catalog'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  platform?: MusicPlatform
  chart?: ChartTrackPage
  phase: 'loading' | 'ready' | 'unsupported' | 'empty' | 'failed'
}>()
const emit = defineEmits<{
  play: [songs: CatalogTrack[], position: number]
  retry: []
}>()
const { state, controller } = usePlayer()
const router = useRouter()

// 点播按平台返回的当前预览顺序建立队列。
function playRow(position: number): void {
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
    class="tile chart-tile"
    aria-labelledby="chart-tile-title"
    data-home-chart
  >
    <!-- 波普贴纸：全页唯一一枚，黄星粗描边加白边，轻微旋转压在 tile 右上角。 -->
    <span
      class="chart-sticker pop-sticker"
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24">
        <path
          class="sticker-halo"
          d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
        />
        <path
          class="sticker-star"
          d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
        />
      </svg>
    </span>
    <!-- 榜单名称和完整浏览入口保留在卡片顶部。 -->
    <div class="chart-head">
      <h3 id="chart-tile-title">榜单</h3>
      <span
        v-if="props.chart"
        class="chart-name"
        >{{ props.chart.chart.title }} ·
        {{ platformNames[props.chart.platform] }}</span
      >
      <BaseButton
        class="chart-more ml-auto shrink-0 rounded-md px-2 py-1 text-xs hover:bg-white/10 focus-visible:outline-2"
        data-open-charts
        @click="openCharts"
        >全部榜单</BaseButton
      >
    </div>
    <!-- 预览只使用来源平台给出的名次，加载和不可用时保留同一内容区。 -->
    <Transition
      name="chart-preview"
      mode="out-in"
      :css="state.settings.motion"
    >
      <div
        v-if="phase === 'ready' && props.chart"
        :key="props.chart.platform"
        class="chart-rows"
        :class="{ 'chart-short': props.chart.tracks.length <= 2 }"
      >
        <BaseButton
          v-for="({ rank, track }, position) in props.chart.tracks"
          :key="rank + ':' + track.id + ':' + position"
          class="chart-row"
          :class="{ 'chart-row-motion': state.settings.motion }"
          :data-tooltip="track.title + ' · ' + track.artists.join(' / ')"
          @click="playRow(position)"
        >
          <span class="chart-media">
            <span
              class="chart-rank"
              :class="{ hot: rank <= 3 }"
              data-chart-rank
              >{{ rank }}</span
            >
            <span class="chart-cover">
              <CoverThumbnail
                :src="track.coverUrl || defaultCover"
                :size="props.chart.tracks.length <= 2 ? 152 : 48"
                alt=""
                loading="lazy"
              />
              <span
                class="chart-play absolute inset-0 grid place-items-center bg-black/45 text-white opacity-0"
                aria-hidden="true"
              >
                <Icon
                  :icon="uiIcons.play"
                  class="size-4 fill-current"
                />
              </span>
            </span>
          </span>
          <span class="chart-text">
            <b>{{ track.title }}</b>
            <span class="chart-meta">
              <span class="chart-artist">{{ track.artists.join(' / ') }}</span>
              <span class="chart-dur">{{
                track.durationMs ? formatTime(track.durationMs / 1000) : '—'
              }}</span>
            </span>
          </span>
        </BaseButton>
      </div>
      <div
        v-else
        :key="phase"
        class="chart-empty"
        role="status"
      >
        <span v-if="phase === 'loading'">正在读取榜单…</span>
        <span v-else-if="phase === 'unsupported'"
          >当前音乐服务暂未提供榜单。</span
        >
        <span v-else-if="phase === 'empty'">暂无榜单曲目。</span>
        <template v-else>
          <span>榜单读取失败。</span>
          <BaseButton
            class="chart-more rounded-md px-2 py-1 hover:bg-white/10 focus-visible:outline-2"
            @click="emit('retry')"
            >重试</BaseButton
          >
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
  flex: 1 0 auto;
  flex-direction: column;
  justify-content: center;
  margin-top: 12px;
}
/* 整行都是点播热区，分隔线居中，不随按钮圆角弯折。 */
.chart-row {
  position: relative;
  display: flex;
  flex: 1 0 auto;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 62px;
  max-height: 80px;
  padding: 8px 6px;
  border-radius: 12px;
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.chart-row + .chart-row::before {
  content: '';
  position: absolute;
  inset: 0 6px auto 38px;
  height: 1px;
  background: rgb(255 255 255 / 8%);
}
.chart-media {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.chart-rank {
  min-width: 22px;
  flex: none;
  font: 700 15px var(--font-mono);
  color: rgb(255 255 255 / 58%);
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.chart-rank.hot {
  color: #ffb86b;
}
.liquid-win .chart-rank.hot {
  color: #ffd9a0;
}
.chart-cover {
  position: relative;
  display: block;
  width: 44px;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 9px;
  background: rgb(255 255 255 / 8%);
  box-shadow: 0 3px 9px rgb(0 0 0 / 18%);
}
.chart-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.chart-row:is(:hover, :focus-visible) .chart-play {
  opacity: 1;
}
.chart-text {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 10px;
  min-width: 0;
  flex: 1;
}
.chart-meta {
  display: contents;
}
.chart-text b,
.chart-artist {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.chart-text b {
  font-size: 14px;
  font-weight: 650;
  line-height: 20px;
}
.chart-artist {
  font-size: 12px;
  line-height: 17px;
  color: rgb(255 255 255 / 64%);
}
.chart-dur {
  grid-area: 1 / 2 / 3 / 3;
  align-self: center;
  flex: none;
  font: 12px var(--font-mono);
  color: rgb(255 255 255 / 62%);
  text-align: right;
  font-variant-numeric: tabular-nums;
}
/* 和每日推荐同高时，短榜展示一到两张唱片；单列首页始终按曲目实际高度排列。 */
@container (min-width: 800px) {
  .chart-short {
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: minmax(0, 1fr);
    align-items: center;
    gap: 12px;
  }
  .chart-short .chart-row {
    flex-direction: column;
    max-height: none;
    padding: 12px 6px;
    text-align: center;
  }
  .chart-short .chart-row::before {
    content: none;
  }
  .chart-short .chart-media {
    width: min(100%, clamp(120px, 14cqw, 152px));
  }
  .chart-short .chart-cover {
    width: 100%;
    border-radius: 14px;
    box-shadow: 0 8px 18px rgb(0 0 0 / 25%);
  }
  .chart-short .chart-rank {
    position: absolute;
    z-index: 1;
    top: 7px;
    left: 7px;
    min-width: 26px;
    padding: 0 6px;
    border-radius: 8px;
    background: rgb(12 14 26 / 82%);
    line-height: 26px;
  }
  .chart-short .chart-rank:not(.hot) {
    color: white;
  }
  .chart-short .chart-text {
    width: 100%;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
  .chart-short .chart-meta {
    display: flex;
    justify-content: center;
    gap: 8px;
  }
}
.chart-more {
  color: rgb(255 255 255 / 72%);
}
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
.chart-row-motion .chart-play {
  transition: opacity 150ms ease;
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
.chart-preview-enter-active,
.chart-preview-leave-active {
  transition: opacity 170ms ease;
}
.chart-preview-leave-active {
  pointer-events: none;
}
.chart-preview-enter-from,
.chart-preview-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .chart-row,
  .chart-row .chart-play,
  .chart-preview-enter-active,
  .chart-preview-leave-active {
    transition: none;
  }
}
</style>
