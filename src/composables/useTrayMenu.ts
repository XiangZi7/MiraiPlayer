import { computed, onMounted, onUnmounted, reactive, toRefs } from 'vue'
import { useEventListener } from '@vueuse/core'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { notify } from '@/services/notification'
import { syncWindowAppearance } from '@/services/player/window-appearance'
import type { SourceSnapshot } from '@/types/prototype'
import type { SettingsSnapshot } from '@/types/settings'
import {
  canRunTrayAction,
  trayErrorMessage,
  validTrayHeight,
  type TrayAction,
  type TrayOpened,
} from '@/types/tray'

// 托盘仅订阅主窗口快照；不初始化 Pinia 播放器、不创建音频或第二个计时器。
export function useTrayMenu() {
  const native = isTauri()
  // 响应式状态
  const state = reactive({
    // 当前曲目和播放状态直接来自主播放器。
    snapshot: null as SourceSnapshot | null,
    // 滑杆在主窗口确认前显示用户最后输入的音量。
    requestedVolume: null as number | null,
    // 沿用主播放器选中的磨砂/液态材质。
    glassStyle: 'match',
    // 原生磨砂可用时减少底色遮挡，让 Windows 合成的桌面模糊透出。
    nativeBackdrop: false,
    // 主播放器的动效偏好，同时受系统减少动效设置约束。
    motion: true,
    // 托盘每次打开都会再次读取原生迷你播放器偏好。
    miniEnabled: true,
    // 同一时刻只提交一个动作，避免重复创建或退出。
    busy: null as TrayAction | null,
    // 缓存窗口每次打开时重新聚焦并播放轻量入场动效。
    cycle: 0,
    // 仅在菜单展开时显示主窗快照更新。
    opened: !native,
    // 固定的页面代号，旧页在途命令不能撤销新页的原生回退。
    generation: null as number | null,
    // 原生事件订阅和页面代号获取完成后才允许 ready/尺寸握手。
    connected: false,
    // 保存完整内容高度，订阅和首次测量顺序不同也不会弹出空白菜单。
    surfaceHeight: 0,
  })
  const {
    snapshot,
    glassStyle,
    nativeBackdrop,
    motion,
    miniEnabled,
    busy,
    cycle,
    opened,
  } = toRefs(state)
  const volume = computed(
    () => state.requestedVolume ?? state.snapshot?.volume ?? null
  )
  const unlisteners: UnlistenFn[] = []
  let disposed = false
  let lastHeight = 0
  let resizeQueue = Promise.resolve()
  let sendingVolume = false
  let queuedVolume: number | null = null

  async function subscribe<T>(
    name: string,
    receive: (payload: T) => void
  ): Promise<void> {
    const stop = await listen<T>(name, event => {
      if (!disposed) receive(event.payload)
    })
    if (disposed) stop()
    else unlisteners.push(stop)
  }

  // 按顺序同步内容高度，并合并重新测量期间产生的重复尺寸。
  function resize(height: number): Promise<void> {
    if (!validTrayHeight(height)) return Promise.resolve()
    state.surfaceHeight = height
    resizeQueue = resizeQueue.then(async () => {
      if (
        disposed ||
        !native ||
        !state.connected ||
        state.surfaceHeight === lastHeight
      )
        return
      const contentHeight = state.surfaceHeight
      try {
        await invoke('resize_tray_menu', {
          contentHeight,
          generation: state.generation,
        })
        lastHeight = contentHeight
      } catch (error) {
        if (!disposed) notify(trayErrorMessage(error), 'error')
      }
    })
    return resizeQueue
  }

  // 在当前托盘会话提交选中的操作，等待期间锁定其他操作。
  async function run(action: TrayAction): Promise<void> {
    if (
      !canRunTrayAction(
        action,
        state.busy,
        state.miniEnabled,
        state.snapshot !== null && state.snapshot.playable !== false
      )
    )
      return
    if (!native) {
      notify('托盘操作请在 Tauri 桌面客户端中使用。', 'error')
      return
    }
    if (!state.connected || state.generation === null) return
    state.busy = action
    try {
      await invoke('run_tray_action', { action, generation: state.generation })
    } catch (error) {
      if (!disposed) notify(trayErrorMessage(error), 'error')
    } finally {
      if (!disposed) state.busy = null
    }
  }

  // 音量拖动即时更新画面，串行发送给主播放器，并合并尚未发送的中间值。
  async function setVolume(value: number): Promise<void> {
    const generation = state.generation
    if (disposed || !state.opened || !state.snapshot || generation === null)
      return
    if (!Number.isInteger(value) || value < 0 || value > 100) return
    state.requestedVolume = value
    queuedVolume = value
    if (sendingVolume) return
    sendingVolume = true
    try {
      while (!disposed && queuedVolume !== null) {
        const volume = queuedVolume
        queuedVolume = null
        try {
          await invoke('set_tray_volume', { volume, generation })
        } catch (error) {
          if (!disposed && queuedVolume === null) {
            state.requestedVolume = null
            notify(trayErrorMessage(error), 'error')
          }
        }
      }
    } finally {
      sendingVolume = false
      if (state.requestedVolume === state.snapshot?.volume)
        state.requestedVolume = null
    }
  }

  // 通过原生窗口收起菜单，由关闭事件同步状态，避免迟到的完成回调覆盖重新打开。
  async function dismiss(): Promise<void> {
    if (!native || disposed || !state.connected || state.generation === null)
      return
    try {
      await invoke('dismiss_tray_menu', { generation: state.generation })
    } catch (error) {
      if (!disposed) notify(trayErrorMessage(error), 'error')
    }
  }

  useEventListener('keydown', event => {
    if (event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    void dismiss()
  })

  // 先订阅菜单事件，再上报初始尺寸，让原生层在页面就绪后显示菜单。
  onMounted(async () => {
    document.documentElement.dataset.traySurface = 'true'
    if (!native) return
    try {
      await Promise.all([
        subscribe<SourceSnapshot>('player-snapshot', snapshot => {
          // 首次显示前接收初始状态；收起后停止刷新，重新展开时由原生层索取最新快照。
          if (!state.opened && state.cycle > 0) return
          state.snapshot = snapshot
          if (!sendingVolume && state.requestedVolume === snapshot.volume)
            state.requestedVolume = null
        }),
        subscribe<SettingsSnapshot>('settings-snapshot', snapshot => {
          syncWindowAppearance(snapshot.settings)
          state.glassStyle = snapshot.settings.glassStyle
          state.motion = snapshot.settings.motion
          state.miniEnabled = snapshot.settings.trayMini
        }),
        subscribe<TrayOpened | boolean>('tray-opened', payload => {
          state.miniEnabled =
            typeof payload === 'boolean' ? payload : payload.miniEnabled
          state.nativeBackdrop =
            typeof payload !== 'boolean' && payload.nativeBackdrop
          if (!state.opened && !sendingVolume) state.requestedVolume = null
          state.opened = true
          state.cycle++
        }),
        subscribe<boolean>('tray-backdrop-changed', active => {
          state.nativeBackdrop = active
        }),
        subscribe('tray-closed', () => {
          state.opened = false
        }),
      ])
      if (disposed) return
      const generation = await invoke<number>('start_tray_session')
      if (disposed) return
      if (!Number.isSafeInteger(generation) || generation < 0)
        throw new Error('托盘页面代号无效')
      state.generation = generation
      state.connected = true
      await resize(state.surfaceHeight)
    } catch (error) {
      if (!disposed) notify(trayErrorMessage(error), 'error')
    }
  })
  function dispose(): void {
    if (disposed) return
    disposed = true
    state.connected = false
    state.generation = null
    delete document.documentElement.dataset.traySurface
    unlisteners.splice(0).forEach(stop => stop())
  }
  // 原生 reload 不一定触发 Vue unmount；pagehide 也释放旧页的原生订阅。
  useEventListener('pagehide', dispose)
  onUnmounted(dispose)

  return {
    snapshot,
    glassStyle,
    nativeBackdrop,
    motion,
    miniEnabled,
    busy,
    volume,
    cycle,
    opened,
    run,
    setVolume,
    dismiss,
    resize,
  }
}
