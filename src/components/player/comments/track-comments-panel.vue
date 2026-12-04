<script setup lang="ts">
import { computed, useId } from 'vue'
import type { MusicPlatform } from '@/api'
import type { CommentCapabilities } from '@/api/comments'
import BaseButton from '@/components/ui/BaseButton.vue'
import MusicComments from '@/components/player/comments/music-comments.vue'

const props = defineProps<{
  resource: 'tracks' | 'playlists'
  platform: MusicPlatform
  id: string
  title: string
  cover?: string
  capabilities: CommentCapabilities
  stage: boolean
  motion: boolean
}>()
const emit = defineEmits<{ close: [] }>()
const heading = useId()
const playlist = computed(() => props.resource === 'playlists')
const label = computed(() => (playlist.value ? '歌单评论' : '歌曲评论'))
</script>

<template>
  <!-- 同一个评论面板悬在播放器根层，标题、关闭键和页码留在滚动区外。 -->
  <section
    :id="playlist ? 'playlist-comments-panel' : 'track-comments-panel'"
    class="track-comments absolute z-[42] flex min-w-0 flex-col overflow-hidden rounded-2xl border text-white"
    :class="{ 'track-comments-stage': stage }"
    :aria-labelledby="heading"
    role="dialog"
    :data-track-comments-panel="playlist ? undefined : ''"
    :data-playlist-comments-panel="playlist ? '' : undefined"
    @keydown.stop
  >
    <MusicComments
      :resource="resource"
      :platform="platform"
      :id="id"
      :sorts="capabilities.commentSorts"
      :replies-supported="capabilities.commentReplies"
      :motion="motion"
      active
      compact
    >
      <template #heading>
        <div class="flex min-w-0 items-center gap-2">
          <img
            v-if="cover"
            :key="cover"
            :src="cover"
            alt=""
            loading="lazy"
            decoding="async"
            class="size-8 shrink-0 rounded-lg border border-white/12 bg-white/6 object-cover"
          />
          <div class="min-w-0">
            <h2
              :id="heading"
              class="text-sm/5 font-bold text-white"
            >
              {{ label }}
            </h2>
            <p
              class="truncate text-xs/4 text-white/70"
              :title="title"
              :data-track-comments-title="playlist ? undefined : ''"
              :data-playlist-comments-title="playlist ? '' : undefined"
            >
              {{ title }}
            </p>
          </div>
        </div>
      </template>
      <template #close>
        <BaseButton
          class="track-comments-close grid size-8 flex-none place-items-center rounded-full border border-white/15 bg-white/8 text-white/76"
          icon="x"
          :aria-label="'关闭' + label"
          :title="'关闭' + label"
          data-music-comments-close
          :data-track-comments-close="playlist ? undefined : ''"
          :data-playlist-comments-close="playlist ? '' : undefined"
          @click="emit('close')"
        />
      </template>
    </MusicComments>
  </section>
</template>

<style scoped>
.track-comments {
  --track-comments-bottom: 82px;
  --track-comments-side: 14px;
  --track-comments-top: 58px;
  right: var(--track-comments-side);
  bottom: var(--track-comments-bottom);
  width: min(472px, calc(100% - var(--track-comments-side) * 2));
  height: min(
    688px,
    calc(100% - var(--track-comments-bottom) - var(--track-comments-top))
  );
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
.liquid-win .track-comments-close {
  border-color: rgb(255 255 255 / 30%);
  background-image: linear-gradient(
    155deg,
    rgb(255 255 255 / 18%),
    rgb(255 255 255 / 4%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 24%);
}
.track-comments-close:hover {
  color: white;
  background-color: rgb(255 255 255 / 15%);
}
.track-comments-close:focus-visible {
  outline: 2px solid rgb(255 255 255 / 78%);
  outline-offset: 2px;
}
.calm .track-comments-close {
  transition: none;
}
@media (max-width: 680px) {
  .track-comments-stage {
    --track-comments-bottom: 185px;
    --track-comments-side: 14px;
  }
}
@media (max-width: 420px) {
  .track-comments-stage {
    --track-comments-bottom: 235px;
  }
}
@media (max-height: 520px) {
  .track-comments {
    --track-comments-top: 12px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .track-comments-close {
    transition: none;
  }
}
</style>
