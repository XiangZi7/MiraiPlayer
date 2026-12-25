<script setup lang="ts">
import { computed, reactive, toRefs, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import {
  getNeteaseRecentCollections,
  getNeteaseRecentHistory,
  getRecentHistoryResources,
  type RecentHistoryCollection,
  type RecentHistoryItem,
  type RecentHistoryResourceKind,
} from '@/api/recent-history'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import TrackList from '@/components/player/TrackList.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import {
  recentHistoryPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { toSourceTrack } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { usePlayerStore } from '@/stores/player'

const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
useCatalogCapabilities('recentHistory')
const { recent } = toRefs(state)
const sources = computed(() => [
  { value: 'device', label: t('recent.device') },
  { value: 'netease', label: t('recent.account') },
])
const kinds = computed(
  () =>
    [
      { value: 'track', label: t('recent.songs') },
      { value: 'album', label: t('nav.album') },
      { value: 'playlist', label: t('nav.playlist') },
    ] as const
)
const view = reactive({
  // 默认显示本机历史，平台记录必须主动切换后才读取。
  source: 'device' as 'device' | 'netease',
  // 只显示网关明确公布的专辑与歌单类型。
  availableKinds: null as RecentHistoryResourceKind[] | null,
  // 记录用户主动选择的账号历史类别。
  kind: 'track' as 'track' | RecentHistoryResourceKind,
  // 当前授权账号的歌曲只在本页有效。
  items: [] as RecentHistoryItem[],
  // 当前类别的专辑或歌单只在本页有效。
  collections: [] as RecentHistoryCollection[],
  // 授权和请求错误独立显示，在切回本机时清空。
  phase: 'idle' as 'idle' | 'loading' | 'failed' | 'permission',
  // 重试仅重新请求当前平台历史。
  retry: 0,
})
const { source, phase, retry } = toRefs(view)
const historySupported = computed(() =>
  recentHistoryPlatforms.value.includes('netease')
)
const showPlatform = computed(
  () => historySupported.value && view.source === 'netease'
)
const accountId = computed(() =>
  playbackAccount.value?.history ? playbackAccount.value.userId : undefined
)
const kindOptions = computed(() =>
  kinds.value.filter(
    option =>
      option.value === 'track' || view.availableKinds?.includes(option.value)
  )
)
const activeKind = computed(() =>
  kindOptions.value.some(option => option.value === view.kind)
    ? view.kind
    : 'track'
)
const historyScope = computed(
  () => `${accountId.value ?? ''}:${playbackRevision.value}`
)
const visible = computed(() => route.meta.playerPage === 'recent')
// 只复用当前账号、授权版本和类别刚刚成功读取的历史。
let lastResult: { key: string; expires: number } | undefined
const date = computed(
  () =>
    new Intl.DateTimeFormat(locale.value, {
      dateStyle: 'short',
      timeStyle: 'short',
    })
)

// 使用平台给出的播放时间，缺失或无效值保留为空。
function playbackDate(value: number | null): string {
  return typeof value === 'number' &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 253402300799999
    ? date.value.format(value)
    : ''
}

const sourceRows = computed(() =>
  view.items.map(({ track, playedAt }) => {
    const row = toSourceTrack(track)
    const played = playbackDate(playedAt)
    if (played)
      row.subtitle = [row.subtitle, t('recent.played', { date: played })]
        .filter(Boolean)
        .join(' · ')
    return row
  })
)
const rowIndices = computed(() => sourceRows.value.map((_, index) => index))
const collectionRows = computed(() =>
  view.collections.map(item => {
    const played = playbackDate(item.playedAt)
    return {
      ...item,
      played,
      dateTime:
        played && item.playedAt !== null
          ? new Date(item.playedAt).toISOString()
          : undefined,
      location:
        activeKind.value === 'album'
          ? { path: '/album', query: { platform: 'netease', id: item.id } }
          : { name: 'discovery', params: { platform: 'netease', id: item.id } },
    }
  })
)

// 用户打开账号视图后探测可用类别，旧网关仍可显示原有歌曲记录。
watch(
  [showPlatform, visible],
  async ([show, opened], _, onCleanup) => {
    if (!show || !opened || view.availableKinds !== null) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const response = await getRecentHistoryResources(
        AbortSignal.any([request.signal, AbortSignal.timeout(2_200)])
      )
      if (request.signal.aborted || !Array.isArray(response)) return
      const declared = response.find(row => row?.platform === 'netease')?.kinds
      view.availableKinds = Array.isArray(declared) ? declared : []
    } catch (error) {
      if (
        !request.signal.aborted &&
        error instanceof Error &&
        error.name === 'route_not_found'
      )
        view.availableKinds = []
    }
  },
  { immediate: true, flush: 'sync' }
)

