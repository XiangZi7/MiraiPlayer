import type { MusicPlatform } from '@/api'
import { httpGet } from '@/utils/http'

export type CommentResource = 'mvs' | 'tracks' | 'playlists'
export type CommentSort = 'latest' | 'hot'

export interface CommentCapabilities {
  comments: boolean
  commentSorts?: CommentSort[]
  commentReplies?: boolean
}

export interface MusicComment {
  id: string
  author: string
  avatarUrl: string | null
  content: string
  createdAt: number | null
  likeCount: number | null
  ipLocation?: string | null
  replyCount?: number | null
  replyTo?: { id: string; author: string | null; content: string | null } | null
}

export interface CommentPage {
  platform: MusicPlatform
  pageNum: number
  pageSize: number
  total: number | null
  hasMore: boolean
  comments: MusicComment[]
  nextCursor?: string | null
}

interface CommentReplyPage {
  platform: MusicPlatform
  mvId?: string
  trackId?: string
  playlistId?: string
  parentCommentId: string
  total: number | null
  hasMore: boolean
  nextCursor: string | null
  replies: MusicComment[]
}

// 读取来源平台实际提供的歌曲评论能力，供两个播放器入口共用。
export function getTrackCommentCapabilities(signal: AbortSignal) {
  return httpGet<Record<MusicPlatform, CommentCapabilities>>(
    '/platforms/track-comments',
    { signal }
  )
}

// 公开歌单独立声明评论能力，兼容没有此入口的旧版服务。
export function getPlaylistCommentCapabilities(signal: AbortSignal) {
  return httpGet<Record<MusicPlatform, CommentCapabilities>>(
    '/platforms/playlist-comments',
    { signal }
  )
}

// 按资源种类读取评论列表，并沿用平台要求的翻页方式。
export function getMusicComments(
  resource: CommentResource,
  platform: MusicPlatform,
  id: string,
  sort: CommentSort,
  pageNum: number,
  pageSize: number,
  options: { threaded?: boolean; cursor?: string },
  signal: AbortSignal
) {
  return httpGet<CommentPage>(
    `/${platform}/${resource}/${encodeURIComponent(id)}/comments`,
    {
      params: { sort, pageNum, pageSize, ...options },
      signal,
    }
  )
}

// 展开某条评论时，按资源种类和父评论编号读取真实楼层。
export function getMusicCommentReplies(
  resource: CommentResource,
  platform: MusicPlatform,
  id: string,
  parentCommentId: string,
  cursor: string | undefined,
  signal: AbortSignal
) {
  return httpGet<CommentReplyPage>(
    `/${platform}/${resource}/${encodeURIComponent(id)}/comments/${encodeURIComponent(parentCommentId)}/replies`,
    { params: { pageSize: 10, cursor }, signal }
  )
}
