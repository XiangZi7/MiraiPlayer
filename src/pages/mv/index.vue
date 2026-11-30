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
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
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
import { useSlidingPill } from '@/composables/useSlidingPill'
import MvComments from '@/pages/mv/components/mv-comments.vue'
import MvVideoPlayer from '@/pages/mv/components/mv-video-player.vue'
import { notify } from '@/services/notification'
import { platformNames } from '@/services/player/catalog'
import { formatTime } from '@/utils/format'

defineOptions({ name: 'MvView' })
const props = defineProps<{ platform: MusicPlatform; id: string }>()
const router = useRouter()
const { state: playerState, tracks, controller } = usePlayer()
const heading = useTemplateRef<HTMLHeadingElement>('heading')
const tabList = useTemplateRef<HTMLElement>('tabList')
const tabPrefix = useId()
const tabs = [
  { id: 'info', label: 'MV 信息' },
  { id: 'comments', label: '评论' },
  { id: 'related', label: '相关推荐' },
] as const
type Tab = (typeof tabs)[number]['id']

const state = reactive({
  // 同一平台不同 MV 能力与内容各自更新。
  capabilities: null as MvCapabilities | null,
  // 评论和推荐会在独立的线上能力请求完成后更新。
  capabilityStatus: 'loading' as 'loading' | 'ready' | 'error',
  // 当前播放器及信息卡展示的已确认资料。
  detail: null as MvDetail | null,
  // 当前 MV 详情的加载或错误状态。
  detailStatus: 'loading' as
    'loading' | 'ready' | 'missing' | 'unsupported' | 'error',
  // 重试详情只影响当前路由。
  detailRetry: 0,
  // 侧栏三个区域共用同一组标签。
  tab: 'info' as Tab,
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
  detailRetry,
  tab,
  related,
  relatedStatus,
  relatedRetry,
} = toRefs(state)
useSlidingPill(tabList, () => state.tab)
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
const sourceUrl = computed(() => {
  // 平台未回传详情时仍可定位同一个 MV 的原站页面。
  const { id, platform } = props
  const fallback = /^[1-9]\d{0,19}$/.test(id)
    ? {
        netease: `https://music.163.com/mv?id=${id}`,
        kugou: `https://www.kugou.com/mvweb/html/mv_${id}.html`,
        kuwo: `https://www.kuwo.cn/mvplay/${id}`,
      }[platform]
    : ''
  const url = state.detail?.sourceUrl
  if (!url) return fallback
  try {
    const parsed = new URL(url)
    return ['https:', 'http:'].includes(parsed.protocol) &&
      !parsed.username &&
      !parsed.password
      ? parsed.href
      : fallback
  } catch {
    return fallback
  }
})
let relatedKey = ''

// 切换推荐时将键盘焦点移到新标题，同时清空旧 MV 的面板。
watch([() => props.platform, () => props.id], async () => {
  state.tab = 'info'
  state.related = null
  state.relatedStatus = 'idle'
  relatedKey = ''
  await nextTick()
  heading.value?.focus({ preventScroll: true })
})

// 网易云桌面端直接加载详情，线上能力单独更新评论和推荐，切换页面时作废旧结果。
watch(
  [() => props.platform, () => props.id, detailRetry],
  async ([platform, id], _, onCleanup) => {
    const request = new AbortController()
    onCleanup(() => request.abort())
    state.detail = null
    state.capabilities = null
    state.capabilityStatus = 'loading'
    state.detailStatus = 'loading'
    const native = usesNativeNeteaseMv(platform)
    const remoteCapabilities = getMvCapabilities(request.signal)
      .then(result => {
        const enabled = result[platform] ?? null
        if (!request.signal.aborted) {
          state.capabilities = enabled
          state.capabilityStatus = 'ready'
        }
        return enabled
      })
      .catch(error => {
        if (!request.signal.aborted) state.capabilityStatus = 'error'
        throw error
      })
    try {
      if (native) void remoteCapabilities.catch(() => undefined)
      else {
        const enabled = await remoteCapabilities
        if (request.signal.aborted) return
        if (!enabled?.detail) {
          state.detailStatus = 'unsupported'
          return
        }
      }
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

// 相关推荐首次展开时读取，保留当前来源有序且不含当前 MV 的真实结果。
watch(
  [
    tab,
    () => state.capabilities?.related,
    () => props.platform,
    () => props.id,
    relatedRetry,
  ],
  async ([active, supported, platform, id, attempt], _, onCleanup) => {
    if (active !== 'related' || !supported) return
    const key = JSON.stringify([platform, id, attempt])
    if (key === relatedKey) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    state.relatedStatus = 'loading'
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
      relatedKey = key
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

// 方向键、Home 和 End 切换并聚焦标签，Tab 保持浏览器默认顺序。
async function moveTab(event: KeyboardEvent): Promise<void> {
  const index = tabs.findIndex(entry => entry.id === state.tab)
  let next = index
  if (event.key === 'ArrowRight') next = (index + 1) % tabs.length
  else if (event.key === 'ArrowLeft')
    next = (index + tabs.length - 1) % tabs.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = tabs.length - 1
  else return
  event.preventDefault()
  event.stopPropagation()
  state.tab = tabs[next]!.id
  await nextTick()
  tabList.value
    ?.querySelector<HTMLElement>('[aria-selected="true"]')
    ?.focus({ preventScroll: true })
}

// 有效的原平台链接由桌面客户端交给系统浏览器打开。
async function openSource(event: MouseEvent): Promise<void> {
  if (!isTauri() || !sourceUrl.value) return
  event.preventDefault()
  try {
    await openUrl(sourceUrl.value)
  } catch {
    notify('无法打开原平台，请重试。', 'error')
  }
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
    <div class="mv-layout mx-auto grid max-w-[1280px] min-w-0 gap-4 pb-1">
      <!-- 标题、歌手和来源介绍正在查看的 MV。 -->
      <header class="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div class="min-w-0 flex-1">
          <p class="flex items-center gap-2 text-xs text-white/70">
            <span class="mv-badge">MV</span>{{ platformNames[platform] }}
          </p>
          <h1
            ref="heading"
            tabindex="-1"
            class="mt-1.5 text-[clamp(1.375rem,2vw,1.875rem)] leading-tight font-extrabold tracking-tight wrap-anywhere text-white"
          >
            {{ title }}
          </h1>
          <p
            v-if="artist"
            class="mt-1.5 text-sm leading-5 wrap-anywhere text-white/70"
          >
            {{ artist }}
          </p>
        </div>
        <a
          v-if="
            sourceUrl &&
            detailStatus !== 'loading' &&
            detailStatus !== 'missing'
          "
          class="mv-source-link flex min-h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/16 px-2.5 text-xs font-semibold text-white/85"
          :href="sourceUrl"
          target="_blank"
          rel="noopener noreferrer"
          @click="openSource"
        >
          打开原平台
          <svg
            viewBox="0 0 24 24"
            class="size-3.5"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M7 17 17 7M7 7h10v10" />
          </svg>
        </a>
      </header>

      <div class="mv-columns grid min-w-0 items-start gap-4">
        <!-- 大画幅视频播放器与一个紧凑的播放控制栏。 -->
        <MvVideoPlayer
          :key="platform + ':' + id"
          class="mv-video-anchor"
          :platform="platform"
          :id="id"
          :title="title"
          :poster="detail?.coverUrl ?? null"
          :qualities="detail?.qualities ?? []"
          :ready="detailStatus !== 'loading'"
          :enabled="playbackEnabled"
          :detail-failed="detailStatus === 'error'"
        >
          <!-- 详情缺失时将同一视频的原站入口放到播放器内。 -->
          <template
            v-if="detailStatus === 'missing' && sourceUrl"
            #source-action
          >
            <a
              class="mv-source-link inline-flex min-h-10 items-center justify-center rounded-full border border-white/30 bg-black/65 px-4 text-[13px] font-semibold text-white"
              :href="sourceUrl"
              target="_blank"
              rel="noopener noreferrer"
              @click="openSource"
              >打开原平台</a
            >
          </template>
        </MvVideoPlayer>

        <!-- HeroUI 面板使用真实可见的标签状态与共享内容容器。 -->
        <aside
          class="mv-panel grid min-w-0"
          aria-label="MV 资料与互动"
        >
          <div class="mv-panel-heading px-3 pt-3">
            <div
              ref="tabList"
              class="mv-tabs relative isolate flex w-full min-w-0 gap-0.5 rounded-xl border border-white/10 bg-black/15 p-1"
              role="tablist"
              aria-label="MV 内容"
              @keydown="moveTab"
            >
              <BaseButton
                v-for="entry in tabs"
                :id="tabPrefix + '-tab-' + entry.id"
                :key="entry.id"
                class="mv-tab relative z-1 min-h-8 flex-1 rounded-lg px-1.5 text-xs font-semibold whitespace-nowrap"
                role="tab"
                :aria-selected="tab === entry.id"
                :aria-controls="tabPrefix + '-panel-' + entry.id"
                :tabindex="tab === entry.id ? 0 : -1"
                :data-slide-value="entry.id"
                @click="tab = entry.id"
                >{{ entry.label }}</BaseButton
              >
              <span
                class="mv-tab-pill pointer-events-none absolute top-0 left-0 z-0 rounded-lg opacity-0"
                data-slide-pill
                aria-hidden="true"
              />
            </div>
          </div>
          <div class="mv-panels grid min-w-0 px-3 pt-3 pb-3">
            <!-- 信息采用资料卡结构，只渲染当前来源明确给出的字段。 -->
            <Transition
              name="mv-panel-fade"
              :css="motion"
            >
              <section
                v-show="tab === 'info'"
                :id="tabPrefix + '-panel-info'"
                class="mv-tab-content min-w-0"
                role="tabpanel"
                :aria-labelledby="tabPrefix + '-tab-info'"
                :aria-busy="detailStatus === 'loading'"
                :inert="tab !== 'info'"
              >
                <div
                  v-if="detailStatus === 'loading'"
                  class="mv-placeholder"
                  role="status"
                >
                  <span
                    class="h-2 w-24 rounded-full bg-white/12"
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
                    @click="detailRetry++"
                    >重新加载 MV 信息</BaseButton
                  >
                </div>
                <p
                  v-else-if="detailStatus === 'missing'"
                  class="mv-placeholder"
                >
                  原平台暂未返回该 MV 的公开详情。
                </p>
                <p
                  v-else-if="detailStatus === 'unsupported'"
                  class="mv-placeholder"
                >
                  当前音乐服务暂未提供该 MV 信息。
                </p>
                <div
                  v-else-if="detail"
                  class="grid gap-3"
                >
                  <dl class="grid gap-2.5 text-xs">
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
                    <div
                      v-if="detail.playCount != null"
                      class="mv-field"
                    >
                      <dt>播放量</dt>
                      <dd>{{ detail.playCount.toLocaleString('zh-CN') }}</dd>
                    </div>
                  </dl>
                  <div
                    v-if="detail.description"
                    class="grid gap-1.5 border-t border-white/10 pt-3"
                  >
                    <h2 class="text-[13px] font-semibold text-white">简介</h2>
                    <p
                      class="text-[13px] leading-[1.65] wrap-anywhere whitespace-pre-wrap text-white/80"
                    >
                      {{ detail.description }}
                    </p>
                  </div>
                  <p
                    v-else
                    class="text-xs text-white/70"
                  >
                    平台未提供简介。
                  </p>
                </div>
              </section>
            </Transition>

            <!-- 评论按当前视频和可用能力分页，返回标签会保留已读的当前页。 -->
            <Transition
              name="mv-panel-fade"
              :css="motion"
            >
              <section
                v-show="tab === 'comments'"
                :id="tabPrefix + '-panel-comments'"
                class="mv-tab-content min-w-0"
                role="tabpanel"
                :aria-labelledby="tabPrefix + '-tab-comments'"
                :inert="tab !== 'comments'"
              >
                <MvComments
                  v-if="capabilities?.comments"
                  :platform="platform"
                  :id="id"
                  :sorts="capabilities.commentSorts"
                  :active="tab === 'comments'"
                  :motion="motion"
                />
                <p
                  v-else
                  class="mv-placeholder"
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
            </Transition>

            <!-- 推荐条目按原平台数据展示；同歌手目录会明确标注。 -->
            <Transition
              name="mv-panel-fade"
              :css="motion"
            >
              <section
                v-show="tab === 'related'"
                :id="tabPrefix + '-panel-related'"
                class="mv-tab-content min-w-0"
                role="tabpanel"
                :aria-labelledby="tabPrefix + '-tab-related'"
                :aria-busy="relatedStatus === 'loading'"
                :inert="tab !== 'related'"
              >
                <p
                  v-if="!capabilities?.related"
                  class="mv-placeholder"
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
                    class="h-2 w-24 rounded-full bg-white/12"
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
                    >重新加载相关推荐</BaseButton
                  >
                </div>
                <p
                  v-else-if="!related?.videos.length"
                  class="mv-placeholder"
                >
                  暂无相关推荐。
                </p>
                <div
                  v-else
                  class="grid min-w-0 gap-2"
                >
                  <h2
                    v-if="related.kind === 'artist'"
                    class="px-1 text-xs font-semibold text-white/75"
                  >
                    同歌手 MV
                  </h2>
                  <ul class="grid min-w-0 list-none gap-1">
                    <li
                      v-for="entry in related.videos"
                      :key="entry.id"
                      class="min-w-0"
                    >
                      <a
                        class="mv-related-card flex min-w-0 items-center gap-2.5 rounded-xl border border-transparent p-1.5"
                        :href="resolveVideo(entry).href"
                        :data-mv-related-card="entry.id"
                        @click="openRelated($event, entry)"
                      >
                        <span
                          class="relative grid aspect-video w-[86px] shrink-0 place-items-center overflow-hidden rounded-md bg-white/8 text-white/60"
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
                            class="absolute right-0.5 bottom-0.5 rounded-sm bg-black/70 px-1 font-mono text-[10px] text-white"
                            >{{ formatTime(entry.durationMs / 1000) }}</span
                          >
                        </span>
                        <span class="grid min-w-0 flex-1 gap-1">
                          <span
                            class="line-clamp-2 text-[13px] leading-4 font-semibold wrap-anywhere text-white"
                            :title="entry.title"
                            >{{ entry.title }}</span
                          >
                          <span
                            v-if="entry.artists.length"
                            class="truncate text-xs text-white/65"
                            :title="entry.artists.join(' / ')"
                            >{{ entry.artists.join(' / ') }}</span
                          >
                        </span>
                      </a>
                    </li>
                  </ul>
                </div>
              </section>
            </Transition>
          </div>
        </aside>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mv-view {
  container-type: inline-size;
}
.mv-badge {
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 5px;
  padding: 1px 5px;
  font: 600 10px/1.4 var(--font-mono);
  color: rgb(255 255 255 / 90%);
}
.mv-panel {
  border: 1px solid rgb(255 255 255 / 16%);
  border-radius: 18px;
  background: rgb(20 21 30 / 68%);
  backdrop-filter: blur(20px);
  box-shadow: 0 12px 24px rgb(0 0 0 / 24%);
}
.liquid-win .mv-panel {
  border-color: rgb(255 255 255 / 32%);
  background:
    linear-gradient(157deg, rgb(255 255 255 / 14%), rgb(255 255 255 / 5%) 65%),
    rgb(21 22 30 / 70%);
  backdrop-filter: blur(14px) saturate(1.36);
  box-shadow:
    0 12px 24px rgb(0 0 0 / 24%),
    inset 0 1px 0 rgb(255 255 255 / 32%);
}
.mv-tabs {
  overflow: visible;
}
.mv-tab {
  color: rgb(255 255 255 / 70%);
}
.mv-tab[aria-selected='true'],
.mv-tab:hover {
  color: white;
}
.mv-tab-pill {
  border: 1px solid rgb(255 255 255 / 12%);
  background: rgb(255 255 255 / 12%);
  transition:
    transform 180ms ease,
    opacity 160ms ease;
}
.liquid-win .mv-tab-pill {
  border-color: rgb(255 255 255 / 22%);
  background: linear-gradient(
    160deg,
    rgb(255 255 255 / 22%),
    rgb(255 255 255 / 8%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 28%);
}
.mv-tab-content {
  grid-area: 1 / 1;
}
.mv-placeholder {
  display: grid;
  min-height: 170px;
  place-content: center;
  justify-items: center;
  gap: 9px;
  color: rgb(255 255 255 / 73%);
  font-size: 12px;
  text-align: center;
}
.mv-field {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.mv-field dt {
  color: rgb(255 255 255 / 65%);
}
.mv-field dd {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: right;
  color: rgb(255 255 255 / 88%);
}
.mv-retry {
  min-height: 32px;
  border: 1px solid rgb(255 255 255 / 19%);
  border-radius: 8px;
  padding-inline: 12px;
  color: white;
}
.mv-retry,
.mv-source-link,
.mv-related-card {
  transition: background-color 160ms ease;
}
.mv-related-card:hover,
.mv-source-link:hover,
.mv-retry:hover {
  background: rgb(255 255 255 / 9%);
}
.mv-tab:focus-visible,
.mv-source-link:focus-visible,
.mv-related-card:focus-visible,
.mv-retry:focus-visible {
  outline: 2px solid rgb(255 255 255 / 76%);
  outline-offset: 2px;
}
.mv-panel-fade-enter-active {
  transition: opacity 150ms ease 95ms;
}
.mv-panel-fade-leave-active {
  transition: opacity 95ms ease;
}
.mv-panel-fade-enter-from,
.mv-panel-fade-leave-to {
  opacity: 0;
}
.calm :is(.mv-tab-pill, .mv-retry, .mv-source-link, .mv-related-card) {
  transition: none;
}
@container (min-width: 46rem) {
  .mv-columns {
    grid-template-columns: minmax(0, 1fr) minmax(16.5rem, 33%);
  }
  .mv-video-anchor {
    position: sticky;
    top: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .mv-tab-pill,
  .mv-retry,
  .mv-source-link,
  .mv-related-card,
  .mv-panel-fade-enter-active,
  .mv-panel-fade-leave-active {
    transition: none;
  }
}
</style>
