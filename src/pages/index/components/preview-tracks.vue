<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { uiIcons } from '@/components/ui/icon-data'
import { usePlayer } from '@/composables/usePlayer'
import { defaultCover } from '@/constants/music'
import { formatTime } from '@/utils/format'
import { computed } from 'vue'
import { usePlayerStore } from '@/stores/player'
import { useTrackContext } from '@/components/player/track-context'
import TrackPlaybackBars from '@/components/player/TrackPlaybackBars.vue'
import { favoriteKey } from '@/services/player/favorites'
import { playbackPreferenceKey } from '@/services/player/preferences'
import type { SourceTrack } from '@/types/prototype'
const props = defineProps<{
  picks: { song: SourceTrack; rank?: number }[]
  currentKey: string
}>()
const emit = defineEmits<{ play: [position: number] }>()
const { state } = usePlayer()
const { toggleFavorite } = usePlayerStore()
const { findTrack, resolveTrack } = useTrackContext()
const rows = computed(() =>
  props.picks.map(({ rank, song }) => ({
    rank,
    song,
    key: playbackPreferenceKey(song),
    liked: !!state.liked[findTrack(song)],
    pending:
      !!song.catalog && state.pendingFavorites.has(favoriteKey(song.catalog)),
  }))
)

// 与曲目右键菜单共用收藏逻辑，未入库的歌曲在明确操作后才登记。
function favorite(song: SourceTrack): void {
  const target = resolveTrack(song)
  if (target !== undefined) void toggleFavorite(target)
}
</script>
<template>
  <!-- 日推、榜单和场景电台共享收藏、加载、键盘点播和当前曲目标记。 -->
  <div
    v-for="({ rank, song, key, liked, pending }, position) in rows"
    :key="key + ':' + position"
    class="song-preview"
  >
    <BaseButton
      :class="rank != null ? 'chart-row' : 'daily-row'"
      :data-tooltip="song.title + ' · ' + song.artist"
      @click="emit('play', position)"
    >
      <span
        v-if="rank != null"
        class="chart-rank"
        data-chart-rank
        >{{ rank }}</span
      >
      <span class="chart-cover">
        <CoverThumbnail
          :src="song.cover || defaultCover"
          :size="80"
          alt=""
          loading="lazy"
        />
        <span
          v-if="currentKey === key"
          class="absolute inset-0 grid place-items-center bg-black/45"
          ><TrackPlaybackBars :active="true"
        /></span>
        <span
          class="chart-play absolute inset-0 grid place-items-center bg-black/60 opacity-0"
          aria-hidden="true"
        >
          <Icon
            :icon="uiIcons.play"
            class="size-4 fill-current"
          />
        </span>
      </span>
      <span class="min-w-0 text-left">
        <b class="block truncate font-semibold">{{ song.title }}</b>
        <span class="chart-artist block truncate">{{ song.artist }}</span>
      </span>
    </BaseButton>
    <BaseButton
      class="preview-heart"
      icon="heart"
      :loading="pending"
      :aria-pressed="liked"
      :aria-label="(liked ? '取消收藏' : '收藏') + '《' + song.title + '》'"
      @click="favorite(song)"
    />
    <span class="chart-dur">{{ song.dur ? formatTime(song.dur) : '—' }}</span>
  </div>
</template>
<style scoped>
.song-preview {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 2.25em 3em;
  align-items: center;
  font-size: var(--item-title);
  line-height: 1.32;
  border-radius: 9px;
}
.song-preview:hover {
  background: #ffffff0e;
}
.chart-row,
.daily-row {
  display: flex;
  align-items: center;
  gap: clamp(8px, 1.1cqw, 16px);
  min-width: 0;
  min-height: 44px;
  border-radius: 9px;
}
.chart-rank {
  width: 1.4em;
  flex-shrink: 0;
  text-align: center;
  color: #ffe2aa;
  font-variant-numeric: tabular-nums;
}
.chart-cover {
  position: relative;
  overflow: hidden;
  width: var(--cover);
  aspect-ratio: 1;
  flex: none;
  border-radius: clamp(6px, 0.7cqw, 10px);
}
.chart-cover img {
  display: block;
  object-fit: cover;
  width: 100%;
  height: 100%;
}
.song-preview button:is(:hover, :focus-visible) .chart-play {
  opacity: 1;
}
.chart-artist {
  font-size: var(--item-meta);
  color: #ffffffb5;
  margin-top: 2px;
}
.chart-dur {
  text-align: right;
  font-variant-numeric: tabular-nums;
  font-size: var(--item-meta);
  color: #ffffffdb;
}
.preview-heart {
  display: grid;
  place-items: center;
  width: 2.2em;
  height: 2.2em;
  border-radius: 50%;
  color: #ffffffe0;
}
.preview-heart:hover {
  background: #fff2;
}
.preview-heart :deep(svg) {
  width: 1.08em;
  height: 1.08em;
}
.preview-heart[aria-pressed='true'] {
  color: #ff487d;
}
.preview-heart[aria-pressed='true'] :deep(svg) {
  fill: currentColor;
}

button:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: no-preference) {
  .preview-motion :is(.preview-heart, .chart-play) {
    transition:
      opacity 150ms ease,
      color 150ms ease,
      background-color 150ms ease;
  }
}
</style>
