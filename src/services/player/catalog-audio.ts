import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import {
  getCatalogAudioUrl,
  getCatalogPlayback,
  type PlaybackStatus,
} from '@/api'
import { notify } from '@/services/notification'
import { isLinkedMusicPlatform, playbackQualityOptions } from '@/constants/music'
import type { CatalogSource, LocalAudioSource } from '@/types/prototype'
import { catalogKey } from '@/services/player/catalog'
import { localAudioKey, openLocalAudio } from '@/services/player/local-audio'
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

interface AudioEvents {
  time: (time: number, duration: number) => void
  playing: (playing: boolean) => void
  status: (status: CatalogAudioStatus) => void
  loading?: (loading: boolean) => void
  quality?: (quality: string, bitrateKbps: number | null) => void
  ended: () => void
  equalizer?: (status: EqualizerStatus) => void
  output?: (device: string) => void
}

// 播放请求被取消时保留原有交互处理，只有媒体读取或解码失败才尝试替代音源。
function mediaLoadFailed(error: unknown, element: HTMLAudioElement): boolean {
  return (
    !!element.error ||
    !(error instanceof DOMException) ||
    error.name === 'NotSupportedError'
  )
}

// 主窗口拥有唯一活动音频元素；EQ 默认不接管，上游签名地址只在当前曲目内存中保留。
export function createCatalogAudio(root: HTMLElement, events: AudioEvents) {
  let destroyed = false
  let loaded: string | null = null
  let pending: AbortController | undefined
  let version = 0
  let nativeFallback = false
  let requestedPlaying = false
  // 缓存读取中断时保留实际播放曲目、请求音质和已发布进度，供在线播放恢复。
  let cachedPlayback:
    | { track: CatalogSource; preferredQuality: string; position: number }
    | undefined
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
      const results = await Promise.allSettled(targets.map(target => routeAudioOutput(target, device)))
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

  // 新建原声元素等待恢复已选设备；等待期间仍可以暂停或切歌，阻止迟到播放。
  async function playElement(element: HTMLAudioElement, current: (element: HTMLAudioElement) => boolean): Promise<void> {
    if (replacementOutput) await replacementOutput
    if (current(element)) await element.play()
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
      prepareOutput: context => queueOutput(async () => {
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
    if (cachedPlayback && element.readyState > 0 && !element.error)
      cachedPlayback.position = time
    events.time(time, Number.isFinite(element.duration) ? element.duration : 0)
  }

  // 所有监听绑定单个具体元素并可移除，旧元素被替换后不再发布播放或进度事件。
  function bindAudio(element: HTMLAudioElement): void {
    const listeners: [string, EventListener][] = []
    // 记录媒体监听，替换及销毁时成组清理。
    function listen(type: string, callback: () => void): void {
      const guarded = () => {
        if (!destroyed && element === audio) callback()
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
        equalizer.setSourceSupported(
          !nativeFallback && element.crossOrigin === 'anonymous'
        )
        events.playing(true)
        spectrum?.update()
      }
    })
    listen('pause', () => {
      spectrum?.stop()
      if (loaded && element.paused) events.playing(false)
    })
    listen('waiting', () => spectrum?.stop())
    listen('ended', () => {
      spectrum?.stop()
      if (requestedPlaying && loaded && element.ended) events.ended()
    })
    listen('error', () => {
      if (!loaded || !element.error || pending) return
      if (cachedPlayback) {
        if (requestedPlaying)
          void play(cachedPlayback.track, cachedPlayback.preferredQuality)
        return
      }
      fail('音频无法播放，请重试或前往原平台。')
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
  function recoverNativePlayback(): void {
    if (destroyed) return
    const recoveryVersion = ++version
    pending?.abort()
    pending = undefined
    const restored = replaceWithNativeAudio(true)
    if (!restored.wasPlaying || !restored.key) return
    const current = audio
    void playElement(current, element =>
      !destroyed && requestedPlaying && element === audio && version === recoveryVersion && loaded === restored.key
    ).catch(() => {
      if (
        !destroyed &&
        current === audio &&
        version === recoveryVersion &&
        loaded === restored.key
      )
        fail('音频恢复失败，请重新播放或前往原平台。')
    })
  }

  // 清理已加载或正在加载的音频，切歌后旧响应不能恢复音频图或媒体时钟。
  function reset(): void {
    requestedPlaying = false
    version++
    pending?.abort()
    pending = undefined
    loaded = null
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
  }

  // 暂停本曲并取消未完成的请求与 EQ 激活，保留已加载音频供下一次继续播放。
  function pause(): void {
    requestedPlaying = false
    version++
    if (pending && !loaded) events.status(null)
    pending?.abort()
    pending = undefined
    events.loading?.(false)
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

  // 在线音源先核查平台授权，本机音源由原生清单换取当前文件的媒体票据。
  async function play(track: CatalogSource | LocalAudioSource, preferredQuality = 'auto'): Promise<void> {
    if (destroyed || pending) return
    requestedPlaying = true
    spectrum?.resume()
    const operation = new AbortController()
    const playVersion = version
    pending = operation
    const local = 'localId' in track
    const key = local ? localAudioKey(track) : catalogKey(track)
    const needsLoad = loaded !== key || !!audio.error
    const failedCache = loaded === key && audio.error ? cachedPlayback : undefined
    const failedCachePosition = failedCache ? audio.currentTime || failedCache.position : undefined
    events.loading?.(needsLoad || audio.readyState < 3)
    if (needsLoad) {
      equalizer.setSourceSupported(null)
      equalizer.setReplayGain()
    }
    void equalizer.prepare()
    // 每次取源、缓存查询或更换媒体后，核对当前操作是否仍拥有音频元素。
    const current = (element = audio) =>
      !destroyed && !operation.signal.aborted && playVersion === version && element === audio
    try {
      if (needsLoad) {
        cachedPlayback = undefined
        events.status('loading')
        if (local) {
          const playback = await openLocalAudio(track, operation.signal)
          if (!current()) return
          if (!playback) {
            track.available = false
            fail('本机音频文件不可用，可在曲目菜单重新定位。')
            return
          }
          spectrum?.reset()
          loaded = key
          nativeFallback = false
          events.status(track.status ?? 'full')
          events.quality?.('', null)
          audio.crossOrigin = 'anonymous'
          audio.src = playback.url
          equalizer.setReplayGain(playback.gain)
          void equalizer.prepare()
          await playElement(audio, current)
          return
        }
        const availability = track.playbackQualities?.[preferredQuality]?.available
        const qualityOptions = playbackQualityOptions(track.platform)
        // 较高档位由新版目录提供，旧接口未确认时沿用自动点播。
        const quality = availability === false || (preferredQuality === 'higher' && availability !== true)
          ? undefined
          : qualityOptions.find(option => option.value !== 'auto' && option.value === preferredQuality)?.value
        if (failedCache) {
          loaded = null
          audio.pause()
          audio.removeAttribute('src')
          audio.load()
        }
        const nativeSource = quality && track.platform !== 'netease'
          ? await getTuneWeavePlayback(track, quality, operation.signal)
          : undefined
        const publicQuality = track.platform === 'netease' ? quality : undefined
        const response = nativeSource
          ? { ...nativeSource, accountPlayback: true }
          : await getCatalogPlayback(track.platform, track.id, operation.signal, publicQuality)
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
        const stream = new URL(response.url)
        if (!['https:', 'http:'].includes(stream.protocol))
          throw new Error('平台返回了无效音频地址。')
        const bitrateKbps = response.bitrateKbps && Number.isFinite(response.bitrateKbps) && response.bitrateKbps > 0
          ? response.bitrateKbps
          : null
        const cacheBitrateKbps = bitrateKbps && Number.isSafeInteger(bitrateKbps) ? bitrateKbps : undefined
        // 网易云登录后只匹配已确认的同音质同码率公开缓存，原生填充仍独立走匿名授权。
        const canUsePublicCache = !response.accountPlayback || (
          track.platform === 'netease' && cacheBitrateKbps !== undefined &&
          qualityOptions.some(option => option.value !== 'auto' && option.value === response.quality)
        )
        const cacheInput =
          isTauri() && isLinkedMusicPlatform(track.platform) && !failedCache && canUsePublicCache && response.status === 'full'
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
          ? await invoke<string | null>('find_playback_cache', { input: cacheInput })
              .catch(() => null)
          : null
        if (!current()) return
        spectrum?.reset()
        loaded = key
        nativeFallback = false
        events.status(response.status)
        events.quality?.(response.quality ?? (bitrateKbps ? `${bitrateKbps} kbps` : ''), bitrateKbps)
        audio.crossOrigin = 'anonymous'
        let restoreTime = response.status === 'full' ? failedCachePosition : undefined
        if (ticket) {
          const cacheElement = audio
          try {
            cacheElement.src = convertFileSrc(ticket, 'mirai-audio-cache')
            cachedPlayback = { track, preferredQuality, position: 0 }
            await playElement(cacheElement, current)
            return
          } catch (error) {
            if (!current(cacheElement)) return
            if (!mediaLoadFailed(error, cacheElement)) throw error
            restoreTime = cacheElement.currentTime || cachedPlayback?.position
            cachedPlayback = undefined
          }
        }
        const proxyUrl = response.accountPlayback
          ? stream.href
          : getCatalogAudioUrl(track.platform, track.id, publicQuality)
        pendingPosition = restoreTime
        audio.src = proxyUrl
        const proxyElement = audio
        try {
          await playElement(proxyElement, current)
        } catch (error) {
          if (!current(proxyElement)) return
          if (!mediaLoadFailed(error, proxyElement)) throw error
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
          void invoke('cache_playback_audio', { input: cacheInput }).catch(() => {})
        return
      }
      await playElement(audio, current)
    } catch (error) {
      if (!destroyed && !operation.signal.aborted && playVersion === version) {
        fail(
          error instanceof DOMException
            ? local ? '无法解码这份本机音频，可重新选择文件。' : '音频加载失败，请重新播放或前往原平台。'
            : error instanceof Error
              ? error.message
              : '播放失败。'
        )
      }
    } finally {
      if (pending === operation) {
        pending = undefined
        events.loading?.(false)
      }
    }
  }

  // 拖动进度和根层的缓存恢复都直接控制唯一媒体时间；未就绪时等待 metadata 回调再调用。
  function seek(time: number): void {
    if (loaded && audio.readyState > 0 && Number.isFinite(time)) {
      audio.currentTime = Math.max(0, time)
      if (cachedPlayback) cachedPlayback.position = audio.currentTime
    }
  }

  // 逐字填色读取当前媒体元素的位置，切源和原声回退后仍使用真实时钟。
  function position(): number | undefined {
    return loaded ? audio.currentTime : undefined
  }

  // 只保存有限、脱离调用方的曲线；真实图是否生效通过独立状态回调告知根层。
  function setEqualizer(config: EqualizerConfig): void {
    equalizerConfig = normalizeEqualizerConfig(config)
    equalizer.setConfig(equalizerConfig)
  }

  // 把当前路由的横幅 EQ 条带与点阵画布交给底栏频谱渲染器，复用同一次音频分析。
  function bindSpectrumViews(): void {
    spectrum?.setBannerCanvas(root.querySelector<HTMLCanvasElement>('[data-banner-spectrum]'))
    spectrum?.setDotsCanvas(root.querySelector<HTMLCanvasElement>('[data-halftone-dots]'))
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
    audio.volume = Number.isFinite(volume)
      ? Math.max(0, Math.min(1, volume))
      : 0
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
    bindSpectrumViews,
    setSpectrumMotion,
    setSpectrumArtwork,
    setSpectrumPlayback,
    setVolume,
    destroy,
  }
}
