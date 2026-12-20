import { computed, reactive, watch, type ComputedRef } from 'vue'
import { notify } from '@/services/notification'
import { usePlayerStore } from '@/stores/player'

export const newPlaylistOption = '__new_playlist__'

// 管理曲目列表的批量勾选、全选和批量添加到自建歌单，两个曲库页面共用。
export function useLocalPlaylistSelection(indices: ComputedRef<number[]>) {
  const store = usePlayerStore()
  const { state } = store
  const selected = reactive(new Set<number>())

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
    ...state.myLists
      .filter(item => !!item.id)
      .map(item => ({
        value: item.id!,
        label: item.name,
        detail: item.count ? `${item.count} 首` : undefined,
      })),
    { value: newPlaylistOption, label: '新建歌单并添加' },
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
  // 本地歌单写入或校验失败时给出明确提示，避免成功文案覆盖错误。
  function notifyPlaylistFailure(
    reason: 'storage' | 'limit' | 'unsupported' | undefined
  ): void {
    if (reason === 'limit') notify('本地歌单数量或曲目数已达上限。', 'error')
    else if (reason === 'unsupported')
      notify('网页临时文件或手动登记曲目无法保存到本地歌单。', 'error')
    else notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
  }
  // 把当前勾选的曲目批量加入已有歌单或新建歌单，成功后清空选择。
  function addSelectedToPlaylist(value: string): void {
    const tracks = indices.value.filter(index => selected.has(index))
    if (!tracks.length) return
    if (value === newPlaylistOption) {
      const result = store.createCustomPlaylist(tracks)
      if (!result.playlist || !result.saved) {
        notifyPlaylistFailure(result.reason)
        return
      }
      notify(
        `已添加 ${result.playlist.count} 首到《${result.playlist.name}》` +
          (result.skipped ? `，跳过 ${result.skipped} 首无法保存的曲目` : '')
      )
      selected.clear()
      return
    }
    const playlist = state.myLists.find(item => item.id === value)
    if (!playlist) return
    const result = store.addTracksToCustomPlaylist(value, tracks)
    if (!result) return
    if (!result.saved) {
      notifyPlaylistFailure(result.reason)
      return
    }
    if (result.added) {
      notify(
        `已添加 ${result.added} 首到《${playlist.name}》` +
          (result.existing ? `，${result.existing} 首已存在` : '') +
          (result.skipped ? `，跳过 ${result.skipped} 首无法保存的曲目` : '') +
          (result.reason === 'limit' ? '（已达到曲目上限）' : '')
      )
      selected.clear()
    } else if (result.skipped) {
      notifyPlaylistFailure(result.reason ?? 'unsupported')
    } else if (result.existing) {
      notify(`所选的 ${result.existing} 首已在《${playlist.name}》中`)
      selected.clear()
    } else {
      notify('无法添加到歌单，请重试。', 'error')
    }
  }

  return {
    selected,
    selectedCount,
    allSelected,
    playlistOptions,
    toggleAllSelected,
    setTrackSelected,
    addSelectedToPlaylist,
  }
}
