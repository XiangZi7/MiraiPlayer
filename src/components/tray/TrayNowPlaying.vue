<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import TrayIcon from '@/components/tray/TrayIcon.vue'
import type { SourceSnapshot } from '@/types/prototype'
import type { TrayAction, TrayPlaybackAction } from '@/types/tray'

const props = defineProps<{
  snapshot: SourceSnapshot | null
  busy: TrayAction | null
  volume: number | null
}>()
const emit = defineEmits<{
  playback: [action: TrayPlaybackAction]
  volume: [value: number]
}>()
// 封面加载失败时显示本地音乐图标，不使用不相关的占位专辑。
const coverFailed = shallowRef(false)
watch(
  () => props.snapshot?.track.cover,
  () => {
    coverFailed.value = false
  }
)
const title = computed(() => props.snapshot?.track.title || '暂无播放')
const artist = computed(() => props.snapshot?.track.artist || '')
const toggleLabel = computed(() =>
  props.snapshot?.audioLoading
    ? '正在获取音频，点击取消'
    : props.snapshot?.playing
      ? '暂停播放'
      : '继续播放'
)
const transportDisabled = computed(
  () =>
    !props.snapshot || props.snapshot.playable === false || props.busy !== null
)

// 原生滑杆的拖动和键盘事件共用音量更新，保留整数百分比。
function changeVolume(event: Event): void {
  emit('volume', (event.currentTarget as HTMLInputElement).valueAsNumber)
}
</script>

<template>
  <div class="flex h-13 items-center gap-2.5 px-2">
    <div class="tray-cover">
      <img
        v-if="snapshot?.track.cover && !coverFailed"
        :src="snapshot.track.cover"
        alt=""
        decoding="async"
        loading="lazy"
        referrerpolicy="no-referrer"
        @error="coverFailed = true"
      />
      <TrayIcon
        v-else
        name="music"
      />
    </div>
    <div class="grid min-w-0 flex-1 gap-0.5">
      <span
        class="tray-track-title truncate"
        :title="title"
        >{{ title }}</span
      >
      <span
        v-if="artist"
        class="tray-track-artist truncate"
        :title="artist"
        >{{ artist }}</span
      >
    </div>
    <Icon
      v-if="snapshot?.playing && !snapshot.audioLoading"
      :icon="uiIcons['audio-lines']"
      class="size-4 shrink-0 text-(--tray-accent)"
      aria-hidden="true"
    />
  </div>
  <div class="flex h-11 items-center gap-3 px-1.5">
    <div
      class="flex shrink-0 items-center gap-0.5"
      role="group"
      aria-label="播放控制"
    >
      <BaseButton
        class="tray-transport tray-prev"
        :disabled="transportDisabled"
        :loading="busy === 'prev'"
        aria-label="上一首"
        title="上一首"
        @click="emit('playback', 'prev')"
      >
        <TrayIcon
          v-if="busy !== 'prev'"
          name="prev"
          class="size-3.5"
        />
      </BaseButton>
      <BaseButton
        class="tray-transport tray-toggle"
        :disabled="transportDisabled"
        :loading="busy === 'toggle'"
        :aria-label="toggleLabel"
        :aria-busy="busy === 'toggle' || snapshot?.audioLoading || undefined"
        :title="toggleLabel"
        @click="emit('playback', 'toggle')"
      >
        <TrayIcon
          v-if="busy !== 'toggle' && snapshot?.audioLoading"
          name="loading"
          class="tray-play-loading size-4 motion-safe:animate-spin"
        />
        <TrayIcon
          v-else-if="busy !== 'toggle'"
          :name="snapshot?.playing ? 'pause' : 'play'"
          class="size-4"
        />
      </BaseButton>
      <BaseButton
        class="tray-transport tray-next"
        :disabled="transportDisabled"
        :loading="busy === 'next'"
        aria-label="下一首"
        title="下一首"
        @click="emit('playback', 'next')"
      >
        <TrayIcon
          v-if="busy !== 'next'"
          name="next"
          class="size-3.5"
        />
      </BaseButton>
    </div>
    <div class="flex min-w-0 flex-1 items-center gap-1.5">
      <input
        type="range"
        class="tray-volume w-full"
        min="0"
        max="100"
        step="1"
        aria-label="音量"
        :aria-valuetext="volume === null ? undefined : `${volume}%`"
        :value="volume ?? 0"
        :disabled="volume === null"
        :style="{ '--p': `${volume ?? 0}%` }"
        @input="changeVolume"
      />
      <span
        class="tray-volume-value"
        aria-hidden="true"
        >{{ volume === null ? '–' : `${volume}%` }}</span
      >
    </div>
  </div>
</template>

<style scoped>
.tray-cover {
  display: grid;
  width: 42px;
  height: 42px;
  flex: none;
  place-items: center;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 0.1);
  border-radius: 11px;
  box-shadow: 0 3px 10px #0003;
  background: rgb(255 255 255 / 0.075);
  color: rgb(255 255 255 / 0.65);
}
.tray-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.tray-cover svg {
  width: 15px;
  height: 15px;
}
.tray-track-title {
  font-size: 14px;
  font-weight: 700;
  line-height: 20px;
}
.tray-track-artist {
  color: rgb(255 255 255 / 0.66);
  font-size: 12px;
  line-height: 17px;
}
.tray-transport {
  display: grid;
  width: 28px;
  height: 30px;
  place-items: center;
  border-radius: 999px;
  color: rgb(255 255 255 / 87%);
  transition:
    background-color 150ms ease,
    transform 150ms ease;
}
.tray-transport:not(.tray-toggle):enabled:hover {
  background: var(--tray-hover);
  color: white;
}
.tray-toggle {
  width: 32px;
  height: 32px;
  color: #151a27;
  background: var(--tray-button);
  box-shadow:
    0 2px 10px #0003,
    inset 0 1px #fffb;
}
:global([data-tray-motion='on'] .tray-toggle:enabled:hover) {
  transform: scale(1.06);
}
:global([data-tray-motion='on'] .tray-transport:enabled:active) {
  transform: scale(0.93);
}
.tray-transport:focus-visible,
.tray-volume:focus-visible {
  outline: 2px solid var(--tray-accent);
  outline-offset: 2px;
}
.tray-transport:disabled,
.tray-volume:disabled {
  cursor: default;
  opacity: 0.45;
}
.tray-volume {
  min-width: 0;
  height: 28px;
  border-radius: 8px;
  --fillc: var(--tray-accent);
  --trackc: rgb(255 255 255 / 18%);
}
.tray-volume::-webkit-slider-runnable-track {
  height: 4px;
}
.tray-volume::-webkit-slider-thumb {
  width: 10px;
  height: 10px;
  margin-top: -3px;
}
.tray-volume::-moz-range-track,
.tray-volume::-moz-range-progress {
  height: 4px;
}
.tray-volume::-moz-range-thumb {
  width: 10px;
  height: 10px;
}
.tray-volume-value {
  width: 34px;
  flex: none;
  color: rgb(255 255 255 / 70%);
  font-size: 11px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
  text-align: right;
}
:global([data-tray-motion='off'] .tray-transport) {
  transition: none;
}
:global([data-tray-motion='off'] .tray-play-loading) {
  animation: none;
}
</style>
