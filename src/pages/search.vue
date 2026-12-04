<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import PlayerSearchBox from '@/components/player/PlayerSearchBox.vue'
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { musicPlatforms, type MvSummary } from '@/api'
import type {
  CatalogSearchKind,
  CollectionSearchItem,
} from '@/api/search-discovery'
import TrackList from '@/components/player/TrackList.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import TrackTableHeader from '@/components/player/TrackTableHeader.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import {
  searchPageSize,
  useCatalogSearch,
} from '@/composables/useCatalogSearch'
import { onlineTrackPlatforms } from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import {
  catalogKey,
  defaultCover,
  platformNames,
  toSourceTrack,
} from '@/services/player/catalog'
import { usePlayerStore } from '@/stores/player'
import { firstTrackIndices } from '@/services/player/library'
import { formatTime } from '@/utils/format'

const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const linkedSource = computed(() => {
  if (route.meta.playerPage !== 'search') return undefined
  const requested = musicPlatforms.find(
    source => source === route.query.platform
  )
  return requested && onlineTrackPlatforms.value.includes(requested)
    ? requested
    : undefined
})
// 服务确认曲库可用后打开歌曲类别，跨平台进入时清除上一个曲库的查词。
watch(
  linkedSource,
  source => {
    if (!source) return
    if (state.searchPlatform !== source) state.query = ''
    state.searchPlatform = source
    state.searchKind = 'tracks'
  },
  { immediate: true, flush: 'sync' }
)
const {
  query,
  platform,
  pageNum,
  result,
  loading,
  failed,
  retry,
  kind,
  activeKind,
  supportedKinds,
} = useCatalogSearch(state)
const sources = computed(() => [
  ...onlineTrackPlatforms.value,
  'local' as const,
])
const sourceNames = {
  ...platformNames,
  local: '本地曲库',
  qq: 'QQ 音乐 · 试听',
  bilibili: 'B 站音频 · 编号/链接',
  migu: '咪咕音乐 · 公开曲目',
  soda: '汽水音乐 · 编号/链接',
}
const sourceButtons = useTemplateRef<HTMLElement>('sourceButtons')
// 后端移除已聚焦的平台时，把焦点交给当前有效曲库。
watch(sources, async options => {
  const focused = document.activeElement
  const previous =
    focused instanceof HTMLElement && focused.dataset.searchSource
  if (
    !previous ||
    !sourceButtons.value?.contains(focused) ||
    options.some(source => source === previous)
  )
    return
  await nextTick()
  if (document.activeElement !== document.body) return
  const next = sourceButtons.value?.querySelector<HTMLElement>(
    '[aria-pressed="true"]'
  )
  if (next?.getClientRects().length) next.focus({ preventScroll: true })
})
const kindLabels: Record<CatalogSearchKind, string> = {
  tracks: '歌曲',
  playlists: '歌单',
  artists: '歌手',
  albums: '专辑',
  mvs: 'MV',
}
const kinds = computed(() =>
  supportedKinds.value.map(value => ({ label: kindLabels[value], value }))
)
const resultLabel = computed(() => kindLabels[activeKind.value])
const emptyInputLabel = computed(() =>
  platform.value === 'bilibili'
    ? '输入 B 站音频编号，例如 au13598，或粘贴音频页链接。'
    : platform.value === 'soda'
      ? '输入汽水音乐歌曲编号，或粘贴公开歌曲详情页链接。'
      : platform.value === 'local'
        ? '输入关键词搜索本地曲库'
        : '输入关键词搜索' + platformNames[platform.value]
)
const searchInputLabel = computed(() => {
  if (platform.value === 'bilibili') return '搜索 B 站音频编号或链接'
  if (platform.value === 'soda') return '搜索汽水音乐歌曲编号或链接'
  if (activeKind.value === 'tracks') return '搜索歌曲、歌手'
  if (activeKind.value === 'mvs') return '搜索 MV、歌手'
  return `搜索${resultLabel.value}`
})
const songPage = computed(() =>
  result.value && 'tracks' in result.value ? result.value : null
)
const playlistPage = computed(() =>
  result.value && 'playlists' in result.value ? result.value : null
)
const mvPage = computed(() =>
  result.value && 'videos' in result.value ? result.value : null
)
const collectionPage = computed(() =>
  result.value && 'items' in result.value ? result.value : null
)
const hasMore = computed(
  () =>
    songPage.value?.hasMore ||
    mvPage.value?.hasMore ||
    collectionPage.value?.hasMore ||
    false
)
const units = {
  tracks: '首',
  playlists: '个歌单',
  artists: '位歌手',
  albums: '张专辑',
  mvs: '个 MV',
} as const
const unit = computed(() => units[activeKind.value])
const emptyMessage = computed(
  () =>
    `没有找到匹配的${activeKind.value === 'mvs' ? ' ' : ''}${resultLabel.value}`
)
const onlineRows = computed(() =>
  (songPage.value?.tracks || []).map(toSourceTrack)
)
const activeCatalog = computed(() => tracks[state.idx]?.catalog)
// 一次遍历取得匹配的本地曲目位置，输入词仅在每次筛选开始时规范化。
const searchIndices = computed(() => {
  const keyword = query.value.toLowerCase()
  const indices: number[] = []
  tracks.forEach((track, index) => {
    if (track.catalog) return
    if (
      !keyword ||
      [track.title, track.artist, track.album, track.subtitle]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
        .includes(keyword)
    )
      indices.push(index)
  })
  return indices
})
const artistCards = computed(() => firstTrackIndices(tracks, 'artist', true))

