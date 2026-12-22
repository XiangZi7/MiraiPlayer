import type { CatalogPlaylist, CatalogRef, CatalogTrack } from '@/api'
import { catalogMvId } from '@/services/player/catalog'

const cloudListId = /^cloudlist:([1-9]\d{0,19}):[01]:[1-9]\d{0,19}$/
const numericId = /^[1-9]\d{0,19}$/
const invalidPlaylist = '酷狗账号歌单信息不完整，已保留原歌单。'

// 酷狗云歌单的 name 可能是文件名，只去掉末尾音频扩展名，保留版本、括号和标题内的点。
export function kugouQrTrackTitle(title: string): string {
  return (
    title
      .replace(
        /\.(?:mp3|flac|wav|m4a|aac|ogg|opus|ape|wma|alac|aiff|kgma?|vpr)\s*$/i,
        ''
      )
      .trimEnd() || title
  )
}

// 扫码副本和桌面授权的带版本号副本使用不同编号，前者不能通过公开接口刷新。
export function isKugouQrPlaylist(item: CatalogPlaylist): boolean {
  return item.platform === 'kugou' && item.id.startsWith('cloudlist:')
}

// 只保存静态封面，丢弃可能包含临时授权的查询参数链接和非图片来源。
export function kugouQrCover(value: string | null): string | null {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (
      !/^https?:$/.test(url.protocol) ||
      !/\.(?:kugou\.com|kgimg\.com)$/.test(url.hostname) ||
      !/\.(?:jpe?g|png|gif|webp|avif)$/i.test(url.pathname) ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null
    url.protocol = 'https:'
    return url.href
  } catch {
    return null
  }
}

// 专辑与歌手入口只需要平台编号和名称，不保留响应中的其他字段。
function savedRef(value?: CatalogRef | null): CatalogRef | undefined {
  if (
    typeof value?.id === 'string' &&
    numericId.test(value.id) &&
    typeof value.name === 'string'
  )
    return { id: value.id, name: value.name }
}

// 只允许本歌单中酷狗明确屏蔽的位置使用占位编号，其他曲目必须有真实文件哈希。
function validTrack(track: CatalogTrack, playlistId: string): boolean {
  if (
    track?.platform !== 'kugou' ||
    typeof track.id !== 'string' ||
    typeof track.title !== 'string' ||
    !Array.isArray(track.artists) ||
    !track.artists.every(artist => typeof artist === 'string') ||
    (track.kugouAlbumAudioId != null &&
      (typeof track.kugouAlbumAudioId !== 'string' ||
        !numericId.test(track.kugouAlbumAudioId)))
  )
    return false
  if (/^[\da-f]{32}$/i.test(track.id)) return true
  const prefix = playlistId.replace(/^cloudlist:/, 'unavailable:') + ':'
  return (
    track.metadataUnavailable === true &&
    track.id.startsWith(prefix) &&
    numericId.test(track.id.slice(prefix.length))
  )
}

// 根据已核验的酷狗文件编号生成歌曲详情链接，屏蔽条目不提供外链或播放入口。
function savedTrack(track: CatalogTrack): CatalogTrack {
  if (track.id.startsWith('unavailable:'))
    return {
      platform: 'kugou',
      id: track.id,
      title: '此歌曲暂不可用',
      artists: [],
      album: null,
      durationMs: null,
      coverUrl: null,
      sourceUrl: '',
      metadataUnavailable: true,
    }
  return {
    platform: 'kugou',
    id: track.id,
    kugouAlbumAudioId: track.kugouAlbumAudioId,
    mvId: catalogMvId(track),
    title: kugouQrTrackTitle(track.title),
    artists: [...track.artists],
    artistRefs: Array.isArray(track.artistRefs)
      ? track.artistRefs.map(savedRef).filter(ref => !!ref)
      : undefined,
    album: typeof track.album === 'string' ? track.album : null,
    albumRef: savedRef(track.albumRef),
    subtitle: typeof track.subtitle === 'string' ? track.subtitle : undefined,
    durationMs: Number.isSafeInteger(track.durationMs)
      ? track.durationMs
      : null,
    coverUrl: kugouQrCover(track.coverUrl),
    sourceUrl: 'https://www.kugou.com/song/#hash=' + track.id,
    metadataUnavailable: track.metadataUnavailable === true || undefined,
  }
}

// 在读单和批量写入时使用同一套校验，单张异常不妨碍保存其他完整歌单。
export function isCompleteKugouQrPlaylist(
  userId: string,
  item: CatalogPlaylist
): boolean {
  return (
    typeof userId === 'string' &&
    item?.platform === 'kugou' &&
    typeof item.id === 'string' &&
    cloudListId.exec(item.id)?.[1] === userId &&
    item.pageNum === 1 &&
    !item.hasMore &&
    Array.isArray(item.tracks) &&
    item.total === item.tracks.length &&
    item.tracks.every(track => validTrack(track, item.id))
  )
}

// 只写入独立的歌单副本，不带短期会话或原生授权。
export function savedKugouQrPlaylist(
  userId: string,
  item: CatalogPlaylist
): CatalogPlaylist {
  if (!isCompleteKugouQrPlaylist(userId, item)) throw new Error(invalidPlaylist)
  return {
    platform: 'kugou',
    id: item.id,
    title: typeof item.title === 'string' ? item.title : null,
    coverUrl: kugouQrCover(item.coverUrl),
    sourceUrl: '',
    favoriteOwnerId: item.favoriteOwnerId === userId ? userId : undefined,
    pageNum: 1,
    pageSize: item.tracks.length || 1,
    total: item.tracks.length,
    tracks: Array.from(item.tracks, savedTrack),
  }
}
