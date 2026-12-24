<script setup lang="ts">
import {
  computed,
  reactive,
  toRefs,
  useId,
  useTemplateRef,
  watch,
  nextTick,
  onBeforeUnmount,
} from 'vue'
import {
  useDevicePixelRatio,
  useElementSize,
  useResizeObserver,
  useEventListener,
  useLocalStorage,
  usePreferredReducedMotion,
} from '@vueuse/core'
import { Icon } from '@iconify/vue/offline'
import disc from '@iconify-icons/lucide/disc-3'
import loader from '@iconify-icons/lucide/loader-circle'
import { formatTime } from '@/utils/format'
import { metaSeed } from '@/utils/stable-seed'
import { printPalette, stagePalette } from '@/services/player/stage-palette'
import {
  fullscreenTitleClass,
  fullscreenTitleWidth,
} from '@/services/player/fullscreen-title'
import {
  artworkColor,
  type ArtworkColor,
} from '@/services/player/artwork-color'
import {
  blurredCoverSize,
  coverThumbnail,
  fullscreenCoverPixels,
} from '@/services/player/cover-thumbnail'
import { readOnlyCatalogLyrics } from '@/services/player/catalog-lyrics'
import { defaultCover } from '@/constants/music'
import BaseButton from '@/components/ui/BaseButton.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import PlayerPlayButton from '@/components/player/PlayerPlayButton.vue'
import PlayerTrackMetadata from '@/components/player/PlayerTrackMetadata.vue'
import FullscreenScenery from '@/components/player/FullscreenScenery.vue'
import FullscreenGeometry from '@/components/player/FullscreenGeometry.vue'
import FullscreenPrintArt from '@/components/player/FullscreenPrintArt.vue'
import { isQueueNavigationKey } from '@/components/player/QueueList.vue'
import QueuePanelContent from '@/components/player/QueuePanelContent.vue'
import LocalWeather from '@/components/player/LocalWeather.vue'
import { usePlayer } from '@/composables/usePlayer'

defineProps<{ trackCommentsAvailable: boolean; trackCommentsOpen: boolean }>()
const emit = defineEmits<{ 'track-comments': [event: MouseEvent] }>()
const player = usePlayer()
const previewLyrics = computed(() =>
  readOnlyCatalogLyrics(
    player.tracks[player.state.idx]?.catalog?.platform,
    player.state.catalogStatus
  )
)
const { settings, stage, playing, audioLoading, fsQ } = toRefs(player.state)
// 首次展开队列才挂载虚拟列表，本次舞台内保留它完成退场，下次进场再按需创建。
const queueMounted = computed<boolean>(
  previous => stage.value && (fsQ.value || previous === true)
)
const queueId = useId()
const queuePanel = useTemplateRef<HTMLElement>('queuePanel')
const queueContent =
  useTemplateRef<InstanceType<typeof QueuePanelContent>>('queueContent')
const queueCount = computed(() => player.state.queue?.length ?? 0)
let queueOpening: { trigger: HTMLButtonElement } | undefined
const lyrics = useTemplateRef<HTMLElement>('lyrics')
const fullscreen = useTemplateRef<HTMLElement>('fullscreen')
const coverBox = useTemplateRef<HTMLElement>('coverBox')
const { width: coverWidth } = useElementSize(coverBox)
const { pixelRatio } = useDevicePixelRatio()
const themes = [
  { value: 'magazine', label: '时尚' },
  { value: 'chat', label: '对话' },
  { value: 'book', label: '画册' },
  { value: 'swiss', label: '构成' },
  { value: 'riso', label: '套印' },
  { value: 'fragment', label: '切片' },
  { value: 'margin', label: '留白' },
  { value: 'flow', label: '流光' },
  { value: 'soda', label: '汽水' },
] as const
type LyricsTheme = (typeof themes)[number]['value']
const savedTheme = useLocalStorage<string>(
  'miraiMusic.lyricTheme',
  themes[0].value
)

// 响应式状态
const state = reactive({
  // 恢复上次选择的译文显示方式。
  showTranslation: player.state.lyricView.showTranslation,
  // 罗马音单独显示，避免覆盖平台提供的译文。
  showRomanization: player.state.lyricView.showRomanization,
  // 阅读模式将歌词放到舞台中央，不改变播放或全局布局设置。
  reading: player.state.lyricView.reading,
  // 全屏歌词的样式，跨会话保留。
  theme:
    themes.find(option => option.value === savedTheme.value)?.value ??
    themes[0].value,
})
const { showTranslation, showRomanization, reading, theme } = toRefs(state)
const current = computed(() => player.tracks[player.state.idx])
const printTheme = computed(() =>
  ['riso', 'fragment', 'margin'].includes(theme.value)
)
const editorial = computed(
  () =>
    printTheme.value || ['book', 'swiss', 'flow', 'soda'].includes(theme.value)
)
// 短中日文标题用单列竖排，混合拉丁文字、长标题和小窗保留横向阅读。
const verticalHeading = computed(
  () =>
    theme.value === 'margin' &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー]{1,8}$/u.test(
      current.value?.title?.trim() || ''
    )
)
const status = computed(() => player.state.lyricsStatus)
const poster = computed(
  () =>
    !!current.value && status.value !== 'ready' && status.value !== 'loading'
)
// 同一首歌的版式与几何封面共用一个种子，换队列或调序不影响图案。
const seed = computed(() =>
  metaSeed([current.value?.title, current.value?.artist].join('\u0000'))
)
const album = computed(() =>
  current.value?.album === '—' ? '' : current.value?.album || ''
)
const metadata = computed(() =>
  [current.value?.artist, album.value].filter(Boolean).join(' · ')
)
const motionPreference = usePreferredReducedMotion()
const duration = computed(() => player.controller()?.currentDuration() ?? 0)
const lrcInput = useTemplateRef<HTMLInputElement>('lrcInput')

// 以正在播放的真实队列位置为准，保留同一首歌在不同位置的序号。
const trackNumber = computed(() => {
  const { queue, queuePosition, idx } = player.state
  const pos =
    queue?.[queuePosition] === idx ? queuePosition : (queue?.indexOf(idx) ?? -1)
  return pos < 0 ? '' : String(pos + 1).padStart(2, '0')
})
const sequence = computed(() =>
  trackNumber.value
    ? trackNumber.value + ' / ' + String(queueCount.value).padStart(2, '0')
    : ''
)
// 末尾的演出或版本说明独立成行，原始曲名保留在悬停提示和底栏。
const heading = computed(() => {
  const title = current.value?.title || ''
  const split = title.match(/^(.{6,}?)\s*([（(][^()（）]{2,55}[)）])$/u)
  return {
    main: split?.[1] || title,
    version: split?.[2],
    tier: fullscreenTitleClass(title),
    width: Math.max(1, fullscreenTitleWidth(title)),
  }
})
// 在用户选定文件后立即清空文件框，允许修正后再次选择同一份歌词。
function attachLyrics(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) void player.controller()?.importStageLyrics(file)
}
const trackCover = computed(
  () => player.tracks[player.state.idx]?.cover || defaultCover
)
const backdropCover = computed(
  () =>
    `url("${CSS.escape(coverThumbnail(trackCover.value, blurredCoverSize))}")`
)
// 对话头像只需要小尺寸封面，和台前大图分别按实际用途请求。
const chatCover = computed(() => {
  const cover = player.tracks[player.state.idx]?.cover
  return state.theme === 'chat' && cover
    ? `url("${CSS.escape(coverThumbnail(cover, 64))}")`
    : 'none'
})

