<script setup lang="ts">
import { useId } from 'vue'
import type { CommentCapabilities } from '@/api/comments'
import type { CatalogSource, SourceTrack } from '@/types/prototype'
import BaseButton from '@/components/ui/BaseButton.vue'
import MusicComments from '@/components/player/comments/music-comments.vue'

defineProps<{
  track: SourceTrack
  source: CatalogSource
  capabilities: CommentCapabilities
  stage: boolean
  motion: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const heading = useId()
</script>

<template>
  <!-- 同一个评论面板悬在当前播放器根层，歌名、关闭键和页码留在滚动区外。 -->
  <section
    id="track-comments-panel"
    class="track-comments absolute z-[42] flex min-w-0 flex-col overflow-hidden rounded-2xl border text-white"
    :class="{ 'track-comments-stage': stage }"
    :aria-labelledby="heading"
    role="dialog"
    data-track-comments-panel
    @keydown.stop
  >
    <header
      class="flex shrink-0 items-center gap-2 border-b border-white/10 px-3.5 py-2"
    >
      <img
        v-if="track.cover"
        :key="track.cover"
        :src="track.cover"
        alt=""
        loading="lazy"
        decoding="async"
        class="size-[34px] shrink-0 rounded-lg border border-white/12 bg-white/6 object-cover"
      />
      <div class="grid min-w-0 flex-1 gap-0.5">
        <h2
          :id="heading"
          class="text-sm/[18px] font-bold text-white"
        >
          歌曲评论
        </h2>
        <p
          class="truncate text-xs/[15px] text-white/70"
          :title="
            track.artist ? track.title + ' · ' + track.artist : track.title
          "
          data-track-comments-title
        >
          {{ track.title
          }}<template v-if="track.artist"> · {{ track.artist }}</template>
        </p>
      </div>
      <BaseButton
        class="track-comments-close grid size-8 flex-none place-items-center rounded-full text-white/76"
        aria-label="关闭歌曲评论"
        title="关闭歌曲评论"
        data-track-comments-close
        @click="emit('close')"
      >
        <svg
          class="size-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.7"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <path d="m6 6 12 12M18 6 6 18" />
        </svg>
      </BaseButton>
    </header>
    <div class="flex min-h-0 flex-1 flex-col">
      <MusicComments
        :key="source.platform + ':' + source.id"
        resource="tracks"
        :platform="source.platform"
        :id="source.id"
        :sorts="capabilities.commentSorts"
        :replies-supported="capabilities.commentReplies"
        :motion="motion"
        active
        compact
      />
    </div>
  </section>
</template>

<style scoped>
.track-comments {
  --track-comments-bottom: 82px;
  --track-comments-side: 14px;
  right: var(--track-comments-side);
  bottom: var(--track-comments-bottom);
  width: min(424px, calc(100% - var(--track-comments-side) * 2));
  height: min(680px, calc(100% - var(--track-comments-bottom) - 58px));
  border-color: rgb(255 255 255 / 16%);
  background: rgb(23 24 33 / 91%);
  box-shadow: 0 15px 42px rgb(0 0 0 / 36%);
  backdrop-filter: blur(24px) saturate(1.14);
}
.track-comments-stage {
  --track-comments-bottom: 145px;
  --track-comments-side: 18px;
}
.liquid-win .track-comments {
  border-color: rgb(243 252 255 / 31%);
  background:
    linear-gradient(156deg, rgb(255 255 255 / 17%), rgb(234 248 255 / 4%) 63%),
    rgb(19 23 30 / 85%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 33%),
    0 16px 40px rgb(0 0 0 / 38%);
  backdrop-filter: blur(22px) saturate(1.45);
}
.track-comments-close {
  transition:
    color 150ms ease,
    background-color 150ms ease;
}
.track-comments-close:hover {
  color: white;
  background: rgb(255 255 255 / 12%);
}
.track-comments-close:focus-visible {
  outline: 2px solid rgb(255 255 255 / 78%);
  outline-offset: 2px;
}
.calm .track-comments-close {
  transition: none;
}
@media (max-width: 640px) {
  .track-comments-stage {
    --track-comments-bottom: 185px;
    --track-comments-side: 14px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .track-comments-close {
    transition: none;
  }
}
</style>
