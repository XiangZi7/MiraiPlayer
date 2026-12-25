<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  useRoute,
  useRouter,
  type RouteLocationNormalizedLoaded,
} from 'vue-router'
import type { MusicPlatform } from '@/api'
import {
  chartRouteUnavailable,
  getChartPeriods,
  getCharts,
  getChartTracks,
  type ChartPeriod,
  type ChartSummary,
  type ChartTrackPage,
} from '@/api/charts'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import TrackTableHeader from '@/components/player/TrackTableHeader.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import { useActiveMusicPlatform } from '@/composables/useActiveMusicPlatform'
import {
  catalogPlatformsReady,
  onlineCatalogPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { catalogPageFreshnessMs } from '@/constants/music'
import {
  defaultCover,
  platformNames,
  toSourceTrack,
} from '@/services/player/catalog'
import { catalogPlaybackKey } from '@/services/player/preferences'
import { usePlayerStore } from '@/stores/player'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const activePlatform = useActiveMusicPlatform()
useCatalogCapabilities('platforms')
const pageSize = 20
const visiblePeriodLimit = 48
const active = computed(() => route.name === 'charts')
// 缓存页只消费自己的地址，离开后其它页的 ID 和期号不改变当前页码。
const chartRoute = computed<RouteLocationNormalizedLoaded | undefined>(
  previous => (active.value ? router.currentRoute.value : previous)
)
const platform = computed<MusicPlatform | undefined>(previous => {
  if (!active.value) return previous
  const requested = chartRoute.value?.params.platform || activePlatform.value
  return (
    onlineCatalogPlatforms.value.find(source => source === requested) ??
    onlineCatalogPlatforms.value[0]
  )
})
const platformOptions = computed(() =>
  onlineCatalogPlatforms.value.map(source => ({
    value: source,
    label: platformNames[source],
  }))
)
const directory = reactive({
  // 目录只在所属的平台上可选，换站时立即释放旧目录。
  platform: undefined as MusicPlatform | undefined,
  // 来源确认的榜单顺序与展示资料。
  charts: [] as ChartSummary[],
  // 旧网关、加载和上游失败有各自的状态。
  phase: 'loading' as 'loading' | 'ready' | 'unsupported' | 'failed',
  // 手动重试目录请求。
  retry: 0,
})
const view = reactive({
  // 当前所选榜单独立于其它页面的分页。
  page: 1,
  // 只保留经过身份与期次核对的最近一页。
  result: null as ChartTrackPage | null,
  // 第一次打开当前榜单时记录实际期号，翻页时保持同一期。
  pinnedPeriod: undefined as string | undefined,
  // 历史期数只使用平台明确返回的选项。
  periods: [] as ChartPeriod[],
  // 长期次目录按期号和平台标签筛选，弹层只展示有限的匹配项。
  periodQuery: '',
  // 曲目请求的加载及错误状态与历史目录独立。
  phase: 'loading' as
    'loading' | 'ready' | 'unsupported' | 'failed' | 'updated',
  // 当前榜单失败时重新获取曲目。
  retry: 0,
})
const chart = computed(() => {
  if (directory.platform !== platform.value) return undefined
  const params = chartRoute.value?.params
  const requested =
    params?.platform && params.platform !== platform.value
      ? undefined
      : params?.id
  return requested
    ? directory.charts.find(item => item.id === requested)
    : directory.charts[0]
})
const explicitPeriod = computed(() => {
  const value = chartRoute.value?.query.period
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
    ? value
    : undefined
})
const chartOptions = computed(() =>
  directory.charts.map(item => ({
    value: item.id,
    label: item.title,
    detail: item.updateLabel || undefined,
  }))
)
const pastPeriods = computed(() =>
  view.periods.filter(period => !period.isCurrent)
)
const matchingPeriods = computed(() => {
  const query = view.periodQuery.normalize('NFKC').trim().toLowerCase()
  if (!query) return pastPeriods.value
  return pastPeriods.value.filter(item =>
    `${item.label} ${item.id}`.normalize('NFKC').toLowerCase().includes(query)
  )
})
const selectedPeriod = computed(() =>
  explicitPeriod.value &&
  !view.periods.some(
    period => period.isCurrent && period.id === explicitPeriod.value
  )
    ? explicitPeriod.value
    : ''
)
const periodOptions = computed(() => {
  if (!pastPeriods.value.length) return []
  const options = matchingPeriods.value.slice(0, visiblePeriodLimit)
  const current = pastPeriods.value.find(
    item => item.id === selectedPeriod.value
  )
  if (current && !options.includes(current)) options.push(current)
  return [
    {
      value: '',
      label:
        view.periods.find(period => period.isCurrent)?.label ||
        t('charts.current'),
    },
    ...options.map(period => ({ value: period.id, label: period.label })),
  ]
})
const result = computed(() =>
  view.result?.pageNum === view.page ? view.result : null
)
const rows = computed(
  () =>
    result.value?.tracks.map(row => ({
      rank: row.rank,
      track: toSourceTrack(row.track),
    })) ?? []
)
const pages = computed(() => {
  const previous = view.result
  if (!previous) return view.page
  if (!previous.hasMore) return previous.pageNum
  return Math.max(
    previous.pageNum + 1,
    Math.ceil((previous.total ?? 0) / pageSize)
  )
})
const detail = computed(() => result.value?.chart ?? chart.value)
const updateLabel = computed(() =>
  explicitPeriod.value
    ? view.periods.find(period => period.id === explicitPeriod.value)?.label ||
      detail.value?.updateLabel
    : detail.value?.updateLabel
)

let directoryUntil = 0
let periodsUntil = 0
let tracksUntil = 0
let periodsKey = ''
// 返回近期浏览的平台时直接使用已确认的目录，失败仍可以原位重试。
watch(
  [platform, catalogPlatformsReady, active, () => directory.retry],
  async ([source, ready, show], _, onCleanup) => {
    if (!ready || !show) return
    if (directory.platform === source && Date.now() < directoryUntil) return
    directoryUntil = 0
    if (directory.platform !== source) directory.charts = []
    directory.platform = source
    directory.phase = source ? 'loading' : 'ready'
    if (!source) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const charts = await getCharts(source, request.signal)
      if (request.signal.aborted) return
      directory.charts = charts ?? []
      directory.phase = charts ? 'ready' : 'unsupported'
      directoryUntil = Date.now() + catalogPageFreshnessMs
    } catch {
      if (!request.signal.aborted) directory.phase = 'failed'
    }
  },
  { immediate: true, flush: 'sync' }
)