// 封面和倒影共享请求及回退状态，切歌期间保留原来的动画节点。
const art = reactive({
  /** 加载失败的缩略图地址，同一个尺寸仅回退一次。 */
  failedThumbnail: '',
  /** 加载失败的原图地址，当前歌曲改用占位图和舞台插画。 */
  failedOriginal: '',
  /** 仅保留本首歌曲已完成取色的封面 RGB。 */
  rgb: undefined as ArtworkColor | undefined,
})
const palette = computed(() =>
  stagePalette(seed.value, noCover.value ? undefined : art.rgb)
)
const noCover = computed(
  () =>
    trackCover.value === defaultCover || art.failedOriginal === trackCover.value
)
// 每次切歌重新允许加载封面，曾经失败的链接可以再次尝试。
watch(
  () => player.state.idx,
  () => {
    art.failedThumbnail = ''
    art.failedOriginal = ''
  }
)
// 使用未参与浮动动画的画框宽度，窄窗自动选取更小档位。
const stageCover = computed(() => {
  if (!coverWidth.value) return undefined
  if (noCover.value) return defaultCover
  const pixels = fullscreenCoverPixels(coverWidth.value, pixelRatio.value)
  const thumbnail = coverThumbnail(trackCover.value, pixels)
  return art.failedThumbnail === thumbnail ? trackCover.value : thumbnail
})
// 仅套印启用色阶滤镜，切片复用封面主图的尺寸和失败回退，避免额外请求原图。
const inkId = useId()
const inks = computed(() =>
  theme.value === 'riso'
    ? printPalette(seed.value, noCover.value ? undefined : art.rgb)
    : undefined
)
const printStyle = computed(() => {
  if (!printTheme.value) return
  return {
    ...inks.value?.colors,
    '--print-filter': `url(#${inkId})`,
    '--print-cover':
      !noCover.value && stageCover.value
        ? `url("${CSS.escape(stageCover.value)}")`
        : 'none',
  }
})
// 缩略图不可用时回退到原图。忽略上个尺寸或上一首歌留下的过期错误。
function retryStageCover(event: Event): void {
  const source = (event.currentTarget as HTMLImageElement).getAttribute('src')
  if (!source || source !== stageCover.value || source === defaultCover) return
  if (source === trackCover.value) art.failedOriginal = source
  else art.failedThumbnail = source
}

let switchRun = 0
let switchAnimations: Animation[] = []
let requested = { ...state }

// 退出、切歌或关闭动效时释放本次过渡，旧 Promise 不得恢复旧布局。
function stopLyricsSwitch(commit = false): void {
  switchRun++
  switchAnimations.forEach(animation => animation.cancel())
  switchAnimations = []
  if (commit && player.state.stage) Object.assign(state, requested)
  else requested = { ...state, ...player.state.lyricView }
}

// 阅读、译文和主题共用一次可打断的淡入淡出，最后一次操作生效。
async function applyLyricsView(
  patch: Partial<typeof state>,
  affectsLayout: boolean
): Promise<void> {
  Object.assign(requested, patch)
  const run = ++switchRun
  const scene =
    affectsLayout ||
    switchAnimations.some(animation =>
      (animation.effect as KeyframeEffect)?.target?.matches('.fs-main')
    )
  const selector = scene
    ? '.fs-main, .fs-giant, .fs-side, .fs-scene'
    : '.fs-lyrics'
  const elements = [
    ...(fullscreen.value?.querySelectorAll<HTMLElement>(selector) ?? []),
  ]
  const animate =
    player.state.stage &&
    player.state.settings.motion &&
    motionPreference.value !== 'reduce'
  // 先记录可见层的实际透明度，再取消旧动画，连续点击时从眼前的画面接续。
  const outgoing = elements
    .filter(el => el.getClientRects().length)
    .map(el => ({
      el,
      opacity: getComputedStyle(el).opacity,
    }))
  switchAnimations.forEach(animation => animation.cancel())
  switchAnimations = []
  if (animate) {
    switchAnimations = outgoing.map(({ el, opacity }) =>
      el.animate([{ opacity }, { opacity: 0 }], {
        duration: 170,
        easing: 'ease-in',
        fill: 'both',
      })
    )
    await Promise.allSettled(
      switchAnimations.map(animation => animation.finished)
    )
    if (run !== switchRun || !player.state.stage) return
  }
  Object.assign(state, requested)
  await nextTick()
  if (run !== switchRun) return
  switchAnimations.forEach(animation => animation.cancel())
  switchAnimations = []
  if (animate) {
    switchAnimations = elements
      .filter(el => el.getClientRects().length)
      .map(el => {
        const opacity = getComputedStyle(el).opacity
        const frames = el.matches('.fs-main')
          ? [
              { opacity: 0, transform: 'translateY(10px)' },
              { opacity, transform: 'none' },
            ]
          : [{ opacity: 0 }, { opacity }]
        return el.animate(frames, {
          duration: scene ? 330 : 200,
          easing: 'cubic-bezier(.22,1,.36,1)',
          fill: 'both',
        })
      })
    await Promise.allSettled(
      switchAnimations.map(animation => animation.finished)
    )
    if (run === switchRun) {
      switchAnimations.forEach(animation => animation.cancel())
      switchAnimations = []
    }
  }
}

// 立即记住最后一次选择，过渡期间退出也不会丢失阅读、译文或罗马音偏好。
function toggleLyricsView(
  kind: 'reading' | 'showTranslation' | 'showRomanization'
): void {
  const enabled = !requested[kind]
  player.state.lyricView[kind] = enabled
  void applyLyricsView({ [kind]: enabled }, kind === 'reading')
}

// 点击舞台胶囊切换主题，旧画面淡出后再提交排版和偏好。
function selectLyricsTheme(value: string): void {
  const selected = themes.find(option => option.value === value)
  if (selected && selected.value !== requested.theme)
    void applyLyricsView({ theme: selected.value }, true)
}

// 在主题胶囊中即时移动键盘焦点，回车或空格沿用按钮的选择行为。
function focusTheme(event: KeyboardEvent): void {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
  const buttons = [
    ...(event.currentTarget as HTMLElement).querySelectorAll('button'),
  ]
  const current = buttons.indexOf(event.target as HTMLButtonElement)
  if (current < 0) return
  event.preventDefault()
  event.stopPropagation()
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : (current + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) %
          buttons.length
  buttons[next]?.focus()
}

