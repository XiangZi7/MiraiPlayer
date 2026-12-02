import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core'
import { defaultCover } from '@/constants/music'
import { replayGainScale } from '@/services/player/replay-gain'
import type { AuthorizedPcmFile } from '@/services/player/local-audio-transition'
import type { LocalAudioSource, SourceTrack } from '@/types/prototype'

export interface LocalAudioTrack {
  id: string
  title: string
  artist: string | null
  album: string | null
  fileName: string
  format: string
  bytes: number
  available: boolean
  status: LocalAudioSource['status']
}

interface LocalAudioImport {
  tracks: LocalAudioTrack[]
  skippedCount: number
}

// 稳定键只包含原生清单 ID，可用于队列、进度和本机红心。
export function localAudioKey(source: LocalAudioSource): string {
  return 'local:' + source.localId
}

// 识别实际可播放的目录曲目或本机媒体，网页的手工资料继续只供浏览。
export function isPlayableTrack(track: SourceTrack | undefined): boolean {
  return !!track?.catalog || track?.localAudio?.available === true
}

// 使用原生已核对的文件资料组装普通曲库曲目，时长等媒体就绪后确定。
export function toLocalSourceTrack(track: LocalAudioTrack): SourceTrack {
  return {
    title: track.title,
    artist: track.artist || '未知歌手',
    album: track.album || '—',
    subtitle: track.available ? null : '文件不可用，可重新定位',
    cover: defaultCover,
    q: track.format.toUpperCase() + ' · 本机音频',
    dur: 0,
    glow: 'rgba(110,140,255,.55)',
    mine: true,
    localAudio: { localId: track.id, status: track.status, available: track.available },
  }
}

// 成功后的返回值不包含原始路径，原生文本错误统一转成页面可读消息。
async function callLocal<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error('本机音频需要使用桌面客户端。')
  try {
    return await invoke<T>(command, args)
  } catch (error) {
    throw error instanceof Error ? error : new Error(typeof error === 'string' ? error : '无法读取本机音频。')
  }
}

// 读取此前明示授权的本机曲库及当前文件可用状态。
export function listLocalAudio(): Promise<LocalAudioTrack[]> {
  return callLocal('list_local_audio_tracks')
}

// 在桌面原生选择器里选择文件或目录，浏览器不会接收系统路径。
export function pickLocalAudio(kind: 'files' | 'folder'): Promise<LocalAudioImport> {
  return callLocal('pick_local_audio_tracks', { kind })
}

// 让原生单文件选择器补充授权，网页只提交曲目标识，取消返回空值。
export function relocateLocalAudio(localId: string): Promise<LocalAudioTrack | null> {
  return callLocal('relocate_local_audio_track', { id: localId })
}

// 以应用自己的完成记录加入本机曲库，临时下载或任意路径不能通过这个入口。
export function registerDownloadedLocalAudio(key: string): Promise<LocalAudioTrack> {
  return callLocal('register_downloaded_local_audio', { key })
}

// 点播时换取短期的原生媒体票据，统一交给当前音频元素读取。
export async function openLocalAudio(source: LocalAudioSource, signal: AbortSignal): Promise<{ url: string; gain: number } | null> {
  signal.throwIfAborted()
  const result = await callLocal<string | { ticket: string; replayGain?: unknown } | null>('open_local_audio', { id: source.localId })
  signal.throwIfAborted()
  if (result === null) return null
  const ticket = typeof result === 'string' ? result : result?.ticket
  if (typeof ticket !== 'string' || !/^[\da-f]{32}$/.test(ticket))
    throw new Error('系统未返回有效的本机音频入口。')
  return {
    url: convertFileSrc(ticket, 'mirai-local-audio'),
    gain: replayGainScale(typeof result === 'object' ? result.replayGain : undefined),
  }
}

// PCM 读取只使用本次原生票据，逐次核对同一已授权 WAV 的长度和精确字节区间。
export async function openLocalPcm(url: string, key: string, signal: AbortSignal): Promise<AuthorizedPcmFile | null> {
  let byteLength = 0
  // 要求原生协议按范围响应，格式、总长和票据由同一次授权固定。
  async function read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array> {
    const end = offset + length - 1
    const response = await fetch(url, {
      signal, redirect: 'error', credentials: 'omit', cache: 'no-store',
      headers: { Range: `bytes=${offset}-${end}` },
    })
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')
    const total = Number(range?.[3])
    if (response.status !== 206 || response.headers.get('Content-Type') !== 'audio/wav' ||
      !range || Number(range[1]) !== offset || Number(range[2]) !== end ||
      !Number.isSafeInteger(total) || end >= total || (byteLength && total !== byteLength) ||
      Number(response.headers.get('Content-Length')) !== length) {
      void response.body?.cancel().catch(() => {})
      throw new Error('本机 WAV 范围不可用。')
    }
    byteLength = total
    return new Uint8Array(await response.arrayBuffer())
  }
  try {
    const first = await read(0, 1, signal)
    return first.length === 1 && first[0] === 0x52 ? { key, byteLength, read } : null
  } catch {
    return null
  }
}
