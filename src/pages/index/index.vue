<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useIntervalFn, useNow } from '@vueuse/core'
import { useRoute } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import FeaturedBanner from '@/pages/index/components/featured-banner.vue'
import DailyPlaylist from '@/pages/index/components/daily-playlist.vue'
import DailyTile from '@/pages/index/components/daily-tile.vue'
import ChartTile from '@/pages/index/components/chart-tile.vue'
import ArtistTile from '@/pages/index/components/artist-tile.vue'
import RadioTile from '@/pages/index/components/radio-tile.vue'
import ListeningShelves from '@/pages/index/components/listening-shelves.vue'
import RecommendedAlbums from '@/pages/index/components/recommended-albums.vue'
import HeartbeatTile from '@/pages/index/components/heartbeat-tile.vue'
import RadarTile from '@/pages/index/components/radar-tile.vue'
import RecommendedPlaylists from '@/pages/index/components/recommended-playlists.vue'
import TrackRow from '@/components/player/TrackRow.vue'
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
import {
  catalogKey,
  platformNames,
  toSourceTrack,
} from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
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
defineProps<{ detail?: boolean }>()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks, profileTracks } = usePlayerStore()
const activePlatform = useActiveMusicPlatform()
useCatalogCapabilities('platforms')
const popularPlatform = computed(
  () =>
    onlineCatalogPlatforms.value.find(
      platform => platform === activePlatform.value
    ) ?? onlineCatalogPlatforms.value[0]
)
const neteaseHome = computed(() => popularPlatform.value === 'netease')
const neteaseCatalogAvailable = computed(() =>
  onlineCatalogPlatforms.value.includes('netease')
)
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
  () => (neteaseCatalogAvailable.value ? 'netease' : undefined),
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
const featuredPlaylists = computed(
  () => featuredFeed.value.data?.slice(0, 8) ?? []
)
// 榜单预览由首页持有，打开日推详情卸载卡片时仍保留已确认的榜单和空态。
const chart = useHomeFeed(
  day,
  popularPlatform,
  catalogVisible,
  readHomeChart,
  covered
)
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
const currentTrack = computed(() => tracks[state.idx]?.catalog)
// 当前曲目的目录键，供主打 tile 标出正在播放的那一首。
const currentKey = computed(() =>
  currentTrack.value ? catalogKey(currentTrack.value) : ''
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
// 日期行按本地日历组装：月日、星期与一句推荐语。
const dateline = computed(() => {
  const date = now.value
  return `${date.getMonth() + 1}月${date.getDate()}日 · 星期${'日一二三四五六'[date.getDay()]} · 今日推荐已为你备好`
})
// 同一份日推返回时沿用排序，切换身份或进入新一期才恢复平台顺序。
watch(
  [playlistDate, () => profile.value?.platform, () => profile.value?.userId],
  () => {
    state.sorts.daily = 'def'
  },
  { immediate: true, flush: 'sync' }
)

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
    .querySelector<HTMLElement>('[data-pl-name], [data-open-daily]')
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
        :current="currentTrack"
        @play="playDaily"
        @retry="playbackAccount ? account.retry++ : discovery.retry++"
      />
      <!-- 顶部条始终排在首位，加载、离线和切换账号都保留同一个入口与折叠迷你条。 -->
      <div
        v-else
        class="home-content"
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
        <!-- 宽窗心动和雷达共用一行，窄窗跟随卡片的阅读顺序。 -->
        <div class="home-featured">
          <!-- 今日主打与心动模式依次进入键盘导航。 -->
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
          <HeartbeatTile :seeds="dailyPicks" />
          <div class="home-featured-browse">
            <!-- 榜单和歌曲电台作为一组与今日主打对齐。 -->
            <ChartTile
              :platform="popularPlatform"
              :chart="chart.data?.chart"
              :phase="chartPhase"
              @retry="chart.retry++"
              @play="playPublic"
            />
            <RadioTile />
          </div>
          <RadarTile :seeds="dailyPicks" />
        </div>
        <!-- 发现歌单和歌手选听在两列下方使用整行宽度。 -->
        <div class="home-discovery">
          <!-- 网易云公开推荐歌单横滑区。 -->
          <RecommendedAlbums
            v-if="neteaseHome"
            platform="netease"
            heading="推荐歌单"
            featured
            :feed-label="showRecommendations ? '推荐歌单' : '热门歌单'"
            :source-label="showRecommendations ? undefined : '网易云热门精选'"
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
          <!-- 发现歌单横滑区：只展示当前平台，更多入口进入音乐库歌单。 -->
          <div
            v-if="!neteaseHome && popularPlatform"
            class="tile bento-rail"
          >
            <RecommendedAlbums
              :platform="popularPlatform"
              :playlists="popular.data ?? []"
              :loading="!catalogPlatformsReady || popular.loading"
              :failed="popular.failed"
              @retry="popular.retry++"
              @play-public="playPublic"
            />
          </div>
        </div>
        <!-- 今日曲目完整列表保留日推顺序，收进 tile 紧跟主区下方。 -->
        <section
          v-if="dailySongs.length"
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
              :key="catalogKey(song.catalog!) + '-' + position"
              :track="song"
              :number="position + 1"
              :active="
                !!currentTrack &&
                catalogKey(currentTrack) === catalogKey(song.catalog!)
              "
              :title="song.title + ' · ' + song.artist"
              @play="playDaily(position)"
            />
          </div>
        </section>
        <!-- 推荐歌单：网易云推荐接口的真实歌单，与发现区热门歌单分开成区。 -->
        <RecommendedPlaylists
          v-if="neteaseCatalogAvailable"
          :playlists="recommended.data ?? []"
          :loading="!catalogPlatformsReady || recommended.loading"
          :failed="recommended.failed || recommended.data === null"
          @retry="recommended.retry++"
        />
        <ListeningShelves
          :playlists="discovery.playlists"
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
/* 窄窗将两列依次堆叠，键盘顺序跟随画面顺序。 */
.home-featured,
.home-featured-browse,
.home-discovery {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
}
.home-featured,
.home-discovery {
  margin-top: 16px;
}
.home-featured > .tile:is(.heartbeat-tile, .radar-tile) {
  min-height: 190px;
}
@container (min-width: 800px) {
  .home-featured {
    grid-template-columns: minmax(0, 7fr) minmax(0, 5fr);
    grid-template-areas: 'daily browse' 'heartbeat radar';
  }
  .home-featured > .daily-tile {
    grid-area: daily;
  }
  .home-featured > .heartbeat-tile {
    grid-area: heartbeat;
  }
  .home-featured > .radar-tile {
    grid-area: radar;
  }
  .home-featured-browse {
    grid-area: browse;
    grid-template-rows: minmax(min-content, 1fr) auto;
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
/* 宽 tile 内的发现区去掉自带上边距，与 tile 内边距对齐。 */
.bento-rail :deep(.feat-head) {
  margin: 0 2px 16px;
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
}
.home-pick-list :deep(.num),
.home-pick-list :deep(.alb) {
  display: none;
}
</style>
