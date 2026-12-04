<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { useMediaQuery, useResizeObserver } from '@vueuse/core'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { usePlayer } from '@/composables/usePlayer'
import type { CatalogTrack, MusicPlatform, PublicPlaylistSummary } from '@/api'
import {
  catalogKey,
  defaultCover,
  platformNames,
} from '@/services/player/catalog'
import { loadDiscoveryPlaylist } from '@/pages/index/public-playlists'
import { notify } from '@/services/notification'

const props = withDefaults(
  defineProps<{
    platform: MusicPlatform
    playlists: PublicPlaylistSummary[]
    loading: boolean
    failed: boolean
    heading?: string
    feedLabel?: string
    sourceLabel?: string
    featured?: boolean
  }>(),
  { heading: '发现歌单', feedLabel: '热门歌单' }
)
type PlaylistRef = { platform: MusicPlatform; id: string }
const emit = defineEmits<{ retry: []; playPublic: [songs: CatalogTrack[]] }>()
const { state, controller } = usePlayer()
const router = useRouter()
const root = useTemplateRef<HTMLElement>('root')
const rail = useTemplateRef<HTMLElement>('rail')
const actions = reactive({
  // 等待整单的快捷播放按钮。
  pending: '',
  // 返回首页时恢复歌单卡或更多入口的焦点。
  opened: '',
})
const railState = reactive({
  // 横滑轨道当前能否继续向左/向右滚动，驱动箭头的禁用态。
  canPrev: false,
  canNext: false,
})
let playbackRequest: AbortController | undefined
const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
const animated = computed(() => state.settings.motion && !reducedMotion.value)

// 首页只显示所属平台的真实预览，点击后用同一平台和 ID 打开完整歌单。
const cards = computed(() =>
  props.playlists.map(list => ({
    key: catalogKey({ platform: props.platform, id: list.id }),
    name: list.title,
    subtitle:
      platformNames[props.platform] +
      (list.trackCount != null ? ' · ' + list.trackCount + ' 首' : ''),
    label: '查看《' + list.title + '》 · ' + platformNames[props.platform],
    cover: list.coverUrl || defaultCover,
    playlist: { platform: props.platform, id: list.id },
  }))
)

// 点击封面读取同一平台的完整歌单，返回首页时恢复该卡片的键盘焦点。
function openPlaylist(playlist: PlaylistRef): void {
  cancelPlay()
  actions.opened = catalogKey(playlist)
  const path = router.resolve({
    name: 'discovery',
    params: { platform: playlist.platform, id: playlist.id },
  }).fullPath
  controller()?.navigate('discovery', undefined, false, path)
}

// 从更多入口进入音乐库歌单，保留播放器的前进与后退记录。
function openLibraryPlaylists(): void {
  cancelPlay()
  actions.opened = 'more-playlists'
  controller()?.navigate('playlists')
}

// 切换目标或离开卡片页后，旧请求不能覆盖现有队列。
function cancelPlay(): void {
  playbackRequest?.abort()
  playbackRequest = undefined
  actions.pending = ''
}
onBeforeUnmount(cancelPlay)
onDeactivated(cancelPlay)
watch([() => state.queue, () => state.idx, () => props.platform], cancelPlay, {
  flush: 'sync',
})
onActivated(async () => {
  await nextTick()
  updateRailState()
  if (!actions.opened) return
  root.value
    ?.querySelector<HTMLElement>(
      '[data-card-key="' + CSS.escape(actions.opened) + '"]'
    )
    ?.focus({ preventScroll: true })
  actions.opened = ''
})

// 快捷播放取完分页后只将实际可播放的曲目入队，失败时保留原队列。
async function playFull(playlist: PlaylistRef): Promise<void> {
  cancelPlay()
  const request = new AbortController()
  playbackRequest = request
  actions.pending = catalogKey(playlist)
  try {
    const full = await loadDiscoveryPlaylist(
      playlist.platform,
      playlist.id,
      request.signal
    )
    if (request.signal.aborted) return
    const songs = full.tracks.filter(
      track => track.metadataUnavailable !== true
    )
    if (songs.length) emit('playPublic', songs)
    else notify('歌单里没有可播放的曲目。')
  } catch (error) {
    if (!request.signal.aborted)
      notify(
        error instanceof Error ? error.message : '无法读取整份歌单，请重试。',
        'error'
      )
  } finally {
    if (playbackRequest === request) cancelPlay()
  }
}
// 读取轨道滚动位置，更新左右箭头的可用状态。
function updateRailState(): void {
  const element = rail.value
  if (!element) {
    railState.canPrev = false
    railState.canNext = false
    return
  }
  railState.canPrev = element.scrollLeft > 4
  railState.canNext =
    element.scrollLeft + element.clientWidth < element.scrollWidth - 4
}
useResizeObserver(rail, updateRailState)

