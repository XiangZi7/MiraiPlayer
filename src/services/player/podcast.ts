import { reactive, watch } from 'vue'
import { httpPost } from '@/utils/http'
import type { ListeningSource } from '@/types/prototype'

export interface ListeningItem {
  id: string
  title: string
  artist?: string
  cover?: string
  feed?: string
  link?: string
  durationMs?: number
  audio?: string
  date?: string
}

export interface Feed extends ListeningItem {
  feed: string
  items: ListeningItem[]
}

export const speeds = [0.75, 1, 1.25, 1.5, 1.75, 2]
const progressKey = 'mirai.podcast.progress.v1'
const addresses = new Map<string, { url: string; expires: number }>()
export const podcast = reactive({
  /** 单集倍速，切回音乐自动还原。 */
  speed: 1,
  /** 仅记录有限条单集标识与上次收听秒数。 */
  progress: new Map<string, number>(),
})
try {
  const saved = JSON.parse(localStorage.getItem(progressKey) || '{}')
  if (speeds.includes(saved.speed)) podcast.speed = saved.speed
  if (Array.isArray(saved.items)) {
    for (const [id, time] of saved.items.slice(-300))
      if (/^[a-f0-9]{64}$/.test(id) && Number.isFinite(time) && time > 0)
        podcast.progress.set(id, time)
  }
} catch {
  // 本机记录不可用时继续提供会话内续听。
}

// 仅在进度跨过保存间隔或主动暂停时写入，清除收听完毕的单集。
export function rememberPodcast(
  source?: ListeningSource,
  seconds = 0,
  force = false
): void {
  if (source && source.kind !== 'podcast') return
  if (source) {
    const id = source.id
    if (
      !Number.isFinite(seconds) ||
      (!force && Math.abs((podcast.progress.get(id) ?? 0) - seconds) < 5)
    )
      return
    podcast.progress.delete(id)
    if (seconds >= 1) podcast.progress.set(id, Math.floor(seconds))
    if (podcast.progress.size > 300)
      podcast.progress.delete(podcast.progress.keys().next().value!)
  }
  try {
    localStorage.setItem(
      progressKey,
      JSON.stringify({ speed: podcast.speed, items: [...podcast.progress] })
    )
  } catch {
    // 存储配额不足不打断音频。
  }
}

// 仅保持正在播放的媒体元素与速度控件同步。
export function bindPodcastSpeed(element: HTMLAudioElement): () => void {
  const stop = watch(
    () => podcast.speed,
    speed => {
      element.defaultPlaybackRate = element.playbackRate = speed
      rememberPodcast()
    },
    { immediate: true }
  )
  return () => {
    stop()
    element.defaultPlaybackRate = element.playbackRate = 1
  }
}

// 订阅请求与媒体加载分开，收到的临时地址绝不写入偏好或桌面快照。
export function readFeed(url: string, signal: AbortSignal): Promise<Feed> {
  return httpPost<Feed>('/listen/feed', { url }, { signal })
}

// 限定缓存容量与有效期，只保留当前点播附近的媒体链接。
export function primePodcast(items: ListeningItem[]): void {
  for (const item of items) {
    if (!item.audio?.startsWith('https://')) continue
    addresses.delete(item.id)
    addresses.set(item.id, {
      url: item.audio,
      expires: Date.now() + 5 * 60_000,
    })
    if (addresses.size > 100) addresses.delete(addresses.keys().next().value!)
  }
}

// 恢复队列时按稳定单集编号重新解析发布者当前提供的地址。
export async function resolvePodcast(
  source: Extract<ListeningSource, { kind: 'podcast' }>,
  signal: AbortSignal
): Promise<string> {
  const previous = addresses.get(source.id)
  addresses.delete(source.id)
  if (previous && previous.expires > Date.now()) return previous.url
  const feed = await readFeed(source.feed, signal)
  const index = feed.items.findIndex(item => item.id === source.id)
  const url = feed.items[index]?.audio
  if (!url?.startsWith('https://'))
    throw new Error('发布者已移除这期节目或未提供公开音频。')
  primePodcast(feed.items.slice(index + 1, index + 21))
  return url
}
