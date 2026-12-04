<script setup lang="ts">
import {
  useDebounceFn,
  useElementSize,
  useIntersectionObserver,
} from '@vueuse/core'
import {
  computed,
  nextTick,
  onScopeDispose,
  reactive,
  useTemplateRef,
  watch,
} from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  getNeteasePodcastPrograms,
  getNeteasePodcasts,
  type Podcast,
  type PodcastPage,
  type PodcastProgramPage,
} from '@/api/podcasts'
import BaseButton from '@/components/ui/BaseButton.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import { usePlayer } from '@/composables/usePlayer'
import { catalogPageFreshnessMs, defaultCover } from '@/constants/music'
import { usePlayerStore } from '@/stores/player'
import { formatTime } from '@/utils/format'

const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const panel = useTemplateRef<HTMLElement>('panel')
const header = useTemplateRef<HTMLElement>('header')
const heading = useTemplateRef<HTMLElement>('heading')
const more = useTemplateRef<HTMLElement>('more')
const podcastId = computed(() =>
  typeof route.params.podcastId === 'string' ? route.params.podcastId : ''
)
const programPageSize = 20
const maximumPage = 1000
const maximumCatalogPageSize = 100
const cardMinWidth = 250
const cardHeight = 72
const gridGap = 8
const panelGap = 16
const pagerHeight = 46
const view = reactive({
  // 详情关闭后回到之前浏览的目录页。
  catalogPage: 1,
  // 窗口连续缩放时以用户最近选择的首项为基准，避免反复取整丢失位置。
  catalogStart: 0,
  // 等主内容尺寸测得后再请求第一批卡片。
  catalogPageSize: 0,
  // 无总量目录累积真实卡片，并按平台分页偏移继续读取。
  directoryStream: null as {
    items: Podcast[]
    nextOffset: number
    hasMore: boolean
    freshUntil: number
  } | null,
  // 追加请求保留已显示内容，失败后在原位置重试。
  appendPhase: 'idle' as 'idle' | 'loading' | 'failed',
  // 节目页使用与播客绑定的页码。
  programPage: 1,
  // 当前加载完成的公开目录或节目。
  result: null as PodcastPage | PodcastProgramPage | null,
  // 当前显示区的加载及可恢复失败状态。
  phase: 'loading' as 'loading' | 'ready' | 'failed',
  // 重试时保持当前位置。
  retry: 0,
})
const programs = computed(() =>
  view.result && 'podcast' in view.result ? view.result : null
)
const catalog = computed(() =>
  view.result && !('podcast' in view.result) ? view.result : null
)
const number = computed({
  get: () => (podcastId.value ? view.programPage : view.catalogPage),
  // 手动翻页只改变当前目录类型。
  set: value => {
    if (podcastId.value) view.programPage = value
    else {
      view.catalogPage = value
      view.catalogStart = (value - 1) * view.catalogPageSize
    }
  },
})
const viewport = computed(() => panel.value?.closest('main'))
const { width, height } = useElementSize(viewport)
const { height: headerHeight } = useElementSize(header)
const columns = computed(() =>
  Math.max(
    1,
    Math.min(4, Math.floor((width.value + gridGap) / (cardMinWidth + gridGap)))
  )
)
// 根据主内容可视高度取整行卡片，预留标题和分页的真实间距。
const fittingCatalogSize = computed(() => {
  if (!width.value || !height.value || !headerHeight.value) return 0
  const available =
    height.value - headerHeight.value - pagerHeight - panelGap * 2
  const fittingRows = Math.floor((available + gridGap) / (cardHeight + gridGap))
  return (
    Math.max(
      1,
      Math.min(fittingRows, Math.floor(maximumCatalogPageSize / columns.value))
    ) * columns.value
  )
})
const pageSize = computed(() =>
  podcastId.value ? programPageSize : view.catalogPageSize
)
const hasNextPage = computed(
  () => view.result?.hasMore === true && number.value < maximumPage
)
const catalogItems = computed(
  () => view.directoryStream?.items ?? catalog.value?.items ?? []
)
const canLoadMore = computed(
  () =>
    view.directoryStream?.hasMore === true &&
    Math.floor(view.directoryStream.nextOffset / pageSize.value) < maximumPage
)
const totalPages = computed(() =>
  view.result ? pageCountFor(view.result) : undefined
)
const pageLimit = computed(() =>
  totalPages.value === undefined
    ? undefined
    : Math.min(totalPages.value, maximumPage)
)
const pageSummary = computed(() =>
  locale.value.startsWith('zh')
    ? `第 ${number.value} / ${totalPages.value} 页`
    : `Page ${number.value} of ${totalPages.value}`
)
const loadMoreLabel = computed(() =>
  locale.value.startsWith('zh') ? '加载更多播客' : 'Load more podcasts'
)
const date = computed(
  () => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' })
)
// 目录和节目分别保留最近浏览的一页，避免从节目返回时重新加载整个目录。
const recent: Partial<
  Record<
    'catalog' | 'program',
    {
      key: string
      freshUntil: number
      result: PodcastPage | PodcastProgramPage
    }
  >
