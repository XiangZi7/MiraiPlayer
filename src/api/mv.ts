import { invoke, isTauri } from '@tauri-apps/api/core'
import type { MusicPlatform } from '@/api'
import type { CommentCapabilities } from '@/api/comments'
import { HttpError, httpGet } from '@/utils/http'

export interface MvCapabilities extends CommentCapabilities {
  search: boolean
  detail: boolean
  playback: boolean
  related: boolean
  trackLookup?: boolean
}

export interface MvSummary {
  platform: MusicPlatform
  id: string
  title: string
  artists: string[]
  coverUrl: string | null
  durationMs: number | null
  playCount: number | null
  sourceUrl: string
}

export interface MvDetail extends MvSummary {
  description: string | null
  publishedAt: number | null
  qualities: string[]
}

export interface MvPlayback {
  status: 'full' | 'preview' | 'unavailable'
  url: string | null
  quality: string | null
  sourceUrl: string
  reason?: 'rights_restricted'
}

interface MvPage {
  platform: MusicPlatform
  pageNum: number
  pageSize: number
  total: number | null
  hasMore: boolean
}

export interface MvSearchPage extends MvPage {
  videos: MvSummary[]
}

export interface MvRelated {
  kind: 'related' | 'artist'
  videos: MvSummary[]
}

type TrackMvLookup =
  { status: 'found'; id: string } | { status: 'missing' | 'unsupported' }

// 按所选歌曲的原平台与发行版本查询 MV，区分无关联和旧服务缺少此入口。
export async function getTrackMv(
  platform: MusicPlatform,
  trackId: string,
  signal: AbortSignal,
  kugouAlbumAudioId?: string
): Promise<TrackMvLookup> {
  signal.throwIfAborted()
  try {
    const result = await httpGet<{ id: string | null }>(
      `/${platform}/tracks/${encodeURIComponent(trackId)}/mv`,
      {
        signal,
        params:
          platform === 'kugou' && kugouAlbumAudioId
            ? { kugouAlbumAudioId }
            : undefined,
      }
    )
    signal.throwIfAborted()
    if (result?.id == null) return { status: 'missing' }
    if (typeof result.id !== 'string' || !/^[1-9]\d{0,19}$/.test(result.id))
      throw new Error('音乐服务没有返回有效的 MV 编号，请重试。')
    return { status: 'found', id: result.id }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof HttpError) {
      if (
        error.status === 501 ||
        error.name === 'route_not_found' ||
        error.name === 'mv_capability_unsupported'
      )
        return { status: 'unsupported' }
      if (error.status === 404) return { status: 'missing' }
    }
    throw error
  }
}

// 网易云桌面端从当前设备读取平台公开的 MV 详情和播放许可。
export function usesNativeNeteaseMv(platform: MusicPlatform): boolean {
  return platform === 'netease' && isTauri()
}

// 忽略页面关闭后的原生命令结果，并将命令错误转成现有界面可读的消息。
async function invokeNeteaseMv<T>(
  command: 'netease_mv_detail' | 'netease_mv_playback',
  args: { id: string; quality?: string },
  signal: AbortSignal
): Promise<T> {
  signal.throwIfAborted()
  try {
    const result = await invoke<T>(command, args)
    signal.throwIfAborted()
    return result
  } catch (error) {
    signal.throwIfAborted()
    throw new Error(
      typeof error === 'string' ? error : '无法连接网易云 MV 服务，请重试。'
    )
  }
}

// 读取音乐服务为各个平台开放的 MV 入口。
export function getMvCapabilities(signal: AbortSignal) {
  return httpGet<Record<MusicPlatform, MvCapabilities>>('/platforms/mv', {
    signal,
  })
}

// 按当前平台和页码搜索 MV，切换搜索条件时可中断请求。
export function searchMvs(
  platform: MusicPlatform,
  q: string,
  pageNum: number,
  pageSize: number,
  signal: AbortSignal
) {
  return httpGet<MvSearchPage>(`/${platform}/search/mvs`, {
    params: { q, pageNum, pageSize },
    signal,
  })
}

// 打开 MV 时读取原平台详情及已知的清晰度。
export function getMvDetail(
  platform: MusicPlatform,
  id: string,
  signal: AbortSignal
): Promise<MvDetail | null> {
  if (usesNativeNeteaseMv(platform))
    return invokeNeteaseMv<MvDetail | null>('netease_mv_detail', { id }, signal)
  return httpGet<MvDetail>(`/${platform}/mvs/${encodeURIComponent(id)}`, {
    signal,
  })
}

// 只在播放请求时解析当前获准的媒体地址。
export function getMvPlayback(
  platform: MusicPlatform,
  id: string,
  quality: string | undefined,
  signal: AbortSignal
) {
  if (usesNativeNeteaseMv(platform))
    return invokeNeteaseMv<MvPlayback>(
      'netease_mv_playback',
      { id, quality },
      signal
    )
  return httpGet<MvPlayback>(
    `/${platform}/mvs/${encodeURIComponent(id)}/playback`,
    {
      params: { quality },
      signal,
    }
  )
}

// 获取原平台相关 MV，服务端会标明是否来自同歌手目录。
export function getRelatedMvs(
  platform: MusicPlatform,
  id: string,
  signal: AbortSignal
) {
  return httpGet<MvRelated>(
    `/${platform}/mvs/${encodeURIComponent(id)}/related`,
    { signal }
  )
}
