<script setup lang="ts">
import type { MusicPlatform } from '@/api'
import type { CommentThreadNode } from '@/components/player/comments/comment-thread'
import CommentItem from '@/components/player/comments/comment-item.vue'

defineOptions({ name: 'CommentReplyList' })
withDefaults(
  defineProps<{
    nodes: CommentThreadNode[]
    platform: MusicPlatform
    depth?: number
    dense?: boolean
  }>(),
  { depth: 0 }
)
</script>

<template>
  <!-- 按真实回复关系嵌套列表，窄窗只叠加两级缩进。 -->
  <ul
    class="grid min-w-0 list-none gap-3"
    :class="
      depth === 0
        ? 'py-1.5'
        : depth <= 2
          ? 'comment-nested mt-3 border-l pl-2.5 sm:pl-3.5'
          : 'mt-3'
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
      />
      <CommentReplyList
        v-if="node.children.length"
        :nodes="node.children"
        :platform="platform"
        :depth="depth + 1"
        :dense="dense"
      />
    </li>
  </ul>
</template>

<style scoped>
.comment-nested {
  border-inline-start-color: rgb(255 255 255 / 15%);
  margin-inline-start: 0.85rem;
}
.liquid-win .comment-nested {
  border-inline-start-color: rgb(224 245 255 / 25%);
}
</style>
