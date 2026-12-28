<script setup lang="ts">
import {
  computed,
  nextTick,
  reactive,
  toRefs,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { Icon } from '@iconify/vue/offline'
import clock from '@iconify-icons/lucide/clock'
import { useRouter } from 'vue-router'
import { useResizeObserver } from '@vueuse/core'
import { isTauri } from '@tauri-apps/api/core'
import type { MusicPlatform } from '@/api'
import {
  getMvCapabilities,
  getMvDetail,
  getRelatedMvs,
  usesNativeNeteaseMv,
  type MvCapabilities,
  type MvDetail,
  type MvRelated,
  type MvSummary,
} from '@/api/mv'
import { uiIcons } from '@/components/ui/icon-data'
import { useSlidingPill } from '@/composables/useSlidingPill'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import MusicComments from '@/components/player/comments/music-comments.vue'
import MvVideoPlayer from '@/pages/mv/components/mv-video-player.vue'
import { notify } from '@/services/notification'
import { platformNames } from '@/services/player/catalog'
import { rememberCatalogMvCapabilities } from '@/composables/useCatalogCapabilities'
import { formatTime } from '@/utils/format'

defineOptions({ name: 'MvView' })
const props = defineProps<{ platform: MusicPlatform; id: string }>()
const router = useRouter()
const { state: playerState, tracks, controller } = usePlayer()
const heading = useTemplateRef<HTMLHeadingElement>('heading')
const description = useTemplateRef<HTMLParagraphElement>('description')
const sectionId = useId()
const tabs = useTemplateRef<HTMLElement>('tabs')
const comments = useTemplateRef<InstanceType<typeof MusicComments>>('comments')
const sections = [
  { value: 'related', label: '相关推荐', icon: 'tv-minimal-play' },
  { value: 'comments', label: '评论', icon: 'message-circle-more' },
] as const
type Section = (typeof sections)[number]['value']

const state = reactive({
  // 同一平台不同 MV 能力与内容各自更新。
  capabilities: null as MvCapabilities | null,
  // 评论和推荐会在独立的线上能力请求完成后更新。
  capabilityStatus: 'loading' as 'loading' | 'ready' | 'error',
  // 能力请求失败时允许通过资料区重试。
  capabilityRetry: 0,
  // 两个分区都可用时默认先看推荐，切换标签不重建评论区。
  selected: 'related' as Section,
  // 当前播放器及标题下方展示的已确认资料。
  detail: null as MvDetail | null,
  // 当前 MV 详情的加载或错误状态。
  detailStatus: 'loading' as
    'loading' | 'ready' | 'missing' | 'unsupported' | 'error',
  // 重试详情只影响当前路由。
  detailRetry: 0,
  // 简介默认折叠为两行，展开由用户主动控制。
  descriptionExpanded: false,
  // 当前简介自然高度，用于开合过渡。
  descriptionHeight: 0,
  // 长文本才显示展开入口。
  descriptionExpandable: false,
  // 平台相关视频或同歌手目录的真实结果。
  related: null as MvRelated | null,
  // 相关推荐根据实际读取状态展示空态或重试。
  relatedStatus: 'idle' as 'idle' | 'loading' | 'ready' | 'error',
  // 只重试相关推荐区。
  relatedRetry: 0,
})
const {
  capabilities,
  detail,
  detailStatus,
  descriptionExpanded,
  descriptionHeight,
  descriptionExpandable,
  related,
  relatedStatus,
  relatedRetry,
} = toRefs(state)
const availableSections = computed(() =>
  sections.filter(section => state.capabilities?.[section.value])
)
const current = computed(() =>
  state.capabilities?.[state.selected]
    ? state.selected
    : availableSections.value[0]?.value
)
const hasTabs = computed(() => availableSections.value.length > 1)
useSlidingPill(tabs, () => current.value ?? '')

// 两个标签循环导航，选中后立即移动焦点，内容动画不阻塞按键。
function navigateTabs(event: KeyboardEvent): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  event.preventDefault()
  const first =
    event.key === 'Home' ||
    (event.key !== 'End' && current.value === 'comments')
  state.selected = first ? 'related' : 'comments'
  tabs.value
    ?.querySelector<HTMLButtonElement>(
      '[data-slide-value="' + state.selected + '"]'
    )
    ?.focus({ preventScroll: true })
}

