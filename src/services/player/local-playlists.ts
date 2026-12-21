import { useEventListener } from '@vueuse/core'
import type { SourceTrack } from '@/types/prototype'
import { saveableTrack } from '@/services/player/preferences'

export interface SavedLocalPlaylist {
  id: string
  name: string
  tracks: SourceTrack[]
}

const localPlaylistsKey = 'miraiMusic.localPlaylists.v1'
const playlistId = /^custom:[\da-f-]{36}$/
export const maxLocalPlaylists = 200
export const maxLocalPlaylistTracks = 5000

// 生成与平台曲目编号独立的本地歌单地址，地址在重命名后保持不变。
export function createLocalPlaylistId(): string {
  return 'custom:' + crypto.randomUUID()
}

// 检查歌单地址是否属于本机自建歌单，避免误操作导入歌单。
export function isLocalPlaylistId(value: unknown): value is string {
  return typeof value === 'string' && playlistId.test(value)
}

// 保留旧版数组格式，跳过损坏条目。整份数据无法解析时禁止用空歌单覆盖。
function parseLocalPlaylists(text: string | null): SavedLocalPlaylist[] {
  if (text === null) return []
  const saved: unknown = JSON.parse(text)
  if (!Array.isArray(saved)) throw new Error('无效的自建歌单记录')
  const result: SavedLocalPlaylist[] = []
  const seen = new Set<string>()
  for (const value of saved) {
    if (result.length >= maxLocalPlaylists) break
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const item = value as Record<string, unknown>
    if (!isLocalPlaylistId(item.id) || seen.has(item.id)) continue
    if (typeof item.name !== 'string' || !item.name.trim()) continue
    if (!Array.isArray(item.tracks)) continue
    const tracks: SourceTrack[] = []
    for (const entry of item.tracks) {
      if (tracks.length >= maxLocalPlaylistTracks) break
      const track = saveableTrack(entry)
      if (track) tracks.push(track)
    }
    seen.add(item.id)
    result.push({
      id: item.id,
      name: item.name.trim().slice(0, 60),
      tracks,
    })
  }
  return result
}

// 同源窗口共享一把写锁，每次按存储中的最新歌单执行编辑，失败时保留上次的界面。
export function useLocalPlaylistStorage(
  restore: (saved: SavedLocalPlaylist[]) => void
) {
  let snapshot: string | null | undefined

  // 不使用事件内可能已过期的值，避免连续写入时回退到早先版本。
  function refresh(): boolean {
    try {
      const text = localStorage.getItem(localPlaylistsKey)
      if (text !== snapshot) {
        restore(parseLocalPlaylists(text))
        snapshot = text
      }
      return true
    } catch {
      return false
    }
  }

  refresh()
  // 仅同步自建歌单，独立设置窗关闭或 store 销毁时由 VueUse 解除监听。
  if (typeof window !== 'undefined') {
    useEventListener(window, 'storage', event => {
      if (event.key === localPlaylistsKey || event.key === null) refresh()
    })
  }

  // 旧版 WebView 没有 Web Locks 时也在落盘前核对快照，冲突或配额不足时放弃本次提交。
  function write(playlists: SavedLocalPlaylist[]): boolean {
    try {
      const next = JSON.stringify(playlists)
      if (localStorage.getItem(localPlaylistsKey) !== snapshot) {
        refresh()
        return false
      }
      localStorage.setItem(localPlaylistsKey, next)
      snapshot = next
      return true
    } catch {
      return false
    }
  }

  // 持锁期间只做同步读改写，不在等待锁之前根据旧列表计算要写入的快照。
  async function edit<T>(change: () => T, failure: T): Promise<T> {
    // 读取失败时保留内存状态，下一次操作重新尝试读取。
    const apply = () => (refresh() ? change() : failure)
    if (!globalThis.navigator?.locks) return apply()
    try {
      return await navigator.locks.request(localPlaylistsKey, apply)
    } catch (error) {
      if (error instanceof DOMException) return failure
      throw error
    }
  }

  return { edit, write }
}
