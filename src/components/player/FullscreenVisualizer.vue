<script setup lang="ts">
import {
  useDocumentVisibility,
  usePreferredReducedMotion,
  useResizeObserver,
} from '@vueuse/core'
import { computed, reactive, toRefs, useTemplateRef, watch } from 'vue'
import {
  fallbackStageColor,
  fitStageCanvas,
  paintStageArc,
  type StageRenderer,
  type StageVisualEffect,
} from '@/components/player/fullscreen-visualizer'
import type { ArtworkColor } from '@/services/player/artwork-color'
import type {
  StageSpectrumFrame,
  StageSpectrumListener,
} from '@/services/player/spectrum'

const props = defineProps<{
  effect: StageVisualEffect
  active: boolean
  moving: boolean
  foreground: boolean
  color?: ArtworkColor | null
  subscribe: (listener: StageSpectrumListener) => () => void
}>()

const surface = useTemplateRef<HTMLElement>('surface')
const arc = useTemplateRef<HTMLCanvasElement>('arc')
const advanced = useTemplateRef<HTMLElement>('advanced')
const visibility = useDocumentVisibility()
const reducedMotion = usePreferredReducedMotion()
const canAnimate = computed(
  () =>
    props.active &&
    props.moving &&
    visibility.value === 'visible' &&
    reducedMotion.value !== 'reduce'
)
const tint = computed(() => props.color ?? fallbackStageColor)
const state = reactive({
  // 当前实际渲染方式也供切换动画使用，GPU 初始化期间由静态或实时弧线接替。
  renderer: 'static' as StageVisualEffect | 'static',
})
const { renderer } = toRefs(state)

let rendererInstance: StageRenderer | undefined
let rendererCanvas: HTMLCanvasElement | undefined
let rendererSource: AudioNode | undefined
let latestFrame: StageSpectrumFrame | undefined
let version = 0
let pending = false
let unavailable = false
let lastDraw = -Infinity

// 播放失去真实输入或模式切换后立即拆掉 GPU 和音频旁路，并作废仍在加载的结果。
function releaseAdvanced(failed = false): void {
  version++
  pending = false
  unavailable = failed
  rendererInstance?.dispose()
  rendererCanvas?.remove()
  rendererInstance = undefined
  rendererCanvas = undefined
  rendererSource = undefined
}

// 静态和实时弧线共用一张 2D 画布，避免为无分析权限的音源模拟波峰。
function drawArc(frame?: StageSpectrumFrame): void {
  if (!arc.value || !props.active) return
  paintStageArc(arc.value, tint.value, frame?.levels)
  state.renderer = frame ? 'spectrum' : 'static'
}

// 按可见容器调整渲染分辨率，尺寸变化时保留当前画面而不等待下一帧音频。
function fitCanvases(): void {
  if (!arc.value || !props.active) return
  const [width, height] = fitStageCanvas(
    arc.value,
    1152,
    Math.min(1.35, devicePixelRatio)
  )
  if (arc.value.width !== width || arc.value.height !== height) {
    arc.value.width = width
    arc.value.height = height
  }
  if (!rendererCanvas || !rendererInstance || !latestFrame) {
    drawArc(latestFrame)
    return
  }
  const [advancedWidth, advancedHeight] = fitStageCanvas(rendererCanvas, 1088)
  try {
    rendererInstance.resize(advancedWidth, advancedHeight)
    rendererInstance.draw(latestFrame.levels, performance.now())
  } catch {
    releaseAdvanced(true)
    drawArc(latestFrame)
  }
}

// 仅真正有播放能量时加载选中的渲染器，快速切换时丢弃旧的异步实例。
async function startAdvanced(
  effect: Exclude<StageVisualEffect, 'spectrum'>,
  frame: StageSpectrumFrame
): Promise<void> {
  const request = ++version
  pending = true
  rendererSource = frame.source
  let canvas: HTMLCanvasElement | undefined
  let instance: StageRenderer | undefined
  try {
    const create =
      effect === 'aurora'
        ? (await import('@/components/player/fullscreen-aurora'))
            .createStageAurora
        : (await import('@/components/player/fullscreen-butterchurn'))
            .createStageButterchurn
    if (
      request !== version ||
      !advanced.value ||
      !canAnimate.value ||
      !latestFrame
    )
      return

    canvas = document.createElement('canvas')
    advanced.value.append(canvas)
    const [width, height] = fitStageCanvas(canvas, 1088)
    instance = await create(canvas, tint.value, frame, width, height)
    if (request !== version || !canAnimate.value || !latestFrame) return

    instance.resize(width, height)
    instance.draw(latestFrame.levels, performance.now())
    rendererCanvas = canvas
    rendererInstance = instance
    state.renderer = effect
    canvas = undefined
    instance = undefined
  } catch {
    if (request === version) unavailable = true
  } finally {
    instance?.dispose()
    canvas?.remove()
    if (request === version) pending = false
  }
}

