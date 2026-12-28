<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import type { MusicPlatform } from '@/api'
import {
  getMusicCommentReplies,
  type CommentResource,
  type MusicComment,
} from '@/api/comments'
import BaseButton from '@/components/ui/BaseButton.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import CommentReplyList from '@/components/player/comments/comment-reply-list.vue'
import { buildCommentThread } from '@/components/player/comments/comment-thread'

const props = defineProps<{
  resource: CommentResource
  platform: MusicPlatform
  id: string
  parentCommentId: string
  count?: number
  motion: boolean
  dense?: boolean
  replyAvailable?: boolean
}>()
const emit = defineEmits<{
  reply: [event: MouseEvent, comment: MusicComment, cursor?: string]
  collapse: []
}>()
const regionId = useId()
const toggle = useTemplateRef<InstanceType<typeof BaseButton>>('toggle')
const state = reactive({
  // 用户是否展开当前楼层。
  open: false,
  // 按平台给出的顺序保存已加载的楼中楼。
  replies: [] as MusicComment[],
  // 每条回复来自已经核对的楼层页，保留该页游标以便提交前重新验证。
  replyCursors: new Map<string, string | undefined>(),
  // 下一页使用平台的游标，空值表示没有下一页。
  nextCursor: null as string | null,
  // 第一页成功后再次展开可复用结果。
  loaded: false,
  // 查询中可折叠并取消请求。
  pending: false,
  // 请求出错时在当前楼层提供重试。
  failed: false,
})
let request: AbortController | undefined
// 展开楼层后，用已加载的回复和明确的引用对象还原会话层级。
const conversation = computed(() => buildCommentThread(state.replies))
const resourceKeys = {
  mvs: 'mvId',
  tracks: 'trackId',
  playlists: 'playlistId',
} as const

// 紧凑视图只展示回复数，完整操作名仍供提示和读屏使用。
const toggleLabel = computed(() =>
  state.open
    ? '收起回复'
    : '查看 ' + props.count?.toLocaleString('zh-CN') + ' 条回复'
)

// 折叠、离开或换评论时作废回复请求。
function cancelRequest(): void {
  request?.abort()
  request = undefined
  state.pending = false
}

// 新线程只保留各自的展开展示和分页进度。
watch(
  [
    () => props.resource,
    () => props.platform,
    () => props.id,
    () => props.parentCommentId,
  ],
  () => {
    cancelRequest()
    state.open = false
    state.replies = []
    state.replyCursors.clear()
    state.loaded = false
    state.failed = false
    state.nextCursor = null
  },
  { flush: 'sync' }
)
onBeforeUnmount(cancelRequest)

// 首次展开和加载更多共用实际游标并去除分页边界的重复回复。
async function loadReplies(advance = false): Promise<void> {
  if (!state.open || state.pending || (state.loaded && !state.nextCursor))
    return
  const cursor = state.nextCursor ?? undefined
  const current = new AbortController()
  request = current
  state.pending = true
  state.failed = false
  const { resource, platform, id, parentCommentId } = props
  try {
    const result = await getMusicCommentReplies(
      resource,
      platform,
      id,
      parentCommentId,
      cursor,
      current.signal
    )
    if (current.signal.aborted) return
    if (
      result.platform !== platform ||
      result[resourceKeys[resource]] !== id ||
      result.parentCommentId !== parentCommentId
    )
      throw new Error('评论线程不匹配')
    const seen = new Set([
      parentCommentId,
      ...state.replies.map(reply => reply.id),
    ])
    for (const reply of result.replies) {
      if (seen.has(reply.id)) continue
      seen.add(reply.id)
      state.replies.push(reply)
      state.replyCursors.set(reply.id, cursor)
    }
    state.nextCursor =
      result.hasMore && result.nextCursor && result.nextCursor !== cursor
        ? result.nextCursor
        : null
    state.loaded = true
    if (advance && !state.nextCursor) {
      await nextTick()
      if (
        state.open &&
        !current.signal.aborted &&
        document.activeElement === document.body
      )
        (toggle.value?.$el as HTMLButtonElement | undefined)?.focus({
          preventScroll: true,
        })
    }
  } catch {
    if (!current.signal.aborted) state.failed = true
  } finally {
    if (request === current) {
      request = undefined
      state.pending = false
    }
  }
}

