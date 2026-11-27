import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import type { ContextMenuItem } from '@/services/context-menu'

/** 曲目右键菜单的统一构造器：在 setup 里取一次播放器上下文，返回按行构造菜单的函数。 */
export function useTrackMenu(): (options: {
  /** 播放此曲目（列表页各自的队列/来源语义不同，由调用方提供）。 */
  play: () => void
  /** 打开菜单时解析全局曲目序号；在线曲目可在此惰性注册进曲库。 */
  globalIndex: () => number
}) => ContextMenuItem[] {
  const { state, controller } = usePlayer()
  const store = usePlayerStore()
  // 按全局序号读当前红心态，菜单打开那一刻定格。
  return options => {
    const index = options.globalIndex()
    const liked = index >= 0 && !!state.liked[index]
    return [
      {
        label: '播放',
        icon: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
        action: options.play,
      },
      {
        label: '下一首播放',
        icon: '<path d="M4 6h9M4 10h6"/><path d="M17 8v8M13.5 12h7"/>',
        action: () => { if (index >= 0) controller()?.playNext(index) },
      },
      {
        label: '歌曲电台',
        icon: '<circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><path d="M8.5 15.5a5 5 0 010-7M15.5 8.5a5 5 0 010 7M6 18a9.4 9.4 0 010-12M18 6a9.4 9.4 0 010 12"/>',
        action: () => {
          if (index < 0) return
          controller()?.selectTrack(index, true)
          if (!state.radioOn) controller()?.toggleRadio()
        },
      },
      { separator: true },
      {
        label: liked ? '取消喜欢' : '喜欢',
        icon: liked
          ? '<path d="M12 20.5C7 16.5 3.5 13.3 3.5 9.6 3.5 7 5.4 5 7.9 5c1.7 0 3.2.9 4.1 2.3C12.9 5.9 14.4 5 16.1 5c2.5 0 4.4 2 4.4 4.6 0 3.7-3.5 6.9-8.5 10.9z" fill="currentColor" stroke="none"/>'
          : '<path d="M12 20.5C7 16.5 3.5 13.3 3.5 9.6 3.5 7 5.4 5 7.9 5c1.7 0 3.2.9 4.1 2.3C12.9 5.9 14.4 5 16.1 5c2.5 0 4.4 2 4.4 4.6 0 3.7-3.5 6.9-8.5 10.9z"/>',
        action: () => { if (index >= 0) void store.toggleFavorite(index) },
      },
    ]
  }
}
