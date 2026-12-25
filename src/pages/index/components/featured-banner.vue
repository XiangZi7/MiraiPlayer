<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  reactive,
  useTemplateRef,
  watch,
} from 'vue'
import {
  useDocumentVisibility,
  useElementVisibility,
  usePreferredReducedMotion,
} from '@vueuse/core'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import type { BannerSpectrumFrame } from '@/services/player/spectrum'
import { usePlayer } from '@/composables/usePlayer'
import { defaultCover } from '@/constants/music'
import {
  bannerArtAssets,
  customBannerArt,
  type BannerArtAssets,
} from '@/services/player/banner-art'
import { artworkColor } from '@/services/player/artwork-color'
import { useDailyMix } from '@/pages/index/use-daily-mix'
import type { SourceTrack } from '@/types/prototype'

const props = defineProps<{
  songs: SourceTrack[]
  sourceLabel: string
  retryAccount: boolean
  loading: boolean
  // 顶部问候语与日期行，由首页按本地时间组装。
  greeting: string
  dateline: string
}>()
const emit = defineEmits<{ play: []; retry: []; open: [] }>()

// 横幅点阵引擎开关：'three' 为 three.js 覆盖场版（当前展示版），改回 'aligned'
// 即恢复同位点叠加版——两版共用 spectrum.ts 的同一条音频平滑通路，可直接回退对比。
const halftoneEngine = 'three' as 'aligned' | 'three'
const HalftoneThree = defineAsyncComponent(
  () => import('@/components/ui/HalftoneThree.vue')
)
const dynamicLayer =
  useTemplateRef<InstanceType<typeof HalftoneThree>>('dynamicLayer')
const bannerRoot = useTemplateRef<HTMLElement>('bannerRoot')
const rootVisible = useElementVisibility(bannerRoot)
const dotsCanvas = useTemplateRef<HTMLCanvasElement>('dotsCanvas')
const canvasVisible = useElementVisibility(dotsCanvas)
const documentVisibility = useDocumentVisibility()
const reducedMotion = usePreferredReducedMotion()
const { state: playerState } = usePlayer()
const state = reactive({
  // 已加载失败的封面地址，对应位置统一回退到通用封面。
  failedCovers: [] as string[],
  // 第一首封面的主色，供顶部条渐变派生相邻色相。
  accent: '',
  // 加载失败的横幅整图地址：自定义图或内置素材坏掉时按它回退原始人物。
  failedArt: '',
  // 实频开始后挂载点阵合成，暂停的淡出结束后释放 WebGL 资源。
  halftoneActive: false,
})
// 以整块横幅和实际页面判断可见性，保留折叠后仍在视口内的按钮反馈。
const bannerVisible = computed(
  () =>
    rootVisible.value &&
    documentVisibility.value === 'visible' &&
    playerState.page === 'home' &&
    !playerState.stage
)
const bannerMotion = computed(
  () =>
    bannerVisible.value &&
    playerState.settings.motion &&
    reducedMotion.value !== 'reduce'
)
// 点阵和频谱只在展开的海报上绘制，折叠入口本身仍然可见。
const spectrumVisible = computed(
  () => bannerVisible.value && canvasVisible.value
)
// 当前选中的横幅人物（设置项 settings.bannerCharacter，选项见 banner-art.ts）。
const selectedArt = computed(() => playerState.settings.bannerCharacter)
// 自定义图真正生效的条件：选了自定义、已有图、且这张图没加载失败过。
const customActive = computed(
  () =>
    selectedArt.value === 'custom' &&
    !!customBannerArt.value &&
    state.failedArt !== customBannerArt.value
)
// 当前内置素材组：自定义生效时为 null（无派生素材）；选了自定义但还没传图、
// 或内置素材加载失败时回退原始人物整套，点阵行为随之回到原始人物口径。
const artAssets = computed<BannerArtAssets | null>(() => {
  if (customActive.value) return null
  const picked = bannerArtAssets[selectedArt.value]
  if (picked && state.failedArt !== picked.art) return picked
  return bannerArtAssets.original!
})
const dotsEnabled = computed(
  () => bannerMotion.value && canvasVisible.value && !!artAssets.value
)

