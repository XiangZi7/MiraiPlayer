<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, useTemplateRef, watch } from 'vue'
import {
  useDocumentVisibility,
  useElementSize,
  useThrottleFn,
} from '@vueuse/core'
import { usePlayer } from '@/composables/usePlayer'
import type { ArtworkColor } from '@/services/player/artwork-color'
import type { createRailScene } from '@/components/player/rail-scene'

const props = defineProps<{
  /** 歌曲决定山脊、云层和车厢灯光。 */
  seed: number
  /** 已从当前封面提取的颜色。 */
  tint?: ArtworkColor
  /** 与播放器进度条共用的实际时长。 */
  duration: number
  /** 舞台与系统都允许动效时跟随进度。 */
  moving: boolean
}>()
const player = usePlayer()
const canvas = useTemplateRef<HTMLCanvasElement>('canvas')
const { width, height } = useElementSize(canvas)
const visibility = useDocumentVisibility()
const visible = computed(
  () => player.state.stage && visibility.value === 'visible'
)
const state = reactive({
  /** 仅在首帧成功后显露 WebGL 层。 */
  ready: false,
  /** 独显切换或系统回收上下文时暂时展示静态背景。 */
  lost: false,
})
let scene: ReturnType<typeof createRailScene>

// 使用真实播放时间绘制，暂停时不维护独立动画循环，减少动态时固定构图。
const paint = useThrottleFn(
  () => {
    if (
      !visible.value ||
      !scene ||
      state.lost ||
      !canvas.value ||
      !width.value ||
      !height.value
    )
      return
    const seconds = props.moving ? player.state.t : 0
    const progress =
      props.moving && props.duration > 0
        ? Math.min(1, Math.max(0, seconds / props.duration))
        : 0.4
    scene.draw(props.seed, props.tint, progress, seconds)
    canvas.value.dataset.progress = progress.toFixed(4)
    state.ready = true
  },
  50,
  true
)

// 动态加载三维模块，快速离开时跳过已经失效的画布初始化。
watch(
  [canvas, visible, width, height, () => state.lost],
  async ([el, active, w, h, lost], _, onCleanup) => {
    if (!el || !active || lost || !w || !h) return
    if (!scene) {
      let stale = false
      onCleanup(() => {
        stale = true
      })
      try {
        const { createRailScene } =
          await import('@/components/player/rail-scene')
        if (stale) return
        scene = createRailScene(el)
      } catch {
        state.ready = false
        return
      }
    }
    scene?.resize(w, h)
    paint()
  },
  { flush: 'post' }
)
watch(
  [
    () => props.seed,
    () => props.tint,
    () => (props.moving && visible.value ? player.state.t : 0),
    () => props.duration,
    () => props.moving,
  ],
  paint
)

// 把资源恢复交还 Three.js，在恢复事件之后重新绘制暂停中的场景。
function loseContext(event: Event) {
  event.preventDefault()
  state.lost = true
  state.ready = false
}
onBeforeUnmount(() => {
  scene?.dispose()
  scene = undefined
})
</script>

<template>
  <div
    class="fs-rail pointer-events-none absolute inset-0 overflow-hidden"
    aria-hidden="true"
  >
    <canvas
      ref="canvas"
      class="absolute inset-0 h-full w-full"
      :class="{ ready: state.ready, animate: props.moving }"
      @webglcontextlost="loseContext"
      @webglcontextrestored="state.lost = false"
    />
  </div>
</template>

<style scoped>
/* 驱动不支持 WebGL 时仍可阅读歌词，沿用与海岸同色的静态暮景。 */
.fs-rail {
  background:
    radial-gradient(circle at 88% 55%, #fff4c9 0 4.6vh, transparent 4.8vh),
    radial-gradient(ellipse at 88% 63%, #ffa26e, transparent 35%),
    linear-gradient(
      #07132e,
      var(--rail-deep) 34%,
      #836687 56%,
      #dc8b76 64%,
      #364471 64.2%,
      #0a142b
    );
}
canvas {
  opacity: 0;
}
canvas.ready {
  opacity: 1;
}
@media (prefers-reduced-motion: no-preference) {
  canvas.animate {
    transition: opacity 0.22s ease;
  }
}
</style>
