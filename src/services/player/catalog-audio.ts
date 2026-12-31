import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import {
  getCatalogAudioUrl,
  getCatalogPlayback,
  type PlaybackStatus,
} from '@/api'
import { notify } from '@/services/notification'
import {
  isLinkedMusicPlatform,
  playbackQualityOptions,
} from '@/constants/music'
import type {
  CatalogSource,
  ListeningSource,
  LocalAudioSource,
} from '@/types/prototype'
import { catalogKey } from '@/services/player/catalog'
import {
  localAudioKey,
  openLocalAudio,
  openLocalPcm,
} from '@/services/player/local-audio'
import { createLocalAudioTransition } from '@/services/player/local-audio-transition'
import { getTuneWeavePlayback } from '@/services/player/tuneweave-session'
import { apiBaseUrl } from '@/utils/http'
import { routeAudioOutput } from '@/services/player/audio-output'
import {
  createEqualizer,
  normalizeEqualizerConfig,
  type EqualizerConfig,
  type EqualizerStatus,
} from '@/services/player/equalizer'
import {
  createSpectrum,
  type SpectrumPlayback,
} from '@/services/player/spectrum'

export type CatalogAudioStatus = PlaybackStatus | 'loading' | 'error' | null

interface OnlinePosition {
  /** 已获授权的目录曲目，重新取源时仍按该曲目请求。 */
  track: CatalogSource
  /** 原始请求档位，避免把平台临时回退的音质写回偏好。 */
  preferredQuality: string
  /** 媒体清空时间之前最后发布的真实进度。 */
  position: number
}

interface NeteaseStream extends OnlinePosition {
  /** 仅供当前媒体元素读取的内存流票据。 */
  ticket: string
  /** 本曲已刷新过地址时再断流，改走原有直链。 */
  refreshed: boolean
}

// 释放当前或迟到的票据。按票据关闭，不能让切歌前的回调停止新音源。
function closeNeteaseStream(ticket: string): void {
  void invoke('close_netease_stream', { ticket }).catch(() => {})
}

interface LocalTransitionTarget {
  /** 当前队列中下一条的真实索引和位置。 */
  index: number
  position: number
  /** 已加入本机曲库的音频与本次淡化配置。 */
  track: LocalAudioSource
  fade: number
}

interface AudioEvents {
  time: (time: number, duration: number) => void
  playing: (playing: boolean) => void
  status: (status: CatalogAudioStatus) => void
  loading?: (loading: boolean) => void
  quality?: (quality: string, bitrateKbps: number | null) => void
  ended: () => void
  equalizer?: (status: EqualizerStatus) => void
  output?: (device: string) => void
  handoff?: (
    target: LocalTransitionTarget,
    time: number,
    duration: number
  ) => boolean
}

// 播放请求被取消时保留原有交互处理，只有媒体读取或解码失败才尝试替代音源。
function mediaLoadFailed(error: unknown, element: HTMLAudioElement): boolean {
  return (
    !!element.error ||
    !(error instanceof DOMException) ||
    error.name === 'NotSupportedError'
  )
}

// 系统暂停可能打断尚未兑现的 play()，保留可继续播放的音源和位置。
function mediaPlayInterrupted(
  error: unknown,
  element: HTMLAudioElement
): boolean {
  return (
    error instanceof DOMException &&
    error.name === 'AbortError' &&
    element.paused &&
    !element.error
  )
}

