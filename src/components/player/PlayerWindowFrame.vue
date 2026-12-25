<script setup lang="ts">
import { computed, reactive, useTemplateRef, watch, watchPostEffect } from 'vue'
import { usePreferredReducedMotion } from '@vueuse/core'
import { useNativeWindowFrame } from '@/composables/useNativeWindowFrame'
import NotificationHost from '@/components/ui/NotificationHost.vue'
import ContextMenuHost from '@/components/ui/ContextMenuHost.vue'
import { defaultCover } from '@/constants/music'
import {
  blurredCoverSize,
  coverThumbnail,
} from '@/services/player/cover-thumbnail'
import { watchLiquidGlass } from '@/services/player/liquid-glass'

const props = defineProps<{
  cover?: string
  glassStyle?: string
  motion: boolean
}>()
const element = useTemplateRef<HTMLElement>('element')
const glassRoot = useTemplateRef<HTMLElement>('glassRoot')
const { needsCustomFrame, resizeHandles, startResize } = useNativeWindowFrame()
const material = computed(() =>
  props.glassStyle === 'liquid' ? 'liquid-win' : 'glass-win'
)
// 两张模糊缩略图交叉淡化，旧图保持不透明，避免过渡中间露出黑底。
const reducedMotion = usePreferredReducedMotion()
const animated = computed(
  () => props.motion && reducedMotion.value !== 'reduce'
)
const coverSource = computed(() =>
  coverThumbnail(props.cover || defaultCover, blurredCoverSize)
)
const backdrop = reactive({
  // 第一层始终为已显示的底图，最多另保留两层相互重叠的过渡。
  layers: [{ id: 0, source: defaultCover }],
  // 连续切歌时仅排队最新一张已经解码的图。
  pending: '',
  // 每次切入使用独立的键，避免切回同一封面时复用旧的动画。
  version: 0,
})
// 当前最上层可能仍在淡入，同一张图无需再次解码或启动过渡。
const topCover = computed(
  () => backdrop.layers[backdrop.layers.length - 1]?.source
)

// 只有新封面完全可见后才回收被它遮住的旧层，迟到的事件不会清掉更新的封面。
function settleBackdrop(id: number): void {
  const position = backdrop.layers.findIndex(layer => layer.id === id)
  if (position <= 0) return
  backdrop.layers.splice(0, position)
  if (backdrop.pending) showBackdrop(backdrop.pending)
}

// 限制快速点播时的同时合成层数，减少动态效果时不保留过渡层。
function showBackdrop(source: string): void {
  backdrop.pending = ''
  if (topCover.value === source) return
  if (animated.value && backdrop.layers.length >= 3) {
    backdrop.pending = source
    return
  }
  const layer = { id: ++backdrop.version, source }
  if (animated.value) backdrop.layers.push(layer)
  else backdrop.layers = [layer]
}
watch(animated, enabled => {
  if (enabled) return
  if (backdrop.pending) showBackdrop(backdrop.pending)
  backdrop.layers = backdrop.layers.slice(-1)
})

// 等新封面解码成功再开始淡入。切歌或窗口销毁后丢弃旧请求及其失败回调。
watch(
  coverSource,
  async (source, _, onCleanup) => {
    backdrop.pending = ''
    if (source === defaultCover || source === topCover.value) {
      showBackdrop(source)
      return
    }
    const image = new Image()
    let active = true
    onCleanup(() => {
      active = false
      image.removeAttribute('src')
    })
    image.src = source
    try {
      await image.decode()
      if (active) showBackdrop(source)
    } catch {
      if (active) showBackdrop(defaultCover)
    }
  },
  { immediate: true }
)
// 主窗口和独立设置窗口分别跟随自己的材质，切换时释放此窗口的折射层。
watchPostEffect(onCleanup => {
  if (material.value !== 'liquid-win' || !glassRoot.value) return
  const stop = watchLiquidGlass(glassRoot.value)
  if (stop) onCleanup(stop)
})

// 主播放器需要把原稿动画控制器限定在此宿主内，设置窗口直接复用插槽。
defineExpose({ element })
</script>

<template>
  <div
    ref="element"
    class="native-player h-full w-full"
    :class="{ 'win10-frame p-[var(--native-frame-inset)]': needsCustomFrame }"
  >
    <section
      id="colA"
      class="col h-full w-full"
    >
      <div
        class="h-full w-full"
        :class="material"
      >
        <div
          ref="glassRoot"
          class="win relative flex h-full flex-col overflow-hidden text-left text-white"
          data-player
        >
          <div
            v-for="(layer, index) in backdrop.layers"
            :key="layer.id"
            class="cover-backdrop pointer-events-none absolute inset-0 overflow-hidden"
            :class="{ 'cover-fade': index > 0 && animated }"
            aria-hidden="true"
            @animationend.self="settleBackdrop(layer.id)"
          >
            <div
              class="win-bg absolute inset-[-50px] z-[0]"
              :data-placeholder="layer.source === defaultCover || undefined"
              :style="{
                backgroundImage: 'url(' + JSON.stringify(layer.source) + ')',
              }"
              data-bg
            />
            <div class="win-veil absolute inset-0 z-[1]" />
          </div>
          <slot />
          <NotificationHost />
          <ContextMenuHost />
          <!-- 原生外框缩放入口：仅覆盖可见窗口内侧，不占用穿透的阴影留白。 -->
          <template v-if="needsCustomFrame">
            <div
              v-for="handle in resizeHandles"
              :key="handle.direction"
              class="absolute z-[100] touch-none select-none"
              :class="handle.class"
              aria-hidden="true"
              @pointerdown.left.prevent="startResize(handle.direction)"
            />
          </template>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.cover-backdrop {
  z-index: 0;
  background: #17141c;
}
.cover-fade {
  animation: cover-dissolve 640ms cubic-bezier(0.32, 0, 0.18, 1) both;
}
@keyframes cover-dissolve {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
</style>
