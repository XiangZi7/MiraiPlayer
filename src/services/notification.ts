import { computed, reactive, shallowRef } from 'vue'

type NotificationLink = {
  label: string
  href: string
  open: () => void
}

export const notification = reactive({
  // 可见文案与无障碍播报共用纯文本，不解析消息中的链接或标记。
  message: '',
  // 按操作结果选择提示颜色。
  type: 'info' as 'info' | 'error',
  // 仅在本次操作提供明确去向时展示独立链接。
  link: undefined as NotificationLink | undefined,
})
let timeout: ReturnType<typeof setTimeout>
// 保存原生弹窗的打开顺序，通知和播报一起进入最上层弹窗。
const dialogs = shallowRef<HTMLDialogElement[]>([])
export const notificationDialog = computed(
  () => dialogs.value[dialogs.value.length - 1]
)

// 弹窗实际进入或退出浏览器顶层时更新通知宿主。
export function trackNotificationDialog(
  dialog: HTMLDialogElement,
  open: boolean
): void {
  const remaining = dialogs.value.filter(item => item !== dialog)
  dialogs.value = open ? [...remaining, dialog] : remaining
}

// 点击链接或到达显示时限时，一起释放消息和本次操作的回调。
export function dismissNotification(): void {
  clearTimeout(timeout)
  notification.message = ''
  notification.link = undefined
}

// 鼠标或键盘正在操作通知时暂停，离开后重新留出四秒阅读时间。
export function setNotificationPaused(paused: boolean): void {
  clearTimeout(timeout)
  if (!paused && notification.message)
    timeout = setTimeout(dismissNotification, 4000)
}

// 统一展示操作反馈，新通知始终替换旧链接并重置自动收起计时。
export function notify(
  message: string,
  type: 'info' | 'error' = 'info',
  link?: NotificationLink
): void {
  notification.message = message
  notification.type = type
  notification.link = link
  setNotificationPaused(false)
}
