import { getSimilarTracks, type CatalogTrack } from '@/api'
import { catalogPlaybackKey } from '@/services/player/preferences'
import type { PlayerState } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'
import { metaSeed } from '@/utils/stable-seed'

interface RadioOptions {
  state: PlayerState
  tracks: SourceTrack[]
  registerCatalogTracks: (tracks: CatalogTrack[]) => number[]
  selectTrack: (index: number, autoplay: boolean, direction?: number) => void
  resume: () => void
  finishWithoutNext: () => void
  refresh: () => void
}

interface RadioSession {
  /** 本次电台的种子曲库索引及稳定身份。 */
  seed: number
  seedKey: string
  /** 本次电台拥有的真实队列，其他播放操作替换后旧请求自动失效。 */
  queue: number[]
  /** 获取网易云相似歌曲的请求。 */
  request?: AbortController
  /** 末尾缺少下一首时的单次推进意图，记录是否已经自然播完。 */
  waiting?: { index: number; ended: boolean }
  /** 队列经过手动编辑后，远端曲目只补到末尾。 */
  edited: boolean
  /** 用户移出的歌曲在同一电台内不再自动补回。 */
  excluded: Set<string>
  /** 私人 FM 只沿当前账号继续请求官方批次。 */
  privateFm?: {
    load: (signal: AbortSignal) => Promise<CatalogTrack[]>
    finish: (failed: boolean) => void
  }
}

