<script setup lang="ts">
import {
  computed,
  toRefs,
  useId,
  useTemplateRef,
  watch,
  type CSSProperties,
} from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useAppTooltip } from '@/composables/useAppTooltip'

defineProps<{ motion: boolean }>()
const id = `app-tooltip-${useId()}`
const bubble = useTemplateRef<HTMLElement>('bubble')
const layer = useTemplateRef<HTMLElement>('layer')
const supportsPopover = typeof HTMLElement.prototype.showPopover === 'function'
const reduced = useMediaQuery('(prefers-reduced-motion: reduce)')
const { state, enter } = useAppTooltip(bubble, layer, id)
const {
  text,
  open,
  positioned,
  material,
  portal,
  left,
  top,
  side,
  maxWidth,
  maxHeight,
  outline,
} = toRefs(state)
const shapeStyle = computed<CSSProperties>(() => ({
  top: `${state.outline.top}px`,
  width: `${state.outline.width}px`,
  height: `${state.outline.height}px`,
  '--app-tooltip-shape': `path("${state.outline.path}")`,
}))

// 对话框内也使用同一份自定义气泡，顶层定位避开滚动容器和开场变换的裁切。
watch(
  [layer, open, portal],
  ([element, visible], previous) => {
    if (!supportsPopover || !element?.isConnected || !visible) return
    if (state.portal !== previous[2] && element.matches(':popover-open'))
      element.hidePopover()
    if (!element.matches(':popover-open')) element.showPopover()
  },
  { flush: 'post' }
)

// 只在当前提示真正退出时释放顶层，快速换行不关闭下一枚气泡。
function finishLeave(): void {
  if (state.open) return
  const element = layer.value
  if (supportsPopover && element?.matches(':popover-open'))
    element.hidePopover()
  state.portal = 'body'
}
</script>

<template>
  <Teleport :to="portal">
    <div
      ref="layer"
      class="app-tooltip-layer"
      :popover="supportsPopover ? 'manual' : undefined"
    >
      <Transition
        name="app-tooltip"
        :css="motion && !reduced"
        @after-leave="finishLeave"
      >
        <div
          v-if="open"
          :id="id"
          ref="bubble"
          role="tooltip"
          class="app-tooltip"
          :class="{ 'app-tooltip--measuring': !positioned }"
          :data-side="side"
          :data-material="material"
          :style="{
            left: `${left}px`,
            top: `${top}px`,
            maxWidth: `${maxWidth}px`,
          }"
          @pointerenter="enter"
        >
          <!-- 玻璃面与描边共用轮廓，尖角接缝处没有第二道边框。 -->
          <span
            class="app-tooltip-surface"
            :style="shapeStyle"
            aria-hidden="true"
          />
          <svg
            v-if="outline.path"
            class="app-tooltip-outline"
            :style="shapeStyle"
            :width="outline.width"
            :height="outline.height"
            :viewBox="`0 0 ${outline.width} ${outline.height}`"
            aria-hidden="true"
            focusable="false"
          >
            <path :d="outline.path" />
          </svg>
          <div
            class="app-tooltip-text"
            :style="{ maxHeight: `${maxHeight}px` }"
          >
            {{ text }}
          </div>
        </div>
      </Transition>
    </div>
  </Teleport>
</template>

<style scoped>
.app-tooltip-layer {
  position: fixed;
  z-index: 160;
  inset: 0;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  margin: 0;
  padding: 0;
  overflow: visible;
  border: 0;
  background: transparent;
  pointer-events: none;
}
.app-tooltip-layer::backdrop {
  background: transparent;
  pointer-events: none;
}
.app-tooltip {
  --app-tooltip-fill: rgb(23 25 36 / 93%);
  --app-tooltip-stroke: rgb(226 232 255 / 25%);
  --app-tooltip-blur: blur(16px);
  position: absolute;
  isolation: isolate;
  width: max-content;
  border-radius: 8px;
  color: #f3f5fc;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.6;
  pointer-events: auto;
}
.app-tooltip[data-material='liquid'] {
  --app-tooltip-fill: linear-gradient(
    155deg,
    rgb(82 92 126 / 88%),
    rgb(24 29 46 / 94%) 78%
  );
  --app-tooltip-stroke: rgb(222 232 255 / 45%);
  --app-tooltip-blur: blur(19px) saturate(1.55);
}
.app-tooltip--measuring {
  visibility: hidden;
}
.app-tooltip-surface,
.app-tooltip-outline {
  position: absolute;
  left: 0;
  pointer-events: none;
}
.app-tooltip-surface {
  background: var(--app-tooltip-fill);
  backdrop-filter: var(--app-tooltip-blur);
  clip-path: var(--app-tooltip-shape);
}
.app-tooltip-outline {
  overflow: visible;
  fill: none;
  stroke: var(--app-tooltip-stroke);
  stroke-width: 1px;
  stroke-linejoin: round;
}
.app-tooltip-text {
  position: relative;
  overflow: auto;
  border-radius: inherit;
  padding: 6px 10px;
  box-shadow: 0 9px 24px rgb(0 0 0 / 24%);
  scrollbar-width: thin;
  scrollbar-color: rgb(255 255 255 / 30%) transparent;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.app-tooltip-enter-active,
.app-tooltip-leave-active {
  transition:
    opacity 150ms ease,
    transform 150ms ease;
}
.app-tooltip-enter-from,
.app-tooltip-leave-to {
  transform: translateY(-3px);
  opacity: 0;
}
.app-tooltip[data-side='top']:is(
    .app-tooltip-enter-from,
    .app-tooltip-leave-to
  ) {
  transform: translateY(3px);
}
.app-tooltip-leave-active {
  pointer-events: none;
}
</style>
