<script setup lang="ts">
import { useTemplateRef, watch } from 'vue'
import {
  dismissNotification,
  notification,
  notificationDialog,
  setNotificationPaused,
} from '@/services/notification'

const host = useTemplateRef<HTMLElement>('host')
const supportsPopover = typeof HTMLElement.prototype.showPopover === 'function'

// 鼠标和键盘都离开后才恢复计时，连续入队替换链接时重新核对停留状态。
function syncTimeout(): void {
  if (notification.link)
    setNotificationPaused(!!host.value?.matches(':hover, :focus-within'))
}
watch(() => notification.link, syncTimeout, { flush: 'post' })

// 普通点击和键盘激活走应用导航，带修饰键的操作保留原生链接行为。
function followLink(event: MouseEvent): void {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey
  )
    return
  event.preventDefault()
  const link = notification.link
  if (!link) return
  dismissNotification()
  link.open()
}

// 通知随弹窗层级移动，检查 DOM 已挂载后再放到浏览器顶层。
watch(
  [host, notificationDialog, () => notification.message],
  ([element, dialog, message], [, previousDialog]) => {
    if (!supportsPopover || !element?.isConnected || !message) return
    if (dialog !== previousDialog && element.matches(':popover-open'))
      element.hidePopover()
    if (!element.matches(':popover-open')) element.showPopover()
  },
  { flush: 'post' }
)

// 等退出动画结束才移除顶层节点，期间忽略已换成下一条通知的旧回调。
function hideToast(): void {
  const element = host.value
  if (
    !notification.message &&
    supportsPopover &&
    element?.matches(':popover-open')
  )
    element.hidePopover()
}
</script>

<template>
  <Teleport
    :to="notificationDialog ?? 'body'"
    :disabled="!notificationDialog"
  >
    <div
      class="sr-only"
      role="status"
      aria-atomic="true"
    >
      {{ notification.message }} {{ notification.link?.label }}
    </div>
    <div
      ref="host"
      class="notification-host pointer-events-none absolute inset-x-4 top-[104px] z-[140] flex justify-center"
      :popover="supportsPopover ? 'manual' : undefined"
      :data-in-dialog="notificationDialog ? '' : undefined"
      :aria-hidden="notification.link ? undefined : true"
      @mouseenter="syncTimeout"
      @mouseleave="syncTimeout"
      @focusin="syncTimeout"
      @focusout="syncTimeout"
    >
      <Transition
        name="toast"
        @after-leave="hideToast"
      >
        <div
          v-if="notification.message"
          class="notification-toast flex max-w-[420px] min-w-0 items-start gap-2.5 rounded-2xl border px-4 py-2.5 text-[13px] leading-5 font-semibold [overflow-wrap:anywhere] text-white"
          :class="{ 'pointer-events-auto': notification.link }"
        >
          <span
            :class="
              notification.type === 'error' ? 'bg-red-400' : 'bg-emerald-300'
            "
            class="mt-[7px] size-1.5 shrink-0 rounded-full"
          />
          <span class="min-w-0">
            <span aria-hidden="true">{{ notification.message }}</span>
            <a
              v-if="notification.link"
              class="notification-link ml-1 inline-block rounded-sm whitespace-nowrap text-emerald-200 underline underline-offset-3 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              :href="notification.link.href"
              @click="followLink"
              >{{ notification.link.label }}</a
            >
          </span>
        </div>
      </Transition>
    </div>
  </Teleport>
</template>

<style scoped>
.notification-host[data-in-dialog]:not([popover]) {
  top: 12px;
}
.notification-host[popover] {
  position: fixed;
  inset: 104px 16px auto;
  width: auto;
  margin: 0;
  padding: 0;
  overflow: visible;
  border: 0;
  background: transparent;
}
.notification-host[popover]:not(:popover-open) {
  display: none;
}
.notification-host::backdrop {
  pointer-events: none;
  background: transparent;
}
.notification-toast {
  background: rgb(26 27 37 / 88%);
  border-color: rgb(255 255 255 / 18%);
  backdrop-filter: blur(18px) saturate(1.08);
  box-shadow: 0 10px 28px rgb(0 0 0 / 30%);
}

.liquid-win .notification-toast {
  background:
    linear-gradient(160deg, rgb(255 255 255 / 18%), rgb(255 255 255 / 4%) 65%),
    rgb(22 24 34 / 86%);
  border-color: rgb(255 255 255 / 36%);
  backdrop-filter: blur(22px) saturate(1.3);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 34%),
    0 12px 30px rgb(0 0 0 / 34%);
}

.toast-enter-active,
.toast-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}
.toast-leave-active {
  pointer-events: none;
}
.notification-link {
  transition: color 150ms ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.calm .notification-link,
.calm .toast-enter-active,
.calm .toast-leave-active {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .notification-link,
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
