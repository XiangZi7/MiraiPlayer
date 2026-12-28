<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener, useTimeoutFn } from '@vueuse/core'
import { useRouter } from 'vue-router'
import type { MusicPlatform } from '@/api'
import { getMvPlayback, type MvPlayback } from '@/api/mv'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import { artworkColor } from '@/services/player/artwork-color'
import { notify } from '@/services/notification'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  platform: MusicPlatform
  id: string
  title: string
  poster: string | null
  durationMs?: number | null
  qualities: string[]
  ready: boolean
  enabled: boolean
  detailFailed: boolean
}>()
const { state: mainPlayer, controller } = usePlayer()
const router = useRouter()

// 独立深链没有站内历史时回到搜索，正常入口使用播放器原有的后退栈。
function leaveUnavailable(): void {
  if (router.options.history.state.back) router.back()
  else controller()?.navigate('search')
}
const frame = useTemplateRef<HTMLElement>('frame')
const video = useTemplateRef<HTMLVideoElement>('video')
const controls = useTemplateRef<HTMLElement>('controls')
const speedOptions = [0.75, 1, 1.25, 1.5, 2].map(value => ({
  value: String(value),
  label: `${value}×`,
}))
const state = reactive({
  // 静态海报的主色只用作画面外的微光，不采集视频帧。
  ambient: undefined as string | undefined,
  // 当前会话临时地址和平台返回的实际播放状态。
  source: null as MvPlayback | null,
  // 已应用的用户画质选择，空字符串表示自动。
  quality: '',
  // 获取地址期间避免重复提交。
  pending: false,
  // 区分版权方暂时停用、普通无源和可重试的加载失败。
  problem: '' as '' | 'retry' | 'unavailable' | 'rights_restricted',
  // 实际媒体事件同步播放和缓冲指示。
  playing: false,
  // 首次加载或重新缓冲。
  buffering: false,
  // 由视频元素提供的播放进度。
  position: 0,
  // 以实际媒体长度作为总时长。
  duration: 0,
  // 从媒体缓冲区间得到的轨道百分比。
  buffered: 0,
  // 拖动时只预览时间，提交后才跳转。
  scrub: null as number | null,
  // 鼠标悬停时的时间提示，以轨道百分比定位。
  hover: null as number | null,
  // 当前 MV 的倍速，切换画质时保留。
  rate: '1',
  // 单独控制当前视频的声音，初始与音乐音量一致。
  volume: Math.min(
    1,
    Math.max(0, (mainPlayer.muted ? 0 : mainPlayer.vol) / 100)
  ),
  // 全屏保留必要的播放控件。
  fullscreen: false,
  // 播放期间指针静止后收起画面控制栏。
  idle: false,
  // 控制栏悬停时保持可以操作。
  controlsHovered: false,
})
const {
  source,
  quality,
  pending,
  playing,
  buffering,
  duration,
  buffered,
  volume,
  fullscreen,
  rate,
} = toRefs(state)
// 海报可能晚于视频详情返回，切换后忽略上一次取色。
watch(
  () => props.poster,
  async (poster, _, onCleanup) => {
    state.ambient = undefined
    if (!poster) return
    let current = true
    onCleanup(() => { current = false })
    const color = await artworkColor(poster, document)
    if (current) state.ambient = color?.join(' ')
  },
  { immediate: true }
)
// 播放前可展示详情提供的时长，取得音源后只使用实际媒体长度。
const timeLabel = computed(() => {
  const seconds = !state.source && props.durationMs ? props.durationMs / 1000 : state.duration
  return seconds ? formatTime(seconds) : '--:--'
})
const shownPosition = computed(() => state.scrub ?? state.position)
const shownProgress = computed(() =>
  state.duration
    ? Math.min(100, (shownPosition.value / state.duration) * 100)
    : 0
)
const chromeHidden = computed(
  () =>
    state.idle &&
    state.playing &&
    !state.buffering &&
    !state.pending &&
    !state.controlsHovered
)
const qualityOptions = computed(() => [
  { value: '', label: '自动' },
  ...props.qualities.map(value => ({
    value,
    label: /^\d+$/.test(value) ? `${value}p` : value,
  })),
])
const displayedQuality = computed(
  () =>
    qualityOptions.value.find(option => option.value === state.source?.quality)
      ?.label ??
    state.source?.quality ??
    undefined
)
// 为播放和重新检查共用的控件提供与当前状态一致的名称。
const playLabel = computed(() => {
  if (state.pending) return '正在获取播放地址'
  if (state.playing) return '暂停 MV'
  if (state.problem === 'retry') return '重试播放'
  if (state.problem) return '重新检查播放'
  return '播放 MV'
})
// 无播放授权时保留重查入口，隐藏无法操作的进度、音量和倍速。
const unavailable = computed(() => props.ready && (!props.enabled ||
  state.problem === 'unavailable' || state.problem === 'rights_restricted'))