// 关闭队列并将焦点交回这次使用的入口，舞台退出时由播放器恢复主窗口焦点。
function closeQueue(): void {
  fsQ.value = false
  if (stage.value) queueOpening?.trigger.focus({ preventScroll: true })
  queueOpening = undefined
}

// 点击入口切换队列，用导航键打开时在虚拟行挂载后执行本次按键。
async function handleQueueTrigger(
  event: MouseEvent | KeyboardEvent
): Promise<void> {
  const trigger = event.currentTarget
  if (!stage.value || !(trigger instanceof HTMLButtonElement)) return
  if (event instanceof KeyboardEvent) {
    if (!isQueueNavigationKey(event.key)) return
    event.preventDefault()
    event.stopPropagation()
  } else if (fsQ.value) {
    closeQueue()
    return
  }
  const opening = { trigger }
  queueOpening = opening
  fsQ.value = true
  await nextTick()
  if (!stage.value || !fsQ.value || queueOpening !== opening) return
  queuePanel.value?.focus({ preventScroll: true })
  if (event instanceof KeyboardEvent) queueContent.value?.browse(event)
}

// 子菜单和评论先处理 Escape，剩余事件只收起队列，下一次才退出舞台。
useEventListener(
  document,
  'keydown',
  event => {
    if (
      event.key !== 'Escape' ||
      !stage.value ||
      !fsQ.value ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      document.querySelector('dialog[open]')
    )
      return
    event.preventDefault()
    event.stopPropagation()
    closeQueue()
  },
  { capture: true }
)

// 非必要动效随系统偏好即时关闭，保留用户已请求的阅读方式。
watch(motionPreference, value => {
  if (value === 'reduce') stopLyricsSwitch(true)
})
watch(
  () => [player.state.stage, player.state.settings.motion, player.state.idx],
  () => stopLyricsSwitch(player.state.stage)
)
onBeforeUnmount(() => stopLyricsSwitch())

// 歌词显示、阅读模式和窗口尺寸改变后，重新对齐当前句，浏览期间不抢滚动。
function alignLyrics(): void {
  const viewport = lyrics.value
  if (!player.state.stage || !viewport?.clientHeight) return
  viewport.style.setProperty(
    '--lyric-space',
    `${Math.max(12, viewport.clientHeight / 2 - 32)}px`
  )
  player.controller()?.alignStageLyrics()
}

// 歌词显示方式变化后等待 Vue 完成布局，再交还原有歌词跟随逻辑。
watch(
  () => [
    state.showTranslation,
    state.showRomanization,
    state.reading,
    state.theme,
    status.value,
  ],
  alignLyrics,
  {
    flush: 'post',
  }
)
// 初次挂载时把已下架的舞台偏好迁移到时尚。
watch(
  theme,
  (value: LyricsTheme) => {
    savedTheme.value = value
  },
  { immediate: true }
)
useResizeObserver(() => (stage.value ? lyrics.value : null), alignLyrics)
// 字体加载后行宽可能改变，重新居中当前唱句。
useEventListener(document.fonts, 'loadingdone', alignLyrics)

// 在线封面复用频谱的取色缓存；切歌、退出或图片无 CORS 时不沿用上一首颜色。
watch(
  () =>
    [
      player.state.idx,
      player.state.stage,
      trackCover.value,
      noCover.value,
    ] as const,
  async ([index, visible], _previous, onCleanup) => {
    art.rgb = undefined
    const surface = fullscreen.value
    if (!surface) return
    for (const key of ['--amb1', '--amb2', '--amb3'])
      surface.style.removeProperty(key)
    const track = player.tracks[index]
    if (!visible || !track || noCover.value) return
    let current = true
    onCleanup(() => {
      current = false
    })
    const color = await artworkColor(track.cover, surface.ownerDocument)
    if (!current || !color || !player.state.stage || player.state.idx !== index)
      return
    const [r, g, b] = color
    art.rgb = color
    const light = color.map(channel =>
      Math.round(channel + (255 - channel) * 0.3)
    )
    const dark = color.map(channel => Math.round(channel * 0.62))
    surface.style.setProperty('--amb1', `rgba(${r},${g},${b},.42)`)
    surface.style.setProperty('--amb2', `rgba(${light.join(',')},.30)`)
    surface.style.setProperty('--amb3', `rgba(${dark.join(',')},.38)`)
  },
  { flush: 'post' }
)
// 原稿粒子参数逐项保留：横坐标、周期、负延迟和直径。
const dust = [
  [6, 21, 3, 3],
  [14, 26, 11, 2],
  [23, 19, 6, 3.5],
  [31, 24, 15, 2],
  [42, 18, 1, 3],
  [50, 27, 19, 2],
  [58, 22, 8, 3],
  [67, 20, 13, 2.5],
  [76, 25, 4, 3],
  [85, 19, 17, 2],
]
</script>