// 用搜索结果页建立播放队列，从用户点选的位置开始播放。
function playOnline(position: number): void {
  if (!songPage.value) return
  const indices = registerCatalogTracks(songPage.value.tracks)
  const index = indices[position]
  if (index !== undefined) controller()?.playTracks(indices, index)
}

// 用搜索页返回的平台和歌单 ID 打开已有详情页，沿用完整曲目分页和播放流程。
function openPlaylist(id: string): void {
  if (!playlistPage.value) return
  controller()?.navigate(
    'discovery',
    undefined,
    false,
    `/discovery/${playlistPage.value.platform}/${encodeURIComponent(id)}`
  )
}

// 用目录结果的稳定平台编号打开现有歌手或专辑详情，保留搜索页的分页位置。
function openCollection(item: CollectionSearchItem): void {
  const page = collectionPage.value
  if (
    !page ||
    (activeKind.value !== 'artists' && activeKind.value !== 'albums')
  )
    return
  const kind = activeKind.value === 'artists' ? 'artist' : 'album'
  const { fullPath } = router.resolve({
    path: '/' + kind,
    query: { platform: page.platform, id: item.id, name: item.title },
  })
  controller()?.navigate(kind, undefined, false, fullPath)
}

// 只接受当前平台提供的搜索类型，并将分页交给搜索状态处理。
function selectKind(value: string): void {
  const selected = supportedKinds.value.find(option => option === value)
  if (selected) kind.value = selected
}

// MV 链接携带视频自己的平台和编号，可独立打开或复制。
function mvRoute(item: MvSummary) {
  return router.resolve({
    name: 'mv',
    params: { platform: item.platform, id: item.id },
  })
}

// 普通点击保留播放器标题栏历史，修饰键继续使用链接的默认行为。
function openMv(event: MouseEvent, item: MvSummary): void {
  if (
    event.button ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    event.metaKey
  )
    return
  const player = controller()
  if (!player) return
  event.preventDefault()
  player.navigate('mv', undefined, false, mvRoute(item).fullPath)
}
const searchLabel = computed(() =>
  state.query.trim()
    ? `搜索结果 · ${searchIndices.value.length} 首`
    : '全部歌曲 · 输入关键词筛选'
)
</script>