// 在视频区域说明平台限制或加载结果。
const stageStatus = computed(() => {
  if (!props.ready) return '正在加载 MV'
  if (!props.enabled)
    return props.detailFailed
      ? '请重新加载 MV 信息'
      : '当前 MV 暂未提供站内播放'
  if (state.problem === 'rights_restricted')
    return '应版权方要求，该 MV 暂时无法播放'
  if (state.problem === 'unavailable') return '该 MV 当前不可播放'
  if (state.problem === 'retry') return '播放未完成'
  return ''
})
let playbackRequest: AbortController | undefined
let pendingSeek = 0
let savedVolume = state.volume || 0.7
let surfacePointer = ''

// 沿用 MiraiTV 的控制栏唤醒与闲置收起，焦点和菜单打开时保持显示。
const { start: countIdle, stop: cancelIdle } = useTimeoutFn(
  () => {
    if (
      !controls.value?.matches(':focus-within') &&
      !controls.value?.querySelector('[aria-expanded="true"]')
    )
      state.idle = true
  },
  2600,
  { immediate: false }
)

// 操作画面时立即唤醒控制栏，播放状态稳定后才开始计时。
function wakeChrome(): void {
  state.idle = false
  cancelIdle()
  if (
    state.playing &&
    !state.pending &&
    !state.buffering &&
    !state.controlsHovered
  )
    countIdle()
}

watch([playing, pending, buffering, () => state.controlsHovered], wakeChrome)

// 切换内容或离开页面时释放地址，并作废尚未完成的播放请求。
function resetMedia(): void {
  playbackRequest?.abort()
  playbackRequest = undefined
  video.value?.pause()
  if (video.value?.hasAttribute('src')) {
    video.value.removeAttribute('src')
    video.value.load()
  }
  pendingSeek = 0
  state.source = null
  state.pending = false
  state.problem = ''
  state.playing = false
  state.buffering = false
  state.position = 0
  state.duration = 0
  state.buffered = 0
  state.scrub = null
  state.hover = null
  state.rate = '1'
  state.quality = ''
  state.idle = false
}

watch([() => props.platform, () => props.id], resetMedia, { flush: 'sync' })
onBeforeUnmount(resetMedia)

// 音乐开始取源或播放时取消旧请求，让出音频。
watch(
  () => mainPlayer.playing || mainPlayer.audioLoading,
  active => {
    if (!active) return
    playbackRequest?.abort()
    state.pending = false
    video.value?.pause()
  },
  { flush: 'sync' }
)

// 异步播放被浏览器拒绝时保留地址，等待用户直接操作视频按钮。
async function playMedia(
  element: HTMLVideoElement,
  request?: AbortController
): Promise<void> {
  controller()?.dispatch({ type: 'pause' })
  element.volume = state.volume
  try {
    await element.play()
  } catch (error) {
    if (request?.signal.aborted || element !== video.value) return
    if (
      error instanceof DOMException &&
      ['NotAllowedError', 'AbortError'].includes(error.name)
    )
      return
    markMediaFailure()
  }
}

