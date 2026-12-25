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
import {
  canDownloadTrack,
  downloadQueue,
  requestedDownloadQuality,
} from '@/services/player/download-queue'
import { catalogPlaybackKey } from '@/services/player/preferences'
import { isPlayableTrack } from '@/services/player/local-audio'
import { usePlayerStore } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'
import { i18n } from '@/i18n'
import {
  addToLocalPlaylist,
  notifyPlaylistFailure,
} from '@/services/player/playlist-feedback'

const { t } = i18n.global

// 队列和歌曲行共用最近一次 MV 查找，新的菜单操作可以取消旧请求。
let activeMvLookup: AbortController | undefined

// 队列和歌曲行使用同样的快捷操作，实际播放和收藏仍由主播放器执行。
export function useTrackContext() {
  const { state, tracks, controller } = usePlayer()
  const store = usePlayerStore()
  const {
    registerCatalogTracks,
    toggleFavorite,
    removeTrackFromCustomPlaylist,
  } = store
  const router = useRouter()
  const { location, canRelocate, relocate } = useLocalAudioLocation()
  let ownedMvLookup: AbortController | undefined
  onScopeDispose(() => ownedMvLookup?.abort())

  // 通过下载页的权限守卫打开队列，已在该页时也要收起全屏舞台。
  async function openDownloadProgress(): Promise<void> {
    if (state.stage || state.stageLoading) controller()?.closeStage()
    try {
      await router.push('/downloads')
    } catch {
      notify(t('trackMenu.progressUnavailable'), 'error')
      return
    }
    const route = router.currentRoute.value
    if (route.path !== '/downloads') return
    // 等主栏恢复历史滚动位置后再定位，任务已完成时展示下载记录。
    requestAnimationFrame(() => {
      if (
        router.currentRoute.value !== route ||
        state.stage ||
        state.stageLoading
      )
        return
      const heading =
        document.getElementById('download-queue-title') ??
        document.getElementById('download-records-title')
      heading?.focus({ preventScroll: true })
      heading?.scrollIntoView({ block: 'start', behavior: 'instant' })
    })
  }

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

  // 提交菜单操作时才登记临时搜索结果，并与批量入口共用写入反馈。
  async function addToCustomPlaylist(
    track: SourceTrack,
    playlistId?: string
  ): Promise<void> {
    const target = resolveTrack(track)
    if (target === undefined) {
      notify(t('playlist.registerFailed'), 'error')
      return
    }
    await addToLocalPlaylist(store, [target], playlistId)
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
        label: t('trackMenu.up'),
        iconName: 'arrow-up',
        get disabled() {
          return position.value <= 0
        },
        action: () => move(-1),
      },
      {
        id: 'move-down',
        label: t('trackMenu.down'),
        iconName: 'arrow-down',
        get disabled() {
          return position.value < 0 || position.value >= queue.length - 1
        },
        action: () => move(1),
      },
      {
        id: 'remove',
        label: t('trackMenu.remove'),
        iconName: 'trash-2',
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

  // 列表和队列都操作用户选中的这一首，下载和 MV 查询不会改变当前播放。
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
        label: t('trackMenu.play'),
        iconName: 'play',
        action: play,
        disabled: !canPlay,
      },
      {
        id: 'play-next',
        label: t('trackMenu.next'),
        iconName: 'skip-forward',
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
        label: t('trackMenu.relocate'),
        get disabled() {
          return location.activeId !== null
        },
        action: () => relocate(track),
      })
    }
    const info: ContextMenuEntry[] = [
      {
        id: 'favorite',
        label: t(
          index >= 0 && state.liked[index]
            ? 'trackMenu.unfavorite'
            : 'trackMenu.favorite'
        ),
        iconName: 'heart',
        favorite: index >= 0 && !!state.liked[index],
        disabled: index < 0 && !source,
        action: () => {
          const target = resolveTrack(track)
          if (target !== undefined) return toggleFavorite(target)
        },
      },
    ]
    if (canDownloadTrack(track)) {
      // 菜单打开后可能发生锁定、音质变更或另一入口提交，点击时重新取值。
      const quality = () =>
        requestedDownloadQuality(track, state.settings.downloadQuality)
      info.push({
        id: 'download',
        iconName: 'download',
        // 仅当本曲没有其他可选档位时显示已加入队列。
        get label() {
          return t(
            downloadQueue.allQueued(track, quality())
              ? 'trackMenu.queued'
              : 'trackMenu.download'
          )
        },
        // 仍有空闲档位时允许打开选档面板，由面板禁用已入队的单档。
        get disabled() {
          return (
            !canDownloadTrack(track) ||
            downloadQueue.allQueued(track, quality())
          )
        },
        // 先确认本曲的下载音质，只有用户确认且成功入队后才显示进度链接。
        action: () => {
          downloadQueue.choose(track, quality(), () => {
            notify(t('trackMenu.added', { name: track.title }), 'info', {
              label: t('trackMenu.viewProgress'),
              href: router.resolve('/downloads').href,
              open: openDownloadProgress,
            })
          })
        },
      })
    }
    const knownMv = source && catalogMvId(source)
    const canLookUpMv =
      source &&
      catalogMvCapabilities.value?.[source.platform]?.trackLookup !== false &&
      (source.platform !== 'kugou' || source.kugouAlbumAudioId !== null)
    if (source && (knownMv || canLookUpMv)) {
      info.push({
        id: 'mv',
        label: t(knownMv ? 'trackMenu.watchMv' : 'trackMenu.findMv'),
        iconName: 'video',
        action: () => findAndOpenMv(track, queueIndex),
      })
    }
    // 本地自建歌单入口：可加入已有歌单或新建歌单，已加入项展示勾选状态。
    const customPlaylists = state.myLists.map<ContextMenuEntry>(item => {
      const included = index >= 0 && item.trackIndices.includes(index)
      return {
        id: 'add-to-' + item.id,
        label: t(included ? 'playlist.included' : 'playlist.addTo', {
          name: item.name,
        }),
        iconName: 'list',
        checked: included || undefined,
        disabled: included,
        action: () => addToCustomPlaylist(track, item.id),
      }
    })
    customPlaylists.push({
      id: 'add-to-new-playlist',
      label: t('playlist.createWithTracks'),
      iconName: 'list-plus',
      action: () => addToCustomPlaylist(track),
    })
    // 当前打开自建歌单时，提供将本行曲目从歌单移除的入口。
    const playlistEdits: ContextMenuEntry[] = []
    const activeCustom =
      state.page === 'playlist' && state.customPl
        ? state.myLists.find(item => item.id === state.customPl?.id)
        : undefined
    if (
      activeCustom?.id &&
      index >= 0 &&
      activeCustom.trackIndices.includes(index)
    ) {
      playlistEdits.push({
        id: 'remove-from-playlist',
        label: t('playlist.removeFrom', { name: activeCustom.name }),
        iconName: 'trash-2',
        danger: true,
        action: async () => {
          const target = findTrack(track)
          if (target < 0) return
          const result = await removeTrackFromCustomPlaylist(
            activeCustom.id,
            target
          )
          if (!result.saved) notifyPlaylistFailure()
          else if (result.removed)
            notify(t('playlist.removedTrack', { name: activeCustom.name }))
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

  return { sections, findTrack, resolveTrack }
}