// 离开首页或关闭动效时立即释放合成层，重新可见后等待真实频谱再启动。
watch(
  dotsEnabled,
  enabled => {
    if (!enabled) state.halftoneActive = false
  },
  { flush: 'sync' }
)

// 只在实频首次抵达时请求 Three 模块，之后直接消费同一份频谱帧及暂停淡出。
function updateHalftone(event: Event): void {
  if (!dotsEnabled.value) return
  const frame = (event as CustomEvent<BannerSpectrumFrame>).detail
  state.halftoneActive =
    frame.fade > 0.002 && (frame.live || state.halftoneActive)
  if (state.halftoneActive) dynamicLayer.value?.drawFrame(frame)
}
// 横幅整图地址：自定义生效时用用户图，其余用当前内置素材的整图。
const artSrc = computed(() =>
  customActive.value ? customBannerArt.value : artAssets.value!.art
)
// 裁切位置按当前素材实测值写入 CSS 变量：底图、three 三层与画布几何共用同一口径；
// 自定义图没有实测值时沿用原始人物的位置（构图差异大也不做智能识别）。
const artPosVars = computed(() => {
  const assets = artAssets.value ?? bannerArtAssets.original!
  const pct = (value: number) => `${Math.round(value * 100)}%`
  return {
    '--banner-art-pos': `${pct(assets.posX)} ${pct(assets.posY)}`,
    '--banner-art-pos-narrow': `${pct(assets.posXNarrow)} ${pct(assets.posY)}`,
    '--banner-art-pos-compact': `${pct(assets.posCompactX)} ${pct(assets.posCompactY)}`,
  }
})

// 只处理当前横幅的加载失败，忽略淡出中旧人物迟到的错误事件。
function onArtError(event: Event): void {
  const source = (event.currentTarget as HTMLImageElement).getAttribute('src')
  if (source === artSrc.value) state.failedArt = source
}
const { pending, playing, duration, actionLabel, playFeatured } = useDailyMix(
  () => props.songs,
  () => props.loading
)
// 第一首的封面，折叠迷你条继续用它当曲单脸面。
const cover = computed(() => {
  const source = props.songs[0]?.cover
  return source && !state.failedCovers.includes(source) ? source : defaultCover
})
// 经典横幅沿用中文标题、日期和推荐来源。
const classic = computed(
  () => playerState.settings.interfaceTheme === 'classic'
)
const kickerLine = computed(
  () => `${props.greeting} · 今日推荐 · TODAY'S RECOMMENDATION`
)
// 大标题对齐参照 hero 用歌单名做题：日推歌单在主打 tile 里的定名就是「今日主打歌单」，
// 横幅与 tile 同名同指；尚无曲目时回退到栏目名「每日推荐」。
const mixTitle = computed(() =>
  props.songs.length ? '今日主打歌单' : '每日推荐'
)
// 摘要行对齐参照 hero 的 meta 结构：日期打头，其后是首数、来源与总时长；时长只在全部
// 曲目可计时时由 useDailyMix 给出。日期从 dateline 里取月日与星期两段，不带推荐语尾巴。
const metaLine = computed(() => {
  const parts = props.dateline.split('，')
  if (props.songs.length) parts.push(`${props.songs.length} 首歌`)
  parts.push(props.sourceLabel)
  if (props.songs.length && duration.value) parts.push(`共 ${duration.value}`)
  return parts.join(' · ')
})

// 月日签名与问候栏共享本地日期，跨午夜由首页时钟一起刷新。
const dateStamp = computed(() =>
  props.dateline
    .match(/\d+/g)
    ?.slice(0, 2)
    .map(n => n.padStart(2, '0'))
    .join('.')
)
const mixDescription = computed(() =>
  [
    props.sourceLabel,
    props.songs.length && props.songs.length + ' 首歌',
    duration.value,
  ]
    .filter(Boolean)
    .join(' · ')
)

