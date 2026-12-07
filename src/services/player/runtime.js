import { createFullscreenMotion } from '@/services/player/fullscreen-motion'
import { fullscreenTitleClass } from '@/services/player/fullscreen-title'
import { parseEqualizerGains } from '@/services/player/equalizer'
import { createCatalogAudio } from '@/services/player/catalog-audio'
import {
  loadCachedCatalogLyrics,
  readOnlyCatalogLyrics,
} from '@/services/player/catalog-lyrics'
import { createSongRadio } from '@/services/player/song-radio'
import { metaSeed } from '@/utils/stable-seed'
import {
  createLyricWindow,
  lyricRow,
  mountedLyricRows,
} from '@/services/player/lyric-window'
import { getCatalogLyrics } from '@/api'
import { getNeteaseAccountMode } from '@/api/netease-home'
import {
  defaultCover,
  emptyTrack,
  isLinkedMusicPlatform,
  playbackQualityKeys,
} from '@/constants/music'
import { notify } from '@/services/notification'
import {
  catalogPlaybackKey,
  playbackPreferenceKey,
  recentSearches,
} from '@/services/player/preferences'
import {
  isBrowserAudioFile,
  isPlayableTrack,
  toBrowserAudioTrack,
} from '@/services/player/local-audio'
import {
  favoriteHint,
  favoriteKey,
  favoriteTarget,
} from '@/services/player/favorites'
import { apiBaseUrl } from '@/utils/http'
import {
  isInstrumentalMarker,
  isPersistableStageKey,
  maxStageBookmarks,
  minStageLoopSeconds,
  normalizeStageOffset,
  parseStageNotes,
  stageMediaRange,
  stageNotesKey,
  writeStageNotes,
} from '@/services/player/stage-practice'

