<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import QueuePanelContent from '@/components/player/QueuePanelContent.vue'
import { useLocalAudioLocation } from '@/components/player/local-audio-location'
import { usePlayer } from '@/composables/usePlayer'
import { emptyTrack } from '@/constants/music'
import {
  blurredCoverSize,
  coverThumbnail,
} from '@/services/player/cover-thumbnail'

const { state, tracks } = usePlayer()
const currentTrack = computed(() => tracks[state.idx])
const cover = computed(() => currentTrack.value?.cover || emptyTrack.cover)
// 侧栏封面的模糊光晕与窗口背景共用小图尺寸。
const coverGlow = computed(
  () => `url("${CSS.escape(coverThumbnail(cover.value, blurredCoverSize))}")`
)
const { location, canRelocate, relocate } = useLocalAudioLocation()
</script>

<template>
  <!-- 原稿迁移区：结构、类名、图标、文案与交互钩子直接保留。 -->
  <aside class="right min-h-[0] overflow-y-auto p-[16px_16px_18px]">
    <div
      class="right-head mb-[12px] flex items-center justify-between text-[11px] font-extrabold tracking-[.11em] opacity-[.9]"
    >
      <span>正在播放</span><span data-meta2></span>
    </div>
    <div class="r-coverwrap relative w-full">
      <div
        class="r-glow absolute inset-[14%_8%_-6%] z-[-1] rounded-full opacity-[.55]"
        :style="{ backgroundImage: coverGlow }"
        data-glow
      ></div>
      <CoverThumbnail
        :src="cover"
        :size="262"
        loading="lazy"
        class="r-cover aspect-square w-full rounded-[20px] object-cover"
        data-cover
        alt="专辑封面"
      />
    </div>
    <div class="r-ttl mt-[14px] flex items-start justify-between gap-[10px]">
      <div>
        <h4 data-title></h4>
        <p data-artist></p>
        <small
          class="track-subtitle"
          data-track-subtitle
          hidden
        ></small>
      </div>
      <BaseButton
        class="heart grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
        data-like
        aria-label="收藏"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path
            d="M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4 1 4.4 2.6C13 6 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z"
          /></svg
      ></BaseButton>
    </div>
    <!-- 在线试听保留范围提示，加载与错误反馈由播放按钮和通知处理。 -->
    <span
      v-if="currentTrack?.catalog && state.catalogStatus === 'preview'"
      class="mt-2.5 block text-xs"
      role="status"
      >试听</span
    >
    <div
      v-if="canRelocate(currentTrack)"
      class="mt-[10px] flex flex-wrap items-center gap-2 text-xs"
    >
      <span>本机音频不可用</span>
      <BaseButton
        class="rounded-md border border-white/20 bg-white/5 px-2 py-1.5 font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
        :loading="location.activeId === currentTrack?.localAudio?.localId"
        :disabled="location.activeId !== null"
        @click="relocate(currentTrack)"
        >重新定位文件</BaseButton
      >
    </div>
    <div
      class="secttl q-secttl m-[18px_2px_8px] flex items-center gap-[8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
    >
      <span>接下来播放 · QUEUE</span
      ><span
        class="q-radio-chip rounded-full p-[3px_8px] text-[9.5px] font-extrabold tracking-[.06em] whitespace-nowrap text-white"
        data-radio-chip
        hidden
        >私人 FM 续播中</span
      >
    </div>
    <QueuePanelContent />
  </aside>
</template>
