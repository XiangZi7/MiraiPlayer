<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, useId, watch } from 'vue'
import type { MusicComment } from '@/api/comments'
import { commentLike, submitComment, type CommentActionKind } from '@/api/comment-actions'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { notify } from '@/services/notification'
import { playbackAccount, playbackRevision } from '@/services/player/playback-session'

type Operation = { mode: 'post' } | { mode: 'reply' | 'like'; comment: MusicComment }
const props = defineProps<{ kind: CommentActionKind; resourceId: string; operation: Operation | null }>()
const open = defineModel<boolean>({ default: false })
const emit = defineEmits<{ liked: [id: string, count: number | null] }>()
const titleId = useId()
const descriptionId = useId()
const maxCommentLength = 500
const state = reactive({
  // 草稿只存在当前账号和资源的弹窗中。
  content: '',
  // 点赞状态以账号读取返回为准，空值表示尚未确认。
  liked: null as boolean | null,
  // 点赞状态读取时展示内容区等待反馈。
  reading: false,
  // 提交与读回结果期间禁止重复操作。
  submitting: false,
})
let request: AbortController | undefined
const account = computed(() => playbackAccount.value?.comments ? playbackAccount.value : null)
const content = computed(() => state.content.trim())
const count = computed(() => Array.from(content.value).length)
const title = computed(() => props.operation?.mode === 'like' ? '网易云评论点赞' :
  props.operation?.mode === 'reply' ? '回复网易云评论' : '发表网易云评论')
const buttonClass = 'imp-pick min-h-8 rounded-full border border-white/20 px-3 text-xs font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2'

// 当前资源或账号变化后，停止旧请求并释放旧草稿。
function reset(): void {
  request?.abort()
  request = undefined
  Object.assign(state, { content: '', liked: null, reading: false, submitting: false })
}

// 点赞弹窗打开后按需读取单条状态，点赞按钮等待平台确认后才开放。
async function readReaction(): Promise<void> {
  const current = account.value
  const operation = props.operation
  if (!open.value || !current || operation?.mode !== 'like' || request) return
  const currentRequest = new AbortController()
  request = currentRequest
  state.reading = true
  try {
    const result = await commentLike({ userId: current.userId, kind: props.kind, id: props.resourceId, parent: operation.comment.id }, currentRequest.signal)
    if (!currentRequest.signal.aborted) state.liked = result.liked
  } catch (error) {
    if (!currentRequest.signal.aborted) notify(error instanceof Error ? error.message : '读取点赞状态失败。', 'error')
  } finally {
    if (request === currentRequest) {
      request = undefined
      state.reading = false
    }
  }
}

watch([open, () => props.operation], ([show]) => {
  reset()
  if (show) void readReaction()
}, { flush: 'sync', immediate: true })
watch([playbackRevision, () => props.kind, () => props.resourceId], () => {
  if (open.value) open.value = false
}, { flush: 'sync' })
onBeforeUnmount(reset)

// 提交给上游后再更新界面；结果不明时保留草稿并允许读取平台状态。
async function submit(): Promise<void> {
  const current = account.value
  const operation = props.operation
  if (!open.value || !current || !operation || request) return
  if (operation.mode === 'like' ? state.liked === null : count.value === 0 || count.value > maxCommentLength) return
  const target = { userId: current.userId, kind: props.kind, id: props.resourceId }
  const currentRequest = new AbortController()
  request = currentRequest
  state.submitting = true
  const reaction = operation.mode === 'like' ? state.liked : null
  try {
    if (operation.mode === 'like') {
      const result = await commentLike({ ...target, parent: operation.comment.id }, currentRequest.signal, !reaction)
      currentRequest.signal.throwIfAborted()
      state.liked = result.liked
      emit('liked', result.commentId, result.likeCount)
      notify(result.liked ? '已确认点赞' : '已确认取消点赞')
    } else {
      const body = { ...target, parent: operation.mode === 'reply' ? operation.comment.id : undefined, content: content.value }
      await submitComment(body, currentRequest.signal)
      currentRequest.signal.throwIfAborted()
      notify('平台已接收提交，公开显示以网易云为准。')
      open.value = false
    }
  } catch (error) {
    if (currentRequest.signal.aborted) return
    if (operation.mode === 'like') state.liked = null
    notify(error instanceof Error ? error.message : '提交评论操作失败。', 'error')
  } finally {
    if (request === currentRequest) {
      request = undefined
      state.submitting = false
    }
  }
}
</script>

<template>
  <BaseDialog v-model="open" :labelled-by="titleId" :described-by="descriptionId">
    <form class="flex max-h-[calc(100dvh-34px)] min-h-0 flex-col" @submit.prevent="submit">
      <div class="panel-scroll grid min-h-24 gap-3 overflow-y-auto px-5 py-4">
        <h2 :id="titleId" class="m-0 text-base font-bold">{{ title }}</h2>
        <p :id="descriptionId" class="m-0 break-words text-xs text-white/70">{{ account?.displayName || '网易云账号' }} · UID {{ account?.userId }}</p>
        <p v-if="operation?.mode === 'reply'" class="m-0 line-clamp-3 text-xs text-white/75">回复 {{ operation.comment.author }} · {{ operation.comment.content }}</p>
        <div v-if="operation?.mode === 'like'" class="grid min-h-16 content-center justify-items-center gap-2 text-sm" role="status">
          <span v-if="state.reading">正在核对点赞状态…</span>
          <span v-else-if="state.liked !== null">{{ state.liked ? '已点赞' : '尚未点赞' }}</span>
          <BaseButton v-else :class="buttonClass" @click="readReaction">重新读取点赞状态</BaseButton>
        </div>
        <label v-else class="grid min-w-0 gap-2 text-xs text-white/80">
          <span>{{ operation?.mode === 'reply' ? '回复内容' : '评论内容' }}</span>
          <textarea v-model="state.content" :disabled="state.submitting" rows="4" maxlength="1000"
            class="min-h-20 w-full resize-y rounded-xl border border-white/18 bg-black/20 px-3 py-2 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-white" />
          <span class="justify-self-end tabular-nums" :class="{ 'text-red-200': count > maxCommentLength }">{{ count }} / {{ maxCommentLength }}</span>
        </label>
      </div>
      <div class="panel-actions flex shrink-0 flex-wrap justify-end gap-2 px-5 py-2">
        <BaseButton :class="buttonClass" @click="open = false">关闭</BaseButton>
        <BaseButton type="submit" :class="buttonClass" :loading="state.submitting"
          :disabled="operation?.mode === 'like' ? state.liked === null : count === 0 || count > maxCommentLength">
          {{ operation?.mode === 'like' ? state.liked ? '取消点赞' : '点赞' : operation?.mode === 'reply' ? '提交回复' : '提交评论' }}
        </BaseButton>
      </div>
    </form>
  </BaseDialog>
</template>
