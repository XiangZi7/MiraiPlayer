<script setup lang="ts">
import { nextTick, reactive, toRefs, useTemplateRef, watch } from 'vue'
import type WaveSurfer from 'wavesurfer.js'
import type RegionsPlugin from 'wavesurfer.js/dist/plugins/regions.esm.js'
import { openLocalAudio } from '@/services/player/local-audio'
import { createWaveformPeaks } from '@/services/player/waveform-peaks'
import type { LocalAudioSource } from '@/types/prototype'

const props = withDefaults(
  defineProps<{
    source: LocalAudioSource | null
    duration: number
    currentTime: number
    rangeStart: number | null
    rangeEnd: number | null
    motion?: boolean
  }>(),
  { motion: true }
)
const emit = defineEmits<{
  seek: [time: number]
  selectRange: [start: number, end: number]
  unavailable: []
}>()

const state = reactive({
  // 波形占用固定区域，加载和回退时播放器布局保持稳定。
  phase: 'loading' as 'loading' | 'ready' | 'unavailable',
})
const { phase } = toRefs(state)
const host = useTemplateRef<HTMLElement>('host')

const maxBytes = 64 * 1024 * 1024
const maxDuration = 20 * 60
const minimumRange = 0.25
const rangeColor = 'rgba(169, 186, 248, .26)'
type LoopRegion = ReturnType<RegionsPlugin['addRegion']>

let waveform: WaveSurfer | undefined
let regions: RegionsPlugin | undefined
let region: LoopRegion | undefined
let stopDragSelection: (() => void) | undefined
let syncingRange = false

// 用现有本地媒体授权取得数据，以低采样率离线解码且不建立任何播放输出。
async function readPeaks(
  source: LocalAudioSource,
  duration: number,
  signal: AbortSignal
): Promise<Float32Array> {
  if (
    !source.available ||
    (source.status !== null && source.status !== 'full')
  ) {
    throw new Error('本机整曲音频不可用')
  }
  if (duration > maxDuration) throw new Error('本机音频超出波形读取范围')
  const opened = await openLocalAudio(source, signal)
  if (!opened) throw new Error('本机音频不可用')
  try {
    const response = await fetch(opened.url, {
      signal,
      redirect: 'error',
      credentials: 'omit',
    })
    const length = Number(response.headers.get('Content-Length'))
    if (
      !response.ok ||
      !Number.isSafeInteger(length) ||
      length < 1 ||
      length > maxBytes
    ) {
      void response.body?.cancel().catch(() => {})
      throw new Error('本机音频超出波形读取范围')
    }
    const bytes = await response.arrayBuffer()
    signal.throwIfAborted()
    if (bytes.byteLength !== length) throw new Error('本机音频未能完整读取')
    const audio = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(
      bytes
    )
    signal.throwIfAborted()
    if (
      audio.duration > maxDuration ||
      Math.abs(audio.duration - duration) > Math.max(1, duration * 0.02)
    ) {
      throw new Error('本机音频与当前播放时间轴不匹配')
    }
    return createWaveformPeaks(audio)
  } finally {
    opened.release?.()
  }
}

// 同步真实播放器的 A–B 选区；程序更新不会重新提交拖动事件。
function syncRange(): void {
  if (!regions || state.phase !== 'ready') return
  const start = props.rangeStart
  const end = props.rangeEnd
  syncingRange = true
  try {
    if (start === null || end === null || end - start < minimumRange) {
      region?.remove()
      region = undefined
    } else if (region) {
      if (region.start !== start || region.end !== end)
        region.setOptions({ start, end })
    } else {
      region = regions.addRegion({
        start,
        end,
        color: rangeColor,
        minLength: minimumRange,
      })
    }
  } finally {
    syncingRange = false
  }
}

// 完成画选区后清除拖动草稿，交由主播放控制器写入正式范围。
function submitDraftRange(draft: LoopRegion): void {
  if (syncingRange) return
  const { start, end } = draft
  draft.remove()
  if (end - start >= minimumRange) emit('selectRange', start, end)
}

