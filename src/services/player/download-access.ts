import { onScopeDispose, reactive } from 'vue'
import { useEventListener } from '@vueuse/core'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'

// 各窗口只保留原生端确认的显示状态，口令和设备授权不进入偏好或窗口快照。
export const downloadAccess = reactive({
  /** 当前设备的下载授权已通过服务端核验。 */
  allowed: false,
  /** 已完成首次查询，未确认时默认隐藏所有入口。 */
  ready: false,
  /** 设置窗正在验证口令或撤销当前设备授权。 */
  busy: false,
})
let revision = 0
let pending: Promise<boolean> | undefined

// 锁定或重新验证时作废旧查询，避免延迟返回的授权重新打开入口。
function invalidate(): void {
  revision++
  pending = undefined
}

// 恢复窗口或进入下载页时，合并同一窗口同时发起的检查。离线和旧后端均不放行。
export async function checkDownloadAccess(): Promise<boolean> {
  if (!isTauri()) return false
  if (downloadAccess.busy) return false
  if (pending) return pending
  const current = revision
  pending = invoke<boolean>('download_access_status')
    .catch(() => false)
    .then(allowed => {
      if (current === revision) {
        downloadAccess.allowed = allowed === true
        downloadAccess.ready = true
        pending = undefined
      }
      return downloadAccess.allowed
    })
  return pending
}

// 主播放器和设置窗各订阅一次，解锁事件只能触发原生复核，不能直接授予权限。
export function useDownloadAccess(): void {
  if (!isTauri() || !['main', 'settings'].includes(getCurrentWindow().label)) {
    downloadAccess.ready = true
    return
  }
  let disposed = false
  let unsubscribe: UnlistenFn | undefined
  void listen<boolean>('download-access-changed', event => {
    invalidate()
    if (event.payload === true) void checkDownloadAccess()
    else {
      downloadAccess.allowed = false
      downloadAccess.ready = true
    }
  })
    .then(stop => {
      if (disposed) stop()
      else unsubscribe = stop
    })
    .catch(() => undefined)
    .finally(() => {
      if (!disposed) void checkDownloadAccess()
    })
  useEventListener(window, 'focus', () => void checkDownloadAccess())
  // 热重载或窗口卸载时释放监听和旧查询。
  onScopeDispose(() => {
    disposed = true
    invalidate()
    unsubscribe?.()
  })
}

// 设置窗直接调用原生命令，操作失败时保持关闭，不把输入转发给其他窗口。
async function updateAccess(passphrase?: string): Promise<void> {
  if (downloadAccess.busy || !isTauri()) throw new Error('当前无法更改授权。')
  invalidate()
  downloadAccess.busy = true
  try {
    if (passphrase === undefined) await invoke('lock_downloads')
    else await invoke('unlock_downloads', { passphrase })
    downloadAccess.allowed = passphrase !== undefined
  } catch (error) {
    downloadAccess.allowed = false
    throw new Error(typeof error === 'string' ? error : '无法验证设备授权。')
  } finally {
    downloadAccess.ready = true
    downloadAccess.busy = false
  }
}

// 仅在提交验证表单时传递本次输入。
export function unlockDownloads(passphrase: string): Promise<void> {
  return updateAccess(passphrase)
}

// 撤销当前设备的授权，其他设备和已保存的音乐不受影响。
export function lockDownloads(): Promise<void> {
  return updateAccess()
}