> = {}
let lastPodcastId = ''
let appendRequest: AbortController | undefined

// 只有接口给出有效总条数才计算末页，空目录仍返回第一页。
function pageCountFor(
  result: PodcastPage | PodcastProgramPage
): number | undefined {
  const { total, pageSize } = result
  return total != null && Number.isSafeInteger(total) && total >= 0
    ? Math.max(1, Math.ceil(total / pageSize))
    : undefined
}

// 尺寸变化后按原首项的位置继续浏览，初次进入时立即请求。
function applyCatalogSize(size: number): void {
  if (
    route.name !== 'podcasts' ||
    podcastId.value ||
    !size ||
    size !== fittingCatalogSize.value ||
    size === view.catalogPageSize
  )
    return
  if (!view.directoryStream) {
    view.catalogPage = Math.min(
      maximumPage,
      Math.floor(view.catalogStart / size) + 1
    )
  }
  view.catalogPageSize = size
}
const settleCatalogSize = useDebounceFn(applyCatalogSize, 140)
watch(
  [fittingCatalogSize, podcastId, () => route.name],
  ([size, id, page], previous) => {
    if (!size || id || page !== 'podcasts') return
    if (!view.catalogPageSize || previous?.[1] || previous?.[2] !== 'podcasts')
      applyCatalogSize(size)
    else void settleCatalogSize(size)
  },
  { flush: 'post', immediate: true }
)

// 选择其他播客时从第一页开始，临时去其他页面时保留当前节目页码。
watch(
  podcastId,
  id => {
    if (!id || id === lastPodcastId) return
    lastPodcastId = id
    view.programPage = 1
  },
  { immediate: true, flush: 'sync' }
)

// 返回同一播客或目录页时复用新鲜结果，切换目标或离开时取消过期请求。
watch(
  [() => route.name, podcastId, number, pageSize, () => view.retry],
  async ([page, id, index, size], previous, onCleanup) => {
    appendRequest?.abort()
    appendRequest = undefined
    view.appendPhase = 'idle'
    if (page !== 'podcasts' || !size) return
    const section = id ? 'program' : 'catalog'
    const key = `${id}/${index}/${size}`
    const cached = recent[section]
    if (!id && view.directoryStream) {
      if (Date.now() < view.directoryStream.freshUntil && cached) {
        view.result = cached.result
        view.phase = 'ready'
        return
      }
      view.directoryStream = null
    }
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      if (cached?.key === key && Date.now() < cached.freshUntil) {
        view.result = cached.result
      } else {
        view.phase = 'loading'
        view.result = null
        const result = id
          ? await getNeteasePodcastPrograms(id, index, request.signal)
          : await getNeteasePodcasts(index, size, request.signal)
        if (request.signal.aborted) return
        if (
          !matchesPage(result, index, size) ||
          (id
            ? !('podcast' in result) || result.podcast.id !== id
            : 'podcast' in result)
        )
          throw new Error('播客列表与当前页面不一致。')
        const end = pageCountFor(result)
        if (end !== undefined && index > end) {
          number.value = end
          return
        }
        recent[section] = {
          key,
          freshUntil: Date.now() + catalogPageFreshnessMs,
          result,
        }
        view.result = result
      }
      if (catalog.value && pageCountFor(catalog.value) === undefined) {
        view.directoryStream = {
          items: [...catalog.value.items],
          hasMore: catalog.value.hasMore,
          nextOffset: index * size,
          freshUntil: Date.now() + catalogPageFreshnessMs,
        }
      }
      view.phase = 'ready'
      if (id && previous?.[1] !== id) {
        await nextTick()
        if (!request.signal.aborted)
          heading.value?.focus({ preventScroll: true })
      }
    } catch {
      if (!request.signal.aborted) view.phase = 'failed'
    }
  },
  { immediate: true }
)

// 验证公开列表响应和请求的页码、容量一致。
function matchesPage(
  result: PodcastPage | PodcastProgramPage,
  index: number,
  size: number
): boolean {
  return (
    result.platform === 'netease' &&
    result.pageNum === index &&
    result.pageSize === size &&
    typeof result.hasMore === 'boolean' &&
    Array.isArray(result.items) &&
    result.items.length <= size
  )
}

