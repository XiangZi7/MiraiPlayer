import type { MusicComment } from '@/api/comments'

export interface CommentThreadNode {
  comment: MusicComment
  children: CommentThreadNode[]
}

// 平台的楼层按时间顺序返回，回复只挂到已加载且排在前面的引用对象下。
export function buildCommentThread(
  replies: MusicComment[]
): CommentThreadNode[] {
  const seen = new Map<string, CommentThreadNode>()
  const roots: CommentThreadNode[] = []
  for (const comment of replies) {
    if (seen.has(comment.id)) continue
    const node: CommentThreadNode = { comment, children: [] }
    const parent = comment.replyTo && seen.get(comment.replyTo.id)
    const siblings = parent ? parent.children : roots
    siblings.push(node)
    seen.set(comment.id, node)
  }
  return roots
}
