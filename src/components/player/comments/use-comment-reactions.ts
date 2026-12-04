import { onBeforeUnmount, reactive, watch, type Ref } from 'vue'
import { commentLike, type CommentActionKind } from '@/api/comment-actions'
import type { MusicComment } from '@/api/comments'
import { notify } from '@/services/notification'
import { playbackRevision } from '@/services/player/playback-session'

type ReactionTarget = { userId: string; kind: CommentActionKind; id: string }
type LikeResult = Awaited<ReturnType<typeof commentLike>>
const maxReads = 2
const maxCachedResults = 200

// 仅核查当前进入可视区的根评论，确认后才开放点赞；每次写入以平台读回为准。
export function useCommentReactions(
  target: Readonly<Ref<ReactionTarget | null>>,
  list: Readonly<Ref<HTMLUListElement | null>>,
  comments: Readonly<Ref<MusicComment[]>>
) {
  const state = reactive({
    // 当前资源中已核实的账号点赞状态及其计数。
    results: new Map<string, LikeResult>(),
    // 正在写入的评论编号，控制按钮等待状态。
    writing: new Set<string>(),
  })
  const visible = new Set<string>()
  const waiting = new Map<string, AbortController>()
  const failures = new Set<string>()
  const writes = new Map<string, AbortController>()

  // 只保存最后核对的结果，限制长时间翻页的缓存体积。
  function remember(result: LikeResult): void {
    state.results.delete(result.commentId)
    state.results.set(result.commentId, result)
    if (state.results.size > maxCachedResults) {
      const oldest = state.results.keys().next().value
      if (oldest !== undefined) state.results.delete(oldest)
    }
  }

  // 离开页面或换账号时停止读写，旧响应不能进入新会话。
  function reset(): void {
    for (const request of waiting.values()) request.abort()
    for (const request of writes.values()) request.abort()
    waiting.clear()
    writes.clear()
    visible.clear()
    failures.clear()
    state.results.clear()
    state.writing.clear()
  }

  // 并行读取少量可见评论，后台失败时等该行再次进入视口后才重试。
  function scheduleReads(): void {
    const current = target.value
    if (!current) return
    for (const id of visible) {
      if (waiting.size >= maxReads) break
      if (
        state.results.has(id) ||
        waiting.has(id) ||
        writes.has(id) ||
        failures.has(id)
      )
        continue
      const request = new AbortController()
      waiting.set(id, request)
      void commentLike({ ...current, parent: id }, request.signal)
        .then(result => {
          if (!request.signal.aborted && target.value === current)
            remember(result)
        })
        .catch(() => {
          if (!request.signal.aborted && target.value === current)
            failures.add(id)
        })
        .finally(() => {
          if (waiting.get(id) !== request) return
          waiting.delete(id)
          scheduleReads()
        })
    }
  }

  watch([target, playbackRevision], reset, { flush: 'sync' })
  watch(
    [
      target,
      list,
      () => comments.value.map(comment => comment.id).join(','),
      playbackRevision,
    ],
    ([current, element], _, cleanup) => {
      if (!current || !element) return
      let observing = true
      const observer = new IntersectionObserver(entries => {
        if (!observing || target.value !== current || list.value !== element)
          return
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.reactionId
          if (!id) continue
          if (entry.isIntersecting) visible.add(id)
          else {
            visible.delete(id)
            failures.delete(id)
          }
        }
        scheduleReads()
      })
      for (const row of element.children) observer.observe(row)
      cleanup(() => {
        observing = false
        observer.disconnect()
        visible.clear()
        failures.clear()
        for (const request of waiting.values()) request.abort()
        waiting.clear()
      })
    },
    { flush: 'post' }
  )
  onBeforeUnmount(reset)

  // 每次点击只发送一次写入，失败后重新读平台状态再开放按钮。
  async function toggle(id: string): Promise<void> {
    const current = target.value
    const previous = state.results.get(id)
    if (!current || !previous || writes.has(id)) return
    const request = new AbortController()
    writes.set(id, request)
    state.writing.add(id)
    try {
      const result = await commentLike(
        { ...current, parent: id },
        request.signal,
        !previous.liked
      )
      if (!request.signal.aborted && target.value === current) remember(result)
    } catch (error) {
      if (request.signal.aborted || target.value !== current) return
      state.results.delete(id)
      failures.delete(id)
      notify(error instanceof Error ? error.message : '提交点赞失败。', 'error')
    } finally {
      if (writes.get(id) === request) {
        state.writing.delete(id)
        writes.delete(id)
        scheduleReads()
      }
    }
  }

  return { state, toggle }
}
