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

const state = reactive({
  // 同一平台不同 MV 能力与内容各自更新。
  capabilities: null as MvCapabilities | null,
  // 评论和推荐会在独立的线上能力请求完成后更新。
  capabilityStatus: 'loading' as 'loading' | 'ready' | 'error',
  // 能力请求失败时允许通过资料区重试。
  capabilityRetry: 0,
  // 当前播放器及信息卡展示的已确认资料。
  detail: null as MvDetail | null,
  // 当前 MV 详情的加载或错误状态。
  detailStatus: 'loading' as
    'loading' | 'ready' | 'missing' | 'unsupported' | 'error',
  // 重试详情只影响当前路由。
  detailRetry: 0,
  // 简介默认折叠为三行，展开由用户主动控制。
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
  capabilityStatus,
  detail,
  detailStatus,
  descriptionExpanded,
  descriptionHeight,
  descriptionExpandable,
  related,
  relatedStatus,
  relatedRetry,
} = toRefs(state)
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
  state.descriptionExpandable = state.descriptionHeight > lineHeight * 3 + 1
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
    data-panel="mv"
  >
    <div class="mv-layout mx-auto grid max-w-360 min-w-0 items-start pb-3">
      <div class="grid min-w-0 content-start gap-5">
        <!-- 放映区先于标题与互动内容，窄窗沿相同顺序阅读。 -->
        <MvVideoPlayer
          :key="platform + ':' + id"
          :platform="platform"
          :id="id"
          :title="title"
          :poster="detail?.coverUrl || linkedTrack?.cover || null"
          :qualities="detail?.qualities ?? []"
          :ready="detailStatus !== 'loading'"
          :enabled="playbackEnabled"
          :detail-failed="detailStatus === 'error'"
        />

        <!-- 播放器下方只保留歌曲名称、歌手与实际平台。 -->
        <header class="grid min-w-0 gap-2">
          <h1
            ref="heading"
            tabindex="-1"
            class="mv-title min-w-0 wrap-anywhere text-white"
          >
            {{ title }}
          </h1>
          <p
            class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 text-sm"
          >
            <span
              v-if="artist"
              class="min-w-0 font-semibold wrap-anywhere text-white/88"
              >{{ artist }}</span
            >
            <span
              v-if="artist"
              class="size-0.75 shrink-0 rounded-full bg-white/38"
              aria-hidden="true"
            />
            <span class="text-xs text-white/63">{{
              platformNames[platform]
            }}</span>
          </p>
        </header>

        <!-- 资料卡呈现平台返回的真实元数据，长简介可在原位展开。 -->
        <section
          class="mv-card grid min-w-0 gap-2.5 px-4 py-3.5"
          data-mv-details
          :aria-labelledby="sectionId + '-details'"
          :aria-busy="detailStatus === 'loading'"
        >
          <h2
            :id="sectionId + '-details'"
            class="text-[13px] font-bold text-white"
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
          <p
            v-else-if="detailStatus === 'unsupported'"
            class="text-xs leading-5 text-white/69"
          >
            当前音乐服务暂未提供该 MV 信息。
          </p>
          <template v-else-if="detail">
            <dl
              v-if="
                publishedDate ||
                detail.durationMs != null ||
                detail.playCount != null
              "
              class="flex min-w-0 flex-wrap gap-x-5 gap-y-1.5 text-xs tabular-nums"
            >
              <div
                v-if="detail.playCount != null"
                class="mv-field"
              >
                <dt>播放量</dt>
                <dd>{{ detail.playCount.toLocaleString('zh-CN') }}</dd>
              </div>
              <div
                v-if="publishedDate"
                class="mv-field"
              >
                <dt>发布日期</dt>
                <dd>{{ publishedDate }}</dd>
              </div>
              <div
                v-if="detail.durationMs != null"
                class="mv-field"
              >
                <dt>时长</dt>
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
                    : '3lh',
                }"
                data-mv-description
              >
                <p
                  ref="description"
                  class="wrap-anywhere whitespace-pre-wrap text-white/79"
                >
                  {{ detail.description }}
                </p>
              </div>
              <BaseButton
                v-if="descriptionExpandable"
                class="mv-disclosure justify-self-start"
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

        <!-- 评论始终处于主列，以已有分页与排序读取该视频的评论。 -->
        <section
          class="grid min-w-0 gap-2.5"
          data-mv-comments
          :aria-labelledby="sectionId + '-comments'"
          :aria-busy="capabilityStatus === 'loading'"
        >
          <h2
            :id="sectionId + '-comments'"
            class="text-[clamp(1rem,2.1cqi,1.2rem)] font-extrabold text-white"
          >
            评论
          </h2>
          <MusicComments
            resource="mvs"
            v-if="capabilities?.comments"
            :key="platform + ':' + id"
            :platform="platform"
            :id="id"
            :sorts="capabilities.commentSorts"
            :replies-supported="capabilities.commentReplies"
            :motion="motion"
            active
          />
          <p
            v-else
            class="mv-card mv-placeholder"
            :role="capabilityStatus === 'loading' ? 'status' : undefined"
          >
            {{
              capabilityStatus === 'loading'
                ? '正在确认评论可用性。'
                : capabilityStatus === 'error'
                  ? '暂时无法加载 MV 评论。'
                  : '当前平台暂未提供 MV 评论。'
            }}
          </p>
        </section>
      </div>

      <!-- 宽窗常驻推荐栏，窄窗下放到评论之后。 -->
      <aside
        class="mv-card grid min-w-0 content-start gap-2.5 p-3"
        data-mv-related
        :aria-labelledby="sectionId + '-related'"
        :aria-busy="
          capabilityStatus === 'loading' || relatedStatus === 'loading'
        "
      >
        <h2
          :id="sectionId + '-related'"
          class="px-1 pt-0.5 text-base font-extrabold text-white"
        >
          相关推荐
        </h2>
        <p
          v-if="!capabilities?.related"
          class="mv-placeholder"
          :role="capabilityStatus === 'loading' ? 'status' : undefined"
        >
          {{
            capabilityStatus === 'loading'
              ? '正在确认相关推荐可用性。'
              : capabilityStatus === 'error'
                ? '暂时无法加载相关推荐。'
                : '当前平台暂未提供相关推荐。'
          }}
        </p>
        <div
          v-else-if="relatedStatus === 'loading'"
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
            class="px-1 text-xs text-white/66"
          >
            同歌手 MV
          </p>
          <ul class="grid min-w-0 list-none gap-1">
            <li
              v-for="entry in related.videos"
              :key="entry.id"
              class="min-w-0"
            >
              <a
                class="mv-related-card flex min-w-0 items-start gap-2.5 rounded-xl p-1.5"
                :href="resolveVideo(entry).href"
                :data-mv-related-card="entry.id"
                @click="openRelated($event, entry)"
              >
                <span
                  class="relative grid aspect-video w-[min(45%,7.5rem)] shrink-0 place-items-center overflow-hidden rounded-lg bg-white/8 text-white/58"
                  aria-hidden="true"
                >
                  <svg
                    class="size-4"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                  >
                    <path d="M8 5v14l11-7z" />
                  </svg>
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
                    class="absolute right-1 bottom-1 rounded-sm bg-black/75 px-1 font-mono text-[10px] text-white"
                    >{{ formatTime(entry.durationMs / 1000) }}</span
                  >
                </span>
                <span class="grid min-w-0 flex-1 gap-1 pt-0.5">
                  <span
                    class="line-clamp-2 text-[13px] leading-[1.35] font-semibold wrap-anywhere text-white"
                    :title="entry.title"
                    >{{ entry.title }}</span
                  >
                  <span
                    v-if="entry.artists.length"
                    class="truncate text-xs text-white/61"
                    :title="entry.artists.join(' / ')"
                    >{{ entry.artists.join(' / ') }}</span
                  >
                </span>
              </a>
            </li>
          </ul>
        </template>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.mv-view {
  container-type: inline-size;
}

