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
      <div
        class="tray-menu-divider"
        aria-hidden="true"
      />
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
  --tray-glass-opacity: 96%;
  --tray-accent: #c6ddff;
  --tray-hover: rgb(255 255 255 / 9%);
  --tray-rule: rgb(255 255 255 / 10%);
  --tray-button: #f4f6ff;
  position: relative;
  display: flex;
  flex-direction: column;
  isolation: isolate;
  /* 与原生托盘 CONTENT_WIDTH、CORNER_RADIUS 和阴影穿透区一致。 */
  width: 248px;
  max-width: 100%;
  max-height: calc(100dvh - 2 * var(--tray-inset));
  overflow: clip;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 18px;
  background:
    linear-gradient(145deg, #ffffff08, transparent 52%),
    rgb(18 19 28 / var(--tray-glass-opacity));
  color: white;
  backdrop-filter: blur(28px) saturate(1.12);
  box-shadow:
    0 6px 16px -4px rgb(0 0 0 / 36%),
    0 1px 4px #0002,
    inset 0 1px #ffffff0e;
}
.tray-menu-scroll {
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 8px 4px 8px 9px;
  scroll-padding-block: 8px;
}
.tray-menu::before {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  background:
    radial-gradient(
      ellipse 180px 120px at 12% 0%,
      var(--tray-glow),
      transparent
    ),
    linear-gradient(155deg, #e3f3ff19, transparent 45%);
  content: '';
  opacity: 0.32;
  pointer-events: none;
  transition: opacity 180ms ease;
}
.tray-menu[data-material='liquid'] {
  --tray-glass-opacity: 92%;
  --tray-hover: rgb(213 241 255 / 13%);
  --tray-accent: #bcefff;
  --tray-rule: rgb(226 247 255 / 14%);
  --tray-button: linear-gradient(160deg, white, #c9e3ef);
  border-color: rgb(233 247 255 / 36%);
  background:
    linear-gradient(145deg, #ebf9ff16, transparent 40%, #a1dfff08),
    rgb(13 23 34 / var(--tray-glass-opacity));
  backdrop-filter: blur(22px) saturate(1.65);
  box-shadow:
    0 7px 17px -5px #0006,
    0 1px 4px #0002,
    inset 0 1px #ffffff52,
    inset 0 0 0 1px #ffffff0a;
}
.tray-menu[data-native-backdrop='true'] {
  --tray-glass-opacity: 84%;
}
.tray-menu[data-native-backdrop='true'][data-material='liquid'] {
  --tray-glass-opacity: 76%;
}
/* 在原生磨砂层边缘渐变收暗，保留圆角外透明度，不给阴影画布铺底。 */
.tray-menu[data-native-backdrop='true']::after {
  content: '';
  position: absolute;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  box-shadow: inset 0 0 18px 9px rgb(12 15 23 / 34%);
  pointer-events: none;
}
.tray-menu[data-material='liquid']::before {
  opacity: 0.64;
}
.tray-menu[data-tray-motion='off']::before {
  transition: none;
}
.tray-menu-divider {
  height: 1px;
  margin: 5px 9px;
  background: var(--tray-rule);
}
</style>
