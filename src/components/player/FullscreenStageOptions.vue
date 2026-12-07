<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  showWaveform: boolean
  waveformAvailable: boolean
  subtitleTheme: boolean
}>()
const emit = defineEmits<{ waveform: [value: boolean] }>()
const layout = defineModel<string>('layout', { required: true })
const effect = defineModel<string>('effect', { required: true })
const subtitleSize = defineModel<string>('subtitleSize', { required: true })
const player = usePlayer()
const layoutOptions = [
  { value: 'auto', label: '自动' },
  { value: 'lyrics', label: '歌词' },
  { value: 'pure', label: '纯享' },
]
const effectOptions = [
  { value: 'spectrum', label: '频谱' },
  { value: 'aurora', label: '流体极光' },
  { value: 'butterchurn', label: '沉浸光效' },
]
const hasCalibration = computed(
  () => player.state.stageLyricsStatus === 'ready'
)
const offsetText = computed(() => {
  const offset = player.state.stageLyricOffset
  if (offset === 0) return '0 ms'
  return `${offset < 0 ? '提前' : '延后'} ${Math.abs(offset)} ms`
})

// 按 100 毫秒微调当前曲目的同步时间，运行时负责保存和对齐。
function changeOffset(delta: number): void {
  player
    .controller()
    ?.setStageLyricOffset(player.state.stageLyricOffset + delta)
}
</script>

<template>
  <div class="grid gap-4">
    <fieldset class="grid gap-2">
      <legend>内容</legend>
      <div class="stage-segments">
        <label
          v-for="option in layoutOptions"
          :key="option.value"
        >
          <input
            v-model="layout"
            class="sr-only"
            type="radio"
            name="stage-layout"
            :value="option.value"
          />
          <span>{{ option.label }}</span>
        </label>
      </div>
    </fieldset>
    <fieldset class="grid gap-2">
      <legend>光效</legend>
      <div class="stage-segments">
        <label
          v-for="option in effectOptions"
          :key="option.value"
        >
          <input
            v-model="effect"
            class="sr-only"
            type="radio"
            name="stage-effect"
            :value="option.value"
          />
          <span>{{ option.label }}</span>
        </label>
      </div>
    </fieldset>
    <fieldset
      v-if="subtitleTheme"
      class="grid gap-2"
    >
      <legend>字幕字号</legend>
      <div class="stage-segments">
        <label>
          <input
            v-model="subtitleSize"
            class="sr-only"
            type="radio"
            name="stage-subtitle-size"
            value="standard"
          />
          <span>标准</span>
        </label>
        <label>
          <input
            v-model="subtitleSize"
            class="sr-only"
            type="radio"
            name="stage-subtitle-size"
            value="large"
          />
          <span>远距</span>
        </label>
      </div>
    </fieldset>
    <fieldset class="grid gap-2">
      <legend>片段循环</legend>
      <div class="flex flex-wrap gap-1.5">
        <BaseButton
          class="stage-action"
          :disabled="!player.state.stageCanSeek"
          @click="player.controller()?.setStageLoopPoint('start')"
          >设 A 点</BaseButton
        >
        <BaseButton
          class="stage-action"
          :disabled="!player.state.stageCanSeek || !player.state.stageLoop"
          @click="player.controller()?.setStageLoopPoint('end')"
          >设 B 点</BaseButton
        >
        <BaseButton
          class="stage-action"
          :disabled="!player.state.stageLyricRange"
          @click="player.controller()?.loopStageLyric()"
          >复读当前句</BaseButton
        >
        <BaseButton
          v-if="player.state.stageLoop"
          class="stage-action"
          @click="player.controller()?.clearStageLoop()"
          >清除</BaseButton
        >
      </div>
      <output
        v-if="player.state.stageLoop"
        class="font-mono text-xs text-white/65"
      >
        A {{ formatTime(player.state.stageLoop.start) }}
        <template v-if="player.state.stageLoop.end !== null"
          >— B {{ formatTime(player.state.stageLoop.end) }}</template
        >
      </output>
      <BaseButton
        v-if="props.waveformAvailable"
        class="stage-action w-fit"
        icon="audio-lines"
        :aria-pressed="props.showWaveform"
        @click="emit('waveform', !props.showWaveform)"
      >
        {{ props.showWaveform ? '隐藏整曲波形' : '显示整曲波形' }}
      </BaseButton>
    </fieldset>
    <fieldset
      v-if="hasCalibration"
      class="grid gap-2"
    >
      <legend>歌词校准</legend>
      <div class="flex flex-wrap items-center gap-1.5">
        <BaseButton
          class="stage-action"
          @click="changeOffset(-100)"
          >提前 100 ms</BaseButton
        >
        <BaseButton
          class="stage-action"
          @click="changeOffset(100)"
          >延后 100 ms</BaseButton
        >
        <BaseButton
          class="stage-action"
          :disabled="!player.state.stageLyricOffset"
          @click="player.controller()?.setStageLyricOffset(0)"
          >重置</BaseButton
        >
        <output
          class="min-w-15 font-mono text-xs text-white/65"
          aria-live="polite"
          >{{ offsetText }}</output
        >
      </div>
    </fieldset>
    <fieldset class="grid gap-2">
      <legend>时间书签</legend>
      <BaseButton
        class="stage-action w-fit"
        icon="plus"
        :disabled="!player.state.stageCanSeek"
        @click="player.controller()?.addStageBookmark()"
        >标记当前时间</BaseButton
      >
      <ul
        v-if="player.state.stageBookmarks.length"
        class="grid gap-1"
      >
        <li
          v-for="seconds in player.state.stageBookmarks"
          :key="seconds"
          class="flex items-center justify-between gap-2"
        >
          <BaseButton
            class="stage-action font-mono"
            :disabled="!player.state.stageCanSeek"
            :aria-label="`跳到 ${formatTime(seconds)}`"
            @click="player.controller()?.seekStage(seconds)"
            >{{ formatTime(seconds) }}</BaseButton
          >
          <BaseButton
            class="stage-action"
            icon="x"
            :aria-label="`移除 ${formatTime(seconds)} 书签`"
            @click="player.controller()?.removeStageBookmark(seconds)"
          />
        </li>
      </ul>
    </fieldset>
  </div>
</template>

<style scoped>
legend {
  margin-block-end: 6px;
  color: rgb(255 255 255 / 72%);
  font-size: 12px;
  font-weight: 650;
}
.stage-segments {
  display: flex;
  gap: 3px;
  padding: 3px;
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: 12px;
  background: rgb(0 0 0 / 18%);
}
.stage-segments label {
  flex: 1;
  min-width: 0;
  cursor: pointer;
}
.stage-segments span,
.stage-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-height: 30px;
  padding: 4px 8px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.35;
  text-align: center;
}
.stage-segments span {
  width: 100%;
}
.stage-action {
  background: rgb(255 255 255 / 8%);
}
.stage-segments label:hover span,
.stage-action:not(:disabled):hover {
  background: rgb(255 255 255 / 15%);
}
.stage-segments input:checked + span {
  color: #162033;
  background: #edf3ff;
  font-weight: 700;
}
.stage-action:disabled {
  opacity: 0.44;
  cursor: default;
}
.stage-segments input:focus-visible + span,
.stage-action:focus-visible {
  outline: 2px solid #b4d2ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: no-preference) {
  .fs:not(.fs-calm) .stage-segments span,
  .fs:not(.fs-calm) .stage-action {
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }
}
</style>
