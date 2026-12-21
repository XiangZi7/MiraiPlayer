import { computed, reactive, watch, type ComputedRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { addToLocalPlaylist } from '@/services/player/playlist-feedback'
import { usePlayerStore } from '@/stores/player'

export const newPlaylistOption = '__new_playlist__'

// 管理曲目列表的批量勾选、全选和批量添加到自建歌单，两个曲库页面共用。
export function useLocalPlaylistSelection(indices: ComputedRef<number[]>) {
  const store = usePlayerStore()
  const { state } = store
  const { t } = useI18n()
  const selection = reactive({
    /** 当前过滤结果里已选的曲库索引。 */
    selected: new Set<number>(),
    /** 正在提交当前批次，防止重复点击导致重复新建。 */
    saving: false,
  })
  const { selected } = selection
  const saving = computed(() => selection.saving)

  // 列表筛选或曲库刷新后只保留当前结果中的勾选，避免批量操作隐藏曲目。
  watch(indices, list => {
    const visible = new Set(list)
    for (const index of selected) {
      if (!visible.has(index)) selected.delete(index)
    }
  })

  const selectedCount = computed(() =>
    indices.value.reduce(
      (count, index) => count + (selected.has(index) ? 1 : 0),
      0
    )
  )
  const allSelected = computed(
    () =>
      indices.value.length > 0 && selectedCount.value === indices.value.length
  )
  // 批量操作菜单列出可追加的自建歌单，并保留一键新建入口。
  const playlistOptions = computed(() => [
    ...state.myLists.map(item => ({
      value: item.id,
      label: item.name,
      detail: t('charts.trackCount', { count: item.count }),
    })),
    { value: newPlaylistOption, label: t('playlist.createWithTracks') },
  ])

  // 全选框按当前列表选择或清空所有匹配曲目。
  function toggleAllSelected(checked: boolean): void {
    for (const index of indices.value) {
      if (checked) selected.add(index)
      else selected.delete(index)
    }
  }
  // 单行复选框只改变对应曲目的勾选状态，不影响播放。
  function setTrackSelected(index: number, checked: boolean): void {
    if (checked) selected.add(index)
    else selected.delete(index)
  }
  // 提交期间只清理已成功处理的这一批，保留等待写入时新增的勾选。
  async function addSelectedToPlaylist(value: string): Promise<void> {
    const tracks = indices.value.filter(index => selected.has(index))
    if (!tracks.length || selection.saving) return
    selection.saving = true
    try {
      const id = value === newPlaylistOption ? undefined : value
      if (await addToLocalPlaylist(store, tracks, id))
        for (const index of tracks) selected.delete(index)
    } finally {
      selection.saving = false
    }
  }

  return {
    saving,
    selected,
    selectedCount,
    allSelected,
    playlistOptions,
    toggleAllSelected,
    setTrackSelected,
    addSelectedToPlaylist,
  }
}
