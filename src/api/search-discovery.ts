import type { MusicPlatform } from '@/api'
import { httpGet } from '@/utils/http'

export type CollectionSearchKind = 'artists' | 'albums'
export type CatalogSearchKind =
  'tracks' | 'playlists' | 'mvs' | CollectionSearchKind

export interface SearchDiscoveryCapabilities {
  artists: boolean
  albums: boolean
  trending: boolean
  defaultKeyword: boolean
}

export interface CollectionSearchItem {
  id: string
  title: string
  coverUrl: string | null
  description: string | null
}

export interface CollectionSearchPage {
  platform: MusicPlatform
  pageNum: number
  pageSize: number
  total: number | null
  hasMore: boolean
  items: CollectionSearchItem[]
}

// 获取独立的歌手、专辑和搜索提示能力，旧版网关可继续使用原有搜索。
export function getSearchDiscoveryCapabilities(signal: AbortSignal) {
  return httpGet<Partial<Record<MusicPlatform, SearchDiscoveryCapabilities>>>(
    '/platforms/search-discovery',
    { signal }
  )
}

// 按平台及资源类型搜索目录，用平台真实的歌手或专辑编号打开详情。
export function searchCatalogCollections(
  platform: MusicPlatform,
  kind: CollectionSearchKind,
  q: string,
  pageNum: number,
  pageSize: number,
  signal: AbortSignal
) {
  return httpGet<CollectionSearchPage>(`/${platform}/search/${kind}`, {
    params: { q, pageNum, pageSize },
    signal,
  })
}

// 读取当前平台提供的热搜词，不向该接口传送历史或账号资料。
export function getTrendingSearches(
  platform: MusicPlatform,
  signal: AbortSignal
) {
  return httpGet<{ platform: MusicPlatform; keywords: string[] }>(
    `/${platform}/search/trending`,
    { signal }
  )
}

// 读取当前平台推荐的默认关键词，仅用于用户可以主动选择的提示。
export function getDefaultSearchKeyword(
  platform: MusicPlatform,
  signal: AbortSignal
) {
  return httpGet<{ platform: MusicPlatform; keyword: string | null }>(
    `/${platform}/search/default`,
    { signal }
  )
}
