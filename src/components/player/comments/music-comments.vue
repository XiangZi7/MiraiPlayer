<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import type { MusicPlatform } from '@/api'
import {
  getMusicComments,
  type CommentPage,
  type CommentResource,
  type CommentSort,
  type MusicComment,
} from '@/api/comments'
import BaseButton from '@/components/ui/BaseButton.vue'
import { commentActionKind } from '@/api/comment-actions'
import CommentActionDialog, {
  type CommentOperation,
} from '@/components/player/comments/CommentActionDialog.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import CommentItem from '@/components/player/comments/comment-item.vue'
import CommentReplyButton from '@/components/player/comments/comment-reply-button.vue'
import CommentReplies from '@/components/player/comments/comment-replies.vue'
import { useCommentReactions } from '@/components/player/comments/use-comment-reactions'
import { notify } from '@/services/notification'
import {
  neteaseCommentActions,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { playbackAccount } from '@/services/player/playback-session'
import { HttpError } from '@/utils/http'

const props = defineProps<{
  resource: CommentResource
  platform: MusicPlatform
  id: string
  active: boolean
  motion: boolean
  sorts?: readonly CommentSort[]
  repliesSupported?: boolean
  compact?: boolean
}>()
const pageSize = 30
const threadedBatchSize = 100
const fastThreadedBatchSize = 1000
const maxUpstreamPage = 1000
const commentsBody = useTemplateRef<HTMLElement>('commentsBody')
const commentRows = useTemplateRef<HTMLUListElement>('commentRows')
useCatalogCapabilities('commentActions')
const actionKind = computed(() => commentActionKind(props.resource))
const actions = computed(() => {
  const capability = neteaseCommentActions.value
  return props.active &&
    props.platform === 'netease' &&
    capability?.resourceKinds.includes(actionKind.value)
    ? capability
    : undefined
})
const canWrite = computed(
  () => !!actions.value && playbackAccount.value?.comments === true
)
const canReply = computed(() => canWrite.value && actions.value?.reply === true)
const canReplyToNested = computed(
  () => canReply.value && actions.value?.nestedReply === true
)
const editor = reactive({
  // 发布和回复评论共用当前资源内的编辑弹窗。
  open: false,
  // 打开弹窗时记录确切的评论目标，切页后旧弹窗关闭。
  operation: null as CommentOperation | null,
})

// 打开提交操作前检查当前服务和账号能力。
function openCommentAction(
  operation: Exclude<typeof editor.operation, null>
): void {
  if (!canWrite.value || actions.value?.[operation.mode] !== true) return
  if (operation.mode === 'reply' && operation.floor && !canReplyToNested.value)
    return
  editor.operation = operation
  editor.open = true
}

// 用已加载的根楼层和页游标定位用户选择的楼中楼回复。
function replyToNested(
  root: MusicComment,
  reply: MusicComment,
  cursor?: string
): void {
  openCommentAction({
    mode: 'reply',
    comment: reply,
    floor: { id: root.id, cursor },
  })
}

// 换资源或退出时关闭弹窗，避免沿用旧资源的评论状态。
watch(
  [
    () => props.active,
    () => props.platform,
    () => props.resource,
    () => props.id,
    canWrite,
  ],
  () => {
    editor.open = false
  },
  { flush: 'sync' }
)
const sortLabels: Record<CommentSort, string> = {
  latest: '最新',
  hot: '热门',
}
const listLabels: Record<CommentResource, string> = {
  mvs: 'MV 评论',
  tracks: '歌曲评论列表',
  playlists: '歌单评论列表',
}
const sorts = computed<readonly CommentSort[]>(() =>
  props.sorts?.length ? props.sorts : ['latest', 'hot']
)
const sortOptions = computed(() =>
  sorts.value.map(value => ({ value, label: sortLabels[value] }))
)
const showToolbar = computed(
  () =>
    sorts.value.length > 1 ||
    (!!actions.value && (!canWrite.value || actions.value.post === true))
)
const state = reactive({
  // 当前评论排序，平台可用时允许切换。
  sort: sorts.value.includes('latest')
    ? ('latest' as CommentSort)
    : sorts.value[0]!,
  // 评论页码交给同一窗口的分页组件。
  pageNum: 1,
  // 批量读取的最新主评论按列表容量分页，楼中楼另行读取。
  threadedComments: [] as MusicComment[],
  // 保存当前资源和排序的最新接口响应，包含总数和下批游标。
  result: null as CommentPage | null,
  // 读取区域独立显示等待和失败状态。
  status: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  // 原位重试会发起新请求。
  retry: 0,
  // 在后台确认总页数，正文与已读页码可以继续浏览。
  indexingPages: false,
})
const { sort, pageNum, result, status, retry, indexingPages } = toRefs(state)
// 网易云的最新主评论以游标续读，返回的总评论数包含楼中楼。
const cursorPaging = computed(
  () => props.repliesSupported && state.sort === 'latest'
)
const hasMoreThreaded = computed(
  () => cursorPaging.value && Boolean(state.result?.hasMore)
)
// 后台正在续读时只开放完整的已读页。续读失败后仍可正常翻下一页。
const threadedPageCount = computed(() =>
  hasMoreThreaded.value
    ? Math.max(
        1,
        Math.floor(state.threadedComments.length / pageSize) +
          (state.indexingPages ? 0 : 1)
      )
    : Math.ceil(state.threadedComments.length / pageSize)
)
// 未知总数的普通分页只信当前接口返回的下一页状态。
const hasNextPage = computed(
  () => state.result?.pageNum === state.pageNum && state.result.hasMore
)
const pagerMode = computed(() =>
  !cursorPaging.value && state.result?.total == null ? 'cursor' : 'numbered'
)
const paginated = computed(() => {
  const page = state.result
  if (!page) return false
  if (cursorPaging.value) return threadedPageCount.value > 1
  return pagerMode.value === 'cursor'
    ? hasNextPage.value || state.pageNum > 1
    : (page.total ?? 0) > pageSize
})
// 只渲染当前页的主评论，展开后再独立请求对应楼层的回复。
const visibleComments = computed(() => {
  if (!cursorPaging.value) return state.result?.comments ?? []
  const start = (state.pageNum - 1) * pageSize
  return state.threadedComments.slice(start, start + pageSize)
})
// 点赞请求仅在平台能力和当前设备授权同时有效时发起。
const reactionTarget = computed(() => {
  const account = playbackAccount.value
  return account?.comments && actions.value?.like === true
    ? { userId: account.userId, kind: actionKind.value, id: props.id }
    : null
})
const { state: reactions, toggle: toggleReaction } = useCommentReactions(
  reactionTarget,
  commentRows,
  visibleComments
)
let loadedKey = ''
let pageIndexRequest: AbortController | undefined
let pageIndexFailed = false
let indexBatchLimit = fastThreadedBatchSize
const threadedCommentIds = new Set<string>()

// 关闭评论或切换资源时停止后台统计，保留已读页。
function cancelPageIndex(): void {
  pageIndexRequest?.abort()
  pageIndexRequest = undefined
  pageIndexFailed = false
  state.indexingPages = false
}

onBeforeUnmount(cancelPageIndex)

// 更换资源或排序时清空上一份数据和游标，从第一页开始。
function resetComments(): void {
  cancelPageIndex()
  loadedKey = ''
  state.result = null
  state.status = 'idle'
  state.pageNum = 1
  state.threadedComments = []
  threadedCommentIds.clear()
}

// 点选评论排序时按该排序单独加载评论和总数。
function changeSort(value: string): void {
  const order = sorts.value.find(option => option === value)
  if (!order || order === state.sort) return
  state.sort = order
  resetComments()
}

// 校验接口返回的资源平台、批次与每批容量，再交给对应排序读取。
async function fetchComments(
  page: number,
  size: number,
  signal: AbortSignal,
  cursor?: string
): Promise<CommentPage> {
  const { resource, platform, id, repliesSupported } = props
  const data = await getMusicComments(
    resource,
    platform,
    id,
    state.sort,
    page,
    size,
    { threaded: repliesSupported || undefined, cursor },
    signal
  )
  signal.throwIfAborted()
  if (
    data.platform !== platform ||
    data.pageNum !== page ||
    data.pageSize !== size
  )
    throw new Error('音乐服务返回了其他页面的评论。')
  return data
}

// 追加经过校验的一批主评论，重复条目和游标不能推高页数。
function addThreadedBatch(data: CommentPage, cursor?: string): void {
  const additions = new Map(
    data.comments
      .filter(comment => !threadedCommentIds.has(comment.id))
      .map(comment => [comment.id, comment] as const)
  )
  if (
    ((data.hasMore || cursor) && !additions.size) ||
    (data.hasMore && (!data.nextCursor || data.nextCursor === cursor))
  )
    throw new Error('音乐服务未返回可继续读取的评论。')
  for (const id of additions.keys()) threadedCommentIds.add(id)
  state.threadedComments.push(...additions.values())
  state.result = { ...data, total: data.total ?? state.result?.total ?? null }
}

// 同一游标链固定首批容量，歌单每次只读取当前请求的页数。
async function loadThreadedBatch(signal: AbortSignal): Promise<void> {
  const previous = state.result
  const page = (previous?.pageNum ?? 0) + 1
  if (page > maxUpstreamPage)
    throw new Error('已达到音乐服务可读取的评论范围。')
  const cursor = previous?.nextCursor ?? undefined
  const data = await fetchComments(
    page,
    previous?.pageSize ??
      (props.resource === 'playlists' ? pageSize : threadedBatchSize),
    signal,
    cursor
  )
  signal.throwIfAborted()
  addThreadedBatch(data, cursor)
}

// 从第一页试用大批次，只有已读评论逐条对齐才接受新的游标链。
async function expandFirstBatch(signal: AbortSignal): Promise<void> {
  const first = state.result
  if (first?.pageNum !== 1 || first.pageSize !== threadedBatchSize) return
  const desired = Math.max(
    threadedBatchSize,
    first.total ?? fastThreadedBatchSize
  )
  const size = Math.min(desired, indexBatchLimit)
  if (size === threadedBatchSize) return
  try {
    const data = await fetchComments(1, size, signal)
    signal.throwIfAborted()
    if (
      data.comments.length > state.threadedComments.length &&
      state.threadedComments.every(
        (comment, index) => comment.id === data.comments[index]?.id
      )
    )
      addThreadedBatch(data)
  } catch (error) {
    if (
      signal.aborted ||
      !(error instanceof HttpError) ||
      ![408, 422, 504].includes(error.status)
    )
      throw error
    if (error.status === 422) indexBatchLimit = threadedBatchSize
  }
}

// 后台只为歌曲及 MV 计算确切页数，歌单按用户翻页继续请求。
async function indexCommentPages(): Promise<void> {
  if (
    !props.active ||
    props.resource === 'playlists' ||
    !hasMoreThreaded.value ||
    pageIndexRequest ||
    pageIndexFailed
  )
    return
  const request = new AbortController()
  pageIndexRequest = request
  state.indexingPages = true
  try {
    await expandFirstBatch(request.signal)
    if (request.signal.aborted) return
    while (hasMoreThreaded.value) {
      await loadThreadedBatch(request.signal)
      if (request.signal.aborted) return
    }
  } catch (error) {
    if (!request.signal.aborted) {
      pageIndexFailed = true
      notify(
        error instanceof Error ? error.message : '未能统计评论页数。',
        'error'
      )
    }
  } finally {
    if (pageIndexRequest === request) {
      pageIndexRequest = undefined
      state.indexingPages = false
    }
  }
}

// 同个数字 ID 在不同平台可重复，换资源时重置筛选和已加载页。
watch(
  [
    () => props.resource,
    () => props.platform,
    () => props.id,
    () => props.repliesSupported,
    sorts,
  ],
  () => {
    state.sort = sorts.value.includes('latest') ? 'latest' : sorts.value[0]!
    resetComments()
  },
  { flush: 'sync' }
)

// 离开评论或快速翻页时取消请求，迟到的响应不能替换当前页面。
watch(
  [
    () => props.active,
    () => props.resource,
    () => props.platform,
    () => props.id,
    () => props.repliesSupported,
    sort,
    pageNum,
    retry,
  ],
  async (
    [active, resource, platform, id, threaded, order, page, attempt],
    _,
    onCleanup
  ) => {
    if (!active) {
      cancelPageIndex()
      return
    }
    if (props.compact && commentsBody.value) commentsBody.value.scrollTop = 0
    const buffered = cursorPaging.value
    const end = page * pageSize
    const key = JSON.stringify([
      platform,
      resource,
      id,
      threaded,
      order,
      page,
      attempt,
    ])
    const pageIsBuffered =
      state.result &&
      (state.threadedComments.length >= end || !state.result.hasMore)
    if (buffered ? pageIsBuffered : loadedKey === key) {
      state.status = 'ready'
      if (buffered) void indexCommentPages()
      return
    }
    const request = new AbortController()
    onCleanup(() => request.abort())
    state.status = 'loading'
    try {
      if (buffered) {
        do {
          await loadThreadedBatch(request.signal)
          if (request.signal.aborted) return
        } while (hasMoreThreaded.value && state.threadedComments.length < end)
      } else {
        const data = await fetchComments(page, pageSize, request.signal)
        if (request.signal.aborted) return
        state.result = {
          ...data,
          total: data.total ?? state.result?.total ?? null,
        }
      }

      if (buffered && page > Math.max(1, threadedPageCount.value)) {
        state.pageNum = Math.max(1, threadedPageCount.value)
        return
      }
      state.status = 'ready'
      loadedKey = key
      if (buffered) {
        pageIndexFailed = false
        void indexCommentPages()
      }
    } catch (error) {
      if (request.signal.aborted) return
      state.status = 'error'
      notify(error instanceof Error ? error.message : '无法读取评论。', 'error')
    }
  },
  { immediate: true }
)
</script>

<template>
  <!-- 排序和发表留在页头，评论数量与页码贴在滚动区底部。 -->
  <div
    :class="
      compact
        ? 'music-comments-dense flex min-h-0 flex-1 flex-col'
        : 'grid min-h-52 content-start gap-3'
    "
  >
    <header
      v-if="$slots.heading || showToolbar"
      class="min-w-0 shrink-0"
      :class="{
        'comments-header-dense border-b border-white/10 px-4 py-2': compact,
      }"
      data-music-comments-header
    >
      <div
        v-if="$slots.heading"
        class="comments-header-heading min-w-0"
      >
        <slot name="heading" />
      </div>
      <div
        v-if="$slots.close"
        class="comments-header-close"
      >
        <slot name="close" />
      </div>
      <div
        v-if="showToolbar"
        class="comments-header-tools flex flex-wrap items-center justify-between gap-2"
      >
        <SlidingTabs
          v-if="sorts.length > 1"
          class="sort-seg inline-flex w-fit items-center gap-[3px] rounded-full p-[3px]"
          role="group"
          aria-label="评论排序"
          kind="segment"
          arrow-navigation
          :model-value="sort"
          :options="sortOptions"
          @update:model-value="changeSort"
        />
        <BaseButton
          v-if="canWrite && actions?.post === true"
          class="comment-button comment-primary ml-auto"
          icon="pencil"
          @click="openCommentAction({ mode: 'post' })"
        >
          发表评论
        </BaseButton>
        <RouterLink
          v-else-if="actions && !canWrite"
          :to="{
            path: '/connect',
            query: { platform: 'netease', account: 'comments' },
          }"
          class="comment-button comment-access-link ml-auto border border-white/18 bg-white/5"
          data-music-comments-authorize
        >
          开启评论权限
        </RouterLink>
      </div>
    </header>

    <!-- 载入、失败、空态和真实评论在同一内容区显示。 -->
    <div
      ref="commentsBody"
      :class="{
        'panel-scroll min-h-0 flex-1 overflow-y-auto pr-3 pl-4': compact,
      }"
      :tabindex="compact ? 0 : undefined"
      :role="compact ? 'region' : undefined"
      :aria-label="compact ? '评论正文' : undefined"
      :aria-busy="status === 'loading'"
      data-music-comments-list
    >
      <Transition
        name="mv-comments-content"
        mode="out-in"
        :css="motion"
      >
        <div
          v-if="status === 'loading'"
          key="loading"
          class="comment-list-state grid min-h-44 place-content-center justify-items-center gap-3 text-xs text-white/75"
          role="status"
        >
          <span
            class="h-2 w-28 rounded-full bg-white/14"
            :class="{ 'motion-safe:animate-pulse': motion }"
            aria-hidden="true"
          />
          正在加载评论
        </div>
        <div
          v-else-if="status === 'error'"
          key="error"
          class="comment-list-state grid min-h-44 place-content-center justify-items-center gap-3"
        >
          <BaseButton
            class="comment-button border border-white/20"
            @click="retry++"
            >重新加载评论</BaseButton
          >
        </div>
        <p
          v-else-if="!visibleComments.length"
          key="empty"
          class="comment-list-state grid min-h-44 place-content-center text-xs text-white/70"
        >
          暂无评论
        </p>
        <ul
          v-else
          :key="pageNum"
          ref="commentRows"
          class="grid min-w-0 list-none"
          :aria-label="listLabels[resource]"
        >
          <li
            v-for="comment in visibleComments"
            :key="comment.id"
            :data-reaction-id="comment.id"
            class="min-w-0 border-b border-white/9 last:border-b-0"
            :class="compact ? 'py-2.25' : 'py-3'"
          >
            <CommentItem
              :comment="{
                ...comment,
                likeCount:
                  reactions.results.get(comment.id)?.likeCount ??
                  comment.likeCount,
              }"
              :platform="platform"
              :dense="compact"
            >
              <CommentReplies
                v-if="
                  (repliesSupported && comment.replyCount) ||
                  canReply ||
                  reactions.results.has(comment.id)
                "
                :key="platform + ':' + id + ':' + comment.id"
                :platform="platform"
                :id="id"
                :resource="resource"
                :parent-comment-id="comment.id"
                :count="
                  repliesSupported
                    ? (comment.replyCount ?? undefined)
                    : undefined
                "
                :motion="motion"
                :dense="compact"
                :reply-available="canReplyToNested"
                @reply="
                  (reply, cursor) => replyToNested(comment, reply, cursor)
                "
              >
                <div
                  v-if="canReply || reactions.results.has(comment.id)"
                  class="comment-row-controls flex min-w-0 flex-wrap items-center gap-1.5"
                >
                  <CommentReplyButton
                    v-if="canReply"
                    :author="comment.author"
                    @click="openCommentAction({ mode: 'reply', comment })"
                  />
                  <BaseButton
                    v-if="reactions.results.has(comment.id)"
                    icon="thumbs-up"
                    class="comment-button comment-row-action"
                    :aria-label="`${reactions.results.get(comment.id)?.liked ? '取消点赞' : '点赞'} ${comment.author} 的评论`"
                    :aria-pressed="reactions.results.get(comment.id)?.liked"
                    :loading="reactions.writing.has(comment.id)"
                    @click="toggleReaction(comment.id)"
                    >{{
                      reactions.results.get(comment.id)?.liked
                        ? '已点赞'
                        : '点赞'
                    }}</BaseButton
                  >
                </div>
              </CommentReplies>
            </CommentItem>
          </li>
        </ul>
      </Transition>
    </div>
    <CommentActionDialog
      v-if="editor.operation"
      v-model="editor.open"
      :operation="editor.operation"
      :kind="actionKind"
      :resource-id="id"
    />

    <!-- 统计中继续显示可访问的页码，完成后直接显示真实末页数字。 -->
    <div
      v-if="result && ((result.total ?? 0) > 0 || paginated || indexingPages)"
      class="comment-pagination flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1"
      :class="compact ? 'panel-actions' : 'border-t border-white/10 pt-2'"
      data-music-comments-footer
    >
      <p
        v-if="result.total != null && result.total > 0"
        class="text-xs leading-4 font-semibold text-white/75"
      >
        {{ result.total.toLocaleString('zh-CN') }} 条评论
      </p>
      <span
        v-if="indexingPages"
        class="sr-only"
        role="status"
        >正在统计总页数</span
      >
      <PaginationBar
        v-if="paginated"
        v-model:current="pageNum"
        page-key="mv-comments"
        :mode="pagerMode"
        :total="cursorPaging ? null : result.total"
        :page-count="cursorPaging ? threadedPageCount : undefined"
        :page-size="pageSize"
        :has-next="hasNextPage"
        :continues="hasMoreThreaded"
        :disabled="status === 'loading'"
        :compact="compact"
        unit="条评论"
      />
    </div>
  </div>
