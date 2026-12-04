import { computed, reactive, shallowRef } from 'vue'

export const notification = reactive({
  message: '',
  type: 'info' as 'info' | 'error',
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

// 统一展示操作反馈，新的通知替换上一条并在四秒后自动收起。
export function notify(message: string, type: 'info' | 'error' = 'info'): void {
  clearTimeout(timeout)
  notification.message = message
  notification.type = type
  timeout = setTimeout(() => {
    notification.message = ''
  }, 4000)
}