// 主窗口统一控制普通媒体与本机 PCM 时钟，上游签名地址只在当前曲目内存中保留。
export function createCatalogAudio(root: HTMLElement, events: AudioEvents) {
  let destroyed = false
  let loaded: string | null = null
  let releaseLocalSource: (() => void) | undefined
  let pending: AbortController | undefined
  let pendingLocalSeek = false
  let version = 0
  let nativeFallback = false
  let resetSpeed: (() => void) | undefined
  let apple:
    | ReturnType<typeof import('@/services/player/apple-music').startApple>
    | undefined
  let appleTime = 0
  let requestedPlaying = false
  // 缓存读取中断时保留实际播放曲目、请求音质和已发布进度，供在线播放恢复。
  let cachedPlayback: OnlinePosition | undefined
  // 原生传输和本机缓存互斥。播放中的短暂波动先由原生层按字节位置恢复。
  let neteaseStream: NeteaseStream | undefined
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  // 更换媒体后的待恢复进度，元数据可用时优先于对外发布进度应用。
  let pendingPosition: number | undefined
  let removeAudioListeners = () => {}
  let spectrumMotion = true
  let spectrumArtwork: [string, string, boolean] | undefined
  let spectrumPlayback: SpectrumPlayback | undefined
  let outputDevice = ''
  let outputVersion = 0
  let outputQueue: Promise<unknown> = Promise.resolve()
  let replacementOutput: Promise<void> | undefined
  let equalizerConfig = normalizeEqualizerConfig({
    enabled: false,
    preamp: 0,
    gains: [],
    autoHeadroom: true,
  })
  const canvas = root.querySelector<HTMLCanvasElement>('[data-spectrum]')

  // 创建单个受播放器拥有的媒体元素，替换前必须先停止并移除旧元素。
  function makeAudio(): HTMLAudioElement {
    const element = root.ownerDocument.createElement('audio')
    element.preload = 'metadata'
    element.hidden = true
    root.append(element)
    return element
  }

  let audio = makeAudio()
  let spectrum = canvas ? createSpectrum(canvas, audio) : undefined
  let equalizer = makeEqualizer(audio)
  type PcmGraph = NonNullable<Awaited<ReturnType<typeof equalizer.preparePcm>>>
  interface ActivePcm {
    engine: ReturnType<typeof createLocalAudioTransition>
    graph: PcmGraph
    key: string
    track: LocalAudioSource
    url: string
    position: number
    readyAfter: number
    attempted?: LocalTransitionTarget
    next?: { key: string; target: LocalTransitionTarget; url: string }
    request?: AbortController
  }
  let transitionTarget: LocalTransitionTarget | undefined
  let pcm: ActivePcm | undefined
  let pcmClock: ReturnType<typeof setInterval> | undefined
  let pcmSequence = 0
  let recovering = false

  // 只有原生完整本机文件参与衔接，标记试听或范围不明的已下载音频沿用常规路径。
  function eligibleLocalPcm(track: LocalAudioSource): boolean {
    return track.available && (track.status === null || track.status === 'full')
  }

  // 停止预读；实际排定的交接在 PCM 引擎中同步撤销，暂停后可重新准备。
  function cancelPcmNext(active: ActivePcm): void {
    active.request?.abort()
    active.request = undefined
    active.attempted = undefined
    active.next = undefined
  }

  // 设置或队列变更时只撤销失效的后继条目，已经交接的混音尾音可以自然完成。
  function setLocalTransitionTarget(target?: LocalTransitionTarget): void {
    const previous = transitionTarget
    if (
      previous?.index === target?.index &&
      previous?.position === target?.position &&
      previous?.track === target?.track &&
      previous?.fade === target?.fade
    )
      return
    transitionTarget = target
    const active = pcm
    if (active && (active.next || active.request)) {
      active.engine.clearNext()
      cancelPcmNext(active)
    }
  }

  // 以本次顺序队列条目的身份申请独立票据，未能及时准备时仍由普通结束事件续播。
  async function preparePcmNext(active: ActivePcm): Promise<void> {
    const target = transitionTarget
    if (
      !target ||
      !eligibleLocalPcm(target.track) ||
      !requestedPlaying ||
      active.attempted === target ||
      active.request ||
      active.graph.context.currentTime < active.readyAfter
    )
      return
    const request = new AbortController()
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)])
    active.request = request
    active.attempted = target
    const key = 'queue:' + ++pcmSequence
    try {
      const next = await openLocalAudio(target.track, signal)
      if (
        !next ||
        next.gain !== 1 ||
        signal.aborted ||
        pcm !== active ||
        transitionTarget !== target
      )
        return
      const file = await openLocalPcm(next.url, key, signal)
      if (
        !file ||
        signal.aborted ||
        pcm !== active ||
        transitionTarget !== target
      )
        return
      active.next = { key, target, url: next.url }
      const result = await active.engine.prepareNext(file, target.fade, signal)
      if (
        result !== 'scheduled' &&
        result !== 'ready' &&
        active.next?.key === key
      )
        active.next = undefined
    } catch {
      if (active.next?.key === key) active.next = undefined
    } finally {
      if (active.request === request) active.request = undefined
    }
  }

  // PCM 使用与采样调度相同的时钟发布位置，墙钟只决定界面更新频率。
  function publishPcm(active: ActivePcm): void {
    if (pcm !== active) return
    const position = active.engine.snapshot()
    if (!position || pcm !== active) return
    active.position = position.frame / position.sampleRate
    events.time(active.position, position.totalFrames / position.sampleRate)
    if (position.playing) void preparePcmNext(active)
  }

  // 暂停时无需周期刷新，只有实际播放的 PCM 才驱动界面快照和后继预读。
  function startPcmClock(active: ActivePcm): void {
    clearInterval(pcmClock)
    if (pcm === active && requestedPlaying)
      pcmClock = setInterval(() => publishPcm(active), 125)
  }

  // 一次释放 PCM 的时钟、缓冲和分析支路，普通元素随后可以安全使用同一输出图。
  function disposePcm(): void {
    const active = pcm
    pcm = undefined
    clearInterval(pcmClock)
    pcmClock = undefined
    if (active) {
      cancelPcmNext(active)
      active.engine.destroy()
    }
    spectrum?.setPcmAnalyser(undefined)
    equalizer.releasePcm()
  }

  // 只在已选路由和已授权文件都就绪时切换时钟，失败的准备仍交给普通音频元素。
  async function playLocalPcm(
    track: LocalAudioSource,
    url: string,
    graph: PcmGraph,
    time: number,
    signal: AbortSignal
  ): Promise<boolean> {
    const file = await openLocalPcm(url, 'queue:' + ++pcmSequence, signal)
    if (!file || signal.aborted || !transitionTarget) return false
    const engine = createLocalAudioTransition(graph.context, graph.input, {
      handoff({ to, atFrame, overlapFrames }) {
        const active = pcm
        if (!active || active.engine !== engine) return
        const next = active.next
        const position = engine.snapshot()
        if (
          !next ||
          next.key !== to ||
          next.target !== transitionTarget ||
          !position
        ) {
          recoverNativePlayback(false)
          return
        }
        active.next = undefined
        active.readyAfter = (atFrame + overlapFrames) / position.sampleRate
        const time = position.frame / position.sampleRate
        const duration = position.totalFrames / position.sampleRate
        if (!events.handoff?.(next.target, time, duration)) {
          recoverNativePlayback(false)
          return
        }
        active.track = next.target.track
        active.key = to
        active.url = next.url
        active.position = time
        loaded = localAudioKey(active.track)
      },
      ended() {
        if (pcm?.engine === engine && requestedPlaying) events.ended()
      },
    })
    const result = await engine.prepareCurrent(file, time, signal)
    if (result === 'ready' && pendingPosition !== undefined)
      engine.seek(pendingPosition)
    if (
      result !== 'ready' ||
      signal.aborted ||
      !transitionTarget ||
      graph.context.state !== 'running' ||
      !engine.play()
    ) {
      engine.destroy()
      return false
    }
    const active = {
      engine,
      graph,
      track,
      key: file.key,
      url,
      position: pendingPosition ?? time,
      readyAfter: 0,
    }
    pendingPosition = undefined
    pcm = active
    loaded = localAudioKey(track)
    graph.input.gain.value = audio.volume
    equalizer.activatePcm()
    spectrum?.setPcmAnalyser(graph.analyser)
    events.playing(true)
    publishPcm(active)
    startPcmClock(active)
    return true
  }

  // 宿主的多次设备切换按顺序完成，旧请求不会晚于新选择覆盖活动设备。
  function queueOutput<T>(operation: () => Promise<T>): Promise<T> {
    const next = outputQueue.then(operation)
    outputQueue = next.catch(() => undefined)
    return next
  }

  // 同一个输出同时应用到原声元素和可能接管它的 Web Audio 图，旧元素销毁后重新核对。
  async function routeCurrentOutput(device: string): Promise<boolean> {
    while (!destroyed) {
      const element = audio
      const context = equalizer.outputContext
      const targets = context ? [element, context] : [element]
      const results = await Promise.allSettled(
        targets.map(target => routeAudioOutput(target, device))
      )
      if (destroyed) return false
      if (element === audio && context === equalizer.outputContext)
        return results.every(result => result.status === 'fulfilled')
    }
    return false
  }

  // 只公布已切换的输出。切换被拒绝时还原原设备，已移除的设备回到系统默认。
  function setOutputDevice(device: string): Promise<boolean> {
    const request = ++outputVersion
    return queueOutput(async () => {
      if (destroyed || request !== outputVersion) return false
      const applied = await routeCurrentOutput(device)
      if (destroyed || request !== outputVersion) return false
      if (applied) {
        outputDevice = device
        events.output?.(device)
        return true
      }
      if (!device) {
        outputDevice = ''
        events.output?.('')
        recoverNativePlayback()
        return true
      }
      const restoredPrevious = await routeCurrentOutput(outputDevice)
      if (destroyed || request !== outputVersion) return false
      if (!restoredPrevious) {
        const restoredDefault = await routeCurrentOutput('')
        if (destroyed || request !== outputVersion) return false
        outputDevice = ''
        events.output?.('')
        if (!restoredDefault) recoverNativePlayback()
      }
      return false
    })
  }

  // 等待输出路由就绪；原生流起播或恢复也设置上限，防止 WebView 一直不兑现 play()。
  async function playElement(
    element: HTMLAudioElement,
    current: (element: HTMLAudioElement) => boolean
  ): Promise<void> {
    if (replacementOutput) await replacementOutput
    if (!current(element)) return
    const signal = pending?.signal
    if (!neteaseStream || !signal) return element.play()
    let timer: ReturnType<typeof setTimeout> | undefined
    // 取消时同时解除对媒体事件的等待，不让上一首的超时回调干扰新曲。
    let cancel: () => void
    const deadline = new Promise<never>((_, reject) => {
      cancel = () => reject(new DOMException('播放已取消', 'AbortError'))
      signal.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(() => reject(new Error('音频缓冲超时')), 12_000)
    })
    try {
      await Promise.race([element.play(), deadline])
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel!)
    }
  }

  // 每个音频图的状态和恢复回调都绑定对应元素，迟到的旧图不能修改新媒体。
  function makeEqualizer(element: HTMLAudioElement) {
    return createEqualizer(element, {
      status(status) {
        if (!destroyed && element === audio) events.equalizer?.(status)
      },
      recover() {
        if (!destroyed && element === audio) recoverNativePlayback()
      },
      prepareOutput: context =>
        queueOutput(async () => {
          if (destroyed || element !== audio) return false
          try {
            await routeAudioOutput(context, outputDevice)
            return true
          } catch {
            return false
          }
        }),
    })
  }

  // 更换音源后先恢复当前时钟，再发布实际进度和时长给根层与歌词。
  function publishTime(element: HTMLAudioElement): void {
    if (destroyed || element !== audio || !loaded) return
    if (pendingPosition !== undefined && element.readyState > 0) {
      const time = pendingPosition
      pendingPosition = undefined
      try {
        element.currentTime = time
      } catch {
        // 未进入可定位状态时，根层仍可在媒体可用后恢复进度。
      }
    }
    const time = element.currentTime
    const source = neteaseStream ?? cachedPlayback
    if (source && element.readyState > 0 && !element.error)
      source.position = time
    events.time(time, Number.isFinite(element.duration) ? element.duration : 0)
  }

  // 媒体错误反馈区分本机文件与在线音源，非原生浏览器可重新从选择器打开。
  function localAudioError(): string {
    return isTauri()
      ? '本机音频无法播放，可在曲目菜单重新定位。'
      : '本机音频无法播放，请重新选择可解码的文件。'
  }

  // 媒体恢复、暂停、重新定位或切换时撤销旧的等待，点播尚未完成时由对应请求收尾。
  function clearStreamWait(): void {
    if (stallTimer === undefined) return
    clearTimeout(stallTimer)
    stallTimer = undefined
    if (!pending) events.loading?.(false)
  }

  // 释放曲目的内存缓冲；重建原声元素或暂停已加载曲目时不调用。
  function releaseStream(): void {
    clearStreamWait()
    if (neteaseStream) closeNeteaseStream(neteaseStream.ticket)
    neteaseStream = undefined
  }

  // 仅当前曲目仍需播放时重新取源；play 统一核验新授权、保存读点并退出旧流。
  function retryStream(): void {
    if (!neteaseStream || !requestedPlaying || pending || destroyed) return
    loaded = null
    void play(neteaseStream.track, neteaseStream.preferredQuality)
  }

  // stalled 可能发生在缓冲仍够用的时候；只有实际等待才能显示加载，连续 8 秒无进度才换源。
  function watchStreamWait(element: HTMLAudioElement, waiting: boolean): void {
    if (
      !neteaseStream ||
      !requestedPlaying ||
      pending ||
      element.paused ||
      element.ended
    )
      return
    if (waiting) {
      events.loading?.(true)
      if (import.meta.env?.DEV) {
        const { currentTime, buffered } = element
        let seconds = 0
        for (let i = 0; i < buffered.length; i++) {
          if (
            buffered.start(i) <= currentTime &&
            buffered.end(i) >= currentTime
          )
            seconds = buffered.end(i) - currentTime
        }
        console.debug('网易云音频等待，媒体可播秒数', seconds.toFixed(2))
      }
    }
    if (stallTimer !== undefined) return
    const checkpoint = element.currentTime
    stallTimer = setTimeout(() => {
      if (element === audio && !element.paused && !element.ended) {
        if (element.currentTime === checkpoint) {
          retryStream()
          return
        }
        // stalled 后仍有可播数据时不刷新；若期间刚耗尽缓冲，重新计时。
        if (element.readyState < 3) {
          stallTimer = undefined
          watchStreamWait(element, true)
          return
        }
      }
      clearStreamWait()
    }, 8000)
  }

  // 所有监听绑定单个具体元素并可移除，旧元素被替换后不再发布播放或进度事件。
  function bindAudio(element: HTMLAudioElement): void {
    const listeners: [string, EventListener][] = []
    // 记录媒体监听，替换及销毁时成组清理。
    function listen(type: string, callback: () => void): void {
      const guarded = () => {
        if (!destroyed && !pcm && !apple && element === audio) callback()
      }
      element.addEventListener(type, guarded)
      listeners.push([type, guarded])
    }
    listen('timeupdate', () => publishTime(element))
    listen('durationchange', () => publishTime(element))
    listen('loadedmetadata', () => publishTime(element))
    listen('playing', () => {
      if (!requestedPlaying) {
        element.pause()
        return
      }
      if (loaded && !element.paused) {
        clearStreamWait()
        equalizer.setSourceSupported(
          !nativeFallback && element.crossOrigin === 'anonymous'
        )
        // 音频图可能同步回退并替换元素，只有仍在输出的元素能发布播放状态。
        if (element !== audio || element.paused || !requestedPlaying) return
        events.playing(true)
        spectrum?.update()
      }
    })
    listen('pause', () => {
      if (!loaded || !element.paused) return
      clearStreamWait()
      spectrum?.stop()
      // 自然结束仍要处理续播；等待输出路由的显式播放也保留本次意图。
      if (!element.ended && !pending && requestedPlaying) {
        requestedPlaying = false
        equalizer.cancel()
      }
      events.playing(false)
    })
    listen('waiting', () => {
      spectrum?.stop()
      watchStreamWait(element, true)
    })
    listen('stalled', () => watchStreamWait(element, false))
    listen('ended', () => {
      clearStreamWait()
      spectrum?.stop()
      if (requestedPlaying && loaded && element.ended) events.ended()
    })
    listen('error', () => {
      if (!loaded || !element.error || pending) return
      if (neteaseStream) {
        retryStream()
        return
      }
      if (cachedPlayback) {
        if (requestedPlaying)
          void play(cachedPlayback.track, cachedPlayback.preferredQuality)
        return
      }
      fail(
        loaded.startsWith('local:')
          ? localAudioError()
          : '音频无法播放，请重试或前往原平台。'
      )
    })
    removeAudioListeners = () => {
      for (const [type, listener] of listeners)
        element.removeEventListener(type, listener)
    }
  }
  bindAudio(audio)

  // 旧 Web Audio 源无法解绑；先停止旧图与媒体，再创建唯一未接管元素恢复原声。
  function replaceWithNativeAudio(preserveSource: boolean): {
    wasPlaying: boolean
    key: string | null
  } {
    clearStreamWait()
    const old = audio
    const saved = {
      src: old.currentSrc || old.src,
      crossOrigin: old.crossOrigin,
      time: old.currentTime,
      volume: old.volume,
      muted: old.muted,
      wasPlaying: !old.paused,
      key: loaded,
    }
    removeAudioListeners()
    old.pause()
    equalizer.destroy()
    spectrum?.destroy()
    old.removeAttribute('src')
    old.load()
    old.remove()
    audio = makeAudio()
    const replacement = audio
    const ready = queueOutput(async () => {
      if (destroyed || audio !== replacement || !outputDevice) return
      try {
        await routeAudioOutput(replacement, outputDevice)
      } catch {
        if (destroyed || audio !== replacement) return
        outputDevice = ''
        events.output?.('')
        notify('音频输出设备不可用，已切回系统默认。')
      }
    }).finally(() => {
      if (replacementOutput === ready) replacementOutput = undefined
    })
    replacementOutput = ready
    audio.volume = saved.volume
    audio.muted = saved.muted
    nativeFallback = true
    equalizer = makeEqualizer(audio)
    equalizer.setConfig(equalizerConfig)
    equalizer.setSourceSupported(false)
    spectrum = canvas ? createSpectrum(canvas, audio) : undefined
    bindSpectrumViews()
    spectrum?.setMotion(spectrumMotion)
    if (spectrumArtwork) spectrum?.setArtwork(...spectrumArtwork)
    if (spectrumPlayback) spectrum?.setPlayback(spectrumPlayback)
    if (preserveSource && saved.src) {
      pendingPosition ??= Number.isFinite(saved.time) ? saved.time : undefined
      if (saved.crossOrigin) audio.crossOrigin = saved.crossOrigin
      audio.src = saved.src
    }
    bindAudio(audio)
    return { wasPlaying: saved.wasPlaying, key: saved.key }
  }

  // 已接管音频的 Context/连接失败时恢复当前原声，保留时钟、音量和真实频谱机制。
  function recoverNativePlayback(syncPcm = true): void {
    if (destroyed || recovering) return
    recovering = true
    const recoveryVersion = ++version
    pending?.abort()
    pending = undefined
    pendingLocalSeek = false
    const active = pcm
    // PCM 回退使用刚才已获授权的曲目和当前读点，普通元素不会重播上一首。
    if (active) {
      const position = syncPcm ? active.engine.snapshot() : undefined
      if (position?.key === active.key)
        active.position = position.frame / position.sampleRate
      disposePcm()
    }
    const restored = replaceWithNativeAudio(!active)
    if (active) {
      pendingPosition = active.position
      audio.crossOrigin = 'anonymous'
      audio.src = active.url
      restored.wasPlaying = requestedPlaying
    }
    recovering = false
    if (!requestedPlaying || !restored.wasPlaying || !restored.key) {
      // 旧元素的暂停事件可能还在队列里，替换后由当前元素接管已暂停状态。
      requestedPlaying = false
      events.loading?.(false)
      events.playing(false)
      return
    }
    const current = audio
    void playElement(
      current,
      element =>
        !destroyed &&
        requestedPlaying &&
        element === audio &&
        version === recoveryVersion &&
        loaded === restored.key
    )
      .catch(error => {
        if (
          !destroyed &&
          current === audio &&
          version === recoveryVersion &&
          loaded === restored.key
        ) {
          if (mediaPlayInterrupted(error, current)) pause()
          else fail('音频恢复失败，请重新播放或前往原平台。')
        }
      })
      .finally(() => {
        // 回退接管了旧请求的收尾，新播放或切歌时由各自的请求清理加载状态。
        if (
          !destroyed &&
          current === audio &&
          version === recoveryVersion &&
          !pending
        )
          events.loading?.(false)
      })
  }

  // 清理已加载或正在加载的音频，切歌后旧响应不能恢复音频图或媒体时钟。
  function reset(): void {
    resetSpeed?.()
    resetSpeed = undefined
    apple?.control('stop')
    apple = undefined
    appleTime = 0
    requestedPlaying = false
    version++
    pending?.abort()
    pending = undefined
    pendingLocalSeek = false
    loaded = null
    disposePcm()
    releaseStream()
    cachedPlayback = undefined
    pendingPosition = undefined
    events.quality?.('', null)
    events.loading?.(false)
    equalizer.setSourceSupported(null)
    equalizer.setReplayGain()
    spectrum?.reset()
    audio.pause()
    audio.removeAttribute('src')
    audio.load()
    releaseLocalSource?.()
    releaseLocalSource = undefined
  }

  // 暂停时取消尚未收到首包的原生请求；已加载音频保留读点和缓冲供下次继续播放。
  function pause(): void {
    apple?.control('pause')
    requestedPlaying = false
    version++
    clearStreamWait()
    if (pending && neteaseStream && !audio.readyState) {
      loaded = null
      releaseStream()
      audio.removeAttribute('src')
      audio.load()
    }
    if (pending && !loaded) events.status(null)
    pending?.abort()
    pending = undefined
    pendingLocalSeek = false
    events.loading?.(false)
    if (pcm) {
      const active = pcm
      clearInterval(pcmClock)
      pcmClock = undefined
      active.engine.pause()
      cancelPcmNext(active)
      active.readyAfter = 0
      publishPcm(active)
    } else equalizer.releasePcm()
    equalizer.cancel()
    audio.pause()
    events.playing(false)
  }

  // 播放失败只通过公共通知反馈，EQ 不可用但原声可播时不误报音源失败。
  function fail(message: string): void {
    if (destroyed) return
    reset()
    events.status('error')
    events.playing(false)
    notify(message, 'error')
  }

  // 在线音源先核查平台授权，桌面网易云按公开缓存、原生流、平台直链的顺序尝试。
  // 断流后允许原生流刷新一次地址，仍无法继续时用最新授权直连，不循环切换。
  async function play(
    track: CatalogSource | LocalAudioSource | ListeningSource,
    preferredQuality = 'auto',
    position = 0
  ): Promise<void> {
    if (destroyed || pending) return
    const local = 'localId' in track
    const listening = 'kind' in track
    const key = listening
      ? track.kind + ':' + track.id
      : local
        ? localAudioKey(track)
        : catalogKey(track)
    const needsLoad = loaded !== key || !!audio.error
    const resumeElement = !needsLoad && !pcm
    // 已加载曲目的 EQ 检查可能同步换成原声元素。先完成替换，再登记这次播放请求。
    if (resumeElement && !listening) void equalizer.prepare()
    requestedPlaying = true
    spectrum?.resume()
    const operation = new AbortController()
    const playVersion = version
    pending = operation
    pendingLocalSeek = (local || listening) && needsLoad
    const failedCache =
      loaded === key && audio.error ? cachedPlayback : undefined
    const failedCachePosition = failedCache
      ? audio.currentTime || failedCache.position
      : undefined
    const interrupted =
      needsLoad && neteaseStream && catalogKey(neteaseStream.track) === key
        ? neteaseStream
        : undefined
    events.loading?.(needsLoad || (!pcm && audio.readyState < 3))
    if (needsLoad) {
      if (neteaseStream) {
        if (interrupted)
          pendingPosition = audio.currentTime || interrupted.position
        loaded = null
        releaseStream()
        audio.pause()
        audio.removeAttribute('src')
        audio.load()
      }
      equalizer.setSourceSupported(null)
      equalizer.setReplayGain()
      releaseLocalSource?.()
      releaseLocalSource = undefined
    }
    const pcmGraph =
      local &&
      needsLoad &&
      transitionTarget &&
      events.handoff &&
      eligibleLocalPcm(track) &&
      isTauri() &&
      typeof AbortSignal.any === 'function' &&
      typeof AbortSignal.timeout === 'function'
        ? equalizer.preparePcm(audio.volume)
        : undefined
    if (!resumeElement && !pcmGraph && !pcm && !listening)
      void equalizer.prepare()
    // 每次取源、缓存查询或更换媒体后，核对当前操作是否仍拥有音频元素。
    const current = (element = audio) =>
      !destroyed &&
      !operation.signal.aborted &&
      playVersion === version &&
      element === audio
    try {
      // 节目保持原生跨域音频，Apple Music 仅由已授权的 SDK 驱动。
      if (listening) {
        if (needsLoad) events.status('loading')
        equalizer.setSourceSupported(false)
        nativeFallback = true
        if (track.kind === 'apple') {
          const { startApple } = await import('@/services/player/apple-music')
          if (!current()) return
          apple = startApple(track.id, !needsLoad, audio.volume, message => {
            if (!current()) return
            if (message.event === 'time' && Number.isFinite(message.time)) {
              appleTime = message.time
              events.time(
                appleTime,
                Number.isFinite(message.duration) ? message.duration : 0
              )
            } else if (message.event === 'playing') events.playing(true)
            else if (message.event === 'paused') events.playing(false)
            else if (message.event === 'ended') events.ended()
            else if (message.event === 'error')
              fail('Apple Music 无法播放此曲，请检查订阅或地区。')
          })
          loaded = key
          await apple.ready
          if (!current()) return
          events.status('unknown')
          if (pendingPosition !== undefined) {
            apple.control('seek', pendingPosition)
            pendingPosition = undefined
          }
        } else {
          if (needsLoad) {
            const { resolvePodcast, bindPodcastSpeed } =
              await import('@/services/player/podcast')
            if (!current()) return
            const url = await resolvePodcast(track, operation.signal)
            if (!current()) return
            if (equalizer.attached) replaceWithNativeAudio(false)
            audio.removeAttribute('crossorigin')
            loaded = key
            audio.src = url
            resetSpeed = bindPodcastSpeed(audio)
          }
          await playElement(audio, current)
          if (current()) events.status('unknown')
        }
        return
      }
      if (needsLoad) {
        cachedPlayback = undefined
        events.status('loading')
        if (local) {
          const playback = await openLocalAudio(track, operation.signal)
          if (!current()) {
            playback?.release?.()
            return
          }
          if (!playback) {
            track.available = false
            fail(localAudioError())
            return
          }
          spectrum?.reset()
          nativeFallback = false
          events.status(track.status ?? 'full')
          events.quality?.('', null)
          if (pcmGraph) {
            const graph = await pcmGraph
            if (!current()) return
            if (graph && playback.gain === 1) {
              const signal = AbortSignal.any([
                operation.signal,
                AbortSignal.timeout(2400),
              ])
              if (
                await playLocalPcm(track, playback.url, graph, position, signal)
              )
                return
              if (!current()) return
            }
            equalizer.releasePcm()
          }
          loaded = key
          audio.crossOrigin = 'anonymous'
          releaseLocalSource = playback.release
          audio.src = playback.url
          equalizer.setReplayGain(playback.gain)
          void equalizer.prepare()
          await playElement(audio, current)
          return
        }
        const availability =
          track.playbackQualities?.[preferredQuality]?.available
        const qualityOptions = playbackQualityOptions(track.platform)
        // 较高档位由新版目录提供，旧接口未确认时沿用自动点播。
        const quality =
          availability === false ||
          (preferredQuality === 'higher' && availability !== true)
            ? undefined
            : qualityOptions.find(
                option =>
                  option.value !== 'auto' && option.value === preferredQuality
              )?.value
        if (failedCache) {
          loaded = null
          audio.pause()
          audio.removeAttribute('src')
          audio.load()
        }
        const nativeSource =
          quality && track.platform !== 'netease'
            ? await getTuneWeavePlayback(track, quality, operation.signal)
            : undefined
        const publicQuality = track.platform === 'netease' ? quality : undefined
        const response = nativeSource
          ? { ...nativeSource, accountPlayback: true }
          : await getCatalogPlayback(
              track.platform,
              track.id,
              operation.signal,
              publicQuality
            )
        if (!current()) return
        if (!response.url || response.status === 'unavailable') {
          requestedPlaying = false
          equalizer.setSourceSupported(false)
          events.status('unavailable')
          events.playing(false)
          notify('当前曲目没有可用的播放地址，可在原平台打开。', 'error')
          return
        }
        if (track.platform === 'qq' && response.status !== 'preview')
          throw new Error('QQ 音乐未确认此音频为官方试听。')
        const relay = new URL(
          getCatalogAudioUrl(track.platform, track.id, publicQuality)
        )
        const stream = new URL(
          response.url,
          track.platform === 'soda' ? relay : undefined
        )
        if (!['https:', 'http:'].includes(stream.protocol))
          throw new Error('平台返回了无效音频地址。')
        if (
          track.platform === 'soda' &&
          ((response.status !== 'full' && response.status !== 'preview') ||
            stream.origin !== relay.origin ||
            stream.pathname !== relay.pathname ||
            stream.username ||
            stream.password ||
            stream.hash ||
            stream.search !== '?scope=' + response.status)
        )
          throw new Error('汽水音乐未确认此音频的播放范围。')
        const bitrateKbps =
          response.bitrateKbps &&
          Number.isFinite(response.bitrateKbps) &&
          response.bitrateKbps > 0
            ? response.bitrateKbps
            : null
        const cacheBitrateKbps =
          bitrateKbps && Number.isSafeInteger(bitrateKbps)
            ? bitrateKbps
            : undefined
        // 网易云登录后只匹配已确认的同音质同码率公开缓存，断流恢复不重新读取已跳过的缓存。
        const canUsePublicCache =
          !response.accountPlayback ||
          (track.platform === 'netease' &&
            cacheBitrateKbps !== undefined &&
            qualityOptions.some(
              option =>
                option.value !== 'auto' && option.value === response.quality
            ))
        const cacheInput =
          isTauri() &&
          isLinkedMusicPlatform(track.platform) &&
          !failedCache &&
          !interrupted &&
          canUsePublicCache &&
          response.status === 'full'
            ? {
                apiBaseUrl,
                platform: track.platform,
                id: track.id,
                quality: publicQuality ?? null,
                actualQuality: response.quality ?? null,
                bitrateKbps: cacheBitrateKbps,
              }
            : undefined
        const ticket = cacheInput
          ? await invoke<string | null>('find_playback_cache', {
              input: cacheInput,
            }).catch(() => null)
          : null
        if (!current()) return
        spectrum?.reset()
        nativeFallback = false
        events.status(response.status)
        events.quality?.(
          response.quality ?? (bitrateKbps ? `${bitrateKbps} kbps` : ''),
          bitrateKbps
        )
        audio.crossOrigin = 'anonymous'
        let restoreTime =
          response.status === 'full' ? failedCachePosition : undefined
        if (ticket) {
          const cacheElement = audio
          try {
            loaded = key
            cacheElement.src = convertFileSrc(ticket, 'mirai-audio-cache')
            cachedPlayback = { track, preferredQuality, position: 0 }
            await playElement(cacheElement, current)
            return
          } catch (error) {
            if (!current(cacheElement)) return
            if (!mediaLoadFailed(error, cacheElement)) throw error
            restoreTime = cacheElement.currentTime || cachedPlayback?.position
            cachedPlayback = undefined
            loaded = null
          }
        }
        // 只传当前有效的临时地址及码率。Rust 校验官方媒体域名，账号音频只在内存中预取。
        if (
          isTauri() &&
          track.platform === 'netease' &&
          response.accountPlayback &&
          (response.status === 'full' || response.status === 'unknown') &&
          !interrupted?.refreshed
        ) {
          const streamTicket = await invoke<string | null>(
            'open_netease_stream',
            {
              url: response.url,
              bitrateKbps: cacheBitrateKbps ?? null,
            }
          ).catch(() => null)
          if (!current()) {
            if (streamTicket) closeNeteaseStream(streamTicket)
            return
          }
          if (streamTicket) {
            const streamElement = audio
            loaded = key
            pendingPosition ??= restoreTime
            neteaseStream = {
              ticket: streamTicket,
              track,
              preferredQuality,
              position: pendingPosition ?? 0,
              refreshed: !!interrupted,
            }
            try {
              streamElement.src = convertFileSrc(
                streamTicket,
                'mirai-audio-stream'
              )
              await playElement(streamElement, current)
              // 原生流已在预取，不能再启动并行的整曲下载。
              return
            } catch (error) {
              if (!current(streamElement)) return
              if (!mediaLoadFailed(error, streamElement)) throw error
              restoreTime = streamElement.currentTime || neteaseStream.position
              releaseStream()
            }
          }
        }
        const proxyUrl =
          response.accountPlayback || track.platform === 'soda'
            ? stream.href
            : relay.href
        loaded = key
        pendingPosition =
          response.status === 'preview'
            ? undefined
            : (pendingPosition ?? restoreTime)
        audio.src = proxyUrl
        const proxyElement = audio
        try {
          await playElement(proxyElement, current)
        } catch (error) {
          if (!current(proxyElement)) return
          if (!mediaLoadFailed(error, proxyElement)) throw error
          if (track.platform === 'soda') throw error
          // 无 CORS 直链不能留在受 Web Audio 接管的元素上，否则浏览器会输出静音。
          pendingPosition ??= proxyElement.currentTime || undefined
          if (equalizer.attached) replaceWithNativeAudio(false)
          nativeFallback = true
          equalizer.setSourceSupported(false)
          audio.removeAttribute('crossorigin')
          audio.src = response.url
          await playElement(audio, current)
        }
        // 首次在线播放成功后再填充缓存，原生独立复核授权与文件内容。
        if (cacheInput && !ticket && current())
          void invoke('cache_playback_audio', { input: cacheInput }).catch(
            () => {}
          )
        return
      }
      if (pcm) {
        const active = pcm
        if (active.engine.play() || active.engine.snapshot()?.playing)
          events.playing(true)
        publishPcm(active)
        startPcmClock(active)
      } else await playElement(audio, current)
    } catch (error) {
      if (!destroyed && !operation.signal.aborted && playVersion === version) {
        if (mediaPlayInterrupted(error, audio)) {
          pause()
          return
        }
        // 暂停期间原生票据可能失效，继续播放时复用同一条有上限的断流恢复路径。
        if (resumeElement && neteaseStream && mediaLoadFailed(error, audio)) {
          pending = undefined
          retryStream()
          return
        }
        fail(
          error instanceof DOMException
            ? local
              ? localAudioError()
              : '音频加载失败，请重新播放或前往原平台。'
            : error instanceof Error
              ? error.message
              : '播放失败。'
        )
      }
    } finally {
      if (pending === operation) {
        pending = undefined
        pendingLocalSeek = false
        events.loading?.(false)
      }
    }
  }

  // 拖动或断流恢复时以最后一次定位为准，正在刷新地址则等元数据可用后应用。
  function seek(time: number): void {
    if (!Number.isFinite(time)) return
    if (apple) {
      appleTime = Math.max(0, time)
      if (!requestedPlaying || pending) pendingPosition = appleTime
      else apple.control('seek', appleTime)
      return
    }
    clearStreamWait()
    if (
      (!loaded && (pendingLocalSeek || pendingPosition !== undefined)) ||
      (neteaseStream && !audio.readyState)
    ) {
      pendingPosition = Math.max(0, time)
      return
    }
    if (pcm) {
      const active = pcm
      if (Math.abs(active.position - time) < 0.001) return
      const wasPlaying = active.engine.snapshot()?.playing
      const position = active.engine.seek(time)
      cancelPcmNext(active)
      active.readyAfter = 0
      if (pcm === active) {
        if (position) {
          active.position = position.frame / position.sampleRate
          if (
            wasPlaying &&
            position.frame === position.totalFrames &&
            requestedPlaying
          )
            events.ended()
        }
      }
      return
    }
    if (loaded && audio.readyState > 0) {
      audio.currentTime = Math.max(0, time)
      if (cachedPlayback) cachedPlayback.position = audio.currentTime
      if (neteaseStream) neteaseStream.position = audio.currentTime
    }
  }

  // 逐字填色读取当前媒体元素的位置，切源和原声回退后仍使用真实时钟。
  function position(): number | undefined {
    if (apple) return appleTime
    if (pcm) {
      const snapshot = pcm.engine.snapshot()
      if (snapshot) return snapshot.frame / snapshot.sampleRate
    }
    return loaded ? audio.currentTime : undefined
  }

  // 只保存有限、脱离调用方的曲线；真实图是否生效通过独立状态回调告知根层。
  function setEqualizer(config: EqualizerConfig): void {
    equalizerConfig = normalizeEqualizerConfig(config)
    equalizer.setConfig(equalizerConfig)
  }

  // 把当前路由的横幅 EQ 条带与点阵画布交给底栏频谱渲染器，复用同一次音频分析。
  function bindSpectrumViews(): void {
    spectrum?.setBannerCanvas(
      root.querySelector<HTMLCanvasElement>('[data-banner-spectrum]')
    )
    spectrum?.setDotsCanvas(
      root.querySelector<HTMLCanvasElement>('[data-halftone-dots]')
    )
  }

  // 用户关闭界面动效时同步停止频谱，替换原声元素后仍恢复同一偏好。
  function setSpectrumMotion(motion: boolean): void {
    spectrumMotion = motion
    spectrum?.setMotion(motion)
  }

  // 在线曲目按实际封面取色，原稿示例曲目保持其专辑背景光色。
  function setSpectrumArtwork(
    cover: string,
    glow: string,
    preferArtwork = true
  ): void {
    spectrumArtwork = [cover, glow, preferArtwork]
    spectrum?.setArtwork(cover, glow, preferArtwork)
  }

  // 频谱仍跟随根层唯一媒体时钟，不通过 EQ 另起计时器或伪造分析数据。
  function setSpectrumPlayback(playback: SpectrumPlayback): void {
    spectrumPlayback = { ...playback }
    spectrum?.setPlayback(playback)
  }

  // 音量和静音由主播放器统一控制，异常外部输入不污染媒体参数。
  function setVolume(volume: number): void {
    const next = Number.isFinite(volume) ? Math.max(0, Math.min(1, volume)) : 0
    if (next === audio.volume) return
    audio.volume = next
    apple?.control('volume', next)
    if (pcm)
      pcm.graph.input.gain.setTargetAtTime(
        next,
        pcm.graph.context.currentTime,
        0.015
      )
  }

  // 布局卸载后移除媒体监听、源、频谱及 Context，不允许迟到事件再次发布状态。
  function destroy(): void {
    if (destroyed) return
    destroyed = true
    reset()
    removeAudioListeners()
    equalizer.destroy()
    spectrum?.destroy()
    audio.remove()
  }

  return {
    play,
    pause,
    reset,
    seek,
    position,
    setOutputDevice,
    setEqualizer,
    setLocalTransitionTarget,
    bindSpectrumViews,
    setSpectrumMotion,
    setSpectrumArtwork,
    setSpectrumPlayback,
    setVolume,
    destroy,
  }
}
