<script setup lang="ts">
import { computed, defineAsyncComponent, reactive, watch } from 'vue'
import { useIntervalFn, useNow } from '@vueuse/core'
import { useRoute } from 'vue-router'
import FeaturedBanner from '@/pages/index/components/featured-banner.vue'
import DailyPlaylist from '@/pages/index/components/daily-playlist.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import ArtistTile from '@/pages/index/components/artist-tile.vue'
import ListeningShelves from '@/pages/index/components/listening-shelves.vue'
import RecommendedAlbums from '@/pages/index/components/recommended-albums.vue'
import HeartbeatTile from '@/pages/index/components/heartbeat-tile.vue'
import RadarTile from '@/pages/index/components/radar-tile.vue'
import { usePlayer } from '@/composables/usePlayer'
import { useActiveMusicPlatform } from '@/composables/useActiveMusicPlatform'
import {
  catalogPlatformsReady,
  onlineCatalogPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { usePlayerStore } from '@/stores/player'
import {
  getAccountDailyTracks,
  type CatalogPlaylist,
  type CatalogTrack,
  type MusicPlatform,
} from '@/api'
import { platformNames, toSourceTrack } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { playbackPreferenceKey } from '@/services/player/preferences'
import {
  loadPublicPlaylists,
  neteaseRecommendationDate,
  pickDailyTracks,
  pickProfileTracks,
} from '@/pages/index/public-playlists'
import {
  readHomeChart,
  readHomePopular,
  readHomeRecommendations,
  useHomeFeed,
  useHomeReadTarget,
} from '@/pages/index/use-home-feed'
// 两套首页按需加载各自的预览卡，共用上游请求、播放队列与歌单详情。
const DailyTile = defineAsyncComponent(
  () => import('@/pages/index/components/daily-tile.vue')
)
const ClassicChartTile = defineAsyncComponent(
  () => import('@/pages/index/components/classic-chart-tile.vue')
)
const ChartTile = defineAsyncComponent(
  () => import('@/pages/index/components/chart-tile.vue')
)
defineProps<{ detail?: boolean }>()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks, profileTracks } = usePlayerStore()
const classic = computed(() => state.settings.interfaceTheme === 'classic')
const activePlatform = useActiveMusicPlatform()
useCatalogCapabilities('platforms')
const popularPlatform = computed(
  () =>
    onlineCatalogPlatforms.value.find(
      platform => platform === activePlatform.value
    ) ?? onlineCatalogPlatforms.value[0]
)
const neteaseHome = computed(() => popularPlatform.value === 'netease')
const route = useRoute()
const homeVisible = computed(() => route.name === 'home')
const dailyVisible = computed(() => homeVisible.value || route.name === 'daily')
const covered = computed(() => state.stage)
const { now, pause, resume } = useNow({
  controls: true,
  scheduler: tick =>
    useIntervalFn(tick, 60_000, { immediate: false, immediateCallback: true }),
})
// 离页或全屏覆盖时暂停分钟时钟，内容重新出现时先核对日期和问候时段。
watch(
  () => dailyVisible.value && !covered.value,
  visible => (visible ? resume() : pause()),
  { immediate: true, flush: 'sync' }
)
const day = computed(() => now.value.toDateString())
// 北京时间 06:00 开始新一期网易云日推，按固定时区计算，不受设备时区影响。
const neteaseDay = computed(() => neteaseRecommendationDate(now.value))
const playlistDate = computed(() =>
  playbackAccount.value
    ? neteaseDay.value
    : [
        now.value.getFullYear(),
        String(now.value.getMonth() + 1).padStart(2, '0'),
        String(now.value.getDate()).padStart(2, '0'),
      ].join('-')
)
const catalogVisible = computed(
  () => homeVisible.value && catalogPlatformsReady.value
)
const recommended = useHomeFeed(
  day,
  () => (neteaseHome.value ? 'netease' : undefined),
  catalogVisible,
  readHomeRecommendations,
  covered
)
const showRecommendations = computed(
  () => neteaseHome.value && recommended.data !== null
)
const popular = useHomeFeed(
  day,
  () => (showRecommendations.value ? undefined : popularPlatform.value),
  catalogVisible,
  readHomePopular,
  covered
)
const featuredFeed = computed(() =>
  showRecommendations.value ? recommended : popular
)
// 榜单预览由首页持有，打开日推详情卸载卡片时仍保留已确认的榜单和空态。
const chart = useHomeFeed(
  day,
  popularPlatform,
  catalogVisible,
  readHomeChart,
  covered
)
const preview = reactive({
  // 返回首页时沿用用户上次查看的日推或榜单。
  chart: false,
})
const chartPhase = computed(() =>
  !catalogPlatformsReady.value || chart.loading
    ? 'loading'
    : chart.failed
      ? 'failed'
      : (chart.data?.phase ?? 'empty')
)
// 账号数据只存在当前授权与推荐日的内存中，退出或重扫会释放旧清单。
const account = useHomeFeed(
  () =>
    [
      neteaseDay.value,
      playbackRevision.value,
      playbackAccount.value?.userId,
    ].join('|'),
  () => (playbackAccount.value ? 'netease' : undefined),
  dailyVisible,
  (_platform, signal) => getAccountDailyTracks(signal),
  covered
)
const discovery = reactive({
  // 公开内容按来源保存，浏览时独立于本机曲库。
  playlists: [] as CatalogPlaylist[],
  // 首次加载或重试的状态。
  loading: true,
  // 至少一个来源未取得，显示重试入口。
  incomplete: false,
  // 用户手动重试时重新读取失败来源。
  retry: 0,
})
// 推荐源不可用时只补同一平台已读取的公开歌单，不合成歌单或虚构封面。
const featuredPlaylists = computed(() => {
  const feed = featuredFeed.value
  if (feed.data?.length || feed.loading) return feed.data ?? []
  return discovery.playlists
    .filter(
      list => list.platform === popularPlatform.value && list.title?.trim()
    )
    .slice(0, 8)
    .map(list => ({
      id: list.id,
      title: list.title!,
      coverUrl: list.coverUrl || list.tracks[0]?.coverUrl || null,
      trackCount: list.total,
    }))
})
let completedDiscovery = ''
let discoveryDay = ''
// 首页与详情共享一批公开预览，全屏往返期间继续使用同一天、同一组来源的请求。
const discoveryTarget = useHomeReadTarget(
  () =>
    dailyVisible.value && catalogPlatformsReady.value
      ? [day.value, ...onlineCatalogPlatforms.value, discovery.retry].join('|')
      : undefined,
  covered
)
watch(
  discoveryTarget,
  async (target, _, onCleanup) => {
    if (!target) return
    const today = day.value
    const platforms = onlineCatalogPlatforms.value
    const key = [today, ...platforms].join('|')
    if (completedDiscovery === key) return
    completedDiscovery = ''
    const request = new AbortController()
    onCleanup(() => request.abort())
    discovery.loading = true
    discovery.playlists =
      discoveryDay === today
        ? discovery.playlists.filter(playlist =>
            platforms.some(platform => platform === playlist.platform)
          )
        : []
    discoveryDay = today
    const result = await loadPublicPlaylists(
      today,
      request.signal,
      undefined,
      platforms
    )
    if (request.signal.aborted) return
    discovery.playlists = result.playlists
    discovery.incomplete = result.incomplete
    discovery.loading = false
    if (!result.incomplete) completedDiscovery = key
  },
  { immediate: true }
)

