<script setup lang="ts">
import type { MusicPlatform } from '@/api'
import type { MusicComment } from '@/api/comments'
import type { CommentThreadNode } from '@/components/player/comments/comment-thread'
import CommentItem from '@/components/player/comments/comment-item.vue'
import CommentReplyButton from '@/components/player/comments/comment-reply-button.vue'

defineOptions({ name: 'CommentReplyList' })
withDefaults(
  defineProps<{
    nodes: CommentThreadNode[]
    platform: MusicPlatform
    depth?: number
    dense?: boolean
    replyAvailable?: boolean
  }>(),
  { depth: 0 }
)
const emit = defineEmits<{
  reply: [event: MouseEvent, comment: MusicComment]
}>()
</script>

<template>
  <!-- 回复关系保留在列表语义和引用里，只为第一层子回复留出少量缩进。 -->
  <ul
    class="grid min-w-0 list-none gap-2.5"
    :class="
      depth === 0 ? 'py-1.5' : depth === 1 ? 'comment-nested mt-3' : 'mt-3'
    "
    :aria-label="depth === 0 ? '回复列表' : '下级回复'"
  >
    <li
      v-for="node in nodes"
      :key="node.comment.id"
      class="min-w-0"
      :data-comment-reply-id="node.comment.id"
    >
      <CommentItem
        :comment="node.comment"
        :platform="platform"
        :dense="dense"
        compact
      >
        <div
          v-if="replyAvailable"
          class="comment-row-controls"
        >
          <CommentReplyButton
            :author="node.comment.author"
            @click="emit('reply', $event, node.comment)"
          />
        </div>
      </CommentItem>
      <CommentReplyList
        v-if="node.children.length"
        :nodes="node.children"
        :platform="platform"
        :depth="depth + 1"
        :dense="dense"
        :reply-available="replyAvailable"
        @reply="(event, comment) => emit('reply', event, comment)"
      />
    </li>
  </ul>
</template>

<style scoped>
.comment-nested {
  padding-inline-start: clamp(0px, 10cqi - 24px, 16px);
}
</style>
