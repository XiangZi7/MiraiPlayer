import { computed, onScopeDispose, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { MusicPlatform } from '@/api'
import { getTrackMv } from '@/api/mv'
import type { ContextMenuEntry } from '@/components/ui/BaseContextMenu.vue'
import { useLocalAudioLocation } from '@/components/player/local-audio-location'
import { catalogMvCapabilities } from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { catalogMvId } from '@/services/player/catalog'
import { catalogPlaybackKey } from '@/services/player/preferences'
import { isPlayableTrack } from '@/services/player/local-audio'
import { usePlayerStore } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'

const icons = {
  play: 'm8 5 12 7-12 7z',
  next: 'm4 5 8 7-8 7zM15 5v14m5-14v14',
  heart:
    'M20.8 5.6a5.2 5.2 0 0 0-7.4 0L12 7l-1.4-1.4a5.2 5.2 0 1 0-7.4 7.4L12 22l8.8-9a5.2 5.2 0 0 0 0-7.4Z',
  video: 'M4 5h16v14H4zm6 4 5 3-5 3z',
  up: 'M12 20V4m-6 6 6-6 6 6',
  down: 'M12 4v16m-6-6 6 6 6-6',
  remove: 'M4 6h16M9 6V4h6v2M6 6l1 14h10l1-14',
  add: 'M12 5v14M5 12h14',
}

// 队列和歌曲行共用最近一次 MV 查找，新的菜单操作可以取消旧请求。
let activeMvLookup: AbortController | undefined

// 队列和歌曲行使用同样的快捷操作，实际播放和收藏仍由主播放器执行。
export function useTrackContext() {
  const { state, tracks, controller } = usePlayer()
  const {
    registerCatalogTracks,
    toggleFavorite,
    createCustomPlaylist,
    addTracksToCustomPlaylist,
    removeTrackFromCustomPlaylist,
  } = usePlayerStore()
  const router = useRouter()
  const { location, canRelocate, relocate } = useLocalAudioLocation()
  let ownedMvLookup: AbortController | undefined
  onScopeDispose(() => ownedMvLookup?.abort())

  // 通过现有播放器历史打开同源 MV，返回仍能恢复原列表位置。
  function openMv(platform: MusicPlatform, id: string): void {
    const path = router.resolve({
      name: 'mv',
      params: { platform, id },
    }).fullPath
    controller()?.navigate('mv', undefined, false, path)
  }

  // 直接打开目录给出的 MV，缺少编号时仅在菜单命令执行后核查所选歌曲的关联视频。
  async function findAndOpenMv(
    track: SourceTrack,
    queueIndex?: number
  ): Promise<void> {
    activeMvLookup?.abort()
    const source = track.catalog
    if (!source || !controller()) return
    const knownId = catalogMvId(source)
    if (knownId) {
      openMv(source.platform, knownId)
      return
    }
    const edition =
      source.platform === 'kugou' ? source.kugouAlbumAudioId : undefined
    if (edition === null) {
      notify('这首酷狗歌曲有多个发行版本，请从对应专辑选择曲目后再查找 MV。')
      return
    }
    if (catalogMvCapabilities.value?.[source.platform]?.trackLookup === false) {
      notify('当前音乐服务暂不支持按曲目查找 MV。')
      return
    }

    const route = router.currentRoute.value.fullPath
    const page = state.page
    const queue = state.queue
    const queryRevision = state.queryRevision
    const searchPlatform = state.searchPlatform
    const searchKind = state.searchKind
    const key = catalogPlaybackKey(source)
    const request = new AbortController()
    activeMvLookup = ownedMvLookup = request

    // 离开原页面、换搜索结果、替换队列或变更曲目版本时放弃旧关联。
    const isCurrent = () =>
      router.currentRoute.value.fullPath === route &&
      state.page === page &&
      (page !== 'search' ||
        (state.queryRevision === queryRevision &&
          state.searchPlatform === searchPlatform &&
          state.searchKind === searchKind)) &&
      (queueIndex === undefined ||
        (state.queue === queue && queue?.includes(queueIndex))) &&
      track.catalog === source &&
      catalogPlaybackKey(source) === key &&
      (source.platform !== 'kugou' || source.kugouAlbumAudioId === edition)
    const stop = watch(
      isCurrent,
      current => {
        if (!current) request.abort()
      },
      { flush: 'sync' }
    )
    // 菜单已恢复原焦点，Escape 仍可取消查询，不拦截其他界面的退出操作。
    window.addEventListener(
      'keydown',
      event => {
        if (event.key === 'Escape') request.abort()
      },
      { capture: true, signal: request.signal }
    )

    try {
      const result = await getTrackMv(
        source.platform,
        source.id,
        request.signal,
        edition
      )
      if (request.signal.aborted || !isCurrent()) return
      if (result.status === 'found') openMv(source.platform, result.id)
      else if (result.status === 'unsupported')
        notify('当前音乐服务暂不支持按曲目查找 MV。')
      else notify('平台没有返回这首歌曲关联的 MV。')
    } catch (error) {
      if (!request.signal.aborted && isCurrent())
        notify(
          error instanceof Error ? error.message : '查找 MV 失败，请重试。',
          'error'
        )
    } finally {
      stop()
      request.abort()
      if (activeMvLookup === request) activeMvLookup = undefined
      if (ownedMvLookup === request) ownedMvLookup = undefined
    }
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

  // 本地歌单写入或校验失败时给出明确提示，避免成功文案覆盖错误。
  function reportPlaylistFailure(
    reason: 'storage' | 'limit' | 'unsupported' | undefined
  ): void {
    if (reason === 'limit') notify('本地歌单数量或曲目数已达上限。', 'error')
    else if (reason === 'unsupported')
      notify('这首曲目无法保存到本地歌单。', 'error')
    else notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
  }

  // 把当前曲目加入已有或新建的本地自建歌单，未入库的在线曲目先登记再保存。
  function addToCustomPlaylist(track: SourceTrack, playlistId?: string): void {
    const target = resolveTrack(track)
    if (target === undefined) {
      notify('无法登记这首曲目，请稍后重试。', 'error')
      return
    }
    if (!playlistId) {
      const result = createCustomPlaylist(target)
      if (!result.playlist || !result.saved) {
        reportPlaylistFailure(result.reason)
        return
      }
      notify(`已添加到《${result.playlist.name}》`)
      return
    }
    const playlist = state.myLists.find(item => item.id === playlistId)
    if (!playlist) return
    const result = addTracksToCustomPlaylist(playlistId, [target])
    if (!result) return
    if (result.added && result.saved) {
      notify(`已添加到《${playlist.name}》`)
    } else if (!result.saved) {
      reportPlaylistFailure(result.reason)
    } else if (result.skipped) {
      reportPlaylistFailure(result.reason ?? 'unsupported')
    } else if (result.existing) {
      notify(`《${playlist.name}》中已有这首歌`)
    } else {
      notify('无法添加到歌单，请重试。', 'error')
    }
  }

  // 队列菜单绑定一个真实位置，曲目移走或队列替换后旧操作失效。
  function queueEdits(
    index: number,
    queuePosition?: number
  ): ContextMenuEntry[] {
    const queue = state.queue
    if (!queue) return []
    const position = computed(() => {
      if (state.queue !== queue) return -1
      if (queuePosition === undefined) return queue.indexOf(index)
      return queue[queuePosition] === index ? queuePosition : -1
    })
    const playingPosition = computed(() =>
      queue[state.queuePosition] === state.idx
        ? state.queuePosition
        : queue.indexOf(state.idx)
    )

    // 拖放接口使用移除前的插槽，向下移动一首需插到下一首之后。
    const move = (step: -1 | 1): void => {
      const from = position.value
      const destination = from + step
      if (from < 0 || destination < 0 || destination >= queue.length) return
      controller()?.moveQueue(from, step > 0 ? destination + 1 : destination)
    }

    return [
      {
        id: 'move-up',
        label: '上移一位',
        icon: icons.up,
        get disabled() {
          return position.value <= 0
        },
        action: () => move(-1),
      },
      {
        id: 'move-down',
        label: '下移一位',
        icon: icons.down,
        get disabled() {
          return position.value < 0 || position.value >= queue.length - 1
        },
        action: () => move(1),
      },
      {
        id: 'remove',
        label: '移出队列',
        icon: icons.remove,
        danger: true,
        get disabled() {
          return position.value < 0 || position.value === playingPosition.value
        },
        action: () => {
          if (position.value >= 0)
            controller()?.removeQueue(index, position.value)
        },
      },
    ]
  }

  // 有 MV 编号时提供观看入口，其他可查询的在线曲目在用户选择后才发起查找。
  function sections(
    track: SourceTrack,
    play: () => void,
    queueIndex?: number,
    queuePosition?: number
  ): ContextMenuEntry[][] {
    activeMvLookup?.abort()
    const index = findTrack(track)
    const canPlay = isPlayableTrack(track)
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
        disabled:
          !canPlay ||
          (index >= 0 &&
            index === state.idx &&
            (queuePosition === undefined ||
              queuePosition === state.queuePosition)),
        action: () => {
          const target = resolveTrack(track)
          if (target !== undefined)
            controller()?.playNext(target, queuePosition)
        },
      },
    ]
    const source = track.catalog
    if (canRelocate(track)) {
      playback.push({
        id: 'relocate-local',
        label: '重新定位文件',
        get disabled() {
          return location.activeId !== null
        },
        action: () => relocate(track),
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
    const knownMv = source && catalogMvId(source)
    const canLookUpMv =
      source &&
      catalogMvCapabilities.value?.[source.platform]?.trackLookup !== false &&
      (source.platform !== 'kugou' || source.kugouAlbumAudioId !== null)
    if (source && (knownMv || canLookUpMv)) {
      info.push({
        id: 'mv',
        label: knownMv ? '观看 MV' : '查找 MV',
        icon: icons.video,
        action: () => findAndOpenMv(track, queueIndex),
      })
    }
    // 本地自建歌单入口：可加入已有歌单或新建歌单，已加入项展示勾选状态。
    const customPlaylists: ContextMenuEntry[] = (
      state.myLists ?? []
    ).flatMap(item => {
      const id = item.id
      if (!id) return []
      const included =
        index >= 0 && (item.trackIndices ?? []).includes(index)
      return [
        {
          id: `add-to-${id}`,
          label: included
            ? `已加入《${item.name}》`
            : `添加到《${item.name}》`,
          checked: included || undefined,
          disabled: included,
          action: () => addToCustomPlaylist(track, id),
        },
      ]
    })
    customPlaylists.push({
      id: 'add-to-new-playlist',
      label: '新建歌单并添加',
      icon: icons.add,
      action: () => addToCustomPlaylist(track),
    })
    // 当前打开自建歌单时，提供将本行曲目从歌单移除的入口。
    const playlistEdits: ContextMenuEntry[] = []
    const activeCustom =
      state.page === 'playlist' && state.customPl
        ? (state.myLists ?? []).find(item => item.id === state.customPl?.id)
        : undefined
    if (
      activeCustom?.id &&
      index >= 0 &&
      (activeCustom.trackIndices ?? []).includes(index)
    ) {
      playlistEdits.push({
        id: 'remove-from-playlist',
        label: `从《${activeCustom.name}》移除`,
        icon: icons.remove,
        danger: true,
        action: () => {
          const target = findTrack(track)
          if (target < 0) return
          const result = removeTrackFromCustomPlaylist(
            activeCustom.id!,
            target
          )
          if (!result.removed) return
          if (result.saved) notify(`已从《${activeCustom.name}》移除`)
          else reportPlaylistFailure('storage')
        },
      })
    }
    return [
      playback,
      info,
      customPlaylists,
      playlistEdits,
      queueIndex === undefined ? [] : queueEdits(queueIndex, queuePosition),
    ]
  }

  return { sections }
}
