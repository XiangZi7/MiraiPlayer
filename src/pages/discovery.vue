<script setup lang="ts">
import { computed, nextTick, reactive, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { CatalogPlaylist, MusicPlatform } from '@/api'
import PlaylistLayout from '@/components/player/PlaylistLayout.vue'
import TrackList from '@/components/player/TrackList.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { catalogPageFreshnessMs } from '@/constants/music'
import {
  discoveryPreview,
  loadDiscoveryPlaylist,
} from '@/pages/index/public-playlists'
import { platformNames, toSourceTrack } from '@/services/player/catalog'
import { isPlayableTrack } from '@/services/player/local-audio'
import { usePlayerStore } from '@/stores/player'

const props = defineProps<{ platform: MusicPlatform; id: string }>()
const route = useRoute()
const { state, controller } = usePlayer()
const { registerCatalogTracks, observeFavoritePlaylist } = usePlayerStore()
const root = useTemplateRef<HTMLElement>('root')
const list = useTemplateRef<InstanceType<typeof TrackList>>('list')
const detail = reactive({
  // 所有分页完成后才展示曲目或允许点播。
  playlist: null as CatalogPlaylist | null,
  // 切换歌单及重试时显示读取进度。
  loading: false,
  // 已经读取的曲目数。
  count: 0,
  // 加载失败时提供原位重试。
  error: '',
  // 手动重试启动独立请求。
  retry: 0,
})
const metadata = computed(
  () => detail.playlist ?? discoveryPreview(props.platform, props.id)
)
const rows = computed(() => detail.playlist?.tracks.map(toSourceTrack) ?? [])
const indices = computed(() => rows.value.map((_, index) => index))
const hasPlayableTracks = computed(() => rows.value.some(isPlayableTrack))
const total = computed(
  () => detail.playlist?.tracks.length ?? metadata.value?.total
)

let displayedKey = ''
let freshUntil = 0
// 返回同一份完整歌单时保留排序和分页；换单或过期后才重新读取上游。
watch(
  [() => route.name, () => props.platform, () => props.id, () => detail.retry],
  async ([name, platform, id], _, onCleanup) => {
    if (name !== 'discovery') return
    const key = platform + ':' + id
    const changed = displayedKey !== key
    if (!changed && Date.now() < freshUntil) return
    displayedKey = key
    freshUntil = 0
    const request = new AbortController()
    onCleanup(() => request.abort())
    detail.playlist = null
    detail.count = 0
    detail.error = ''
    detail.loading = true
    if (changed) {
      state.sorts.discovery = 'def'
      state.pg.discovery = 1
    }
    await nextTick()
    if (request.signal.aborted) return
    if (changed)
      root.value
        ?.querySelector<HTMLElement>('[data-pl-name]')
        ?.focus({ preventScroll: true })
    try {
      const result = await loadDiscoveryPlaylist(
        platform,
        id,
        request.signal,
        count => {
          detail.count = count
        }
      )
      if (!request.signal.aborted) {
        detail.playlist = result
        freshUntil = Date.now() + catalogPageFreshnessMs
      }
    } catch (error) {
      if (!request.signal.aborted)
        detail.error =
          error instanceof Error ? error.message : '歌单加载失败，请重试。'
    } finally {
      if (!request.signal.aborted) detail.loading = false
    }
  },
  { immediate: true }
)

// 浏览不登记曲目，用户点播时才按当前排序组装整份播放队列。
function play(index: number, order: number[]): void {
  if (!detail.playlist) return
  observeFavoritePlaylist(detail.playlist)
  const registered = registerCatalogTracks(detail.playlist.tracks)
  controller()?.playTracks(
    order.map(position => registered[position]!),
    registered[index]!
  )
}
</script>

<template>
  <div
    ref="root"
    class="page-panel active discovery-detail"
    data-panel="discovery"
  >
    <!-- 公开歌单页头与曲目列表，评论连接已加载的原始歌单。 -->
    <PlaylistLayout
      :key="platform + ':' + id"
      v-slot="{ indices: matching }"
      list-key="discovery"
      :tracks="rows"
      :indices="indices"
      :title="metadata?.title || '公开歌单'"
      :description="platformNames[platform]"
      :cover="metadata?.coverUrl || metadata?.tracks[0]?.coverUrl || undefined"
      :meta="total != null ? '共 ' + total + ' 首' : ''"
      :playable="hasPlayableTracks && !!list"
      :comment-source="detail.playlist || undefined"
      :show-list-tools="!!rows.length"
      @play="list?.playFirst()"
      @shuffle="list?.playShuffled()"
    >
      <Transition
        name="playlist-content"
        mode="out-in"
        :css="state.settings.motion"
      >
        <div
          v-if="detail.loading || detail.error"
          :key="detail.loading ? 'pending' : 'error'"
          class="grid min-h-40 place-content-center justify-items-center gap-3 text-sm text-white/75"
        >
          <p role="status">
            {{
              detail.error ||
              (detail.count
                ? '已读取 ' + detail.count + ' 首…'
                : '正在读取完整歌单…')
            }}
          </p>
          <BaseButton
            v-if="detail.error"
            class="rounded-full border border-white/20 px-4 py-2"
            @click="detail.retry++"
            >重新获取</BaseButton
          >
        </div>
        <TrackList
          v-else
          ref="list"
          :source-tracks="rows"
          :indices="matching"
          list-key="discovery"
          play-as-queue
          empty="歌单里没有可读取的曲目。"
          @play-source="play"
        />
      </Transition>
    </PlaylistLayout>
  </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .playlist-content-enter-active,
  .playlist-content-leave-active {
    transition: opacity 160ms ease;
  }
  .playlist-content-enter-from,
  .playlist-content-leave-to {
    opacity: 0;
  }
}
</style>