// 记录加载失败的封面地址，顶部条内所有使用处随之回退通用封面。
function markCoverFailed(source?: string): void {
  if (source && source !== defaultCover && !state.failedCovers.includes(source))
    state.failedCovers.push(source)
}

// 横幅可见时才请求当前封面的主色，离屏或换歌后忽略旧结果。
watch(
  [bannerVisible, cover],
  async ([visible, source], _, onCleanup) => {
    if (!visible) return
    let current = true
    onCleanup(() => {
      current = false
    })
    if (source === defaultCover) {
      state.accent = ''
      return
    }
    const rgb = await artworkColor(source, document)
    if (current) state.accent = rgb ? `rgb(${rgb.join(' ')})` : ''
  },
  { immediate: true }
)

// 缩略图加载失败时恢复通用封面和默认渐变，忽略已经切走的图片。
function fallbackCover(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  const source = image.getAttribute('src')
  if (source && cover.value !== defaultCover && source === cover.value)
    markCoverFailed(source)
}

// 主按钮点击：已是当前队列时切换播放状态，否则交给首页按日推顺序起播。
function onPlay(): void {
  playFeatured(() => emit('play'))
}
</script>
<template>
  <section
    ref="bannerRoot"
    class="banner home-topbar"
    :class="{
      'banner-calm': !bannerMotion,
      'classic-banner': classic,
      'magazine-banner': !classic,
    }"
    :style="artPosVars"
    data-banner
    :data-banner-suspended="!bannerVisible || undefined"
    aria-labelledby="home-banner-title"
    :data-cutout="!classic && artAssets ? '' : undefined"
  >
    <div
      class="banner-bg"
      data-banner-bg
      :style="state.accent ? { '--banner-accent': state.accent } : undefined"
      aria-hidden="true"
    >
      <Transition
        name="banner-character"
        :css="bannerMotion"
      >
        <img
          :key="artSrc"
          class="banner-landscape"
          :src="artSrc"
          :width="artAssets?.width ?? 2736"
          :height="artAssets?.height ?? 912"
          alt=""
          decoding="async"
          @error="onArtError"
        />
      </Transition>
      <!-- 原图提取点层的音频叠加画布：与底图同坐标系同裁切，只在实频时按列调
           alpha 让原点亮起来；未播/暂停稳态时全透明，横幅就是单图版原样。
           three 引擎下这块画布不再示人，只作 spectrum 发布每列 alpha 的数据源。
           画布 dataset 上的 dots-src 与 art-* 是当前人物素材的几何口径，spectrum
           按它取点图与裁切（与素材映射同源）；自定义图没有派生点层，画布整层隐藏。 -->
      <canvas
        ref="dotsCanvas"
        class="banner-dots"
        :class="{
          'banner-dots--source': halftoneEngine === 'three',
          'banner-dots--off': customActive,
        }"
        data-halftone-dots
        :data-dots-renderer="halftoneEngine"
        :data-dots-suspended="!dotsEnabled || undefined"
        :data-dots-src="artAssets?.dots"
        :data-art-width="artAssets?.width"
        :data-art-height="artAssets?.height"
        :data-art-pos-x="artAssets?.posX"
        :data-art-pos-y="artAssets?.posY"
        :data-art-pos-x-narrow="artAssets?.posXNarrow"
        aria-hidden="true"
        @halftone-frame="updateHalftone"
      />
      <!-- three.js 点阵版：干净背景 + WebGL 覆盖场点层 + 人物层的三层合成，
           只在实频包络大于零时盖过单图，未播静态时完全不呈现。素材按当前
           人物传入；自定义图没有派生素材，整层不渲染，只显示图片本身。 -->
      <HalftoneThree
        v-if="halftoneEngine === 'three' && state.halftoneActive && artAssets"
        ref="dynamicLayer"
        :bg-src="artAssets.bg"
        :chara-src="artAssets.chara"
        :coverage-src="artAssets.coverage"
        :image-width="artAssets.width"
        :image-height="artAssets.height"
        :pos-x="artAssets.posX"
        :pos-y="artAssets.posY"
        :pos-x-narrow="artAssets.posXNarrow"
      />
    </div>

    <template v-if="classic">
      <div class="banner-content">
        <p class="banner-kicker">{{ kickerLine }}</p>
        <h2
          id="home-banner-title"
          data-banner-title
        >
          {{ mixTitle }}
        </h2>
        <p
          class="banner-meta-line"
          data-banner-meta
          data-banner-sub
        >
          {{ metaLine }}
        </p>
        <div class="banner-actions">
          <BaseButton
            class="banner-play"
            data-banner-play
            :loading="loading"
            :disabled="!songs.length"
            :aria-busy="pending || loading"
            :title="pending ? '正在获取音频，点击取消' : undefined"
            @click="onPlay"
          >
            <span
              v-if="pending"
              class="banner-pending"
              aria-hidden="true"
            ></span>
            <svg
              v-else-if="playing"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M6 5h4v14H6zM14 5h4v14h-4z" />
            </svg>
            <svg
              v-else
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 5v14l11-7z" />
            </svg>
            {{ actionLabel }}
          </BaseButton>
          <BaseButton
            class="banner-play banner-open"
            data-open-daily
            @click="emit('open')"
          >
            查看歌单
          </BaseButton>
        </div>
      </div>

      <!-- 横幅频谱：移到左下与文案列同侧呈现为 EQ 条带，继续走既有频谱绑定，折叠时随全局规则隐藏。 -->
      <div class="banner-caption">
        <canvas
          class="banner-spectrum"
          data-banner-spectrum
          :data-banner-suspended="!spectrumVisible || undefined"
          aria-hidden="true"
        />
      </div>
    </template>
    <template v-else>
      <!-- 海报沿上沿裁切，单独透出同坐标的人物顶层，点阵仍由原有音频引擎驱动。 -->
      <Transition
        name="banner-character"
        :css="bannerMotion"
      >
        <img
          v-if="artAssets"
          :key="artAssets.chara"
          class="banner-cutout"
          :src="artAssets.chara"
          alt=""
          decoding="async"
        />
      </Transition>
      <!-- 问候与月日签名均随实际本地时间更新。 -->
      <div class="issue-greeting">
        <strong>{{ greeting }}</strong>
        <span>{{ dateline }}</span>
      </div>
      <div class="banner-content">
        <div
          class="issue-meta"
          :title="mixDescription"
          data-banner-meta
          data-banner-sub
        >
          <span>每日推荐</span><span aria-hidden="true">/</span>
          <span>{{
            songs.length
              ? songs.length + ' 首歌'
              : loading
                ? '加载中'
                : '暂无曲目'
          }}</span>
        </div>
        <!-- 窄体字标按海报等比缩放，保留中文标题供读屏识别。 -->
        <h2
          id="home-banner-title"
          data-banner-title
          :title="mixDescription"
        >
          <span class="sr-only">今日主打歌单 · DAILY MIX</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 314 100"
            fill="currentColor"
            fill-rule="evenodd"
          >
            <path
              d="M0 0H21Q40 0 40 19V81Q40 100 21 100H0ZM16 12V88H18Q24 88 24 81V19Q24 12 18 12Z"
            />
            <path
              d="M42 100L52 0H77L87 100H70L69 82H59L58 100ZM60 69H68L64 14Z"
            />
            <path
              d="M90 0H106V100H90ZM110 0H126V86H141V100H110ZM133 0H150L155 40L160 0H177L163 60V100H147V60Z"
            />
            <path
              d="M191 100V0H213L219 57L225 0H247V100H232V33L225 100H213L206 33V100ZM251 0H267V100H251Z"
            />
            <path
              d="M270 0H287L292 34L297 0H314L302 48L314 100H297L292 63L287 100H270L282 48Z"
            />
          </svg>
          <span
            class="issue-sign"
            aria-hidden="true"
            >{{ dateStamp }}</span
          >
        </h2>
        <div class="banner-actions">
          <!-- 点播等待和暂停状态只切换主按钮内的图标。 -->
          <BaseButton
            class="banner-play"
            data-banner-play
            :disabled="!songs.length || loading"
            :aria-busy="pending || loading"
            :title="pending ? '正在获取音频，点击取消' : undefined"
            @click="onPlay"
          >
            <span class="issue-play"
              ><span
                v-if="pending || loading"
                class="banner-pending"
                aria-hidden="true"
              ></span>
              <svg
                v-else
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
              >
                <path
                  :d="playing ? 'M6 5h4v14H6zM14 5h4v14h-4z' : 'M7 4v16l13-8z'"
                />
              </svg> </span
            >{{ actionLabel }}
          </BaseButton>
          <BaseButton
            v-if="retryAccount"
            icon="refresh-cw"
            class="banner-open"
            aria-label="重试账号推荐"
            title="重试账号推荐"
            @click="emit('retry')"
          />
          <!-- 省略号打开完整的日推详情。 -->
          <BaseButton
            class="banner-open"
            icon="ellipsis"
            aria-label="查看歌单"
            title="查看歌单"
            data-open-daily
            @click="emit('open')"
          />
          <canvas
            class="banner-spectrum"
            data-banner-spectrum
            :data-banner-suspended="!spectrumVisible || undefined"
            aria-hidden="true"
          />
        </div>
      </div>
    </template>
    <div class="banner-mini">
      <CoverThumbnail
        :key="cover"
        data-banner-mini-cover
        :src="cover"
        :size="48"
        loading="lazy"
        decoding="async"
        alt=""
        @error="fallbackCover"
      />
      <BaseButton
        class="banner-mini-caption text-left"
        data-banner-mini-open
        aria-label="查看歌单"
        @click="emit('open')"
      >
        {{ songs.length ? songs.length + ' 首歌' : sourceLabel
        }}<span data-banner-mini-title>每日推荐</span>
      </BaseButton>
      <BaseButton
        class="banner-play"
        data-banner-play
        :loading="loading"
        :disabled="!songs.length"
        :aria-busy="pending || loading"
        :title="pending ? '正在获取音频，点击取消' : undefined"
        @click="onPlay"
      >
        <span
          v-if="pending"
          class="banner-pending"
          aria-hidden="true"
        ></span>
        {{ actionLabel }}
      </BaseButton>
    </div>
  </section>
