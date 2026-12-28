<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { MusicPlatform } from '@/api'
import type { MusicComment } from '@/api/comments'
import CommentText from '@/components/player/comments/comment-text.vue'
import { uiIcons } from '@/components/ui/icon-data'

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
// 将当前评论的有效时间戳格式化为本地日期。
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
// 平台明确返回零赞时显示数字，缺失时隐藏。
const likes = computed(() => props.comment.likeCount?.toLocaleString('zh-CN'))

// 头像加载失败时显示文字头像，保留所占空间。
function hideAvatar(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  image.hidden = true
}
</script>

<template>
  <!-- 主评论与楼中楼共用正文、引用关系及平台元数据。 -->
  <article class="comment-item flex min-w-0 items-start gap-3">
    <div
      class="relative grid shrink-0 place-items-center overflow-hidden rounded-full border border-white/12 bg-white/10 text-xs text-white/75"
      :class="compact ? 'size-7' : 'size-8.5'"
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
    <div
      class="comment-copy min-w-0 flex-1"
      :class="{ 'comment-dense': dense }"
    >
      <!-- 同一基线展示作者和轻量时间信息，长昵称与属地可各自截断。 -->
      <div class="comment-head flex min-w-0 items-baseline gap-x-3 gap-y-0.5">
        <div
          class="comment-author flex max-w-full min-w-0 items-baseline gap-x-2"
        >
          <p
            class="truncate text-[13px]/4 font-semibold text-white/80"
            :title="comment.author"
          >
            {{ comment.author }}
          </p>
          <span
            v-if="comment.replyTo?.author"
            class="min-w-0 truncate text-xs text-white/64"
            data-mv-reply-target
            >回复 @{{ comment.replyTo.author }}</span
          >
        </div>
        <p
          v-if="date || location"
          class="comment-head-meta flex max-w-full items-center gap-1.5 text-[11px]/4 font-normal whitespace-nowrap text-white/55"
        >
          <span
            v-if="date"
            :aria-label="'评论日期 ' + date"
            :title="'评论日期 ' + date"
            data-comment-meta-date
            class="inline-flex shrink-0 items-center gap-1"
          >
            <Icon
              v-if="!dense"
              :icon="uiIcons['calendar-days']"
              class="size-3 shrink-0"
              aria-hidden="true"
            />
            <span>{{ date }}</span>
          </span>
          <span
            v-if="location"
            role="img"
            :aria-label="'IP 属地 ' + location"
            :title="'IP 属地 ' + location"
            data-mv-comment-location
            class="comment-location inline-flex min-w-0 items-center gap-1"
          >
            <Icon
              v-if="!dense"
              :icon="uiIcons['map-pin']"
              class="size-3 shrink-0"
              aria-hidden="true"
            />
            <span
              v-if="dense && date"
              aria-hidden="true"
              >·</span
            >
            <span class="max-w-20 truncate">{{ location }}</span>
          </span>
        </p>
      </div>
      <blockquote
        v-if="!compact && comment.replyTo?.content"
        class="mt-1 line-clamp-2 rounded-md border-l-2 border-white/18 bg-white/5 px-2 py-1 text-xs leading-5 wrap-anywhere text-white/66"
      >
        <CommentText
          :platform="platform"
          :text="comment.replyTo.content"
        />
      </blockquote>
      <p
        class="comment-body mt-1 font-normal wrap-anywhere whitespace-pre-wrap text-white/92"
        :class="compact ? 'text-[13px]/5' : 'text-sm/5.5'"
      >
        <CommentText
          :platform="platform"
          :text="comment.content"
        />
      </p>
      <!-- 当前楼层的编辑器挂载点，空闲时不占用任何行高。 -->
      <div
        data-reply-composer
        class="order-2 min-w-0 basis-full empty:hidden"
      ></div>
      <!-- 展开的回复占一整行，赞数和按钮不再挤占楼中楼宽度。 -->
      <div
        v-if="likes || $slots.like || $slots.default"
        class="comment-foot mt-1 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5"
      >
        <slot />
        <slot
          name="like"
          :likes="likes"
        >
          <span
            v-if="likes"
            role="img"
            :aria-label="likes + ' 赞'"
            :title="likes + ' 赞'"
            data-comment-meta-likes
            class="comment-likes inline-flex shrink-0 items-center gap-1.5 text-xs/4 font-medium text-white/60 tabular-nums"
          >
            <Icon
              :icon="uiIcons['thumbs-up']"
              class="size-3.5"
              aria-hidden="true"
            />
            <span>{{ likes }}</span>
          </span>
        </slot>
      </div>
    </div>
  </article>
</template>

<style scoped>
.comment-item {
  container: comment-item / inline-size;
}
/* 短评只占作者、正文两行。按钮借用作者行尾部，正文与回复可以用完整列宽。 */
.comment-dense {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 4px;
}
.comment-dense .comment-head {
  flex: 1 1 116px;
  min-height: 24px;
  align-items: center;
  flex-wrap: wrap;
}
.comment-dense .comment-foot {
  display: contents;
}
.comment-dense .comment-likes {
  padding-inline: 6px;
}
.comment-dense :is(.comment-body, blockquote) {
  flex-basis: 100%;
  min-width: 0;
  order: 1;
  margin-top: 5px;
}
.comment-dense :deep(.mv-reply-panel) {
  margin-top: 10px;
}
.comment-dense :deep(.comment-reply-button) {
  min-height: 24px;
  padding: 0 5px;
}
.comment-dense :deep(.comment-reply-button span) {
  display: none;
}
/* 窄条目只保留日期，属地让位给作者与正文，避免头行溢出。 */
@container comment-item (max-width: 375px) {
  .comment-head-meta .comment-location {
    display: none;
  }
}
@container comment-item (max-width: 315px) {
  .comment-head-meta {
    flex-basis: 100%;
  }
}
/* 为操作保留位置，鼠标只揭开所在楼层的按钮。触屏沿用常显操作。 */
@media (hover: hover) and (pointer: fine) {
  .comment-item {
    --comment-controls-opacity: 0;
    --comment-controls-pointer: none;
    --comment-controls-offset: 3px;
  }
  .comment-item:hover:not(
      :has(.comment-item:hover, [data-mv-comment-replies]:hover)
    ) {
    --comment-controls-opacity: 1;
    --comment-controls-pointer: auto;
    --comment-controls-offset: 0px;
  }
  .comment-item :deep(.comment-row-controls) {
    opacity: var(--comment-controls-opacity);
    pointer-events: var(--comment-controls-pointer);
  }
  .comment-item :deep(.comment-row-controls:has(:focus-visible)) {
    opacity: 1;
    pointer-events: auto;
  }
}
@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  body:not(.calm)
    .comment-item
    :deep(.comment-row-controls:not(:has(:focus-visible))) {
    transform: translateY(var(--comment-controls-offset));
    transition:
      opacity 160ms ease-out,
      transform 160ms ease-out;
  }
}
</style>
