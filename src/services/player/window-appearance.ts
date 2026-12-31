import { reactive } from 'vue'

// 每个 WebView 只共享根层提示和语言需要的两项偏好，桌面窗口直接使用已有快照。
export const windowAppearance = reactive({
  /** 首次快照到达前沿用播放器默认语言。 */
  language: 'zh-CN',
  /** 当前窗口的提示气泡是否启用过渡。 */
  motion: true,
})

// 主窗和设置窗从当前设置同步，小窗兼容没有语言字段的旧快照。
export function syncWindowAppearance(source: {
  language?: string
  motion: boolean
}): void {
  if (source.language) windowAppearance.language = source.language
  windowAppearance.motion = source.motion
}
