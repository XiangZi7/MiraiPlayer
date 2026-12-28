<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  useId,
  useTemplateRef,
} from 'vue'
import type { MusicComment } from '@/api/comments'
import { submitComment, type CommentActionKind } from '@/api/comment-actions'
import BaseButton from '@/components/ui/BaseButton.vue'
import { notify } from '@/services/notification'
import { playbackAccount } from '@/services/player/playback-session'

export type CommentOperation =
  | { mode: 'post' }
  | {
      mode: 'reply'
      comment: MusicComment
      floor?: { id: string; cursor?: string }
    }
const props = defineProps<{
  kind: CommentActionKind
  resourceId: string
  operation: CommentOperation
}>()
const emit = defineEmits<{ close: [] }>()
const input = useTemplateRef<HTMLTextAreaElement>('input')
const counterId = useId()
const maxCommentLength = 500
const draft = defineModel<string>({ default: '' })
const state = reactive({
  // 提交与读回结果期间禁止重复操作。
  submitting: false,
})
let request: AbortController | undefined
const account = computed(() =>
  playbackAccount.value?.comments ? playbackAccount.value : null
)
const content = computed(() => draft.value.trim())
const count = computed(() => Array.from(content.value).length)
const replying = computed(() => props.operation.mode === 'reply')
const label = computed(() =>
  props.operation.mode === 'reply'
    ? '回复 @' + props.operation.comment.author
    : '发表评论'
)
const disabled = computed(
  () => !account.value || count.value === 0 || count.value > maxCommentLength
)

// 在原评论处打开后保持输入焦点，只有超出可见区域才移动滚动条。
function focus(): void {
  input.value?.focus({ preventScroll: true })
  input.value?.form?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
}
onMounted(focus)
onBeforeUnmount(() => request?.abort())
defineExpose({ focus, submitting: computed(() => state.submitting) })

// 普通回车留给换行和输入法，组合键沿用表单的提交校验。
function submitShortcut(event: KeyboardEvent): void {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    !(event.ctrlKey || event.metaKey)
  )
    return
  event.preventDefault()
  void submit()
}

// 提交平台后核对回执；结果不明时保留草稿，不自动重发。
async function submit(): Promise<void> {
  const current = account.value
  const operation = props.operation
  if (!current || request || disabled.value) return
  const target = {
    userId: current.userId,
    kind: props.kind,
    id: props.resourceId,
  }
  const currentRequest = new AbortController()
  request = currentRequest
  state.submitting = true
  try {
    await submitComment(
      {
        ...target,
        parent: operation.mode === 'reply' ? operation.comment.id : undefined,
        rootCommentId:
          operation.mode === 'reply' ? operation.floor?.id : undefined,
        replyCursor:
          operation.mode === 'reply' ? operation.floor?.cursor : undefined,
        content: content.value,
      },
      currentRequest.signal
    )
    currentRequest.signal.throwIfAborted()
    notify('平台已接收提交，公开显示以网易云为准。')
    emit('close')
  } catch (error) {
    if (currentRequest.signal.aborted) return
    notify(
      error instanceof Error ? error.message : '提交评论操作失败。',
      'error'
    )
  } finally {
    if (request === currentRequest) {
      request = undefined
      state.submitting = false
    }
  }
}
</script>

<template>
  <!-- 发表与回复共用输入、字数和操作行，原评论始终保留在输入区上方。 -->
  <form
    data-comment-editor
    class="comment-composer my-2.5 flex min-w-0 flex-col gap-2 rounded-2xl border p-2.5"
    :aria-label="label"
    :aria-busy="state.submitting"
    @submit.prevent="submit"
    @keydown.stop
  >
    <div class="flex min-w-0 items-center justify-between gap-2 px-1 text-xs/4">
      <span
        class="min-w-0 truncate font-semibold text-sky-200"
        :data-tooltip="label"
        data-tooltip-overflow
        >{{ label }}</span
      >
      <span
        class="max-w-[45%] truncate text-white/55"
        :title="'网易云账号 · UID ' + account?.userId"
      >
        {{ account?.displayName || '网易云账号' }}
        <span class="sr-only">UID {{ account?.userId }}</span>
      </span>
    </div>
    <textarea
      ref="input"
      v-model="draft"
      :readonly="state.submitting"
      :aria-label="label"
      :aria-describedby="counterId"
      :aria-invalid="count > maxCommentLength"
      aria-keyshortcuts="Control+Enter Meta+Enter"
      :placeholder="replying ? '写下你的回复…' : '分享你的感受…'"
      rows="2"
      maxlength="1000"
      class="panel-scroll min-h-11 w-full resize-none bg-transparent px-1 text-sm/5.5 font-normal text-white outline-none placeholder:text-white/45"
      @keydown.enter="submitShortcut"
    />
    <div class="flex flex-wrap items-center justify-end gap-1.5">
      <span
        :id="counterId"
        class="mr-auto pl-1 text-[11px] tabular-nums"
        :class="count > maxCommentLength ? 'text-rose-200' : 'text-white/55'"
        >{{ count }} / {{ maxCommentLength }}</span
      >
      <BaseButton
        class="h-8 rounded-full px-2.5 text-xs font-medium text-white/75 hover:bg-white/10"
        :disabled="state.submitting"
        @click="emit('close')"
        >取消</BaseButton
      >
      <BaseButton
        type="submit"
        class="inline-flex h-8 items-center justify-center gap-1.5 rounded-full bg-white px-3.5 text-xs font-semibold text-slate-950 hover:bg-sky-100"
        :loading="state.submitting"
        :disabled="disabled"
        :aria-label="replying ? '提交回复' : '提交评论'"
        title="发送 (Ctrl + Enter)"
        >{{ replying ? '回复' : '发表' }}</BaseButton
      >
    </div>
  </form>
</template>

<style scoped>
.comment-composer {
  scroll-margin-block: 12px;
  background: rgb(255 255 255 / 6%);
  border-color: rgb(255 255 255 / 10%);
}
.liquid-win .comment-composer {
  background: linear-gradient(
    155deg,
    rgb(223 246 255 / 12%),
    rgb(227 242 255 / 4%)
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 15%);
}
.comment-composer:focus-within {
  border-color: rgb(167 216 255 / 52%);
}
.comment-composer textarea {
  field-sizing: content;
  max-height: min(136px, 22vh);
  outline: none;
}
.comment-composer button:disabled {
  opacity: 0.48;
}
.comment-composer button:focus-visible {
  outline: 2px solid var(--flyout-accent, white);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: no-preference) {
  body:not(.calm) .comment-composer button {
    transition:
      opacity 150ms ease,
      background-color 150ms ease;
  }
}
</style>
