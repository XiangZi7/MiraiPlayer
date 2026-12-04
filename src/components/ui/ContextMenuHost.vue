<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { usePlayer } from '@/composables/usePlayer'
import {
  closeContextMenu,
  contextMenuState,
  type ContextMenuItem,
} from '@/services/context-menu'

const { state } = usePlayer()
const panel = useTemplateRef<HTMLElement>('panel')
const subPanel = useTemplateRef<HTMLElement>('subPanel')
const pos = ref({ left: 0, top: 0, origin: 'left top' })
const subPos = ref({ left: 0, top: 0 })
const shown = ref(false)
const active = ref(-1)
const subActive = ref(-1)
const openSub = ref(-1)
let subTimer: ReturnType<typeof setTimeout> | undefined

const motionOn = computed(() => state.settings.motion)
// 面板经 Teleport 到 body，脱离了 .liquid-win 子树，打开时读窗口根的材质类决定液态样式。
const isLiquid = ref(false)
const flat = computed(() =>
  contextMenuState.items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => !item.separator && !item.disabled)
)

// 按实测尺寸把主菜单钳制进窗口：右/下溢出时翻转，动画原点随翻转方向走。
function place(): void {
  const el = panel.value
  if (!el) return
  const inset = 8
  const w = el.offsetWidth
  const h = el.offsetHeight
  let left = contextMenuState.x
  let top = contextMenuState.y
  let ox = 'left'
  let oy = 'top'
  if (left + w > innerWidth - inset) {
    left = Math.max(inset, contextMenuState.x - w)
    ox = 'right'
  }
  if (top + h > innerHeight - inset) {
    top = Math.max(inset, contextMenuState.y - h)
    oy = 'bottom'
  }
  pos.value = { left, top, origin: `${ox} ${oy}` }
}

// 子菜单贴父项右侧展开，右侧放不下时翻到左侧，与父项顶部对齐。
function placeSub(itemEl: HTMLElement): void {
  const sub = subPanel.value
  if (!sub) return
  const rect = itemEl.getBoundingClientRect()
  const inset = 8
  let left = rect.right - 4
  if (left + sub.offsetWidth > innerWidth - inset)
    left = Math.max(inset, rect.left - sub.offsetWidth + 4)
  let top = rect.top - 6
  if (top + sub.offsetHeight > innerHeight - inset)
    top = Math.max(inset, innerHeight - inset - sub.offsetHeight)
  subPos.value = { left, top }
}

// 悬停 120ms 后展开子菜单，避免鼠标斜穿时闪烁；无子菜单的项顺手收起已开子菜单。
function hoverItem(index: number, event: MouseEvent): void {
  active.value = index
  const item = contextMenuState.items[index]
  if (subTimer) clearTimeout(subTimer)
  if (item?.children?.length) {
    const el = event.currentTarget as HTMLElement
    subTimer = setTimeout(() => {
      openSub.value = index
      subActive.value = -1
      void nextTick(() => placeSub(el))
    }, 120)
  } else if (openSub.value >= 0) {
    subTimer = setTimeout(() => {
      openSub.value = -1
    }, 120)
  }
}

// 执行菜单项：先关菜单再跑动作，动作失败不让菜单残留。
function run(item: ContextMenuItem): void {
  if (item.disabled || item.separator || item.children?.length) return
  closeContextMenu()
  void item.action?.()
}

