<script lang="ts">
import type { UiIconName } from '@/components/ui/icon-data'

export interface ContextMenuEntry {
  id: string
  label: string
  action: () => void | Promise<unknown>
  icon?: string
  iconName?: UiIconName
  disabled?: boolean
  /** 仅在已收藏时填实心形图标，命令本身仍为普通菜单项。 */
  favorite?: boolean
  checked?: boolean
  danger?: boolean
}

export interface ContextMenuRequest {
  label: string
  sections: readonly (readonly ContextMenuEntry[])[]
  trigger: HTMLElement
  toggleTrigger?: HTMLButtonElement | null
  boundary?: HTMLElement | null
  /** 从浮层的更多按钮打开时，空间充足则让菜单避开整个浮层。 */
  alongside?: HTMLElement | null
  fallbackFocus?: () => HTMLElement | null | undefined
  requireRoom?: boolean
}
</script>

<script setup lang="ts">
import { computed, nextTick, reactive, toRefs, useTemplateRef } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import BaseButton from '@/components/ui/BaseButton.vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import { notify } from '@/services/notification'

const props = withDefaults(
  defineProps<{ motion?: boolean; glassStyle?: string }>(),
  { motion: true }
)
const menu = useTemplateRef<HTMLElement>('menu')
const inset = 8
const state = reactive({
  // 保存当前菜单的命令、触发器和焦点回退目标。
  request: null as ContextMenuRequest | null,
  // 查找所属窗口的玻璃根层，避免浮层被滚动区裁切。
  host: null as HTMLElement | null,
  // 当前菜单是否响应键盘和指针。
  shown: false,
  // 保存菜单锚点与翻转边缘，打开时为更多按钮留出点击空间。
  anchor: { x: 0, y: 0, before: 0, above: 0 },
})
const { request, host, shown } = toRefs(state)
const listeningWindow = computed(() => (state.shown ? window : undefined))
const fixed = computed(() => state.host === document.body)
// 对应队列行可根据当前菜单入口公开展开状态。
const activeToggleTrigger = computed(() =>
  state.shown ? state.request?.toggleTrigger : null
)
let revision = 0
let triggerBounds: DOMRectReadOnly | undefined

// 编辑控件、视频和选中的正文保留系统自己的右键行为。
function handles(event: MouseEvent | KeyboardEvent): boolean {
  if (event.defaultPrevented) return false
  if (
    event instanceof KeyboardEvent &&
    event.key !== 'ContextMenu' &&
    !(event.shiftKey && event.key === 'F10')
  )
    return false
  const target = event.target instanceof Element ? event.target : null
  if (
    target?.closest(
      'input, textarea, select, video, [contenteditable]:not([contenteditable=false])'
    )
  )
    return false
  const selection = event.type === 'contextmenu' ? window.getSelection() : null
  return (
    !selection ||
    selection.isCollapsed ||
    !target ||
    !selection.containsNode(target, true)
  )
}

