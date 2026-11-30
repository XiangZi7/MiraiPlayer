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
import { useEventListener } from '@vueuse/core'
import type { MusicPlatform } from '@/api'
import { getMvPlayback, type MvPlayback } from '@/api/mv'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  platform: MusicPlatform
  id: string
  title: string
  poster: string | null
  qualities: string[]
  ready: boolean
  enabled: boolean
  detailFailed: boolean
}>()
const { state: mainPlayer, controller } = usePlayer()
const frame = useTemplateRef<HTMLElement>('frame')
const video = useTemplateRef<HTMLVideoElement>('video')
const state = reactive({
  // 当前会话临时地址和平台返回的实际播放状态。
  source: null as MvPlayback | null,
  // 已应用的用户画质选择，空字符串表示自动。
  quality: '',
  // 获取地址期间避免重复提交。
  pending: false,
  // 没有播放权限或加载失败时提供原位恢复。
  problem: '' as '' | 'retry' | 'unavailable',
  // 实际媒体事件同步播放和缓冲指示。
  playing: false,
  // 首次加载或重新缓冲。
  buffering: false,
  // 由视频元素提供的播放进度。
  position: 0,
  // 以实际媒体长度作为总时长。
  duration: 0,
  // 单独控制当前视频的声音，初始与音乐音量一致。
  volume: Math.min(
    1,
    Math.max(0, (mainPlayer.muted ? 0 : mainPlayer.vol) / 100)
  ),
  // 全屏保留必要的播放控件。
  fullscreen: false,
})
const {
  source,
  quality,
  pending,
  playing,
  buffering,
  position,
  duration,
  volume,
  fullscreen,
} = toRefs(state)
const qualityOptions = computed(() => [
  { value: '', label: '自动' },
  ...props.qualities.map(value => ({ value, label: value })),
])
const playLabel = computed(() => {
  if (state.pending) return '正在获取播放地址'
  if (state.playing) return '暂停 MV'
  if (state.problem === 'retry') return '重试播放'
  if (state.problem === 'unavailable') return '重新检查播放'
  return '播放 MV'
})
const stageStatus = computed(() => {
  if (!props.ready) return '正在加载 MV'
  if (!props.enabled)
    return props.detailFailed
      ? '请重新加载 MV 信息'
      : '当前 MV 暂未提供站内播放'
  if (state.problem === 'unavailable') return '该 MV 当前不可播放'
  if (state.problem === 'retry') return '播放未完成'
  return ''
})
let playbackRequest: AbortController | undefined
let pendingSeek = 0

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
  state.quality = ''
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
      else state.problem = 'unavailable'
      return
    }
    const element = video.value
    if (!element) return
    if (result.url !== previous) {
      pendingSeek = state.position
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
}

// 媒体错误时释放失效地址，用户可以重新解析视频。
function markMediaFailure(): void {
  if (!state.source || state.problem === 'retry') return
  state.source = null
  state.problem = 'retry'
  stopMedia()
  notify('视频加载失败，请重试或打开原平台。', 'error')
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

// 进度滑杆的键盘和指针输入共用实际媒体定位。
function seek(event: Event): void {
  if (!video.value) return
  const time = (event.currentTarget as HTMLInputElement).valueAsNumber
  video.value.currentTime = time
  state.position = time
}

// 音量拖动只调整视频元素，不重新获取地址。
function changeVolume(event: Event): void {
  state.volume = (event.currentTarget as HTMLInputElement).valueAsNumber
  if (video.value) video.value.volume = state.volume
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
})
</script>

