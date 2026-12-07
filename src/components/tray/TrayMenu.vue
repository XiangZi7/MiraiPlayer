<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  useTemplateRef,
  watch,
} from 'vue'
import {
  onClickOutside,
  useEventListener,
  usePreferredReducedMotion,
  useResizeObserver,
} from '@vueuse/core'
import TrayMenuItem from '@/components/tray/TrayMenuItem.vue'
import TrayNowPlaying from '@/components/tray/TrayNowPlaying.vue'
import type { SourceSnapshot } from '@/types/prototype'
import {
  nextTrayFocus,
  trayDesktopEntries,
  trayMainEntry,
  trayUtilityEntries,
  type TrayAction,
  type TrayMenuAction,
  type TrayPlaybackAction,
} from '@/types/tray'

const props = defineProps<{
  snapshot: SourceSnapshot | null
  glassStyle: string
  nativeBackdrop: boolean
  motion: boolean
  miniEnabled: boolean
  busy: TrayAction | null
  volume: number | null
  cycle: number
  opened: boolean
}>()
const emit = defineEmits<{
  action: [action: TrayMenuAction]
  playback: [action: TrayPlaybackAction]
  volume: [value: number]
  dismiss: []
  resize: [height: number]
}>()
const surface = useTemplateRef<HTMLElement>('surface')
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')
const reducedMotion = usePreferredReducedMotion()
const liquid = computed(() => props.glassStyle === 'liquid')
const animate = computed(() => props.motion && reducedMotion.value !== 'reduce')
let disposed = false
let entrance: Animation | undefined

// 测量完整内容而非被小屏幕限制后的视口，高 DPI/换屏后仍能恢复完整菜单。
function reportSize(): void {
  const frame = surface.value
  const viewport = scrollArea.value
  if (disposed || !frame || !viewport) return
  const last = viewport.lastElementChild
  const viewportStyle = getComputedStyle(viewport)
  const frameStyle = getComputedStyle(frame)
  const borderHeight =
    parseFloat(frameStyle.borderTopWidth) +
    parseFloat(frameStyle.borderBottomWidth)
  const naturalHeight = last
    ? last.getBoundingClientRect().bottom -
      viewport.getBoundingClientRect().top +
      viewport.scrollTop +
      parseFloat(viewportStyle.paddingBottom) +
      parseFloat(getComputedStyle(last).marginBottom)
    : viewport.scrollHeight
  // 滚动区的尺寸不含外壳边线，高 DPI 下按完整的菜单外沿向上取整。
  emit(
    'resize',
    Math.ceil(Math.max(naturalHeight, viewport.scrollHeight) + borderHeight)
  )
}
useResizeObserver(surface, reportSize, { box: 'border-box' })
useEventListener(window, 'resize', reportSize)
onClickOutside(surface, () => emit('dismiss'))

// 方向键跳过禁用的菜单项，音量滑杆保留自己的方向键和 Home/End 行为。
function keydown(event: KeyboardEvent): void {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Tab'].includes(event.key))
    return
  if (event.key !== 'Tab' && event.target instanceof HTMLInputElement) return
  const selector =
    event.key === 'Tab'
      ? 'button:not(:disabled), input:not(:disabled)'
      : '[role="menuitem"]:not(:disabled)'
  const buttons = Array.from(
    surface.value?.querySelectorAll<HTMLElement>(selector) ?? []
  )
  if (!buttons.length) return
  event.preventDefault()
  event.stopPropagation()
  const index = buttons.indexOf(document.activeElement as HTMLElement)
  const button =
    buttons[nextTrayFocus(event.key, index, buttons.length, event.shiftKey)]
  button?.focus({ preventScroll: true })
  button?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}
useEventListener(surface, 'keydown', keydown)
// 缓存窗口每次打开时重置滚动和焦点，并取消上一次入场动画。
watch(
  () => props.cycle,
  async () => {
    await nextTick()
    const frame = surface.value
    const viewport = scrollArea.value
    if (disposed || !frame || !viewport || !props.opened) return
    viewport.scrollTop = 0
    frame
      .querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)')
      ?.focus({ preventScroll: true })
    entrance?.cancel()
    if (animate.value)
      entrance = frame.animate(
        // 贴合原生磨砂层时仅淡入，防止位移露出背后的独立圆角。
        props.nativeBackdrop
          ? [{ opacity: 0.84 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: 'translateY(4px)' },
              { opacity: 1, transform: 'translateY(0)' },
            ],
        { duration: 160, easing: 'cubic-bezier(.2,.8,.2,1)' }
      )
  }
)
watch(animate, enabled => {
  if (!enabled) entrance?.cancel()
})
watch(
  () => props.opened,
  opened => {
    if (!opened) entrance?.cancel()
  }
)
let previousFocus: HTMLButtonElement | null = null
watch(
  () => props.busy,
  async busy => {
    const element = surface.value
    if (busy !== null) {
      const active = document.activeElement
      if (active instanceof HTMLButtonElement && element?.contains(active))
        previousFocus = active
      return
    }
    await nextTick()
    if (
      disposed ||
      !props.opened ||
      !element ||
      element.contains(document.activeElement)
    )
      return
    const button =
      previousFocus && !previousFocus.disabled
        ? previousFocus
        : element.querySelector<HTMLButtonElement>(
            '[role="menuitem"]:not(:disabled)'
          )
    button?.focus({ preventScroll: true })
  }
)
onMounted(async () => {
  await document.fonts.ready
  await nextTick()
  reportSize()
})
onUnmounted(() => {
  disposed = true
  entrance?.cancel()
})
</script>