// 拖动正式选区边界后提交新范围，随后按主播放器接受的结果绘制。
function updateRange(updated: LoopRegion): void {
  if (syncingRange || updated !== region) return
  emit('selectRange', updated.start, updated.end)
  void nextTick(syncRange)
}

// 只使用已算好的峰值渲染；点选、播放时间和片段循环仍由主播放器处理。
async function mountWaveform(
  target: HTMLElement,
  source: LocalAudioSource,
  duration: number,
  signal: AbortSignal
): Promise<void> {
  const [{ default: WaveSurfer }, { default: Regions }, peaks] =
    await Promise.all([
      import('wavesurfer.js'),
      import('wavesurfer.js/dist/plugins/regions.esm.js'),
      readPeaks(source, duration, signal),
    ])
  signal.throwIfAborted()
  const display = WaveSurfer.create({
    container: target,
    height: 36,
    barWidth: 2,
    barGap: 2,
    barRadius: 1,
    cursorWidth: 1,
    cursorColor: 'rgba(245, 249, 255, .9)',
    waveColor: 'rgba(191, 205, 237, .55)',
    progressColor: 'rgba(233, 241, 255, .95)',
  })
  waveform = display
  regions = display.registerPlugin(Regions.create())
  await display.load('', [peaks], duration)
  signal.throwIfAborted()
  display.on('interaction', time => emit('seek', time))
  regions.on('region-created', submitDraftRange)
  regions.on('region-updated', updateRange)
  // 选区截获指针点击时同样按整曲时间轴定位。
  regions.on('region-clicked', (_region, event) => {
    const { left, width } = display.getWrapper().getBoundingClientRect()
    if (width > 0) {
      const position = Math.min(1, Math.max(0, (event.clientX - left) / width))
      emit('seek', position * duration)
    }
  })
  stopDragSelection = regions.enableDragSelection({ color: rangeColor })
  state.phase = 'ready'
  display.setTime(props.currentTime)
  syncRange()
}

watch(
  [
    host,
    () => props.source?.localId,
    () => props.source?.available,
    () => props.source?.status,
    () => props.duration,
  ],
  ([target, , available, , duration], _previous, onCleanup) => {
    const source = props.source
    if (
      !target ||
      !available ||
      !source ||
      !Number.isFinite(duration) ||
      duration <= 0
    )
      return
    state.phase = 'loading'
    const controller = new AbortController()

    // 退出或切歌时取消旧请求及渲染，避免旧曲目的波形覆盖新曲目。
    function dispose(): void {
      stopDragSelection?.()
      stopDragSelection = undefined
      waveform?.destroy()
      waveform = undefined
      region = undefined
      regions = undefined
    }

    onCleanup(() => {
      controller.abort()
      dispose()
    })
    void mountWaveform(target, source, duration, controller.signal).catch(
      () => {
        if (controller.signal.aborted) return
        controller.abort()
        dispose()
        state.phase = 'unavailable'
        emit('unavailable')
      }
    )
  },
  { immediate: true, flush: 'post' }
)

// 更新波形光标位置，不触发用户定位操作。
watch(
  () => props.currentTime,
  time => {
    if (state.phase === 'ready') waveform?.setTime(time)
  }
)
watch([() => props.rangeStart, () => props.rangeEnd], syncRange)
</script>

<template>
  <div
    class="relative min-w-0"
    :aria-busy="phase === 'loading'"
    :data-stage-waveform="phase"
  >
    <div
      ref="host"
      class="h-9 min-w-0"
      aria-hidden="true"
    ></div>
    <span
      v-if="phase === 'loading'"
      class="pointer-events-none absolute inset-0 grid place-items-center"
      role="status"
    >
      <span
        class="size-4 rounded-full border-2 border-white/20 border-t-white/80"
        :class="{ 'motion-safe:animate-spin': motion }"
        aria-hidden="true"
      ></span>
      <span class="sr-only">正在读取本机波形</span>
    </span>
    <span
      v-else-if="phase === 'unavailable'"
      class="pointer-events-none absolute inset-0 grid place-items-center text-xs text-white/70"
      role="status"
      >本曲暂时无法绘制波形</span
    >
  </div>
</template>
