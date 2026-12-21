import { i18n } from '@/i18n'
import { notify } from '@/services/notification'
import type { usePlayerStore } from '@/stores/player'

const { t } = i18n.global

// 多个入口共用失败提示，未保存时保留当前选择供重试。
export function notifyPlaylistFailure(
  reason?: 'limit' | 'storage' | 'unsupported'
): void {
  notify(
    t(
      reason === 'limit'
        ? 'playlist.limit'
        : reason === 'unsupported'
          ? 'playlist.unsupported'
          : 'playlist.storageError'
    ),
    'error'
  )
}

// 单曲菜单和批量栏都在提交成功后报告实际数量，目标被其他窗口删除时保留选择。
export async function addToLocalPlaylist(
  store: ReturnType<typeof usePlayerStore>,
  indices: number[],
  id?: string
): Promise<boolean> {
  if (!id) {
    const result = await store.createCustomPlaylist(indices)
    if (!result.playlist) {
      notifyPlaylistFailure(result.reason)
      return false
    }
    notify(
      t('playlist.added', {
        count: result.playlist.count,
        name: result.playlist.name,
      }) + skippedMessage(result.skipped, result.reason === 'limit')
    )
    return true
  }
  const result = await store.addTracksToCustomPlaylist(id, indices)
  const playlist = store.state.myLists.find(item => item.id === id)
  if (!result || !playlist) {
    notify(t('playlist.unavailable'), 'error')
    return false
  }
  if (!result.saved || (!result.added && result.skipped)) {
    notifyPlaylistFailure(result.reason)
    return false
  }
  if (result.added) {
    notify(
      t('playlist.added', { count: result.added, name: playlist.name }) +
        (result.existing
          ? t('playlist.existing', { count: result.existing })
          : '') +
        skippedMessage(result.skipped, result.reason === 'limit')
    )
  } else notify(t('playlist.duplicate', { name: playlist.name }))
  return true
}

// 只有部分写入时才追加原因，数量达到上限和不支持的曲目分开提示。
function skippedMessage(count: number, full: boolean): string {
  return count ? t(full ? 'playlist.full' : 'playlist.skipped', { count }) : ''
}
