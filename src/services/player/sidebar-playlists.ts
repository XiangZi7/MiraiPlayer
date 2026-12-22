import { computed, shallowRef } from 'vue'
import { useEventListener } from '@vueuse/core'
import type { Playlist } from '@/stores/player'

const orderKey = 'miraiMusic.sidebarPlaylistOrder.v1'
type SidebarPlaylist = Playlist & { id: string }

// 顺序偏好损坏时按原目录显示，下次用户主动排序才重建偏好。
function readOrder(text: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(text ?? '[]')
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []
  } catch {
    return []
  }
}

// 侧栏只保存稳定编号的展示顺序，不改导入目录、自建歌单内容或播放队列。
export function useSidebarPlaylists(lists: () => Playlist[]) {
  const order = shallowRef<string[]>([])
  let snapshot: string | null | undefined

  // 首次读取、其他窗口改动和等待写锁后均以磁盘上的最新顺序为准。
  function refresh(): boolean {
    try {
      const text = localStorage.getItem(orderKey)
      if (text === snapshot) return true
      order.value = readOrder(text)
      snapshot = text
      return true
    } catch {
      return false
    }
  }

  refresh()
  if (typeof window !== 'undefined') {
    useEventListener(window, 'storage', event => {
      if (event.key === orderKey || event.key === null) refresh()
    })
  }

  // 只取仍存在的歌单对象，重复编号取一次；新歌单按来源原序追加到已排项目之后。
  const items = computed(() => {
    const remaining = new Map(
      lists()
        .filter((item): item is SidebarPlaylist => !!item.id)
        .map(item => [item.id, item])
    )
    const result: SidebarPlaylist[] = []
    for (const id of order.value) {
      const item = remaining.get(id)
      if (!item) continue
      result.push(item)
      remaining.delete(id)
    }
    return [...result, ...remaining.values()]
  })

  // 先检查是否出现并发写入，只有落盘成功后才更新响应式展示顺序。
  function write(ids: string[]): boolean {
    try {
      if (localStorage.getItem(orderKey) !== snapshot) {
        refresh()
        return false
      }
      const text = JSON.stringify(ids)
      localStorage.setItem(orderKey, text)
      snapshot = text
      order.value = ids
      return true
    } catch {
      return false
    }
  }

  // 移除成功后剔除对应位置；即使清理失败，缺席的编号也不会显示为占位歌单。
  function forget(id: string): void {
    if (refresh() && order.value.includes(id))
      write(order.value.filter(value => value !== id))
  }

  return { items, order, refresh, write, forget }
}