<template>
  <!-- 原稿迁移区：结构、类名、图标、文案与交互钩子直接保留。 -->
  <div
    ref="fullscreen"
    :data-lyric-theme="theme"
    :style="{
      '--chat-cover': chatCover,
      '--print-letters': heading.width,
      ...palette,
      ...printStyle,
    }"
    :class="{
      qopen: fsQ,
      'fs-reading': reading && !poster,
      'fs-editorial': editorial,
      'fs-paper': !!inks || theme === 'margin' || theme === 'soda',
      'fs-vertical-title': verticalHeading,
      'fs-poster': poster,
      'fs-no-translation': !showTranslation,
      'fs-no-romanization': !showRomanization,
      'fs-paused': !playing && !audioLoading,
      'fs-calm': !settings.motion,
      'fs-nocover': noCover,
    }"
    class="fs absolute inset-0 z-30 hidden flex-col overflow-hidden"
    data-fs
    aria-label="全屏播放页"
  >
    <!-- 直接对封面图层映射明度，跨域图片也能显示双色印刷效果。 -->
    <svg
      v-if="inks"
      class="pointer-events-none absolute size-0"
      aria-hidden="true"
    >
      <defs>
        <filter
          :id="inkId"
          color-interpolation-filters="sRGB"
        >
          <feColorMatrix
            type="saturate"
            values="0"
          />
          <feComponentTransfer>
            <feFuncR
              type="table"
              :tableValues="inks.red"
            />
            <feFuncG
              type="table"
              :tableValues="inks.green"
            />
            <feFuncB
              type="table"
              :tableValues="inks.blue"
            />
          </feComponentTransfer>
        </filter>
      </defs>
    </svg>
    <div
      class="fs-bg"
      data-fs-bg
      :style="{ backgroundImage: noCover ? undefined : backdropCover }"
    ></div>
    <div
      class="fs-amb"
      aria-hidden="true"
    >
      <i class="amb a1" /><i class="amb a2" /><i class="amb a3" />
    </div>
    <div class="fs-shade absolute inset-0 z-1"></div>
    <div
      class="fs-scene pointer-events-none absolute inset-0 z-[1]"
      aria-hidden="true"
    >
      <!-- 汽水瓶的双弧线只划分背景，避免裁切封面。 -->
      <svg
        v-if="theme === 'soda' && (!reading || poster)"
        class="fs-soda-wave absolute inset-y-0 left-0 h-full"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <path
          d="M0 0H94C108 32 76 62 96 100H0Z"
          fill="currentColor"
        />
        <path
          d="M92 0C106 32 74 62 94 100"
          fill="none"
          stroke="var(--print-paper)"
          stroke-width=".18"
          opacity=".6"
        />
      </svg>
      <!-- 流光使用封面缩略图的两处取景。换歌交叠淡出，缺图时沿用歌曲生成的配色。 -->
      <Transition
        v-if="theme === 'flow'"
        name="flow-fade"
        :css="settings.motion && motionPreference !== 'reduce'"
      >
        <div
          :key="seed"
          class="fs-flow-field absolute inset-0 overflow-hidden"
          :style="{ '--flow-cover': noCover ? 'none' : backdropCover }"
        >
          <div class="fs-flow-colors"><i /><i /></div>
        </div>
      </Transition>
      <!-- 原版时尚的网点位于右半边，叠在双层极光下方。 -->
      <span
        v-if="theme === 'magazine'"
        class="fs-halftone pop-halftone"
        aria-hidden="true"
      />
      <FullscreenScenery
        v-if="!editorial"
        :theme="theme"
        :moving="stage && settings.motion && playing && (!reading || poster)"
      />
    </div>
    <div
      class="fs-grain"
      aria-hidden="true"
    />
    <div
      class="fs-dust"
      aria-hidden="true"
    >
      <i
        v-for="(particle, index) in dust"
        :key="index"
        :style="{
          '--dx': particle[0] + '%',
          '--dd': particle[1] + 's',
          '--dl': '-' + particle[2] + 's',
          '--ds': particle[3] + 'px',
        }"
      />
    </div>
    <!-- 顶栏左侧标明播放页，主题胶囊始终以窗口为中心，右侧保留歌词工具和队列。 -->
    <div
      class="fs-top relative z-3 grid shrink-0 items-center gap-x-3 px-5 pt-4 pb-0.5"
      data-tauri-drag-region
    >
      <div
        class="fs-topleft flex min-w-0 items-center gap-3"
        data-tauri-drag-region
      >
        <BaseButton
          class="fs-topbtn grid h-9.5 w-9.5 flex-none place-items-center rounded-full text-white"
          data-stage-toggle
          aria-label="关闭全屏播放"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
          >
            <path d="M6 9l6 6 6-6" /></svg></BaseButton
        ><span
          class="fs-toptitle truncate text-[11px] leading-4 font-extrabold tracking-[.16em] opacity-[.65]"
          data-tauri-drag-region
          >正在播放<span
            class="fs-title-en"
            data-tauri-drag-region
          >
            · NOW PLAYING</span
          ></span
        >
      </div>
      <!-- 使用已有滑动指示器和舞台切换动画，保留方向键操作。 -->
      <div class="fs-themebar flex justify-center">
        <SlidingTabs
          class="set-seg fs-theme-seg flex flex-none"
          role="group"
          aria-label="全屏舞台主题"
          kind="segment"
          :model-value="theme"
          :options="themes"
          @update:model-value="selectLyricsTheme"
          @keydown="focusTheme"
        />
      </div>
      <div
        class="fs-topright flex min-w-0 items-center justify-end gap-2"
        data-tauri-drag-region
      >
        <!-- 译文与阅读操作收进顶栏，歌词列留给对话与定位。 -->
        <Transition
          name="romanization-control"
          :css="settings.motion"
        >
          <BaseButton
            v-if="player.state.hasRomanization"
            class="fs-tool inline-flex h-7.5 shrink-0 items-center rounded-[9px] px-2 text-xs font-semibold"
            :aria-pressed="showRomanization"
            aria-label="显示罗马音"
            :title="showRomanization ? '隐藏罗马音' : '显示罗马音'"
            @click="toggleLyricsView('showRomanization')"
            >罗马音</BaseButton
          >
        </Transition>
        <BaseButton
          class="fs-tool grid size-7.5 flex-none place-items-center rounded-[9px]"
          :aria-pressed="showTranslation"
          :disabled="poster"
          aria-label="显示译文"
          :title="showTranslation ? '隐藏译文' : '显示译文'"
          @click="toggleLyricsView('showTranslation')"
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path
              d="M3 5h12M9 3v2M5 8c1 4 4.1 7.4 8 9m0-12c-.7 5.8-4.2 9.9-9 12m10 4 4-9 4 9m-6.5-3h5"
            />
          </svg>
        </BaseButton>
        <BaseButton
          class="fs-tool grid size-7.5 flex-none place-items-center rounded-[9px]"
          :aria-pressed="reading"
          :disabled="poster"
          aria-label="歌词阅读模式"
          :title="reading ? '返回封面与歌词' : '专注阅读歌词'"
          @click="toggleLyricsView('reading')"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path
              d="M12 5.5c-2.7-1.6-5.6-1.7-9-.5v14c3.4-1.2 6.3-1.1 9 .5 2.7-1.6 5.6-1.7 9-.5V5c-3.4-1.2-6.3-1.1-9 .5Z"
            />
            <path d="M12 5.5v14" /></svg
        ></BaseButton>
        <LocalWeather
          :enabled="settings.weather && stage"
          :motion="settings.motion"
          variant="fullscreen"
        />
        <BaseButton
          class="fs-topbtn grid h-9.5 w-9.5 flex-none place-items-center rounded-full text-white"
          data-fsq-toggle
          :class="{ on: fsQ }"
          aria-label="播放队列"
          aria-haspopup="dialog"
          :aria-controls="queueId"
          :aria-expanded="fsQ"
          @click="handleQueueTrigger"
          @keydown="handleQueueTrigger"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
          >
            <path d="M4 7h13M4 12h13M4 17h9" />
            <circle
              cx="20"
              cy="17"
              r="2.2"
              fill="currentColor"
              stroke="none"
            /></svg
        ></BaseButton>
      </div>
    </div>
    <div
      class="fs-giant pointer-events-none absolute top-[9%] -left-3 z-1 text-[clamp(96px,13.5vw,172px)] leading-none font-extrabold tracking-[-.02em] whitespace-nowrap text-transparent opacity-[.29]"
      data-fs-giant
      aria-hidden="true"
    ></div>
    <div
      class="fs-side pointer-events-none absolute top-[50%] left-4 z-3 text-[10px] font-extrabold tracking-[.34em] whitespace-nowrap opacity-[.5]"
      aria-hidden="true"
    >
      NOW PLAYING — MiraiPlayer
    </div>
    <div
      class="fs-main relative z-3 flex min-h-0 flex-1 items-center p-[6px_46px_4px_58px]"
    >
      <!-- 切片的边栏与留白的图注均跟随真实播放队列和曲目时长。 -->
      <div
        v-if="
          (theme === 'fragment' || theme === 'margin') && (!reading || poster)
        "
        class="fs-print-caption pointer-events-none"
        aria-hidden="true"
      >
        <span v-if="sequence">{{ sequence }}</span>
        <i />
        <span v-if="duration">{{ formatTime(duration) }}</span>
      </div>
      <!-- 唱片内页沿用队列序号和专辑名。 -->
      <div
        v-if="theme === 'book' && (!reading || poster)"
        class="fs-folio"
        aria-hidden="true"
      >
        <Icon :icon="disc" />
        <span class="truncate">{{ album || current?.artist }}</span>
        <i /><span v-if="sequence">{{ sequence }}</span>
      </div>
      <div
        v-if="theme === 'swiss' && (!reading || poster)"
        class="fs-mast"
      >
        <b
          v-if="trackNumber"
          :style="{ '--digits': trackNumber.length }"
          >{{ trackNumber }}</b
        >
        <Icon
          v-else
          :icon="disc"
        />
        <div
          v-if="!poster"
          class="min-w-0"
        >
          <h4
            :class="heading.tier"
            :title="current?.title"
          >
            {{ heading.main
            }}<small v-if="heading.version">{{ heading.version }}</small>
          </h4>
          <p :title="metadata">{{ metadata }}</p>
          <p
            v-if="current?.subtitle"
            :title="current.subtitle"
          >
            {{ current.subtitle }}
          </p>
        </div>
        <span
          v-else
          aria-hidden="true"
          >MIRAI<br />PLAYER</span
        >
      </div>
      <!-- 封面、倒影和曲目信息共用浮动层，内层继续负责入场与切歌。 -->
      <div
        class="fs-artwork flex min-w-0 items-center"
        :class="{
          'fs-artwork-floating':
            stage && settings.motion && (!reading || poster),
        }"
      >
        <div
          v-if="theme === 'book'"
          class="fs-record"
          aria-hidden="true"
        >
          <i
            :style="{ backgroundImage: noCover ? undefined : backdropCover }"
          />
        </div>
        <div class="fs-coverwrap relative w-[min(328px,100%)]">
          <div
            ref="coverBox"
            class="fs-coverkb relative"
          >
            <img
              decoding="async"
              loading="lazy"
              class="fs-cover"
              data-cover
              :src="stageCover"
              alt="专辑封面"
              @error="retryStageCover"
            />
            <FullscreenGeometry
              v-if="noCover"
              :seed="seed"
            />
            <div
              class="fs-reflect"
              aria-hidden="true"
            >
              <img
                decoding="async"
                loading="lazy"
                data-cover
                :src="stageCover"
                alt=""
                @error="retryStageCover"
              />
            </div>
          </div>
          <FullscreenPrintArt
            v-if="printTheme && (!reading || poster)"
            :key="theme + seed"
            :theme="theme"
            :cover="noCover ? '' : stageCover || ''"
            :seed="seed"
            :sequence="sequence"
            :moving="
              stage &&
              playing &&
              settings.motion &&
              motionPreference !== 'reduce'
            "
          />
          <div
            class="fs-sheen"
            aria-hidden="true"
          >
            <i />
          </div>
          <!-- 专辑图注随封面一起浮动，纯音乐的专辑名已在右页显示。 -->
          <div
            v-if="theme === 'soda' && (!reading || poster)"
            class="fs-soda-caption pointer-events-none"
          >
            <span
              v-if="album && !poster"
              class="truncate"
              >{{ album }}</span
            >
            <span v-if="sequence">{{ sequence }}</span>
            <span v-if="duration">{{ formatTime(duration) }}</span>
          </div>
        </div>
        <div
          class="fs-titleblock pointer-events-none relative z-4 -ml-14.5 max-w-100 min-w-0"
        >
          <h4 data-title></h4>
          <span
            v-if="theme === 'soda' && current?.artist"
            class="fs-soda-script truncate"
            >{{ current.artist }}</span
          >
          <p data-artist></p>
          <small
            class="track-subtitle"
            data-track-subtitle
            hidden
          ></small>
        </div>
        <div
          v-if="theme === 'swiss'"
          class="fs-imprint"
        >
          <span class="truncate">{{ current?.artist || current?.title }}</span>
          <b>{{ sequence }}</b>
        </div>
      </div>
      <!-- 无歌词时让曲名接替歌词区。仅明确标记的纯音乐显示对应字样。 -->
      <section
        v-if="poster"
        class="fs-poster-info"
      >
        <div>
          {{
            status === 'instrumental'
              ? '纯音乐 · INSTRUMENTAL'
              : '曲目信息 · NOW PLAYING'
          }}
        </div>
        <h4
          :title="current?.title"
          :class="heading.tier"
        >
          {{ heading.main
          }}<small v-if="heading.version">{{ heading.version }}</small>
        </h4>
        <strong :title="current?.artist">{{ current?.artist }}</strong>
        <p
          v-if="album"
          :title="album"
        >
          {{ album }}
        </p>
        <p
          v-if="current?.subtitle"
          :title="current.subtitle"
        >
          {{ current.subtitle }}
        </p>
        <div
          v-if="status !== 'instrumental'"
          class="fs-poster-actions"
        >
          <BaseButton
            icon="folder-open"
            title="为本次播放选择本地 LRC 歌词"
            @click="lrcInput?.click()"
            >选择本地歌词</BaseButton
          >
          <input
            ref="lrcInput"
            type="file"
            hidden
            accept=".lrc"
            @change="attachLyrics"
          />
          <BaseButton
            v-if="current?.catalog"
            icon="refresh-cw"
            @click="player.controller()?.retryStageLyrics()"
            >{{ status === 'error' ? '重试获取歌词' : '刷新歌词' }}</BaseButton
          >
        </div>
      </section>
      <div
        v-show="!poster"
        class="fs-lyrcol"
      >
        <div
          v-if="status === 'loading'"
          role="status"
          aria-label="正在加载歌词"
          class="absolute inset-0 grid place-items-center"
        >
          <Icon
            :icon="loader"
            class="size-6"
            :class="{ 'motion-safe:animate-spin': settings.motion }"
          />
        </div>
        <BaseButton
          class="fs-lyrreturn fs-tool absolute top-1 right-2 z-3 min-h-7.5 rounded-full px-2.25 text-[11px] font-semibold"
          data-lyrreturn
          hidden
          title="回到当前播放的歌词"
          >回到当前</BaseButton
        >
        <div
          class="fs-lyrics mt-4 min-h-0 flex-1 overflow-y-auto p-[4px_6px_4px_0]"
          data-fs-lyrics
          ref="lyrics"
          :style="{ visibility: status === 'loading' ? 'hidden' : undefined }"
          role="region"
          :aria-label="
            previewLyrics
              ? '试听歌词，无片段对齐时间，可使用方向键浏览'
              : '同步歌词，可用上下方向键浏览，回车跳到选中句'
          "
        ></div>
        <BaseButton
          class="fs-lyrseek pointer-events-none absolute top-[50%] left-3 z-6 flex cursor-pointer items-center gap-2.25 rounded-full p-[7px_12px_7px_11px] text-white opacity-[0]"
          data-lyrseek
          aria-label="跳到定位的这句歌词"
          ><span
            class="fs-lyrseek-t font-mono text-[12px] leading-none font-bold"
            data-lyrseek-t
            >0:00</span
          ><span
            class="fs-lyrseek-go text-[11.5px] leading-none font-extrabold whitespace-nowrap opacity-[.85]"
            >▶ 跳到这句</span
          ></BaseButton
        >
      </div>
      <div
        class="fs-index pointer-events-none absolute right-7.5 bottom-2 z-2 text-[64px] leading-none font-extrabold tracking-[-.02em] text-transparent opacity-[.24]"
        data-fsnum
        aria-hidden="true"
      ></div>
    </div>
    <div
      class="fs-dock relative z-3 m-[0_auto_20px] flex w-[min(880px,calc(100%-48px))] flex-none flex-col gap-2.25 rounded-[28px] p-[13px_20px_12px]"
      :inert="!stage"
    >
      <div class="fs-dock-top flex items-center gap-3 font-mono text-[11px]">
        <span
          class="dock-time w-9.5 flex-none"
          data-cur
          >0:00</span
        ><input
          type="range"
          data-seek
          min="0"
          max="1000"
          value="0"
          aria-label="播放进度"
        /><span
          class="dock-time rem w-9.5 flex-none"
          data-remain
          >-0:00</span
        >
      </div>
      <div class="fs-dock-main grid items-center gap-2.5">
        <div class="dock-left flex min-w-0 items-center gap-2.75">
          <PlayerTrackMetadata fullscreen>
            <template
              v-if="noCover"
              #cover
              ><FullscreenGeometry
                class="size-full rounded-[inherit]"
                :seed="seed"
            /></template>
          </PlayerTrackMetadata>
          <BaseButton
            class="heart grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-like
            aria-label="收藏"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
            >
              <path
                d="M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4 1 4.4 2.6C13 6 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z"
              /></svg
          ></BaseButton>
        </div>
        <div
          class="fs-controls dock-controls m-0 flex flex-none items-center justify-center gap-2.5"
        >
          <BaseButton
            class="ctl small grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-shuffle
            aria-label="随机播放"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></svg
          ></BaseButton>
          <BaseButton
            class="ctl grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-prev
            aria-label="上一首"
            ><svg
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M7 5h2.5v14H7zM19 5v14L9.5 12z" /></svg
          ></BaseButton>
          <PlayerPlayButton
            class="playbtn relative grid h-12 w-12 flex-none place-items-center rounded-full border-none"
          />
          <BaseButton
            class="ctl grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-next
            aria-label="下一首"
            ><svg
              viewBox="0 0 24 24"
              fill="currentColor"
            >
              <path d="M14.5 5H17v14h-2.5zM5 5v14l9.5-7z" /></svg
          ></BaseButton>
          <BaseButton
            class="ctl small grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-repeat
            aria-label="循环播放"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M17 1l4 4-4 4" />
              <path d="M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4" />
              <path d="M21 13v2a4 4 0 01-4 4H3" /></svg
          ></BaseButton>
        </div>

        <div class="dock-right flex min-w-0 items-center justify-end gap-1.75">
          <div class="dock-next flex max-w-33.5 min-w-0 flex-1 flex-col gap-px">
            <span>下一首</span><b data-next-title></b>
          </div>
          <!-- 为有评论的曲目保留固定按钮位，切歌时其他工具不随之移动。 -->
          <div class="grid size-8 shrink-0 place-items-center">
            <BaseButton
              v-if="trackCommentsAvailable"
              class="ctl small grid cursor-pointer place-items-center rounded-full border-none bg-transparent text-inherit hover:bg-white/10 aria-expanded:bg-white/10"
              :class="{
                on: trackCommentsOpen,
                'transition-colors duration-150 motion-reduce:transition-none':
                  settings.motion,
              }"
              data-track-comments-trigger
              aria-label="歌曲评论"
              aria-haspopup="dialog"
              aria-controls="track-comments-panel"
              :aria-expanded="trackCommentsOpen"
              title="歌曲评论"
              @click.stop="emit('track-comments', $event)"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path
                  d="M20 11.5c0 4-3.6 7.3-8 7.3-1.1 0-2.1-.2-3-.5L4 20l1.4-4.1A6.9 6.9 0 0 1 4 11.5c0-4 3.6-7.3 8-7.3s8 3.3 8 7.3ZM8.5 10h7m-7 3.2h4.5"
                />
              </svg>
            </BaseButton>
          </div>
          <BaseButton
            class="ctl small grid h-9 w-9 flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
            data-fsq-toggle
            :class="{ on: fsQ }"
            aria-haspopup="dialog"
            :aria-controls="queueId"
            :aria-expanded="fsQ"
            aria-label="播放队列"
            @click="handleQueueTrigger"
            @keydown="handleQueueTrigger"
            ><svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
            >
              <path d="M4 7h13M4 12h13M4 17h9" />
              <circle
                cx="20"
                cy="17"
                r="2.2"
                fill="currentColor"
                stroke="none"
              /></svg
          ></BaseButton>
          <div class="fs-vol flex flex-none items-center gap-2 opacity-[.9]">
            <BaseButton
              class="volbtn"
              data-volbtn
              aria-label="音量 70% — 点击静音"
              title="音量 70% — 点击静音"
              ><svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
              >
                <path d="M11 5L6 9H3v6h3l5 4z" />
                <path d="M15.5 8.5a5 5 0 010 7" />
                <path d="M18.6 5.4a9.5 9.5 0 010 13.2" /></svg></BaseButton
            ><input
              type="range"
              class="vol"
              min="0"
              max="100"
              value="70"
              aria-label="音量"
              style="--p: 70%"
            />
          </div>
        </div>
      </div>
    </div>
    <section
      :id="queueId"
      ref="queuePanel"
      class="fs-queue absolute top-16.5 right-4 z-4 flex max-h-[calc(100%-86px)] w-75.5 max-w-[calc(100%-32px)] flex-col rounded-[18px] p-3"
      aria-label="播放队列"
      role="dialog"
      tabindex="-1"
      :inert="!fsQ"
      @keydown.stop="queueContent?.browse($event)"
    >
      <div
        class="fs-queue-head m-[2px_4px_10px] flex shrink-0 items-center gap-2 text-[12px] font-extrabold tracking-widest"
      >
        <span>播放队列 · QUEUE</span>
        <span
          class="q-radio-chip rounded-full p-[3px_8px] text-[9.5px] font-extrabold tracking-[.06em] whitespace-nowrap text-white"
          data-radio-chip
          hidden
          >私人 FM 续播中</span
        >
        <span
          class="ml-auto shrink-0 font-mono text-[10.5px] font-bold tracking-[.02em] whitespace-nowrap text-white/55"
        >
          {{ queueCount }} 首
        </span>
        <BaseButton
          class="fs-topbtn grid h-9.5 w-9.5 flex-none place-items-center rounded-full text-white"
          data-fsq-toggle
          aria-label="关闭队列"
          @click="closeQueue"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
          >
            <path d="M6 6l12 12M18 6L6 18" /></svg
        ></BaseButton>
      </div>
      <QueuePanelContent
        v-if="queueMounted"
        ref="queueContent"
        :show-current="fsQ"
        compact
      />
    </section>
  </div>
