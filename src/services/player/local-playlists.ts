import type { SourceTrack } from '@/types/prototype'
import { saveableTrack } from '@/services/player/preferences'

export interface SavedLocalPlaylist {
  id: string
  name: string
  tracks: SourceTrack[]
}

const localPlaylistsKey = 'miraiMusic.localPlaylists.v1'
const playlistId = /^custom:[\da-f-]{36}$/
const maxPlaylists = 200
const maxPlaylistTracks = 5000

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
    return saved.slice(0, maxPlaylists).flatMap(value => {
      if (!value || typeof value !== 'object' || Array.isArray(value))
        return []
      const item = value as Record<string, unknown>
      if (!isLocalPlaylistId(item.id)) return []
      if (typeof item.name !== 'string' || !item.name.trim()) return []
      if (!Array.isArray(item.tracks)) return []
      const tracks = item.tracks
        .slice(0, maxPlaylistTracks)
        .map(saveableTrack)
        .filter((track): track is SourceTrack => !!track)
      return [
        {
          id: item.id,
          name: item.name.trim().slice(0, 60),
          tracks,
        },
      ]
    })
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
