import type { MusicPlatform } from '@/api'
import { httpGet } from '@/utils/http'

export interface TrackCatalogCapability {
  trackSearch: boolean
  trackDetail: boolean
  lyrics: boolean
  playback: 'preview-only' | 'standard'
  playlists: boolean
  charts: boolean
  queryMode?: 'identifier'
}

// 目录来源只开放当前服务明确声明的搜索、详情、歌词和音频范围。
export function getTrackCatalogCapabilities(signal: AbortSignal) {
  return httpGet<Partial<Record<MusicPlatform, TrackCatalogCapability>>>(
    '/platforms/catalog',
    { signal }
  )
}

// 只读后端公布的账号网关能力，独立于公开曲库。
export function getPlatformAccountCapabilities(signal: AbortSignal) {
  return httpGet<{ platforms?: unknown } | null>('/platforms/account-auth', {
    signal,
  })
}