// 与顶栏头像采用同一身份优先级，先使用已登录账号，再使用最近关联的公开资料。
const profile = computed(() => {
  if (playbackAccount.value)
    return {
      platform: 'netease' as const,
      userId: playbackAccount.value.userId,
    }
  const platforms = Object.keys(state.linkedProfiles) as MusicPlatform[]
  const platform = platforms.sort(
    (a, b) =>
      state.linkedProfiles[b]!.syncedAt - state.linkedProfiles[a]!.syncedAt
  )[0]
  if (platform)
    return { platform, userId: state.linkedProfiles[platform]!.userId }
})

const dailyPicks = computed(() => {
  if (playbackAccount.value) return account.data ?? []
  const linked = profile.value
  if (linked)
    return pickProfileTracks(
      discovery.playlists,
      profileTracks(linked.platform, linked.userId),
      linked.platform,
      linked.userId,
      day.value
    )
  return pickDailyTracks(discovery.playlists, new Date(day.value))
})
const localIndices = computed(
  () =>
    controller()?.smartList(
      profile.value
        ? day.value + '|' + profile.value.platform + ':' + profile.value.userId
        : day.value
    ) ?? []
)
const dailySongs = computed(() => {
  return playbackAccount.value || dailyPicks.value.length
    ? dailyPicks.value.map(toSourceTrack)
    : localIndices.value.map(index => tracks[index]!)
})
const publicPreview = computed(() => dailyPicks.value.slice(0, 8))
const dailyLoading = computed(() =>
  playbackAccount.value
    ? account.loading
    : discovery.loading && !dailySongs.value.length
)
const sourceLabel = computed(() => {
  if (account.loading) return '正在读取网易云账号推荐'
  if (account.failed) return '网易云账号推荐暂不可用'
  if (playbackAccount.value)
    return account.data?.length
      ? '网易云音乐 · 账号推荐'
      : '网易云今天暂无推荐曲目'
  if (dailyLoading.value) return '正在读取公开推荐'
  if (!dailySongs.value.length) return '暂无可播放的推荐曲目'
  if (!dailyPicks.value.length) return '本机曲库选曲'
  return profile.value
    ? platformNames[profile.value.platform] + ' · 本机选曲'
    : '公开歌单精选'
})
const currentTrack = computed(() => tracks[state.idx])
// 用在线目录或本机文件的稳定标识高亮首页正在播放的曲目。
const currentKey = computed(() =>
  currentTrack.value ? playbackPreferenceKey(currentTrack.value) : ''
)
// 顶部问候按本地时段切换，凌晨时段单独致意。
const greeting = computed(() => {
  const hour = now.value.getHours()
  return hour < 6
    ? '夜深了'
    : hour < 12
      ? '早上好'
      : hour < 18
        ? '下午好'
        : '晚上好'
})
// 日期行按本地日历组装：月日和星期。
const dateline = computed(() => {
  const date = now.value
  return `${date.getMonth() + 1}月${date.getDate()}日，星期${'日一二三四五六'[date.getDay()]}`
})