// 按电台会话协调本机候选、在线相似歌和播放器实际队列。
export function createSongRadio(options: RadioOptions) {
  const { state, tracks } = options
  let session: RadioSession | undefined

  // 复用播放器的稳定身份，按原有顺序去重并尊重这次电台的移除操作。
  function uniqueIndices(
    indices: number[],
    excluded = new Set<string>()
  ): number[] {
    const seen = new Set(excluded)
    return indices.filter(index => {
      const source = tracks[index]?.catalog
      if (!source) return false
      const key = catalogPlaybackKey(source)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  // 已收录曲目继续按同专辑、同歌手及稳定顺序提供即时首播后的节目。
  function localOrder(seedIndex: number): number[] {
    const seed = tracks[seedIndex]
    if (!seed) return []
    const sameAlbum: number[] = []
    const sameArtist: number[] = []
    const rest: number[] = []
    tracks.forEach((track, index) => {
      if (index === seedIndex || !track.catalog) return
      if (seed.album !== '—' && track.album === seed.album)
        sameAlbum.push(index)
      else if (track.artist === seed.artist) sameArtist.push(index)
      else rest.push(index)
    })
    rest.sort(
      (a, b) =>
        metaSeed(seed.title + '|' + tracks[a]!.title) -
        metaSeed(seed.title + '|' + tracks[b]!.title)
    )
    return [...sameAlbum, ...sameArtist, ...rest]
  }

  // 只有会话、种子和队列仍由同一个电台持有时，异步结果才可以写入。
  function currentSession(active: RadioSession): boolean {
    const source = tracks[active.seed]?.catalog
    return (
      session === active &&
      state.radioOn &&
      state.radioSeed === active.seed &&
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
    state.radioLoading = false
    state.radioOn = false
    state.radioSeed = null
    state.radioMode = null
  }

  // 停止电台时保留当前歌和播放位置，清空电台专用队列和撤销记录。
  function stop(): void {
    reset()
    state.queue = tracks[state.idx]?.catalog ? [state.idx] : []
    state.queueRemoval = null
    options.refresh()
  }

  // 播完或手动下一首到达队尾时，优先等唯一在途的请求，再用本机候选续播。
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
    if (active.privateFm) {
      active.waiting = {
        index: state.idx,
        ended: ended || active.waiting?.ended === true,
      }
      if (!active.request) {
        const request = (active.request = new AbortController())
        state.radioLoading = true
        void loadPrivateFm(active, active.privateFm, request)
      }
      return
    }

    const known = uniqueIndices(
      [active.seed, ...localOrder(active.seed)],
      active.excluded
    )
    const queued = new Set(active.queue)
    const fresh = known.filter(index => !queued.has(index))
    if (!fresh.length && active.request) {
      active.waiting = {
        index: state.idx,
        ended: ended || active.waiting?.ended === true,
      }
      return
    }

    const candidates = fresh.length
      ? fresh
      : known.filter(index => index !== state.idx)
    if (!fresh.length) {
      candidates.sort(
        (a, b) =>
          metaSeed('again' + active.queue.length + '|' + tracks[a]!.title) -
          metaSeed('again' + active.queue.length + '|' + tracks[b]!.title)
      )
    }
    const first = candidates[0]
    if (first === undefined) {
      stop()
      if (ended) options.finishWithoutNext()
      return
    }

    active.waiting = undefined
    active.queue.splice(
      0,
      active.queue.length,
      state.idx,
      ...candidates.slice(0, 6)
    )
    state.queueRemoval = null
    options.refresh()
    options.selectTrack(first, true, 1)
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

  // 在线结果优先补在当前曲之后，同时保留已走过的前缀和手动编辑后的队列顺序。
  async function loadSimilar(
    active: RadioSession,
    request: AbortController,
    id: string
  ): Promise<void> {
    try {
      const result = await getSimilarTracks(id, request.signal)
      if (request.signal.aborted || !currentSession(active)) return
      const position = active.queue.indexOf(state.idx)
      if (position < 0) return
      const online = remoteIndices(
        result,
        new Set([...active.excluded, active.seedKey])
      )
      if (online.length) {
        const insertion = active.edited ? active.queue.length : position + 1
        const prefix = active.queue.slice(0, insertion)
        const merged = uniqueIndices(
          [...prefix, ...online, ...active.queue.slice(insertion)],
          active.excluded
        )
        active.queue.splice(0, active.queue.length, ...merged)
      }
    } catch {
      // 在线失败继续使用本机候选，不打断正在播放的种子。
    } finally {
      if (
        session === active &&
        active.request === request &&
        !currentSession(active)
      ) {
        reset()
        options.refresh()
      } else if (currentSession(active) && active.request === request) {
        active.request = undefined
        state.radioLoading = false
        const waiting = active.waiting
        active.waiting = undefined
        if (waiting?.index === state.idx) advanceAtTail(waiting.ended)
        else options.refresh()
      }
    }
  }

  // 右键可直接换种子，电台页则使用当前歌。节目先开始播放，再拉取在线相似歌曲。
  function start(seed = state.idx): void {
    const source = tracks[seed]?.catalog
    if (!source) return
    reset()
    state.queue = uniqueIndices([seed, ...localOrder(seed)])
    state.queueRemoval = null
    state.radioSeed = seed
    state.radioOn = true
    state.radioMode = 'song'
    const active: RadioSession = {
      seed,
      seedKey: catalogPlaybackKey(source),
      queue: state.queue,
      edited: false,
      excluded: new Set(),
    }
    session = active
    if (source.platform === 'netease') {
      active.request = new AbortController()
      state.radioLoading = true
    }
    if (seed === state.idx) {
      options.refresh()
      options.resume()
    } else options.selectTrack(seed, true)
    if (active.request) void loadSimilar(active, active.request, source.id)
  }

  // 私人 FM 从已验证的首批节目开始，队尾只请求同账号的下一批。
  function startPrivateFm(
    songs: CatalogTrack[],
    source: NonNullable<RadioSession['privateFm']>
  ): boolean {
    const queue = remoteIndices(songs)
    const seed = queue[0]
    const track = seed === undefined ? undefined : tracks[seed]?.catalog
    if (seed === undefined || !track) return false
    reset()
    state.queue = queue
    state.queueRemoval = null
    state.radioSeed = seed
    state.radioOn = true
    state.radioMode = 'private-fm'
    session = {
      seed,
      seedKey: catalogPlaybackKey(track),
      queue: state.queue,
      edited: false,
      excluded: new Set(),
      privateFm: source,
    }
    options.selectTrack(seed, true)
    return true
  }

  // 队尾合并同账号的有效新节目，撤销、换队列、手动暂停均会保留最新用户操作。
  async function loadPrivateFm(
    active: RadioSession,
    source: NonNullable<RadioSession['privateFm']>,
    request: AbortController
  ): Promise<void> {
    let songs: CatalogTrack[] = []
    let failed = false
    try {
      songs = await source.load(request.signal)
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
    state.radioLoading = false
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
      source.finish(failed)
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

  // 保留用户编辑的接续顺序，同时记录移除或撤销的歌曲身份。
  function editedQueue(index?: number, removed = false): void {
    if (!session || !currentSession(session)) return
    session.edited = true
    const source = index === undefined ? undefined : tracks[index]?.catalog
    if (!source) return
    const key = catalogPlaybackKey(source)
    if (removed) session.excluded.add(key)
    else session.excluded.delete(key)
  }

  return {
    start,
    startPrivateFm,
    stop,
    reset,
    advanceAtTail,
    cancelAdvance,
    editedQueue,
  }
}
