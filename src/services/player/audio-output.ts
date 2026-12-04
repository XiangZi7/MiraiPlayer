export interface AudioOutputDevice {
  value: string
  label: string
}

export interface AudioOutputState {
  /** 宿主是否能对播放器的两条播放链指定设备。 */
  supported: boolean
  /** 宿主是否提供由用户主动打开的系统授权选择器。 */
  canRequest: boolean
  /** 本会话可用的输出设备，仅来自宿主。 */
  devices: AudioOutputDevice[]
  /** 已经在实际音频管线生效的设备，空串代表系统默认。 */
  active: string
  /** 当前输出切换或系统设备授权是否正在进行。 */
  busy: boolean
}

type OutputWindow = Window & typeof globalThis
type OutputSink = {
  setSinkId?: (id: string) => Promise<void>
  readonly sinkId?: string | object
}
type OutputMediaDevices = MediaDevices & {
  selectAudioOutput?: () => Promise<MediaDeviceInfo>
}

export const systemAudioOutput = '系统默认'

// 设备选择和音频图都在本窗口生效，未经宿主支持时保留系统输出。
export function audioOutputSupport(host: OutputWindow) {
  const media = host.navigator.mediaDevices as OutputMediaDevices | undefined
  const supported =
    host.isSecureContext &&
    typeof media?.enumerateDevices === 'function' &&
    typeof host.HTMLMediaElement?.prototype.setSinkId === 'function' &&
    (!host.AudioContext ||
      typeof (host.AudioContext.prototype as AudioContext & OutputSink)
        .setSinkId === 'function')
  return {
    supported,
    canRequest: supported && typeof media?.selectAudioOutput === 'function',
  }
}

// 只列出浏览器实际授予的物理输出，不请求麦克风权限，也不展示系统别名的重复项。
export async function listAudioOutputs(
  host: OutputWindow
): Promise<AudioOutputDevice[]> {
  if (!audioOutputSupport(host).supported) return []
  const devices = await host.navigator.mediaDevices.enumerateDevices()
  const outputs = new Map<string, AudioOutputDevice>()
  for (const device of devices) {
    const value = device.deviceId
    if (
      device.kind !== 'audiooutput' ||
      !value ||
      value === 'default' ||
      value === 'communications' ||
      outputs.has(value)
    )
      continue
    outputs.set(value, {
      value,
      label: device.label.trim() || `音频设备 ${outputs.size + 1}`,
    })
  }
  return [...outputs.values()]
}

// 只在用户点击时调用系统授权界面，返回的设备标识继续留在内存中。
export async function requestAudioOutput(
  host: OutputWindow
): Promise<AudioOutputDevice | undefined> {
  if (!audioOutputSupport(host).canRequest) return
  const media = host.navigator.mediaDevices as OutputMediaDevices
  const device = await media.selectAudioOutput?.()
  if (device?.kind !== 'audiooutput' || !device.deviceId) return
  return device.deviceId === 'default'
    ? { value: '', label: systemAudioOutput }
    : { value: device.deviceId, label: device.label.trim() || '音频设备' }
}

// 媒体元素与 Web Audio 共用实际设备 API，缺失时仅允许自然默认输出。
export async function routeAudioOutput(
  target: HTMLMediaElement | AudioContext,
  id: string
): Promise<void> {
  const sink = target as OutputSink
  if (sink.sinkId === id || (!id && typeof sink.setSinkId !== 'function'))
    return
  if (typeof sink.setSinkId !== 'function')
    throw new Error('当前音频管线无法切换输出设备。')
  await sink.setSinkId(id)
}

// 将系统默认置顶，菜单显示名称但只在本地将标识传给宿主。
export function audioOutputOptions(
  devices: readonly AudioOutputDevice[]
): AudioOutputDevice[] {
  return [{ value: '', label: systemAudioOutput }, ...devices]
}
