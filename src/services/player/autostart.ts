import { invoke, isTauri } from '@tauri-apps/api/core'

export interface AutostartDraft {
  /** 系统是否支持、正在读取或临时读取失败。 */
  status: 'loading' | 'ready' | 'unavailable' | 'error'
  /** 最近一次从 Windows 读取确认的值。 */
  active: boolean | null
  /** 选择的草稿只有应用后才写入。 */
  selected: boolean | null
}

// 初次打开或系统状态变更时同步实际值，保留尚未应用的选择。
export function mergeAutostartStatus(
  draft: AutostartDraft,
  active: boolean | null
): AutostartDraft {
  const keepDraft = draft.active !== null && draft.selected !== draft.active
  return {
    status: active === null ? 'unavailable' : 'ready',
    active,
    selected: active !== null && keepDraft ? draft.selected : active,
  }
}

// 从系统读取实际登录启动项，浏览器预览不提供此能力。
export function readWindowsAutostart(): Promise<boolean | null> {
  return isTauri() ? invoke('windows_autostart_status') : Promise.resolve(null)
}

// 仅设置确认时调用原生系统操作，返回重新读取后的值。
export function setWindowsAutostart(enabled: boolean): Promise<boolean> {
  return invoke('set_windows_autostart', { enabled })
}