// 来源或授权改变时立即清除私有记录；短时间返回相同类别时保留分页和内容。
watch(
  [
    showPlatform,
    accountId,
    playbackRevision,
    visible,
    activeKind,
    () => view.retry,
  ],
  async ([show, uid, revision, opened, kind, retry], _, onCleanup) => {
    const key = JSON.stringify([uid, revision, kind, retry])
    if (
      show &&
      uid &&
      lastResult?.key === key &&
      (!opened || Date.now() < lastResult.expires)
    )
      return
    const sameResult = lastResult?.key === key
    lastResult = undefined
    view.items = []
    view.collections = []
    view.phase = 'idle'
    if (!show || !opened) return
    if (!uid) {
      view.phase = 'permission'
      return
    }
    const request = new AbortController()
    onCleanup(() => request.abort())
    view.phase = 'loading'
    try {
      if (kind === 'track') {
        if (!sameResult) state.pg['netease-recent'] = 1
        const response = await getNeteaseRecentHistory(request.signal)
        if (request.signal.aborted) return
        if (response?.platform !== 'netease' || !Array.isArray(response.items))
          throw new Error('最近播放响应无效')
        view.items = response.items.filter(
          item => item?.track?.platform === 'netease'
        )
      } else {
        const response = await getNeteaseRecentCollections(kind, request.signal)
        if (request.signal.aborted) return
        if (response?.platform !== 'netease' || !Array.isArray(response.items))
          throw new Error('最近播放响应无效')
        view.collections = response.items.filter(
          item =>
            item &&
            typeof item.id === 'string' &&
            /^[1-9][0-9]{0,19}$/.test(item.id) &&
            typeof item.title === 'string' &&
            item.title.trim()
        )
      }
      lastResult = { key, expires: Date.now() + 60_000 }
      view.phase = 'idle'
    } catch (error) {
      if (!request.signal.aborted)
        view.phase =
          error instanceof Error &&
          [
            'history_scope_required',
            'playback_session_expired',
            'login_required',
          ].includes(error.name)
            ? 'permission'
            : 'failed'
    }
  },
  { immediate: true, flush: 'sync' }
)

// 切换来源时保留原来的本机排序和分页。
function chooseSource(value: string): void {
  if (value === 'device' || value === 'netease') view.source = value
}

// 只允许切换到当前网关已经公布的账号历史类别。
function chooseKind(value: string): void {
  const option = kindOptions.value.find(kind => kind.value === value)
  if (option) view.kind = option.value
}

// 打开账号登录弹窗，通过平台扫码申请最近播放权限。
function authorizeHistory(): void {
  void router.push({
    path: '/connect',
    query: { platform: 'netease', account: 'recent' },
  })
}

// 只有用户点播时才登记平台曲目，浏览历史不会导入本机歌单。
function playHistory(index: number, order: number[]): void {
  if (
    !showPlatform.value ||
    !accountId.value ||
    activeKind.value !== 'track' ||
    !view.items[index]
  )
    return
  const position = order.indexOf(index)
  const tracks = order.flatMap(key =>
    view.items[key] ? [view.items[key].track] : []
  )
  if (position < 0 || tracks.length !== order.length) return
  const queue = registerCatalogTracks(tracks)
  if (queue[position] !== undefined)
    controller()?.playTracks(queue, queue[position])
}
</script>