// 切换榜单时清理旧曲目、期次与页码，目录同榜更新不会打断当前曲目。
watch(
  [platform, () => chart.value?.id, explicitPeriod],
  () => {
    tracksUntil = 0
    view.page = 1
    view.result = null
    view.pinnedPeriod = undefined
  },
  { flush: 'sync' }
)

// 平台没有历史期次接口时，仍可正常浏览当前榜单。
watch(
  [platform, () => chart.value?.id, active],
  async ([source, id, show], _, onCleanup) => {
    if (!show || !source || !id) return
    const key = source + ':' + id
    if (periodsKey === key && Date.now() < periodsUntil) return
    view.periods = []
    view.periodQuery = ''
    periodsKey = key
    periodsUntil = 0
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const periods = await getChartPeriods(source, id, request.signal)
      if (!request.signal.aborted) {
        view.periods = periods
        periodsUntil = Date.now() + catalogPageFreshnessMs
      }
    } catch {
      // 历史目录暂不可用时，曲目请求和当前榜单保持独立。
    }
  },
  { immediate: true }
)

// 翻页只消费当前上下文的单页结果；发现平台已换期时请用户重新打开最新一期。
watch(
  [
    platform,
    () => chart.value?.id,
    explicitPeriod,
    () => view.page,
    () => view.retry,
    active,
  ],
  async ([source, id, period, number, , show], _, onCleanup) => {
    if (!source || !id || !show) return
    if (
      view.phase === 'ready' &&
      view.result?.pageNum === number &&
      Date.now() < tracksUntil
    )
      return
    tracksUntil = 0
    const request = new AbortController()
    onCleanup(() => request.abort())
    view.phase = 'loading'
    const pin = view.pinnedPeriod
    const requestedPeriod =
      period || (view.periods.some(item => item.id === pin) ? pin : undefined)
    try {
      const page = await getChartTracks(
        source,
        id,
        number,
        pageSize,
        request.signal,
        requestedPeriod
      )
      if (request.signal.aborted) return
      if (!period && pin && page.periodId !== pin) {
        view.phase = 'updated'
        return
      }
      view.pinnedPeriod = page.periodId ?? undefined
      view.result = page
      view.phase = 'ready'
      tracksUntil = Date.now() + catalogPageFreshnessMs
    } catch (error) {
      if (!request.signal.aborted)
        view.phase = chartRouteUnavailable(error) ? 'unsupported' : 'failed'
    }
  },
  { immediate: true }
)

