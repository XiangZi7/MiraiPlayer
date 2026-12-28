<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import { playingPosition } from '@/components/player/QueueList.vue'
import TrackPlaybackBars from '@/components/player/TrackPlaybackBars.vue'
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

const { state, tracks, controller } = usePlayer()
const currentTrack = computed(() => tracks[state.idx])
const position = computed(() => playingPosition(state))
const credits = computed(() => {
  const track = currentTrack.value
  if (!track) return ''
  const album =
    track.album !== '—' && track.album !== track.title && track.album
  return [track.artist, album].filter(Boolean).join(' · ')
})
const cover = computed(() => currentTrack.value?.cover || emptyTrack.cover)
// 侧栏封面的模糊光晕与窗口背景共用小图尺寸。
const coverGlow = computed(
  () => `url("${CSS.escape(coverThumbnail(cover.value, blurredCoverSize))}")`
)
const { location, canRelocate, relocate } = useLocalAudioLocation()
</script>

<template>
  <aside
    class="right flex min-h-0 flex-col overflow-hidden px-4 pt-4 pb-2"
    :class="{ 'with-motion': state.settings.motion }"
    aria-label="正在播放与播放队列"
  >
    <div class="right-head mb-3 flex h-6 shrink-0 items-center gap-2">
      <TrackPlaybackBars
        v-if="currentTrack"
        active
      />
      <h3 class="text-[13px]/5 font-bold">正在播放</h3>
      <span
        v-if="position >= 0"
        class="queue-position ml-auto flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px]/4 tabular-nums"
        :aria-label="`队列第 ${position + 1} 首，共 ${state.queue?.length} 首`"
      >
        <b>{{ position + 1 }}</b>
        <span class="text-white/40">/</span>
        <span class="text-white/70">{{ state.queue?.length }}</span>
      </span>
    </div>
    <section
      class="r-ttl relative isolate grid shrink-0 items-center overflow-hidden rounded-[20px]"
    >
      <div
        class="r-glow pointer-events-none absolute inset-0 -z-10"
        :style="{ backgroundImage: coverGlow }"
        aria-hidden="true"
      ></div>
      <BaseButton
        class="sleeve relative block justify-self-center rounded-xl focus-visible:outline-2 focus-visible:outline-offset-4"
        data-stage-toggle
        :disabled="!currentTrack"
        aria-label="打开全屏播放"
      >
        <span
          v-if="currentTrack"
          class="vinyl absolute rounded-full"
          aria-hidden="true"
        ></span>
        <Transition
          name="jacket"
          :css="state.settings.motion"
        >
          <CoverThumbnail
            :key="cover"
            :src="cover"
            :size="192"
            loading="lazy"
            class="r-cover absolute inset-y-0 left-0 aspect-square h-full object-cover"
            data-cover
            alt="专辑封面"
          />
        </Transition>
      </BaseButton>
      <div class="track-info flex min-w-0 items-center gap-2">
        <div class="min-w-0 flex-1">
          <h4
            class="truncate text-[18px]/6 font-bold"
            :data-tooltip="currentTrack?.title"
            data-tooltip-overflow
          >
            {{ currentTrack?.title || emptyTrack.title }}
          </h4>
          <p
            v-if="credits"
            class="mt-1 truncate text-[13px]/[18px] text-white/70"
            :data-tooltip="credits"
            data-tooltip-overflow
          >
            {{ credits }}
          </p>
          <p
            v-if="currentTrack?.subtitle"
            class="mt-0.5 truncate text-xs/4 text-white/65"
            :data-tooltip="currentTrack.subtitle"
            data-tooltip-overflow
          >
            {{ currentTrack.subtitle }}
          </p>
        </div>
        <BaseButton
          class="heart grid size-9 shrink-0 place-items-center rounded-full bg-white/10 text-white/85 hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40"
          icon="heart"
          data-like
          aria-label="收藏"
        />
      </div>
    </section>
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
      class="q-secttl mx-0.5 mt-5 mb-2.5 flex shrink-0 items-center gap-2 text-[13px]/5 font-bold"
    >
      <Icon
        :icon="uiIcons['list-music']"
        class="size-4 text-white/80"
        aria-hidden="true"
      />
      <h3>播放队列</h3>
      <span
        class="q-radio-chip rounded-full p-[3px_8px] text-[9.5px] font-extrabold tracking-[.06em] whitespace-nowrap text-white"
        data-radio-chip
        hidden
        >私人 FM 续播中</span
      >
    </div>
    <QueuePanelContent
      class="flex-1"
      @browse="controller()?.navigate('library')"
    />
  </aside>