</template>

<style scoped>
/* 离屏时停住横幅自己的动画和过渡，包括公共按钮内部的加载图标及材质伪元素。 */
.home-topbar[data-banner-suspended],
.home-topbar[data-banner-suspended]::before,
.home-topbar[data-banner-suspended]::after,
.home-topbar[data-banner-suspended] :deep(*),
.home-topbar[data-banner-suspended] :deep(*::before),
.home-topbar[data-banner-suspended] :deep(*::after) {
  animation-play-state: paused;
  transition: none;
}

/* 点阵叠加画布铺满背景层并跟随底图裁切，自身不接指针；折叠迷你条时隐藏，
   沿用旧纪律不在 compact 态显示点层。 */
.home-topbar .banner-dots {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
}
.main.compact .home-topbar .banner-dots {
  display: none;
}
/* Three 模式下保留画布的布局尺寸供可视区域判断，采样事件直接驱动合成层。 */
.home-topbar .banner-dots--source {
  visibility: hidden;
}
/* 自定义图没有派生点层：同位点画布整层隐藏，只显示图片本身，
   避免拿原始人物的点图错位盖到用户图上。 */
.home-topbar .banner-dots--off {
  visibility: hidden;
}

.banner-caption {
  pointer-events: none;
}
/* ---------- 展开态 hero ---------- */
/* 展开高度约 272px 承载完整文案列与左下频谱，滚动折叠时仍回到全局迷你条高度。 */
.banner.classic-banner {
  height: 272px;
}
.main.compact .banner.classic-banner {
  height: var(--banner-compact-height);
}
@container (max-width: 700px) {
  .banner.classic-banner {
    height: 238px;
  }
}
/* 迷你条里的人物裁切单独对准眼睛带：原图眼睛带在纵向 35%–42%、中心约 38.5%，
   58px 通栏 cover 裁切下横向 50%、纵向取 36% 时眼睛正落在条的中线一带；
   展开态的 62% 36% 不动，同一张整图在两种高度下共用这一套裁切口径。 */