// 追加上游下一批，窗口尺寸变化时允许页范围重叠并按播客编号去重。
async function loadMoreCatalog(remaining = 0): Promise<void> {
  const stream = view.directoryStream
  const size = pageSize.value
  if (
    !stream ||
    !canLoadMore.value ||
    podcastId.value ||
    route.name !== 'podcasts' ||
    appendRequest
  )
    return
  const index = Math.floor(stream.nextOffset / size) + 1
  const request = new AbortController()
  appendRequest = request
  view.appendPhase = 'loading'
  try {
    const result = await getNeteasePodcasts(index, size, request.signal)
    if (request.signal.aborted || view.directoryStream !== stream) return
    if (!matchesPage(result, index, size))
      throw new Error('播客列表与当前页面不一致。')
    const known = new Set(stream.items.map(item => item.id))
    for (const item of result.items) {
      if (known.has(item.id)) continue
      known.add(item.id)
      stream.items.push(item)
    }
    stream.nextOffset = index * size
    stream.hasMore = result.hasMore
    stream.freshUntil = Date.now() + catalogPageFreshnessMs
    view.appendPhase = 'idle'
  } catch {
    if (!request.signal.aborted) view.appendPhase = 'failed'
  } finally {
    if (appendRequest === request) appendRequest = undefined
  }

  // 上游短页可能让底栏留在视口内，有限地继续追加，无需来回滚动。
  if (
    !remaining ||
    request.signal.aborted ||
    view.appendPhase !== 'idle' ||
    !canLoadMore.value
  )
    return
  await nextTick()
  const control = more.value?.getBoundingClientRect()
  const visible = viewport.value?.getBoundingClientRect()
  if (
    control &&
    visible &&
    control.top < visible.bottom &&
    control.bottom > visible.top
  ) {
    void loadMoreCatalog(remaining - 1)
  }
}
useIntersectionObserver(
  more,
  ([entry]) => {
    if (entry?.isIntersecting && view.appendPhase === 'idle')
      void loadMoreCatalog(2)
  },
  { root: viewport }
)
onScopeDispose(() => appendRequest?.abort())

// 跟随同源公开播客编号，进入详情或返回目录。
function openPodcast(id = ''): void {
  void router.push({ name: 'podcasts', params: id ? { podcastId: id } : {} })
}

// 把本页可请求点播的节目按平台原序接入同一音乐队列。
function playProgram(id: string): void {
  const items =
    programs.value?.items.flatMap(item =>
      item.track?.platform === 'netease'
        ? [{ id: item.id, track: item.track }]
        : []
    ) ?? []
  const start = items.findIndex(item => item.id === id)
  if (start < 0) return
  const queue = registerCatalogTracks(items.map(item => item.track))
  if (queue[start] !== undefined) controller()?.playTracks(queue, queue[start])
}
</script>