// 卡片数量或轨道尺寸变化后重新量测可滚动范围。
watch(
  [rail, () => cards.value.length],
  async () => {
    await nextTick()
    updateRailState()
  },
  { flush: 'post' }
)

// 箭头按一屏宽度横滑轨道，到达两端后保持禁用态，不改变已有焦点。
function turnPage(direction: number): void {
  const element = rail.value
  if (!element || !(direction < 0 ? railState.canPrev : railState.canNext))
    return
  element.scrollBy({
    left: direction * element.clientWidth * 0.85,
    behavior: animated.value ? 'smooth' : 'auto',
  })
}
</script>

<template>
  <!-- 首页发现歌单：进入音乐库查看更多，也可横滑当前平台的歌单。 -->
  <section
    ref="root"
    :class="{ 'recommend-section-featured': featured }"
    aria-labelledby="home-recommend-title"
  >
    <div
      class="feat-head relative z-[1] m-[22px_2px_12px] flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
    >
      <div class="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h5 id="home-recommend-title">{{ heading }}</h5>
        <span
          v-if="sourceLabel && cards.length"
          class="text-xs font-medium text-white/60"
          >{{ sourceLabel }}</span
        >
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <!-- 更多歌单沿用公共次操作按钮，直接打开音乐库歌单页。 -->
        <BaseButton
          class="recommend-link"
          data-card-key="more-playlists"
          @click="openLibraryPlaylists"
          >更多歌单</BaseButton
        >
        <!-- 当前平台有失败来源时提供重试，已成功的卡片留在原位。 -->
        <BaseButton
          v-if="failed"
          class="recommend-link"
          :loading="loading"
          @click="emit('retry')"
          >重试{{ feedLabel }}</BaseButton
        >
        <!-- 推荐横滑按钮：边界状态保持可见，使用原有左右箭头。 -->
        <BaseButton
          v-for="direction in cards.length > 1 ? [-1, 1] : []"
          :key="direction"
          class="recommend-arrow grid size-8 shrink-0 place-items-center rounded-full border border-white/10 bg-white/[.07] text-white aria-disabled:cursor-default aria-disabled:opacity-35"
          :class="{ 'recommend-arrow-motion': animated }"
          :aria-label="direction === -1 ? '上一页推荐' : '下一页推荐'"
          :aria-disabled="
            direction === -1 ? !railState.canPrev : !railState.canNext
          "
          aria-controls="home-recommend-albums"
          @click="turnPage(direction)"
        >
          <svg
            class="size-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path
              :d="
                direction === -1
                  ? 'M14.5 5.5L8 12l6.5 6.5'
                  : 'M9.5 5.5L16 12l-6.5 6.5'
              "
            />
          </svg>
        </BaseButton>
      </div>
    </div>
    <div id="home-recommend-albums">
      <Transition
        name="discovery-platform"
        mode="out-in"
        :css="animated"
      >
        <div :key="platform">
          <!-- 推荐卡片横滑轨道：全部卡片同排排布，箭头按屏横滑，卡片吸附停靠。 -->
          <div
            v-if="cards.length"
            ref="rail"
            class="album-rail"
            :class="{ 'featured-rail': featured, 'rail-motion': animated }"
            :data-netease-recommended-rail="featured || undefined"
            @scroll="updateRailState"
          >
            <div
              v-for="card in cards"
              :key="card.key"
              class="discover-card relative min-w-0"
            >
              <BaseButton
                class="feat relative w-full min-w-0 rounded-[18px] border border-transparent bg-transparent p-[10px_10px_12px] text-left text-inherit"
                :data-card-key="card.key"
                :title="card.label"
                :aria-label="card.label"
                @click="openPlaylist(card.playlist)"
              >
                <CoverThumbnail
                  :size="160"
                  loading="lazy"
                  :src="card.cover"
                  alt=""
                />
                <b>{{ card.name }}</b>
                <span class="block truncate">{{ card.subtitle }}</span>
              </BaseButton>
              <BaseButton
                class="discover-play"
                :class="{ 'has-motion': animated }"
                :loading="actions.pending === card.key"
                :aria-label="'播放完整歌单《' + card.name + '》'"
                :title="'播放完整歌单《' + card.name + '》'"
                @click="playFull(card.playlist)"
              >
                <svg
                  v-if="actions.pending !== card.key"
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path d="M8 5.5v13l11-6.5z" />
                </svg>
              </BaseButton>
            </div>
          </div>
          <div
            v-else-if="loading"
            role="status"
            class="grid min-h-40 place-content-center text-sm text-white/70"
          >
            正在加载{{ feedLabel }}…
          </div>
          <!-- 推荐空态：保留搜索和分享导入入口。 -->
          <div
            v-else
            class="grid min-h-40 place-content-center justify-items-center gap-2 rounded-[18px] border border-white/10 bg-white/[.035] py-5"
          >
            <EmptyState
              icon="playlist"
              aria-hidden="true"
            />
            <p class="m-0 text-[13px] text-white/70">
              {{ failed ? '暂时无法获取' : '暂无' }}{{ feedLabel }}
            </p>
            <div class="flex flex-wrap justify-center gap-2">
              <BaseButton
                class="recommend-link"
                @click="controller()?.navigate('search')"
                >搜索歌曲</BaseButton
              >
              <BaseButton
                class="recommend-link"
                @click="controller()?.navigate('connect')"
                >导入歌单</BaseButton
              >
            </div>
          </div>
        </div>
      </Transition>
    </div>
  </section>