<template>
  <!-- 播放卡片包含实际视频、桌面素材预览和展开放大时需要的操作。 -->
  <section
    ref="frame"
    class="mv-screen min-w-0"
    aria-label="MV 播放器"
    data-mv-video-player
  >
    <div
      class="mv-stage relative grid aspect-video min-h-28 w-full place-items-center overflow-hidden bg-black"
    >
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
        @error="markMediaFailure"
      />
      <div
        v-if="!playing"
        class="mv-stage-shade pointer-events-none absolute inset-0"
      />
      <div
        v-if="!playing"
        class="relative z-1 grid min-w-0 justify-items-center gap-2 px-4 text-center"
      >
        <div
          v-if="(ready && enabled) || $slots['source-action']"
          class="flex flex-wrap justify-center gap-2"
        >
          <BaseButton
            v-if="ready && enabled"
            class="mv-start flex min-h-10 items-center justify-center gap-2 rounded-full px-4 text-[13px] font-semibold"
            :loading="pending"
            @click="togglePlayback"
          >
            <svg
              v-if="!pending"
              class="size-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 5v14l11-7z" />
            </svg>
            {{ playLabel }}
          </BaseButton>
          <slot name="source-action" />
        </div>
        <p
          v-if="stageStatus"
          class="text-xs text-white/85"
          role="status"
        >
          {{ stageStatus }}
        </p>
      </div>
      <p
        v-else-if="buffering"
        class="relative z-1 rounded-full bg-black/70 px-3 py-1.5 text-xs text-white"
        role="status"
      >
        视频缓冲中
      </p>
    </div>

    <!-- 原生进度、视频音量、可用画质和全屏按钮共享紧凑操作栏。 -->
    <div class="mv-controls grid gap-1.5 px-3 py-2.5">
      <div
        class="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2 font-mono text-[11px] text-white/75 tabular-nums"
      >
        <span>{{ formatTime(position) }}</span>
        <input
          type="range"
          class="mv-range w-full"
          min="0"
          :max="duration || 1"
          step="0.1"
          :value="Math.min(position, duration)"
          aria-label="MV 播放进度"
          :aria-valuetext="formatTime(position)"
          :disabled="!source?.url || !duration"
          :style="{ '--p': (duration ? (position / duration) * 100 : 0) + '%' }"
          @input="seek"
        />
        <span>{{ formatTime(duration) }}</span>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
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
            class="size-4"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path
              :d="playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M8 5v14l11-7z'"
            />
          </svg>
        </BaseButton>
        <span
          v-if="source?.status === 'preview'"
          class="rounded-md border border-white/15 px-1.5 py-0.5 text-[11px] text-white/85"
          >试看</span
        >
        <div class="ml-auto flex min-w-0 flex-wrap items-center gap-2">
          <label
            class="flex w-[94px] items-center gap-1.5"
            title="MV 音量"
          >
            <svg
              class="size-4 shrink-0 text-white/75"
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
            <input
              type="range"
              class="mv-range w-full"
              min="0"
              max="1"
              step="0.01"
              :value="volume"
              aria-label="MV 音量"
              :aria-valuetext="Math.round(volume * 100) + '%'"
              :style="{ '--p': volume * 100 + '%' }"
              @input="changeVolume"
            />
          </label>
          <BaseChoiceMenu
            v-if="qualities.length && !fullscreen"
            label="MV 清晰度"
            :value="quality"
            :options="qualityOptions"
            :display-value="source?.quality || undefined"
            :enabled="enabled && !!source?.url && !pending"
            :motion="mainPlayer.settings.motion"
            above
            @select="chooseQuality"
          />
          <BaseButton
            class="mv-icon-button"
            :disabled="!ready || !enabled"
            :title="fullscreen ? '退出全屏' : '全屏'"
            :aria-label="fullscreen ? '退出全屏' : '全屏'"
            @click="toggleFullscreen"
          >
            <svg
              class="size-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.8"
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
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 18px;
  background: rgb(16 17 24 / 90%);
  box-shadow: 0 12px 26px rgb(0 0 0 / 28%);
}
.liquid-win .mv-screen {
  border-color: rgb(255 255 255 / 36%);
}
.mv-controls {
  border-top: 1px solid rgb(255 255 255 / 12%);
  background: rgb(22 23 33 / 84%);
  backdrop-filter: blur(20px);
}
.liquid-win .mv-controls {
  background:
    linear-gradient(165deg, rgb(255 255 255 / 16%), rgb(255 255 255 / 5%) 65%),
    rgb(22 23 31 / 85%);
  backdrop-filter: blur(14px) saturate(1.35);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%);
}
.mv-stage-shade {
  background: radial-gradient(
    ellipse at center,
    rgb(0 0 0 / 45%),
    rgb(0 0 0 / 8%) 80%
  );
}
.mv-start {
  color: #fff;
  border: 1px solid rgb(255 255 255 / 38%);
  background: rgb(24 24 35 / 82%);
  backdrop-filter: blur(12px);
  transition: background-color 160ms ease;
}
.mv-start:enabled:hover {
  background: rgb(51 48 66 / 92%);
}
.mv-icon-button {
  display: grid;
  flex: none;
  width: 32px;
  height: 32px;
  place-items: center;
  border-radius: 8px;
  color: rgb(255 255 255 / 90%);
  transition: background-color 160ms ease;
}
.mv-icon-button:enabled:hover {
  background-color: rgb(255 255 255 / 11%);
}
.mv-icon-button:disabled,
.mv-range:disabled {
  opacity: 0.5;
}
.mv-start:focus-visible,
.mv-icon-button:focus-visible,
.mv-range:focus-visible {
  outline: 2px solid rgb(255 255 255 / 80%);
  outline-offset: 2px;
}
.mv-range {
  --fillc: rgb(255 255 255 / 94%);
  --trackc: rgb(255 255 255 / 20%);
}
.mv-screen:fullscreen {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  border: 0;
  border-radius: 0;
  background: #000;
}
.mv-screen:fullscreen .mv-stage {
  min-height: 0;
  aspect-ratio: auto;
}
.calm .mv-start,
.calm .mv-icon-button {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .mv-start,
  .mv-icon-button {
    transition: none;
  }
}
</style>