// 每次获准后才替换临时媒体，切档失败继续保留当前画质。
async function loadPlayback(
  nextQuality: string,
  resume: boolean
): Promise<void> {
  if (!props.enabled || !props.ready) return
  if (resume) controller()?.dispatch({ type: 'pause' })
  playbackRequest?.abort()
  const request = new AbortController()
  playbackRequest = request
  const previous = state.source?.url
  state.pending = true
  state.problem = ''
  try {
    const result = await getMvPlayback(
      props.platform,
      props.id,
      nextQuality || undefined,
      request.signal
    )
    if (request.signal.aborted) return
    if (result.status === 'unavailable' || !result.url) {
      if (previous) notify('当前画质暂不可播放，已保留原画质。', 'error')
      else
        state.problem =
          result.reason === 'rights_restricted'
            ? 'rights_restricted'
            : 'unavailable'
      return
    }
    const element = video.value
    if (!element) return
    if (result.url !== previous) {
      pendingSeek = state.position
      state.buffered = 0
      state.scrub = null
      element.pause()
      state.source = result
      await nextTick()
    } else state.source = result
    if (request.signal.aborted || element !== video.value) return
    state.quality = nextQuality
    state.pending = false
    if (resume) void playMedia(element, request)
  } catch (error) {
    if (request.signal.aborted) return
    if (!previous && error instanceof Error && error.name === 'not_found') {
      state.problem = 'unavailable'
      return
    }
    if (!previous) state.problem = 'retry'
    notify(
      error instanceof Error ? error.message : '无法获取 MV 播放地址，请重试。',
      'error'
    )
  } finally {
    if (playbackRequest === request) {
      playbackRequest = undefined
      state.pending = false
    }
  }
}

// 正常暂停后复用地址，重试时重新向平台获取授权。
function togglePlayback(): void {
  const element = video.value
  if (!element || state.pending) return
  if (!element.paused) element.pause()
  else if (state.source?.url && !state.problem) void playMedia(element)
  else void loadPlayback(state.quality, true)
}

// 切换清晰度时延续正在播放或暂停的状态。
function chooseQuality(value: string): void {
  if (value !== state.quality) void loadPlayback(value, state.playing)
}

// 新源就绪时恢复旧位置，并按实际试看长度限制进度。
function updateMetadata(): void {
  const element = video.value
  if (!element) return
  element.volume = state.volume
  element.playbackRate = Number(state.rate)
  if (!Number.isFinite(element.duration)) return
  state.duration = element.duration
  if (pendingSeek > 0) {
    element.currentTime = Math.min(
      pendingSeek,
      Math.max(0, state.duration - 0.1)
    )
    pendingSeek = 0
  }
  state.position = element.currentTime
  updateBuffered()
}

// 媒体错误时释放失效地址，用户可以重新解析视频。
function markMediaFailure(): void {
  if (!state.source || state.problem === 'retry') return
  state.source = null
  state.problem = 'retry'
  stopMedia()
  notify('视频加载失败，请重试。', 'error')
}

// 使用实际播放事件再次确认主音乐暂停。
function startMedia(): void {
  controller()?.dispatch({ type: 'pause' })
  state.playing = true
}

// 播放结束或暂停时及时恢复视频控件。
function stopMedia(): void {
  state.playing = false
  state.buffering = false
}

// 媒体时间事件更新定位，不另起计时器。
function updatePosition(event: Event): void {
  state.position = (event.currentTarget as HTMLVideoElement).currentTime
}

// 将视频读取到的已缓冲区间映射到进度条。
function updateBuffered(): void {
  const element = video.value
  const ranges = element?.buffered
  const end = ranges?.length ? ranges.end(ranges.length - 1) : 0
  state.buffered = state.duration
    ? Math.min(100, (end / state.duration) * 100)
    : 0
}

// 跳转时限制在实际可播放时长内，键盘和进度条共用此路径。
function seekTo(seconds: number): void {
  if (!video.value || !state.duration) return
  const time = Math.max(0, Math.min(seconds, state.duration))
  video.value.currentTime = time
  state.position = time
}

// 拖动进度时更新预览位置，避免连续向视频请求跳转。
function previewSeek(event: Event): void {
  state.scrub = (event.currentTarget as HTMLInputElement).valueAsNumber
}

// 松手或键盘调整完后提交实际跳转。
function commitSeek(event: Event): void {
  seekTo((event.currentTarget as HTMLInputElement).valueAsNumber)
  state.scrub = null
}

// 用鼠标在轨道上指向的位置显示对应时间。
function hoverTrack(event: PointerEvent): void {
  if (event.pointerType !== 'mouse' || !state.duration) return
  const track = (event.currentTarget as HTMLElement).getBoundingClientRect()
  state.hover = Math.min(
    100,
    Math.max(0, ((event.clientX - track.left) / track.width) * 100)
  )
}

// 视频音量独立于音乐，保留静音前音量供恢复。
function setVolume(value: number): void {
  state.volume = Math.min(1, Math.max(0, value))
  if (state.volume > 0) savedVolume = state.volume
  if (video.value) video.value.volume = state.volume
}

// 接收原生音量滑杆的键盘和指针调整。
function changeVolume(event: Event): void {
  setVolume((event.currentTarget as HTMLInputElement).valueAsNumber)
}

