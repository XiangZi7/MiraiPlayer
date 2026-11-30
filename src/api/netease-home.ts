import {
  searchCatalog,
  type CatalogTrack,
  type PublicPlaylistSummary,
} from '@/api'
import { httpGet } from '@/utils/http'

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