const playbackEnabled = computed(
  () =>
    usesNativeNeteaseMv(props.platform) || state.capabilities?.playback === true
)
const linkedTrack = computed(() =>
  tracks.find(
    track =>
      track.catalog?.platform === props.platform &&
      track.catalog.mvId === props.id
  )
)
const title = computed(
  () => state.detail?.title || linkedTrack.value?.title || 'MV'
)
const artist = computed(
  () => state.detail?.artists.join(' / ') || linkedTrack.value?.artist || ''
)
const motion = computed(() => playerState.settings.motion)
// 网易云桌面端的公开详情独立于线上能力，其他平台按能力开放资料。
const detailAvailability = computed(() => {
  if (usesNativeNeteaseMv(props.platform)) return 'available'
  if (state.capabilityStatus !== 'ready') return state.capabilityStatus
  return state.capabilities?.detail ? 'available' : 'unsupported'
})
const publishedDate = computed(() => {
  const value = state.detail?.publishedAt
  if (value == null || !Number.isFinite(value)) return ''
  const date = new Date(value)
  return Number.isNaN(date.valueOf())
    ? ''
    : date.toLocaleDateString('zh-CN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
})
// 换 MV 时折叠旧简介并将键盘焦点移到新标题。
watch([() => props.platform, () => props.id], async () => {
  state.selected = 'related'
  state.descriptionExpanded = false
  state.descriptionHeight = 0
  state.descriptionExpandable = false
  await nextTick()
  heading.value?.focus({ preventScroll: true })
})

// 按实际换行测量简介，窄窗及字体变化时同步调整展开入口。
useResizeObserver(description, () => {
  const text = description.value
  if (!text) return
  const lineHeight = Number.parseFloat(getComputedStyle(text).lineHeight)
  state.descriptionHeight = text.scrollHeight
  state.descriptionExpandable = state.descriptionHeight > lineHeight * 2 + 1
})

// 每次进入 MV 独立读取平台能力，重试详情不会中断已展示的评论和推荐。
watch(
  [() => props.platform, () => props.id, () => state.capabilityRetry],
  async ([platform], _, onCleanup) => {
    const request = new AbortController()
    onCleanup(() => request.abort())
    state.capabilities = null
    state.capabilityStatus = 'loading'
    try {
      const result = await getMvCapabilities(request.signal)
      if (request.signal.aborted) return
      rememberCatalogMvCapabilities(result)
      state.capabilities = result[platform] ?? null
      state.capabilityStatus = 'ready'
    } catch {
      if (!request.signal.aborted) state.capabilityStatus = 'error'
    }
  },
  { immediate: true }
)

// 切换 MV 或重试时只读取对应视频资料，过期响应不写入页面。
watch(
  [
    () => props.platform,
    () => props.id,
    () => state.detailRetry,
    detailAvailability,
  ],
  async ([platform, id, , availability], _, onCleanup) => {
    state.detail = null
    state.detailStatus = availability === 'available' ? 'loading' : availability
    if (availability !== 'available') return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const value = await getMvDetail(platform, id, request.signal)
      if (request.signal.aborted) return
      if (!value) {
        state.detailStatus = 'missing'
        return
      }
      if (value.platform !== platform || value.id !== id)
        throw new Error('音乐服务返回了其他 MV 的资料。')
      state.detail = value
      state.detailStatus = 'ready'
    } catch (error) {
      if (request.signal.aborted) return
      const code = error instanceof Error ? error.name : ''
      if (code === 'not_found') {
        state.detailStatus = 'missing'
        return
      }
      if (code === 'route_not_found' || code === 'mv_capability_unsupported') {
        state.detailStatus = 'unsupported'
        return
      }
      state.detailStatus = 'error'
      notify(
        error instanceof Error ? error.message : '无法获取 MV 资料，请重试。',
        'error'
      )
    }
  },
  { immediate: true }
)