<template>
  <section
    ref="surface"
    class="tray-menu"
    :data-material="liquid ? 'liquid' : 'frosted'"
    :data-native-backdrop="nativeBackdrop || undefined"
    :data-tray-motion="animate && opened ? 'on' : 'off'"
    :style="{ '--tray-glow': snapshot?.track.glow || 'rgba(140,160,255,.35)' }"
    aria-label="MiraiPlayer 托盘快捷菜单"
  >
    <!-- 菜单内容独立滚动，外壳的玻璃底色和高光覆盖整个圆角。 -->
    <div
      ref="scrollArea"
      class="tray-menu-scroll panel-scroll"
    >
      <TrayNowPlaying
        :snapshot="snapshot"
        :busy="busy"
        :volume="volume"
        @playback="emit('playback', $event)"
        @volume="emit('volume', $event)"
      />
      <div class="tray-menu-divider" />
      <div
        role="menu"
        aria-label="播放器和桌面组件"
      >
        <TrayMenuItem
          :entry="trayMainEntry"
          :pending="busy !== null"
          :loading="busy === 'main'"
          @select="emit('action', $event)"
        />
        <div
          role="separator"
          class="tray-menu-divider"
        />
        <TrayMenuItem
          v-for="entry in trayDesktopEntries"
          :key="entry.id"
          :entry="entry"
          :disabled="entry.id === 'mini' && !miniEnabled"
          :pending="busy !== null"
          :loading="busy === entry.id"
          @select="emit('action', $event)"
        />
        <div
          role="separator"
          class="tray-menu-divider"
        />
        <TrayMenuItem
          v-for="entry in trayUtilityEntries"
          :key="entry.id"
          :entry="entry"
          :pending="busy !== null"
          :loading="busy === entry.id"
          @select="emit('action', $event)"
        />
      </div>
    </div>
  </section>
</template>

<style scoped>
.tray-menu {
  --tray-glass-opacity: 95%;
  position: relative;
  display: flex;
  flex-direction: column;
  isolation: isolate;
  /* 与托盘原生窗口的 CONTENT_WIDTH 和 CORNER_RADIUS 保持一致。 */
  width: 208px;
  max-width: 100%;
  max-height: calc(100dvh - 2 * var(--tray-inset));
  overflow: clip;
  border: 1px solid rgb(255 255 255 / 0.18);
  border-radius: 12px;
  background:
    radial-gradient(ellipse at 18% 0%, rgb(215 229 250 / 15%), transparent 68%),
    rgb(21 24 33 / var(--tray-glass-opacity));
  color: #fff;
  backdrop-filter: blur(30px) saturate(0.9);
  box-shadow:
    0 4px 12px rgb(0 0 0 / 28%),
    inset 0 1px 0 rgb(255 255 255 / 8%);
}
.tray-menu-scroll {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 6px;
}
.tray-menu::before {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background:
    linear-gradient(160deg, rgb(255 255 255 / 8%), transparent 65%),
    radial-gradient(170px 125px at 78% 0, var(--tray-glow), transparent 94%);
  content: '';
  opacity: 0;
  pointer-events: none;
  transition: opacity 180ms ease;
}
.tray-menu[data-material='liquid'] {
  --tray-glass-opacity: 91%;
  border-color: rgb(255 255 255 / 28%);
  backdrop-filter: blur(26px) saturate(1.3);
  box-shadow:
    0 4px 12px rgb(0 0 0 / 28%),
    inset 0 1px 0 rgb(255 255 255 / 23%);
}
.tray-menu[data-native-backdrop='true'] {
  --tray-glass-opacity: 69%;
}
.tray-menu[data-native-backdrop='true'][data-material='liquid'] {
  --tray-glass-opacity: 63%;
}
.tray-menu[data-material='liquid']::before {
  opacity: 0.55;
}
.tray-menu[data-tray-motion='off']::before {
  transition: none;
}
.tray-menu-divider {
  height: 1px;
  margin: 4px 6px;
  background: rgb(255 255 255 / 12%);
}
</style>