</template>

<style scoped>
.discover-play {
  position: absolute;
  right: 17px;
  bottom: 61px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  border: 1px solid #ffffffa6;
  color: #1b1c22;
  background: #fffffff2;
  box-shadow: 0 3px 12px #0006;
}
.liquid-win .discover-play {
  background: linear-gradient(150deg, white, #e4e8efe8);
  box-shadow:
    inset 0 1px white,
    0 3px 12px #0007;
}
@media (hover: hover) {
  .discover-card:not(:hover):not(:focus-within)
    .discover-play:not([aria-busy='true']) {
    opacity: 0;
    pointer-events: none;
    transform: translateY(3px);
  }
  .discover-play.has-motion {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
}
.recommend-arrow-motion {
  transition:
    background-color 150ms ease,
    border-color 150ms ease,
    opacity 150ms ease;
}

.recommend-arrow:not([aria-disabled='true']):hover,
.recommend-link:hover {
  background-color: rgb(255 255 255 / 13%);
}

button:focus-visible {
  outline: 2px solid rgb(255 255 255 / 70%);
  outline-offset: 2px;
}

.recommend-link {
  padding: 5px 11px;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: 999px;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}
.discovery-platform-enter-active,
.discovery-platform-leave-active {
  transition: opacity 160ms ease;
}
.discovery-platform-enter-from,
.discovery-platform-leave-to {
  opacity: 0;
}
.discovery-platform-leave-active {
  pointer-events: none;
}

/* 卡片标题固定两行高：长短标题都截断对齐，整排卡片底边齐平。 */
.album-rail .feat b {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  white-space: normal;
  line-height: 1.4;
  min-height: calc(13px * 1.4 * 2);
}
/* hover 时卡片上浮、封面轻放大，只动 transform/opacity 并受动效设置约束。 */
.album-rail:not(.featured-rail).rail-motion .feat {
  transition:
    transform 220ms ease,
    background-color 220ms ease,
    border-color 220ms ease;
}
.album-rail:not(.featured-rail).rail-motion .feat img {
  transition: transform 220ms ease;
}
.album-rail:not(.featured-rail).rail-motion .feat:hover,
.album-rail:not(.featured-rail).rail-motion .feat:focus-visible {
  transform: translateY(-2px);
}
.album-rail:not(.featured-rail).rail-motion .feat:hover img,
.album-rail:not(.featured-rail).rail-motion .feat:focus-visible img {
  transform: scale(1.04);
}

/* 横滑轨道：卡片定宽同排，隐藏滚动条并以卡片为单位吸附。 */
.album-rail {
  display: flex;
  gap: 14px;
  overflow-x: auto;
  padding: 4px 2px 8px;
  scroll-snap-type: x proximity;
  scrollbar-width: none;
}
.album-rail::-webkit-scrollbar {
  display: none;
}
.album-rail .discover-card {
  flex: 0 0 clamp(132px, 15.5cqw, 168px);
  scroll-snap-align: start;
}

.recommend-section-featured {
  container-type: inline-size;
}
.recommend-section-featured .feat-head {
  margin: 4px 1px 12px;
}
.recommend-section-featured .feat-head h5 {
  font-size: clamp(16px, 2.5cqi, 19px);
  letter-spacing: 0;
}
.recommend-section-featured .feat-head span {
  letter-spacing: 0;
  opacity: 1;
}
.liquid-win .recommend-section-featured .recommend-arrow {
  border-color: rgb(255 255 255 / 24%);
  background-image: linear-gradient(
    155deg,
    rgb(255 255 255 / 14%),
    transparent
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 20%);
}
.featured-rail {
  gap: clamp(8px, 1.6cqi, 14px);
  overscroll-behavior-x: contain;
  scroll-padding-inline: 2px;
}
/* 封面沿横轴保持统一尺寸，窄窗可露出下一张供继续滑动。 */
.featured-rail .discover-card {
  flex-basis: clamp(152px, 22cqi, 216px);
  container-type: inline-size;
  border: 1px solid rgb(255 255 255 / 11%);
  border-radius: 16px;
  background: linear-gradient(
    165deg,
    rgb(255 255 255 / 6%),
    rgb(255 255 255 / 2%)
  );
}
.liquid-win .featured-rail .discover-card {
  border-color: rgb(255 255 255 / 23%);
  background: linear-gradient(
    150deg,
    rgb(255 255 255 / 13%),
    rgb(255 255 255 / 3%)
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 15%);
}
.featured-rail .feat {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  min-height: 100%;
  padding: 8px 8px 11px;
  border: 0;
  border-radius: 15px;
  background: transparent;
  box-shadow: none;
}
.featured-rail.rail-motion .feat {
  transition: background-color 160ms ease;
}
.featured-rail .feat:hover,
.featured-rail .feat:focus-visible {
  background: rgb(255 255 255 / 6%);
}
.featured-rail .feat:focus-visible {
  outline-offset: -2px;
}
.featured-rail .feat img {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  margin: 0 0 9px;
  border-radius: 10px;
  object-fit: cover;
}
.featured-rail .feat b {
  margin: 0;
  color: rgb(255 255 255 / 95%);
  font-size: 13px;
}
.featured-rail .feat span {
  margin-top: 4px;
  color: rgb(255 255 255 / 65%);
  font-size: 11px;
  opacity: 1;
}
.featured-rail .discover-play {
  top: calc(100cqi - 52px);
  right: 15px;
  bottom: auto;
  border-color: rgb(255 255 255 / 45%);
  background: rgb(12 16 24 / 78%);
  color: white;
  opacity: 1;
  pointer-events: auto;
  transform: none;
}
.liquid-win .featured-rail .discover-play {
  background: linear-gradient(155deg, rgb(12 16 24 / 66%), rgb(12 16 24 / 90%));
}
.featured-rail .discover-play:is(:hover, :focus-visible) {
  background: white;
  color: #17171e;
}
@media (hover: hover) {
  .featured-rail
    .discover-card:not(:hover):not(:focus-within)
    .discover-play:not([aria-busy='true']) {
    opacity: 1;
    pointer-events: auto;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .recommend-arrow-motion {
    transition: none;
  }
  .album-rail {
    scroll-behavior: auto;
  }
  .album-rail .feat,
  .album-rail .feat img {
    transition: none;
  }
  .album-rail .feat:hover,
  .album-rail .feat:focus-visible,
  .album-rail .feat:hover img,
  .album-rail .feat:focus-visible img {
    transform: none;
  }
}
</style>