// 能力开放时独立加载相关推荐，保留原有顺序并滤掉当前视频和重复项。
watch(
  [
    () => state.capabilities?.related,
    () => props.platform,
    () => props.id,
    relatedRetry,
  ],
  async ([supported, platform, id], _, onCleanup) => {
    state.related = null
    state.relatedStatus = supported ? 'loading' : 'idle'
    if (!supported) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const value = await getRelatedMvs(platform, id, request.signal)
      if (request.signal.aborted) return
      const seen = new Set<string>([id])
      const videos = value.videos.filter(video => {
        if (video.platform !== platform || seen.has(video.id)) return false
        seen.add(video.id)
        return true
      })
      state.related = { kind: value.kind, videos }
      state.relatedStatus = 'ready'
    } catch (error) {
      if (request.signal.aborted) return
      state.relatedStatus = 'error'
      notify(
        error instanceof Error ? error.message : '无法加载相关推荐，请重试。',
        'error'
      )
    }
  },
  { immediate: true }
)

// 重试资料时复查失败的线上能力，其余情况只更新资料。
function retryDetail(): void {
  state.detailRetry++
  if (state.capabilityStatus === 'error') state.capabilityRetry++
}

// 相关推荐使用带平台和 MV ID 的深链，避免页面导航混用歌曲标识。
function resolveVideo(video: MvSummary) {
  return router.resolve({
    name: 'mv',
    params: { platform: video.platform, id: video.id },
  })
}

