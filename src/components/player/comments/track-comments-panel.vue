<script setup lang="ts">
import { computed, useId } from 'vue'
import type { MusicPlatform } from '@/api'
import type { CommentCapabilities } from '@/api/comments'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import MusicComments from '@/components/player/comments/music-comments.vue'

const props = defineProps<{
  resource: 'tracks' | 'playlists'
  platform: MusicPlatform
  id: string
  title: string
  artist?: string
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
    class="track-comments player-flyout absolute z-[42] flex min-w-0 flex-col overflow-hidden"
    :class="{ 'track-comments-stage': stage, 'flyout-calm': !motion }"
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
      <template #heading="{ total }">
        <div class="flex min-w-0 items-center gap-2.5">
          <CoverThumbnail
            v-if="cover"
            :key="cover"
            :src="cover"
            :size="44"
            alt=""
            loading="lazy"
            class="size-10 shrink-0 rounded-[11px] bg-white/6 object-cover shadow-sm"
          />
          <div class="min-w-0">
            <h2
              :id="heading"
              class="truncate text-[15px]/5 font-bold"
              :title="title"
              :data-track-comments-title="playlist ? undefined : ''"
              :data-playlist-comments-title="playlist ? '' : undefined"
            >
              <span class="sr-only">{{ label }} · </span>{{ title }}
            </h2>
            <div
              class="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs/4 text-white/65"
            >
              <span
                v-if="artist"
                class="truncate"
                :title="artist"
                >{{ artist }}</span
              >
              <span
                v-if="artist"
                class="size-0.5 shrink-0 rounded-full bg-white/50"
                aria-hidden="true"
              />
              <span
                v-if="total != null"
                class="shrink-0 tabular-nums"
                data-comment-total
              >
                {{ total.toLocaleString('zh-CN') }} 条评论
              </span>
              <span
                v-else
                class="shrink-0"
                >{{ label }}</span
              >
            </div>
          </div>
        </div>
      </template>
      <template #close>
        <BaseButton
          class="flyout-close"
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
  --track-comments-bottom: calc(var(--player-bar-height) + 16px);
  --track-comments-side: 14px;
  --track-comments-top: 58px;
  right: var(--track-comments-side);
  bottom: var(--track-comments-bottom);
  width: min(480px, calc(100% - var(--track-comments-side) * 2));
  height: min(
    744px,
    calc(100% - var(--track-comments-bottom) - var(--track-comments-top))
  );
}
.track-comments-stage {
  --track-comments-top: var(--stage-panel-top);
  --track-comments-bottom: var(--stage-panel-bottom);
}
@media (max-height: 520px) {
  .track-comments {
    --track-comments-top: 12px;
  }
}
</style>