</template>

<style scoped>
.music-comments-dense {
  container: comment-panel / inline-size;
}
.comments-header-dense {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  grid-template-areas: 'heading tools close';
  align-items: center;
  gap: 4px 8px;
}
.comments-header-dense .comments-header-heading {
  grid-area: heading;
}
.comments-header-dense .comments-header-tools {
  grid-area: tools;
}
.comments-header-dense .comments-header-close {
  grid-area: close;
}
@container comment-panel (max-width: 25rem) {
  .comments-header-dense:has(.comments-header-tools) {
    grid-template-areas: 'heading heading close' 'tools tools tools';
  }
}
.comment-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  border-radius: 999px;
  padding-inline: 12px;
  color: rgb(255 255 255 / 84%);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.25;
  text-decoration: none;
  transition:
    color 160ms ease,
    background-color 160ms ease,
    border-color 160ms ease;
}
.comment-button:where(:not(:disabled):hover) {
  background-color: rgb(255 255 255 / 11%);
  color: white;
}
.comment-primary {
  color: #14141c;
  background-color: rgb(255 255 255 / 94%);
}
.comment-primary:hover {
  color: #14141c;
  background-color: white;
}
.liquid-win .comment-primary {
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 96%),
    rgb(232 247 250 / 78%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 90%);
}
.liquid-win .comment-access-link {
  border-color: rgb(255 255 255 / 28%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 13%);
}
.comment-button:focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 1px;
}
.comment-button:disabled {
  opacity: 0.5;
}
.comment-row-action {
  min-height: 28px;
  padding-inline: 8px;
  color: rgb(255 255 255 / 75%);
}
.comment-row-action[aria-pressed='true'] {
  color: var(--color-emerald-200);
}
.comment-pagination :deep(.pager) {
  margin: 0;
}
.comment-pagination :deep(.pg-total) {
  display: none;
}
.music-comments-dense .panel-actions {
  min-height: 50px;
  padding-block: 6px;
}
.music-comments-dense .comment-pagination :deep(.pg-btn) {
  min-width: 32px;
  min-height: 32px;
}
.music-comments-dense .comment-list-state {
  min-height: 100%;
}
.mv-comments-content-enter-active,
.mv-comments-content-leave-active {
  transition: opacity 180ms ease;
}
.mv-comments-content-enter-from,
.mv-comments-content-leave-to {
  opacity: 0;
}
.calm .comment-button {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .comment-button,
  .mv-comments-content-enter-active,
  .mv-comments-content-leave-active {
    transition: none;
  }
}
</style>
