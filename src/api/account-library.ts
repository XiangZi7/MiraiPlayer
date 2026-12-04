import type { CatalogTrack } from '@/api'
import {
  playbackAccount,
  playbackBearer,
} from '@/services/player/playback-session'
import { httpGet, httpPost } from '@/utils/http'

export interface AccountLibraryCapability {
  platform: 'netease'
  playlistRead: boolean
  playlistCreate: boolean
  playlistRename: boolean
  playlistTrackAdd: boolean
  playlistTrackRemove: boolean
  playlistTrackReorder?: boolean
}

export interface AccountPlaylist {
  id: string
  title: string
  coverUrl: string | null
  trackCount: number | null
  owned: boolean
  editable: boolean
  visibility: 'private' | 'public' | 'unknown'
}

export interface AccountPlaylistDetail {
  playlist: AccountPlaylist
  pageNum: number
  pageSize: number
  total: number | null
  hasMore: boolean
  orderRevision?: string
  trackIds: string[]
  tracks: CatalogTrack[]
}

interface AccountPlaylistPage {
  pageNum: number
  hasMore: boolean
  playlists: AccountPlaylist[]
}

export type AccountPlaylistChange =
  | { title: string; visibility: 'private' }
  | { id: string; title: string }
  | { id: string; action: 'add' | 'remove'; trackIds: string[] }
  | { id: string; from: number; to: number; revision: string; total: number }

const endpoint = '/netease/auth/library/playlists'

// 独立读取服务端发布的账号歌单能力，兼容尚未接入的服务。
export function getAccountLibraryCapabilities(signal: AbortSignal) {
  return httpGet<AccountLibraryCapability[]>('/platforms/account-library', {
    signal,
  })
}

// 每次读写核对本次界面的账号与授权，令牌只进入请求头。
function requestHeaders(userId: string) {
  const account = playbackAccount.value
  const token = playbackBearer()
  if (!token || account?.userId !== userId || !account.library)
    throw new Error('需要网易云账号歌单授权。')
  return { Authorization: `Bearer ${token}` }
}

// 读取同一账号的一页歌单，包含已收藏和自己创建的目录。
export async function listAccountPlaylists(
  userId: string,
  pageNum: number,
  signal: AbortSignal
) {
  return httpGet<AccountPlaylistPage>(endpoint, {
    signal,
    headers: requestHeaders(userId),
    params: { pageNum },
  })
}

// 读取选中歌单的真实曲目成员和当前页，允许关闭时取消。
export async function readAccountPlaylist(
  userId: string,
  id: string,
  pageNum: number,
  signal: AbortSignal,
  pageSize?: number
) {
  return httpGet<AccountPlaylistDetail>(
    `${endpoint}/${encodeURIComponent(id)}`,
    {
      signal,
      headers: requestHeaders(userId),
      params: { pageNum, pageSize },
    }
  )
}

// 逐页核对同一个完整版本，只在读到所有位置后提交单首歌曲的移动。
async function orderTrackIds(
  userId: string,
  change: Extract<AccountPlaylistChange, { from: number }>,
  signal: AbortSignal
) {
  const tracks: string[] = []
  const pageSize = 100
  const pageCount = Math.ceil(change.total / pageSize)
  for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
    const page = await readAccountPlaylist(
      userId,
      change.id,
      pageNum,
      signal,
      pageSize
    )
    if (
      page.orderRevision !== change.revision ||
      page.total !== change.total ||
      page.playlist.id !== change.id ||
      !page.playlist.editable ||
      !page.playlist.owned ||
      page.pageNum !== pageNum ||
      page.pageSize !== pageSize ||
      page.trackIds.length !== Math.min(pageSize, change.total - tracks.length)
    )
      throw new Error('歌单顺序已变化，正在刷新，请重新核对移动位置。')
    tracks.push(...page.trackIds)
  }
  const [track] = tracks.splice(change.from - 1, 1)
  if (!track) throw new Error('源位置已失效，正在刷新歌单。')
  tracks.splice(change.to - 1, 0, track)
  return tracks
}

// 提交一次明确确认的写操作，后端根据实际读回结果确认是否生效。
export async function changeAccountPlaylist(
  userId: string,
  change: AccountPlaylistChange,
  signal: AbortSignal
) {
  const config = { signal, headers: requestHeaders(userId) }
  if (!('id' in change))
    return httpPost<{ playlist: AccountPlaylist; changed: boolean }>(
      endpoint,
      change,
      config
    )
  const item = `${endpoint}/${encodeURIComponent(change.id)}`
  if ('from' in change) {
    const trackIds = await orderTrackIds(userId, change, signal)
    return httpPost<{ playlist: AccountPlaylist; changed: boolean }>(
      `${item}/tracks/order`,
      { trackIds, orderRevision: change.revision },
      { signal, headers: requestHeaders(userId) }
    )
  }
  return 'action' in change
    ? httpPost<{ playlist: AccountPlaylist; changed: boolean }>(
        `${item}/tracks`,
        { action: change.action, trackIds: change.trackIds },
        config
      )
    : httpPost<{ playlist: AccountPlaylist; changed: boolean }>(
        `${item}/rename`,
        { title: change.title },
        config
      )
}