// 点播时才把公开曲目登记到播放队列，浏览首页不会创建或导入个人歌单。
function playPublic(songs: CatalogTrack[], position = 0): void {
  const indices = registerCatalogTracks(songs)
  if (indices[position] !== undefined)
    controller()?.playTracks(indices, indices[position])
}

// 海报使用平台原序，详情点播沿用用户当前看到的排序建立完整队列。
function playDaily(position = 0, order?: number[]): void {
  if (!dailySongs.value.length) return
  const indices = dailyPicks.value.length
    ? registerCatalogTracks(dailyPicks.value)
    : localIndices.value
  const queue = order ? order.map(index => indices[index]!) : indices
  if (queue[position] !== undefined)
    controller()?.playTracks(queue, queue[position])
}

// 详情过渡结束时，只把焦点交给前台页面上的标题或入口。
function focusDailyView(element: Element): void {
  if (covered.value || !dailyVisible.value || !element.isConnected) return
  element
    .querySelector<HTMLElement>(
      '[data-pl-name], .main:not(.compact) [data-open-daily], .main.compact [data-banner-mini-open]'
    )
    ?.focus({ preventScroll: true })
}
</script>
<template>
  <div
    :class="{ 'page-panel active': detail }"
    :data-panel="detail ? 'daily' : undefined"
  >
    <Transition
      name="daily-view"
      mode="out-in"
      :css="state.settings.motion"
      @after-enter="focusDailyView"
    >
      <DailyPlaylist
        v-if="detail"
        :songs="dailySongs"
        :date="playlistDate"
        :source="sourceLabel"
        :official="!!playbackAccount"
        :loading="dailyLoading"
        :failed="
          account.failed ||
          (!playbackAccount && discovery.incomplete && !dailySongs.length)
        "
        :current="currentTrack?.catalog"
        @play="playDaily"
        @retry="playbackAccount ? account.retry++ : discovery.retry++"
      />
      <!-- 顶部条始终排在首位，加载、离线和切换账号都保留同一个入口与折叠迷你条。 -->
      <div
        v-else
        class="home-content"
        :class="{ 'classic-home': classic }"
      >
        <FeaturedBanner
          :songs="dailySongs"
          :source-label="sourceLabel"
          :loading="dailyLoading"
          :retry-account="account.failed"
          :greeting="greeting"
          :dateline="dateline"
          @retry="account.retry++"
          @play="playDaily()"
          @open="controller()?.navigate('daily')"
        />
        <!-- 杂志首屏左侧横滑歌单，右侧切换日推与榜单，底部播放器独立于滚动区。 -->
        <div
          v-if="!classic"
          class="magazine-deck"
        >
          <RecommendedAlbums
            :platform="popularPlatform"
            :feed-label="showRecommendations ? '推荐歌单' : '热门歌单'"
            :playlists="featuredPlaylists"
            :loading="!catalogPlatformsReady || featuredFeed.loading"
            :failed="featuredFeed.failed"
            @retry="featuredFeed.retry++"
            @play-public="playPublic"
          />
          <ChartTile
            v-model:show-chart="preview.chart"
            :songs="dailySongs"
            :loading="dailyLoading"
            :failed="
              account.failed ||
              (!playbackAccount && discovery.incomplete && !dailySongs.length)
            "
            :current-key="currentKey"
            :platform="popularPlatform"
            :chart="chart.data?.chart"
            :phase="chartPhase"
            @retry-daily="playbackAccount ? account.retry++ : discovery.retry++"
            @play-daily="playDaily"
            @retry="chart.retry++"
            @play="playPublic"
          />
        </div>
        <div
          v-if="classic"
          class="home-featured"
        >
          <!-- 今日主打提供日推点播和已授权账号的私人 FM。 -->
          <DailyTile
            :songs="dailySongs"
            :source-label="sourceLabel"
            :loading="dailyLoading"
            :retry-account="account.failed"
            :current-key="currentKey"
            @retry="account.retry++"
            @play="playDaily()"
            @play-track="playDaily"
            @open="controller()?.navigate('daily')"
          />
          <!-- 榜单卡与今日主打同高，保留平台榜单预览和跳转。 -->
          <ClassicChartTile
            :platform="popularPlatform"
            :chart="chart.data?.chart"
            :phase="chartPhase"
            @retry="chart.retry++"
            @play="playPublic"
          />
        </div>
        <!-- 两种布局共用等宽黑胶入口，经典版的主打歌单与榜单保留原比例。 -->
        <div
          class="mode-deck"
          :class="{ 'modes-motion': state.settings.motion }"
        >
          <HeartbeatTile :seeds="dailyPicks" />
          <RadarTile :seeds="dailyPicks" />
        </div>
        <div class="home-discovery">
          <RecommendedAlbums
            v-if="classic"
            class="classic-recommendations tile"
            :platform="popularPlatform"
            :feed-label="showRecommendations ? '推荐歌单' : '热门歌单'"
            :playlists="featuredPlaylists"
            :loading="!catalogPlatformsReady || featuredFeed.loading"
            :failed="featuredFeed.failed"
            @retry="featuredFeed.retry++"
            @play-public="playPublic"
          />

          <ArtistTile
            class="bento-artists"
            :playlists="discovery.playlists"
            :preview="publicPreview"
            :loading="discovery.loading"
            @play="playPublic"
          />
        </div>
        <!-- 今日曲目完整列表保留日推顺序，收进 tile 紧跟主区下方。 -->
        <section
          v-if="classic && dailySongs.length"
          class="tile home-picks"
          aria-labelledby="home-picks-title"
        >
          <div
            class="feat-head m-[0_2px_12px] flex items-center justify-between gap-2"
          >
            <h5 id="home-picks-title">今日曲目</h5>
            <BaseButton
              v-if="dailySongs.length > 8"
              class="rounded-md px-2 py-1 text-xs text-white/75 hover:bg-white/10 focus-visible:outline-2"
              @click="controller()?.navigate('daily')"
              >查看全部 {{ dailySongs.length }} 首 ›</BaseButton
            >
          </div>
          <div class="home-pick-list">
            <TrackRow
              v-for="(song, position) in dailySongs.slice(0, 8)"
              :key="playbackPreferenceKey(song) + '-' + position"
              :track="song"
              :number="position + 1"
              :active="playbackPreferenceKey(song) === currentKey"
              :title="song.title + ' · ' + song.artist"
              @play="playDaily(position)"
            />
          </div>
        </section>
        <!-- 场景电台按需读取曲目，最近播放紧接其后。 -->
        <ListeningShelves
          :platform="popularPlatform"
          :day="day"
          :visible="catalogVisible"
          :current-key="currentKey"
          :preview="publicPreview"
          @play="playPublic"
        />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.daily-view-enter-active,