</template>

<style scoped>
.right {
  container: sidebar / size;
  --track-signal: #b2dbff;
}
.queue-position {
  background: rgb(255 255 255 / 8%);
}
.r-ttl {
  gap: 14px;
  padding: 17px 14px 14px;
  background: linear-gradient(
    160deg,
    rgb(255 255 255 / 8%),
    rgb(255 255 255 / 3%)
  );
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 9%),
    0 8px 18px rgb(0 0 0 / 10%);
}
.r-glow {
  background-size: cover;
  background-position: center;
  filter: blur(24px) saturate(1.4);
  opacity: 0.55;
  mask-image: linear-gradient(black 15%, rgb(0 0 0 / 75%) 50%, transparent 88%);
}
:global(.liquid-win .right .r-ttl) {
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 16%),
    rgb(16 19 30 / 34%) 88%
  );
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 35%),
    inset 0 0 0 1px rgb(255 255 255 / 16%),
    0 8px 22px rgb(0 0 0 / 14%);
}
:global(.liquid-win .right .r-glow) {
  filter: blur(19px) saturate(1.8);
}
.sleeve {
  height: clamp(124px, 25cqh, 174px);
  aspect-ratio: 1.33;
}
.sleeve:disabled {
  aspect-ratio: 1;
}
.r-cover {
  border-radius: 9%;
  box-shadow:
    0 6px 16px rgb(0 0 0 / 32%),
    2px 1px 4px rgb(0 0 0 / 24%);
}
.vinyl {
  inset: 3% 0 3% auto;
  aspect-ratio: 1;
  background:
    repeating-radial-gradient(
      circle,
      transparent 0 2px,
      rgb(255 255 255 / 7%) 2px 3px
    ),
    conic-gradient(
      from 28deg,
      #101014,
      #4e4b55 26deg,
      #1b1a20 45deg,
      #08080b 78deg,
      #383742 120deg,
      #09090d 154deg,
      #121217
    );
  box-shadow:
    inset 0 0 0 2px #0d0d11,
    inset 0 0 0 3px rgb(255 255 255 / 15%),
    0 5px 12px rgb(0 0 0 / 34%);
}
@container sidebar (height < 560px) {
  .r-ttl {
    grid-template-columns: auto 1fr;
    padding: 12px;
    gap: 10px;
  }
  .sleeve {
    height: 62px;
  }
  .track-info {
    gap: 5px;
  }
  .track-info h4 {
    font-size: 15px;
    line-height: 20px;
  }
  .track-info p {
    font-size: 12px;
  }
  .heart {
    width: 30px;
    height: 30px;
  }
  .q-secttl {
    margin-top: 14px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .with-motion .sleeve:enabled:is(:hover, :focus-visible) .vinyl {
    transform: translateX(4%) rotate(9deg);
  }
  .with-motion .vinyl,
  .with-motion .heart,
  .jacket-enter-active,
  .jacket-leave-active {
    transition:
      transform 180ms ease,
      opacity 180ms ease,
      background-color 150ms ease;
  }
  .jacket-enter-from,
  .jacket-leave-to {
    opacity: 0;
  }
}
</style>