.main.compact .classic-banner .banner-landscape {
  object-position: var(--banner-art-pos-compact, 50% 36%);
}
/* 波普插画全幅铺满：左半自带深蓝留白承载文案列，右侧人物与贴纸完整透出，色彩由插画承担。
   裁切对齐参照 hero：人物右置、脸落在上三分之一（纵向 36%），横向略偏右让人物区更靠右。 */
.classic-banner .banner-landscape {
  width: 100%;
  mask-image: none;
  object-position: var(--banner-art-pos, 62% 36%);
  opacity: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .classic-banner:not(.banner-calm) .banner-character-enter-active,
  .classic-banner:not(.banner-calm) .banner-character-leave-active {
    transition: opacity 180ms ease;
  }
  .classic-banner:not(.banner-calm) .banner-character-enter-from,
  .classic-banner:not(.banner-calm) .banner-character-leave-to {
    opacity: 0;
  }
}
/* 罩面对齐参照 hero 的 shade：左侧深蓝 55% 起、34% 处收至 18%、55% 后全透；
   底部再叠一道渐隐与页面衔接。 */
.classic-banner .banner-bg::after {
  background:
    linear-gradient(
      90deg,
      rgb(9 22 54 / 55%),
      rgb(9 22 54 / 18%) 34%,
      transparent 55%
    ),
    linear-gradient(0deg, rgb(10 8 18 / 42%), transparent 34%);
}
/* 窄窗时裁切窗口右偏：人物保持完整入框，文字仍落在左侧平整的深蓝留白上。 */
@container (max-width: 700px) {
  .classic-banner .banner-landscape {
    object-position: var(--banner-art-pos-narrow, 88% 36%);
  }
}
/* 文案列加宽到左半区，底部留出左下频谱条带的高度，整列垂直居中。 */
.classic-banner .banner-content {
  width: min(54%, 500px);
  padding-bottom: 38px;
}
@container (max-width: 700px) {
  .classic-banner .banner-content {
    width: 62%;
  }
}
/* kicker 对齐参照 hero：11px 大写跟踪小字、字距 .18em、白 55%，前导横线保留全局样式。 */
.classic-banner .banner-kicker {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.18em;
  color: rgb(255 255 255 / 55%);
  text-transform: uppercase;
}
/* 大标题对齐参照 hero：约 40px 无衬线 800 粗的歌单名。参照里拉丁部分是斜体，中文歌单名
   用伪斜体会糊字形，这里保持正体，只借它的字重与字号气质。 */
