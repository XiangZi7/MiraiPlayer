<script setup lang="ts">
import { computed, reactive, toRefs, watch } from 'vue'
import type { MusicPlatform } from '@/api'
import { getMvComments, type MvCommentPage, type MvCommentSort } from '@/api/mv'
import BaseButton from '@/components/ui/BaseButton.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import { notify } from '@/services/notification'

const props = defineProps<{
  platform: MusicPlatform
  id: string
  active: boolean
  motion: boolean
  sorts?: readonly MvCommentSort[]
}>()
const pageSize = 10
const sortLabels: Record<MvCommentSort, string> = {
  latest: '最新',
  hot: '热门',
}
const sorts = computed<readonly MvCommentSort[]>(() =>
  props.sorts?.length ? props.sorts : ['latest', 'hot']
)
const state = reactive({
  // 当前评论排序，平台可用时允许切换。
  sort: sorts.value.includes('latest')
    ? ('latest' as MvCommentSort)
    : sorts.value[0]!,
  // 评论页码交给同一窗口的分页组件。
  pageNum: 1,
  // 只保存与当前视频和排序匹配的页面。
  result: null as MvCommentPage | null,
  // 读取区域独立显示等待和失败状态。
  status: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  // 原位重试会发起新请求。
  retry: 0,
})
const { sort, pageNum, result, status, retry } = toRefs(state)
const paginated = computed(() => {
  const page = state.result
  if (!page) return false
  return page.total != null
    ? page.total > pageSize
    : page.hasMore || state.pageNum > 1
})
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: 'short',
  day: 'numeric',
})
let loadedKey = ''

// 点选评论排序时同时回到该排序的第一页。
function changeSort(value: MvCommentSort): void {
  if (value === state.sort) return
  state.sort = value
  state.pageNum = 1
}

// 同个数字 ID 在不同平台可重复，换资源时重置筛选和已加载页。
watch(
  [() => props.platform, () => props.id, sorts],
  () => {
    loadedKey = ''
    state.result = null
    state.status = 'idle'
    changeSort(sorts.value.includes('latest') ? 'latest' : sorts.value[0]!)
    state.pageNum = 1
  },
  { flush: 'sync' }
)

// 离开评论或快速翻页时取消请求，迟到的响应不能替换当前页面。
watch(
  [
    () => props.active,
    () => props.platform,
    () => props.id,
    sort,
    pageNum,
    retry,
  ],
  async ([active, platform, id, order, page, attempt], _, onCleanup) => {
    if (!active) return
    const key = JSON.stringify([platform, id, order, page, attempt])
    if (loadedKey === key) {
      state.status = 'ready'
      return
    }
    const request = new AbortController()
    onCleanup(() => request.abort())
    state.status = 'loading'
    try {
      const data = await getMvComments(
        platform,
        id,
        order,
        page,
        pageSize,
        request.signal
      )
      if (request.signal.aborted) return
      if (
        data.platform !== platform ||
        data.pageNum !== page ||
        data.pageSize !== pageSize
      )
        throw new Error('音乐服务返回了其他页面的评论。')
      state.result = data
      state.status = 'ready'
      loadedKey = key
    } catch (error) {
      if (request.signal.aborted) return
      state.status = 'error'
      notify(
        error instanceof Error ? error.message : '无法读取 MV 评论。',
        'error'
      )
    }
  },
  { immediate: true }
)

// 将服务端统一的毫秒时间戳显示为本地日期。
function commentDate(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return ''
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? '' : dateFormat.format(date)
}

// 加载失败的头像让基础字形自然露出，不留破图占位。
function hideAvatar(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  image.hidden = true
}
</script>