.daily-view-leave-active {
  transition: opacity 170ms ease;
}
.daily-view-enter-from,
.daily-view-leave-to {
  opacity: 0;
}
@media (prefers-reduced-motion: reduce) {
  .daily-view-enter-active,
  .daily-view-leave-active {
    transition: none;
  }
}
/* 首页底部补足留白，滚到底时最后一块与底栏之间留出呼吸距离。 */
.home-content {
  padding-bottom: 28px;
}

.magazine-deck,
.mode-deck,
.home-featured,
.home-discovery {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  margin-top: 18px;
}
.magazine-deck {
  margin: clamp(16px, 1.75cqw, 26px) 0 clamp(22px, 2.8cqw, 40px);
  gap: clamp(22px, 2.9cqw, 42px);
}
.home-content :deep(.deck-heading) {
  display: flex;
  align-items: center;
  min-height: clamp(30px, 2.4cqw, 34px);
  margin-bottom: clamp(9px, 1cqw, 14px);
  gap: 5px;
}
.home-content :deep(.deck-heading h5),
.home-content :deep(.deck-heading [aria-pressed='true']) {
  font-weight: 720;
  font-size: var(--section-title);
  line-height: 1.3;
  margin: 0;
  color: white;
}
.home-content :deep(.deck-more) {
  display: grid;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  place-items: center;
  flex-shrink: 0;
}
.home-content :deep(.deck-more svg) {
  width: 1.3em;
  height: 1.3em;
}
.home-content :deep(.deck-more:hover) {
  background: #ffffff1f;
}
.home-featured > .tile {
  min-height: 190px;
}
@container (min-width:800px) {
  .magazine-deck {
    grid-template-columns: minmax(0, 1.58fr) minmax(0, 1fr);
  }
  .home-featured {
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
  }
}
/* 两张黑胶封面共用一幅上下排列的原画，按钮、标题和加载状态均为原生控件。 */
.mode-deck {
  margin-top: 22px;
}
.mode-deck > button {
  --mode-tint: #eb205e;
  position: relative;
  isolation: isolate;
  text-align: left;
  overflow: hidden;
  min-height: clamp(150px, 14cqw, 192px);
  padding: clamp(18px, 2cqw, 28px) clamp(20px, 2.6cqw, 34px);
  border-radius: 16px;
  background: #190d19;
  box-shadow: inset 0 0 0 1px #ffffff12;
}
.mode-deck > .radar-tile {
  --mode-tint: #24ddc9;
  background: #031c28;
}
.mode-deck > button::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background:
    linear-gradient(90deg, #08061733 18%, #08061766 29%, transparent 48%),
    url('/images/vinyl-modes.jpg') top center / 100% 204% no-repeat;
}
.mode-deck > .radar-tile::before {
  background-position: bottom;
}
.liquid-win .mode-deck > button {
  border: 1px solid #ffffff38;
}
.liquid-win .mode-deck > button::before {
  box-shadow: inset 0 1px #ffffff45;
}
.mode-deck > button:focus-visible {
  outline: 2px solid white;
  outline-offset: 3px;
}
.mode-deck :deep(.mode-copy) {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  color: white;
  text-shadow: 0 2px 8px #0008;
}
.mode-deck :deep(.mode-copy b) {
  font-size: clamp(21px, 2.35cqw, 29px);
  line-height: 1.25;
  font-weight: 800;
  transform: skewX(-6deg);
  text-shadow: 2px 2px #0b0618;
}
.mode-deck :deep(.mode-copy small) {
  font-size: var(--item-title);
  color: #ffffffc9;
  line-height: 1.45;
}
.mode-deck :deep(.mode-action) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  border-radius: 99px;
  min-height: 34px;
  padding-inline: 15px;
  font-size: var(--item-title);
  font-weight: 650;
  text-shadow: none;
  margin-top: clamp(12px, 1.6cqw, 22px);
  background: var(--mode-tint);
  box-shadow: 2px 2px 0 #090419;
}
.mode-deck :deep(.mode-action .fill-current path) {
  fill: currentColor;
}
.mode-deck :deep(.radar-action) {
  color: #061e23;
}
.mode-deck > button:is(:hover, :focus-visible)::before {
  transform: scale(1.035);
}
.mode-deck > button:active :deep(.mode-action) {
  transform: scale(0.96);
}
.mode-deck > button:disabled {
  cursor: wait;
}
@media (prefers-reduced-motion: no-preference) {
  .modes-motion > button::before,
  .modes-motion :deep(.mode-action) {
    transition: transform 180ms ease;
  }
}
@container (min-width: 740px) {
  .mode-deck {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width: 739px) {
  .mode-deck > button {
    min-height: clamp(146px, 27cqw, 190px);
  }
}
@container (max-width: 380px) {
  .mode-deck > button {
    padding-inline: 14px;
  }
  .mode-deck > button::before {
    background-size:
      100% 100%,
      115% 204%;
    background-position:
      left,
      32% top;
  }
  .mode-deck > .radar-tile::before {
    background-position:
      left,
      32% bottom;
  }
}
/* tile 统一语言：20px 圆角、发丝边、顶部内高光与暗玻璃底，液态下换渐变并加强高光。 */
.tile {
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: 20px;
  background: rgb(255 255 255 / 4%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 6%);
  padding: 20px;
}
.liquid-win .tile {
  border-color: rgb(255 255 255 / 26%);
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 14%),
    rgb(255 255 255 / 5%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 30%);
}
.classic-home :deep(.deck-heading) {
  min-height: 28px;
  margin-bottom: 12px;
}
.classic-home :deep(.deck-more) {
  width: 24px;
  height: 24px;
}
/* 今日曲目卡片沿用首页区块间距。 */
.home-picks {
  margin-top: 16px;
}
.home-pick-list {
  display: grid;
  gap: 2px 20px;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
}
.home-pick-list :deep(.trow) {
  grid-template-columns: minmax(0, 1fr) 40px;
  --track-signal-x: 18px;
  --track-signal-bg: rgb(10 12 24 / 68%);
}
.home-pick-list :deep(.num),
.home-pick-list :deep(.alb) {
  display: none;
}
</style>
