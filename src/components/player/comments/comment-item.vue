<script setup lang="ts">
import { computed } from 'vue'
import type { MusicPlatform } from '@/api'
import type { MusicComment } from '@/api/comments'
import CommentText from '@/components/player/comments/comment-text.vue'

const props = defineProps<{
  comment: MusicComment
  platform: MusicPlatform
  compact?: boolean
  dense?: boolean
}>()
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})
// 将当前评论的时间戳显示为本地日期。
const date = computed(() => {
  const value = props.comment.createdAt
  if (value == null || !Number.isFinite(value)) return ''
  const time = new Date(value)
  return Number.isNaN(time.valueOf()) ? '' : dateFormat.format(time)
})
// 只展示平台提供的公开属地名称，排除地址或无效对象。
const location = computed(() => {
  const value = props.comment.ipLocation
  if (typeof value !== 'string') return null
  const label = value.trim()
  return /^\p{L}[\p{L} .·'’-]{0,63}$/u.test(label) ? label : null
})

// 头像加载失败时显示文字头像，保留所占空间。
function hideAvatar(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  image.hidden = true
}
</script>

<template>
  <!-- 主评论与楼中楼共用正文、引用关系及平台元数据。 -->
  <article class="flex min-w-0 items-start gap-2.5" :class="{ 'dense-comment': dense }">
    <div
      class="relative grid shrink-0 place-items-center overflow-hidden rounded-full border border-white/12 bg-white/10 text-xs text-white/75"
      :class="compact || dense ? 'size-7' : 'size-8'"
      aria-hidden="true"
    >
      {{ Array.from(comment.author)[0] || '♪' }}
      <img
        v-if="comment.avatarUrl"
        :key="comment.avatarUrl"
        :src="comment.avatarUrl"
        alt=""
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        class="absolute inset-0 size-full object-cover"
        @error="hideAvatar"
      />
    </div>
    <div class="comment-copy min-w-0 flex-1">
      <div class="comment-author flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <p
          class="truncate text-xs font-semibold text-white/92"
          :title="comment.author"
        >
          {{ comment.author }}
        </p>
        <span
          v-if="comment.replyTo?.author"
          class="min-w-0 text-xs wrap-anywhere text-white/64"
          data-mv-reply-target
          >回复 @{{ comment.replyTo.author }}</span
        >
      </div>
      <blockquote
        v-if="!compact && comment.replyTo?.content"
        class="mt-1.5 line-clamp-2 rounded-md border-l-2 border-white/18 bg-white/5 px-2 py-1 text-xs leading-5 wrap-anywhere text-white/66"
      >
        <CommentText
          :platform="platform"
          :text="comment.replyTo.content"
        />
      </blockquote>
      <p
        class="text-[13px] wrap-anywhere whitespace-pre-wrap text-white/85"
        :class="dense ? 'mt-0.5 leading-[1.45]' : 'mt-1 leading-[1.55]'"
      >
        <CommentText
          :platform="platform"
          :text="comment.content"
        />
      </p>
      <p
        v-if="date || location || comment.likeCount != null"
        class="comment-meta flex flex-wrap items-center gap-x-3 text-[11px] text-white/60"
        :class="dense ? 'mt-0.5 gap-y-0.5 leading-4' : 'mt-1.5 gap-y-1'"
      >
        <span v-if="date">{{ date }}</span>
        <span
          v-if="location"
          class="min-w-0 wrap-anywhere"
          data-mv-comment-location
          >IP 属地 {{ location }}</span
        >
        <span v-if="comment.likeCount != null"
          >{{ comment.likeCount.toLocaleString('zh-CN') }} 赞</span
        >
      </p>
      <slot />
    </div>
  </article>
</template>

<style scoped>
.dense-comment {
  container: dense-comment / inline-size;
}
@container dense-comment (min-width: 300px) {
  .comment-copy {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    column-gap: 0.5rem;
  }
  .comment-copy > :not(.comment-author, .comment-meta) {
    grid-column: 1 / -1;
  }
  .comment-copy > .comment-author {
    grid-area: 1 / 1;
  }
  .comment-copy > .comment-meta {
    grid-area: 1 / 2;
    align-self: start;
    justify-content: flex-end;
    max-inline-size: 60cqi;
    gap: 0.125rem 0.4rem;
    margin: 0;
  }
}
</style>