</template>

<style scoped>
.lyrics-preview-text :deep(.fl-line) {
  opacity: 0.85;
  cursor: default;
}

/* 左右等宽，显示罗马音或切换天气时，主题按钮的位置保持不变。 */
.fs-top {
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
}
.fs-topright :deep(.fs-weather) {
  min-width: 0;
}
@media (max-width: 1030px) {
  .fs-topright {
    gap: 5px;
  }
  .fs-topright :deep(.weather-place) {
    max-width: 5em;
  }
}
/* 舞台选项与罗马音、天气同时出现时，先收起地点和天气描述。 */
@media (min-width: 860px) and (max-width: 994px) {
  .fs-title-en {
    display: none;
  }
}
@media (min-width: 860px) and (max-width: 1160px) {
  .fs-topright :deep(.fs-weather .weather-place),
  .fs-topright :deep(.fs-weather .wx-cond) {
    display: none;
  }
  .fs-top:has(.fs-weather) .fs-theme-seg :deep(button) {
    padding-inline: clamp(4px, calc(2.5vw - 18px), 10px);
  }
}
/* 小窗优先保留全部工具，主题胶囊换行后仍居中。 */
@media (max-width: 859px) {
  .fs-top {
    grid-template-columns: minmax(0, 1fr) auto;
    row-gap: 8px;
    padding: 12px 14px 2px;
  }
  .fs-themebar {
    grid-row: 2;
    grid-column: 1 / -1;
  }
}
@media (max-width: 579px) {
  .fs-title-en,
  .fs-topright :deep(.weather-place) {
    display: none;
  }
}
@media (max-width: 439px) {
  .fs-toptitle {
    display: none;
  }
}
/* 歌词工具只在需要时突出，避免和当前歌词竞争注意力。 */
.fs-tool {
  cursor: pointer;
  border: 1px solid transparent;
  background: transparent;
  color: rgb(255 255 255 / 0.58);
  transition:
    background-color 150ms ease,
    color 150ms ease;
}
.fs-tool svg {
  width: 16px;
  height: 16px;
}
.fs-tool:hover,
.fs-tool[aria-pressed='true'] {
  background: rgb(255 255 255 / 0.09);
  color: rgb(255 255 255 / 0.92);
}
.fs-tool:focus-visible,
.fs :deep(button:focus-visible) {
  outline: 2px solid rgb(255 255 255 / 0.78);
  outline-offset: 3px;
}
.fs-queue:focus-visible,
.fs-queue :deep(.qrow:focus-visible) {
  outline: 2px solid rgb(255 255 255 / 0.78);
  outline-offset: -2px;
}
.fs-lyrreturn {
  border-color: rgb(255 255 255 / 0.14);
}
.fs.fs-calm .fs-theme-seg :deep(.tab-pill) {
  transition: none;
}

