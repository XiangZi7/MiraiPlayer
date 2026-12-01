import { useRouter } from 'vue-router'
import type { MusicPlatform } from '@/api'
import type { ContextMenuEntry } from '@/components/ui/BaseContextMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import { catalogPlaybackKey } from '@/services/player/preferences'
import { usePlayerStore } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'

const icons = {
  play: 'm8 5 12 7-12 7z',
  next: 'm4 5 8 7-8 7zM15 5v14m5-14v14',
  radio: 'M12 12h.01M8.5 8.5a5 5 0 0 0 0 7m7-7a5 5 0 0 1 0 7M6 6a8.5 8.5 0 0 0 0 12M18 6a8.5 8.5 0 0 1 0 12',
  heart:
    'M20.8 5.6a5.2 5.2 0 0 0-7.4 0L12 7l-1.4-1.4a5.2 5.2 0 1 0-7.4 7.4L12 22l8.8-9a5.2 5.2 0 0 0 0-7.4Z',
  video: 'M4 5h16v14H4zm6 4 5 3-5 3z',
  remove: 'M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14',
}

// 队列和歌曲行使用同样的快捷操作，实际播放和收藏仍由主播放器执行。
export function useTrackContext() {
  const { state, tracks, controller } = usePlayer()
  const { registerCatalogTracks, toggleFavorite } = usePlayerStore()
  const router = useRouter()

  // 通过现有播放器历史打开同源 MV，返回仍能恢复原列表位置。
  function openMv(platform: MusicPlatform, id: string): void {
    const path = router.resolve({
      name: 'mv',
      params: { platform, id },
    }).fullPath
    controller()?.navigate('mv', undefined, false, path)
  }

  // 搜索结果暂未加入曲库时同样按平台和版本查找，避免串用同名曲目。
  function findTrack(track: SourceTrack): number {
    const index = tracks.indexOf(track)
    if (index >= 0 || !track.catalog) return index
    const key = catalogPlaybackKey(track.catalog)
    return tracks.findIndex(
      song => song.catalog && catalogPlaybackKey(song.catalog) === key
    )
  }

  // 用户明确选择操作后才登记临时搜索结果，保证打开菜单不改变曲库。
  function resolveTrack(track: SourceTrack): number | undefined {
    const index = findTrack(track)
    if (index >= 0) return index
    if (!track.catalog) return undefined
    return registerCatalogTracks([
      {
        ...track.catalog,
        title: track.title,
        artists: track.artists ?? [track.artist],
        album: track.album === '—' ? null : track.album,
        subtitle: track.subtitle,
        durationMs: track.dur ? Math.round(track.dur * 1000) : null,
        coverUrl: track.cover || null,
      },
    ])[0]
  }

  // 用列表中的 MV 编号显示观看入口，其余操作仍引用打开菜单时的歌曲。
  function sections(
    track: SourceTrack,
    play: () => void,
    queueIndex?: number
  ): ContextMenuEntry[][] {
    const index = findTrack(track)
    const canPlay = !track.mine || !!track.catalog
    const playback: ContextMenuEntry[] = [
      {
        id: 'play',
        label: '立即播放',
        icon: icons.play,
        action: play,
        disabled: !canPlay,
      },
      {
        id: 'play-next',
        label: '下一首播放',
        icon: icons.next,
        disabled: !track.catalog || (index >= 0 && index === state.idx),
        action: () => {
          const target = resolveTrack(track)
          if (target !== undefined) controller()?.playNext(target)
        },
      },
    ]
    const source = track.catalog
    if (source && queueIndex === undefined) {
      playback.push({
        id: 'radio',
        label: '歌曲电台',
        icon: icons.radio,
        action: () => {
          const player = controller()
          const target = player ? resolveTrack(track) : undefined
          if (!player || target === undefined) return
          player.selectTrack(target, true)
          if (!state.radioOn) player.toggleRadio()
        },
      })
    }
    const info: ContextMenuEntry[] = [
      {
        id: 'favorite',
        label: index >= 0 && state.liked[index] ? '取消收藏' : '收藏',
        icon: icons.heart,
        disabled: index < 0 && !source,
        action: () => {
          const target = resolveTrack(track)
          if (target !== undefined) return toggleFavorite(target)
        },
      },
    ]
    if (source?.mvId) {
      const id = source.mvId
      info.push({
        id: 'mv',
        label: '观看 MV',
        icon: icons.video,
        action: () => openMv(source.platform, id),
      })
    }
    const remove: ContextMenuEntry[] =
      queueIndex === undefined
        ? []
        : [
            {
              id: 'remove',
              label: '移出队列',
              icon: icons.remove,
              danger: true,
              disabled: queueIndex === state.idx,
              action: () => controller()?.removeQueue(queueIndex),
            },
          ]
    return [playback, info, remove]
  }

  return { sections }
}
