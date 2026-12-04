/** 由调用方提供已授权的本地文件读取能力，模块不接受路径或远程地址。 */
export interface AuthorizedPcmFile {
  /** 队列中本次出现的唯一标识，重复歌曲使用不同标识。 */
  key: string
  /** 本次授权读取确认的完整文件长度。 */
  byteLength: number
  /** 从同一已授权文件返回完整字节范围，取消后可以中止正在进行的读取。 */
  read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array>
}

export interface PcmTransitionSnapshot {
  key: string
  frame: number
  totalFrames: number
  sampleRate: number
  playing: boolean
}

interface TransitionEvents {
  /** 在下一首的第一个调度帧转交曲目和进度。 */
  handoff?(event: {
    from: string
    to: string
    atFrame: number
    overlapFrames: number
  }): void
  /** 只报告当前主曲目自然结束时对应的调度帧。 */
  ended?(event: { key: string; atFrame: number }): void
}

export type PcmPrepareResult =
  | 'ready'
  | 'scheduled'
  | 'unavailable'
  | 'unsupported'
  | 'late'
  | 'busy'
  | 'cancelled'

const maxPcmBytes = 64 * 1024 * 1024
const headerLimit = 64 * 1024
const readSize = 256 * 1024
const maxSeconds = 360
const scheduleLead = 256

interface Prepared {
  key: string
  buffer: AudioBuffer
}

interface Scheduled extends Prepared {
  node: AudioBufferSourceNode
  gain: GainNode
  start: number
  end: number
  offset: number
}

// 原生读取器即使迟迟不返回，取消后也立即释放当前准备流程和音频缓冲区。
async function readBytes(
  file: AuthorizedPcmFile,
  offset: number,
  length: number,
  signal: AbortSignal
): Promise<Uint8Array> {
  signal.throwIfAborted()
  let abort: () => void = () => {}
  try {
    const bytes = await Promise.race([
      new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason)
        signal.addEventListener('abort', abort, { once: true })
      }),
      file.read(offset, length, signal),
    ])
    signal.throwIfAborted()
    if (bytes.byteLength !== length) throw new Error('本机音频读取不完整。')
    return bytes
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

// 首版只读原始 PCM16 数据，文件率和图的采样率一致，拒绝不确定的封装或超限缓冲。
async function decodePcm(
  context: BaseAudioContext,
  file: AuthorizedPcmFile,
  signal: AbortSignal
): Promise<Prepared | undefined> {
  if (
    !file.key ||
    !Number.isSafeInteger(file.byteLength) ||
    file.byteLength < 46 ||
    file.byteLength > maxPcmBytes / 2 + headerLimit
  )
    return
  const prefix = await readBytes(
    file,
    0,
    Math.min(file.byteLength, headerLimit),
    signal
  )
  const header = new DataView(
    prefix.buffer,
    prefix.byteOffset,
    prefix.byteLength
  )
  if (
    header.getUint32(0) !== 0x52494646 ||
    header.getUint32(8) !== 0x57415645 ||
    header.getUint32(4, true) + 8 !== file.byteLength
  )
    return
  let channels = 0
  let rate = 0
  let block = 0
  for (let cursor = 12; cursor + 8 <= prefix.byteLength;) {
    const chunk = header.getUint32(cursor)
    const size = header.getUint32(cursor + 4, true)
    const start = cursor + 8
    const end = start + size
    if (end > file.byteLength) return
    if (chunk === 0x666d7420) {
      if (
        channels ||
        size < 16 ||
        start + 16 > prefix.byteLength ||
        header.getUint16(start, true) !== 1 ||
        header.getUint16(start + 14, true) !== 16
      )
        return
      channels = header.getUint16(start + 2, true)
      rate = header.getUint32(start + 4, true)
      block = header.getUint16(start + 12, true)
      if (
        (channels !== 1 && channels !== 2) ||
        rate < 8000 ||
        rate > 96000 ||
        rate !== context.sampleRate ||
        block !== 2 * channels ||
        header.getUint32(start + 8, true) !== rate * block
      )
        return
    } else if (chunk === 0x64617461) {
      if (!block || end !== file.byteLength || !size || size % block) return
      const frames = size / block
      if (
        frames > maxSeconds * rate ||
        frames * channels * Float32Array.BYTES_PER_ELEMENT > maxPcmBytes
      )
        return
      const buffer = context.createBuffer(channels, frames, rate)
      const samples = Array.from({ length: channels }, (_, index) =>
        buffer.getChannelData(index)
      )
      for (let position = start, frame = 0; position < end;) {
        const length = Math.min(readSize, end - position)
        const bytes = await readBytes(file, position, length, signal)
        const pcm = new DataView(
          bytes.buffer,
          bytes.byteOffset,
          bytes.byteLength
        )
        for (let index = 0; index < length; index += block, frame++)
          for (let channel = 0; channel < channels; channel++)
            samples[channel]![frame] =
              pcm.getInt16(index + 2 * channel, true) / 32768
        position += length
      }
      signal.throwIfAborted()
      return { key: file.key, buffer }
    }
    cursor = end + (size & 1)
  }
}

