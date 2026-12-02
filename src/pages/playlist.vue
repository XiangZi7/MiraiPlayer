<script setup lang="ts">
import { computed, reactive, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import type { MusicPlatform } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlaylistLayout from '@/components/player/PlaylistLayout.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { createUniPlaylist, downloadUniPlaylist } from '@/services/player/uni-playlist'
import { formatTime } from '@/utils/format'
import { usePlayerStore } from '@/stores/player'

const { state, tracks, controller } = usePlayer()
const route = useRoute()
const store = usePlayerStore()
const sync = reactive({
  /** 只显示当前打开歌单的同步进度。 */
  pending: false,
  /** 保留可播放的上次完整内容时说明原因。 */
  error: '',
})
const openId = computed(() => route.path === '/playlist' && typeof route.query.playlist === 'string' ? route.query.playlist : '')
const uniDocument = computed(() => store.getUniPlaylistDocument(state.customPl?.id))
// 已导入歌单由平台和原始编号组成，本地合辑没有线上评论入口。
const commentSource = computed(() => {
  if (state.customPl?.id !== openId.value) return
  const match = /^(netease|kugou|kuwo):([1-9]\d{0,19})$/.exec(openId.value)
  if (match) return { platform: match[1] as MusicPlatform, id: match[2]! }
})
// 切换、返回、重选及重试都回源，离开时取消旧请求的所有后续分页。
watch([openId, () => state.playlistReload], async ([id], _, onCleanup) => {
  sync.pending = false
  sync.error = ''
  if (!id || store.getUniPlaylistDocument(id)) return
  const request = new AbortController()
  onCleanup(() => request.abort())
  sync.pending = true
  try {
    await store.refreshImportedPlaylist(id, request.signal)
  } catch (error) {
    if (!request.signal.aborted) sync.error = error instanceof Error ? error.message : '歌单同步失败。'
  } finally {
    if (!request.signal.aborted) sync.pending = false
  }
}, { immediate: true, flush: 'sync' })
const list = useTemplateRef<InstanceType<typeof TrackList>>('list')
const imported = computed(() => state.customPl?.trackIndices)
const first = computed(() => tracks[state.playlistIdx])
const playlistIndices = computed(() =>
  imported.value ?? tracks.map((_, index) => (state.playlistIdx + index) % tracks.length)
    .filter(index => !tracks[index]?.catalog)
)
const description = computed(() => {
  if (state.customPl) return state.customPl.description || '来自 ' + state.customPl.source
  return first.value?.album ? first.value.artist + ' 的专辑歌单 · ' + first.value.q : ''
})
const meta = computed(() => {
  if (state.customPl) return '共 ' + state.customPl.count + ' 首'
  const duration = playlistIndices.value.reduce((sum, index) => sum + tracks[index]!.dur, 0)
  return '共 ' + playlistIndices.value.length + ' 首' + (duration ? ' · ' + formatTime(duration) : '')
})

// 搜索结果按当前排序播放，整份导入歌单仍按保存的顺序入队。
function playAll(indices: number[], searching: boolean): void {
  if (searching) list.value?.playFirst()
  else if (uniDocument.value && indices.length) controller()?.playOrderedTracks(indices, 0)
  else if (indices.length) controller()?.playTracks(indices, indices[0]!)
}

// 随机播放导入歌单：打乱保存顺序后整表入队，从打乱后的第一首开始。
function playShuffled(): void {
  if (!imported.value?.length) return
  const order = [...imported.value]
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[order[i], order[j]] = [order[j]!, order[i]!]
  }
  if (uniDocument.value) controller()?.playOrderedTracks(order, 0)
  else controller()?.playTracks(order, order[0]!)
}

// 导出整份歌单，已导入的 Uni 文档沿用原来的条目编号。
function exportPlaylist(): void {
  if (!state.customPl || !imported.value) return
  try {
    if (uniDocument.value) {
      downloadUniPlaylist(uniDocument.value)
      return
    }
    const songs = imported.value.flatMap(index => tracks[index] ? [tracks[index]!] : [])
    const { document, omitted } = createUniPlaylist(state.customPl.name, songs)
    if (omitted && !document.item_count) throw new Error('歌单中没有可交换的歌曲。')
    downloadUniPlaylist(document)
    if (omitted) notify(`已导出 ${document.item_count} 首，跳过 ${omitted} 首不支持交换的曲目。`)
  } catch (error) {
    notify(error instanceof Error ? error.message : '无法导出歌单。', 'error')
  }
}
</script>

<template>
  <div class="page-panel hidden" data-panel="playlist">
    <!-- 歌单详情与歌曲列表，公开来源可在页头打开歌单评论。 -->
    <PlaylistLayout :key="state.customPl?.id ?? state.playlistIdx" list-key="pl"
      :tracks="tracks" :indices="playlistIndices" :title="state.customPl?.name || first?.album || '暂无歌单'"
      :cover="state.customPl?.cover || first?.cover" :description="description" :meta="meta"
      :playable="!!imported?.length" :comment-source="commentSource" show-list-tools @play="playAll" @shuffle="playShuffled">
      <template #sync-status>
        <BaseButton v-if="imported" data-uni-export-playlist icon="file-down"
          class="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-white/15 bg-white/10 px-3 text-xs font-semibold hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
          @click="exportPlaylist">导出 Uni Playlist</BaseButton>
        <span v-if="sync.pending || sync.error" role="status">{{ sync.pending ? '正在同步…' : '显示上次保存的歌单。' + sync.error }}</span>
        <BaseButton v-if="sync.error" class="rounded-full border border-white/20 px-3 py-1" @click="state.playlistReload++">重新同步</BaseButton>
      </template>
      <template #default="{ indices }">
        <TrackList ref="list" :indices="indices" :play-as-queue="!!imported" :preserve-occurrences="!!uniDocument"
          :empty="sync.pending ? '正在读取歌单…' : imported ? '歌单里没有可读取的曲目。' : undefined" list-key="pl" />
      </template>
    </PlaylistLayout>
  </div>
</template>