// 将菜单限制在所属根层和可交互区域内，位置不足时向左或向上展开。
function align(): void {
  const panel = menu.value
  const host = state.host
  const request = state.request
  if (!state.shown || !host || !panel || !request) return
  if (!request.trigger.isConnected) {
    close(true)
    return
  }
  const frame =
    host === document.body
      ? {
          left: 0,
          top: 0,
          right: window.innerWidth,
          bottom: window.innerHeight,
        }
      : host.getBoundingClientRect()
  const clip = request.boundary?.getBoundingClientRect() ?? frame
  const left = Math.max(frame.left, clip.left, 0) + inset
  const top = Math.max(frame.top, clip.top, 0) + inset
  const right = Math.min(frame.right, clip.right, window.innerWidth) - inset
  const bottom = Math.min(frame.bottom, clip.bottom, window.innerHeight) - inset
  if (right <= left || bottom <= top) {
    close(true)
    return
  }
  panel.style.maxWidth = `${right - left}px`
  panel.style.maxHeight = `${bottom - top}px`
  const width = panel.offsetWidth
  const height = panel.offsetHeight
  const anchorX = state.anchor.x
  const anchorY = state.anchor.y
  const side = request.alongside?.getBoundingClientRect()
  // 优先贴着队列外沿展开，窄窗回退到按钮旁，不覆盖正在操作的更多按钮。
  const beside =
    side && side.left - inset - width >= left
      ? side.left - inset - width
      : undefined
  const x =
    beside ?? (anchorX + width <= right ? anchorX : state.anchor.before - width)
  const y =
    beside !== undefined
      ? state.anchor.above
      : anchorY + height <= bottom
        ? anchorY
        : state.anchor.above - height
  const originX = frame.left + (host === document.body ? 0 : host.clientLeft)
  const originY = frame.top + (host === document.body ? 0 : host.clientTop)
  panel.style.left = `${Math.max(left, Math.min(x, right - width)) - originX}px`
  panel.style.top = `${Math.max(top, Math.min(y, bottom - height)) - originY}px`
  panel.style.setProperty('--context-menu-offset', y < anchorY ? '4px' : '-4px')
  panel.style.visibility = 'visible'
}

// 把焦点移到可按的菜单项，滚动只影响菜单自身。
function focusEntry(entry?: HTMLButtonElement): void {
  const panel = menu.value
  if (!entry || !panel) return
  entry.focus({ preventScroll: true })
  const { offsetTop: top, offsetHeight: height } = entry
  if (top < panel.scrollTop) panel.scrollTop = top
  if (top + height > panel.scrollTop + panel.clientHeight)
    panel.scrollTop = top + height - panel.clientHeight
}

// 同一更多按钮再次点击时收起菜单，新的菜单记录此刻的入口位置。
function open(
  event: MouseEvent | KeyboardEvent,
  request: ContextMenuRequest
): boolean {
  if (!handles(event)) return false
  const fromToggle = event.type === 'click' && !!request.toggleTrigger
  if (fromToggle && request.toggleTrigger === activeToggleTrigger.value) {
    event.preventDefault()
    event.stopPropagation()
    close(true)
    return true
  }
  const sections = request.sections.filter(section => section.length)
  if (!sections.length) return false
  const clip = request.boundary?.getBoundingClientRect()
  const neededHeight =
    sections.reduce((total, section) => total + section.length * 30, 10) +
    (sections.length - 1) * 5
  if (
    request.requireRoom &&
    (!clip || clip.height < neededHeight + 2 * inset || clip.width < 160)
  )
    return false

  const trigger = request.trigger.getBoundingClientRect()
  triggerBounds = trigger
  const pointer =
    event instanceof MouseEvent &&
    (event.type === 'contextmenu' || event.detail !== 0)
  if (fromToggle) {
    state.anchor = {
      x: trigger.right + 4,
      y: trigger.bottom,
      before: trigger.left - 4,
      above: trigger.top,
    }
  } else {
    const x = pointer ? event.clientX : trigger.left + 8
    const y = pointer ? event.clientY : trigger.bottom
    state.anchor = { x, y, before: x, above: y }
  }
  state.host =
    request.trigger.closest<HTMLElement>(
      '[data-context-menu-root], [data-player]'
    ) ?? document.body
  state.request = { ...request, sections }
  state.shown = true
  const current = ++revision
  event.preventDefault()
  event.stopPropagation()
  void nextTick(() => {
    if (current !== revision || !state.shown) return
    align()
    const panel = menu.value
    if (!panel || !state.shown) return
    panel.scrollTop = 0
    const first = panel.querySelector<HTMLButtonElement>(
      'button:not(:disabled)'
    )
    if (first) focusEntry(first)
    else panel.focus({ preventScroll: true })
  })
  return true
}