// 将两段本机 PCM 安排到同一个时钟和调用方的输出总线，保持已有音量、EQ 和设备选择。
export function createLocalAudioTransition(
  context: BaseAudioContext,
  output: AudioNode,
  events: TransitionEvents = {}
) {
  if (output.context !== context)
    throw new Error('音频过渡与输出必须共用同一音频上下文。')
  const rate = context.sampleRate
  let current: Prepared | undefined
  let active: Scheduled | undefined
  let upcoming: Scheduled | undefined
  let fadingOut: Scheduled | undefined
  let readyNext: { asset: Prepared; fade: number } | undefined
  let load: AbortController | undefined
  let decodeQueue: Promise<void> = Promise.resolve()
  let clockTimer: ReturnType<typeof setTimeout> | undefined
  let offset = 0
  let intent = 0
  let destroyed = false

  // 过渡和位置使用同一个图内时钟，时间只在调度边界转换成帧。
  function now(): number {
    return Math.round(context.currentTime * rate)
  }

  // 旧源的结束回调不再拥有播放器，断开后可回收原缓冲。
  function stop(deck: Scheduled | undefined): void {
    if (!deck) return
    deck.node.onended = null
    try {
      deck.node.stop()
    } catch {
      /* 已结束的音源无需再停止。 */
    }
    deck.node.disconnect()
    deck.gain.disconnect()
  }

  // 控制层通知允许晚于实际帧，音频切换从不依赖墙钟或事件循环。
  function wake(): void {
    clearTimeout(clockTimer)
    if (destroyed || !active || context.state !== 'running') return
    const frame = upcoming?.start ?? fadingOut?.end ?? active.end
    clockTimer = setTimeout(
      sync,
      Math.max(4, Math.ceil(((frame - now()) * 1000) / rate))
    )
  }

  // 已到达交接帧就先更新拥有者，旧音轨的结束只释放资源，不会推进两次队列。
  function sync(): void {
    if (destroyed) return
    const frame = now()
    let handoff:
      Parameters<NonNullable<TransitionEvents['handoff']>>[0] | undefined
    if (active && upcoming && frame >= upcoming.start) {
      handoff = {
        from: active.key,
        to: upcoming.key,
        atFrame: upcoming.start,
        overlapFrames: active.end - upcoming.start,
      }
      fadingOut = active
      active = upcoming
      current = { key: active.key, buffer: active.buffer }
      upcoming = undefined
      offset = 0
    }
    if (fadingOut && frame >= fadingOut.end) {
      stop(fadingOut)
      fadingOut = undefined
    }
    let ended: Parameters<NonNullable<TransitionEvents['ended']>>[0] | undefined
    if (active && frame >= active.end) {
      ended = { key: active.key, atFrame: active.end }
      offset = active.buffer.length
      stop(active)
      active = undefined
    }
    wake()
    const publishedIntent = intent
    if (handoff) events.handoff?.(handoff)
    if (
      ended &&
      intent === publishedIntent &&
      !active &&
      current?.key === ended.key
    )
      events.ended?.(ended)
  }

  // 新音轨调度前先设置初始增益，确保交叉淡化首帧为零。
  function start(
    asset: Prepared,
    frame: number,
    from: number,
    gainValue: number,
    automate?: (gain: AudioParam) => void
  ): Scheduled {
    const node = context.createBufferSource()
    const gain = context.createGain()
    gain.gain.value = gainValue
    node.buffer = asset.buffer
    try {
      node.connect(gain).connect(output)
      automate?.(gain.gain)
      node.onended = sync
      node.start(frame / rate, from / rate, (asset.buffer.length - from) / rate)
    } catch (error) {
      node.onended = null
      node.disconnect()
      gain.disconnect()
      throw error
    }
    return {
      ...asset,
      node,
      gain,
      start: frame,
      offset: from,
      end: frame + asset.buffer.length - from,
    }
  }

  // 对接点和淡化长度固定为帧；准备来不及就继续当前音轨并交回普通衔接。
  function scheduleNext(): PcmPrepareResult {
    if (!readyNext || !current) return 'unavailable'
    if (!active) return 'ready'
    const { asset, fade } = readyNext
    readyNext = undefined
    const frame = active.end - fade
    if (fade >= asset.buffer.length || (fade && frame <= active.start))
      return 'unsupported'
    if (frame < now() + scheduleLead) return 'late'
    const outgoing = active
    try {
      upcoming = start(
        asset,
        frame,
        0,
        fade ? 0 : 1,
        fade
          ? gain => {
              const begin = frame / rate
              const finish = outgoing.end / rate
              gain.setValueAtTime(0, begin)
              gain.linearRampToValueAtTime(1, finish)
              outgoing.gain.gain.setValueAtTime(1, begin)
              outgoing.gain.gain.linearRampToValueAtTime(0, finish)
            }
          : undefined
      )
    } catch {
      restoreGain(outgoing)
      return 'unavailable'
    }
    wake()
    return 'scheduled'
  }

  // 撤销已排定的淡化后平滑回到单位增益。关闭中的图不再有可用输出。
  function restoreGain(deck: Scheduled): void {
    if (context.state === 'closed') return
    const gain = deck.gain.gain
    const time = context.currentTime
    if (typeof gain.cancelAndHoldAtTime === 'function')
      gain.cancelAndHoldAtTime(time)
    else {
      gain.cancelScheduledValues(time)
      gain.setValueAtTime(gain.value, time)
    }
    gain.linearRampToValueAtTime(1, time + 0.02)
  }

  // 只保留最新的准备任务，串行分配避免取消时出现第三份解码缓冲。
  async function prepare(
    file: AuthorizedPcmFile,
    caller?: AbortSignal
  ): Promise<Prepared | 'cancelled' | 'unavailable' | 'unsupported'> {
    load?.abort()
    const controller = new AbortController()
    load = controller
    const signal = caller
      ? AbortSignal.any([caller, controller.signal])
      : controller.signal
    const operation = decodeQueue.then(() => decodePcm(context, file, signal))
    decodeQueue = operation.then(
      () => undefined,
      () => undefined
    )
    try {
      const asset = await operation
      if (signal.aborted || load !== controller || destroyed) return 'cancelled'
      return asset ?? 'unsupported'
    } catch {
      return signal.aborted || load !== controller || destroyed
        ? 'cancelled'
        : 'unavailable'
    } finally {
      if (load === controller) load = undefined
    }
  }

  // 清除旧预备音轨与重叠尾音，已经交接的主音轨和读点仍保留。
  function discardNext(): void {
    intent++
    load?.abort()
    load = undefined
    readyNext = undefined
    const hasAutomation = !!upcoming || !!fadingOut
    stop(upcoming)
    upcoming = undefined
    stop(fadingOut)
    fadingOut = undefined
    if (active && hasAutomation) restoreGain(active)
    wake()
  }

  // 返回此刻实际拥有者和样本位置，刚跨过交接点时也能读取新音轨的位置。
  function snapshot(): PcmTransitionSnapshot | undefined {
    sync()
    if (!current) return
    const frame = active
      ? active.offset + Math.max(0, now() - active.start)
      : offset
    return {
      key: current.key,
      frame: Math.min(frame, current.buffer.length),
      totalFrames: current.buffer.length,
      sampleRate: rate,
      playing: !!active,
    }
  }

  // 切换到新的文件，保留调用方指定的恢复秒数，准备动作本身不开始播放。
  async function prepareCurrent(
    file: AuthorizedPcmFile,
    positionSeconds = 0,
    signal?: AbortSignal
  ): Promise<PcmPrepareResult> {
    if (destroyed) return 'cancelled'
    discardNext()
    stop(active)
    active = undefined
    current = undefined
    const requested = intent
    const asset = await prepare(file, signal)
    if (requested !== intent || signal?.aborted || destroyed) return 'cancelled'
    if (typeof asset === 'string') return asset
    current = asset
    offset = positionFrame(positionSeconds, asset.buffer.length)
    return 'ready'
  }

  // 只预载授权的下一份文件，混音期间等旧尾音结束再接收另一个缓冲。
  async function prepareNext(
    file: AuthorizedPcmFile,
    fadeSeconds = 0,
    signal?: AbortSignal
  ): Promise<PcmPrepareResult> {
    sync()
    if (destroyed) return 'cancelled'
    if (!current) return 'unavailable'
    if (fadingOut) return 'busy'
    if (!active && offset >= current.buffer.length) return 'late'
    if (
      file.key === current.key ||
      !Number.isFinite(fadeSeconds) ||
      fadeSeconds < 0 ||
      fadeSeconds > 12
    )
      return 'unsupported'
    const fade = Math.round(fadeSeconds * rate)
    if (fade >= current.buffer.length - (active?.offset ?? offset))
      return 'unsupported'
    discardNext()
    const owner = current
    const requested = intent
    const asset = await prepare(file, signal)
    if (typeof asset === 'string') return asset
    sync()
    if (
      requested !== intent ||
      current !== owner ||
      signal?.aborted ||
      destroyed
    )
      return 'cancelled'
    if (!active && offset >= owner.buffer.length) return 'late'
    if (
      asset.buffer.numberOfChannels !== owner.buffer.numberOfChannels ||
      fade >= asset.buffer.length
    )
      return 'unsupported'
    readyNext = { asset, fade }
    return scheduleNext()
  }

  // 从保存的帧开始播放。调用方继续管理音频上下文的唤醒和系统输出。
  function play(): boolean {
    sync()
    if (
      destroyed ||
      context.state === 'closed' ||
      active ||
      !current ||
      offset >= current.buffer.length
    )
      return false
    try {
      active = start(current, now() + scheduleLead, offset, 1)
    } catch {
      return false
    }
    if (readyNext) scheduleNext()
    wake()
    return true
  }

  // 停止音频时沿用同一次读点，避免一次控制指令跨两个逻辑拥有者。
  function freeze(position: PcmTransitionSnapshot | undefined): void {
    discardNext()
    stop(active)
    active = undefined
    offset = position?.frame ?? 0
    wake()
  }

  // 暂停时保留此刻实际播放的曲目与位置，撤销未播放的后继音轨。
  function pause(): PcmTransitionSnapshot | undefined {
    const paused = snapshot()
    freeze(paused)
    return paused ? { ...paused, playing: false } : undefined
  }

  // 进度换算后的帧必须在本曲容量内，非法位置安全回到起点。
  function positionFrame(seconds: number, frames: number): number {
    return Number.isFinite(seconds)
      ? Math.min(frames, Math.max(0, Math.round(seconds * rate)))
      : 0
  }

  // 定位会撤销旧交接和重叠音轨，播放状态按操作前保留。
  function seek(seconds: number): PcmTransitionSnapshot | undefined {
    const position = snapshot()
    if (!position || !current) return
    freeze(position)
    offset = positionFrame(seconds, current.buffer.length)
    if (position.playing && offset < current.buffer.length) play()
    return snapshot()
  }

  // 队列变更时可以撤销下一首，播放读点和当前已授权缓冲不变。
  function clearNext(): void {
    sync()
    if (!destroyed) discardNext()
  }

  // 释放本引擎的节点和时钟，调用方的主图、输出设备和 AudioContext 继续使用。
  function destroy(): void {
    if (destroyed) return
    destroyed = true
    stop(active)
    active = undefined
    discardNext()
    current = undefined
    context.removeEventListener('statechange', wake)
  }

  context.addEventListener('statechange', wake)
  return {
    prepareCurrent,
    prepareNext,
    play,
    pause,
    seek,
    clearNext,
    snapshot,
    destroy,
  }
}