// 从现有采样回调绘制，画布本身不启动第二条逐帧采样循环。
function onSpectrum(frame: StageSpectrumFrame | undefined): void {
  if (!canAnimate.value) return
  if (!frame?.levels.length) {
    latestFrame = undefined
    releaseAdvanced()
    lastDraw = -Infinity
    drawArc()
    return
  }

  const now = performance.now()
  latestFrame = frame
  if (now - lastDraw < 31) return
  lastDraw = now
  if ((pending || rendererInstance) && rendererSource !== frame.source)
    releaseAdvanced()
  if (rendererInstance) {
    try {
      rendererInstance.draw(frame.levels, now)
      return
    } catch {
      releaseAdvanced(true)
    }
  }

  drawArc(frame)
  if (pending || unavailable) return
  const effect = props.effect
  if (
    effect === 'aurora' ||
    (effect === 'butterchurn' && frame.source && frame.context)
  ) {
    void startAdvanced(effect, frame)
  }
}

useResizeObserver(surface, fitCanvases)
watch(
  [
    () => props.active,
    canAnimate,
    () => props.effect,
    tint,
    () => props.subscribe,
  ],
  ([active, animate], _previous, onCleanup) => {
    if (!active) return
    fitCanvases()
    const unsubscribe = animate ? props.subscribe(onSpectrum) : undefined
    onCleanup(() => {
      unsubscribe?.()
      latestFrame = undefined
      lastDraw = -Infinity
      releaseAdvanced()
      drawArc()
    })
  },
  { immediate: true, flush: 'post' }
)
</script>

<template>
  <div
    v-show="active"
    ref="surface"
    class="stage-visualizer pointer-events-none absolute inset-0 z-[2] overflow-hidden"
    :class="{
      'stage-visualizer--foreground': foreground,
      'stage-visualizer--still': !moving,
    }"
    :data-stage-renderer="renderer"
    aria-hidden="true"
  >
    <canvas
      ref="arc"
      class="stage-visualizer__arc"
      :class="{
        'stage-visualizer__arc--replaced':
          renderer === 'aurora' || renderer === 'butterchurn',
      }"
    />
    <div
      ref="advanced"
      class="stage-visualizer__advanced"
      :class="{
        'stage-visualizer__advanced--wide': effect === 'butterchurn',
        'stage-visualizer__advanced--ready':
          renderer === 'aurora' || renderer === 'butterchurn',
      }"
    />
  </div>
</template>

<style scoped>
.stage-visualizer__arc,
.stage-visualizer__advanced {
  position: absolute;
  inset: 19% 6% 22% 52%;
  width: 42%;
  height: 59%;
  opacity: 0.35;
  transition: opacity 220ms ease;
}

.stage-visualizer__advanced,
.stage-visualizer__arc--replaced {
  opacity: 0;
}

.stage-visualizer__advanced--ready {
  opacity: 0.46;
}

.stage-visualizer--foreground
  .stage-visualizer__arc:not(.stage-visualizer__arc--replaced),
.stage-visualizer--foreground .stage-visualizer__advanced--ready {
  opacity: 0.87;
}

.stage-visualizer__advanced--wide {
  inset: 0;
  width: 100%;
  height: 100%;
  mask-image: radial-gradient(ellipse at 59% 46%, #000 12%, transparent 83%);
}

.stage-visualizer__advanced--wide.stage-visualizer__advanced--ready {
  opacity: 0.25;
}

.stage-visualizer--foreground
  .stage-visualizer__advanced--wide.stage-visualizer__advanced--ready {
  opacity: 0.48;
}

.stage-visualizer__advanced :deep(canvas) {
  display: block;
  width: 100%;
  height: 100%;
}

@media (max-width: 720px) {
  .stage-visualizer__arc,
  .stage-visualizer__advanced:not(.stage-visualizer__advanced--wide) {
    inset: 36% 10% 20%;
    width: 80%;
    height: 44%;
  }
}

.stage-visualizer--still .stage-visualizer__arc,
.stage-visualizer--still .stage-visualizer__advanced {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .stage-visualizer__arc,
  .stage-visualizer__advanced {
    transition: none;
  }
}
</style>