/* 行高保持稳定，强调通过透明度与轻微缩放完成，不逐句动画字号。 */
.fs .fs-main :deep(.fl-line) {
  display: block;
  width: 100%;
  min-height: 44px;
  border: 0;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
  padding: clamp(9px, 1.3vh, 14px) 12px;
  opacity: 0.25;
  filter: blur(0.75px);
  transform: scale(0.98);
  transform-origin: left center;
  transition:
    opacity 240ms ease,
    transform 320ms cubic-bezier(0.22, 1, 0.36, 1);
}
.fs .fs-main :deep(.fl-line .fl-o) {
  font-size: clamp(21px, 3vw, 42px);
  font-weight: 800;
  line-height: 1.24;
  letter-spacing: -0.025em;
  overflow-wrap: anywhere;
}
.fs .fs-main :deep(.fl-line .fl-tr),
.fs .fs-main :deep(.fl-line .fl-romanized) {
  font-size: clamp(12px, 1.2vw, 16px);
  line-height: 1.4;
  margin-top: 6px;
  overflow-wrap: anywhere;
}
.fs .fs-main :deep(.fl-line.d1) {
  opacity: 0.46;
  filter: blur(0.25px);
}
.fs .fs-main :deep(.fl-line.on) {
  color: #fff;
  opacity: 1;
  filter: none;
  transform: none;
}
.fs .fs-main :deep(.fl-line.on .fl-o) {
  text-shadow: 0 3px 22px rgb(255 255 255 / 14%);
}
.fs .fs-main :deep(.fl-line.on .fl-tr),
.fs .fs-main :deep(.fl-line.on .fl-romanized) {
  opacity: 1;
}
.fs .fs-main :deep(.fl-timed) {
  white-space: break-spaces;
}
.fs .fs-main :deep(.fl-line.on .fl-word) {
  background: linear-gradient(
    to right,
    #fff 0 var(--sung, 0%),
    var(--lyric-unsung, rgb(255 255 255 / 48%)) var(--sung, 0%) 100%
  );
  background-clip: text;
  color: transparent;
  text-shadow: none;
}
.fs .fs-main :deep(.fl-line:hover),
.fs .fs-main :deep(.fl-line.focus),
.fs .fs-main :deep(.fl-line:focus-visible) {
  filter: none;
  background: rgb(255 255 255 / 0.055);
}
.fs .fs-main :deep(.fl-line:not(.on):is(:hover, .focus, :focus-visible)) {
  opacity: 0.95;
}
.fs .fs-main :deep(.fl-line:focus-visible) {
  outline-offset: -2px;
  transition: none;
}
.fs :deep(.fl-romanized) {
  display: block;
}
.fs-no-translation :deep(.fl-tr),
.fs-no-romanization :deep(.fl-romanized) {
  display: none;
}
@media (prefers-reduced-motion: no-preference) {
  .romanization-control-enter-active,
  .romanization-control-leave-active {
    transition: opacity 160ms ease;
  }
  .romanization-control-enter-from,
  .romanization-control-leave-to {
    opacity: 0;
  }
  .romanization-control-leave-active {
    pointer-events: none;
  }
}
.fs .fs-main .fs-lyrics {
  position: relative;
  padding-block: 0;
  overscroll-behavior: contain;
  touch-action: pan-y;
  mask-image: linear-gradient(
    180deg,
    transparent,
    #000 17%,
    #000 80%,
    transparent
  );
}
/* 把首尾留白放进可滚动内容，缩窗时留白随视口缩小。 */
.fs-lyrics::before,
.fs-lyrics::after {
  content: '';
  display: block;
  height: var(--lyric-space, 12px);
}
.fs .fs-main .fs-lyrics.keyboard-browsing {
  scroll-behavior: auto;
}
.fs-lyrics:has(> .fl-group) {
  overflow-anchor: none;
}
.fs-paused .amb,
.fs-paused .fs-giant {
  animation-play-state: paused;
}
.fs .dock-time {
  font-variant-numeric: tabular-nums;
}