.mv-layout {
  gap: clamp(1.25rem, 2.1cqi, 1.75rem);
}

.mv-title {
  font-size: clamp(1.35rem, 3cqi, 1.875rem);
  font-weight: 760;
  line-height: 1.2;
}

.mv-card {
  border: 1px solid rgb(255 255 255 / 13%);
  border-radius: 16px;
  background: rgb(24 25 33 / 65%);
  backdrop-filter: blur(22px);
  box-shadow: 0 9px 25px rgb(0 0 0 / 20%);
}

.liquid-win .mv-card {
  border-color: rgb(255 255 255 / 27%);
  background:
    linear-gradient(155deg, rgb(255 255 255 / 13%), rgb(255 255 255 / 3%) 68%),
    rgb(20 24 31 / 73%);
  backdrop-filter: blur(16px) saturate(1.42);
  box-shadow:
    0 10px 28px rgb(0 0 0 / 24%),
    inset 0 1px 0 rgb(255 255 255 / 28%);
}

.mv-field {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  gap: 0.25rem 0.375rem;
}

.mv-field dt {
  color: rgb(255 255 255 / 61%);
}

.mv-field dd {
  min-width: 0;
  overflow-wrap: anywhere;
  color: rgb(255 255 255 / 89%);
  font-weight: 600;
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
  color: rgb(255 255 255 / 91%);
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

:is(.mv-disclosure, .mv-retry, .mv-related-card) {
  transition: background-color 160ms ease;
}

:is(.mv-disclosure, .mv-retry, .mv-related-card):hover {
  background: rgb(255 255 255 / 9%);
}

:is(.mv-title, .mv-disclosure, .mv-retry, .mv-related-card):focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 2px;
}

.calm :is(.mv-disclosure, .mv-retry, .mv-related-card) {
  transition: none;
}

@container (min-width: 49rem) {
  .mv-layout {
    grid-template-columns: minmax(0, 1fr) clamp(17rem, 30cqi, 24rem);
  }
}

@media (prefers-reduced-motion: reduce) {
  :is(.mv-disclosure, .mv-description-motion, .mv-retry, .mv-related-card) {
    transition: none;
  }
}
</style>