// 常规点击进入项目历史；浏览器中的组合键仍可使用链接原有的操作。
function openRelated(event: MouseEvent, video: MvSummary): void {
  if (
    !isTauri() &&
    (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
  )
    return
  event.preventDefault()
  const match = resolveVideo(video)
  const player = controller()
  if (player) player.navigate('mv', undefined, false, match.fullPath)
  else void router.push(match.fullPath)
}

// 缩略图加载失败时保留比例及曲目资料。
function hideCover(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  image.hidden = true
}
</script>

<template>
  <div
    class="page-panel mv-view hidden min-w-0"
    :class="{ 'mv-calm': !motion }"
    data-panel="mv"
  >
    <div
      class="mv-layout mx-auto grid max-w-360 min-w-0 items-start pb-3"
      :class="{ 'with-side': availableSections.length }"
    >
      <div class="grid min-w-0 content-start gap-3">
        <!-- 放映区先于标题与互动内容，窄窗沿相同顺序阅读。 -->
        <MvVideoPlayer
          :key="platform + ':' + id"
          :platform="platform"
          :id="id"
          :title="title"
          :poster="detail?.coverUrl || linkedTrack?.cover || null"
          :duration-ms="detail?.durationMs"
          :qualities="detail?.qualities ?? []"
          :ready="detailStatus !== 'loading'"
          :enabled="playbackEnabled"
          :detail-failed="detailStatus === 'error'"
        />

        <!-- 将真实来源和曲目信息收在画面下方，标题和长歌手名可自然折行。 -->
        <header class="grid min-w-0 gap-1.5 pt-1">
          <div class="flex min-w-0 items-start gap-2.5">
            <h1
              ref="heading"
              tabindex="-1"
              class="mv-title min-w-0 wrap-anywhere text-white"
            >
              {{ title }}
            </h1>
            <span
              v-if="title !== 'MV'"
              class="mv-badge mt-1 shrink-0"
              aria-hidden="true"
              >MV</span
            >
          </div>
          <p class="flex min-w-0 flex-wrap items-center gap-2.5 text-sm">
            <span
              v-if="artist"
              class="min-w-0 font-semibold wrap-anywhere text-white/88"
              >{{ artist }}</span
            >
            <span
              class="rounded-full bg-white/8 px-2.5 py-0.5 text-xs text-white/75"
              >{{ platformNames[platform] }}</span
            >
          </p>
        </header>

        <section
          v-if="
            detailStatus !== 'unsupported' &&
            (detailStatus !== 'missing' || playbackEnabled)
          "
          class="grid min-w-0 gap-2"
          data-mv-details
          :aria-labelledby="sectionId + '-details'"
          :aria-busy="detailStatus === 'loading'"
        >
          <h2
            :id="sectionId + '-details'"
            class="sr-only"
          >
            MV 信息
          </h2>
          <div
            v-if="detailStatus === 'loading'"
            class="mv-placeholder"
            role="status"
          >
            <span
              class="h-1.5 w-20 rounded-full bg-white/15"
              :class="{ 'motion-safe:animate-pulse': motion }"
              aria-hidden="true"
            />
            正在加载 MV 信息
          </div>
          <div
            v-else-if="detailStatus === 'error'"
            class="mv-placeholder"
          >
            <BaseButton
              class="mv-retry"
              @click="retryDetail"
            >
              重新加载 MV 信息
            </BaseButton>
          </div>
          <p
            v-else-if="detailStatus === 'missing'"
            class="text-xs leading-5 text-white/69"
          >
            原平台暂未返回该 MV 的公开详情。
          </p>
          <template v-else-if="detail">
            <dl
              v-if="
                publishedDate ||
                detail.durationMs != null ||
                detail.playCount != null
              "
              class="flex min-w-0 flex-wrap gap-x-4 gap-y-1.5 pb-1 text-xs text-white/68 tabular-nums"
            >
              <div
                v-if="detail.playCount != null"
                class="mv-field"
              >
                <dt title="播放量">
                  <Icon
                    :icon="uiIcons['tv-minimal-play']"
                    aria-hidden="true"
                    class="size-3.5"
                  /><span class="sr-only">播放量</span>
                </dt>
                <dd>{{ detail.playCount.toLocaleString('zh-CN') }}</dd>
              </div>
              <div
                v-if="publishedDate"
                class="mv-field"
              >
                <dt title="发布日期">
                  <Icon
                    :icon="uiIcons['calendar-days']"
                    aria-hidden="true"
                    class="size-3.5"
                  /><span class="sr-only">发布日期</span>
                </dt>
                <dd>{{ publishedDate }}</dd>
              </div>
              <div
                v-if="detail.durationMs != null"
                class="mv-field"
              >
                <dt title="时长">
                  <Icon
                    :icon="clock"
                    aria-hidden="true"
                    class="size-3.5"
                  /><span class="sr-only">时长</span>
                </dt>
                <dd>{{ formatTime(detail.durationMs / 1000) }}</dd>
              </div>
            </dl>
            <template v-if="detail.description">
              <div
                :id="sectionId + '-description'"
                class="mv-description overflow-hidden text-[13px] leading-[1.65]"
                :class="{ 'mv-description-motion': motion }"
                :style="{
                  maxBlockSize: descriptionExpanded
                    ? descriptionHeight + 'px'
                    : '2lh',
                }"
                data-mv-description
              >
                <p
                  ref="description"
                  class="wrap-anywhere whitespace-pre-wrap text-white/75"
                >
                  {{ detail.description }}
                </p>
              </div>
              <BaseButton
                v-if="descriptionExpandable"
                class="mv-disclosure -ml-2 justify-self-start"
                :aria-controls="sectionId + '-description'"
                :aria-expanded="descriptionExpanded"
                @click="descriptionExpanded = !descriptionExpanded"
              >
                {{ descriptionExpanded ? '收起简介' : '展开简介' }}
                <svg
                  aria-hidden="true"
                  :class="{ 'rotate-180': descriptionExpanded }"
                  class="size-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="m4 6 4 4 4-4" />
                </svg>
              </BaseButton>
            </template>
            <p
              v-else-if="
                !publishedDate &&
                detail.durationMs == null &&
                detail.playCount == null
              "
              class="text-xs leading-5 text-white/69"
            >
              平台未提供更多资料。
            </p>
          </template>
        </section>
      </div>

      <!-- 只显示平台提供的分区；两个面板保持挂载，保留滚动、楼中楼和草稿。 -->
      <aside
        v-if="availableSections.length"
        :key="platform + ':' + id"
        class="mv-side player-flyout flex min-w-0 flex-col overflow-hidden"
        aria-label="MV 互动"
      >
        <div
          v-if="hasTabs"
          ref="tabs"
          role="tablist"
          aria-label="MV 内容"
          class="mv-tabs relative mx-3 my-3 flex shrink-0 items-center rounded-full p-1"
          @keydown="navigateTabs"
        >
          <BaseButton
            v-for="tab in availableSections"
            :key="tab.value"
            :id="sectionId + '-tab-' + tab.value"
            :icon="tab.icon"
            :data-slide-value="tab.value"
            role="tab"
            :aria-selected="current === tab.value"
            :aria-controls="sectionId + '-' + tab.value"
            :tabindex="current === tab.value ? 0 : -1"
            class="mv-tab relative z-1 flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full"
            @click="state.selected = tab.value"
          >
            {{ tab.label }}
            <span
              v-if="tab.value === 'comments' && comments?.total != null"
              class="truncate text-xs tabular-nums opacity-75"
              >{{ comments.total.toLocaleString('zh-CN') }}</span
            >
          </BaseButton>
          <span
            class="tab-pill"
            data-slide-pill
            aria-hidden="true"
          />
        </div>
        <h2
          v-else
          :id="sectionId + '-tab-' + current"
          class="flex items-center gap-2 px-4 pt-4 pb-3 text-[15px] font-bold"
        >
          {{ availableSections[0]?.label }}
          <span
            v-if="current === 'comments' && comments?.total != null"
            class="flyout-count rounded-full px-2 text-xs tabular-nums"
            >{{ comments.total.toLocaleString('zh-CN') }}</span
          >
        </h2>
        <div class="mv-panes relative min-h-0 flex-1">
          <section
            v-if="capabilities?.related"
            :id="sectionId + '-related'"
            class="mv-pane panel-scroll min-w-0 overflow-y-auto px-2 pb-2"
            :role="hasTabs ? 'tabpanel' : undefined"
            :inert="current !== 'related'"
            :aria-labelledby="sectionId + '-tab-related'"
            :aria-busy="relatedStatus === 'loading'"
            tabindex="0"
            data-mv-related
          >
            <div
              v-if="relatedStatus === 'loading'"
              class="mv-placeholder"
              role="status"
            >
              <span
                class="h-1.5 w-20 rounded-full bg-white/15"
                :class="{ 'motion-safe:animate-pulse': motion }"
                aria-hidden="true"
              />
              正在加载相关推荐
            </div>
            <div
              v-else-if="relatedStatus === 'error'"
              class="mv-placeholder"
            >
              <BaseButton
                class="mv-retry"
                @click="relatedRetry++"
              >
                重新加载相关推荐
              </BaseButton>
            </div>
            <p
              v-else-if="!related?.videos.length"
              class="mv-placeholder"
            >
              暂无相关推荐。
            </p>
            <template v-else>
              <p
                v-if="related.kind === 'artist'"
                class="px-2.5 pt-0.5 pb-1.5 text-xs font-medium text-white/64"
              >
                同歌手 MV
              </p>
              <ul class="mv-list grid min-w-0 list-none gap-1">
                <li
                  v-for="entry in related.videos"
                  :key="entry.id"
                  class="min-w-0"
                >
                  <a
                    class="mv-related-card flex min-w-0 items-center gap-3 rounded-2xl p-2"
                    :href="resolveVideo(entry).href"
                    :data-mv-related-card="entry.id"
                    @click="openRelated($event, entry)"
                  >
                    <span
                      class="mv-thumb relative grid aspect-video w-[40%] max-w-40 shrink-0 place-items-center overflow-hidden rounded-[11px] bg-white/8 text-white/58"
                      aria-hidden="true"
                    >
                      <Icon
                        :icon="uiIcons['tv-minimal-play']"
                        class="size-5"
                      />
                      <img
                        v-if="entry.coverUrl"
                        :src="entry.coverUrl"
                        alt=""
                        loading="lazy"
                        decoding="async"
                        referrerpolicy="no-referrer"
                        class="absolute inset-0 size-full object-cover"
                        @error="hideCover"
                      />
                      <span
                        v-if="entry.durationMs != null"
                        class="absolute right-1.5 bottom-1.5 rounded-md bg-black/70 px-1.5 text-[11px]/4 font-medium text-white tabular-nums"
                        >{{ formatTime(entry.durationMs / 1000) }}</span
                      >
                    </span>
                    <span class="mv-caption grid min-w-0 flex-1 gap-1">
                      <span
                        class="line-clamp-2 text-[14px] leading-[1.4] font-semibold wrap-anywhere text-white"
                        :title="entry.title"
                        >{{ entry.title }}</span
                      >
                      <span
                        v-if="entry.artists.length"
                        class="truncate text-xs text-white/61"
                        :title="entry.artists.join(' / ')"
                        >{{ entry.artists.join(' / ') }}</span
                      >
                      <span
                        v-if="entry.playCount != null"
                        class="mv-count flex items-center gap-1.5 text-xs text-white/60 tabular-nums"
                      >
                        <Icon
                          :icon="uiIcons['tv-minimal-play']"
                          class="size-3.5"
                          aria-hidden="true"
                        />
                        <span class="sr-only">播放量</span
                        >{{ entry.playCount.toLocaleString('zh-CN') }}
                      </span>
                    </span>
                  </a>
                </li>
              </ul>
            </template>
          </section>
          <section
            v-if="capabilities?.comments"
            :id="sectionId + '-comments'"
            class="mv-pane flex min-w-0 flex-col"
            :role="hasTabs ? 'tabpanel' : undefined"
            :inert="current !== 'comments'"
            :aria-labelledby="sectionId + '-tab-comments'"
            data-mv-comments
          >
            <MusicComments
              ref="comments"
              resource="mvs"
              :platform="platform"
              :id="id"
              :sorts="capabilities.commentSorts"
              :replies-supported="capabilities.commentReplies"
              :motion="motion"
              active
              compact
            />
          </section>
        </div>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.mv-view {
  container-type: inline-size;
}