.fs-artwork {
  --artwork-lift: min(15px, 1.8vh);
}

/* 窄窗中封面和文字并排，歌词独占下一行。 */

@media (max-width: 640px) {
  .fs-artwork {
    display: grid;
    grid-column: 1 / -1;
    grid-template-columns: subgrid;
    --artwork-lift: 6px;
  }
}

@media (prefers-reduced-motion: no-preference) {
  .fs-artwork-floating {
    animation: artwork-float 28s ease infinite;
  }
}

@keyframes artwork-float {
  0%,
  100% {
    transform: translateY(0);
  }
  30% {
    transform: translateY(calc(var(--artwork-lift) * -0.67));
  }
  50% {
    transform: translateY(calc(var(--artwork-lift) * 0.27));
  }
  70% {
    transform: translateY(calc(var(--artwork-lift) * -1));
  }
}

/* 阅读模式直接切换空间布局，不用长过渡拖慢高频操作。 */
.fs-reading .fs-main {
  justify-content: center;
}
.fs-reading .fs-artwork {
  display: none;
}
.fs-reading .fs-main .fs-lyrcol {
  flex: 0 1 720px;
  max-height: none;
  margin: 0;
  padding-inline-start: 0;
  align-self: stretch;
}
.fs-reading .fs-giant {
  opacity: 0.16;
}
.fs-reading .fs-index,
.fs-reading .fs-side {
  opacity: 0.16;
}
.fs-reading .fs-main :deep(.fl-line) {
  filter: none;
  opacity: 0.46;
  padding: 12px 16px;
}
.fs-reading .fs-main :deep(.fl-line.on) {
  opacity: 1;
}
.fs-reading .fs-main :deep(.fl-line .fl-o) {
  font-size: clamp(24px, 3.3vw, 48px);
}
.fs-reading .fs-main :deep(.fl-line .fl-tr) {
  font-size: 14px;
}
.fs .fs-main .lyrics-unavailable :deep(.fl-line .fl-o) {
  font-size: 15px;
  font-weight: 600;
  color: rgb(255 255 255 / 58%);
  text-shadow: none;
}

