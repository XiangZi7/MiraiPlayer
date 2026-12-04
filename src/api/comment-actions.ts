import type { CommentResource } from '@/api/comments'
import {
  playbackAccount,
  playbackBearer,
} from '@/services/player/playback-session'
import { httpGet, httpPost } from '@/utils/http'

export type CommentActionKind = 'track' | 'playlist' | 'mv'

export interface CommentActionCapability {
  platform: 'netease'
  resourceKinds: CommentActionKind[]
  post: boolean
  reply: boolean
  nestedReply?: boolean
  like: boolean
}

const kinds: Record<CommentResource, CommentActionKind> = {
  tracks: 'track',
  playlists: 'playlist',
  mvs: 'mv',
}

// 公开读取评论操作能力，旧服务只保留读取评论。
export function getCommentActions(signal: AbortSignal) {
  return httpGet<CommentActionCapability[]>('/platforms/comment-actions', {
    signal,
  })
}

// 将公开评论资源映射为授权操作的固定类型。
export function commentActionKind(
  resource: CommentResource
): CommentActionKind {
  return kinds[resource]
}

interface CommentTarget {
  userId: string
  kind: CommentActionKind
  id: string
  parent?: string
}

interface CommentLikeState {
  platform: 'netease'
  resourceKind: CommentActionKind
  resourceId: string
  commentId: string
  liked: boolean
  likeCount: number | null
}

// 只用当前账号访问固定的评论资源，令牌始终放在请求头。
function requestComment(target: CommentTarget, signal: AbortSignal) {
  const account = playbackAccount.value
  const token = playbackBearer()
  if (!token || account?.userId !== target.userId || !account.comments)
    throw new Error('请先授予网易云评论权限。')
  const resource = `/netease/auth/comments/${target.kind}/${encodeURIComponent(target.id)}`
  return {
    endpoint: target.parent
      ? resource + `/${encodeURIComponent(target.parent)}`
      : resource,
    config: { signal, headers: { Authorization: `Bearer ${token}` } },
  }
}

// 回复楼中楼时携带真实根楼层和读取页游标，服务端据此再次核对目标归属。
export async function submitComment(
  input: CommentTarget & {
    content: string
    rootCommentId?: string
    replyCursor?: string
  },
  signal: AbortSignal
) {
  const { endpoint, config } = requestComment(input, signal)
  const path = input.parent ? endpoint + '/replies' : endpoint
  const result = await httpPost<{
    platform: 'netease'
    resourceKind: CommentActionKind
    resourceId: string
    commentId: string
    parentCommentId?: string | null
    state: 'submitted'
  }>(
    path,
    {
      content: input.content,
      rootCommentId: input.rootCommentId,
      replyCursor: input.replyCursor,
    },
    config
  )
  if (
    result.platform !== 'netease' ||
    result.resourceKind !== input.kind ||
    result.resourceId !== input.id ||
    !/^[1-9]\d{0,19}$/.test(result.commentId) ||
    result.state !== 'submitted' ||
    (result.parentCommentId || undefined) !== input.parent
  )
    throw new Error('暂时无法核实评论提交结果，请先刷新平台评论。')
}

// 读取实际账号状态，设置后只接受正确资源的核对结果。
export async function commentLike(
  target: CommentTarget & { parent: string },
  signal: AbortSignal,
  liked?: boolean
) {
  const { endpoint, config } = requestComment(target, signal)
  const path = endpoint + '/like'
  const result =
    liked === undefined
      ? await httpGet<CommentLikeState>(path, config)
      : await httpPost<CommentLikeState>(path, { liked }, config)
  if (
    result.platform !== 'netease' ||
    result.resourceKind !== target.kind ||
    result.resourceId !== target.id ||
    result.commentId !== target.parent ||
    typeof result.liked !== 'boolean' ||
    (result.likeCount !== null &&
      (!Number.isSafeInteger(result.likeCount) || result.likeCount < 0)) ||
    (liked !== undefined && result.liked !== liked)
  )
    throw new Error('暂时无法确认点赞状态。')
  return result
}