<template>
  <!-- search 页面：保留原稿内容区域与交互顺序。 -->
  <div
    class="page-panel hidden"
    data-panel="search"
  >
    <h3 class="sr-only">{{ t('nav.search') }}</h3>
    <!-- 搜索框直接放在页首，桌面宽度下留出右侧面板按钮的位置。 -->
    <PlayerSearchBox
      class="search-page-box"
      variant="page"
      :label="searchInputLabel"
    />
    <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
      <!-- 曲库选择区：使用服务端公布的在线平台，并保留本地曲库筛选。 -->
      <div
        ref="sourceButtons"
        class="search-tags flex flex-wrap items-center gap-[7px]"
        role="group"
        aria-label="搜索曲库"
      >
        <BaseButton
          v-for="key in sources"
          :key="key"
          :data-search-source="key"
          class="src-chip"
          :class="{ on: platform === key }"
          :aria-pressed="platform === key"
          @click="platform = key"
          >{{ sourceNames[key]
          }}<span
            v-if="key === 'netease'"
            class="pop-hot-tag pop-sticker"
            style="--pop-sticker-angle: 6deg"
            aria-hidden="true"
            >热门</span
          ></BaseButton
        >
      </div>
      <!-- 搜索类型切换复用双材质滑动胶囊，按当前平台能力显示入口。 -->
      <Transition
        name="search-fade"
        :css="state.settings.motion"
      >
        <SlidingTabs
          v-if="kinds.length > 1"
          class="set-seg inline-flex"
          role="group"
          aria-label="搜索类型"
          kind="segment"
          :model-value="activeKind"
          :options="kinds"
          @update:model-value="selectKind"
        />
      </Transition>
    </div>
    <!-- 在线列表使用服务端分页，点击曲目进入同一播放队列。 -->
    <Transition
      name="search-fade"
      mode="out-in"
      :css="state.settings.motion"
    >
      <div
        v-if="platform !== 'local'"
        :key="platform + ':' + activeKind"
        class="mt-4 min-h-[220px]"
        :aria-busy="loading"
      >
        <div
          v-if="loading"
          class="grid min-h-[120px] place-items-center text-[13px]"
          role="status"
        >
          搜索中…
        </div>
        <!-- 初始状态：波普贴纸插画作空态视觉，文案说明当前平台。 -->
        <div
          v-else-if="!query"
          class="pop-search-empty"
          role="img"
          :aria-label="emptyInputLabel"
        >
          <img
            class="pop-sticker pop-sticker--framed pop-search-art"
            style="--pop-sticker-angle: -3deg"
            src="/images/pop-boombox.webp"
            alt=""
            decoding="async"
          />
          <span>{{ emptyInputLabel }}</span>
        </div>
        <div
          v-else-if="failed"
          class="grid min-h-[120px] place-items-center"
        >
          <BaseButton
            class="rounded-full border border-white/25 px-4 py-2 text-sm"
            @click="retry++"
            >重新搜索</BaseButton
          >
        </div>
        <!-- 无结果状态：沿用同一张贴纸插画，文案区分未命中。 -->
        <div
          v-else-if="
            !onlineRows.length &&
            !playlistPage?.playlists.length &&
            !mvPage?.videos.length &&
            !collectionPage?.items.length
          "
          class="pop-search-empty"
          role="img"
          :aria-label="emptyMessage"
        >
          <img
            class="pop-sticker pop-sticker--framed pop-search-art"
            style="--pop-sticker-angle: -3deg"
            src="/images/pop-boombox.webp"
            alt=""
            decoding="async"
          />
          <span>{{ emptyMessage }}</span>
        </div>
        <!-- MV 摘要卡保留视频比例和来源身份，点击后进入独立播放页。 -->
        <div
          v-else-if="mvPage"
          class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,205px),1fr))] gap-3"
          aria-label="MV 搜索结果"
        >
          <a
            v-for="item in mvPage.videos"
            :key="item.platform + ':' + item.id"
            class="mv-hit"
            :href="mvRoute(item).href"
            @click="openMv($event, item)"
          >
            <div class="mv-hit-media">
              <img
                v-if="item.coverUrl"
                :src="item.coverUrl"
                alt=""
                loading="lazy"
                decoding="async"
              />
              <svg
                v-else
                class="size-6 opacity-60"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                aria-hidden="true"
              >
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="14"
                  rx="3"
                />
                <path d="m10 9 5 3-5 3Z" />
              </svg>
              <span
                v-if="item.durationMs != null"
                class="mv-hit-duration"
                >{{ formatTime(item.durationMs / 1000) }}</span
              >
            </div>
            <div class="grid min-w-0 gap-0.5 px-3 py-2.5">
              <strong
                class="truncate text-[13px]"
                :title="item.title"
                >{{ item.title }}</strong
              >
              <span
                v-if="item.artists.length"
                class="truncate text-xs text-white/70"
                >{{ item.artists.join(' / ') }}</span
              >
            </div>
          </a>
        </div>
        <!-- 歌单摘要只展示当前页，点击歌单后才读取曲目。 -->
        <div
          v-else-if="playlistPage"
          class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2"
          aria-label="歌单搜索结果"
        >
          <BaseButton
            v-for="item in playlistPage.playlists"
            :key="item.id"
            class="artist-card playlist-hit"
            :title="item.title"
            @click="openPlaylist(item.id)"
          >
            <img
              :src="item.coverUrl || defaultCover"
              alt=""
              loading="lazy"
              decoding="async"
            />
            <div class="min-w-0">
              <strong class="block truncate text-[13px]">{{
                item.title
              }}</strong>
              <small
                v-if="item.trackCount !== null"
                class="text-xs opacity-70"
                >{{ item.trackCount }} 首</small
              >
            </div>
          </BaseButton>
        </div>
        <!-- 歌手与专辑摘要复用搜索结果卡片，完整作品由详情页按需读取。 -->
        <div
          v-else-if="collectionPage"
          class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] gap-2"
          :aria-label="resultLabel + '搜索结果'"
        >
          <BaseButton
            v-for="item in collectionPage.items"
            :key="item.id"
            class="artist-card playlist-hit"
            :title="item.title"
            @click="openCollection(item)"
          >
            <img
              :src="item.coverUrl || defaultCover"
              alt=""
              loading="lazy"
              decoding="async"
            />
            <div class="min-w-0">
              <strong class="block truncate text-[13px]">{{
                item.title
              }}</strong>
              <small
                v-if="item.description"
                class="block truncate text-xs opacity-70"
                >{{ item.description }}</small
              >
            </div>
          </BaseButton>
        </div>
        <template v-else>
          <!-- 在线歌曲继续按服务端分页，表头和行与曲库列表共用。 -->
          <TrackTableHeader v-if="onlineRows.length" />
          <TrackRow
            v-for="(track, position) in onlineRows"
            :key="catalogKey(track.catalog!) + ':' + position"
            :track="track"
            :number="(pageNum - 1) * searchPageSize + position + 1"
            :active="
              !!activeCatalog &&
              catalogKey(activeCatalog) === catalogKey(track.catalog!)
            "
            @play="playOnline(position)"
          />
        </template>
        <!-- 根据结果类型显示分页单位。 -->
        <PaginationBar
          v-if="result?.total != null"
          v-model:current="pageNum"
          page-key="catalog-search"
          :total="Math.min(result.total, searchPageSize * 1000)"
          :unit="unit"
        />
        <nav
          v-else-if="
            (mvPage || collectionPage || songPage?.hasMore !== undefined) &&
            (pageNum > 1 || hasMore)
          "
          class="mt-4 flex items-center justify-center gap-3 text-xs"
          :aria-label="resultLabel + ' 分页'"
        >
          <BaseButton
            class="mv-page-button"
            :disabled="pageNum <= 1"
            @click="pageNum--"
            >上一页</BaseButton
          >
          <span>第 {{ pageNum }} 页</span>
          <BaseButton
            class="mv-page-button"
            :disabled="!hasMore"
            @click="pageNum++"
            >下一页</BaseButton
          >
        </nav>
      </div>
      <div
        v-else
        key="local"
      >
        <div
          class="pg-secttl m-[22px_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
          data-search-label
        >
          {{ searchLabel }}
        </div>
        <!-- 歌曲列表组件：统一曲目选择、排序、分页及播放状态。 -->
        <TrackList
          :indices="searchIndices"
          list-key="search"
          empty-icon="search"
          empty="没有找到匹配的歌曲"
        />
        <div
          v-if="artistCards.length"
          class="pg-secttl m-[22px_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
        >
          歌手 · 点击按歌手筛选
        </div>
        <!-- 歌手筛选卡片区：沿用原稿封面、文字与点击筛选。 -->
        <div class="artist-row grid grid-cols-[repeat(4,1fr)] gap-[14px]">
          <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
          <BaseButton
            v-for="index in artistCards"
            :key="index"
            class="artist-card cursor-pointer rounded-[18px] border border-transparent p-[10px_10px_12px] text-left text-inherit"
            @click="controller()?.setQuery(tracks[index]!.artist)"
            ><img
              decoding="async"
              loading="lazy"
              :src="tracks[index]!.cover"
              :alt="tracks[index]!.artist"
            /><b>{{ tracks[index]!.artist }}</b
            ><span>{{ tracks[index]!.album }}</span></BaseButton
          >
        </div>
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.search-page-box {
  margin-block-start: 0;
}
@media (min-width: 1021px) {
  .search-page-box {
    margin-inline-end: 26px;
  }
}
/* 来源 chip 本体保持玻璃，首个 chip 右上角压一枚黄色小贴纸作唯一波普点缀。 */
.src-chip {
  position: relative;
}
.src-chip[aria-pressed='true'] {
  outline: 1px solid rgb(255 255 255 / 0.65);
}
.playlist-hit {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 12px;
  padding: 8px;
  border: 1px solid transparent;
  border-radius: 14px;
  text-align: left;
  color: inherit;
}
.playlist-hit img {
  width: 48px;
  height: 48px;
  flex: none;
  border-radius: 8px;
  object-fit: cover;
}
.playlist-hit:hover {
  border-color: rgb(255 255 255 / 0.45);
}
.playlist-hit:focus-visible,
.src-chip:focus-visible,
.mv-hit:focus-visible,
.mv-page-button:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.mv-hit {
  display: block;
  min-width: 0;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 12%);
  border-radius: 12px;
  background: rgb(255 255 255 / 5%);
  color: inherit;
}
.mv-hit:hover {
  background: rgb(255 255 255 / 12%);
  border-color: rgb(255 255 255 / 30%);
}
:global(.liquid-win) .mv-hit {
  border-color: rgb(255 255 255 / 24%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 14%);
}
.mv-hit-media {
  position: relative;
  display: grid;
  aspect-ratio: 16 / 9;
  place-items: center;
  overflow: hidden;
  background: rgb(12 14 22 / 52%);
}
.mv-hit-media img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.mv-hit-duration {
  position: absolute;
  right: 8px;
  bottom: 8px;
  border-radius: 4px;
  background: rgb(0 0 0 / 72%);
  padding: 2px 5px;
  font-size: 11px;
}
.mv-page-button {
  border: 1px solid rgb(255 255 255 / 20%);
  border-radius: 6px;
  padding: 5px 8px;
}
.mv-page-button:disabled {
  opacity: 0.45;
}
@media (prefers-reduced-motion: no-preference) {
  .search-fade-enter-active,
  .search-fade-leave-active {
    transition: opacity 160ms ease;
  }
  .search-fade-enter-from,
  .search-fade-leave-to {
    opacity: 0;
  }
}
.pop-hot-tag {
  position: absolute;
  top: -9px;
  right: -8px;
  z-index: 1;
  padding: 2px 6px;
  border: 1.5px solid var(--pop-ink);
  border-radius: 999px;
  background: var(--pop-yellow);
  color: var(--pop-ink);
  font-size: 9.5px;
  font-weight: 800;
  line-height: 1.3;
  white-space: nowrap;
}
/* 在线搜索空态：贴纸框插画居中，文案在其下，与原空态占位高度相当。 */
.pop-search-empty {
  display: flex;
  min-height: 220px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 16px;
  padding: 20px 0 8px;
  font-size: 13px;
  color: rgb(255 255 255 / 0.72);
}
.pop-search-art {
  width: 180px;
  height: 180px;
  border-radius: 22px;
  object-fit: cover;
}
</style>