// 沿用画面音量切换，静音后恢复上一次音量。
function toggleMute(): void {
  setVolume(state.volume ? 0 : savedVolume)
}

// 倍速只更新当前视频，并在选画质后继续沿用。
function chooseSpeed(value: string): void {
  state.rate = value
  if (video.value) video.value.playbackRate = Number(value)
}

// 中央播放钮消失前将焦点留在画面上，方便继续使用快捷键。
function playFromCenter(): void {
  frame.value?.focus({ preventScroll: true })
  togglePlayback()
}

const { start: queueSurfaceToggle, stop: cancelSurfaceToggle } = useTimeoutFn(
  togglePlayback,
  250,
  { immediate: false }
)

// 记录画面的输入方式，为鼠标与触屏保留各自的点按行为。
function captureSurfacePointer(event: PointerEvent): void {
  surfacePointer = event.pointerType
  wakeChrome()
}

// 鼠标单击切换播放，双击留给全屏，触屏播放中轻点仅唤起控制栏。
function clickSurface(event: MouseEvent): void {
  if (controls.value?.querySelector('[aria-expanded="true"]')) return
  if (surfacePointer === 'touch') {
    if (!state.playing) playFromCenter()
    return
  }
  frame.value?.focus({ preventScroll: true })
  if (event.detail > 1) cancelSurfaceToggle()
  else queueSurfaceToggle()
}

// 画面双击结束尚未提交的单击，再进入或退出全屏。
function doubleClickSurface(): void {
  cancelSurfaceToggle()
  if (surfacePointer !== 'touch') void toggleFullscreen()
}

// 快捷键只作用于播放器，滑块、菜单和按钮保留自己的按键行为。
function handleKeys(event: KeyboardEvent): void {
  if (
    event.target !== frame.value ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !props.ready ||
    !props.enabled
  )
    return
  const actions: Record<string, () => void> = {
    Space: togglePlayback,
    KeyK: togglePlayback,
    ArrowLeft: () => seekTo(state.position - 5),
    ArrowRight: () => seekTo(state.position + 5),
    KeyJ: () => seekTo(state.position - 10),
    KeyL: () => seekTo(state.position + 10),
    ArrowUp: () => setVolume(state.volume + 0.1),
    ArrowDown: () => setVolume(state.volume - 0.1),
    KeyM: toggleMute,
    KeyF: () => void toggleFullscreen(),
  }
  const action = actions[event.code]
  if (!action) return
  event.preventDefault()
  event.stopPropagation()
  if (event.repeat && ['Space', 'KeyK', 'KeyM', 'KeyF'].includes(event.code))
    return
  wakeChrome()
  action()
}

// 使用系统全屏，把画面和自定义控件一起保留。
async function toggleFullscreen(): Promise<void> {
  try {
    if (state.fullscreen) await document.exitFullscreen()
    else await frame.value?.requestFullscreen()
  } catch {
    notify('当前窗口无法切换 MV 全屏。', 'error')
  }
}

useEventListener(document, 'fullscreenchange', () => {
  state.fullscreen = document.fullscreenElement === frame.value
  wakeChrome()
})
</script>

