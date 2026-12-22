import type {
  CatalogPlaylist,
  MusicPlatform,
  PublicPlaylistSummary,
} from '@/api'
import {
  isCompleteKugouQrPlaylist,
  kugouQrCover,
} from '@/services/player/saved-kugou-playlists'
import { httpPost } from '@/utils/http'
import {
  acceptPlaybackGrant,
  previousPlaybackToken,
  rememberPlayback,
} from '@/services/player/playback-session'

export type QrLoginStatus = 'waiting' | 'scanned' | 'authorized' | 'expired'

export interface QrLoginProfile {
  userId: string
  displayName: string | null
  avatarUrl: string | null
}

export interface QrScanPreview {
  displayName: string
  avatarUrl?: string | null
}

export interface QrLoginSession {
  platform: MusicPlatform
  sessionId: string
  qrCodeUrl: string
  expiresAt: string
  status: 'waiting'
}

export interface QrLoginResult {
  kugouLibrary?: boolean
  playback?: PlaybackGrant
  platform: MusicPlatform
  status: QrLoginStatus
  profile?: QrLoginProfile | null
  scanPreview?: QrScanPreview | null
}

export interface PlaybackGrant {
  favorites?: boolean
  history?: boolean
  library?: boolean
  collections?: boolean
  comments?: boolean
  remembered?: boolean
  token: string
  expiresAt: string
  isVip: boolean
  vipLevel: number | null
}

export type QrLoginScopes = Pick<
  PlaybackGrant,
  'history' | 'library' | 'collections' | 'comments'
>

// 酷狗仅申请本次扫码的只读歌单权限，网易云按网关能力申请账号权限。
export async function createQrLogin(
  platform: MusicPlatform,
  signal: AbortSignal,
  scopes: QrLoginScopes = {}
) {
  const netease = platform === 'netease'
  const previous = netease ? await previousPlaybackToken() : ''
  return httpPost<QrLoginSession>(`/${platform}/auth/qr`, undefined, {
    signal,
    params: netease
      ? {
          playback: true,
          favorites: true,
          remember: rememberPlayback || undefined,
          history: scopes.history || undefined,
          library: scopes.library || undefined,
          collections: scopes.collections || undefined,
          comments: scopes.comments || undefined,
        }
      : platform === 'kugou' && scopes.library
        ? { library: true }
        : undefined,
    headers: previous ? { Authorization: `Bearer ${previous}` } : undefined,
  })
}

// 流程凭证仅放在请求体，不出现在 URL、日志、持久化存储或播放接口中。
export function checkQrLogin(
  platform: MusicPlatform,
  sessionId: string,
  signal: AbortSignal
) {
  return httpPost<QrLoginResult>(
    `/${platform}/auth/qr/status`,
    { sessionId },
    { signal }
  )
}

// 关闭弹窗或更换方式时释放服务端流程；使用独立的短超时，不复用已取消的请求。
export function cancelQrLogin(platform: MusicPlatform, sessionId: string) {
  return httpPost<void>(
    `/${platform}/auth/qr/cancel`,
    { sessionId },
    { timeout: 5_000 }
  )
}

// 只读取酷狗目录摘要。旧服务只给出 ID 时不能逐张预读曲目来猜测歌单名称。
export async function readKugouDirectory(
  sessionId: string,
  userId: string,
  signal: AbortSignal
): Promise<PublicPlaylistSummary[] | undefined> {
  const directory = await httpPost<{
    userId: string
    playlistIds: string[]
    playlists?: PublicPlaylistSummary[]
  }>('/kugou/auth/qr/playlists', { sessionId }, { signal })
  signal.throwIfAborted()
  const ids = directory.playlistIds
  if (
    directory.userId !== userId ||
    !Array.isArray(ids) ||
    ids.length > 3840 ||
    new Set(ids).size !== ids.length ||
    ids.some(
      id =>
        typeof id !== 'string' ||
        !id.startsWith(`cloudlist:${userId}:`) ||
        !/^cloudlist:\d+:[01]:[1-9]\d{0,19}$/.test(id)
    )
  )
    throw new Error('酷狗歌单目录校验失败。')
  const items = directory.playlists
  if (items === undefined) return
  if (
    !Array.isArray(items) ||
    items.length !== ids.length ||
    items.some(
      (item, i) =>
        !item ||
        item.id !== ids[i] ||
        typeof item.title !== 'string' ||
        !item.title.trim() ||
        item.trackCount === null ||
        !Number.isSafeInteger(item.trackCount) ||
        item.trackCount < 0 ||
        (item.coverUrl !== null && typeof item.coverUrl !== 'string')
    )
  )
    throw new Error('酷狗歌单目录校验失败。')
  return items.map(({ id, title, trackCount, coverUrl }) => ({
    id,
    title,
    trackCount,
    coverUrl: kugouQrCover(coverUrl),
  }))
}

// 只在用户确认导入后读取指定歌单，核对本次扫码的账号、歌单和完整曲目数。
export async function readKugouPlaylist(
  sessionId: string,
  userId: string,
  summary: PublicPlaylistSummary,
  signal: AbortSignal
): Promise<CatalogPlaylist> {
  const item = await httpPost<CatalogPlaylist>(
    '/kugou/auth/qr/playlist',
    { sessionId, playlistId: summary.id },
    { signal }
  )
  signal.throwIfAborted()
  if (
    !isCompleteKugouQrPlaylist(userId, item) ||
    item.id !== summary.id ||
    item.total !== summary.trackCount
  )
    throw new Error('酷狗歌单与目录不一致，请重新扫码后再试。')
  return item
}

export const qrLoginApi = {
  authorized: acceptPlaybackGrant,
  create: createQrLogin,
  check: checkQrLogin,
  cancel: cancelQrLogin,
}
