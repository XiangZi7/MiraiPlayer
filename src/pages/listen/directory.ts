import { httpGet } from '@/utils/http'
import type { CatalogTrack } from '@/api'
import { appleLibrary } from '@/services/player/apple-music'
import { readFeed, type ListeningItem } from '@/services/player/podcast'
import type { SourceTrack } from '@/types/prototype'

export const sources = [
  { label: 'Apple 播客', value: 'podcast' },
  { label: '喜马拉雅', value: 'ximalaya' },
  { label: '网易云', value: 'netease' },
  { label: 'Apple Music', value: 'music' },
] as const
export type Source = (typeof sources)[number]['value']
export const countries = [
  { label: '中国大陆', value: 'cn' },
  { label: '中国香港', value: 'hk' },
  { label: '中国台湾', value: 'tw' },
  { label: '美国', value: 'us' },
  { label: '日本', value: 'jp' },
  { label: '英国', value: 'gb' },
]
export interface Row extends ListeningItem {
  track?: CatalogTrack | null
  sourceUrl?: string
  coverUrl?: string
  creator?: string
}
export interface View {
  kind:
    | 'shows'
    | 'episodes'
    | 'songs'
    | 'albums'
    | 'library'
    | 'stations'
    | 'programs'
  title: string
  items: Row[]
  show?: Row
  hasMore?: boolean
  number?: number
}
export interface Subscription extends ListeningItem {
  feed: string
  seen: string
  latest: string
  checked: number
}

// 拒绝私有带参地址、内网地址和非 HTTPS 链接；仅把节目公开路径交给服务端复核。
export function feedUrl(input: string): string {
  try {
    const url = new URL(input)
    if (
      !/^https?:$/.test(url.protocol) ||
      url.search ||
      url.hash ||
      url.port ||
      url.username ||
      url.password ||
      !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname)
    )
      return ''
    url.protocol = 'https:'
    return url.href
  } catch {
    return ''
  }
}

// 识别喜马拉雅公开专辑、Apple 播客、Apple Music 的歌曲、专辑及歌单分享页。
export function parseLink(text: string, country: string) {
  const match = text.match(/https?:\/\/[^\s，。】）]+/i)
  if (!match) return
  const url = new URL(match[0])
  const path = url.pathname.replace(/\/+$/, '')
  const region = path.split('/')[1]
  const market = countries.find(item => item.value === region)?.value || country
  const id = path.match(/\/(?:id)?(\d{1,20})$/)?.[1]
  if (/^(?:www\.|m\.)?ximalaya\.com$/.test(url.hostname)) {
    const album = path.match(/^\/album\/(\d{1,20})(?:\.xml)?$/)?.[1]
    if (!album)
      throw new Error('请粘贴喜马拉雅专辑链接。会员节目请在官方页面收听。')
    const link = 'https://www.ximalaya.com/album/' + album
    return { type: 'feed', feed: link + '.xml', link }
  }
  if (url.hostname === 'podcasts.apple.com' && id)
    return { type: 'podcast', id, market }
  if (url.hostname === 'music.apple.com') {
    const playlist = path.match(/\/(pl\.[\w-]+)$/)?.[1]
    if (playlist)
      return { type: 'playlist', id: playlist, market, link: url.origin + path }
    const song = url.searchParams.get('i')
    if (song && /^\d+$/.test(song)) return { type: 'song', id: song, market }
    if (id)
      return { type: path.includes('/album/') ? 'album' : 'song', id, market }
    throw new Error('请使用 Apple Music 歌曲、专辑或公开歌单的完整链接。')
  }
  const feed = feedUrl(url.href)
  if (!feed) throw new Error('仅支持不带账号、令牌或查询参数的公开 RSS 链接。')
  return { type: 'feed', feed }
}

// 公开目录的搜索与编号查询共用同一个返回结构，不取试听链接。
export async function directory(
  kind: string,
  country: string,
  signal: AbortSignal,
  term = '',
  lookup = ''
): Promise<View> {
  const result = await httpGet<{ items: Row[] }>('/listen/search', {
    params: { kind, country, term, lookup },
    signal,
  })
  const music = kind === 'song' || kind === 'album'
  return {
    kind: music ? (kind === 'album' ? 'albums' : 'songs') : 'shows',
    title: term || (kind === 'ximalaya' ? '公开节目' : '搜索结果'),
    items: result.items,
  }
}

// 单集列表只保留当前节目，同时使用发布者的封面和署名。
export async function episodes(show: Row, signal: AbortSignal): Promise<View> {
  if (!show.feed) throw new Error('发布者没有提供可用的公开 RSS。')
  const feed = await readFeed(show.feed, signal)
  return {
    kind: 'episodes',
    title: feed.title,
    items: feed.items,
    show: {
      id: show.id,
      feed: feed.feed,
      title: feed.title,
      artist: feed.artist || show.artist,
      cover: feed.cover || show.cover,
      link: show.link,
    },
  }
}

// 公开歌单由服务器读取，个人资料库只在已授权的 SDK 中读取。
export async function playlist(
  show: Row,
  country: string,
  personal: boolean,
  signal: AbortSignal
): Promise<View> {
  let offset = 0
  const items: Row[] = []
  let title = show.title
  do {
    signal.throwIfAborted()
    const result: { items: Row[]; next: number | null; title?: string } =
      personal
        ? await appleLibrary(show.id, offset)
        : await httpGet('/listen/playlist', {
            params: { id: show.id, country, offset },
            signal,
          })
    signal.throwIfAborted()
    title = result.title || title
    items.push(...result.items)
    if (!result.next || result.next <= offset) break
    if (result.next >= 5000)
      throw new Error('歌单超过 5,000 项，请拆分后导入。')
    offset = result.next
  } while (true)
  return {
    kind: show.id ? 'songs' : 'library',
    title,
    show: show.id ? { ...show, title } : undefined,
    items,
  }
}

// 网易云沿用已有节目接口和歌曲权限判定。
export async function netease(
  signal: AbortSignal,
  show?: Row,
  number = 1
): Promise<View> {
  const path = '/netease/podcasts' + (show ? '/' + show.id + '/programs' : '')
  const page = await httpGet<{ items: Row[]; hasMore: boolean }>(path, {
    signal,
    params: { pageNum: number, pageSize: 20 },
  })
  return {
    kind: show ? 'programs' : 'stations',
    title: show?.title || '网易云播客',
    items: page.items,
    show,
    hasMore: page.hasMore,
    number,
  }
}

// 生成队列与歌单共用的稳定元数据，明确排除本次响应中的临时音频链接。
export function sourceTrack(item: Row, show?: Row): SourceTrack {
  const feed = show?.feed
  return {
    title: item.title,
    artist: item.artist || show?.artist || show?.title || '',
    album: show?.title || 'Apple Music',
    cover: item.cover || show?.cover || '',
    dur: (item.durationMs || 0) / 1000,
    glow: '#80659f',
    q: feed ? '播客' : 'Apple Music',
    listening: feed
      ? { kind: 'podcast', id: item.id, feed }
      : { kind: 'apple', id: item.id },
  }
}
