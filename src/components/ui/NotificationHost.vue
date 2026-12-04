<script setup lang="ts">
import { useTemplateRef, watch } from 'vue'
import { notification, notificationDialog } from '@/services/notification'

const host = useTemplateRef<HTMLElement>('host')
const supportsPopover = typeof HTMLElement.prototype.showPopover === 'function'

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
      {{ notification.message }}
    </div>
    <div
      ref="host"
      class="notification-host pointer-events-none absolute inset-x-4 top-[104px] z-[140] flex justify-center"
      :popover="supportsPopover ? 'manual' : undefined"
      :data-in-dialog="notificationDialog ? '' : undefined"
      aria-hidden="true"
    >
      <Transition
        name="toast"
        @after-leave="hideToast"
      >
        <div
          v-if="notification.message"
          class="notification-toast flex max-w-[420px] min-w-0 items-start gap-2.5 rounded-2xl border px-4 py-2.5 text-[13px] leading-5 font-semibold [overflow-wrap:anywhere] text-white"
        >
          <span
            :class="
              notification.type === 'error' ? 'bg-red-400' : 'bg-emerald-300'
            "
            class="mt-[7px] size-1.5 shrink-0 rounded-full"
          />
          <span>{{ notification.message }}</span>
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

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

.calm .toast-enter-active,
.calm .toast-leave-active {
  transition: none;
}

@media (prefers-reduced-motion: reduce) {
  .toast-enter-active,
  .toast-leave-active {
    transition: none;
  }
}
</style>
