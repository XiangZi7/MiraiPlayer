import {
  playbackAccount,
  playbackBearer,
} from '@/services/player/playback-session'
import { HttpError, httpGet, httpPost } from '@/utils/http'

export type AccountCollectionKind = 'albums' | 'artists'

export interface AccountCollectionsCapability {
  platform: 'netease'
  albumRead: boolean
  albumWrite: boolean
  artistRead: boolean
  artistWrite: boolean
}

export interface AccountCollectionItem {
  id: string
  title: string
  coverUrl: string | null
}

export interface AccountCollectionsPage {
  platform: 'netease'
  kind: AccountCollectionKind
  pageNum: number
  pageSize: number
  hasMore: boolean
  items: AccountCollectionItem[]
}

export interface AccountCollectionSubscription {
  id: string
  subscribed: boolean
}

export interface AccountCollectionChange extends AccountCollectionSubscription {
  changed: boolean
}

// 单独读取当前网关确实公布的账号收藏能力。
export function getAccountCollectionsCapabilities(signal: AbortSignal) {
  return httpGet<AccountCollectionsCapability[]>(
    '/platforms/account-collections',
    { signal }
  )
}

// 读取或更改收藏时只发送当前账号的设备凭证，不附带用户 ID。
function accountRequest(userId: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const token = playbackBearer()
  if (
    !token ||
    !playbackAccount.value?.collections ||
    playbackAccount.value.userId !== userId
  )
    throw new HttpError('需要重新授权网易云收藏与关注。', 401)
  return { signal, headers: { Authorization: `Bearer ${token}` } }
}

// 分页读取当前账号在线收藏或关注的目录。
export async function getAccountCollections(
  userId: string,
  kind: AccountCollectionKind,
  pageNum: number,
  pageSize: number,
  signal: AbortSignal
) {
  return httpGet<AccountCollectionsPage>(`/netease/auth/collections/${kind}`, {
    ...accountRequest(userId, signal),
    params: { pageNum, pageSize },
  })
}

// 查询当前账号对指定资源的实际订阅状态。
export async function getAccountCollectionSubscription(
  userId: string,
  kind: AccountCollectionKind,
  id: string,
  signal: AbortSignal
) {
  return httpGet<AccountCollectionSubscription>(
    `/netease/auth/collections/${kind}/${encodeURIComponent(id)}/subscription`,
    accountRequest(userId, signal)
  )
}

// 提交一次明确的收藏或关注目标，等后端回读确认后再更新界面。
export async function setAccountCollectionSubscription(
  userId: string,
  kind: AccountCollectionKind,
  id: string,
  subscribed: boolean,
  signal: AbortSignal
) {
  return httpPost<AccountCollectionChange>(
    `/netease/auth/collections/${kind}/${encodeURIComponent(id)}/subscription`,
    { subscribed },
    accountRequest(userId, signal)
  )
}