// 键盘关闭或选择操作后恢复原焦点，虚拟行已卸载时交给列表容器。
function close(restoreFocus = false): void {
  const request = state.request
  if (!state.shown || !request) return
  state.shown = false
  const current = ++revision
  if (!restoreFocus) return
  const trigger = request.trigger
  const target =
    trigger.isConnected && !trigger.matches(':disabled')
      ? trigger
      : request.fallbackFocus?.()
  target?.focus({ preventScroll: true })
  void nextTick(() => {
    if (
      current === revision &&
      (!target?.isConnected || document.activeElement === document.body)
    )
      request.fallbackFocus?.()?.focus({ preventScroll: true })
  })
}

// 离场结束后释放入口引用，重开时保留新菜单。
function release(): void {
  if (state.shown) return
  state.request = null
  state.host = null
  triggerBounds = undefined
}

// 关闭弹层后提交真实业务操作，失败通过应用通知反馈。
async function select(entry: ContextMenuEntry): Promise<void> {
  if (entry.disabled || !state.shown) return
  const previous = state.request
  close(true)
  const current = revision
  try {
    await entry.action()
    await nextTick()
    // 异步删除行后再确认一次焦点，新菜单或用户主动移焦时不抢回焦点。
    if (
      current === revision &&
      previous &&
      !previous.trigger.isConnected &&
      document.activeElement === document.body
    )
      previous.fallbackFocus?.()?.focus({ preventScroll: true })
  } catch {
    notify(`无法${entry.label}，请重试。`, 'error')
  }
}

// 上下方向键和 Home/End 在菜单内导航，Tab 继续原来的焦点顺序。
function keydown(event: KeyboardEvent): void {
  if (event.key === 'Tab') {
    close(true)
    return
  }
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  event.stopPropagation()
  const entries = Array.from(
    menu.value?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ??
      []
  )
  if (!entries.length) return
  const current = entries.findIndex(entry => entry === document.activeElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? entries.length - 1
        : event.key === 'ArrowUp'
          ? current <= 0
            ? entries.length - 1
            : current - 1
          : (current + 1) % entries.length
  focusEntry(entries[next])
}

// 外侧点击或滚动移开入口时收起菜单，忽略打开前发起、稍后才送达的滚动事件。
function closeOutside(event: Event): void {
  if (
    !state.shown ||
    !(event.target instanceof Node) ||
    menu.value?.contains(event.target) ||
    (event.type !== 'scroll' &&
      activeToggleTrigger.value?.contains(event.target))
  )
    return
  if (
    event.type === 'scroll' &&
    triggerBounds &&
    state.request?.trigger.isConnected
  ) {
    const bounds = state.request.trigger.getBoundingClientRect()
    if (bounds.left === triggerBounds.left && bounds.top === triggerBounds.top)
      return
  }
  const focusInMenu = menu.value?.contains(document.activeElement) ?? false
  close(event.type === 'scroll' && focusInMenu)
}

// 虚拟行重新渲染时焦点可能短暂落到页面，Esc 仍只结束当前菜单。
function escape(event: KeyboardEvent): void {
  if (!state.shown || event.key !== 'Escape') return
  event.preventDefault()
  event.stopPropagation()
  close(true)
}
useEventListener(listeningWindow, 'keydown', escape, { capture: true })
useEventListener(listeningWindow, ['pointerdown', 'focusin'], closeOutside)
useEventListener(listeningWindow, 'scroll', closeOutside, {
  capture: true,
  passive: true,
})
useEventListener(listeningWindow, 'blur', () => close())
useEventListener(listeningWindow, 'resize', align)
useResizeObserver(
  [menu, () => (state.shown ? state.request?.boundary : null)],
  align
)

// 父浮层可识别 Teleport 后仍属于自己的操作菜单。
function contains(target: EventTarget | null): boolean {
  return target instanceof Node && !!menu.value?.contains(target)
}

defineExpose({ open, close, handles, contains, activeToggleTrigger })
</script>

<template>
  <Teleport
    v-if="host"
    :to="host"
  >
    <Transition
      name="context-menu"
      @after-leave="release"
    >
      <div
        v-if="shown && request"
        ref="menu"
        class="context-menu player-popover panel-scroll z-[95] flex w-[168px] flex-col overflow-y-auto p-1.5"
        :class="[
          fixed ? 'fixed' : 'absolute',
          {
            'context-menu-calm popover-calm': !props.motion,
            'compact-menu': request.requireRoom,
          },
        ]"
        :data-material="props.glassStyle === 'liquid' ? 'liquid' : undefined"
        :aria-label="request.label"
        role="menu"
        tabindex="-1"
        @keydown="keydown"
        @contextmenu.prevent.stop
      >
        <template
          v-for="(section, index) in request.sections"
          :key="index"
        >
          <div
            v-if="index"
            class="context-separator"
            role="separator"
          />
          <div
            role="group"
            class="flex shrink-0 flex-col"
          >
            <BaseButton
              v-for="entry in section"
              :key="entry.id"
              :role="
                entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'
              "
              :aria-checked="entry.checked"
              :disabled="entry.disabled"
              :icon="entry.iconName"
              :data-action="entry.id"
              :data-danger="entry.danger || undefined"
              class="context-menu-item popover-row shrink-0"
              :data-favorite="entry.favorite || undefined"
              tabindex="-1"
              @click="select(entry)"
            >
              <svg
                v-if="entry.icon"
                class="size-3.5 shrink-0 opacity-75"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="entry.icon" />
              </svg>
              <span class="min-w-0 flex-1 wrap-anywhere">{{
                entry.label
              }}</span>
              <Icon
                v-if="entry.checked"
                :icon="uiIcons.check"
                class="size-3.5 shrink-0"
                aria-hidden="true"
              />
            </BaseButton>
          </div>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>