// 切换平台、榜单与期次时形成可返回的播放器路由，初次进入保留平台目录默认选择。
function openChart(source: MusicPlatform, id?: string, period?: string): void {
  const path = router.resolve({
    name: 'charts',
    params: { platform: source, id },
    query: period ? { period } : {},
  }).fullPath
  if (path !== route.fullPath)
    controller()?.navigate('charts', undefined, false, path)
}

// 只接受当前目录已公布的平台，键盘和点击共用同一导航。
function selectPlatform(value: string): void {
  const source = onlineCatalogPlatforms.value.find(item => item === value)
  if (source && source !== platform.value) openChart(source)
}

// 当前选择器只改变榜单，上一场榜单的历史期数不跨榜使用。
function selectChart(id: string): void {
  if (platform.value && chart.value?.id !== id) openChart(platform.value, id)
}

// 收藏的历史编号由平台验证，当前会话可以回到无期号的实时入口。
function selectPeriod(id: string): void {
  if (platform.value && chart.value)
    openChart(platform.value, chart.value.id, id || undefined)
}

// 重试当前目录；换期后的重试回到最新页并解除旧期号约束。
function retryTracks(): void {
  if (view.phase === 'updated') {
    view.result = null
    view.pinnedPeriod = undefined
    view.page = 1
  }
  view.retry++
}

// 只有用户点播才登记本页曲目，队列沿用上游名次对应的顺序。
function playPage(position = 0): void {
  if (view.phase !== 'ready' || !result.value) return
  const indices = registerCatalogTracks(
    result.value.tracks.map(row => row.track)
  )
  const index = indices[position]
  if (index !== undefined) controller()?.playTracks(indices, index)
}

// 根据真实曲目身份高亮播放行，避免酷狗同哈希不同发行版本串行。
function isPlayingRow(source: ReturnType<typeof toSourceTrack>): boolean {
  const current = tracks[state.idx]?.catalog
  return !!(
    current &&
    source.catalog &&
    catalogPlaybackKey(current) === catalogPlaybackKey(source.catalog)
  )
}

// 淡出旧榜单时立即退出交互，避免按键进入已经被替换的曲目。
function disableLeavingRows(element: Element): void {
  element.setAttribute('inert', '')
}
</script>