.classic-banner .banner-content h2 {
  margin: 12px 0 0;
  font-family: inherit;
  font-style: normal;
  font-size: clamp(34px, 4.6cqw, 44px);
  font-weight: 800;
  line-height: 1.15;
  letter-spacing: 0.01em;
}
/* 摘要行对齐参照 hero 的 meta：14px、白 75%，与大标题拉开约 10px。 */
.banner-meta-line {
  max-width: 100%;
  margin: 10px 0 0;
  overflow: hidden;
  font-size: 14px;
  font-weight: 550;
  line-height: 1.5;
  color: rgb(244 242 250 / 75%);
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 主操作一行对齐参照 hero：白色播放胶囊在前，描边玻璃查看胶囊在后，高约 40px、
   间距 12px，与上方摘要拉开约 22px（参照 54px 高按钮按横幅高度比例折算）。 */
.classic-banner .banner-actions {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 22px;
}
.classic-banner .banner-actions .banner-play {
  margin-top: 0;
  padding: 0 24px;
  font-size: 14px;
}
/* 查看歌单走描边玻璃胶囊：8% 白底、28% 白边加背景模糊，对齐参照 ghost 按钮。 */
.classic-banner .banner-open {
  background: rgb(255 255 255 / 8%);
  color: #fff;
  border-color: rgb(255 255 255 / 28%);
  backdrop-filter: blur(8px);
}
.liquid-win .classic-banner .banner-open {
  background: rgb(255 255 255 / 16%);
  color: #fff;
  box-shadow: inset 0 1px 1px rgb(255 255 255 / 35%);
}
/* 频谱条带与文案列同侧落在左下，左缘与文案列对齐同一 inset。 */
.classic-banner .banner-caption {
  right: auto;
  left: var(--banner-inset);
  bottom: 16px;
  align-items: flex-start;
}
.classic-banner .banner-spectrum {
  width: clamp(128px, 15cqw, 176px);
  height: 28px;
}
@font-face {
  font-family: 'Mirai Stamp';
  src: url('/fonts/ma-shan-zheng.woff2') format('woff2');
  font-display: swap;
}
/* 将完整海报分成同一坐标系的透明头部和矩形画面。压缩态沿用既有迷你条。 */
.banner.magazine-banner {
  --lift: clamp(48px, min(6.3cqw, 9vh), 86px);
  --banner-inset: clamp(15px, 3.1cqw, 54px);
  --poster-height: clamp(200px, min(30.5cqw, 43vh), 460px);
  height: var(--poster-height);
  margin: 0;
  background: transparent;
  box-shadow: none;
  border: 0;
  border-radius: 0;
}
/* 宽窗按海报高度限制人物尺寸，底图、点阵和破框层同宽同锚点。 */
.main:not(.compact)
  .magazine-banner[data-cutout]
  :is(.banner-bg, .banner-cutout) {
  left: auto;
  width: min(100%, var(--poster-height) * 2.91);
  mask-image: linear-gradient(90deg, transparent, #000 28%);
}
.main:not(.compact) .magazine-banner[data-cutout]::before {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(115deg, #0c3287, #0d3c8c 45%, #123564);
}
.magazine-banner[data-cutout]::before,
.magazine-banner .banner-bg,
.liquid-win .magazine-banner::after {
  clip-path: inset(var(--lift) 0 0 round clamp(14px, 1.65cqw, 26px));
}
.magazine-banner .banner-bg::after {
  background: linear-gradient(
    100deg,
    #00187a6b,
    #0922b22a 35%,
    transparent 57%
  );
}
.magazine-banner .banner-landscape,
.banner-cutout {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: var(--banner-art-pos);
  mask-image: none;
  pointer-events: none;
}
.magazine-banner:not([data-cutout]) .banner-bg::after {
  background: linear-gradient(90deg, #0a1026d9, transparent 75%);
}
.banner-cutout {
  clip-path: inset(0 0 calc(100% - var(--lift) - 1px) 0);
}
.issue-greeting {
  position: absolute;
  inset: 0 auto auto 0.4%;
  height: var(--lift);
  display: flex;
  align-items: baseline;
  gap: clamp(10px, 1.65cqw, 22px);
  padding-top: clamp(2px, 1cqw, 16px);
  white-space: nowrap;
  font-size: clamp(13px, 1.26cqw, 17px);
  color: rgb(255 255 255 / 82%);
}
.issue-greeting strong {
  font-size: clamp(24px, min(3.2cqw, 4.8vh), 42px);
  line-height: 1.3;
  color: white;
  font-weight: 850;
}
.magazine-banner .banner-content {
  top: var(--lift);
  width: min(45%, 63vh, 670px);
  padding: clamp(11px, min(1.44cqw, 2vh), 22px) 0;
  justify-content: space-between;
}
.issue-meta {
  display: flex;
  gap: 1.25em;
  align-items: center;
  font-size: clamp(11px, 1.21cqw, 17px);
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1.3;
}
.magazine-banner h2 {
  width: 100%;
  padding: 0;
  margin: 0;
  position: relative;
  min-height: 0;
  overflow: visible;
  font-style: normal;
  color: #fffaf1;
}
.magazine-banner h2 svg {
  display: block;
  width: 100%;
  height: auto;
  max-height: 100%;
}
.issue-sign {
  position: absolute;
  right: -1%;
  bottom: -10%;
  font:
    400 clamp(22px, 3.43cqw, 48px)/1 'Mirai Stamp',
    cursive;
  color: var(--pop-yellow);
  transform: rotate(-14deg) skewX(-23deg) scaleX(1.32);
  transform-origin: right;
  letter-spacing: 0.035em;
  -webkit-text-stroke: 0.03em;
  text-shadow: 0 1px 1px #0003;
}
.issue-sign::after {
  content: '';
  position: absolute;
  bottom: -3%;
  left: 5%;
  width: 98%;
  height: 0.07em;
  border-radius: 70%;
  background: currentColor;
  transform: rotate(-4deg);
}
.magazine-banner .banner-actions,
.magazine-banner .banner-actions .banner-play,
.issue-play,
.magazine-banner .banner-open {
  display: flex;
  align-items: center;
  gap: clamp(8px, 1cqw, 16px);
}
.magazine-banner .banner-actions .banner-play,
.magazine-banner .banner-open {
  margin: 0;
  padding: 0;
  color: #fff;
  background: transparent;
  box-shadow: none;
  border: none;
  font-size: clamp(13px, 1.32cqw, 18px);
  font-weight: 700;
  min-height: 32px;
}
.issue-play {
  justify-content: center;
  background: #fffaf1;
  color: #19191b;
  width: clamp(30px, 3cqw, 42px);
  aspect-ratio: 1;
  border-radius: 50%;
}
.issue-play svg {
  width: 58%;
  height: 58%;
}
.magazine-banner .banner-open {
  justify-content: center;
  width: clamp(32px, 3.36cqw, 46px);
  aspect-ratio: 1;
  border-radius: 50%;
}
.magazine-banner .banner-open :deep(svg) {
  width: 65%;
  height: 65%;
  stroke-width: 3;
}
.magazine-banner .banner-play:disabled {
  cursor: default;
  opacity: 0.64;
}
.magazine-banner .banner-open:hover {
  background: #ffffff20;
}
.magazine-banner .banner-open:focus-visible,
.banner-mini-caption:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.magazine-banner .banner-spectrum {
  width: clamp(50px, 8.5cqw, 160px);
  height: clamp(24px, 3cqw, 46px);
}
.main.compact .banner.magazine-banner {
  height: var(--banner-compact-height);
  border-radius: 16px;
  --lift: 0px;
}
.main.compact .issue-greeting,
.main.compact .banner-cutout {
  display: none;
}
.main.compact .magazine-banner .banner-landscape {
  object-position: var(--banner-art-pos-compact);
}
@container (max-width:700px) {
  .magazine-banner .banner-landscape,
  .banner-cutout {
    object-position: var(--banner-art-pos-narrow);
  }
  .magazine-banner .banner-content {
    width: 46%;
  }
  .issue-greeting span {
    font-size: 11px;
  }
  .magazine-banner .banner-bg::after {
    background: linear-gradient(
      90deg,
      #0c2057e8,
      #0b1c5670 44%,
      transparent 68%
    );
  }
}
@container (max-width:510px) {
  .issue-greeting span {
    display: none;
  }
  .magazine-banner .banner-spectrum {
    position: absolute;
    bottom: 8px;
    left: 0;
    height: 15px;
  }
  .magazine-banner .banner-content {
    padding-bottom: 26px;
  }
  .issue-meta {
    gap: 0.5em;
  }
  .issue-sign {
    font-size: clamp(16px, 4.6cqw, 22px);
  }
  .magazine-banner .banner-content {
    width: 42%;
  }
  .magazine-banner .banner-actions {
    gap: 3px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .home-topbar:not(.banner-calm)
    :is(.banner-character-enter-active, .banner-character-leave-active) {
    transition: opacity 180ms ease;
  }
  .home-topbar :is(.banner-character-enter-from, .banner-character-leave-to) {
    opacity: 0;
  }
  .home-topbar:not(.banner-calm) .banner-open {
    transition: background-color 150ms ease;
  }
}
</style>
