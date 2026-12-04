<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, useId, watch } from 'vue'
import type { MusicComment } from '@/api/comments'
import { submitComment, type CommentActionKind } from '@/api/comment-actions'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { notify } from '@/services/notification'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'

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
  operation: CommentOperation | null
}>()
const open = defineModel<boolean>({ default: false })
const titleId = useId()
const descriptionId = useId()
const maxCommentLength = 500
const state = reactive({
  // 草稿只存在当前账号和资源的弹窗中。
  content: '',
  // 提交与读回结果期间禁止重复操作。
  submitting: false,
})
let request: AbortController | undefined
const account = computed(() =>
  playbackAccount.value?.comments ? playbackAccount.value : null
)
const content = computed(() => state.content.trim())
const count = computed(() => Array.from(content.value).length)
const title = computed(() =>
  props.operation?.mode === 'reply' ? '回复网易云评论' : '发表网易云评论'
)
const buttonClass =
  'imp-pick min-h-8 rounded-full border border-white/20 px-3 text-xs font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2'

// 当前资源或账号变化后，停止旧请求并释放旧草稿。
function reset(): void {
  request?.abort()
  request = undefined
  Object.assign(state, { content: '', submitting: false })
}

watch([open, () => props.operation], reset, { flush: 'sync' })
watch(
  [playbackRevision, () => props.kind, () => props.resourceId],
  () => {
    if (open.value) open.value = false
  },
  { flush: 'sync' }
)
onBeforeUnmount(reset)

// 提交平台后核对回执；结果不明时保留草稿，不自动重发。
async function submit(): Promise<void> {
  const current = account.value
  const operation = props.operation
  if (!open.value || !current || !operation || request) return
  if (count.value === 0 || count.value > maxCommentLength) return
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
    open.value = false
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
  <BaseDialog
    v-model="open"
    :labelled-by="titleId"
    :described-by="descriptionId"
  >
    <form
      class="flex max-h-[calc(100dvh-34px)] min-h-0 flex-col"
      @submit.prevent="submit"
    >
      <div class="panel-scroll grid min-h-24 gap-3 overflow-y-auto px-5 py-4">
        <h2
          :id="titleId"
          class="m-0 text-base font-bold"
        >
          {{ title }}
        </h2>
        <p
          :id="descriptionId"
          class="m-0 text-xs break-words text-white/70"
        >
          {{ account?.displayName || '网易云账号' }} · UID {{ account?.userId }}
        </p>
        <p
          v-if="operation?.mode === 'reply'"
          class="m-0 line-clamp-3 text-xs text-white/75"
        >
          回复 {{ operation.comment.author }} · {{ operation.comment.content }}
        </p>
        <label class="grid min-w-0 gap-2 text-xs text-white/80">
          <span>{{
            operation?.mode === 'reply' ? '回复内容' : '评论内容'
          }}</span>
          <textarea
            v-model="state.content"
            :disabled="state.submitting"
            rows="4"
            maxlength="1000"
            class="min-h-20 w-full resize-y rounded-xl border border-white/18 bg-black/20 px-3 py-2 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-white"
          />
          <span
            class="justify-self-end tabular-nums"
            :class="{ 'text-red-200': count > maxCommentLength }"
            >{{ count }} / {{ maxCommentLength }}</span
          >
        </label>
      </div>
      <div
        class="panel-actions flex shrink-0 flex-wrap justify-end gap-2 px-5 py-2"
      >
        <BaseButton
          :class="buttonClass"
          @click="open = false"
          >关闭</BaseButton
        >
        <BaseButton
          type="submit"
          :class="buttonClass"
          :loading="state.submitting"
          :disabled="count === 0 || count > maxCommentLength"
        >
          {{ operation?.mode === 'reply' ? '提交回复' : '提交评论' }}
        </BaseButton>
      </div>
    </form>
  </BaseDialog>
</template>