// 展开按钮保留焦点，收起时允许立即取消仍在准备的页面。
function toggleReplies(): void {
  state.open = !state.open
  if (!state.open) {
    cancelRequest()
    emit('collapse')
  } else if (!state.loaded) void loadReplies()
}
</script>

<template>
  <!-- 楼层按实际回复关系展开，加载更多沿用公共分页胶囊。 -->
  <div class="contents">
    <slot />
    <BaseButton
      v-if="count"
      ref="toggle"
      class="mv-reply-action mv-reply-toggle"
      :class="{ 'mv-reply-toggle-dense': dense }"
      :aria-expanded="state.open"
      :aria-label="toggleLabel"
      :title="dense ? toggleLabel : undefined"
      :aria-controls="regionId"
      @click="toggleReplies"
    >
      <Icon
        v-if="dense"
        :icon="uiIcons['message-circle-more']"
        class="size-3.5"
        aria-hidden="true"
      />
      <svg
        v-else
        class="size-3.5"
        :class="{ 'rotate-180': state.open }"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="m4 6 4 4 4-4" />
      </svg>
      {{ dense ? count.toLocaleString('zh-CN') : toggleLabel }}
    </BaseButton>
    <Transition
      name="mv-reply-panel"
      :css="motion"
    >
      <div
        v-if="count"
        v-show="state.open"
        :id="regionId"
        class="mv-reply-panel order-2 grid min-w-0 basis-full gap-1.5 rounded-[14px] px-3 py-1.5"
        role="region"
        aria-label="评论回复"
        :aria-busy="state.pending"
        :inert="!state.open"
        data-mv-comment-replies
      >
        <CommentReplyList
          v-if="conversation.length"
          :nodes="conversation"
          :platform="platform"
          :dense="dense"
          :reply-available="replyAvailable && state.open"
          @reply="
            (event, reply) =>
              emit('reply', event, reply, state.replyCursors.get(reply.id))
          "
        />
        <p
          v-else-if="state.pending"
          class="grid min-h-16 place-items-center text-xs text-white/68"
          role="status"
        >
          正在加载回复
        </p>
        <p
          v-else-if="state.loaded"
          class="px-2 py-3 text-xs text-white/68"
        >
          暂无回复
        </p>
        <BaseButton
          v-if="state.failed"
          class="mv-reply-action justify-self-start"
          @click="loadReplies()"
          >重试加载回复</BaseButton
        >
        <PaginationBar
          v-else-if="state.nextCursor"
          class="justify-self-start"
          :page-key="resource + '-replies-' + parentCommentId"
          mode="load-more"
          unit="条回复"
          has-next
          :loading="state.pending"
          compact
          @more="loadReplies(true)"
        />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.mv-reply-action {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  min-height: 28px;
  padding-inline: 0.55rem;
  border-radius: 999px;
  color: var(--flyout-accent, #bbdbff);
  font-size: 0.75rem;
  font-weight: 600;
  transition:
    background-color 150ms ease,
    color 150ms ease;
}
.mv-reply-action:not(:disabled):hover {
  background: rgb(255 255 255 / 11%);
  color: white;
}
.mv-reply-action:focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 1px;
}
.mv-reply-toggle-dense {
  min-height: 24px;
  padding-inline: 6px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.mv-reply-toggle[aria-expanded='true'] {
  background: rgb(255 255 255 / 7%);
}
.liquid-win .mv-reply-toggle[aria-expanded='true'] {
  background: linear-gradient(
    155deg,
    rgb(240 252 255 / 15%),
    rgb(255 255 255 / 4%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 19%);
}
.mv-reply-toggle svg {
  transition: transform 160ms ease;
}
.mv-reply-panel {
  background: rgb(255 255 255 / 5%);
}
.liquid-win .mv-reply-panel {
  background: linear-gradient(
    150deg,
    rgb(228 246 255 / 10%),
    rgb(228 246 255 / 4%)
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 10%);
}
.mv-reply-panel-enter-active,
.mv-reply-panel-leave-active {
  transition:
    opacity 175ms ease,
    transform 175ms ease;
}
.mv-reply-panel-enter-from,
.mv-reply-panel-leave-to {
  opacity: 0;
  transform: translateY(-3px);
}
.calm :is(.mv-reply-action, .mv-reply-toggle svg) {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  :is(
    .mv-reply-action,
    .mv-reply-toggle svg,
    .mv-reply-panel-enter-active,
    .mv-reply-panel-leave-active
  ) {
    transition: none;
  }
}
</style>