// 键盘导航：上下移动、回车执行、右展开子菜单、左收起、 Esc 关闭。
function onKeydown(event: KeyboardEvent): void {
  const list =
    openSub.value >= 0
      ? (contextMenuState.items[openSub.value]?.children ?? [])
          .map((item, index) => ({ item, index }))
          .filter(({ item }) => !item.separator && !item.disabled)
      : flat.value
  const current = openSub.value >= 0 ? subActive.value : active.value
  const setCurrent = (value: number) => {
    if (openSub.value >= 0) subActive.value = value
    else active.value = value
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    closeContextMenu()
  } else if (event.key === 'ArrowDown') {
    event.preventDefault()
    setCurrent(list.length ? (current + 1) % list.length : -1)
  } else if (event.key === 'ArrowUp') {
    event.preventDefault()
    setCurrent(list.length ? (current - 1 + list.length) % list.length : -1)
  } else if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    const entry = list.find(({ index }) => index === current) ?? list[0]
    if (entry) run(entry.item)
  } else if (event.key === 'ArrowRight' && openSub.value < 0) {
    const item = contextMenuState.items[active.value]
    if (item?.children?.length) {
      openSub.value = active.value
      subActive.value = 0
    }
  } else if (event.key === 'ArrowLeft' && openSub.value >= 0) {
    openSub.value = -1
    subActive.value = -1
  }
}

// 打开时重置高亮与子菜单，定位后抢焦点供键盘导航，入场动画下一帧触发。
watch(
  () => contextMenuState.serial,
  async () => {
    if (!contextMenuState.open) return
    isLiquid.value = !!document
      .querySelector('[data-player]')
      ?.classList.contains('liquid-win')
    active.value = flat.value[0]?.index ?? -1
    openSub.value = -1
    subActive.value = -1
    shown.value = false
    await nextTick()
    place()
    panel.value?.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      shown.value = true
    })
  }
)
watch(
  () => contextMenuState.open,
  open => {
    if (!open) shown.value = false
  }
)

// 菜单外点击/滚动/窗口变化即关闭；菜单内部的滚动不触发关闭。
useEventListener(
  window,
  'pointerdown',
  event => {
    if (!contextMenuState.open) return
    const target = event.target as Node
    if (!panel.value?.contains(target) && !subPanel.value?.contains(target))
      closeContextMenu()
  },
  { capture: true }
)
useEventListener(
  window,
  'wheel',
  event => {
    if (!contextMenuState.open) return
    const target = event.target as Node
    if (!panel.value?.contains(target) && !subPanel.value?.contains(target))
      closeContextMenu()
  },
  { capture: true, passive: true }
)
useEventListener(window, 'resize', () => {
  if (contextMenuState.open) closeContextMenu()
})
useEventListener(window, 'blur', () => {
  if (contextMenuState.open) closeContextMenu()
})
</script>

<template>
  <Teleport to="body">
    <div
      v-if="contextMenuState.open"
      ref="panel"
      class="ctx-panel"
      :class="{
        'ctx-in': shown,
        'ctx-calm': !motionOn,
        'ctx-liquid': isLiquid,
      }"
      :style="{
        left: pos.left + 'px',
        top: pos.top + 'px',
        transformOrigin: pos.origin,
      }"
      role="menu"
      tabindex="-1"
      @keydown="onKeydown"
      @contextmenu.prevent
    >
      <template
        v-for="(item, index) in contextMenuState.items"
        :key="index"
      >
        <div
          v-if="item.separator"
          class="ctx-sep"
          role="separator"
        />
        <button
          v-else
          type="button"
          class="ctx-item"
          :class="{
            'ctx-on': active === index,
            'ctx-danger': item.danger,
            'ctx-disabled': item.disabled,
          }"
          role="menuitem"
          :disabled="item.disabled"
          @mouseenter="hoverItem(index, $event)"
          @click="run(item)"
        >
          <svg
            v-if="item.checked"
            class="ctx-check"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M4.5 12.5l5 5L19.5 7" />
          </svg>
          <!-- eslint-disable-next-line vue/no-v-html -- 图标标记全部来自应用内静态定义 -->
          <svg
            v-else-if="item.icon"
            class="ctx-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            v-html="item.icon"
          />
          <span
            v-else
            class="ctx-icon"
          />
          <span class="ctx-label">{{ item.label }}</span>
          <span
            v-if="item.shortcut"
            class="ctx-shortcut"
            >{{ item.shortcut }}</span
          >
          <svg
            v-if="item.children?.length"
            class="ctx-arrow"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </template>
      <div
        v-if="openSub >= 0 && contextMenuState.items[openSub]?.children?.length"
        ref="subPanel"
        class="ctx-panel ctx-sub"
        :class="{ 'ctx-calm': !motionOn, 'ctx-liquid': isLiquid }"
        :style="{ left: subPos.left + 'px', top: subPos.top + 'px' }"
        role="menu"
      >
        <template
          v-for="(item, index) in contextMenuState.items[openSub]!.children"
          :key="index"
        >
          <div
            v-if="item.separator"
            class="ctx-sep"
            role="separator"
          />
          <button
            v-else
            type="button"
            class="ctx-item"
            :class="{
              'ctx-on': subActive === index,
              'ctx-danger': item.danger,
              'ctx-disabled': item.disabled,
            }"
            role="menuitem"
            :disabled="item.disabled"
            @mouseenter="subActive = index"
            @click="run(item)"
          >
            <svg
              v-if="item.checked"
              class="ctx-check"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2.4"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M4.5 12.5l5 5L19.5 7" />
            </svg>
            <!-- eslint-disable-next-line vue/no-v-html -- 图标标记全部来自应用内静态定义 -->
            <svg
              v-else-if="item.icon"
              class="ctx-icon"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
              stroke-linecap="round"
              stroke-linejoin="round"
              v-html="item.icon"
            />
            <span
              v-else
              class="ctx-icon"
            />
            <span class="ctx-label">{{ item.label }}</span>
            <span
              v-if="item.shortcut"
              class="ctx-shortcut"
              >{{ item.shortcut }}</span
            >
          </button>
        </template>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 右键菜单面板：沿用账号菜单的暗玻璃语言（同底色/模糊/边框/阴影），圆角略收更像系统菜单。 */
