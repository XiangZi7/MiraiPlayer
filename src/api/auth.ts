import type { CatalogPlaylist, MusicPlatform } from '@/api'
import { isCompleteKugouQrPlaylist } from '@/services/player/saved-kugou-playlists'
import { HttpError, httpPost } from '@/utils/http'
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

export interface KugouQrSync {
  total: number
  playlists: CatalogPlaylist[]
}

// 仅在同一次授权内读取服务端确认的目录。单张失败不替换本地副本，取消则丢弃整批。
async function readKugouLibrary(
  sessionId: string,
  userId: string,
  signal: AbortSignal,
  progress: (index: number, total: number) => void
): Promise<KugouQrSync> {
  const directory = await httpPost<{ userId: string; playlistIds: string[] }>(
    '/kugou/auth/qr/playlists',
    { sessionId },
    { signal }
  )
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
  const playlists: CatalogPlaylist[] = []
  for (const [index, playlistId] of ids.entries()) {
    signal.throwIfAborted()
    progress(index + 1, ids.length)
    try {
      const item = await httpPost<CatalogPlaylist>(
        '/kugou/auth/qr/playlist',
        { sessionId, playlistId },
        { signal }
      )
      if (item.id === playlistId && isCompleteKugouQrPlaylist(userId, item))
        playlists.push(item)
    } catch (error) {
      signal.throwIfAborted()
      if (
        error instanceof HttpError &&
        [0, 401, 403, 429, 503].includes(error.status)
      )
        break
    }
  }
  return { total: ids.length, playlists }
}

export const qrLoginApi = {
  readKugouLibrary,
  authorized: acceptPlaybackGrant,
  create: createQrLogin,
  check: checkQrLogin,
  cancel: cancelQrLogin,
}
