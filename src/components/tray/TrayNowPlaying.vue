<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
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
  <div class="flex h-[42px] items-center gap-2 px-1.5">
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
    <div class="grid min-w-0 flex-1">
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
  </div>
  <div class="flex h-7 items-center gap-2 px-1.5">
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
          class="tray-play-loading size-3.5 motion-safe:animate-spin"
        />
        <TrayIcon
          v-else-if="busy !== 'toggle'"
          :name="snapshot?.playing ? 'pause' : 'play'"
          class="size-3.5"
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
  width: 30px;
  height: 30px;
  flex: none;
  place-items: center;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 0.1);
  border-radius: 6px;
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
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
}
.tray-track-artist {
  color: rgb(255 255 255 / 0.66);
  font-size: 10.5px;
  line-height: 1.4;
}
.tray-transport {
  display: grid;
  width: 24px;
  height: 26px;
  place-items: center;
  border-radius: 5px;
  color: rgb(255 255 255 / 83%);
  transition: background-color 160ms ease;
}
.tray-toggle {
  background: rgb(255 255 255 / 9%);
  color: #fff;
}
.tray-transport:not(:disabled):hover {
  background: rgb(255 255 255 / 15%);
}
.tray-transport:not(:disabled):active {
  background: rgb(255 255 255 / 22%);
}
.tray-transport:focus-visible,
.tray-volume:focus-visible {
  outline: 1px solid rgb(255 255 255 / 70%);
}
.tray-transport:disabled,
.tray-volume:disabled {
  cursor: default;
  opacity: 0.45;
}
.tray-volume {
  border-radius: 5px;
  --fillc: rgb(255 255 255 / 85%);
  --trackc: rgb(255 255 255 / 18%);
}
.tray-volume::-webkit-slider-runnable-track {
  height: 3px;
}
.tray-volume::-webkit-slider-thumb {
  width: 9px;
  height: 9px;
  margin-top: -3px;
}
.tray-volume::-moz-range-track,
.tray-volume::-moz-range-progress {
  height: 3px;
}
.tray-volume::-moz-range-thumb {
  width: 9px;
  height: 9px;
}
.tray-volume-value {
  width: 4ch;
  flex: none;
  color: rgb(255 255 255 / 70%);
  font-size: 10px;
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