<template>
  <div
    class="page-panel hidden h-full"
    data-panel="charts"
  >
    <section
      class="charts-page flex h-full min-h-0 flex-col gap-4"
      aria-labelledby="charts-title"
    >
      <!-- 榜单页标题与平台切换沿用播放器的滑动胶囊。 -->
      <header class="np-safe-header flex min-w-0 flex-wrap items-center justify-between gap-3">
        <h2
          id="charts-title"
          class="m-0 text-2xl font-extrabold"
        >
          {{ t('nav.charts') }}
        </h2>
        <SlidingTabs
          v-if="platformOptions.length > 1"
          :model-value="platform ?? ''"
          :options="platformOptions"
          class="sort-seg inline-flex flex-wrap gap-[3px] rounded-full p-[3px]"
          kind="segment"
          role="group"
          :aria-label="t('charts.platform')"
          data-chart-platform
          @update:model-value="selectPlatform"
        />
      </header>
      <!-- 榜单封面、期次与点播留在曲目区上方，翻页工具贴紧滚动区下沿。 -->
      <div class="tile charts-shell flex min-h-0 flex-1 flex-col">
        <div
          v-if="directory.phase !== 'ready' || !chart"
          class="chart-message"
          role="status"
          :aria-busy="directory.phase === 'loading'"
        >
          <p v-if="directory.phase === 'loading'">
            {{ t('charts.loadingDirectory') }}
          </p>
          <p v-else-if="directory.phase === 'unsupported'">
            {{ t('charts.unsupportedDirectory') }}
          </p>
          <template v-else-if="directory.phase === 'failed'">
            <p>{{ t('charts.failedDirectory') }}</p>
            <BaseButton
              class="chart-action"
              @click="directory.retry++"
              >{{ t('common.retry') }}</BaseButton
            >
          </template>
          <p v-else-if="directory.charts.length">
            {{ t('charts.chartMissing') }}
          </p>
          <p v-else>{{ t('charts.emptyDirectory') }}</p>
          <BaseButton
            v-if="
              directory.phase === 'ready' && directory.charts.length && platform
            "
            class="chart-action"
            @click="openChart(platform)"
            >{{ t('charts.backToDirectory') }}</BaseButton
          >
        </div>
        <template v-else>
          <!-- 榜单与历史期次选择共用玻璃菜单，弹层由窗口根层定位。 -->
          <div class="chart-filters flex min-w-0 flex-wrap items-center gap-3">
            <BaseChoiceMenu
              :label="t('nav.charts')"
              :value="chart.id"
              :options="chartOptions"
              :context-key="platform"
              :motion="state.settings.motion"
              variant="field"
              data-chart-select
              @select="selectChart"
            />
            <BaseChoiceMenu
              v-if="periodOptions.length"
              :label="t('charts.period')"
              :value="selectedPeriod"
              :options="periodOptions"
              :context-key="platform + ':' + chart.id"
              :motion="state.settings.motion"
              variant="field"
              data-chart-period
              @select="selectPeriod"
            />
            <div
              v-if="pastPeriods.length > visiblePeriodLimit"
              class="min-w-0"
            >
              <input
                v-model="view.periodQuery"
                type="search"
                :aria-label="t('charts.filterPeriods')"
                :placeholder="t('charts.filterPeriods')"
                class="chart-period-search"
                data-chart-period-search
              />
              <span
                v-if="view.periodQuery && !matchingPeriods.length"
                class="sr-only"
                role="status"
                >{{ t('charts.noMatchingPeriods') }}</span
              >
            </div>
          </div>
          <!-- 当前榜单展示平台提供的标题、更新时间及可核实的大小。 -->
          <header
            v-if="detail"
            class="chart-heading my-4 flex min-w-0 items-center gap-4"
          >
            <CoverThumbnail
              class="chart-cover size-[72px] shrink-0 rounded-xl"
              :src="detail.coverUrl || defaultCover"
              :size="92"
              alt=""
            />
            <div class="min-w-0 flex-1">
              <h3
                class="m-0 truncate text-xl font-bold"
                :title="detail.title"
                data-chart-title
              >
                {{ detail.title }}
              </h3>
              <p
                v-if="updateLabel || detail.trackCount != null"
                class="my-1 text-xs text-white/70"
                data-chart-updated
              >
                <span v-if="updateLabel">{{ updateLabel }}</span>
                <span v-if="updateLabel && detail.trackCount != null"> · </span>
                <span v-if="detail.trackCount != null">{{
                  t('charts.trackCount', detail.trackCount)
                }}</span>
              </p>
              <p
                v-if="detail.description"
                class="m-0 line-clamp-2 text-sm/5 text-white/75"
                :title="detail.description"
              >
                {{ detail.description }}
              </p>
            </div>
            <BaseButton
              class="chart-action shrink-0"
              :disabled="view.phase !== 'ready' || !rows.length"
              @click="playPage()"
              >{{ t('charts.playPage') }}</BaseButton
            >
          </header>
          <!-- 榜单列表显示平台名次而不是浏览位置，键盘点播沿用共用曲目行。 -->
          <div
            class="chart-scroll panel-scroll min-h-0 flex-1"
            :aria-busy="view.phase === 'loading'"
          >
            <Transition
              name="chart-swap"
              mode="out-in"
              :css="state.settings.motion"
              @before-leave="disableLeavingRows"
            >
              <div
                v-if="view.phase === 'ready' && rows.length"
                :key="chart.id + ':' + (explicitPeriod || '') + ':' + view.page"
                data-chart-tracks
              >
                <TrackTableHeader />
                <TrackRow
                  v-for="(row, position) in rows"
                  :key="row.rank + ':' + position"
                  :track="row.track"
                  :number="row.rank"
                  :active="isPlayingRow(row.track)"
                  :data-chart-rank="row.rank"
                  @play="playPage(position)"
                />
              </div>
              <div
                v-else
                :key="view.phase"
                class="chart-message"
                role="status"
              >
                <p v-if="view.phase === 'loading'">
                  {{ t('charts.loadingTracks') }}
                </p>
                <p v-else-if="view.phase === 'ready'">
                  {{ t('charts.emptyTracks') }}
                </p>
                <p v-else-if="view.phase === 'unsupported'">
                  {{ t('charts.unsupportedTracks') }}
                </p>
                <template v-else>
                  <p>
                    {{
                      t(
                        view.phase === 'updated'
                          ? 'charts.chartUpdated'
                          : 'charts.failedTracks'
                      )
                    }}
                  </p>
                  <BaseButton
                    class="chart-action"
                    @click="retryTracks"
                    >{{ t('common.retry') }}</BaseButton
                  >
                </template>
              </div>
            </Transition>
          </div>
          <!-- 有后续页时显示共用分页，翻页过程中锁定操作区。 -->
          <footer
            v-if="pages > 1"
            class="panel-actions justify-center"
          >
            <PaginationBar
              v-model:current="view.page"
              page-key="chart-tracks"
              :page-count="pages"
              :page-size="pageSize"
              :total="view.result?.total"
              :loading="view.phase === 'loading'"
              compact
            />
          </footer>
        </template>
      </div>
    </section>
  </div>
