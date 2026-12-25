<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { computed, nextTick, useTemplateRef, watch } from 'vue'
import { useElementSize } from '@vueuse/core'
import PlatformIcon from '@/components/player/PlatformIcon.vue'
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
// 保留本地和常用来源，深链接或更多菜单选中的来源始终在主行可见。
const primarySources = computed(() => {
  if (sources.value.length <= 5) return sources.value
  const online = sources.value.filter(key => key !== 'local')
  const current = platform.value
  const pinned = online.slice(0, 3)
  if (
    current !== 'local' &&
    !pinned.includes(current) &&
    online.includes(current)
  )
    pinned[2] = current
  return [...pinned, 'local' as const]
})
const extraSources = computed(() =>
  sources.value
    .filter(value => !primarySources.value.includes(value))
    .map(value => ({ value, label: sourceNames[value] }))
)

// 菜单展开期间平台能力可能更新，选择前重新检查当前服务声明。
function selectSource(value: string): void {
  const source = sources.value.find(key => key === value)
  if (source) platform.value = source
}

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

// 只观察可用内容宽度，右侧面板和滚动条变化也能及时折叠筛选项。
const toolbar = useTemplateRef<HTMLElement>('toolbar')
const { width: available } = useElementSize(toolbar)
// 按平台名称、图标和结果标签估算一行需要的宽度，常用来源优先直接展示。
const compactSources = computed(() => {
  const sourceWidth = primarySources.value.reduce(
    (width, key) => width + 49 + sourceNames[key].length * 13,
    extraSources.value.length ? 96 : 0
  )
  return (
    available.value > 0 &&
    available.value <
      sourceWidth + (kinds.value.length > 1 ? 24 + kinds.value.length * 50 : 0)
  )
})
const compactKinds = computed(
  () => available.value > 0 && available.value < 450
)
const allSources = computed(() =>
  sources.value.map(value => ({ value, label: sourceNames[value] }))
)
const sourceButtons = useTemplateRef<HTMLElement>('sourceButtons')
// 窗口收窄、展开或服务移除来源时，把焦点交给替代入口，不抢走其他控件的焦点。
watch([primarySources, compactSources], async () => {
  const focused = document.activeElement
  const menuId = sourceButtons.value
    ?.querySelector('[aria-expanded="true"]')
    ?.getAttribute('aria-controls')
  if (
    !sourceButtons.value?.contains(focused) &&
    !(menuId && document.getElementById(menuId)?.contains(focused))
  )
    return
  await nextTick()
  if (document.activeElement !== document.body) return
  const next = sourceButtons.value?.querySelector<HTMLElement>(
    '[aria-pressed="true"], .choice-trigger'
  )
  if (next?.getClientRects().length) next.focus({ preventScroll: true })
})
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
    <!-- 搜索页只提供数据源和结果类型，关键词由顶栏统一管理。 -->
    <div
      ref="toolbar"
      class="np-safe-header search-toolbar flex items-center justify-between gap-3"
      data-search-toolbar
    >
      <!-- 宽窗平铺高频来源。可用空间缩小时，同一入口提供所有来源。 -->
      <div
        ref="sourceButtons"
        class="search-sources flex min-w-0 items-center gap-1"
        role="group"
        aria-label="搜索曲库"
        :data-active-source="platform"
      >
        <template v-if="!compactSources">
          <BaseButton
            v-for="key in primarySources"
            :key="key"
            :data-search-source="key"
            class="src-chip"
            :aria-pressed="platform === key"
            :title="sourceNames[key]"
            :icon="key === 'local' ? 'music' : undefined"
            @click="platform = key"
          >
            <PlatformIcon
              v-if="key !== 'local'"
              :platform="key"
            />
            <span class="truncate">{{ sourceNames[key] }}</span>
          </BaseButton>
        </template>
        <!-- 菜单复用现有键盘、焦点与浮层定位逻辑。 -->
        <BaseChoiceMenu
          v-if="compactSources || extraSources.length"
          class="source-menu min-w-0"
          align="start"
          :action-menu="!compactSources"
          :label="compactSources ? '搜索曲库' : '更多搜索来源'"
          :value="compactSources ? platform : ''"
          :display-value="compactSources ? sourceNames[platform] : '更多来源'"
          :options="compactSources ? allSources : extraSources"
          :motion="state.settings.motion"
          :enabled="state.page === 'search'"
          @select="selectSource"
        />
      </div>
      <!-- 仅有一种结果时不再展示切换工具，极窄窗口下折叠为选择菜单。 -->
      <Transition
        name="search-fade"
        :css="state.settings.motion"
        mode="out-in"
      >
        <BaseChoiceMenu
          v-if="kinds.length > 1 && compactKinds"
          class="kind-menu"
          label="搜索类型"
          :value="activeKind"
          :options="kinds"
          :motion="state.settings.motion"
          :enabled="state.page === 'search'"
          @select="selectKind"
        />
        <SlidingTabs
          v-else-if="kinds.length > 1"
          class="set-seg search-kinds inline-flex shrink-0"
          role="group"
          aria-label="搜索类型"
          kind="segment"
          arrow-navigation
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
        class="mt-2 min-h-[220px]"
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
          empty-art="/images/pop-boombox.webp"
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
.search-toolbar {
  min-height: 36px;
  white-space: nowrap;
}
.search-sources .src-chip,
.search-toolbar :deep(.choice-trigger) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-width: 0;
  height: 34px;
  padding: 0 11px;
  border: 1px solid transparent;
  border-radius: 11px;
  color: rgb(255 255 255 / 79%);
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
}
.search-sources .src-chip :deep(.plat-logo) {
  width: 17px;
  height: 17px;
  border-radius: 5px;
}
.search-toolbar :deep(.choice-trigger) {
  font-size: 12px;
  border-color: rgb(255 255 255 / 11%);
  background: rgb(255 255 255 / 6%);
}
.search-sources .src-chip:is(:hover, :focus-visible),
.search-toolbar :deep(.choice-trigger:enabled:hover) {
  background-color: rgb(255 255 255 / 10%);
  color: white;
}
.search-sources .src-chip[aria-pressed='true'] {
  background: rgb(255 255 255 / 15%);
  border-color: rgb(255 255 255 / 15%);
  color: white;
  font-weight: 650;
}
.liquid-win .src-chip[aria-pressed='true'],
.liquid-win .search-toolbar :deep(.choice-trigger) {
  background-image: linear-gradient(160deg, #ffffff1f, transparent);
  box-shadow: inset 0 1px 0 #fff4;
}
.search-toolbar .search-kinds :deep(button) {
  padding-inline: 12px;
  font-size: 12px;
  font-weight: 600;
}
@media (prefers-reduced-motion: no-preference) {
  .win:not(.calm) .src-chip {
    transition:
      color 140ms,
      background-color 140ms,
      border-color 140ms;
  }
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
.liquid-win .mv-hit {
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
