import {
  searchCatalog,
  type CatalogTrack,
  type PublicPlaylistSummary,
} from '@/api'
import { httpGet } from '@/utils/http'
import { playbackBearer } from '@/services/player/playback-session'

export type AccountRecommendationMode = 'heartbeat' | 'private-fm'

// 查询服务已发布的账号推荐入口，旧服务继续使用当前的公开选曲。
export function getAccountRecommendationModes(signal: AbortSignal) {
  return httpGet<{ netease?: AccountRecommendationMode[] }>('/platforms/account-recommendations', { signal })
}

// 向网易云设备授权路由读取指定模式的队列，不向公共曲库发送账号资料。
export function getNeteaseAccountMode(mode: AccountRecommendationMode, signal: AbortSignal) {
  const token = playbackBearer()
  if (!token) return Promise.reject(new Error('需要网易云登录授权'))
  return httpGet<CatalogTrack[]>(`/netease/auth/recommendations/modes/${mode}`, {
    signal,
    headers: { Authorization: `Bearer ${token}` },
  })
}
// 读取网易云公开推荐歌单的排序与封面，不发送账号凭据。
export function getNeteaseRecommendedPlaylists(signal: AbortSignal) {
  return httpGet<PublicPlaylistSummary[]>('/netease/playlists/recommended', {
    params: { pageSize: 8 },
    signal,
  })
}

// 查询红心歌曲的公开相似曲目，旧服务可使用同歌手的目录结果。
export async function getNeteaseSimilarTracks(
  seedId: string,
  artist: string | undefined,
  signal: AbortSignal
) {
  try {
    return await httpGet<CatalogTrack[]>(
      `/netease/tracks/${encodeURIComponent(seedId)}/similar`,
      {
        params: { pageSize: 8 },
        signal,
      }
    )
  } catch (error) {
    if (!(error instanceof Error) || error.name !== 'route_not_found')
      throw error
    if (!artist || artist === '未知歌手') return []
    const result = await searchCatalog('netease', artist, 1, 12, signal)
    return result.tracks.filter(track => track.artists.includes(artist))
  }
}