</template>

<style scoped>
.charts-shell {
  min-height: 260px;
}
.chart-filters > [data-chart-select],
.chart-filters > [data-chart-period] {
  max-width: min(100%, 255px);
}
.chart-period-search {
  width: min(100%, 150px);
  min-height: 36px;
  padding: 0 10px;
  border: 1px solid rgb(255 255 255 / 17%);
  border-radius: 9px;
  background: rgb(255 255 255 / 5%);
  font-size: 12px;
}
.liquid-win .chart-period-search {
  border-color: rgb(255 255 255 / 26%);
}
.chart-period-search:focus-visible {
  outline: 2px solid rgb(255 255 255 / 85%);
  outline-offset: 2px;
}
.chart-scroll {
  min-height: 130px;
}
.chart-message {
  display: grid;
  min-height: 130px;
  flex: 1;
  place-content: center;
  justify-items: center;
  gap: 10px;
  padding: 20px 10px;
  text-align: center;
  color: rgb(255 255 255 / 72%);
  font-size: 13px;
}
.chart-message p {
  margin: 0;
}
.chart-action {
  min-height: 34px;
  padding: 5px 13px;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 999px;
  background: rgb(255 255 255 / 7%);
  color: inherit;
  font-size: 12px;
  font-weight: 700;
}
.liquid-win .chart-action {
  border-color: rgb(255 255 255 / 32%);
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 18%),
    rgb(255 255 255 / 5%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 28%);
}
.chart-action:enabled:hover {
  background-color: rgb(255 255 255 / 13%);
}
.chart-action:focus-visible {
  outline: 2px solid rgb(255 255 255 / 85%);
  outline-offset: 2px;
}
.chart-action:disabled {
  opacity: 0.55;
}
.chart-swap-enter-active,
.chart-swap-leave-active {
  transition: opacity 170ms ease;
}
.chart-swap-enter-from,
.chart-swap-leave-to {
  opacity: 0;
}
.chart-swap-leave-active {
  pointer-events: none;
}
@media (max-width: 750px) {
  .chart-heading {
    flex-wrap: wrap;
    gap: 10px;
  }
  .chart-cover {
    width: 56px;
    height: 56px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .chart-swap-enter-active,
  .chart-swap-leave-active {
    transition: none;
  }
}
</style>
