import type { CatalogTrack, MusicPlatform } from '@/api'
import { httpGet } from '@/utils/http'

export interface Podcast {
  id: string
  title: string
  coverUrl: string | null
  creator: string | null
  category: string | null
  description: string | null
  programCount: number | null
  sourceUrl: string
}

interface Page<T> {
  platform: 'netease'
  pageNum: number
  pageSize: number
  hasMore: boolean
  total?: number | null
  items: T[]
}

export interface PodcastProgram {
  id: string
  title: string
  durationMs: number | null
  publishedAt: number | null
  sourceUrl: string
  track: CatalogTrack | null
}

export type PodcastPage = Page<Podcast>
export type PodcastProgramPage = Page<PodcastProgram> & {
  podcast: Podcast
  total: number | null
}

// 只从服务公开的播客能力决定是否显示目录。
export function getPodcastPlatforms(signal: AbortSignal) {
  return httpGet<MusicPlatform[]>('/platforms/podcasts', { signal })
}

// 读取平台提供的热门播客分页。
export function getNeteasePodcasts(
  pageNum: number,
  pageSize: number,
  signal: AbortSignal
) {
  return httpGet<PodcastPage>('/netease/podcasts', {
    signal,
    params: { pageNum, pageSize },
  })
}

// 按同一播客身份读取节目分页，播放授权由正常点播继续确认。
export function getNeteasePodcastPrograms(
  podcastId: string,
  pageNum: number,
  signal: AbortSignal
) {
  return httpGet<PodcastProgramPage>(
    `/netease/podcasts/${encodeURIComponent(podcastId)}/programs`,
    {
      signal,
      params: { pageNum, pageSize: 20 },
    }
  )
}
