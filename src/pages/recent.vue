<script setup lang="ts">
import { computed, reactive, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { getNeteaseRecentHistory, type RecentHistoryItem } from '@/api/recent-history'
import BaseButton from '@/components/ui/BaseButton.vue'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import TrackList from '@/components/player/TrackList.vue'
import { recentHistoryPlatforms, useCatalogCapabilities } from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { toSourceTrack } from '@/services/player/catalog'
import { playbackAccount, playbackRevision } from '@/services/player/playback-session'
import { usePlayerStore } from '@/stores/player'

const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const route = useRoute()
const router = useRouter()
useCatalogCapabilities('recentHistory')
const { recent } = toRefs(state)
const sources = [{ value: 'device', label: '本机' }, { value: 'netease', label: '网易云账号' }] as const
const view = reactive({
  // 默认显示本机历史，平台记录必须主动切换后才读取。
  source: 'device' as 'device' | 'netease',
  // 只在当前可用账号下的页面会话保存平台返回的记录。
  items: [] as RecentHistoryItem[],
  // 授权和请求错误独立显示，在切回本机时清空。
  phase: 'idle' as 'idle' | 'loading' | 'failed' | 'permission',
  // 重试仅重新请求当前平台历史。
  retry: 0,
})
const historySupported = computed(() => recentHistoryPlatforms.value.includes('netease'))
const showPlatform = computed(() => historySupported.value && view.source === 'netease')
const accountId = computed(() => playbackAccount.value?.history ? playbackAccount.value.userId : undefined)
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
const sourceRows = computed(() => view.items.map(({ track, playedAt }) => {
  const row = toSourceTrack(track)
  if (typeof playedAt === 'number' && Number.isFinite(playedAt) && playedAt > 0 && playedAt <= 8.64e15) {
    const played = '播放于 ' + date.format(playedAt)
    row.subtitle = [row.subtitle, played].filter(Boolean).join(' · ')
  }
  return row
}))
const rowIndices = computed(() => sourceRows.value.map((_, index) => index))

// 切换来源、账号或页面时同步移除旧记录，并取消尚未完成的读取。
watch([showPlatform, accountId, playbackRevision, () => route.meta.playerPage, () => view.retry],
  async ([show, uid, , page], _, onCleanup) => {
    view.items = []
    view.phase = 'idle'
    if (!show || page !== 'recent') return
    if (!uid) {
      view.phase = 'permission'
      return
    }
    const request = new AbortController()
    onCleanup(() => request.abort())
    view.phase = 'loading'
    state.pg['netease-recent'] = 1
    try {
      const response = await getNeteaseRecentHistory(request.signal)
      if (request.signal.aborted) return
      if (response?.platform !== 'netease' || !Array.isArray(response.items))
        throw new Error('最近播放响应无效')
      view.items = response.items.filter(item => item?.track?.platform === 'netease')
      view.phase = 'idle'
    } catch (error) {
      if (!request.signal.aborted)
        view.phase = error instanceof Error && ['history_scope_required', 'playback_session_expired', 'login_required'].includes(error.name)
          ? 'permission' : 'failed'
    }
  }, { immediate: true, flush: 'sync' }
)

// 切换来源时保留原来的本机排序和分页。
function chooseSource(value: string): void {
  if (value === 'device' || value === 'netease') view.source = value
}

// 打开账号扫码弹窗，由用户主动勾选最近播放的授权。
function authorizeHistory(): void {
  void router.push({ path: '/connect', query: { platform: 'netease', account: 'recent' } })
}

// 只有用户点播时才登记平台曲目，浏览历史不会导入本机歌单。
function playHistory(index: number, order: number[]): void {
  if (!showPlatform.value || !accountId.value) return
  const position = order.indexOf(index)
  const queue = registerCatalogTracks(order.map(key => view.items[key]!.track))
  if (queue[position] !== undefined) controller()?.playTracks(queue, queue[position])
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
        <span class="lib-pop-dots pop-halftone" aria-hidden="true" />
        <!-- 页面分类与排序组件：复用公共标签条和原稿滑动胶囊。 -->
        <LibraryTabs flush />
        <!-- 紧凑工具栏：排序与清空历史共用一行，不重复页面标题。 -->
        <div
          class="sortbar mt-3 mb-1 flex flex-none flex-wrap items-center justify-between gap-2"
        >
          <SlidingTabs
            v-if="historySupported"
            class="set-seg inline-flex"
            kind="segment"
            role="group"
            aria-label="最近播放来源"
            :model-value="view.source"
            :options="sources"
            @update:model-value="chooseSource"
          />
          <PlayerTabs
            v-if="!showPlatform"
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            aria-label="列表排序"
            hook="data-sort"
            :options="[
              { label: '默认', value: 'recent:def' },
              { label: '歌名', value: 'recent:title' },
              { label: '歌手', value: 'recent:artist' },
              { label: '时长', value: 'recent:dur' },
            ]"
          />
          <BaseButton
            v-if="!showPlatform"
            class="clear-btn min-h-[28px] flex-none rounded-full p-[6px_13px] text-[11.5px] font-extrabold"
            data-clear-recent
            type="button"
            >清空历史</BaseButton
          >
        </div>
      </div>
      <Transition name="recent-source" mode="out-in" :css="state.settings.motion">
        <div v-if="showPlatform" key="netease" class="flex min-h-0 flex-1 flex-col" data-netease-recent>
          <div v-if="view.phase !== 'idle'" class="grid min-h-0 flex-1 place-items-center px-4 text-center text-[13px]">
            <p v-if="view.phase === 'loading'" role="status">正在读取网易云最近播放…</p>
            <div v-else-if="view.phase === 'permission'" class="grid justify-items-center gap-3">
              <p class="text-white/70">扫码时勾选最近播放权限，即可查看网易云账号的记录。</p>
              <BaseButton class="clear-btn min-h-8 rounded-full px-4" @click="authorizeHistory">前往扫码授权</BaseButton>
            </div>
            <div v-else class="grid justify-items-center gap-3">
              <p class="text-white/70" role="status">暂时无法读取网易云最近播放。</p>
              <BaseButton class="clear-btn min-h-8 rounded-full px-4" @click="view.retry++">重新读取</BaseButton>
            </div>
          </div>
          <TrackList
            v-else
            :indices="rowIndices"
            :source-tracks="sourceRows"
            list-key="netease-recent"
            fit-height
            empty-icon="history"
            empty="这个网易云账号暂无最近播放。"
            @play-source="playHistory"
          />
        </div>
        <TrackList
          v-else
          key="device"
          :indices="recent"
          list-key="recent"
          fit-height
          empty-icon="history"
          empty-art="/images/pop-radio.webp"
          empty="还没有播放记录。"
        />
      </Transition>
    </div>
  </div>
</template>

<style scoped>
/* 页头半调点阵：与歌手详情页同一配方（点阵色 9%、同尺寸），只铺页头带。 */
.lib-pop-head { position: relative; }
.lib-pop-dots {
  position: absolute;
  inset: -4px -8px;
  --pop-halftone-color: rgb(255 255 255 / 9%);
}
.lib-pop-head > :not(.lib-pop-dots) { position: relative; }
@media (prefers-reduced-motion: no-preference) {
  .recent-source-enter-active, .recent-source-leave-active { transition: opacity 170ms ease; }
  .recent-source-enter-from, .recent-source-leave-to { opacity: 0; }
}
</style>