<template>
  <!-- MiraiTV 的画面内控制栏、进度预览和居中播放入口。 -->
  <section
    ref="frame"
    class="mv-screen relative isolate aspect-video min-w-0 overflow-hidden bg-black"
    tabindex="0"
    aria-label="MV 播放器"
    aria-keyshortcuts="Space K J L ArrowLeft ArrowRight ArrowUp ArrowDown F M"
    :aria-busy="pending || buffering"
    :data-chrome-hidden="chromeHidden"
    :data-has-source="!!source?.url"
    :class="{ 'mv-still': !mainPlayer.settings.motion }"
    :style="{ '--mv-ambient': state.ambient }"
    data-mv-video-player
    @keydown="handleKeys"
    @pointermove.passive="wakeChrome"
    @focusin="wakeChrome"
  >
    <img
      v-if="poster && !source?.url"
      :src="poster"
      class="mv-backdrop pointer-events-none absolute inset-0 size-full object-cover"
      alt=""
      decoding="async"
      aria-hidden="true"
    />
    <video
      ref="video"
      class="absolute inset-0 size-full object-contain"
      :aria-label="title"
      :src="source?.url || undefined"
      :poster="poster || undefined"
      preload="metadata"
      playsinline
      @play="startMedia"
      @playing="buffering = false"
      @waiting="buffering = true"
      @pause="stopMedia"
      @ended="stopMedia"
      @loadedmetadata="updateMetadata"
      @durationchange="updateMetadata"
      @timeupdate="updatePosition"
      @progress="updateBuffered"
      @error="markMediaFailure"
    />
    <div
      v-if="ready && !unavailable && !pending"
      class="mv-surface absolute inset-0 touch-manipulation"
      aria-hidden="true"
      @pointerdown="captureSurfacePointer"
      @click="clickSurface"
      @dblclick="doubleClickSurface"
    />
    <div
      v-if="fullscreen"
      class="mv-chrome pointer-events-none absolute inset-x-0 top-0 z-10 bg-linear-to-b from-black/80 to-transparent px-5 pt-4 pb-8"
    >
      <p class="truncate text-sm font-semibold text-white">{{ title }}</p>
    </div>

    <!-- 播放请求留在圆形操作内，媒体缓冲覆盖在画面中央。 -->
    <Transition
      name="mv-overlay"
      :css="mainPlayer.settings.motion"
    >
      <div
        v-if="!playing"
        class="mv-center pointer-events-none absolute inset-0 z-10 grid place-items-center px-4 text-center"
      >
        <div class="grid max-w-full justify-items-center gap-2.5">
          <BaseButton
            v-if="ready && enabled"
            class="mv-start pointer-events-auto grid place-items-center rounded-full"
            :loading="pending"
            :aria-label="playLabel"
            :title="playLabel"
            @click="playFromCenter"
          >
            <svg
              v-if="!pending"
              class="mv-start-icon size-6"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                d="M8 5.5a.8.8 0 0 1 1.24-.67l10.1 6.5a.8.8 0 0 1 0 1.34l-10.1 6.5A.8.8 0 0 1 8 18.5z"
              />
            </svg>
          </BaseButton>
          <p
            v-if="stageStatus"
            class="mv-state rounded-full px-3 py-1.5 text-xs font-medium text-white"
            role="status"
          >
            {{ stageStatus }}
          </p>
          <!-- 限制状态提供明确的退出路径，播放失败仍可通过中央按钮重试。 -->
          <BaseButton
            v-if="unavailable"
            data-mv-return
            icon="chevron-left"
            class="pointer-events-auto inline-flex items-center gap-1 rounded-full bg-white/15 px-4 py-2 text-[13px] font-medium hover:bg-white/25 focus-visible:outline-2"
            @click="leaveUnavailable"
          >{{ router.options.history.state.back ? '返回上一页' : '返回搜索' }}</BaseButton>
        </div>
      </div>
      <div
        v-else-if="buffering"
        class="pointer-events-none absolute inset-0 z-10 grid place-items-center"
        role="status"
      >
        <span class="mv-buffering grid size-11 place-items-center rounded-full">
          <svg
            class="mv-buffer-icon size-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            aria-hidden="true"
          >
            <circle
              cx="12"
              cy="12"
              r="9"
              opacity=".25"
            />
            <path
              d="M12 3a9 9 0 0 1 9 9"
              stroke-linecap="round"
            />
          </svg>
        </span>
        <span class="sr-only">视频缓冲中</span>
      </div>
    </Transition>

    <!-- 从画面底部消隐的渐变控制栏，分层显示播放范围与缓存。 -->
    <div
      v-if="ready && !unavailable"
      ref="controls"
      class="mv-chrome mv-controls absolute inset-x-0 bottom-0 z-20"
      data-mv-controls
      @pointerenter="state.controlsHovered = true"
      @pointerleave="state.controlsHovered = false"
      @focusout="wakeChrome"
    >
      <div
        class="mv-track group/track relative rounded-full py-2"
        :data-seekable="!!source?.url && !!duration"
        @pointermove="hoverTrack"
        @pointerleave="state.hover = null"
      >
        <div
          class="mv-track-rail relative h-1.5 w-full rounded-full"
          aria-hidden="true"
        >
          <span
            class="absolute inset-y-0 left-0 rounded-full bg-white/36"
            :style="{ width: buffered + '%' }"
          />
          <span
            class="mv-track-fill absolute inset-y-0 left-0 rounded-full"
            :style="{ width: shownProgress + '%' }"
          />
          <span
            class="mv-track-thumb absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0"
            :class="{ 'opacity-100': state.scrub !== null }"
            :style="{ left: shownProgress + '%' }"
          />
        </div>
        <span
          v-if="state.hover !== null && state.scrub === null"
          class="mv-preview pointer-events-none absolute bottom-full -translate-x-1/2 rounded-lg px-2 py-1 text-xs text-white tabular-nums"
          :style="{
            left: 'clamp(1.4rem, ' + state.hover + '%, calc(100% - 1.4rem))',
          }"
          aria-hidden="true"
        >
          {{ formatTime((state.hover / 100) * duration) }}
        </span>
        <input
          class="absolute inset-0 size-full cursor-pointer opacity-0 disabled:cursor-default"
          type="range"
          min="0"
          :max="duration || 1"
          step="0.1"
          :value="Math.min(shownPosition, duration)"
          aria-label="MV 播放进度"
          :aria-valuetext="formatTime(shownPosition)"
          :disabled="!source?.url || !duration"
          @input="previewSeek"
          @change="commitSeek"
          @pointercancel="state.scrub = null"
          @blur="state.scrub = null"
        />
      </div>

      <div class="mv-control-row flex flex-wrap items-center justify-between">
        <!-- 播放状态和播放时间并排，与操作区分组。 -->
        <div class="flex shrink-0 items-center gap-1">
          <BaseButton
            class="mv-icon-button"
            :title="playLabel"
            :aria-label="playLabel"
            :disabled="!ready || !enabled"
            :loading="pending"
            @click="togglePlayback"
          >
            <svg
              v-if="!pending"
              class="size-[18px]"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                :d="
                  playing
                    ? 'M6.5 5h4v14h-4zM13.5 5h4v14h-4z'
                    : 'M8 5.5v13l10-6.5z'
                "
              />
            </svg>
          </BaseButton>
          <span
            class="mv-time flex items-center gap-1 text-xs font-medium whitespace-nowrap text-white/95 tabular-nums"
          >
            {{ formatTime(shownPosition) }}
            <span class="text-white/62">/ {{ timeLabel }}</span>
          </span>
          <span
            v-if="source?.status === 'preview'"
            class="rounded-full border border-white/20 px-1.5 py-0.5 text-[11px] text-white/85"
            >试看</span
          >
        </div>

        <!-- 画质和倍速复用窗口级玻璃菜单，音量和全屏保留直接操作。 -->
        <div class="mv-control-options ml-auto flex min-w-0 items-center">
          <div class="mv-volume flex items-center">
            <BaseButton
              class="mv-icon-button"
              :aria-label="volume ? '静音 MV' : '取消静音 MV'"
              :title="volume ? '静音 MV' : '取消静音 MV'"
              @click="toggleMute"
            >
              <svg
                class="size-[17px]"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="M3 9v6h4l5 4V5L7 9z" />
                <path
                  :d="
                    volume
                      ? 'M16 9a4 4 0 0 1 0 6m3-8a7 7 0 0 1 0 10'
                      : 'm16 10 4 4m0-4-4 4'
                  "
                />
              </svg>
            </BaseButton>
            <input
              type="range"
              class="mv-volume-range"
              min="0"
              max="1"
              step="0.01"
              :value="volume"
              aria-label="MV 音量"
              :aria-valuetext="Math.round(volume * 100) + '%'"
              :style="{ '--p': volume * 100 + '%' }"
              @input="changeVolume"
            />
          </div>
          <BaseChoiceMenu
            v-if="qualities.length"
            :portal-target="fullscreen ? frame : null"
            class="mv-control-menu"
            label="MV 清晰度"
            :value="quality"
            :options="qualityOptions"
            :display-value="displayedQuality"
            :enabled="enabled && !!source?.url && !pending"
            :motion="mainPlayer.settings.motion"
            above
            @select="chooseQuality"
          />
          <BaseChoiceMenu
            :portal-target="fullscreen ? frame : null"
            class="mv-control-menu"
            label="MV 倍速"
            :value="rate"
            :options="speedOptions"
            :enabled="enabled && !!source?.url && !pending"
            :motion="mainPlayer.settings.motion"
            above
            @select="chooseSpeed"
          />
          <BaseButton
            class="mv-icon-button"
            :disabled="!ready || !enabled"
            :title="fullscreen ? '退出全屏' : '全屏'"
            :aria-label="fullscreen ? '退出全屏' : '全屏'"
            @click="toggleFullscreen"
          >
            <svg
              class="size-[17px]"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path
                :d="
                  fullscreen
                    ? 'M4 9h5V4m11 5h-5V4M4 15h5v5m11-5h-5v5'
                    : 'M4 9V4h5m11 5V4h-5M4 15v5h5m11-5v5h-5'
                "
              />
            </svg>
          </BaseButton>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.mv-screen {
  --mv-accent: #f7f7fb;
  --mv-edge: rgb(255 255 255 / 15%);
  --mv-glass: rgb(23 23 32 / 75%);
  container-type: inline-size;
  border: 1px solid var(--mv-edge);
  border-radius: 20px;
  box-shadow:
    0 12px 28px rgb(0 0 0 / 30%),
    0 8px 62px -8px rgb(var(--mv-ambient, 108 127 160) / 25%);
}
.liquid-win .mv-screen {
  --mv-accent: #e8f7f9;
  --mv-edge: rgb(248 254 255 / 29%);
  --mv-glass: linear-gradient(
    155deg,
    rgb(240 252 255 / 31%),
    rgb(14 23 29 / 74%) 82%
  );
  box-shadow:
    0 12px 28px rgb(0 0 0 / 30%),
    0 8px 64px -8px rgb(var(--mv-ambient, 120 178 199) / 34%),
    0 0 0 1px rgb(223 245 255 / 5%);
}
.mv-screen[data-has-source='false'] {
  background: radial-gradient(ellipse at 50% 44%, #21212b, #0c0d13 75%);
}
.liquid-win .mv-screen[data-has-source='false'] {
  background: radial-gradient(ellipse at 50% 43%, #28343e, #0d141b 74%);
}
.mv-backdrop {
  filter: blur(25px) saturate(1.15);
  opacity: 0.37;
  transform: scale(1.08);
}
.mv-surface {
  cursor: pointer;
}
.mv-screen[data-chrome-hidden='true'] .mv-surface {
  cursor: none;
}
.mv-chrome {
  transition:
    opacity 210ms ease-out,
    transform 210ms ease-out;
}
.mv-screen[data-chrome-hidden='true'] .mv-chrome {
  opacity: 0;
  pointer-events: none;
}
.mv-controls {
  padding: 0.25rem clamp(0.5rem, 2.4cqw, 1.25rem) clamp(0.5rem, 1.6cqw, 0.875rem);
}
.mv-controls::before {
  position: absolute;
  z-index: -1;
  inset: -3rem 0 0;
  background: linear-gradient(
    to top,
    rgb(3 4 9 / 88%),
    rgb(4 5 9 / 56%) 50%,
    transparent
  );
  content: '';
  pointer-events: none;
}
.mv-screen[data-chrome-hidden='true'] .mv-controls {
  transform: translateY(4px);
}
.mv-control-row,
.mv-control-options {
  column-gap: clamp(0.15rem, 0.9cqw, 0.5rem);
}
.mv-control-menu :deep(.choice-trigger) {
  min-height: 30px;
  min-width: 2.2rem;
  padding-inline: clamp(0.4rem, 1.5cqw, 0.75rem);
  border-color: rgb(255 255 255 / 10%);
  border-radius: 999px;
  background: rgb(255 255 255 / 10%);
  backdrop-filter: blur(12px);
  color: rgb(255 255 255 / 92%);
  box-shadow: none;
}
.mv-control-menu
  :deep(.choice-trigger:enabled:is(:hover, [aria-expanded='true'])) {
  background: rgb(255 255 255 / 16%);
}
.liquid-win .mv-control-menu :deep(.choice-trigger:enabled) {
  border-color: rgb(234 249 255 / 14%);
  background: linear-gradient(
    155deg,
    rgb(232 247 255 / 20%),
    rgb(255 255 255 / 6%)
  );
  box-shadow: inset 0 1px 0 rgb(232 247 255 / 17%);
}
.liquid-win
  .mv-control-menu
  :deep(.choice-trigger:enabled:is(:hover, [aria-expanded='true'])) {
  background: linear-gradient(
    155deg,
    rgb(235 248 255 / 29%),
    rgb(255 255 255 / 11%)
  );
}
.mv-center {
  background: radial-gradient(
    ellipse at center,
    rgb(0 0 0 / 35%),
    transparent 82%
  );
}
.mv-start,
.mv-buffering {
  color: #fff;
  border: 1px solid rgb(255 255 255 / 34%);
  background: var(--mv-glass);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 21%),
    0 8px 24px rgb(0 0 0 / 30%);
  backdrop-filter: blur(14px) saturate(1.2);
}
.liquid-win :is(.mv-start, .mv-buffering) {
  box-shadow:
    inset 0 1px 1px rgb(255 255 255 / 47%),
    0 8px 24px rgb(0 0 0 / 31%);
}
.mv-start {
  width: clamp(2.875rem, 10cqw, 4.25rem);
  aspect-ratio: 1;
  transition:
    border-color 150ms ease,
    background-color 150ms ease,
    transform 150ms ease;
}
.mv-start:enabled:hover {
  border-color: rgb(255 255 255 / 68%);
  background-color: rgb(72 76 90 / 62%);
  transform: scale(1.05);
}
.mv-start:enabled:active {
  transform: scale(0.94);
}
.mv-start-icon {
  transform: translateX(1px);
}
.mv-state {
  background: rgb(4 4 8 / 82%);
}
.mv-buffer-icon {
  animation: mv-spin 800ms linear infinite;
}
@keyframes mv-spin {
  to {
    transform: rotate(1turn);
  }
}
.mv-icon-button {
  display: grid;
  flex: none;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 50%;
  color: rgb(255 255 255 / 94%);
  transition:
    background-color 150ms ease,
    color 150ms ease;
}
.mv-icon-button:enabled:hover {
  background-color: rgb(255 255 255 / 15%);
  color: #fff;
}
.mv-icon-button:disabled,
.mv-track[data-seekable='false'] {
  opacity: 0.48;
}
.mv-screen:focus-visible,
.mv-start:focus-visible,
.mv-icon-button:focus-visible,
.mv-track:has(input:focus-visible),
.mv-volume-range:focus-visible {
  outline: 2px solid rgb(255 255 255 / 88%);
  outline-offset: 2px;
}
.mv-preview {
  border: 1px solid var(--mv-edge);
  background: var(--mv-glass);
  backdrop-filter: blur(14px) saturate(1.3);
}
.mv-track-rail {
  background: rgb(255 255 255 / 28%);
  transform: scaleY(0.56);
}
.mv-track[data-seekable='true']:is(:hover, :focus-within) .mv-track-rail {
  transform: scaleY(1);
}
@media (prefers-reduced-motion: no-preference) {
  .mv-screen:not(.mv-still) .mv-track-rail {
    transition: transform 150ms ease;
  }
}
.mv-track-fill,
.mv-track-thumb {
  background: var(--mv-accent);
}
.mv-track-thumb {
  box-shadow: 0 2px 5px rgb(0 0 0 / 38%);
  transition: opacity 150ms ease;
}
.mv-track[data-seekable='true']:is(:hover, :focus-within) .mv-track-thumb {
  opacity: 1;
}
.mv-volume-range {
  --fillc: var(--mv-accent);
  --trackc: rgb(255 255 255 / 25%);
  width: clamp(1.65rem, 10cqw, 4.25rem);
}
.mv-screen:fullscreen :deep(.choice-panel) {
  z-index: 30;
}
.mv-screen:fullscreen {
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.mv-screen:fullscreen .mv-controls {
  padding-inline: clamp(1.1rem, 3cqw, 2rem);
  padding-bottom: clamp(0.7rem, 2cqw, 1.25rem);
}
.mv-overlay-enter-active,
.mv-overlay-leave-active {
  transition: opacity 180ms ease-out;
}
.mv-overlay-enter-from,
.mv-overlay-leave-to {
  opacity: 0;
}
@container (max-width: 24rem) {
  .mv-icon-button {
    width: 28px;
    height: 30px;
  }
  .mv-time {
    font-size: 11px;
  }
}
.mv-still
  :is(
    .mv-start,
    .mv-chrome,
    .mv-icon-button,
    .mv-track-thumb,
    .mv-overlay-enter-active,
    .mv-overlay-leave-active
  ) {
  transition: none;
}
.mv-still .mv-buffer-icon {
  animation: none;
}
@media (prefers-reduced-motion: reduce) {
  :is(
    .mv-start,
    .mv-chrome,
    .mv-icon-button,
    .mv-track-thumb,
    .mv-overlay-enter-active,
    .mv-overlay-leave-active
  ) {
    transition: none;
  }
  .mv-buffer-icon {
    animation: none;
  }
}
</style>