<template>
  <div
    ref="panel"
    class="page-panel podcasts-page hidden"
    data-panel="podcasts"
  >
    <header
      ref="header"
      class="pg-head flex flex-wrap items-start justify-between gap-3"
    >
      <div class="min-w-0">
        <h3
          ref="heading"
          tabindex="-1"
          class="break-words"
        >
          {{ programs?.podcast.title || t('podcasts.title') }}
        </h3>
        <p>{{ programs?.podcast.creator || t('podcasts.featured') }}</p>
      </div>
      <BaseButton
        v-if="podcastId"
        class="imp-pick min-h-8 rounded-full px-3 text-xs"
        @click="openPodcast()"
        >{{ t('podcasts.backToDirectory') }}</BaseButton
      >
    </header>
    <Transition
      name="podcast-content"
      mode="out-in"
      :css="state.settings.motion"
    >
      <div
        v-if="view.phase !== 'ready'"
        :key="view.phase"
        class="grid min-h-48 place-items-center text-center text-[13px]"
      >
        <p
          v-if="view.phase === 'loading'"
          role="status"
        >
          {{ t('podcasts.loading') }}
        </p>
        <div
          v-else
          class="grid justify-items-center gap-3"
        >
          <p class="text-white/70">{{ t('podcasts.failed') }}</p>
          <BaseButton
            class="imp-pick min-h-8 rounded-full px-3 text-xs"
            @click="view.retry++"
            >{{ t('common.reload') }}</BaseButton
          >
        </div>
      </div>
      <div
        v-else-if="programs"
        key="programs"
      >
        <p
          v-if="programs.podcast.description"
          class="mb-4 line-clamp-4 text-[13px] whitespace-pre-line text-white/70"
        >
          {{ programs.podcast.description }}
        </p>
        <div
          v-if="programs.items.length"
          class="grid gap-2"
          :aria-label="t('podcasts.programs')"
        >
          <article
            v-for="item in programs.items"
            :key="item.id"
            class="podcast-row flex flex-wrap items-center gap-3 rounded-[13px] border border-white/10 px-3 py-2.5"
          >
            <div class="min-w-0 flex-1 basis-40">
              <strong
                class="block truncate text-[13px]"
                :title="item.title"
                >{{ item.title }}</strong
              >
              <p class="mt-1 mb-0 text-xs text-white/60">
                {{
                  [
                    item.publishedAt ? date.format(item.publishedAt) : '',
                    item.durationMs ? formatTime(item.durationMs / 1000) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')
                }}
              </p>
            </div>
            <BaseButton
              v-if="item.track"
              class="imp-pick min-h-8 rounded-full px-3 text-xs"
              :aria-label="t('podcasts.playProgram', { title: item.title })"
              @click="playProgram(item.id)"
              >{{ t('playback.play') }}</BaseButton
            >
            <a
              v-else
              :href="item.sourceUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="rounded-full px-3 py-2 text-xs focus-visible:outline-2"
              >{{ t('podcasts.openOnNetease') }}</a
            >
          </article>
        </div>
        <p
          v-else
          class="grid min-h-32 place-items-center text-sm text-white/65"
        >
          {{ t('podcasts.emptyPrograms') }}
        </p>
      </div>
      <div
        v-else-if="catalog"
        key="catalog"
      >
        <div
          v-if="catalogItems.length"
          class="podcast-grid grid gap-2"
          :style="{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }"
          :aria-label="t('podcasts.popular')"
        >
          <BaseButton
            v-for="item in catalogItems"
            :key="item.id"
            class="podcast-row flex min-h-[72px] min-w-0 items-center gap-3 rounded-[13px] border border-white/10 p-2.5 text-left"
            :title="item.title"
            @click="openPodcast(item.id)"
          >
            <img
              :src="item.coverUrl || defaultCover"
              alt=""
              loading="lazy"
              decoding="async"
              class="size-12 shrink-0 rounded-lg object-cover"
            />
            <div class="min-w-0">
              <strong class="block truncate text-[13px]">{{
                item.title
              }}</strong>
              <span class="mt-1 block truncate text-xs text-white/60">{{
                [item.creator, item.category].filter(Boolean).join(' · ')
              }}</span>
            </div>
          </BaseButton>
        </div>
        <p
          v-else
          class="grid min-h-32 place-items-center text-sm text-white/65"
        >
          {{ t('podcasts.emptyDirectory') }}
        </p>
      </div>
    </Transition>
    <!-- 短列表把分页推至页底，长列表随主内容滚动。 -->
    <div
      v-if="catalog && view.directoryStream && canLoadMore"
      ref="more"
      class="podcast-pagination"
    >
      <p
        v-if="view.appendPhase === 'failed'"
        role="status"
        class="m-0 text-xs text-white/70"
      >
        {{ t('podcasts.failed') }}
      </p>
      <BaseButton
        class="imp-pick min-h-9 rounded-full px-4 text-xs"
        :loading="view.appendPhase === 'loading'"
        @click="loadMoreCatalog()"
      >
        {{ view.appendPhase === 'failed' ? t('common.retry') : loadMoreLabel }}
      </BaseButton>
    </div>
    <div
      v-else-if="
        view.result &&
        (programs || !view.directoryStream) &&
        (number > 1 || hasNextPage || (pageLimit ?? 0) > 1)
      "
      class="podcast-pagination"
    >
      <PaginationBar
        v-model:current="number"
        class="podcast-pager"
        :page-key="'podcast:' + podcastId"
        :unit="podcastId ? '条节目' : '部播客'"
        :mode="pageLimit === undefined ? 'cursor' : 'numbered'"
        :page-count="pageLimit"
        :has-next="hasNextPage"
        :compact="width < 420"
      />
      <span
        v-if="totalPages !== undefined"
        class="podcast-page-summary text-xs text-white/60"
        >{{ pageSummary }}</span
      >
    </div>
  </div>
</template>

<style scoped>
.page-panel.podcasts-page {
  display: flex;
  min-block-size: 100%;
  flex-direction: column;
  gap: 1rem;
}
.podcast-pagination {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 8px 12px;
  margin-block-start: auto;
}
.podcast-pager {
  margin: 0;
}
.podcast-row {
  background: rgb(255 255 255 / 5%);
}
button.podcast-row:hover {
  background: rgb(255 255 255 / 10%);
}
:global(.liquid-win .podcast-row) {
  background: linear-gradient(145deg, #ffffff1a, #ffffff07);
}
@media (prefers-reduced-motion: no-preference) {
  .podcast-content-enter-active,
  .podcast-content-leave-active {
    transition: opacity 180ms ease;
  }
  .podcast-content-enter-from,
  .podcast-content-leave-to {
    opacity: 0;
  }
}
</style>