.ctx-panel {
  position: fixed;
  z-index: 200;
  min-width: 224px;
  max-width: 300px;
  padding: 6px;
  border: 1px solid #ffffff35;
  border-radius: 14px;
  background: rgb(25 25 34 / 89%);
  backdrop-filter: blur(18px);
  box-shadow: 0 12px 32px rgb(0 0 0 / 38%);
  color: #fff;
  outline: none;
  opacity: 0;
  transform: scale(0.96) translateY(-2px);
  transition:
    opacity 160ms ease,
    transform 160ms ease;
}
.ctx-panel.ctx-in {
  opacity: 1;
  transform: none;
}
.ctx-panel.ctx-calm {
  transition: none;
  opacity: 1;
  transform: none;
}
.ctx-panel.ctx-liquid {
  background: linear-gradient(150deg, rgb(60 60 70 / 79%), rgb(20 22 31 / 82%));
  border-color: #ffffff65;
  backdrop-filter: blur(16px) saturate(1.45);
  box-shadow:
    inset 0 1px 1px #ffffff78,
    0 12px 32px #0006;
}
/* 子菜单共用面板底色，定位独立计算，不再叠一层入场缩放。 */
.ctx-sub {
  opacity: 1;
  transform: none;
}
.ctx-item {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-height: 34px;
  padding: 0 10px;
  border: none;
  border-radius: 9px;
  background: transparent;
  color: inherit;
  font-size: 13px;
  font-weight: 550;
  text-align: left;
  cursor: pointer;
}
.ctx-item.ctx-on {
  background: rgb(255 255 255 / 10%);
}
.ctx-item.ctx-danger {
  color: #ff8a7a;
}
.ctx-item.ctx-disabled {
  opacity: 0.42;
  cursor: default;
}
.ctx-icon,
.ctx-check {
  width: 16px;
  height: 16px;
  flex: none;
  opacity: 0.88;
}
.ctx-check {
  opacity: 1;
}
.ctx-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ctx-shortcut {
  flex: none;
  font-size: 11.5px;
  font-weight: 600;
  opacity: 0.45;
}
.ctx-arrow {
  width: 13px;
  height: 13px;
  flex: none;
  opacity: 0.55;
}
.ctx-sep {
  height: 1px;
  margin: 5px 10px;
  background: rgb(255 255 255 / 14%);
}
@media (prefers-reduced-motion: reduce) {
  .ctx-panel {
    transition: none;
  }
}
</style>
