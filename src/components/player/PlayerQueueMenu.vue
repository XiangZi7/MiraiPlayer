<script setup lang="ts">
import {
  nextTick,
  onBeforeUnmount,
  reactive,
  toRefs,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener } from '@vueuse/core'
import { isQueueNavigationKey } from '@/components/player/QueueList.vue'
import QueuePanelContent from '@/components/player/QueuePanelContent.vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import { restorePanelFocus } from '@/composables/useAppTooltip'
import { usePlayer } from '@/composables/usePlayer'

const player = usePlayer()
const { settings } = toRefs(player.state)
const root = useTemplateRef<HTMLElement>('root')
const panel = useTemplateRef<HTMLElement>('panel')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const content =
  useTemplateRef<InstanceType<typeof QueuePanelContent>>('content')
const menuId = useId()
// 响应式状态
const state = reactive({
  // 底栏气泡独立展开，不复用全屏页队列状态。
  open: false,
})
const { open } = toRefs(state)

// 关闭就地队列；Escape 或关闭按钮将焦点还给入口，外部点击不抢焦点。
function close(restoreFocus = false): void {
  state.open = false
  if (restoreFocus) restorePanelFocus(trigger.value)
}

// 从空队列进入曲库，关闭面板并将键盘焦点还给可见入口。
function browseLibrary(): void {
  close(true)
  player.controller()?.navigate('library')
}

// 焦点随队列展开进入面板，内部虚拟列表负责定位当前曲目。
async function toggle(): Promise<void> {
  state.open = !state.open
  if (!state.open) return
  await nextTick()
  if (!state.open) return
  panel.value?.focus({ preventScroll: true })
}

// 从触发键或面板逐首、逐页浏览队列，Tab 仍能离开面板。
async function keydown(event: KeyboardEvent): Promise<void> {
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape' && state.open) {
    event.preventDefault()
    event.stopPropagation()
    close(true)
    return
  }
  if (!isQueueNavigationKey(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  if (!state.open) {
    state.open = true
    await nextTick()
    if (!state.open) return
    panel.value?.focus({ preventScroll: true })
  }
  content.value?.browse(event)
}

// 按钮和面板位于不同的 DOM 容器，两个区域之间移动焦点时保持打开。
function containsTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Node &&
    !!(
      root.value?.contains(target) ||
      panel.value?.contains(target) ||
      content.value?.containsMenu(target)
    )
  )
}

// 点击外部、焦点移出或窗口失焦时收起队列。
useEventListener(document, 'pointerdown', event => {
  if (state.open && !containsTarget(event.target)) close()
})
useEventListener(document, 'focusin', event => {
  if (state.open && !containsTarget(event.target)) close()
})
// 拖放或虚拟行回收可能让浏览器暂时把焦点交给 body，Escape 仍然归当前气泡处理。
useEventListener(
  document,
  'keydown',
  event => {
    if (
      state.open &&
      event.key === 'Escape' &&
      !content.value?.containsMenu(event.target)
    )
      void keydown(event)
  },
  { capture: true }
)
useEventListener(window, 'blur', () => close())
// 打开全屏后隐藏底栏气泡，两个队列入口不会抢同一个开关。
watch(
  () => player.state.stage,
  visible => {
    if (visible) close()
  }
)
onBeforeUnmount(() => close())
</script>

<template>
  <!-- 底栏队列入口：气泡就地展开，完整队列仍沿用播放器唯一状态。 -->
  <div
    ref="root"
    class="player-queue-control relative flex-none"
    @keydown="keydown"
  >
    <button
      ref="trigger"
      type="button"
      class="ctl small grid size-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
      :class="{ on: open }"
      data-bottom-queue-toggle
      aria-label="播放队列"
      aria-haspopup="dialog"
      :aria-expanded="open"
      :aria-controls="menuId"
      title="播放队列"
      @click.stop="toggle"
    >
      <Icon
        :icon="uiIcons['list-music']"
        aria-hidden="true"
      />
    </button>
    <Teleport
      defer
      to="[data-player]"
    >
      <Transition
        name="queue-bubble"
        :css="settings.motion"
      >
        <section
          v-if="open"
          :id="menuId"
          ref="panel"
          role="dialog"
          aria-label="播放队列"
          tabindex="-1"
          class="main-queue player-flyout absolute right-[14px] bottom-[calc(var(--player-bar-height)+16px)] z-[12] flex max-h-[calc(100%-var(--player-bar-height)-96px)] w-92 max-w-[calc(100%-28px)] flex-col p-3 outline-none"
          :class="{ 'flyout-calm': !settings.motion }"
          @keydown="keydown"
        >
          <QueuePanelContent
            ref="content"
            compact
            @close="close(true)"
            @browse="browseLibrary"
          />
        </section>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.player-queue-control :deep(:focus-visible) {
  outline: 2px solid rgb(255 255 255 / 0.75);
  outline-offset: 2px;
}
.queue-bubble-enter-active,
.queue-bubble-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
}
.queue-bubble-enter-from,
.queue-bubble-leave-to {
  opacity: 0;
  transform: translateY(10px);
}
.flyout-calm.queue-bubble-enter-active,
.flyout-calm.queue-bubble-leave-active {
  transition: none;
}
@media (max-width: 640px) {
  .main-queue {
    inset: 54px 12px auto;
    width: auto;
    max-width: none;
    max-height: calc(100% - 230px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .queue-bubble-enter-active,
  .queue-bubble-leave-active {
    transition: none;
  }
  .queue-bubble-enter-from,
  .queue-bubble-leave-to {
    transform: none;
  }
}
</style>
