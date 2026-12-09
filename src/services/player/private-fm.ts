import type { CatalogTrack } from '@/api'
import { catalogPlaybackKey } from '@/services/player/preferences'
import type { PlayerState } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'

interface PrivateFmOptions {
  state: PlayerState
  tracks: SourceTrack[]
  registerCatalogTracks: (tracks: CatalogTrack[]) => number[]
  selectTrack: (index: number, autoplay: boolean, direction?: number) => void
  finishWithoutNext: () => void
  refresh: () => void
}

interface PrivateFmSource {
  load: (signal: AbortSignal) => Promise<CatalogTrack[]>
  finish: (failed: boolean) => void
}

interface PrivateFmSession {
  /** 首批节目的首曲在曲库中的索引及稳定身份。 */
  seed: number
  seedKey: string
  /** 当前私人 FM 的真实队列，替换队列后旧请求自动失效。 */
  queue: number[]
  /** 获取当前账号下一批节目的请求。 */
  request?: AbortController
  /** 末尾缺少下一首时的单次推进意图，记录是否已经自然播完。 */
  waiting?: { index: number; ended: boolean }
  /** 用户移出的歌曲在本次私人 FM 会话中不再自动补回。 */
  excluded: Set<string>
  /** 私人 FM 只沿当前账号继续请求官方批次。 */
  source: PrivateFmSource
}

// 协调网易云私人 FM 的节目分页、队列编辑与续播。
export function createPrivateFm(options: PrivateFmOptions) {
  const { state, tracks } = options
  let session: PrivateFmSession | undefined

  // 只有当前私人 FM 会话仍持有队列且首曲身份一致时，异步结果才可以写入。
  function currentSession(active: PrivateFmSession): boolean {
    const source = tracks[active.seed]?.catalog
    return (
      session === active &&
      state.radioOn &&
      state.queue === active.queue &&
      !!source &&
      catalogPlaybackKey(source) === active.seedKey
    )
  }

  // 停止旧会话与排队的自动续播，交由调用者决定新队列。
  function reset(): void {
    const previous = session
    session = undefined
    previous?.request?.abort()
    state.radioOn = false
  }

  // 停止私人 FM 时保留当前歌和播放位置，清空节目队列和撤销记录。
  function stop(): void {
    if (!session) return
    reset()
    state.queue = tracks[state.idx]?.catalog ? [state.idx] : []
    state.queueRemoval = null
    options.refresh()
  }

  // 播完或手动下一首到达队尾时，合并后续操作并等同账号的新节目。
  function advanceAtTail(ended: boolean): void {
    const active = session
    if (!active || !currentSession(active)) return
    const position = active.queue.indexOf(state.idx)
    if (position < 0) return
    const next = active.queue[position + 1]
    if (next !== undefined) {
      active.waiting = undefined
      options.selectTrack(next, true, 1)
      return
    }
    active.waiting = {
      index: state.idx,
      ended: ended || active.waiting?.ended === true,
    }
    if (!active.request) {
      const request = (active.request = new AbortController())
      void loadPrivateFm(active, request)
    }
  }

  // 排除不属于当前来源的曲目和已见标识，保持平台返回顺序。
  function remoteIndices(
    items: CatalogTrack[],
    excluded = new Set<string>()
  ): number[] {
    const seen = new Set(excluded)
    const candidates = Array.isArray(items)
      ? items.filter(item => {
          if (
            item?.platform !== 'netease' ||
            typeof item.id !== 'string' ||
            !/^[1-9]\d{0,19}$/.test(item.id) ||
            typeof item.title !== 'string' ||
            !item.title.trim() ||
            !Array.isArray(item.artists) ||
            !item.artists.every(name => typeof name === 'string') ||
            typeof item.sourceUrl !== 'string'
          )
            return false
          const key = catalogPlaybackKey(item)
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
      : []
    return options.registerCatalogTracks(candidates)
  }

  // 私人 FM 从已验证的首批节目开始，队尾只请求同账号的下一批。
  function start(songs: CatalogTrack[], source: PrivateFmSource): boolean {
    const queue = remoteIndices(songs)
    const seed = queue[0]
    const track = seed === undefined ? undefined : tracks[seed]?.catalog
    if (seed === undefined || !track) return false
    reset()
    state.queue = queue
    state.queueRemoval = null
    state.radioOn = true
    session = {
      seed,
      seedKey: catalogPlaybackKey(track),
      queue: state.queue,
      excluded: new Set(),
      source,
    }
    options.selectTrack(seed, true)
    return true
  }

  // 队尾合并同账号的有效新节目，撤销、换队列、手动暂停均会保留最新用户操作。
  async function loadPrivateFm(
    active: PrivateFmSession,
    request: AbortController
  ): Promise<void> {
    let songs: CatalogTrack[] = []
    let failed = false
    try {
      songs = await active.source.load(request.signal)
    } catch {
      failed = true
    }
    if (request.signal.aborted || session !== active) return
    if (!currentSession(active)) {
      reset()
      options.refresh()
      return
    }
    active.request = undefined
    const waiting = active.waiting
    active.waiting = undefined
    const excluded = new Set(active.excluded)
    for (const index of active.queue) {
      const track = tracks[index]?.catalog
      if (track) excluded.add(catalogPlaybackKey(track))
    }
    const next = remoteIndices(songs, excluded)
    if (!next.length) {
      stop()
      if (waiting?.ended && state.idx === waiting.index)
        options.finishWithoutNext()
      active.source.finish(failed)
      return
    }
    active.queue.push(...next)
    options.refresh()
    if (waiting && state.idx === waiting.index) advanceAtTail(waiting.ended)
  }

  // 手动暂停、选歌或调整进度时，结果仍可进队，但不替用户跳歌。
  function cancelAdvance(): void {
    if (session) session.waiting = undefined
  }

  // 记录用户移除或加回的曲目，后续节目批次据此排除已移除的曲目。
  function editedQueue(index: number, removed = false): void {
    if (!session || !currentSession(session)) return
    const source = tracks[index]?.catalog
    if (!source) return
    const key = catalogPlaybackKey(source)
    if (removed) session.excluded.add(key)
    else session.excluded.delete(key)
  }

  return {
    start,
    stop,
    reset,
    advanceAtTail,
    cancelAdvance,
    editedQueue,
  }
}