@media (prefers-reduced-motion: no-preference) {
  .fs[data-lyric-theme='chat']:not(.fs-calm)
    .fs-lyrics:not(.lyrics-unavailable)
    :deep(.fl-line.on) {
    animation: bubble-arrive 340ms cubic-bezier(0.2, 0.8, 0.25, 1) both;
  }
}
@keyframes bubble-arrive {
  from {
    opacity: 0.68;
    transform: translateY(7px) scale(0.96);
  }
  70% {
    transform: translateY(-1px) scale(1.025);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (max-width: 640px) {
  .fs:not(.fs-reading) .fs-main {
    padding-top: clamp(10px, 2.2vh, 16px);
  }
  .fs-reading .fs-main {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .fs-theme-seg :deep(.tab-pill),
  .fs-tool,
  .fs .fs-main :deep(.fl-line) {
    transition: none;
  }
  .fs .fs-main :deep(.fl-line),
  .fs .fs-main :deep(.fl-line.on),
  .fs .fs-main :deep(.fl-line.d1) {
    transform: none;
    filter: none;
  }
  .fs .fs-main .fs-lyrics {
    scroll-behavior: auto;
  }
}
.fs.fs-calm .fs-main :deep(.fl-line),
.fs.fs-calm .fs-main :deep(.fl-line.on),
.fs.fs-calm .fs-main :deep(.fl-line.d1) {
  transition: none;
  transform: none;
  filter: none;
}
.fs.fs-calm .fs-main .fs-lyrics {
  scroll-behavior: auto;
}

/* 时尚的相邻句随曲目改变起点和字号，当前唱句始终回到对齐线。 */
.fs[data-lyric-theme='magazine']:not(.fs-reading)
  .fs-lyrics:not(.lyrics-unavailable)
  :deep(.fl-line) {
  transform: translateX(var(--lx-shift, 0px)) scale(0.98);
}
.fs[data-lyric-theme='magazine']:not(.fs-reading)
  .fs-lyrics:not(.lyrics-unavailable)
  :deep(.fl-line.on) {
  transform: none;
}
.fs[data-lyric-theme='magazine']:not(.fs-reading)
  .fs-lyrics:not(.lyrics-unavailable)
  :deep(.fl-line .fl-o) {
  font-size: calc(clamp(21px, 3vw, 42px) * var(--lx-scale, 1));
}
.fs.fs-calm[data-lyric-theme='magazine']:not(.fs-reading)
  .fs-main
  .fs-lyrics
  :deep(.fl-line) {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .fs[data-lyric-theme='magazine']:not(.fs-reading)
    .fs-main
    .fs-lyrics
    :deep(.fl-line) {
    transform: none;
  }
}

/* 原版时尚沿用跨封面曲名和玻璃倒影，背景网点避开左侧封面。 */
.fs-halftone {
  position: absolute;
  inset: 0;
  z-index: 1;
  --pop-halftone-color: rgb(255 255 255 / 11%);
  --pop-halftone-size: 15px;
  mask-image: linear-gradient(90deg, transparent 52%, #000 88%);
  -webkit-mask-image: linear-gradient(90deg, transparent 52%, #000 88%);
}
.fs.fs-nocover .fs-halftone {
  --pop-halftone-color: rgb(160 195 255 / 20%);
  --pop-halftone-size: 13px;
}

/* 无图背景和几何封面使用同一首歌的配色。 */
.fs.fs-nocover .fs-bg {
  background-image: radial-gradient(
    ellipse at 26% 48%,
    var(--stage-glow),
    var(--stage-black) 75%
  );
}
</style>

<style scoped src="@/components/player/fullscreen-editions.css"></style>
<style scoped src="@/components/player/fullscreen-chat.css"></style>
<style scoped src="@/components/player/fullscreen-print.css"></style>
<style scoped src="@/components/player/fullscreen-flow.css"></style>
<style scoped src="@/components/player/fullscreen-soda.css"></style>
