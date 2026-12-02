import type { CatalogTrack, MusicPlatform } from '@/api'
import { playbackBearer } from '@/services/player/playback-session'
import { httpGet } from '@/utils/http'

export interface RecentHistoryItem {
  track: CatalogTrack
  playedAt: number | null
}

// 查询已开放最近播放授权的平台，未升级的服务只保留本机历史。
export function getRecentHistoryPlatforms(signal: AbortSignal) {
  return httpGet<MusicPlatform[]>('/platforms/recent-history', { signal })
}

// 平台账号及历史读权限由当前设备授权决定，不接受调用方提供的用户编号。
export function getNeteaseRecentHistory(signal: AbortSignal) {
  const token = playbackBearer()
  if (!token) return Promise.reject(new Error('需要网易云登录授权'))
  return httpGet<{ platform: 'netease'; items: RecentHistoryItem[] }>('/netease/auth/history/recent', {
    signal,
    headers: { Authorization: `Bearer ${token}` },
    params: { limit: 100 },
  })
}