<template>
  <!-- 评论区工具栏按平台展示排序及已知的评论总数。 -->
  <div
    class="grid min-h-52 content-start gap-2.5"
    :aria-busy="status === 'loading'"
  >
    <div class="flex min-h-8 flex-wrap items-center justify-between gap-2">
      <p
        v-if="result?.total != null"
        class="text-xs text-white/65"
      >
        {{ result.total.toLocaleString('zh-CN') }} 条评论
      </p>
      <div
        v-if="sorts.length > 1"
        class="ml-auto flex gap-0.5 rounded-lg border border-white/10 bg-black/15 p-0.5"
        role="group"
        aria-label="评论排序"
      >
        <BaseButton
          v-for="order in sorts"
          :key="order"
          class="mv-comment-sort"
          :aria-pressed="sort === order"
          @click="changeSort(order)"
          >{{ sortLabels[order] }}</BaseButton
        >
      </div>
    </div>

    <!-- 载入、失败、空态和真实评论在同一内容区显示。 -->
    <Transition
      name="mv-comments-content"
      mode="out-in"
      :css="motion"
    >
      <div
        v-if="status === 'loading'"
        key="loading"
        class="grid min-h-44 place-content-center justify-items-center gap-3 text-xs text-white/75"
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
        class="grid min-h-44 place-content-center justify-items-center gap-3"
      >
        <BaseButton
          class="mv-comment-sort border border-white/20"
          @click="retry++"
          >重新加载评论</BaseButton
        >
      </div>
      <p
        v-else-if="!result?.comments.length"
        key="empty"
        class="grid min-h-44 place-content-center text-xs text-white/70"
      >
        暂无评论
      </p>
      <ul
        v-else
        key="results"
        class="grid list-none"
        aria-label="MV 评论"
      >
        <li
          v-for="comment in result.comments"
          :key="comment.id"
          class="flex min-w-0 items-start gap-2.5 border-b border-white/10 py-3 last:border-b-0"
        >
          <div
            class="relative grid size-8 shrink-0 place-items-center overflow-hidden rounded-full border border-white/12 bg-white/10 text-xs text-white/75"
            aria-hidden="true"
          >
            {{ Array.from(comment.author)[0] || '♪' }}
            <img
              v-if="comment.avatarUrl"
              :src="comment.avatarUrl"
              alt=""
              loading="lazy"
              decoding="async"
              referrerpolicy="no-referrer"
              class="absolute inset-0 size-full object-cover"
              @error="hideAvatar"
            />
          </div>
          <div class="min-w-0 flex-1">
            <p
              class="truncate text-xs font-semibold text-white/92"
              :title="comment.author"
            >
              {{ comment.author }}
            </p>
            <p
              class="mt-1 text-[13px] leading-[1.55] wrap-anywhere whitespace-pre-wrap text-white/85"
            >
              {{ comment.content }}
            </p>
            <p
              v-if="comment.createdAt != null || comment.likeCount != null"
              class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-white/60"
            >
              <span v-if="comment.createdAt != null">{{
                commentDate(comment.createdAt)
              }}</span>
              <span v-if="comment.likeCount != null"
                >{{ comment.likeCount.toLocaleString('zh-CN') }} 赞</span
              >
            </p>
          </div>
        </li>
      </ul>
    </Transition>

    <!-- 已知总数复用项目页码条，未知总数跟随平台的还有下一页状态。 -->
    <div
      v-if="result && paginated"
      class="mv-comment-pagination border-t border-white/10 pt-2"
    >
      <PaginationBar
        v-if="result.total != null"
        v-model:current="pageNum"
        page-key="mv-comments"
        :total="result.total"
        :page-size="pageSize"
        unit="条评论"
      />
      <nav
        v-else
        class="flex items-center justify-center gap-2"
        aria-label="评论分页"
      >
        <BaseButton
          class="mv-comment-sort"
          :disabled="pageNum <= 1 || status === 'loading'"
          aria-label="上一页"
          @click="pageNum--"
          >上一页</BaseButton
        >
        <span
          class="text-xs text-white/75"
          aria-current="page"
          >第 {{ pageNum }} 页</span
        >
        <BaseButton
          class="mv-comment-sort"
          :disabled="!result.hasMore || status === 'loading'"
          aria-label="下一页"
          @click="pageNum++"
          >下一页</BaseButton
        >
      </nav>
    </div>
  </div>
</template>

<style scoped>
.mv-comment-sort {
  min-height: 28px;
  border-radius: 6px;
  padding-inline: 10px;
  color: rgb(255 255 255 / 80%);
  font-size: 12px;
  transition: background-color 160ms ease;
}
.mv-comment-sort:not(:disabled):is(:hover, [aria-pressed='true']) {
  background-color: rgb(255 255 255 / 12%);
  color: white;
}
.liquid-win .mv-comment-sort[aria-pressed='true'] {
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 19%),
    rgb(255 255 255 / 7%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 25%);
}
.mv-comment-sort:focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 1px;
}
.mv-comment-sort:disabled {
  opacity: 0.5;
}
.mv-comment-pagination :deep(.pager) {
  margin-block: 0;
}
.mv-comment-pagination :deep(.pg-btn) {
  min-width: 27px;
  height: 29px;
}
.mv-comments-content-enter-active,
.mv-comments-content-leave-active {
  transition: opacity 180ms ease;
}
.mv-comments-content-enter-from,
.mv-comments-content-leave-to {
  opacity: 0;
}
.calm .mv-comment-sort {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .mv-comment-sort,
  .mv-comments-content-enter-active,
  .mv-comments-content-leave-active {
    transition: none;
  }
}
</style>
