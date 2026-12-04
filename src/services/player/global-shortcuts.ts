import { invoke, isTauri } from '@tauri-apps/api/core'

export const globalShortcutActions = [
  { key: 'toggle', label: '播放 / 暂停' },
  { key: 'previous', label: '上一首' },
  { key: 'next', label: '下一首' },
  { key: 'show', label: '打开主播放器' },
] as const

export type GlobalShortcutAction = (typeof globalShortcutActions)[number]['key']
export type GlobalShortcuts = { enabled: boolean } & Record<
  GlobalShortcutAction,
  string
>

const defaults: Readonly<GlobalShortcuts> = {
  enabled: false,
  toggle: 'Ctrl+Alt+P',
  previous: 'Ctrl+Alt+J',
  next: 'Ctrl+Alt+L',
  show: 'Ctrl+Alt+M',
}
const supportedChord =
  /^(?:Ctrl\+(?:Alt\+)?|Alt\+)(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-2]))$/

// 将旧版、损坏或缺失的设置恢复成可编辑的默认草稿。
export function readGlobalShortcuts(text: string): GlobalShortcuts {
  const config = { ...defaults }
  if (!text) return config
  try {
    const saved = JSON.parse(text) as Partial<GlobalShortcuts> | null
    if (!saved || typeof saved !== 'object') return config
    config.enabled = saved.enabled === true
    for (const { key } of globalShortcutActions) {
      const binding = saved[key]
      if (
        typeof binding === 'string' &&
        (!binding || supportedChord.test(binding))
      )
        config[key] = binding
    }
  } catch {
    // 损坏的设置按关闭的默认值读入。
  }
  return config
}

// 仅在编辑框聚焦并显式录入时识别组合键，避免拦截普通文字输入。
export function captureGlobalShortcut(
  event: KeyboardEvent
): string | undefined {
  if (
    (!event.ctrlKey && !event.altKey) ||
    event.metaKey ||
    event.getModifierState('AltGraph')
  )
    return
  const code = event.code.replace(/^(?:Key|Digit)/, '')
  const chord = [
    event.ctrlKey && 'Ctrl',
    event.altKey && 'Alt',
    event.shiftKey && 'Shift',
    code,
  ]
    .filter(Boolean)
    .join('+')
  return supportedChord.test(chord) ? chord : undefined
}

// 查询原生构建是否提供系统快捷键，网页预览始终只显示窗口内按键。
export function canConfigureGlobalShortcuts(): Promise<boolean> {
  return isTauri()
    ? invoke<boolean>('global_shortcuts_supported')
    : Promise.resolve(false)
}

// 将整份草稿交给原生系统注册，只有全部组合键生效时才保存设置。
export function registerGlobalShortcuts(text: string): Promise<void> {
  return invoke('configure_global_shortcuts', {
    config: readGlobalShortcuts(text),
  })
}
