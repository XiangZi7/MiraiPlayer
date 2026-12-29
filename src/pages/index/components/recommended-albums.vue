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
import { canRequestCatalogPlayback } from '@/services/player/library'
import { loadDiscoveryPlaylist } from '@/pages/index/public-playlists'
import { notify } from '@/services/notification'

import PrivateFmCard from '@/pages/index/components/private-fm-card.vue'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { playbackAccount } from '@/services/player/playback-session'

const props = defineProps<{
  platform?: MusicPlatform
  playlists: PublicPlaylistSummary[]
  loading: boolean
  failed: boolean
  feedLabel: string
}>()
useCatalogCapabilities('accountRecommendations')
const canPlayPrivateFm = computed(
  () =>
    state.settings.interfaceTheme === 'magazine' &&
    !!playbackAccount.value &&
    accountRecommendationModes.value.includes('private-fm')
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
const cards = computed(() => {
  const platform = props.platform
  if (!platform) return []
  // 平台可能在同一批中重复推送同一歌单，保留它首次出现的位置与信息。
  const seen = new Set<string>()
  return props.playlists
    .filter(list => {
      if (seen.has(list.id)) return false
      seen.add(list.id)
      return true
    })
    .map(list => ({
      key: catalogKey({ platform, id: list.id }),
      name: list.title,
      label:
        '查看《' +
        list.title +
        '》 · ' +
        platformNames[platform] +
        (list.trackCount != null ? ' · ' + list.trackCount + ' 首' : ''),
      cover: list.coverUrl || defaultCover,
      playlist: { platform, id: list.id },
    }))
})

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

// 快捷播放与歌单页共用取源条件，失败时保留原队列。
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
    const songs = full.tracks.filter(canRequestCatalogPlayback)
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
  [rail, canPlayPrivateFm, () => cards.value.length],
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
    class="recommend-section-featured"
    aria-labelledby="home-recommend-title"
  >
    <div class="deck-heading">
      <h5 id="home-recommend-title">
        {{
          platform === 'netease' && feedLabel === '热门歌单' && cards.length
            ? '网易云热门精选'
            : '推荐歌单'
        }}
      </h5>
      <BaseButton
        icon="chevron-right"
        class="deck-more"
        data-card-key="more-playlists"
        aria-label="更多歌单"
        title="更多歌单"
        @click="openLibraryPlaylists"
      />
      <div class="ml-auto flex items-center gap-1">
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
          v-for="direction in railState.canPrev || railState.canNext
            ? [-1, 1]
            : []"
          :key="direction"
          class="recommend-arrow grid size-7 shrink-0 place-items-center rounded-full text-white aria-disabled:cursor-default aria-disabled:opacity-35"
          :class="{ 'recommend-arrow-motion': animated }"
          :aria-label="direction === -1 ? '上一页推荐' : '下一页推荐'"
          :aria-disabled="
            direction === -1 ? !railState.canPrev : !railState.canNext
          "
          :icon="direction === -1 ? 'chevron-left' : 'chevron-right'"
          aria-controls="home-recommend-albums"
          @click="turnPage(direction)"
        >
        </BaseButton>
      </div>
    </div>
    <div id="home-recommend-albums">
      <Transition
        name="discovery-platform"
        mode="out-in"
        :css="animated"
      >
        <!-- 授权变化时重新对齐首张，防止横滑吸附把新加入的私人 FM 滚到屏幕外。 -->
        <div :key="[platform, canPlayPrivateFm].join(':')">
          <!-- 推荐卡片横滑轨道：全部卡片同排排布，箭头按屏横滑，卡片吸附停靠。 -->
          <div
            v-if="cards.length || canPlayPrivateFm"
            ref="rail"
            class="album-rail featured-rail"
            :class="{ 'rail-motion': animated }"
            :data-netease-recommended-rail="platform === 'netease' || undefined"
            @scroll="updateRailState"
          >
            <PrivateFmCard v-if="canPlayPrivateFm" />
            <div
              v-for="card in cards"
              :key="card.key"
              class="discover-card relative min-w-0"
            >
              <BaseButton
                class="album-cover"
                :data-card-key="card.key"
                :title="card.label"
                :aria-label="card.label"
                @click="openPlaylist(card.playlist)"
              >
                <CoverThumbnail
                  :size="320"
                  loading="lazy"
                  :src="card.cover"
                  alt=""
                />
                <b>{{ card.name }}</b>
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
.album-rail {
  --album-gap: clamp(10px, 1.16cqw, 20px);
  display: flex;
  gap: var(--album-gap);
  overflow-x: auto;
  overscroll-behavior-x: contain;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
}
.discover-card {
  flex: 0 0 calc((100% - 2 * var(--album-gap)) / 3);
  container-type: inline-size;
  scroll-snap-align: start;
}
.album-rail :deep(.album-cover) {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  text-align: left;
  width: 100%;
  color: white;
  border-radius: 12px;
  background: transparent;
  padding: 0;
}
.album-rail :deep(.album-cover img) {
  display: block;
  width: 100%;
  aspect-ratio: 1;
  height: auto;
  border-radius: clamp(8px, 6cqi, 16px);
  object-fit: cover;
}
.album-rail :deep(.album-cover b) {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  margin-top: clamp(6px, 4cqi, 12px);
  font-weight: 500;
  font-size: var(--item-title);
  line-height: 1.4;
  padding-inline: 2px;
}
.album-rail :deep(.album-cover:focus-visible) {
  outline: 2px solid white;
  outline-offset: -2px;
}
.rail-motion :deep(.album-cover img) {
  transition: filter 160ms ease;
}
.album-rail :deep(.album-cover:hover img) {
  filter: brightness(1.1);
}
.featured-rail .discover-play {
  top: calc(100cqi - 46px);
  right: 10px;
  bottom: auto;
}
/* 经典版独占一行，保留小封面横向浏览。 */
@container (min-width: 760px) {
  .classic-recommendations .discover-card {
    flex-basis: calc((100% - 4 * var(--album-gap)) / 5);
  }
}
@container (min-width: 1020px) {
  .classic-recommendations .discover-card {
    flex-basis: calc((100% - 5 * var(--album-gap)) / 6);
  }
}
/* 大窗口增加一列，让封面与右侧四行曲目的高度接近。 */
@container (min-width: 1190px) {
  .discover-card {
    flex-basis: calc((100% - 3 * var(--album-gap)) / 4);
  }
}
@container (max-width:460px) {
  .discover-card {
    flex-basis: calc((100% - var(--album-gap)) / 2);
  }
}
</style>