<template>
  <!-- recent 页面：保留原稿内容区域与交互顺序。 -->
  <div
    class="page-panel hidden h-full"
    data-panel="recent"
  >
    <div class="flex h-full min-h-0 flex-col">
      <!-- 页头波普点缀：与详情页同一半调配方，只铺标签条与工具栏一带。 -->
      <div class="lib-pop-head">
        <span
          class="lib-pop-dots pop-halftone"
          aria-hidden="true"
        />
        <!-- 页面分类与排序组件：复用公共标签条和原稿滑动胶囊。 -->
        <LibraryTabs flush />
        <!-- 紧凑工具栏：排序与清空历史共用一行，不重复页面标题。 -->
        <div
          v-if="historySupported || recent.length"
          class="sortbar mt-3 mb-1 flex flex-none flex-wrap items-center gap-3"
        >
          <SlidingTabs
            v-if="historySupported"
            class="set-seg inline-flex"
            arrow-navigation
            kind="segment"
            role="group"
            :aria-label="t('recent.source')"
            :model-value="source"
            :options="sources"
            @update:model-value="chooseSource"
          />
          <!-- 仅在网易云账号视图显示网关已声明的歌曲、专辑与歌单选择。 -->
          <SlidingTabs
            v-if="showPlatform && kindOptions.length > 1"
            class="set-seg inline-flex"
            arrow-navigation
            kind="segment"
            role="group"
            :aria-label="t('recent.kind')"
            :model-value="activeKind"
            :options="kindOptions"
            @update:model-value="chooseKind"
          />
          <PlayerTabs
            v-if="!showPlatform && recent.length"
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            :aria-label="t('recent.sort')"
            hook="data-sort"
            :options="[
              { label: t('recent.default'), value: 'recent:def' },
              { label: t('recent.songTitle'), value: 'recent:title' },
              { label: t('nav.artist'), value: 'recent:artist' },
              { label: t('recent.duration'), value: 'recent:dur' },
            ]"
          />
          <BaseButton
            v-if="!showPlatform && recent.length"
            class="clear-btn ml-auto min-h-[28px] flex-none rounded-full p-[6px_13px] text-[11.5px] font-extrabold"
            data-clear-recent
            type="button"
            >{{ t('recent.clear') }}</BaseButton
          >
        </div>
      </div>
      <Transition
        name="recent-source"
        mode="out-in"
        :css="state.settings.motion"
      >
        <div
          v-if="showPlatform"
          key="netease"
          class="flex min-h-0 flex-1 flex-col"
          data-netease-recent
        >
          <!-- 类别切换淡出旧内容，账号授权变化时直接移除原视图。 -->
          <Transition
            :key="historyScope"
            name="recent-source"
            mode="out-in"
            :css="state.settings.motion"
          >
            <div
              v-if="phase !== 'idle'"
              key="status"
              class="grid min-h-0 flex-1 place-items-center px-4 text-center text-[13px]"
            >
              <p
                v-if="phase === 'loading'"
                role="status"
              >
                {{ t('recent.loading') }}
              </p>
              <div
                v-else-if="phase === 'permission'"
                class="grid justify-items-center gap-3"
              >
                <p class="text-white/70">{{ t('recent.permissionHint') }}</p>
                <BaseButton
                  class="clear-btn min-h-8 rounded-full px-4"
                  @click="authorizeHistory"
                  >{{ t('recent.authorize') }}</BaseButton
                >
              </div>
              <div
                v-else
                class="grid justify-items-center gap-3"
              >
                <p
                  class="text-white/70"
                  role="status"
                >
                  {{ t('recent.failed') }}
                </p>
                <BaseButton
                  class="clear-btn min-h-8 rounded-full px-4"
                  @click="retry++"
                  >{{ t('common.reload') }}</BaseButton
                >
              </div>
            </div>
            <!-- 歌曲沿用可点播列表；浏览专辑或歌单时只进入对应详情。 -->
            <TrackList
              v-else-if="activeKind === 'track'"
              key="track"
              :indices="rowIndices"
              :source-tracks="sourceRows"
              list-key="netease-recent"
              fit-height
              empty-icon="history"
              :empty="t('recent.emptyTracks')"
              @play-source="playHistory"
            />
            <div
              v-else
              :key="activeKind"
              class="panel-scroll min-h-0 flex-1 overflow-y-auto"
            >
              <div
                v-if="!collectionRows.length"
                class="grid h-full place-items-center px-4 text-center text-[13px] text-white/70"
              >
                <p role="status">
                  {{
                    t(
                      activeKind === 'album'
                        ? 'recent.emptyAlbums'
                        : 'recent.emptyPlaylists'
                    )
                  }}
                </p>
              </div>
              <ul
                v-else
                class="grid gap-0.5 px-1 py-2"
                :aria-label="
                  t(
                    activeKind === 'album'
                      ? 'recent.albumsList'
                      : 'recent.playlistsList'
                  )
                "
              >
                <li
                  v-for="(item, position) in collectionRows"
                  :key="item.id + ':' + position"
                  class="min-w-0"
                >
                  <RouterLink
                    :to="item.location"
                    class="recent-resource flex min-w-0 items-center gap-3 rounded-xl px-2 py-1.5 text-left text-inherit hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/80"
                    data-recent-collection
                  >
                    <CoverThumbnail
                      :src="item.coverUrl || ''"
                      :size="40"
                      class="size-10 flex-none rounded-lg object-cover"
                      alt=""
                      loading="lazy"
                    />
                    <span class="flex min-w-0 flex-col">
                      <span
                        class="truncate text-[13px] font-semibold"
                        :title="item.title"
                        >{{ item.title }}</span
                      >
                      <time
                        v-if="item.played"
                        class="text-[11.5px] text-white/65"
                        :datetime="item.dateTime"
                        >{{ t('recent.played', { date: item.played }) }}</time
                      >
                      <span
                        v-else
                        class="text-[11.5px] text-white/65"
                        >{{ t('recent.unknownTime') }}</span
                      >
                    </span>
                  </RouterLink>
                </li>
              </ul>
            </div>
          </Transition>
        </div>
        <TrackList
          v-else
          key="device"
          :indices="recent"
          list-key="recent"
          number-by-position
          fit-height
          empty-icon="history"
          empty-art="/images/pop-radio.webp"
          :empty="t('recent.emptyDevice')"
        >
          <template #empty-action>
            <!-- 没有本机记录时直接进入每日推荐。 -->
            <BaseButton
              class="empty-action"
              @click="controller()?.navigate('daily')"
              >{{ t('recent.explore') }}</BaseButton
            >
          </template>
        </TrackList>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
/* 页头半调点阵：与歌手详情页同一配方（点阵色 9%、同尺寸），只铺页头带。 */
.lib-pop-head {
  position: relative;
}
.lib-pop-dots {
  position: absolute;
  inset: -4px -8px;
  --pop-halftone-color: rgb(255 255 255 / 9%);
}
.lib-pop-head > :not(.lib-pop-dots) {
  position: relative;
}
.recent-source-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .recent-source-enter-active,
  .recent-source-leave-active {
    transition: opacity 170ms ease;
  }
  .recent-source-enter-from,
  .recent-source-leave-to {
    opacity: 0;
  }
}
</style>
