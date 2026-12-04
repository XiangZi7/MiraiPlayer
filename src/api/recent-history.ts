import type { CatalogTrack, MusicPlatform } from '@/api'
import { playbackBearer } from '@/services/player/playback-session'
import { httpGet } from '@/utils/http'

export interface RecentHistoryItem {
  track: CatalogTrack
  playedAt: number | null
}

export type RecentHistoryResourceKind = 'album' | 'playlist'

export interface RecentHistoryCollection {
  id: string
  title: string
  coverUrl: string | null
  playedAt: number | null
}

interface NeteaseRecentHistory<T> {
  platform: 'netease'
  items: T[]
}

// 查询已开放最近播放授权的平台，未升级的服务只保留本机历史。
export function getRecentHistoryPlatforms(signal: AbortSignal) {
  return httpGet<MusicPlatform[]>('/platforms/recent-history', { signal })
}

// 单独探测服务明确开放的最近专辑和歌单类型，兼容仅支持歌曲的旧服务。
export function getRecentHistoryResources(signal: AbortSignal) {
  return httpGet<{ platform: 'netease'; kinds: RecentHistoryResourceKind[] }[]>(
    '/platforms/recent-history-resources',
    { signal }
  )
}

// 使用当前设备的网易云授权读取最近记录，请求只携带范围和条数。
function getNeteaseHistory<T>(
  kind: 'track' | RecentHistoryResourceKind,
  signal: AbortSignal
) {
  const token = playbackBearer()
  if (!token) return Promise.reject(new Error('需要网易云登录授权'))
  const suffix = kind === 'track' ? '' : `-${kind}s`
  return httpGet<NeteaseRecentHistory<T>>(
    `/netease/auth/history/recent${suffix}`,
    {
      signal,
      headers: { Authorization: `Bearer ${token}` },
      params: { limit: 100 },
    }
  )
}

// 读取当前授权账号的最近歌曲，保留现有服务端路径。
export function getNeteaseRecentHistory(signal: AbortSignal) {
  return getNeteaseHistory<RecentHistoryItem>('track', signal)
}

// 读取用户选中的最近专辑或歌单，响应只在当前账号视图使用。
export function getNeteaseRecentCollections(
  kind: RecentHistoryResourceKind,
  signal: AbortSignal
) {
  return getNeteaseHistory<RecentHistoryCollection>(kind, signal)
}
