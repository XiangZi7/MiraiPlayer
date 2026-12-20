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

// 从本地存储恢复自建歌单，过滤损坏条目并保留可识别的曲目快照。
export function readLocalPlaylists(): SavedLocalPlaylist[] {
  try {
    const text = localStorage.getItem(localPlaylistsKey)
    if (!text) return []
    const saved: unknown = JSON.parse(text)
    if (!Array.isArray(saved)) return []
    const result: SavedLocalPlaylist[] = []
    const seen = new Set<string>()
    for (const value of saved) {
      if (result.length >= maxLocalPlaylists) break
      if (!value || typeof value !== 'object' || Array.isArray(value))
        continue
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
  } catch {
    return []
  }
}

// 写入自建歌单及曲目快照，存储失败时由调用方提示用户。
export function writeLocalPlaylists(playlists: SavedLocalPlaylist[]): boolean {
  try {
    localStorage.setItem(localPlaylistsKey, JSON.stringify(playlists))
    return true
  } catch {
    return false
  }
}