// 此文件直接迁自 ui/music-player-glass-vs-minimal.html 的脚本。
// 页面、列表和状态由 Vue / Pinia 管理；保留播放时序、歌词跟随和原始动画协调。
export function mountSourcePlayer(root, options = {}) {
  const nativeDocument = root.ownerDocument
  const nativeWindow = nativeDocument.defaultView
  const cleanups = []
  const timeouts = new Set()
  const frames = new Set()
  const bound = new WeakMap()
  // 路由组件重复挂载时只绑定新节点，公共布局监听在卸载时统一释放。
  function listenElement(el, type, handler, config) {
    const key = type + '|' + handler.toString()
    let keys = bound.get(el)
    if (!keys) {
      keys = new Set()
      bound.set(el, keys)
    }
    if (keys.has(key)) return
    keys.add(key)
    el.addEventListener(type, handler, config)
  }
  let destroyed = false
  let nativeDirection = 1

  // 将原稿查询限定在当前页面，避免影响独立桌面窗口或其他 Vue 视图。
  const document = {
    get body() {
      return nativeDocument.body
    },
    get activeElement() {
      return nativeDocument.activeElement
    },
    querySelectorAll: selector => root.querySelectorAll(selector),
    getElementById: id => root.querySelector('[id="' + id + '"]'),
    createElement: tag => nativeDocument.createElement(tag),
    addEventListener(type, handler, config) {
      nativeDocument.addEventListener(type, handler, config)
      cleanups.push(() =>
        nativeDocument.removeEventListener(type, handler, config)
      )
    },
  }
  const window = nativeWindow

  // 注册需要在 Vue 页面退出时移除的原稿窗口监听。
  function listenWindow(type, handler, config) {
    nativeWindow.addEventListener(type, handler, config)
    cleanups.push(() => nativeWindow.removeEventListener(type, handler, config))
  }
  // 跟踪原稿延时动画，卸载后取消尚未执行的回调。
  function setTimeout(handler, delay) {
    const id = nativeWindow.setTimeout(() => {
      timeouts.delete(id)
      if (!destroyed) handler()
    }, delay)
    timeouts.add(id)
    return id
  }
  // 原稿取消动画延时后同步释放记录。
  function clearTimeout(id) {
    nativeWindow.clearTimeout(id)
    timeouts.delete(id)
  }
  // 跟踪原稿视差、歌词和切歌过渡的动画帧。
  function requestAnimationFrame(handler) {
    const id = nativeWindow.requestAnimationFrame(time => {
      frames.delete(id)
      if (!destroyed) handler(time)
    })
    frames.add(id)
    return id
  }
  // 原稿主动停止动画时同时清理帧记录。
  function cancelAnimationFrame(id) {
    nativeWindow.cancelAnimationFrame(id)
    frames.delete(id)
  }

  const TRACKS = options.tracks
  // 转义曲目和歌词文字，保持原稿生成内容的安全边界。
  function escHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
  }
  const noLines = []
  const unavailableLines = [{ t: 0, o: '暂无歌词', tr: '' }]
  // 歌词只使用当前曲目的真实时间轴，空播放器不创建歌词行。
  function fsLinesFor(idx) {
    if (!TRACKS[idx]) return noLines
    return catalogLyrics || unavailableLines
  }
  // 在有序时间轴中定位当前句，首句之前返回 -1，支持向前或向后拖动。
  function lyricIndexAt(lines, time) {
    let left = 0,
      right = lines.length
    while (left < right) {
      const mid = Math.floor((left + right) / 2)
      if (lines[mid].t <= time + 0.001) left = mid + 1
      else right = mid
    }
    return left - 1
  }
  var VOL_SPK = '<path d="M11 5L6 9H3v6h3l5 4z"/>'
  var ICON_VOL_HIGH =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    VOL_SPK +
    '<path d="M15.5 8.5a5 5 0 010 7"/><path d="M18.6 5.4a9.5 9.5 0 010 13.2"/></svg>'
  var ICON_VOL_LOW =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    VOL_SPK +
    '<path d="M15.5 10a2.9 2.9 0 010 4"/></svg>'
  var ICON_VOL_MUTE =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    VOL_SPK +
    '<path d="M16 9.6l5.4 5.4M21.4 9.6L16 15"/></svg>'
  const state = options.state
  // 所有红心入口将点击时的曲库位置交给同一个账号收藏流程。
  function toggleFavorite() {
    return options.toggleFavorite(state.idx)
  }
  // 平台页和电台页各自沿用宽内容模式，其余页面保持常规面板设置。
  function nowPlayingKey() {
    return state.page === 'connect' || state.page === 'radio'
      ? 'npWideOpen'
      : 'npOpen'
  }
  let catalogLyrics = null
  let catalogLyricsStatus = TRACKS[state.idx]?.localAudio ? 'empty' : 'idle'
  let hasTimedLyrics = false
  let stageRequest
  let stageTrigger
  let lyricRequest
  let wordCue
  let wordFrame
  let stageLoopTimer
  let stageLoopFollowsLyric = false
  let stageNotes = new Map()
  try {
    stageNotes = parseStageNotes(window.localStorage.getItem(stageNotesKey))
  } catch {
    // 浏览器拒绝读取存储时，仍可打开全屏并播放。
  }
  restoreStageTrackNotes()
  const audio = createCatalogAudio(root, {
    // 播放媒体时钟是区间回跳、歌词和进度的唯一来源。
    time(time, duration) {
      const track = TRACKS[state.idx]
      if (track?.localAudio && duration > 0 && track.dur !== duration)
        track.dur = duration
      if (state.resumeTime > 0 && duration > 0) {
        const target = Math.min(duration - 0.1, state.resumeTime)
        state.resumeTime = 0
        audio.seek(Math.max(0, target))
        state.t = Math.max(0, target)
        state.streamDuration = duration
        render()
        return
      }
      const durationChanged = state.streamDuration !== duration
      state.streamDuration = duration
      if (
        durationChanged &&
        duration > 0 &&
        state.stageLoop &&
        (state.stageLoop.start >= duration ||
          (state.stageLoop.end ?? 0) > duration)
      )
        clearStageLoop()
      if (state.playing && restartStageLoopAt(time)) return
      state.t = time
      if (durationChanged) render()
      else renderClock()
    },
    equalizer(status) {
      state.equalizerStatus = status
    },
    // 输出菜单只跟随已完成的真实媒体路由。
    output(device) {
      state.audioOutput.active = device
      state.settings.output = device
    },
    // 播放或暂停后同步撤销、恢复本次区间的媒体时钟检查。
    playing(playing) {
      state.playing = playing
      if (
        playing &&
        isPlayableTrack(TRACKS[state.idx]) &&
        state.recent[0] !== state.idx
      ) {
        state.recent = [
          state.idx,
          ...state.recent.filter(index => index !== state.idx),
        ]
      }
      render()
      scheduleStageLoop()
    },
    status(status) {
      state.catalogStatus = status
    },
    // 底栏与全屏按钮共用音频请求的生命周期。
    loading(loading) {
      if (state.audioLoading === loading) return
      state.audioLoading = loading
      options.onStateChange?.(getSnapshot())
    },
    // 公布实际音源档位和码率，换源时随音频一起清除。
    quality(quality, bitrateKbps) {
      state.actualQuality = quality
      state.actualBitrateKbps = bitrateKbps
    },
    handoff: handoffLocalTrack,
    ended: finishPlayback,
  })
  const radio = createSongRadio({
    state,
    tracks: TRACKS,
    registerCatalogTracks: options.registerCatalogTracks,
    selectTrack,
    // 开启电台时若种子已经是当前曲，直接沿用音源和当前进度。
    resume: () => setPlaying(true),
    // 播完且没有下一首时恢复原有的停止与进度状态。
    finishWithoutNext: () => {
      setPlaying(false)
      seekTo(0)
    },
    // 电台候选变化后同步所有视图里的真实队列。
    refresh: () => {
      buildLists()
      render()
    },
  })

  // 在线歌曲以音频时长为准，加载前用平台曲目时长。
  function currentDuration() {
    return (
      state.streamDuration ||
      (state.catalogStatus === 'preview' && lyricsReadOnly()
        ? 0
        : TRACKS[state.idx]?.dur || 0)
    )
  }

  // 播放范围未确认或是试听时，先以原平台整曲文本提供阅读。
  function lyricsReadOnly() {
    return (
      state.catalogStatus === 'preview' ||
      readOnlyCatalogLyrics(
        TRACKS[state.idx]?.catalog?.platform,
        state.catalogStatus
      )
    )
  }

  // 所有视图共用实际播放时钟；主动离开循环范围后恢复普通播放。
  function seekTo(time, keepLoop = false, expectedTrack) {
    audio.position()
    if (
      !TRACKS[state.idx] ||
      (expectedTrack !== undefined && state.idx !== expectedTrack)
    )
      return
    radio.cancelAdvance()
    state.resumeTime = 0
    state.t = Math.max(0, Math.min(currentDuration(), time))
    const loop = state.stageLoop
    if (
      !keepLoop &&
      loop?.end != null &&
      (state.t < loop.start || state.t >= loop.end)
    )
      clearStageLoop()
    if (isPlayableTrack(TRACKS[state.idx])) audio.seek(state.t)
    renderClock()
    scheduleStageLoop()
  }

  // 媒体报告当前真实可播范围后才开放波形、循环和时间书签。
  function stageCanSeek() {
    const status = state.catalogStatus
    return (
      Number.isFinite(state.streamDuration) &&
      state.streamDuration > 0 &&
      (status === 'full' || status === 'preview' || status === 'unknown') &&
      isPlayableTrack(TRACKS[state.idx])
    )
  }

  // 全屏工具只对触发时的实际曲目定位，避免本机交接覆盖下一首的位置。
  function seekStage(seconds) {
    if (stageCanSeek() && Number.isFinite(seconds))
      seekTo(seconds, false, state.idx)
  }

  // 用不可变的原始歌词和已选偏移得到统一歌词时钟。
  function stageLyricTime(seconds) {
    return seconds - state.stageLyricOffset / 1000
  }

  // 将歌词时间转换为用户操作时应定位的实际音频秒数。
  function stageLyricPosition(seconds) {
    return seconds + state.stageLyricOffset / 1000
  }

  // 将当前歌词状态和区间发布给 Vue 舞台，只在实际内容变化时触发刷新。
  function syncStagePractice(index) {
    state.stageCanSeek = stageCanSeek()
    state.stageLyricsStatus =
      catalogLyrics && lyricsReadOnly() ? 'preview' : catalogLyricsStatus
    const range = getStageLyricRange(index)
    const previous = state.stageLyricRange
    if (previous?.start !== range?.start || previous?.end !== range?.end)
      state.stageLyricRange = range
  }

  // 按指定歌词位置取得实际音频区间，供当前句、上下文菜单和键盘复读共用。
  function getStageLyricRange(index) {
    const line = catalogLyrics?.[index]
    const next = catalogLyrics?.[index + 1]
    return line && !lyricsReadOnly() && stageCanSeek()
      ? stageMediaRange(
          stageLyricPosition(line.t),
          next ? stageLyricPosition(next.t) : state.streamDuration,
          state.streamDuration
        )
      : null
  }

  // 当前播放器的稳定键与队列恢复一致，浏览器临时文件在本次会话内仍可使用时间书签。
  function stageTrackKey() {
    const track = TRACKS[state.idx]
    return isPlayableTrack(track) ? playbackPreferenceKey(track) : undefined
  }

  // 初始化或切歌时恢复当前曲目的已存校准和书签。
  function restoreStageTrackNotes() {
    const notes = stageNotes.get(stageTrackKey())
    state.stageLyricOffset = notes?.offset ?? 0
    state.stageBookmarks = notes?.bookmarks ?? []
  }

  // 先完成持久化再更新界面，写入失败时保留上一次有效记录。
  function saveStageTrackNotes(offset, bookmarks) {
    const key = stageTrackKey()
    if (!key) return false
    const next = new Map(stageNotes)
    if (offset || bookmarks.length) next.set(key, { offset, bookmarks })
    else next.delete(key)
    if (isPersistableStageKey(key)) {
      try {
        writeStageNotes(window.localStorage, next)
      } catch {
        notify('未能保存本机曲目记录，请检查存储空间后重试。', 'error')
        return false
      }
    }
    stageNotes = next
    restoreStageTrackNotes()
    return true
  }

  // 统一校准逐句、逐字和词句跳转；练唱区间随时间轴变化后可重新设定。
  function setStageLyricOffset(offsetMs) {
    if (!catalogLyrics || lyricsReadOnly() || !Number.isFinite(offsetMs)) return
    const offset = normalizeStageOffset(offsetMs)
    if (
      offset === state.stageLyricOffset ||
      !saveStageTrackNotes(offset, state.stageBookmarks)
    )
      return
    if (stageLoopFollowsLyric) clearStageLoop()
    const fl = root.querySelector('[data-fs-lyrics]')
    if (fl) fl._lines = null
    renderClock(true)
  }

  // 以当前真实媒体位置记录书签，同一时间点附近重复点击不会增加副本。
  function addStageBookmark() {
    const key = stageTrackKey()
    const mediaTime = audio.position()
    if (
      !stageCanSeek() ||
      stageTrackKey() !== key ||
      !Number.isFinite(mediaTime)
    )
      return
    const time =
      Math.round(
        Math.max(0, Math.min(86400, state.streamDuration, mediaTime)) * 100
      ) / 100
    if (state.stageBookmarks.some(point => Math.abs(point - time) < 0.1)) return
    if (state.stageBookmarks.length >= maxStageBookmarks) {
      notify('这首曲目已达到 32 个时间书签。')
      return
    }
    saveStageTrackNotes(
      state.stageLyricOffset,
      [...state.stageBookmarks, time].sort((a, b) => a - b)
    )
  }

  // 单独移除用户选中的时间书签，保留其他曲目和歌词校准。
  function removeStageBookmark(seconds) {
    if (!state.stageBookmarks.includes(seconds)) return
    saveStageTrackNotes(
      state.stageLyricOffset,
      state.stageBookmarks.filter(time => time !== seconds)
    )
  }

  // 在同一个实际媒体时钟达到 B 点后回到 A 点，播放时钟无需新建音频元素。
  function restartStageLoopAt(seconds) {
    const loop = state.stageLoop
    if (
      loop?.end == null ||
      !Number.isFinite(seconds) ||
      seconds < loop.end ||
      !stageCanSeek()
    )
      return false
    seekTo(loop.start, true, state.idx)
    return true
  }

  // 计时器仅用于唤醒检查，实际触发以媒体位置为准，后台时仍有媒体事件兜底。
  function scheduleStageLoop(position = state.t) {
    if (stageLoopTimer !== undefined) {
      clearTimeout(stageLoopTimer)
      stageLoopTimer = undefined
    }
    const loop = state.stageLoop
    if (!state.playing || loop?.end == null) return
    const delay = Math.max(16, Math.min(250, (loop.end - position) * 1000))
    const timer = setTimeout(() => {
      if (stageLoopTimer !== timer) return
      stageLoopTimer = undefined
      if (state.stageLoop !== loop || !state.playing) return
      const time = audio.position()
      if (state.stageLoop !== loop || !state.playing) return
      if (Number.isFinite(time) && restartStageLoopAt(time)) return
      scheduleStageLoop(time)
    }, delay)
    stageLoopTimer = timer
  }

  // 启用已确认的区间，停止当前曲目的本机衔接预读并从区间内继续。
  function enableStageLoop(start, end, followsLyric) {
    const trackIndex = state.idx
    const mediaTime = audio.position()
    if (
      trackIndex !== state.idx ||
      !stageCanSeek() ||
      !Number.isFinite(mediaTime)
    )
      return
    const range = stageMediaRange(start, end, state.streamDuration)
    if (!range || range.end - range.start + 0.0001 < minStageLoopSeconds) {
      notify('循环区间至少需要 0.25 秒。')
      return
    }
    state.stageLoop = range
    stageLoopFollowsLyric = followsLyric
    audio.setLocalTransitionTarget(undefined)
    if (mediaTime < range.start || mediaTime >= range.end)
      seekTo(range.start, true, trackIndex)
    else scheduleStageLoop(mediaTime)
  }

  // A、B 按钮读取真实播放位置，不依赖上一次界面刷新后的进度文本。
  function setStageLoopPoint(point) {
    const trackIndex = state.idx
    const position = audio.position()
    if (
      trackIndex !== state.idx ||
      !stageCanSeek() ||
      !Number.isFinite(position)
    )
      return
    if (point === 'end') {
      if (state.stageLoop)
        enableStageLoop(state.stageLoop.start, position, false)
      return
    }
    if (position > state.streamDuration - minStageLoopSeconds) {
      notify('请将 A 点设在曲目结束前。')
      return
    }
    clearStageLoop()
    state.stageLoop = { start: position, end: null }
  }

  // 整曲波形的选区和 A、B 按钮使用同一实际循环规则。
  function setStageLoopRange(start, end) {
    enableStageLoop(start, end, false)
  }

  // 重复操作结束复读，未指定行时选用当前同步句，否则按用户点选的歌词行处理。
  function loopStageLyric(index) {
    const range =
      index === undefined ? state.stageLyricRange : getStageLyricRange(index)
    if (!range) return
    if (
      stageLoopFollowsLyric &&
      state.stageLoop?.start === range.start &&
      state.stageLoop.end === range.end
    )
      clearStageLoop()
    else enableStageLoop(range.start, range.end, true)
  }

  // 解除区间时恢复现有队列；已排定的旧回跳检查同步取消。
  function clearStageLoop(restoreTransition = true) {
    state.stageLoop = null
    stageLoopFollowsLyric = false
    scheduleStageLoop()
    if (restoreTransition)
      audio.setLocalTransitionTarget(localTransitionTarget())
  }

  // 先读取当前曲目的持久歌词缓存，未命中时请求平台，切歌后忽略上一请求结果。
  async function loadCatalogLyrics(track) {
    lyricRequest?.abort()
    const request = new AbortController()
    lyricRequest = request
    catalogLyricsStatus = 'loading'
    syncStagePractice(-1)
    try {
      const lines = await loadCachedCatalogLyrics(
        apiBaseUrl,
        catalogPlaybackKey(track),
        request.signal,
        signal => getCatalogLyrics(track.platform, track.id, signal)
      )
      if (request.signal.aborted) return
      if (isInstrumentalMarker(lines)) catalogLyricsStatus = 'instrumental'
      else if (lines.length) {
        catalogLyricsStatus = 'ready'
        catalogLyrics = lines
        hasTimedLyrics = lines.some(
          line => line.words || line.trWords || line.romanizedWords
        )
        state.hasRomanization = lines.some(line => line.romanized)
      } else catalogLyricsStatus = 'empty'
      render()
    } catch {
      if (!request.signal.aborted) {
        catalogLyricsStatus = 'error'
        renderClock(true)
      }
    } finally {
      if (lyricRequest === request) lyricRequest = undefined
    }
  }

  // 由歌词区的错误状态重新向该曲目请求歌词，合并反复点击。
  function retryStageLyrics() {
    const source = TRACKS[state.idx]?.catalog
    if (source && !lyricRequest && catalogLyricsStatus === 'error')
      void loadCatalogLyrics(source)
  }
  const { animateFsTrackChange, animateFsEntrance, cancelFsStageAnims } =
    createFullscreenMotion({
      players,
      state,
      tracks: TRACKS,
      document,
      window,
      setTimeout,
      queueNextTi,
    })
  var fsCloseTimer = null
  // 用户切换系统减少动态效果时，立即交还舞台的 CSS 静止状态。
  const stageMotionPreference = window.matchMedia(
    '(prefers-reduced-motion: reduce)'
  )
  function cancelStageMotion() {
    players().forEach(function (p) {
      cancelFsStageAnims(p.querySelector('[data-fs]'))
    })
  }
  function syncStageMotionPreference() {
    if (stageMotionPreference.matches) cancelStageMotion()
    if (wordCue) paintLyricWords(audio.position() ?? state.t)
  }
  stageMotionPreference.addEventListener('change', syncStageMotionPreference)
  cleanups.push(() => {
    stageMotionPreference.removeEventListener(
      'change',
      syncStageMotionPreference
    )
    cancelStageMotion()
  })

  // 仅更新正在唱的句子，暂停和拖动时也用真实媒体位置重算填色。
  function paintLyricWords(time) {
    const smooth = state.settings.motion && !stageMotionPreference.matches
    const lyricTime = stageLyricTime(time)
    for (const part of wordCue.parts) {
      const elapsed = lyricTime - part.word.start
      const progress =
        smooth && part.word.duration > 0
          ? Math.max(0, Math.min(1, elapsed / part.word.duration))
          : Number(elapsed >= 0)
      const percent = Math.round(progress * 100)
      if (part.percent === percent) continue
      part.percent = percent
      part.node.style.setProperty('--sung', percent + '%')
    }
    if (wordCue.originalEnd !== undefined) {
      wordCue.row?.classList.toggle(
        'stage-lyric-sung',
        smooth && lyricTime >= wordCue.originalEnd
      )
    }
  }

  // 全屏播放时跟随媒体时钟跨越句边界，离开全屏或暂停后停止逐帧更新。
  function tickLyricWords() {
    wordFrame = undefined
    if (!wordCue || !state.stage || !state.playing) return
    const time = audio.position()
    if (time === undefined) return
    if (restartStageLoopAt(time)) return
    const lyricTime = stageLyricTime(time)
    if (
      lyricTime + 0.001 >= wordCue.next ||
      lyricTime + 0.001 < wordCue.start
    ) {
      state.t = time
      renderClock()
      return
    }
    paintLyricWords(time)
    wordFrame = requestAnimationFrame(tickLyricWords)
  }

  // 所有全屏主题共享实际媒体位置和词段时钟，只更新当前唱句。
  function syncLyricWords(lines, index) {
    const viewport = state.stage && root.querySelector('[data-fs-lyrics]')
    if (!viewport || !hasTimedLyrics || lyricsReadOnly()) {
      wordCue?.row?.classList.remove('stage-lyric-sung')
      wordCue = undefined
    } else {
      const line = lines[index]
      const row =
        line?.words || line?.trWords || line?.romanizedWords
          ? lyricRow(viewport, index)
          : undefined
      const parts = row && row === wordCue?.row ? wordCue.parts : []
      if (row && row !== wordCue?.row) {
        const timings = [
          ...(line.words ?? []),
          ...(line.romanizedWords ?? []),
          ...(line.trWords ?? []),
        ]
        row.querySelectorAll('.fl-word').forEach((node, wordIndex) => {
          parts.push({ node, word: timings[wordIndex], percent: -1 })
        })
      }
      const lastOriginal = line?.words?.[line.words.length - 1]
      wordCue = {
        row,
        parts,
        originalEnd: lastOriginal
          ? lastOriginal.start + lastOriginal.duration
          : undefined,
        start: line?.t ?? -Infinity,
        next: lines[index + 1]?.t ?? Infinity,
      }
      paintLyricWords(audio.position() ?? state.t)
    }
    if (wordCue && state.playing) {
      if (wordFrame === undefined)
        wordFrame = requestAnimationFrame(tickLyricWords)
    } else if (wordFrame !== undefined) {
      cancelAnimationFrame(wordFrame)
      wordFrame = undefined
    }
  }

  // 普通行使用完整文本，保留词段的真实空格与换行宽度。
  function lyricMarkup(className, text, words) {
    const inner = escHtml(words ? words.map(word => word.text).join('') : text)
    return (
      '<span class="' +
      className +
      (words ? ' fl-timed' : '') +
      '">' +
      inner +
      '</span>'
    )
  }

  // 只有当前句需要逐字填色；移出高亮后合并词段，保留按钮、键盘焦点和行高。
  function setWordSpans(row, line, active) {
    if (!row || !line) return
    for (const [selector, words] of [
      ['.fl-o', line.words],
      ['.fl-romanized', line.romanizedWords],
      ['.fl-tr', line.trWords],
    ]) {
      if (!words?.length) continue
      const text = row.querySelector(selector)
      if (!text) continue
      if (active)
        text.innerHTML = words
          .map(
            word => '<span class="fl-word">' + escHtml(word.text) + '</span>'
          )
          .join('')
      else text.textContent = text.textContent
    }
  }

  // 按曲目与行号生成固定的种子排版变量，仅在创建歌词行时计算：对话舞台消费
  // --chat-*（气泡宽、字号、行距），其余舞台消费 --lx-*（横向偏移、倾斜、字号
  // 因子、入场位移）；当前行在各舞台 CSS 中一律清零偏移与倾斜回到共享基线。
  function chatLineStyle(trackIndex, lineIndex) {
    const seed =
      Math.imul(trackIndex + 1, 2654435761) ^
      Math.imul(lineIndex + 1, 2246822519)
    // 每个维度单独取样，切换主题再切回时仍得到同一排版。
    function sample(channel) {
      let value = seed ^ Math.imul(channel, 3266489917)
      value = Math.imul(value ^ (value >>> 16), 0x21f0aaad)
      value = Math.imul(value ^ (value >>> 15), 0x735a2d97)
      return ((value ^ (value >>> 15)) >>> 0) / 4294967296
    }
    const gap = ((sample(2) * 8 - 4) * 0.7).toFixed(1)
    const size = (0.93 + sample(4) * 0.16).toFixed(3)
    const shift = (sample(8) * 14 - 5).toFixed(1)
    const tilt = (sample(10) * 1.4 - 0.7).toFixed(2)
    const scale = (0.95 + sample(12) * 0.1).toFixed(3)
    const enter = (4 + sample(14) * 8).toFixed(1)
    return `--chat-gap:${gap}px;--chat-size:${size};--chat-width:${sample(6).toFixed(3)};--lx-shift:${shift}px;--lx-tilt:${tilt}deg;--lx-scale:${scale};--lx-enter:${enter}px`
  }

  // 按原稿格式显示播放时间。
  function fmt(s) {
    s = Math.max(0, Math.floor(s))
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0')
  }
  // 查找当前 Vue 页面里的播放器窗口。
  function players() {
    return document.querySelectorAll('[data-player]')
  }
  // 原稿交互：保留 effVol 对应的界面行为与调用规则。
  function effVol() {
    return state.muted ? 0 : state.vol
  }
  // 原稿交互：保留 renderVolume 对应的界面行为与调用规则。
  function renderVolume() {
    var eff = effVol()
    audio.setVolume(eff / 100)
    var icon =
      eff === 0 ? ICON_VOL_MUTE : eff < 50 ? ICON_VOL_LOW : ICON_VOL_HIGH
    var lbl =
      eff === 0
        ? '已静音 · 原音量 ' + state.vol + '% — 点击恢复声音'
        : '音量 ' + state.vol + '% — 点击静音'
    players().forEach(function (p) {
      p.querySelectorAll('[data-volbtn]').forEach(function (b) {
        b.innerHTML = icon
        b.setAttribute('aria-label', lbl)
        b.setAttribute('title', lbl)
        b.classList.toggle('muted', eff === 0)
      })
      p.querySelectorAll('.vol').forEach(function (v) {
        if (document.activeElement !== v) v.value = eff
        v.style.setProperty('--p', eff + '%')
        v.setAttribute('aria-label', '音量 ' + eff + '%')
      })
    })
  }
  // 设置真实播放音量，并在暂停时也向托盘和桌面小窗同步音量。
  function setVol(v) {
    const previousVolume = effVol()
    v = Math.max(0, Math.min(100, Math.round(v)))
    state.vol = v
    if (v > 0) {
      state.muted = false
      state.lastVol = v
    }
    renderVolume()
    showVolTips()
    if (effVol() !== previousVolume) options.onStateChange?.(getSnapshot())
  }
  // 切换静音并即时广播新的有效音量，供托盘和桌面小窗更新滑杆。
  function toggleMute() {
    const previousVolume = effVol()
    if (state.muted || state.vol === 0) {
      state.muted = false
      if (state.vol === 0) state.vol = state.lastVol > 0 ? state.lastVol : 70
    } else {
      state.lastVol = state.vol
      state.muted = true
    }
    renderVolume()
    showVolTips()
    if (effVol() !== previousVolume) options.onStateChange?.(getSnapshot())
  }
  var volTipTimer = 0
  // 按滑杆当前值把气泡对准 thumb 中心，并钳制在定位父级的可见范围内。
  function placeVolTip(v, tip) {
    var host = tip.offsetParent
    if (!host) return
    var sr = v.getBoundingClientRect()
    var hr = host.getBoundingClientRect()
    if (!sr.width || !hr.width) return
    var min = parseFloat(v.min) || 0
    var max = parseFloat(v.max) || 100
    var ratio = Math.max(
      0,
      Math.min(1, ((parseFloat(v.value) || 0) - min) / (max - min))
    )
    var thumb = 14
    var cx = sr.left - hr.left + thumb / 2 + (sr.width - thumb) * ratio
    tip.style.left = Math.max(26, Math.min(hr.width - 26, cx)) + 'px'
    tip.style.bottom = hr.height - (sr.top - hr.top) + 9 + 'px'
  }
  // 用户调音量时刷新每把可见滑杆的气泡（有效音量为 0 显示「静音」，其余显示百分比），停手 1.2 秒后统一淡出。
  function showVolTips() {
    var eff = effVol()
    var text = eff === 0 ? '静音' : eff + '%'
    players().forEach(function (p) {
      p.querySelectorAll('.vol').forEach(function (v) {
        var tip = v.parentNode
          ? v.parentNode.querySelector('[data-vol-tip]')
          : null
        if (!tip) return
        if (!v.getClientRects().length) {
          tip.classList.remove('on')
          return
        }
        tip.textContent = text
        placeVolTip(v, tip)
        tip.classList.add('on')
      })
    })
    if (volTipTimer) clearTimeout(volTipTimer)
    volTipTimer = setTimeout(function () {
      volTipTimer = 0
      document.querySelectorAll('[data-vol-tip]').forEach(function (t) {
        t.classList.remove('on')
      })
    }, 1200)
  }
  /* ---------- this round : queue model + listening bundle + desktop bundle ---------- */
  var ICON_QNEXT =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5v14l7-7z" fill="currentColor" stroke="none"/><path d="M13 5v14l7-7z" fill="currentColor" stroke="none" opacity=".55"/><path d="M21 5v14"/></svg>'
  var deskFont = 21
  // 默认队列只收录有实际音源的当前曲目。
  function defaultQueue(current = state.idx) {
    return isPlayableTrack(TRACKS[current]) ? [current] : []
  }

  // 首次使用时建立队列，保留未选歌时的空队列及其待撤销记录。
  function ensureQueue() {
    if (!state.queue) state.queue = defaultQueue()
    else if (!state.queue.length && isPlayableTrack(TRACKS[state.idx]))
      state.queue.push(state.idx)
  }
  // 同一首歌可以占据多个队列位置，播放和编辑都以正在播放的那一项为准。
  function qpos() {
    ensureQueue()
    const position = state.queuePosition
    return state.queue[position] === state.idx
      ? position
      : state.queue.indexOf(state.idx)
  }
  // 本机 PCM 只预读确定的顺序队列后继条目，重复歌曲用队列实际位置区分。
  function localTransitionTarget() {
    const { localPcmGapless, localPcmCrossfade, localPcmFadeSeconds } =
      state.settings
    if (
      !TRACKS[state.idx]?.localAudio ||
      state.stageLoop?.end != null ||
      state.shuffle ||
      state.repeat ||
      state.radioOn ||
      (!localPcmGapless && !localPcmCrossfade)
    )
      return
    const current = qpos()
    if (current < 0) return
    const position = current + 1
    const index = state.queue[position]
    const track = TRACKS[index]?.localAudio
    if (track?.available)
      return {
        track,
        index,
        position,
        fade: localPcmCrossfade ? localPcmFadeSeconds : 0,
      }
  }

  // 音频图交接后更新同一套队列、曲目、歌词和桌面快照，当前输出保持连续。
  function handoffLocalTrack(target, time, duration) {
    const expected = localTransitionTarget()
    if (
      !expected ||
      expected.index !== target.index ||
      expected.position !== target.position ||
      expected.track !== target.track ||
      expected.fade !== target.fade
    )
      return false
    selectTrack(target.index, false, 1, target.position, { time, duration })
    return true
  }
  // 原稿交互：保留 queueNextTi 对应的界面行为与调用规则。
  function queueNextTi() {
    ensureQueue()
    var q = state.queue,
      p = qpos()
    if (state.repeat === 2) return state.idx
    if (p < q.length - 1) return q[p + 1]
    if (state.repeat === 1 || state.radioOn) return q[0] ?? null
    return null
  }
  // 从实际可播放的曲库按本地日期抽取曲目，首页跨天时传入更新后的日期。
  function smartList(day = new Date().toDateString()) {
    const arr = TRACKS.flatMap((track, index) =>
      isPlayableTrack(track) ? [index] : []
    )
    var seed = metaSeed('rewind|' + day)
    for (var i = arr.length - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      var j = seed % (i + 1),
        t = arr[i]
      arr[i] = arr[j]
      arr[j] = t
    }
    return arr.slice(0, 8)
  }
  // 播放当天的推荐清单，使用和导入歌单相同的队列入口。
  function playSmart() {
    const list = smartList()
    if (list.length) playTracks(list, list[0])
  }
  // 电台页开始时以当前歌曲为种子，停止时继续播放当前歌曲。
  function toggleRadio() {
    if (state.radioOn) radio.stop()
    else radio.start()
  }

  // 保持私人 FM 的平台节目续播，账号撤销由主布局结束当前电台。
  function startPrivateFm(songs) {
    return radio.startPrivateFm(songs, {
      load: signal => getNeteaseAccountMode('private-fm', signal),
      finish: failed =>
        notify(
          failed
            ? '暂时无法获取私人 FM 下一批节目'
            : '网易云私人 FM 暂无更多节目',
          failed ? 'error' : 'info'
        ),
    })
  }
  /* queue editing : play-next + drag reorder */
  // 把有效曲目放到当前歌曲之后，未选歌时放在队首。
  function playNext(ti, position) {
    audio.position()
    if (!isPlayableTrack(TRACKS[ti])) return
    if (position === undefined && ti === state.idx) return
    ensureQueue()
    var q = state.queue,
      p = qpos(),
      cur = position ?? q.indexOf(ti)
    if (position !== undefined && q[position] !== ti) return
    if (cur >= 0 && cur === p) return
    if (cur > -1) q.splice(cur, 1)
    if (cur > -1 && cur < p) p--
    q.splice(p + 1, 0, ti)
    state.queuePosition = p
    radio.editedQueue(ti)
    if (state.queueRemoval?.index === ti) state.queueRemoval = null
    buildLists()
    render()
  }
  // 按真实队列位置移动歌曲，远端电台结果保留用户手动排列。
  function moveQueue(from, to) {
    audio.position()
    var q = state.queue
    if (!q || from < 0 || from >= q.length) return
    const current = qpos()
    var it = q.splice(from, 1)[0]
    if (to > from) to--
    to = Math.max(0, Math.min(q.length, to))
    q.splice(to, 0, it)
    if (current === from) state.queuePosition = to
    else if (current >= 0) {
      const afterRemoval = current - Number(from < current)
      state.queuePosition = afterRemoval + Number(to <= afterRemoval)
    }
    radio.editedQueue()
    buildLists()
    render()
  }
  // 只移除指定的队列项，保留正在播放的那次出现及撤销位置。
  function removeQueue(index, position = state.queue?.indexOf(index)) {
    audio.position()
    const queue = state.queue
    const current = qpos()
    if (!queue || queue[position] !== index || position === current) return
    state.queueRemoval = {
      index,
      position,
      previous: queue[position - 1],
      next: queue[position + 1],
    }
    queue.splice(position, 1)
    state.queuePosition = current - Number(position < current)
    radio.editedQueue(index, true)
    render()
  }

  // 还原被移除的那一次出现，优先保持原位置及相邻次序。
  function undoQueueRemoval() {
    audio.position()
    const removal = state.queueRemoval
    const queue = state.queue
    if (!removal || !queue) return
    state.queueRemoval = null
    if (!isPlayableTrack(TRACKS[removal.index])) return
    const current = qpos()
    let position = Math.min(removal.position, queue.length)
    if (
      queue[position] !== removal.next &&
      queue[position - 1] !== removal.previous
    ) {
      const next = queue.indexOf(removal.next)
      const previous = queue.lastIndexOf(removal.previous)
      if (next >= 0) position = next
      else if (previous >= 0) position = previous + 1
    }
    queue.splice(position, 0, removal.index)
    state.queuePosition = current + Number(current >= 0 && position <= current)
    radio.editedQueue(removal.index)
    render()
    return position
  }
  // 将原稿桌面功能入口接入对应的 Tauri 独立窗口。
  function handleUtil(u) {
    if (u === 'lyr') {
      state.settings.deskLock = false
      render()
    }
    options.onDesktop?.(u)
  }
  // 同步原稿演示曲目的快捷切歌入口。

  // 按原稿生成歌曲列表、推荐卡片和播放队列。
  function buildLists() {
    ensureQueue()
  }

  // 先提交真实路由，等视图切换后再同步播放器，避免提前隐藏旧页和重复渲染。
  function setPage(pg, plIdx, viaNav, path) {
    if (stageRequest && pg !== state.page) closeStage()
    if (pg === 'settings' && !viaNav && options.onSettings) {
      options.onSettings()
      return
    }
    state._util = null
    var np = typeof plIdx === 'number' ? plIdx : state.playlistIdx
    if (!viaNav && options.onNavigate) {
      options.onNavigate(pg, np, path)
      return
    }
    if (typeof plIdx === 'number') state.playlistIdx = plIdx
    state.page = pg
    state._pageKey = ''
    render()
  }
  /* grouped navigation : album/artist detail + 专辑/歌手/喜欢/最近 all belong to the 音乐库 hub item;
   upload/downloads belong to the 内容导入 hub item — the sliding pill targets the hub item */
  var NAVKEY = {
    daily: 'home',
    charts: 'home',
    discovery: 'home',
    mv: 'search',
    album: 'library',
    playlists: 'library',
    artist: 'library',
    albums: 'library',
    artists: 'library',
    liked: 'library',
    recent: 'library',
    smart: 'library',
    upload: 'connect',
    downloads: 'connect',
  }
  var PAGE_SIZE = 10
  var PG_PREV =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 5.5L8 12l6.5 6.5"/></svg>'
  var PG_NEXT =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 5.5L16 12l-6.5 6.5"/></svg>'
  // 原稿交互：保留 firstIdxBy 对应的界面行为与调用规则。
  function firstIdxBy(fn) {
    var seen = {},
      out = []
    TRACKS.forEach(function (tr, i) {
      var k = fn(tr)
      if (!seen[k]) {
        seen[k] = 1
        out.push(i)
      }
    })
    return out
  }
  // 原稿交互：保留 albumPos 对应的界面行为与调用规则。
  function albumPos() {
    var a = TRACKS[state.playlistIdx]?.album,
      seen = {},
      pos = 0
    for (var i = 0; i < TRACKS.length; i++) {
      if (TRACKS[i].catalog) continue
      if (!seen[TRACKS[i].album]) {
        seen[TRACKS[i].album] = 1
        if (TRACKS[i].album === a) return pos
        pos++
      }
    }
    return 0
  }
  /* standard 7-slot pagination (Atlassian / IxDF pattern): first + last, current ±1, ellipsis;
   rendered only when there is more than one page; current page is a glass capsule */

  // 测量侧栏选中入口并移动原稿高亮胶囊。
  function positionPill(p) {
    var pill = p.querySelector('[data-pill]')
    if (!pill) return
    var target = null,
      kind = 'nav'
    if (state._util)
      target = p.querySelector('[data-util="' + state._util + '"]')
    if (!target && state.page === 'playlist' && state.customPl) {
      target = Array.from(p.querySelectorAll('[data-custom]')).find(
        el =>
          el.getAttribute('data-custom') ===
          (state.customPl.id || state.customPl.name)
      )
      kind = 'pl'
    }
    if (!target && state.page === 'playlist') {
      target = p.querySelectorAll(
        '[data-sidebar-lists][data-index-selection] .plist'
      )[albumPos()]
      kind = 'pl'
    }
    if (!target)
      target = p.querySelector(
        '[data-nav="' + (NAVKEY[state.page] || state.page) + '"]'
      )
    if (!target) {
      pill.style.opacity = '0'
      return
    }
    pill.classList.toggle('pl', kind === 'pl')
    var first = !p._pillInit
    p._pillInit = true
    if (first) pill.style.transition = 'none'
    pill.style.height = target.offsetHeight + 'px'
    pill.style.transform = 'translateY(' + target.offsetTop + 'px)'
    pill.style.opacity = '1'
    if (first)
      requestAnimationFrame(function () {
        pill.style.transition = ''
      })
  }
  // 按原稿导航状态更新页面与列表。
  // 渲染各页标题及详情，直接打开空曲库的详情路由时显示空态。
  function renderPages() {
    players().forEach(function (p) {
      var main = p.querySelector('.main')
      if (main) main.classList.toggle('show-page', state.page !== 'home')
      p.querySelectorAll('[data-panel]').forEach(function (pn) {
        pn.classList.toggle(
          'active',
          pn.getAttribute('data-panel') === state.page
        )
      })
      p.querySelectorAll('[data-nav]').forEach(function (nv) {
        nv.classList.toggle(
          'on',
          nv.getAttribute('data-nav') === (NAVKEY[state.page] || state.page)
        )
      })
      p.querySelectorAll('[data-sidebar-lists] .plist').forEach(
        function (pl, i) {
          pl.classList.toggle(
            'on',
            state.page === 'playlist' &&
              !!pl.closest('[data-index-selection]') &&
              i === albumPos()
          )
        }
      )
      p.querySelectorAll('[data-lib-tab]').forEach(function (b) {
        var k = b.getAttribute('data-lib-tab')
        b.classList.toggle(
          'on',
          state.page === k ||
            (state.page === 'album' && k === 'albums') ||
            (state.page === 'artist' && k === 'artists')
        )
      })
      p.querySelectorAll('[data-src-tab]').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-src-tab') === state.page)
      })
      p.querySelectorAll('[data-custom]').forEach(function (pl) {
        pl.classList.toggle(
          'on',
          state.page === 'playlist' &&
            !!state.customPl &&
            pl.getAttribute('data-custom') ===
              (state.customPl.id || state.customPl.name)
        )
      })
      if (state.page === 'playlist' && state.customPl) {
        p.querySelectorAll('[data-chrome-title]').forEach(function (el) {
          el.textContent = '歌单 · ' + state.customPl.name
        })
      }
      p.querySelectorAll('[data-sort]').forEach(function (b) {
        var pr = b.getAttribute('data-sort').split(':')
        b.classList.toggle('on', (state.sorts[pr[0]] || 'def') === pr[1])
      })
      p.querySelectorAll('[data-clear-recent]').forEach(function (b) {
        b.style.display = state.recent.length ? '' : 'none'
      })
      positionPill(p)
    })
  }
  // 同步原稿全部设置控件和毛玻璃、液态玻璃材质。
  function renderSettings() {
    var s = state.settings
    document.body.classList.toggle('wx-off', !s.weather)
    document.body.classList.toggle('calm', !s.motion)
    if (!s.motion) cancelStageMotion()
    players().forEach(function (p, pi) {
      var eff =
        s.glassStyle === 'frosted'
          ? 'frosted'
          : s.glassStyle === 'liquid'
            ? 'liquid'
            : pi === 1
              ? 'liquid'
              : 'frosted'
      var wrap = p.parentElement
      if (wrap) {
        wrap.classList.toggle('glass-win', eff === 'frosted')
        wrap.classList.toggle('liquid-win', eff === 'liquid')
      }
      if (eff === 'liquid') p.setAttribute('data-liquid', '')
      else p.removeAttribute('data-liquid')
      var ed = p.querySelector('.brand span')
      if (ed)
        ed.textContent =
          eff === 'frosted' ? 'FROSTED EDITION' : 'LIQUID EDITION'
      var col = document.getElementById(pi === 1 ? 'colB' : 'colA')
      if (col) {
        var ver = col.querySelector('.ver')
        if (ver) {
          ver.textContent =
            'VERSION ' +
            (pi === 1 ? 'B' : 'A') +
            ' · ' +
            (eff === 'frosted' ? 'FROSTED' : 'LIQUID')
          ver.classList.toggle('ver-a', eff === 'frosted')
          ver.classList.toggle('ver-b', eff === 'liquid')
        }
      }
    })
    players().forEach(function (p) {
      p.querySelectorAll('[data-set-toggle]').forEach(function (b) {
        var on = !!s[b.getAttribute('data-set-toggle')]
        b.classList.toggle('on', on)
        b.setAttribute('aria-checked', on ? 'true' : 'false')
      })
      p.querySelectorAll('[data-set-seg]').forEach(function (seg) {
        var key = seg.getAttribute('data-set-seg')
        seg.querySelectorAll('button').forEach(function (b) {
          b.classList.toggle('on', b.getAttribute('data-val') === s[key])
        })
      })
      p.querySelectorAll('[data-set-range]').forEach(function (r) {
        var key = r.getAttribute('data-set-range')
        if (document.activeElement !== r) r.value = s[key]
        r.style.setProperty('--p', (r.value / r.max) * 100 + '%')
      })
      p.querySelectorAll('[data-set-val]').forEach(function (el) {
        el.textContent = s[el.getAttribute('data-set-val')] + ' 秒'
      })
    })
  }

  // 原稿交互：保留 fmtSize 对应的界面行为与调用规则。
  function fmtSize(b) {
    if (b > 1048576) return (b / 1048576).toFixed(1) + ' MB'
    if (b > 1024) return Math.round(b / 1024) + ' KB'
    return b + ' B'
  }
  // 将单个或全部已选择的网页文件加入本次会话曲库，队列行不再持有已登记的文件引用。
  function addUploadToLibrary(i) {
    const items = i === undefined ? state.uploads : [state.uploads[i]]
    let added = 0
    for (const item of items) {
      if (!item?.file || item.added) continue
      TRACKS.push(toBrowserAudioTrack(item.file))
      delete item.file
      item.added = true
      added++
    }
    if (!added) return
    state.upAdded += added
    buildLists()
    state._pageKey = ''
    state._srcKey = ''
    render()
    notify(`已加入 ${added} 首本机音频。`)
  }

  /* fullscreen ambience colours: three tints derived from the track's own glow colour —
   base, lightened, deepened — so the mesh stays strictly inside the album palette */
  // 原稿交互：保留 ambVars 对应的界面行为与调用规则。
  function ambVars(glow) {
    var m = /(\d+)[, ]+(\d+)[, ]+(\d+)/.exec(glow || '')
    if (!m) return null
    var r = +m[1],
      g = +m[2],
      b = +m[3]
    function mix(tr, tg, tb, f) {
      return [
        Math.round(r + (tr - r) * f),
        Math.round(g + (tg - g) * f),
        Math.round(b + (tb - b) * f),
      ]
    }
    var l = mix(255, 255, 255, 0.38),
      d = mix(10, 10, 18, 0.34)
    return {
      a1: 'rgba(' + r + ',' + g + ',' + b + ',.50)',
      a2: 'rgba(' + l[0] + ',' + l[1] + ',' + l[2] + ',.36)',
      a3: 'rgba(' + d[0] + ',' + d[1] + ',' + d[2] + ',.44)',
    }
  }
  // 原稿交互：保留 applyAmb 对应的界面行为与调用规则。
  function applyAmb(p, ambEl) {
    var v = ambEl._av
    if (!v) return
    p.style.setProperty('--amb1', v.a1)
    p.style.setProperty('--amb2', v.a2)
    p.style.setProperty('--amb3', v.a3)
  }
  // 同步时间文本时只写变化的秒数，避免重复替换文本节点。
  function updateClockLabel(element, value) {
    if (element && element.textContent !== value) element.textContent = value
  }

  // 右侧歌词展开后才创建行；换句只更新上次和本次的高亮。
  function updateSidebarLyrics(box, lines, index) {
    if (!box?.classList.contains('show')) return
    const reading = lyricsReadOnly()
    if (box._lines !== lines || box._lyricsReadOnly !== reading) {
      box.classList.toggle('long-lyrics', lines.length >= 96)
      box.innerHTML = lines
        .map(
          (line, i) =>
            '<div class="' +
            (reading || i === index ? '' : 'dim') +
            '">' +
            escHtml(line.o) +
            '</div>'
        )
        .join('')
      box._lines = lines
      box._lyricsReadOnly = reading
    } else if (box._activeLine !== index) {
      box.children[box._activeLine]?.classList.add('dim')
      box.children[index]?.classList.remove('dim')
    }
    box._activeLine = index
  }

  // 换曲或离开舞台时结束歌词浏览，使下次打开直接定位到媒体时钟。
  function resetLyricBrowsing(fl) {
    if (!fl) return
    state._lyrHoldUntil = 0
    lyricRow(fl, fl._focus)?.classList.remove('focus')
    fl._focus = null
    fl._keyboardBrowsing = false
    fl.classList.remove('keyboard-browsing')
    if (fl._hideT) clearTimeout(fl._hideT)
    fl._hideT = null
    const column = fl.closest('.fs-lyrcol')
    const returnButton = column?.querySelector('[data-lyrreturn]')
    const seekChip = column?.querySelector('[data-lyrseek]')
    if (returnButton) returnButton.hidden = true
    if (seekChip) {
      seekChip.hidden = true
      seekChip.classList.remove('show')
    }
  }

  // 全屏歌词仅在曲目或时间轴替换时创建；固定的时间标签只生成一次。
  function updateStageLyrics(fl, lines, index, realign) {
    if (!fl) return
    const reading = lyricsReadOnly()
    const rebuilt =
      fl._lines !== lines ||
      fl._track !== state.idx ||
      fl._lyricsReadOnly !== reading
    const previous = fl._activeLine ?? -1
    if (!rebuilt && previous === index && !realign) return
    if (rebuilt) {
      fl._lines = lines
      fl._track = state.idx
      fl._lyricsReadOnly = reading
      resetLyricBrowsing(fl)
      fl.classList.toggle('lyrics-unavailable', !catalogLyrics)
      fl.classList.toggle('lyrics-preview-text', reading)
      fl._activeLine = -1
      fl._window = createLyricWindow(fl, lines.length, (group, start, end) => {
        group.innerHTML = lines
          .slice(start, end)
          .map((line, offset) => {
            const i = start + offset
            const tag = reading ? 'div' : 'button'
            return (
              '<' +
              tag +
              (reading ? '' : ' type="button"') +
              ' class="fl-line" tabindex="-1" aria-current="false" data-lj="' +
              i +
              '" style="' +
              chatLineStyle(state.idx, i) +
              '">' +
              lyricMarkup('fl-o', line.o, line.words) +
              (line.romanized
                ? lyricMarkup(
                    'fl-romanized',
                    line.romanized,
                    line.romanizedWords
                  )
                : '') +
              (line.tr ? lyricMarkup('fl-tr', line.tr, line.trWords) : '') +
              '</' +
              tag +
              '>'
            )
          })
          .join('')
        for (let i = start; i < end; i++) {
          const row = group.children[i - start]
          row.setAttribute(
            'aria-label',
            reading
              ? lines[i].o
              : fmt(Math.max(0, stageLyricPosition(lines[i].t))) +
                  ' ' +
                  lines[i].o
          )
          row.classList.toggle('d1', Math.abs(i - fl._activeLine) === 1)
          setStageChatStamp(row, lines[i], !reading && i === fl._activeLine)
        }
      })
    }
    fl._window?.sync(index, realign || rebuilt)
    if (rebuilt || previous !== index) {
      if (!rebuilt) setWordSpans(lyricRow(fl, previous), lines[previous], false)
      setWordSpans(lyricRow(fl, index), lines[index], true)
      // 当前句、相邻句与唯一 Tab 入口均只涉及前后两个局部范围。
      const changed = new Set([
        previous - 1,
        previous,
        previous + 1,
        index - 1,
        index,
        index + 1,
      ])
      for (const i of changed) {
        const row = lyricRow(fl, i)
        if (!row) continue
        row.classList.toggle('on', i === index)
        row.classList.toggle('d1', Math.abs(i - index) === 1)
        if (i !== index) row.classList.remove('stage-lyric-sung')
        row.setAttribute('aria-current', String(i === index))
        row.tabIndex = i === Math.max(0, index) ? 0 : -1
        setStageChatStamp(row, lines[i], !reading && i === index)
      }
      fl._activeLine = index
    }
    const active = lyricRow(fl, index)
    if (!active || state._lyrHoldUntil > Date.now()) return
    // 远距离定位先展开目标附近的真实行高，再居中；相邻唱句沿用平滑跟随。
    const centeredTop = () =>
      Math.max(
        0,
        active.offsetTop - fl.clientHeight / 2 + active.offsetHeight / 2
      )
    const top = centeredTop()
    const jump =
      fl._window &&
      (realign || Math.abs(fl.scrollTop - top) > fl.clientHeight * 2)
    const instant =
      rebuilt || jump || !state.settings.motion || stageMotionPreference.matches
    fl._progUntil = Date.now() + (instant ? 90 : 780)
    fl.scrollTo({ top, behavior: instant ? 'instant' : 'smooth' })
    if (jump) {
      fl._window.sync(index)
      fl.scrollTo({ top: centeredTop(), behavior: 'instant' })
    }
  }

  // 对话舞台的时间嵌在已可跳转的当前气泡中，旧气泡不保留额外标记。
  function setStageChatStamp(row, line, show) {
    let stamp = row.querySelector('.stage-chat-stamp')
    if (!show) {
      stamp?.remove()
      return
    }
    if (!stamp) {
      stamp = document.createElement('span')
      stamp.className = 'stage-chat-stamp'
      stamp.setAttribute('aria-hidden', 'true')
      row.appendChild(stamp)
    }
    const seconds = stageLyricPosition(line.t)
    updateClockLabel(stamp, fmt(Math.max(0, seconds)))
  }

  // 媒体时钟只驱动当前可见的进度条、唱句、频谱与桌面快照。
  function renderClock(refreshLyrics = false) {
    const duration = currentDuration()
    const ratio = duration ? state.t / duration : 0
    const lines = fsLinesFor(state.idx)
    const current = TRACKS[state.idx]
    const reading = lyricsReadOnly()
    const index = reading ? -1 : lyricIndexAt(lines, stageLyricTime(state.t))
    state.capsuleLyric = current
      ? catalogLyrics?.[index]?.o || current.title
      : ''
    syncStagePractice(index)
    const key = state.idx + ':' + !!catalogLyrics + ':' + reading + ':' + index
    audio.setSpectrumPlayback({
      playing: state.playing,
      time: state.t,
      duration,
      seed: state.idx,
      demo: false,
    })
    players().forEach(p => {
      const surface = p.querySelector(state.stage ? '.fs-dock' : '.win-bottom')
      if (surface) {
        updateClockLabel(surface.querySelector('[data-cur]'), fmt(state.t))
        updateClockLabel(surface.querySelector('[data-dur]'), fmt(duration))
        updateClockLabel(
          surface.querySelector('[data-remain]'),
          '-' + fmt(duration - state.t)
        )
        const seek = surface.querySelector('[data-seek]')
        if (seek) {
          const value = String(Math.round(ratio * 1000))
          if (seek.value !== value) seek.value = value
          const fill = ratio * 100 + '%'
          if (seek.style.getPropertyValue('--p') !== fill)
            seek.style.setProperty('--p', fill)
        }
      }
      if (refreshLyrics || state._lyrKey !== key) {
        if (state.stage)
          updateStageLyrics(
            p.querySelector('[data-fs-lyrics]'),
            catalogLyrics || noLines,
            catalogLyrics ? index : -1,
            !state._lyrKey
          )
        else if (state[nowPlayingKey()])
          updateSidebarLyrics(p.querySelector('[data-lyric]'), lines, index)
      }
    })
    state._lyrKey = key
    syncLyricWords(lines, index)
    if (options.onStateChange) options.onStateChange(getSnapshot())
  }

  // 同步曲目、歌词、队列、横幅与桌面表面，保持原稿行为。
  function render() {
    audio.setLocalTransitionTarget(localTransitionTarget())
    audio.setEqualizer({
      enabled: state.settings.eqEnabled,
      preamp: state.settings.eqPreamp,
      gains: parseEqualizerGains(state.settings.eqGains),
      autoHeadroom: state.settings.eqAutoHeadroom,
      normalize: state.settings.normalize,
    })
    audio.setSpectrumMotion(state.settings.motion && !state.stage)
    const npOpen = state[nowPlayingKey()]
    const current = TRACKS[state.idx]
    var tr = { ...(current || emptyTrack), dur: currentDuration() }
    audio.setSpectrumArtwork(tr.cover, tr.glow, isPlayableTrack(tr))
    var av = null
    if (state._ambIdx !== state.idx) {
      state._ambIdx = state.idx
      av = ambVars(tr.glow)
    }
    players().forEach(function (p) {
      p.querySelectorAll(
        '[data-like],[data-stage-toggle],[data-lyricbtn]'
      ).forEach(function (el) {
        el.disabled = !current
      })
      p.querySelectorAll('[data-seek],[data-radio-quick]').forEach(
        function (el) {
          el.disabled = el.hasAttribute('data-radio-quick')
            ? !current?.catalog
            : !isPlayableTrack(current)
        }
      )
      p.querySelectorAll('[data-prev],[data-next]').forEach(function (el) {
        el.disabled = !current && !state.queue?.length
      })
      p.classList.toggle('playing', state.playing)
      p.classList.toggle('fs-open', state.stage)
      p.classList.toggle('np-collapsed', !npOpen)
      p.querySelectorAll('.np-toggle').forEach(function (el) {
        var lbl = npOpen ? '收起正在播放面板' : '展开正在播放面板'
        el.setAttribute('aria-expanded', npOpen ? 'true' : 'false')
        el.setAttribute('aria-label', lbl)
        el.setAttribute('title', lbl)
      })
      p.querySelectorAll('[data-np-switch]').forEach(function (el) {
        el.classList.toggle('on', state.npOpen)
        el.setAttribute('aria-checked', state.npOpen ? 'true' : 'false')
      })
      p.style.setProperty('--glow', tr.glow)
      if (av) {
        var ambEl = p.querySelector('.fs-amb')
        if (ambEl) {
          ambEl._av = av
          if (!p._ambSet) {
            p._ambSet = true
            applyAmb(p, ambEl)
          } else if (!ambEl._swapT) {
            ambEl.classList.add('swap')
            ambEl._swapT = setTimeout(function () {
              ambEl._swapT = null
              applyAmb(p, ambEl)
              ambEl.classList.remove('swap')
            }, 570)
          }
        }
      }
      p.querySelectorAll('[data-next-title]').forEach(function (el) {
        if (current && state.repeat === 2) {
          el.textContent = tr.title + ' · ' + tr.artist
        } else if (current && state.shuffle) {
          el.textContent = '随机播放'
        } else {
          var nti = queueNextTi()
          el.textContent =
            nti == null
              ? '队列结束'
              : TRACKS[nti].title + ' · ' + TRACKS[nti].artist
        }
      })
      p.querySelectorAll('[data-radio-chip]').forEach(function (el) {
        el.hidden = !state.radioOn
      })
      p.querySelectorAll('[data-radio-quick]').forEach(function (el) {
        el.textContent = state.radioOn ? '电台中 · 查看' : '开启电台'
      })
      p.querySelectorAll('[data-radio-count]').forEach(function (el) {
        el.textContent = state.radioOn ? 'ON' : ''
      })
      p.querySelectorAll('[data-cover]').forEach(function (el) {
        if (el.getAttribute('src') !== tr.cover) el.src = tr.cover
      })
      p.querySelectorAll('[data-title]').forEach(function (el) {
        el.textContent = tr.title
      })
      var titleEl = p.querySelector('.fs-titleblock h4')
      if (titleEl) {
        var titleClass = fullscreenTitleClass(tr.title || '')
        ;['t-mid', 't-long', 't-xlong'].forEach(function (tier) {
          titleEl.classList.toggle(tier, titleClass === tier)
        })
        titleEl.setAttribute('title', tr.title)
      }
      p.querySelectorAll('[data-artist]').forEach(function (el) {
        el.textContent = current
          ? [tr.artist, tr.album !== '—' && tr.album]
              .filter(Boolean)
              .join(' · ')
          : ''
        el.title = el.textContent
      })
      p.querySelectorAll('[data-track-subtitle]').forEach(function (el) {
        el.textContent = tr.subtitle || ''
        el.title = el.textContent
        el.hidden = !el.textContent
      })
      p.querySelectorAll('[data-like]').forEach(function (el) {
        el.classList.toggle('liked', !!state.liked[state.idx])
        el.setAttribute(
          'aria-pressed',
          state.liked[state.idx] ? 'true' : 'false'
        )
        el.setAttribute(
          'aria-label',
          state.liked[state.idx] ? '取消收藏' : '收藏'
        )
        el.setAttribute(
          'aria-busy',
          String(
            !!tr.catalog && state.pendingFavorites.has(favoriteKey(tr.catalog))
          )
        )
        el.title = el.getAttribute('aria-label') + ' · ' + favoriteHint(tr)
      })
      p.querySelectorAll('[data-shuffle]').forEach(function (el) {
        el.classList.toggle('on', state.shuffle)
        el.setAttribute('aria-pressed', state.shuffle ? 'true' : 'false')
      })
      p.querySelectorAll('[data-repeat]').forEach(function (el) {
        el.classList.toggle('on', state.repeat > 0)
        el.classList.toggle('one', state.repeat === 2)
        var rl =
          state.repeat === 2
            ? '单曲循环'
            : state.repeat === 1
              ? '循环全部'
              : '循环已关闭'
        el.setAttribute('aria-label', rl)
        el.setAttribute('title', rl + ' — 点击切换')
      })
      var bg = p.querySelector('[data-bg]')
      if (bg) bg.style.backgroundImage = 'url(' + tr.cover + ')'
      var fsbg = p.querySelector('[data-fs-bg]')
      if (fsbg) fsbg.style.backgroundImage = 'url(' + tr.cover + ')'
      var glow = p.querySelector('[data-glow]')
      if (glow) glow.style.backgroundImage = 'url(' + tr.cover + ')'
      p.querySelectorAll('[data-meta2]').forEach(function (el) {
        el.textContent = current
          ? 'TRACK ' +
            String(state.idx + 1).padStart(2, '0') +
            ' / ' +
            String(TRACKS.length).padStart(2, '0')
          : '暂无播放'
      })
      p.querySelectorAll('[data-fs-giant]').forEach(function (el) {
        el.textContent = tr.artist.toUpperCase()
      })
      p.querySelectorAll('[data-fsnum]').forEach(function (el) {
        el.textContent =
          String(state.idx + 1).padStart(2, '0') +
          ' / ' +
          String(TRACKS.length).padStart(2, '0')
      })
      p.querySelectorAll('[data-fs-spec]').forEach(function (el) {
        el.textContent =
          tr.album.toUpperCase() + ' · ' + tr.q + ' · ' + fmt(tr.dur)
      })
      p.querySelectorAll('.feat').forEach(function (it) {
        var ti = it.getAttribute('data-ti')
        if (ti !== null && TRACKS[parseInt(ti, 10)]) {
          it.classList.toggle('on', TRACKS[parseInt(ti, 10)].album === tr.album)
        }
      })
    })
    renderVolume()
    var pageKey =
      state.page +
      '|' +
      state.playlistIdx +
      '|' +
      state.query +
      '|' +
      state.idx +
      '|' +
      JSON.stringify(state.liked) +
      '|' +
      JSON.stringify(state.sorts) +
      '|' +
      state.recent.join(',') +
      '|' +
      (state._util || '') +
      '|' +
      (state.customPl ? state.customPl.id || state.customPl.name : '') +
      '|' +
      (state.customPl?.name || '') +
      '|' +
      TRACKS.length +
      '|' +
      (state.radioOn ? 'R' : '') +
      '|' +
      (state.smartOpen || '')
    if (state._pageKey !== pageKey) {
      state._pageKey = pageKey
      renderPages()
    }
    renderSettings()
    document.querySelectorAll('#trackPills button').forEach(function (b) {
      var ti = parseInt(b.getAttribute('data-ti'), 10)
      b.classList.toggle(
        'on',
        !isNaN(ti) && !!TRACKS[ti] && TRACKS[ti].album === current?.album
      )
    })

    renderClock(true)
  }
  // 媒体结束事件也处理停在文件尾部的 B 点，再考虑队列是否续播。
  function finishPlayback() {
    if (state.stageLoop?.end != null && stageCanSeek()) {
      seekTo(state.stageLoop.start, true, state.idx)
      setPlaying(true)
      return
    }
    if (state.repeat === 2) {
      seekTo(0)
      setPlaying(true)
      return
    }
    if (state.radioOn && qpos() >= state.queue.length - 1) {
      audio.pause()
      radio.advanceAtTail(true)
      return
    }
    if (qpos() < state.queue.length - 1 || state.repeat === 1) {
      nextTrack()
      return
    }
    setPlaying(false)
    seekTo(0)
  }

  // 播放或暂停当前曲，并取消此前在电台队尾等待的自动跳歌。
  function setPlaying(v) {
    radio.cancelAdvance()
    if (!v) {
      audio.pause()
      return
    }
    const track = TRACKS[state.idx]
    if (!track) {
      if (v && state.queue?.length) selectQueuePosition(0)
      return
    }
    const source = track.catalog
    const local = track.localAudio
    if (!isPlayableTrack(track)) return
    if (source) {
      if (
        !lyricRequest &&
        (catalogLyricsStatus === 'idle' || catalogLyricsStatus === 'error')
      )
        void loadCatalogLyrics(source)
      void audio.play(
        source,
        isLinkedMusicPlatform(source.platform)
          ? state.settings[playbackQualityKeys[source.platform]]
          : 'auto'
      )
    } else if (local) void audio.play(local, 'auto', state.resumeTime)
  }
  // 点击加载中的播放按钮也可取消取源，键盘和桌面控制沿用同一行为。
  function togglePlayback() {
    setPlaying(!state.playing && !state.audioLoading)
  }

  // 当前平台的音质或授权变化时释放旧媒体，保留进度，暂停时等下一次播放。
  function reloadPlayback(resume = true) {
    if (!TRACKS[state.idx]?.catalog) return
    const shouldPlay = resume && (state.playing || state.audioLoading)
    state.resumeTime = state.resumeTime || audio.position() || state.t
    clearStageLoop(false)
    audio.reset()
    state.streamDuration = 0
    state.playing = false
    state.catalogStatus = null
    if (shouldPlay) setPlaying(true)
    render()
  }

  // 歌词区域改变尺寸时只重新定位当前句，不重绘首页、音频控件或整座舞台。
  function alignStageLyrics() {
    if (!state.stage) return
    const lines = catalogLyrics || noLines
    const index = lyricsReadOnly()
      ? -1
      : lyricIndexAt(lines, stageLyricTime(state.t))
    updateStageLyrics(
      root.querySelector('[data-fs-lyrics]'),
      lines,
      index,
      true
    )
  }

  // 同步舞台与原页面的键盘可用性，打开沿用分层入场，关闭先取消在途动画。
  function setStage(open) {
    if (!open && !state.stage) return
    const stage = root.querySelector('[data-fs]')
    if (stage) stage.inert = !open
    root
      .querySelectorAll('.win-chrome, .win-body, .win-bottom')
      .forEach(element => {
        element.inert = open
      })
    if (open) {
      if (fsCloseTimer) {
        clearTimeout(fsCloseTimer)
        fsCloseTimer = null
      }
      players().forEach(function (p) {
        p.classList.remove('fs-closing')
      })
      state.stage = true
      state._lyrKey = ''
      render()
      animateFsEntrance()
      return
    }
    players().forEach(function (p) {
      var fs = p.querySelector('[data-fs]')
      if (fs) cancelFsStageAnims(fs)
    })
    state.stage = false
    state.fsQ = false
    clearStageLoop(false)
    render()
    if (!state.settings.motion || stageMotionPreference.matches) return
    players().forEach(function (p) {
      p.classList.add('fs-closing')
    })
    if (fsCloseTimer) clearTimeout(fsCloseTimer)
    fsCloseTimer = setTimeout(function () {
      players().forEach(function (p) {
        p.classList.remove('fs-closing')
      })
      fsCloseTimer = null
    }, 360)
  }
  /* fullscreen track-change transition: runs AFTER render() has put the new track on
   stage. dir=+1 (next) brings the new cover in from the right and sends the old one
   out to the left; dir=-1 mirrors it. Old cover / blurred backdrop survive only as
   short-lived ghost copies that crossfade away. A rapid second skip cancels every
   in-flight animation and removes the ghosts first, so the stage always lands
   cleanly on the newest track. Stage closed, calm (motion off) or reduced-motion:
   no transition at all — the plain render() result stands.
   Four more devices borrowed from community player shots ride on the same run:
   (1) a light band sweeps diagonally across the cover glass only — the bottom player (dock) gets no sweep;
   (2) the slide itself is layered — backdrop, ambience mesh, outline giant, cover
   and lyrics column each travel their own distance over their own duration;
   (3) the next card in the skip direction peeks out from behind the incoming cover
   mid-slide, like flipping a stack of cards; (4) the outline giant's entrance runs
   about twice the cover's duration, so it is still drifting in after the cover has
   landed. Transform/opacity only, album colour only. */
  // 保留原稿全屏切歌的分层交叉入场动画。

  // 按原稿时序切歌，选中队列外的曲目时清理电台请求和旧队列。
  function selectTrack(i, autoplay, dir, position, continuous) {
    if (!isPlayableTrack(TRACKS[i])) return
    var old = state.idx
    nativeDirection = dir || (i > old ? 1 : -1)
    ensureQueue()
    radio.cancelAdvance()
    if (state.queue.indexOf(i) === -1) {
      radio.reset()
      state.queue = defaultQueue(i)
      buildLists()
    }
    if (!continuous) audio.reset()
    state.playing = !!continuous
    state.catalogStatus = continuous
      ? (TRACKS[i].localAudio.status ?? 'full')
      : null
    state.streamDuration = continuous?.duration ?? 0
    if (continuous) {
      TRACKS[i].dur = continuous.duration
      if (state.recent[0] !== i)
        state.recent = [i, ...state.recent.filter(index => index !== i)]
    }
    lyricRequest?.abort()
    lyricRequest = undefined
    catalogLyrics = null
    catalogLyricsStatus = TRACKS[i].catalog ? 'idle' : 'empty'
    hasTimedLyrics = false
    state.hasRomanization = false
    state.resumeTime = 0
    clearStageLoop(false)
    state.idx = i
    restoreStageTrackNotes()
    state.queuePosition =
      state.queue[position] === i ? position : state.queue.indexOf(i)
    state.t = continuous?.time ?? 0
    render()
    if (autoplay) setPlaying(true)
    if (TRACKS[i].catalog && !lyricRequest && catalogLyricsStatus === 'idle')
      void loadCatalogLyrics(TRACKS[i].catalog)
    if (i !== old && TRACKS[old]) {
      var d = dir || (i > old ? 1 : -1)
      animateFsTrackChange(d, TRACKS[old])
    }
  }
  // 搜索和导入列表显式建立队列，并作废旧电台和相似歌曲请求。
  function playTracks(indices, index) {
    if (!isPlayableTrack(TRACKS[index]) || !indices.includes(index)) return
    radio.reset()
    state.queue = [
      ...new Set(indices.filter(index => isPlayableTrack(TRACKS[index]))),
    ]
    selectTrack(index, true)
  }
  // 按实际位置开始播放，保留本机歌单副本里的重复项与顺序。
  function playOrderedTracks(indices, position) {
    if (!isPlayableTrack(TRACKS[indices[position]])) return
    const playable = index => isPlayableTrack(TRACKS[index])
    radio.reset()
    state.queue = indices.filter(playable)
    selectQueuePosition(indices.slice(0, position).filter(playable).length)
  }
  // 点击、键盘和循环切歌都选择实际队列位置。
  function selectQueuePosition(position, direction) {
    const index = state.queue?.[position]
    if (index !== undefined) selectTrack(index, true, direction, position)
  }
  // 下一首先读真实队列，电台到达队尾时合并重复的续播请求。
  function nextTrack() {
    ensureQueue()
    var q = state.queue,
      p = qpos()
    if (p === -1) {
      selectQueuePosition(0, 1)
      return
    }
    if (state.shuffle) {
      if (q.length > 1) {
        const choice = Math.floor(Math.random() * (q.length - 1))
        const n = choice + Number(choice >= p)
        selectQueuePosition(n, 1)
      } else if (state.radioOn) radio.advanceAtTail(false)
      return
    }
    if (p > -1 && p < q.length - 1) {
      selectQueuePosition(p + 1, 1)
      return
    }
    if (state.radioOn) {
      radio.advanceAtTail(false)
      return
    }
    selectQueuePosition(0, 1)
  }
  // 返回真实队列位置上的上一首，已经播放超过三秒时先回到歌曲开头。
  function prevTrack() {
    if (state.t > 3) {
      seekTo(0)
      return
    }
    ensureQueue()
    var q = state.queue,
      p = qpos()
    selectQueuePosition(
      p === -1 ? q.length - 1 : (p - 1 + q.length) % q.length,
      -1
    )
  }

  function bindPlayer(p) {
    p.querySelectorAll('[data-play]').forEach(function (el) {
      listenElement(el, 'click', function () {
        togglePlayback()
      })
    })
    p.querySelectorAll('[data-stage-toggle]').forEach(function (el) {
      listenElement(el, 'click', function () {
        if (state.stage) closeStage()
        else void openStage(el)
      })
    })
    p.querySelectorAll('[data-np-toggle],[data-np-switch]').forEach(
      function (el) {
        listenElement(el, 'click', function () {
          const key = el.hasAttribute('data-np-switch')
            ? 'npOpen'
            : nowPlayingKey()
          state[key] = !state[key]
          render()
        })
      }
    )
    var fsEl = p.querySelector('[data-fs]')
    if (
      fsEl &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      listenElement(fsEl, 'mousemove', function (e) {
        var r = fsEl.getBoundingClientRect()
        var nx = (e.clientX - r.left) / r.width - 0.5,
          ny = (e.clientY - r.top) / r.height - 0.5
        fsEl.style.setProperty('--px', nx.toFixed(3))
        fsEl.style.setProperty('--py', ny.toFixed(3))
      })
      listenElement(fsEl, 'mouseleave', function () {
        fsEl.style.setProperty('--px', 0)
        fsEl.style.setProperty('--py', 0)
      })
    }
    p.querySelectorAll('[data-next]').forEach(function (el) {
      listenElement(el, 'click', nextTrack)
    })
    p.querySelectorAll('[data-prev]').forEach(function (el) {
      listenElement(el, 'click', prevTrack)
    })
    p.querySelectorAll('[data-like]').forEach(function (el) {
      listenElement(el, 'click', toggleFavorite)
    })
    p.querySelectorAll('[data-shuffle]').forEach(function (el) {
      listenElement(el, 'click', function () {
        state.shuffle = !state.shuffle
        render()
      })
    })
    p.querySelectorAll('[data-repeat]').forEach(function (el) {
      listenElement(el, 'click', function () {
        state.repeat = (state.repeat + 1) % 3
        render()
      })
    })
    p.querySelectorAll('[data-seek]').forEach(function (seek) {
      listenElement(seek, 'input', function () {
        seekTo((seek.value / 1000) * currentDuration())
      })
      var prow = seek.closest('.edge-prow')
      if (prow) {
        var tip = prow.querySelector('[data-seek-tip]')
        listenElement(seek, 'mousemove', function (e) {
          var r = prow.getBoundingClientRect()
          if (!r.width) return
          var x = e.clientX - r.left
          var ratio = Math.max(0, Math.min(1, x / r.width))
          if (tip) {
            var total = currentDuration()
            tip.textContent = fmt(ratio * total) + ' / ' + fmt(total)
            tip.style.left = Math.max(46, Math.min(r.width - 46, x)) + 'px'
          }
          prow.classList.add('tip-on')
        })
        listenElement(seek, 'mouseleave', function () {
          prow.classList.remove('tip-on')
        })
      }
    })
    p.querySelectorAll('[data-lyricbtn]').forEach(function (lb) {
      listenElement(lb, 'click', function () {
        var ly = p.querySelector('[data-lyric]')
        ly.classList.toggle('show')
        lb.classList.toggle('on')
        if (ly.classList.contains('show')) renderClock(true)
      })
    })
    /* fullscreen lyrics : drag / scroll to browse — the line at the column's centre
     is focused, a chip shows its start time, and clicking the chip (or the line
     itself) seeks playback there. Follow-scroll pauses while browsing and
     resumes a few seconds after the user lets go. */
    p.querySelectorAll('[data-fs-lyrics]').forEach(function (fl) {
      var col = fl.closest('.fs-lyrcol')
      var chip = col ? col.querySelector('[data-lyrseek]') : null
      var drag = null
      var returnButton = col ? col.querySelector('[data-lyrreturn]') : null
      // 立即恢复当前播放句，清理浏览计时和芯片；不会改变播放时间。
      function resumeFollowing() {
        const restoreFocus =
          document.activeElement === returnButton ||
          document.activeElement === chip
        state._lyrHoldUntil = 0
        lyricRow(fl, fl._focus)?.classList.remove('focus')
        fl._focus = null
        fl._keyboardBrowsing = false
        fl.classList.remove('keyboard-browsing')
        if (fl._hideT) clearTimeout(fl._hideT)
        fl._hideT = null
        if (chip) {
          chip.classList.remove('show')
          chip.hidden = true
        }
        if (returnButton) returnButton.hidden = true
        state._lyrKey = ''
        render()
        if (restoreFocus) {
          fl._restoringFocus = true
          ;(fl.querySelector('.fl-line.on') || lyricRow(fl, 0, true))?.focus({
            preventScroll: true,
          })
          fl._restoringFocus = false
        }
      }
      // 行按钮的点击与回车都用真实音频的媒体时钟定位。
      function seekLine(j) {
        if (lyricsReadOnly()) return
        const line = catalogLyrics?.[j]
        if (!line) return
        resumeFollowing()
        seekTo(
          Math.min(currentDuration() - 0.3, stageLyricPosition(line.t) + 0.02)
        )
      }
      // 浏览时按可视区域中心选择定位句，供拖动与键盘共用。
      function centreLine() {
        const rows = mountedLyricRows(fl)
        if (!rows.length) return -1
        const mid = fl.scrollTop + fl.clientHeight / 2
        // 行高由原文和译文实测，按实际中心坐标二分定位。
        const center = i => rows[i].offsetTop + rows[i].offsetHeight / 2
        let left = 0,
          right = rows.length - 1
        while (left < right) {
          const index = Math.floor((left + right) / 2)
          if (center(index) < mid) left = index + 1
          else right = index
        }
        const nearest =
          left > 0 && mid - center(left - 1) <= center(left) - mid
            ? left - 1
            : left
        return Number(rows[nearest].getAttribute('data-lj'))
      }
      // 手动滚动暂停跟随并显示回到当前入口；键盘焦点停留期间不抢读词位置。
      function browse() {
        if (lyricsReadOnly() || !catalogLyrics) return
        state._lyrHoldUntil = Date.now() + 3200
        if (returnButton) returnButton.hidden = false
        var j = centreLine()
        if (j < 0) return
        if (fl._focus !== j) {
          lyricRow(fl, fl._focus)?.classList.remove('focus')
          fl._focus = j
          lyricRow(fl, j).classList.add('focus')
        }
        if (chip && col) {
          var lines = fsLinesFor(state.idx)
          if (lines[j]) {
            chip.querySelector('[data-lyrseek-t]').textContent = fmt(
              Math.max(0, stageLyricPosition(lines[j].t))
            )
            chip._j = j
            var colR = col.getBoundingClientRect(),
              lnR = lyricRow(fl, j).getBoundingClientRect()
            var y = lnR.top - colR.top + lnR.height / 2
            chip.style.top = Math.max(52, Math.min(colR.height - 26, y)) + 'px'
            chip.hidden = false
            chip.classList.add('show')
          }
        }
        if (fl._hideT) clearTimeout(fl._hideT)
        fl._hideT = setTimeout(function () {
          fl._hideT = null
          if (fl._keyboardBrowsing && fl.contains(document.activeElement)) {
            state._lyrHoldUntil = Number.MAX_SAFE_INTEGER
            return
          }
          resumeFollowing()
        }, 3200)
      }
      // 滚轮主动打断程序滚动，避免快速滚动时被自动跟随吞掉。
      listenElement(
        fl,
        'wheel',
        () => {
          fl._progUntil = 0
          browse()
        },
        { passive: true }
      )
      // 键盘浏览不触发全局音量快捷键，也不使用延迟滚动动画。
      listenElement(fl, 'keydown', event => {
        const row = event.target?.closest?.('.fl-line')
        if (!row) return
        const index = Number(row.getAttribute('data-lj'))
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          event.stopPropagation()
          seekLine(index)
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.stopPropagation()
        const count = catalogLyrics?.length ?? 0
        const next =
          event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? count - 1
              : Math.max(
                  0,
                  Math.min(
                    count - 1,
                    index + (event.key === 'ArrowDown' ? 1 : -1)
                  )
                )
        const target = lyricRow(fl, next, true)
        if (!target) return
        fl._keyboardBrowsing = true
        fl.classList.add('keyboard-browsing')
        fl._progUntil = 0
        target.focus({ preventScroll: true })
        fl.scrollTop = Math.max(
          0,
          target.offsetTop - fl.clientHeight / 2 + target.offsetHeight / 2
        )
        browse()
      })
      // 焦点进入歌词时保留手动浏览；移到其他控件后恢复普通延迟跟随。
      listenElement(fl, 'focusin', () => {
        if (fl._restoringFocus) return
        fl._keyboardBrowsing = true
        fl.classList.add('keyboard-browsing')
        browse()
      })
      listenElement(fl, 'focusout', event => {
        if (!state.stage) return
        if (fl.contains(event.relatedTarget)) return
        fl._keyboardBrowsing = false
        fl.classList.remove('keyboard-browsing')
        browse()
      })
      if (returnButton) listenElement(returnButton, 'click', resumeFollowing)
      listenElement(
        fl,
        'scroll',
        function () {
          if (!state.stage) return
          fl._window?.sync(fl._activeLine)
          if (fl._progUntil && Date.now() < fl._progUntil) return
          browse()
        },
        { passive: true }
      )
      listenElement(fl, 'pointerdown', function (e) {
        if (e.pointerType === 'touch') return
        /* never let a drag start a native text selection */
        e.preventDefault()
        var sel = window.getSelection && window.getSelection()
        if (sel && sel.removeAllRanges) sel.removeAllRanges()
        drag = { y: e.clientY, st: fl.scrollTop, moved: false }
        try {
          fl.setPointerCapture(e.pointerId)
        } catch (_e) {}
      })
      listenElement(fl, 'pointermove', function (e) {
        if (!drag) return
        var dy = e.clientY - drag.y
        if (Math.abs(dy) > 5) {
          drag.moved = true
          fl.classList.add('dragging')
        }
        if (drag.moved) {
          var sel2 = window.getSelection && window.getSelection()
          if (sel2 && sel2.removeAllRanges) sel2.removeAllRanges()
          fl.scrollTop = drag.st - dy
        }
      })
      listenElement(fl, 'pointerup', function (e) {
        if (!drag) return
        var wasDrag = drag.moved
        drag = null
        fl.classList.remove('dragging')
        fl._clickSupp = Date.now() + 450
        if (!wasDrag) {
          for (const row of mountedLyricRows(fl)) {
            var rr = row.getBoundingClientRect()
            if (e.clientY >= rr.top && e.clientY <= rr.bottom) {
              seekLine(Number(row.getAttribute('data-lj')))
              break
            }
          }
        }
      })
      listenElement(fl, 'pointercancel', function () {
        drag = null
        fl.classList.remove('dragging')
      })
      listenElement(fl, 'click', function (e) {
        if (fl._clickSupp && Date.now() < fl._clickSupp) return
        var ln =
          e.target && e.target.closest ? e.target.closest('.fl-line') : null
        if (ln) seekLine(parseInt(ln.getAttribute('data-lj'), 10))
      })
      if (chip) {
        listenElement(chip, 'click', function () {
          if (chip._j != null) seekLine(chip._j)
        })
      }
    })
    p.querySelectorAll('.sidebar .navitem').forEach(function (b) {
      listenElement(b, 'click', function () {
        var pg = b.getAttribute('data-nav')
        if (pg) {
          setPage(pg)
        } else {
          state._util = b.getAttribute('data-util')
          state._pageKey = ''
          render()
          handleUtil(state._util)
        }
      })
    })
    // 底栏队列气泡由 Vue 独立管理；这里不再通过底栏入口打开全屏。
    p.querySelectorAll('[data-radio-quick]').forEach(function (rb) {
      listenElement(rb, 'click', function () {
        if (!state.radioOn) radio.start()
        setPage('radio')
      })
    })
    p.querySelectorAll('[data-tag]').forEach(function (tg) {
      listenElement(tg, 'click', function () {
        setQuery(tg.getAttribute('data-tag'))
      })
    })
    p.querySelectorAll('[data-set-toggle]').forEach(function (b) {
      listenElement(b, 'click', function () {
        var k = b.getAttribute('data-set-toggle')
        state.settings[k] = !state.settings[k]
        renderSettings()
      })
    })
    p.querySelectorAll('[data-set-seg]').forEach(function (seg) {
      var key = seg.getAttribute('data-set-seg')
      seg.querySelectorAll('button').forEach(function (b) {
        listenElement(b, 'click', function () {
          state.settings[key] = b.getAttribute('data-val')
          renderSettings()
        })
      })
    })
    p.querySelectorAll('[data-set-range]').forEach(function (r) {
      listenElement(r, 'input', function () {
        state.settings[r.getAttribute('data-set-range')] = parseInt(r.value, 10)
        renderSettings()
      })
    })
    /* hub tabs + generic page jump + pagination (delegated: pager buttons are re-rendered) */
    p.querySelectorAll('[data-lib-tab]').forEach(function (b) {
      listenElement(b, 'click', function () {
        setPage(b.getAttribute('data-lib-tab'))
      })
    })
    p.querySelectorAll('[data-src-tab]').forEach(function (b) {
      listenElement(b, 'click', function () {
        setPage(b.getAttribute('data-src-tab'))
      })
    })
    p.querySelectorAll('[data-goto]').forEach(function (b) {
      listenElement(b, 'click', function () {
        setPage(b.getAttribute('data-goto'))
      })
    })
    var pgMain = p.querySelector('.main')
    if (pgMain) {
      listenElement(pgMain, 'click', function (e) {
        var cl =
          e.target && e.target.closest
            ? e.target.closest('[data-clear-recent]')
            : null
        if (cl) {
          state.recent = []
          state.pg.recent = 1
          state._pageKey = ''
          render()
          return
        }
        var qn =
          e.target && e.target.closest ? e.target.closest('[data-qnext]') : null
        if (qn) {
          playNext(parseInt(qn.getAttribute('data-qnext'), 10))
          return
        }
        var srw =
          e.target && e.target.closest ? e.target.closest('[data-srow]') : null
        if (srw) {
          selectTrack(parseInt(srw.getAttribute('data-srow'), 10), true)
          return
        }
        var stg =
          e.target && e.target.closest
            ? e.target.closest('[data-smart-toggle]')
            : null
        if (stg) {
          var sk = stg.getAttribute('data-smart-toggle')
          state.smartOpen = state.smartOpen === sk ? null : sk
          state._pageKey = ''
          render()
          return
        }
        var sb =
          e.target && e.target.closest ? e.target.closest('[data-sort]') : null
        if (sb) {
          var pr = sb.getAttribute('data-sort').split(':')
          state.sorts[pr[0]] = pr[1]
          state.pg[pr[0]] = 1
          state._pageKey = ''
          render()
          return
        }
        var g =
          e.target && e.target.closest ? e.target.closest('[data-pg-go]') : null
        if (!g || g.disabled) return
        var parts = g.getAttribute('data-pg-go').split(':')
        state.pg[parts[0]] = parseInt(parts[1], 10)
        state._pageKey = ''
        state._srcKey = ''
        buildLists()
        render()
      })
    }
    var fi = p.querySelector('[data-file-input]')
    // 选择或拖入文件后只保留有效格式，实际内容等用户加入本机曲库后再解码。
    function takeFiles(list) {
      if (destroyed || !list?.length) return
      let selected = 0
      for (const f of list) {
        if (!isBrowserAudioFile(f)) continue
        let folder = ''
        if (f.webkitRelativePath) folder = f.webkitRelativePath.split('/')[0]
        else if (f._fold) folder = f._fold
        state.uploads.push({
          name: f.name,
          size: fmtSize(f.size),
          ext: (f.name.split('.').pop() || '').toUpperCase(),
          added: false,
          folder: folder,
          file: f,
        })
        selected++
      }
      const skipped = list.length - selected
      if (skipped)
        notify(
          selected
            ? `跳过 ${skipped} 个空文件或不支持的格式。`
            : '未找到所支持格式的非空音频文件。',
          selected ? 'info' : 'error'
        )
      state._srcKey = ''
      render()
    }
    p.querySelectorAll('[data-pick-files]').forEach(function (b) {
      listenElement(b, 'click', function () {
        if (fi) fi.click()
      })
    })
    if (fi)
      listenElement(fi, 'change', function () {
        takeFiles(fi.files)
        fi.value = ''
      })
    var fiDir = p.querySelector('[data-dir-input]')
    p.querySelectorAll('[data-pick-dir]').forEach(function (b) {
      listenElement(b, 'click', function () {
        if (fiDir) fiDir.click()
      })
    })
    if (fiDir)
      listenElement(fiDir, 'change', function () {
        takeFiles(fiDir.files)
        fiDir.value = ''
      })
    /* drag a whole folder in: walk dropped directory entries recursively */
    function collectEntry(entry, rootName, out, cb) {
      if (entry.isFile) {
        entry.file(
          function (f) {
            try {
              f._fold = rootName
            } catch (e) {}
            out.push(f)
            cb()
          },
          function () {
            cb()
          }
        )
        return
      }
      if (entry.isDirectory) {
        var rd = entry.createReader()
        ;(function nextBatch() {
          rd.readEntries(
            function (ents) {
              if (!ents.length) {
                cb()
                return
              }
              var pend = ents.length
              ents.forEach(function (en) {
                collectEntry(en, rootName, out, function () {
                  if (--pend === 0) nextBatch()
                })
              })
            },
            function () {
              cb()
            }
          )
        })()
        return
      }
      cb()
    }
    var drop = p.querySelector('[data-drop]')
    if (drop) {
      listenElement(drop, 'dragover', function (e) {
        e.preventDefault()
        drop.classList.add('drag')
      })
      listenElement(drop, 'dragleave', function () {
        drop.classList.remove('drag')
      })
      listenElement(drop, 'drop', function (e) {
        e.preventDefault()
        drop.classList.remove('drag')
        var items = e.dataTransfer.items,
          out = [],
          pend = 0,
          used = false
        if (items && items.length) {
          for (var i = 0; i < items.length; i++) {
            var it = items[i]
            if (it.kind !== 'file') continue
            var en = it.webkitGetAsEntry ? it.webkitGetAsEntry() : null
            if (en) {
              used = true
              pend++
              collectEntry(en, en.isDirectory ? en.name : '', out, function () {
                if (--pend === 0) takeFiles(out)
              })
            }
          }
        }
        if (!used) takeFiles(e.dataTransfer.files)
      })
    }
    p.querySelectorAll('[data-up-add]').forEach(function (b) {
      listenElement(b, 'click', function () {
        var panel = b.closest('.page-panel')
        if (!panel) return
        var tIn = panel.querySelector('[data-up-title]'),
          aIn = panel.querySelector('[data-up-artist]'),
          alIn = panel.querySelector('[data-up-album]')
        var title = tIn ? tIn.value.trim() : ''
        if (!title) {
          state.upMsg = '先填一下歌名 — 歌手和专辑可以留空。'
          state._srcKey = ''
          render()
          return
        }
        TRACKS.push({
          title: title,
          artist: (aIn && aIn.value.trim()) || '未知歌手',
          album: (alIn && alIn.value.trim()) || '我上传的',
          dur: 0,
          cover: defaultCover,
          q: '本地资料',
          glow: 'rgba(140,160,255,.5)',
          mine: true,
        })
        state.upAdded++
        state.upMsg = '已登记《' + title + '》的曲目信息。'
        if (tIn) tIn.value = ''
        if (aIn) aIn.value = ''
        if (alIn) alIn.value = ''
        buildLists()
        state._pageKey = ''
        state._srcKey = ''
        render()
      })
    })
    /* volume: one shared state for every slider + speaker button, both windows + fullscreen docks */
    p.querySelectorAll('.vol').forEach(function (v) {
      listenElement(v, 'input', function () {
        setVol(parseInt(v.value, 10))
      })
      listenElement(v, 'pointerenter', function () {
        showVolTips()
      })
      listenElement(
        v,
        'wheel',
        function (e) {
          e.preventDefault()
          setVol(state.vol + (e.deltaY < 0 ? 5 : -5))
        },
        { passive: false }
      )
    })
    p.querySelectorAll('[data-volbtn]').forEach(function (b) {
      listenElement(b, 'click', toggleMute)
      listenElement(b, 'pointerenter', function () {
        showVolTips()
      })
      listenElement(
        b,
        'wheel',
        function (e) {
          e.preventDefault()
          setVol(state.vol + (e.deltaY < 0 ? 5 : -5))
        },
        { passive: false }
      )
    })
    // 保留原稿的收起与展开阈值，短首页随正文自然滚动。
    var mainEl = p.querySelector('.main')
    if (mainEl) {
      listenElement(
        mainEl,
        'scroll',
        function () {
          var c = mainEl.classList.contains('compact')
          if (!c && mainEl.scrollTop > 70 && hasRoomForCompactBanner(mainEl))
            mainEl.classList.add('compact')
          else if (c && mainEl.scrollTop < 12)
            mainEl.classList.remove('compact')
        },
        { passive: true }
      )
    }
    var banner = p.querySelector('[data-banner]')
    if (banner) {
      // 隐藏、全屏覆盖或减动效时跳过横幅的鼠标取景和样式写入。
      listenElement(banner, 'mousemove', function (e) {
        if (banner.classList.contains('banner-calm')) return
        var r = banner.getBoundingClientRect()
        if (!r.width || !r.height) return
        var bx = (e.clientX - r.left) / r.width - 0.5
        var by = (e.clientY - r.top) / r.height - 0.5
        banner.style.setProperty('--bx', bx.toFixed(3))
        banner.style.setProperty('--by', by.toFixed(3))
        banner.style.setProperty('--bxp', (bx + 0.5) * 100 + '%')
        banner.style.setProperty('--byp', (by + 0.5) * 100 + '%')
      })
      // 只有仍在显示动效的横幅才需要复位视差。
      listenElement(banner, 'mouseleave', function () {
        if (banner.classList.contains('banner-calm')) return
        banner.style.setProperty('--bx', 0)
        banner.style.setProperty('--by', 0)
      })
    }
    /* liquid: specular follows mouse — follows the effective glass style, so it moves with the 玻璃质感 setting */
    listenElement(p, 'mousemove', function (e) {
      var wrap = p.parentElement
      if (!wrap || !wrap.classList.contains('liquid-win')) return
      var r = p.getBoundingClientRect()
      p.style.setProperty('--mx', ((e.clientX - r.left) / r.width) * 100 + '%')
      p.style.setProperty('--my', ((e.clientY - r.top) / r.height) * 100 + '%')
    })
  }
  // 新路由和动态挂载的横幅复用现有频谱，同步其画布后再绑定控件。
  function bind() {
    audio.bindSpectrumViews()
    players().forEach(bindPlayer)
  }
  bind()
  // MV 页面和弹层保留自身的键盘操作，避免同时控制底栏音乐。
  document.addEventListener('keydown', function (e) {
    if (
      e.defaultPrevented ||
      nativeDocument.fullscreenElement ||
      e.target?.closest?.('[data-panel="mv"]')
    )
      return
    // 模态层自行处理键盘，避免 Escape 返回首页或空格改变背景播放。
    if (nativeDocument.querySelector('dialog[open]')) return
    if (e.code === 'Escape' && (state.stage || state.stageLoading)) {
      closeStage()
      return
    }
    if (e.code === 'Escape' && state.page !== 'home') {
      setPage('home')
      return
    }
    if (
      e.code === 'Space' &&
      !/INPUT|TEXTAREA|BUTTON/.test(document.activeElement.tagName)
    ) {
      e.preventDefault()
      togglePlayback()
    }
    if (e.code === 'Space' && document.activeElement.tagName === 'BODY') {
      e.preventDefault()
      togglePlayback()
    }
    var ktag = document.activeElement.tagName
    if (/INPUT|TEXTAREA/.test(ktag)) return
    if (e.code === 'ArrowRight') {
      seekTo(state.t + 5)
    }
    if (e.code === 'ArrowLeft') {
      seekTo(state.t - 5)
    }
    if (e.code === 'ArrowUp') {
      e.preventDefault()
      setVol(state.vol + 5)
    }
    if (e.code === 'ArrowDown') {
      e.preventDefault()
      setVol(state.vol - 5)
    }
    if (e.code === 'KeyM') {
      toggleMute()
    }
  })

  listenWindow('resize', function () {
    players().forEach(function (p) {
      positionPill(p)
    })
  })

  buildLists()
  render()
  const restoredSource = TRACKS[state.idx]?.catalog
  if (restoredSource) void loadCatalogLyrics(restoredSource)

  // 折叠后的可滚动距离至少保留触发阈值，防止浏览器将页面挤回顶部。
  function hasRoomForCompactBanner(scroller) {
    const hero = scroller.querySelector('[data-banner]')
    if (!hero) return false
    const style = nativeWindow.getComputedStyle(hero)
    const compactHeight = parseFloat(
      style.getPropertyValue('--banner-compact-height')
    )
    const shrink = hero.offsetHeight - compactHeight
    return scroller.scrollHeight - scroller.clientHeight - shrink >= 70
  }

  // 小窗只接收当前句及相邻歌词，以绝对行号定位动画，避免每次时钟广播整首文本。
  function getSnapshot() {
    const track = {
      ...(TRACKS[state.idx] || emptyTrack),
      dur: currentDuration(),
    }
    const lines = lyricsReadOnly() ? [] : fsLinesFor(state.idx)
    const lyricIndex = Math.max(0, lyricIndexAt(lines, stageLyricTime(state.t)))
    const lyricOffset = Math.max(0, lyricIndex - 1)
    return {
      track,
      playing: state.playing,
      audioLoading: state.audioLoading,
      playable: TRACKS[state.idx]
        ? isPlayableTrack(track)
        : !!state.queue?.length,
      glassStyle: state.settings.glassStyle,
      lyricIslandSnap: state.settings.lyricIslandSnap,
      time: state.t,
      volume: effVol(),
      liked: !!state.liked[state.idx],
      favoriteBusy:
        !!track.catalog &&
        state.pendingFavorites.has(favoriteKey(track.catalog)),
      favoriteHint: favoriteHint(track),
      favoriteTarget: favoriteTarget(TRACKS[state.idx]),
      lyrics: lines.slice(lyricOffset, lyricIndex + 2).map(line => line.o),
      lyricOffset,
      lyricIndex,
      capsuleLyric: state.capsuleLyric,
      motion: state.settings.motion,
      fontSize: deskFont,
      locked: state.settings.deskLock,
      index: state.idx,
      direction: nativeDirection,
    }
  }
  // 独立窗口与系统媒体会话共用主播放器的控制，系统拖动进度只作用于发出请求的曲目。
  function dispatch(action) {
    if (action.type === 'toggle') togglePlayback()
    else if (action.type === 'play') {
      if (!state.playing) setPlaying(true)
    } else if (action.type === 'pause') {
      if (state.playing || state.audioLoading || state.radioOn)
        setPlaying(false)
    } else if (action.type === 'next') nextTrack()
    else if (action.type === 'previous') prevTrack()
    else if (action.type === 'like') {
      if (
        action.favoriteTarget &&
        action.favoriteTarget === favoriteTarget(TRACKS[state.idx])
      )
        void toggleFavorite()
      else render()
    } else if (action.type === 'volume') setVol(action.value)
    else if (action.type === 'seek') {
      seekTo(Math.max(0, Math.min(1, action.value)) * currentDuration())
    } else if (action.type === 'seek-to') {
      const track = TRACKS[state.idx]
      if (
        isPlayableTrack(track) &&
        action.trackId === playbackPreferenceKey(track) &&
        state.streamDuration > 0 &&
        Number.isFinite(action.value)
      )
        seekTo(action.value)
    }
  }
  // Vue 页面退出时释放宿主资源并作废电台相似歌曲的异步结果。
  function destroy() {
    destroyed = true
    stageRequest?.abort()
    state.stageLoading = false
    lyricRequest?.abort()
    clearStageLoop(false)
    radio.reset()
    audio.destroy()
    cleanups.forEach(cleanup => cleanup())
    timeouts.forEach(id => nativeWindow.clearTimeout(id))
    frames.forEach(id => nativeWindow.cancelAnimationFrame(id))
    root
      .getAnimations({ subtree: true })
      .forEach(animation => animation.cancel())

    nativeDocument.body.classList.remove('wx-off', 'calm')
  }
  // 页面挂载后重建必要的测量与事件，不重置播放时钟。
  function refresh() {
    bind()
    state._pageKey = ''
    state._srcKey = ''
    state._lyrKey = ''
    buildLists()
    render()
  }
  // 提交关键词并更新历史；从曲名进入时按来源打开歌曲结果第一页。
  function setQuery(query, songPlatform) {
    state.pg.search = 1
    if (songPlatform) {
      state.searchPlatform = songPlatform
      state.searchKind = 'tracks'
    }
    state.queryDraft = query
    state.query = query.trim()
    if (state.query)
      state.searchHistory = recentSearches([
        state.query,
        ...state.searchHistory,
      ])
    state.queryRevision++
    if (songPlatform) {
      setPage('search')
      return
    }
    state._pageKey = ''
    render()
  }
  // 第一次进入在舞台就绪后启动原有分层动画；再次点击可取消慢加载。
  async function openStage(trigger) {
    if (!TRACKS[state.idx] || state.stage) return
    if (stageRequest) {
      closeStage()
      return
    }
    stageTrigger = trigger ?? nativeDocument.activeElement
    if (!root.querySelector('[data-fs]') && options.prepareStage) {
      const request = new AbortController()
      stageRequest = request
      state.stageLoading = true
      try {
        await options.prepareStage(request.signal)
        if (destroyed || request.signal.aborted || !TRACKS[state.idx]) return
        bind()
        state._ambIdx = undefined
      } catch {
        if (!destroyed && !request.signal.aborted)
          notify('全屏舞台加载失败，请重新打开', 'error')
        return
      } finally {
        if (stageRequest === request) {
          stageRequest = undefined
          state.stageLoading = false
        }
      }
    }
    setStage(true)
    root
      .querySelector('.fs-top [data-stage-toggle]')
      ?.focus({ preventScroll: true })
  }
  // 取消仍在准备的舞台，或播放既有退场动画并把焦点交回入口。
  function closeStage() {
    stageRequest?.abort()
    stageRequest = undefined
    state.stageLoading = false
    if (state.stage) {
      setStage(false)
      resetLyricBrowsing(root.querySelector('[data-fs-lyrics]'))
    }
    if (stageTrigger?.isConnected) stageTrigger.focus({ preventScroll: true })
    stageTrigger = undefined
  }

  // 舞台视觉消费者在订阅释放后交还同一个现有音频分析服务。
  function subscribeStageSpectrum(listener) {
    return audio.subscribeStageSpectrum(listener)
  }
  return {
    getSnapshot,
    dispatch,
    destroy,
    bind,
    refresh,
    navigate: setPage,
    selectTrack,
    selectQueuePosition,
    reloadPlayback,
    setOutputDevice: audio.setOutputDevice,
    alignStageLyrics,
    subscribeStageSpectrum,
    seekStage,
    getStageLyricRange,
    setStageLyricOffset,
    addStageBookmark,
    removeStageBookmark,
    setStageLoopPoint,
    setStageLoopRange,
    loopStageLyric,
    clearStageLoop,
    retryStageLyrics,
    openStage,
    closeStage,
    playTracks,
    playOrderedTracks,
    startRadio: radio.start,
    startPrivateFm,
    toggleRadio,
    setQuery,
    playSmart,
    smartList,
    playNext,
    moveQueue,
    removeQueue,
    undoQueueRemoval,
    render,
    addUploadToLibrary,
  }
}
