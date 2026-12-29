<script setup lang="ts">
import { computed, reactive, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import type { MusicPlatform } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlaylistLayout from '@/components/player/PlaylistLayout.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { catalogPageFreshnessMs } from '@/constants/music'
import { formatTime } from '@/utils/format'
import { currentKugouIdentity } from '@/services/player/kugou-account-playlists'
import { isPlayableTrack } from '@/services/player/local-audio'
import { notifyPlaylistFailure } from '@/services/player/playlist-feedback'
import { shuffledOrder } from '@/services/player/shuffle'
import { usePlayerStore } from '@/stores/player'

const { state, tracks, controller, requestPlaylistRemoval } = usePlayer()
const { t } = useI18n()
const route = useRoute()
const store = usePlayerStore()
const sync = reactive({
  /** 只显示当前打开歌单的同步进度。 */
  pending: false,
  /** 保留可播放的上次完整内容时说明原因。 */
  error: '',
})
const openId = computed(() =>
  route.path === '/playlist' && typeof route.query.playlist === 'string'
    ? route.query.playlist
    : ''
)
const missingPlaylist = computed(
  () =>
    route.path === '/playlist' &&
    route.query.playlist !== undefined &&
    (!openId.value || state.customPl?.id !== openId.value)
)
const importedPlaylist = computed(() =>
  state.imported.find(item => item.id === openId.value)
)
const localPlaylist = computed(() =>
  state.myLists.find(item => item.id === openId.value)
)
// 只有自建歌单在默认排序下允许拖动或键盘调整曲目顺序。
const canReorder = computed(
  () =>
    !!localPlaylist.value &&
    (state.sorts.pl ?? 'def') === 'def' &&
    !state.customPl?.localCopy
)
const syncedId = computed(() =>
  importedPlaylist.value?.localCopy ? undefined : importedPlaylist.value?.id
)
// 已导入歌单由平台和原始编号组成，本地合辑没有线上评论入口。
const commentSource = computed(() => {
  if (state.customPl?.id !== openId.value) return
  const match = /^(netease|kugou|kuwo):([1-9]\d{0,19})$/.exec(openId.value)
  if (match) return { platform: match[1] as MusicPlatform, id: match[2]! }
})
const sourceAccount = computed(() => {
  const account = openId.value.startsWith('kugou:') && currentKugouIdentity()
  return account ? account.edition + ':' + account.uid : ''
})
let syncedKey = ''
let freshUntil = 0
// 短暂离开后复用最近同步的歌单；切换歌单、身份或主动重选时仍完整回源。
watch(
  [syncedId, sourceAccount, () => state.playlistReload],
  async ([id, account, revision], _, onCleanup) => {
    sync.pending = false
    sync.error = ''
    if (!id) return
    const key = JSON.stringify([id, account, revision])
    if (key === syncedKey && Date.now() < freshUntil) return
    freshUntil = 0
    const request = new AbortController()
    onCleanup(() => request.abort())
    sync.pending = true
    try {
      await store.refreshImportedPlaylist(id, request.signal)
      if (!request.signal.aborted) {
        syncedKey = key
        freshUntil = Date.now() + catalogPageFreshnessMs
      }
    } catch (error) {
      if (!request.signal.aborted)
        sync.error = error instanceof Error ? error.message : '歌单同步失败。'
    } finally {
      if (!request.signal.aborted) {
        sync.pending = false
        // 完整同步结束后再补缺项，切换或关闭页面时一并取消。
        void store.recoverPlaylistMetadata(id, request.signal)
      }
    }
  },
  { immediate: true }
)
const list = useTemplateRef<InstanceType<typeof TrackList>>('list')
const imported = computed(() => state.customPl?.trackIndices)
const hasPlayableTracks = computed(
  () => imported.value?.some(index => isPlayableTrack(tracks[index])) ?? false
)
const first = computed(() => {
  const index = localPlaylist.value
    ? localPlaylist.value.trackIndices[0]
    : state.playlistIdx
  return index === undefined ? undefined : tracks[index]
})
const playlistIndices = computed(
  () =>
    imported.value ??
    tracks
      .map((_, index) => (state.playlistIdx + index) % tracks.length)
      .filter(index => !tracks[index]?.catalog)
)
const description = computed(() => {
  if (localPlaylist.value) return t('playlist.local')
  if (state.customPl)
    return state.customPl.description || '来自 ' + state.customPl.source
  return first.value?.album
    ? first.value.artist + ' 的专辑歌单 · ' + first.value.q
    : ''
})
const meta = computed(() => {
  if (state.customPl)
    return t('pagination.totals.songs', { count: state.customPl.count })
  const duration = playlistIndices.value.reduce(
    (sum, index) => sum + tracks[index]!.dur,
    0
  )
  return (
    '共 ' +
    playlistIndices.value.length +
    ' 首' +
    (duration ? ' · ' + formatTime(duration) : '')
  )
})

// 搜索结果由当前列表选取；播放整份导入歌单时从原顺序中的第一首可播放曲目开始。
function playAll(indices: number[], searching: boolean): void {
  if (searching) {
    list.value?.playFirst()
    return
  }
  const position = indices.findIndex(index => isPlayableTrack(tracks[index]))
  if (position < 0) return
  if (state.customPl?.localCopy)
    controller()?.playOrderedTracks(indices, position)
  else controller()?.playTracks(indices, indices[position]!)
}

// 随机播放导入歌单时只将实际可播放的曲目打乱入队。
function playShuffled(): void {
  const order = shuffledOrder(
    imported.value?.filter(index => isPlayableTrack(tracks[index])) ?? [],
    state.shuffle
  )
  if (!order.length) return
  if (state.customPl?.localCopy) controller()?.playOrderedTracks(order, 0)
  else controller()?.playTracks(order, order[0]!)
}

// 调整自建歌单内的曲目顺序并保留到本地存储，失败时给出提示。
async function movePlaylistTrack(
  from: number,
  to: number
): Promise<number | undefined> {
  const playlist = localPlaylist.value
  if (!playlist || !canReorder.value) return
  const result = await store.moveCustomPlaylistTrack(playlist.id, from, to)
  if (!result.saved) notifyPlaylistFailure()
  return result.position
}
</script>

<template>
  <div
    class="page-panel hidden"
    data-panel="playlist"
  >
    <!-- 删除歌单或重新打开会话地址后保留空态，避免回退到另一张本机专辑。 -->
    <p
      v-if="missingPlaylist"
      role="status"
      class="grid min-h-40 place-content-center text-sm text-white/65"
    >
      {{ t('playlist.unavailable') }}
    </p>
    <!-- 歌单详情与歌曲列表，公开来源可在页头打开歌单评论。 -->
    <PlaylistLayout
      v-else
      :key="state.customPl?.id ?? state.playlistIdx"
      list-key="pl"
      :tracks="tracks"
      :indices="playlistIndices"
      :title="state.customPl?.name || first?.album || '暂无歌单'"
      :cover="state.customPl?.cover || first?.cover"
      :description="description"
      :meta="meta"
      :playable="hasPlayableTracks"
      :comment-source="commentSource"
      show-list-tools
      @play="playAll"
      @shuffle="playShuffled"
    >
      <template #actions>
        <!-- 歌单详情：窄窗隐藏侧栏后，仍可移除当前导入的本机副本。 -->
        <BaseButton
          v-if="importedPlaylist && requestPlaylistRemoval"
          class="hover:text-rose-200 focus-visible:text-rose-200"
          icon="trash-2"
          :aria-label="t('playlist.remove')"
          :data-tooltip="t('playlist.remove')"
          aria-haspopup="dialog"
          @click="requestPlaylistRemoval(openId)"
        />
      </template>
      <template #sync-status>
        <span
          v-if="sync.pending || sync.error"
          role="status"
          >{{
            sync.pending ? '正在同步…' : '显示上次保存的歌单。' + sync.error
          }}</span
        >
        <BaseButton
          v-if="sync.error"
          class="rounded-full border border-white/20 px-3 py-1"
          @click="state.playlistReload++"
          >重新同步</BaseButton
        >
      </template>
      <template #default="{ indices, filtered }">
        <TrackList
          ref="list"
          :indices="indices"
          :play-as-queue="!!imported"
          :preserve-occurrences="!!state.customPl?.localCopy"
          :reorder="canReorder && !filtered ? movePlaylistTrack : undefined"
          :empty="
            sync.pending
              ? '正在读取歌单…'
              : localPlaylist
                ? t('playlist.empty')
                : imported
                  ? '歌单里没有可读取的曲目。'
                  : undefined
          "
          list-key="pl"
        />
      </template>
    </PlaylistLayout>
  </div>
</template>