.mv-layout {
  gap: clamp(1.25rem, 2.1cqi, 1.875rem);
}
.mv-layout:not(.with-side) {
  max-width: min(100%, 1060px);
}
.mv-title {
  font-size: clamp(1.375rem, 2.4cqi, 1.5rem);
  font-weight: 750;
  line-height: 1.3;
}
.mv-badge {
  border: 1px solid rgb(220 235 255 / 24%);
  border-radius: 7px;
  background: rgb(178 215 255 / 10%);
  padding-inline: 6px;
  color: #d2e5fc;
  font-size: 11px;
  line-height: 19px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.liquid-win .mv-badge {
  background: linear-gradient(150deg, #b9eeff33, #98eaff12);
  box-shadow: inset 0 1px #ffffff30;
  color: #cdffff;
}
.mv-field {
  display: flex;
  align-items: center;
  gap: 0.375rem;
}

/* 滚动只发生在当前列表内，简介展开时侧栏仍停留在可视区。 */
.mv-side {
  --side-height: clamp(
    21rem,
    calc(100dvh - var(--player-bar-height) - 6.5rem),
    50rem
  );
  max-block-size: var(--side-height);
}
.mv-tabs {
  background: var(--flyout-soft);
}
.mv-tab {
  color: rgb(255 255 255 / 68%);
  font-size: 13px;
  font-weight: 600;
}
.mv-tab:hover {
  color: white;
}
.mv-tab[aria-selected='true'] {
  color: #161820;
}
.mv-pane {
  min-block-size: 0;
  max-block-size: calc(var(--side-height) - 4.125rem);
}
.mv-pane[data-mv-comments] {
  block-size: calc(var(--side-height) - 4.125rem);
}
.mv-pane[inert] {
  position: absolute;
  inset: 0;
  opacity: 0;
  pointer-events: none;
  transform: translateY(4px);
  visibility: hidden;
}
.mv-pane:focus-visible {
  outline: 2px solid var(--flyout-accent);
  outline-offset: -3px;
  border-radius: 16px;
}
.mv-pane .mv-placeholder {
  min-height: min(14rem, 36vh);
}

/* 宽窗只有一部推荐时突出横幅封面，多条推荐和窄窗沿用横向列表。 */
@container (min-width: 54rem) {
  .mv-layout.with-side {
    grid-template-columns: minmax(0, 1fr) clamp(21.5rem, 33cqi, 25rem);
  }
  .mv-side {
    position: sticky;
    top: 0;
  }
  .mv-list li:only-child .mv-related-card {
    flex-direction: column;
    align-items: stretch;
  }
  .mv-list li:only-child .mv-thumb {
    width: 100%;
    max-width: none;
  }
  .mv-list li:only-child .mv-caption {
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    column-gap: 8px;
  }
  .mv-list li:only-child .mv-caption > :first-child {
    grid-column: 1 / -1;
    font-size: 15px;
  }
  .mv-list li:only-child .mv-count {
    grid-column: 2;
  }
}

.mv-placeholder {
  display: grid;
  min-block-size: 5.5rem;
  place-content: center;
  justify-items: center;
  gap: 0.625rem;
  padding-inline: 0.5rem;
  color: rgb(255 255 255 / 70%);
  font-size: 0.8125rem;
  line-height: 1.55;
  text-align: center;
}

.mv-description-motion {
  transition: max-block-size 200ms ease;
}

.mv-disclosure {
  display: inline-flex;
  min-block-size: 1.875rem;
  align-items: center;
  gap: 0.3rem;
  border-radius: 8px;
  padding-inline: 0.5rem;
  color: #c7dffb;
  font-size: 0.75rem;
  font-weight: 650;
}

.mv-retry {
  min-block-size: 2rem;
  border: 1px solid rgb(255 255 255 / 19%);
  border-radius: 9px;
  padding-inline: 0.75rem;
  color: white;
}

:is(.mv-disclosure, .mv-retry, .mv-related-card):hover {
  background: rgb(255 255 255 / 8%);
}
:is(
  .mv-tab,
  .mv-title,
  .mv-disclosure,
  .mv-retry,
  .mv-related-card
):focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: no-preference) {
  .mv-view:not(.mv-calm)
    :is(.mv-tab, .mv-disclosure, .mv-retry, .mv-related-card) {
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }
  .mv-view:not(.mv-calm) .mv-thumb img {
    transition: transform 200ms ease;
  }
  .mv-view:not(.mv-calm) .mv-related-card:hover img {
    transform: scale(1.04);
  }
  .mv-view:not(.mv-calm) .mv-pane {
    transition:
      opacity 180ms ease,
      transform 200ms ease,
      visibility 0s;
  }
  .mv-view:not(.mv-calm) .mv-pane[inert] {
    transition-duration: 140ms, 160ms, 0s;
    transition-delay: 0s, 0s, 160ms;
  }
  .mv-view:not(.mv-calm) .tab-pill {
    transition: transform 220ms cubic-bezier(0.2, 0.85, 0.3, 1);
  }
}
.mv-calm .tab-pill {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .mv-description-motion,
  .tab-pill {
    transition: none;
  }
}
</style>