<style scoped>
.context-menu {
  visibility: hidden;
}
.context-separator {
  margin: 4px 9px;
  height: 1px;
  flex: none;
  background: var(--popover-rule);
}
/* 悬浮窗仍用可容纳的紧凑尺寸，与打开前的空间判断保持一致。 */
.compact-menu {
  width: 148px;
  padding: 4px;
  border-radius: 12px;
}
.compact-menu .context-separator {
  margin-block: 2px;
}
.compact-menu .context-menu-item {
  min-height: 30px;
  padding: 5px 8px;
  gap: 8px;
  font-size: 12px;
  border-radius: 8px;
}
.context-menu-item :deep(svg:first-child) {
  width: 16px;
  height: 16px;
  color: rgb(255 255 255 / 74%);
  flex: none;
}
.context-menu-item[data-favorite] :deep(svg:first-child) {
  color: #ff6493;
}
.context-menu-item[data-favorite] :deep(svg:first-child path),
.context-menu-item[data-action='play'] :deep(svg:first-child path) {
  fill: currentColor;
}
.context-menu-item[data-danger] :deep(svg:first-child) {
  color: inherit;
}
.context-menu-item:disabled {
  cursor: default;
  opacity: 0.45;
}
.player-popover .context-menu-item[data-danger='true'] {
  color: #ffc0c3;
}
.context-menu-item:enabled[data-danger='true']:is(:hover, :focus-visible) {
  background: rgb(252 113 133 / 15%);
}
.context-menu-item:focus-visible {
  outline: 1px solid rgb(255 255 255 / 48%);
  outline-offset: -1px;
}
.context-menu-enter-active,
.context-menu-leave-active {
  transition:
    opacity 160ms ease,
    transform 160ms ease;
}
.context-menu-leave-active {
  pointer-events: none;
}
.context-menu-enter-from,
.context-menu-leave-to {
  opacity: 0;
  transform: translateY(var(--context-menu-offset, -4px));
}
.context-menu-calm:is(.context-menu-enter-active, .context-menu-leave-active),
.context-menu-calm .context-menu-item {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .context-menu-enter-active,
  .context-menu-leave-active,
  .context-menu-item {
    transition: none;
  }
}
</style>
