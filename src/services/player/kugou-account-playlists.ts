import { invoke } from '@tauri-apps/api/core'
import type { CatalogPlaylist, CatalogTrack } from '@/api'
import {
  tuneWeaveAccounts,
  tuneWeaveDesktop,
  type KugouEdition,
} from '@/services/player/tuneweave-session'

interface KugouIdentity {
  uid: string
  edition: KugouEdition
}

export interface KugouPlaylistSource extends KugouIdentity {
  reference: string
}

export interface KugouAccountPlaylist {
  reference: string
  title: string
  coverUrl: string | null
  trackCount: number | null
  kind: 'created' | 'subscribed'
  systemRole?: 'favorites' | 'default'
}

interface NativePage extends KugouIdentity {
  snapshotId: string
  total: number
  nextOffset: number | null
}

export interface KugouAccountPlaylistPage extends NativePage {
  items: KugouAccountPlaylist[]
}

interface NativeTrackPage extends NativePage {
  reference: string
  tracks: CatalogTrack[]
}

const invalidPage = '酷狗账号歌单分页不完整，请从第一页重新读取。'
export const kugouPlaylistPageSize = 20

// 载入已核验的桌面账号身份，不拿公开资料或网页版扫码结果代替授权。
export function currentKugouIdentity(): KugouIdentity | undefined {
  const account = tuneWeaveAccounts.kugou
  if (tuneWeaveDesktop && account?.edition)
    return { uid: account.userId, edition: account.edition }
}

// 对账号和版本分别命名，保留本机已导入的其他版本和公开歌单。
export function kugouAccountPlaylistId(source: KugouPlaylistSource): string {
  return source.edition + ':' + source.reference
}

// 检查请求使用的 UID 和版型仍是当前桌面授权。
function assertActive(identity: KugouIdentity): void {
  const active = currentKugouIdentity()
  if (
    !active ||
    active.uid !== identity.uid ||
    active.edition !== identity.edition
  )
    throw new Error('酷狗桌面账号已切换，请重新打开歌单。')
}

// 在原生校验之外确认各页连续、快照一致，防止重连后合并两份列表。
function validatePage(
  page: NativePage,
  identity: KugouIdentity,
  offset: number,
  count: number,
  snapshotId?: string
): void {
  if (
    page.uid !== identity.uid ||
    page.edition !== identity.edition ||
    typeof page.snapshotId !== 'string' ||
    !page.snapshotId ||
    (snapshotId !== undefined && page.snapshotId !== snapshotId) ||
    !Number.isSafeInteger(page.total) ||
    page.total < offset + count ||
    page.nextOffset !== (offset + count < page.total ? offset + count : null) ||
    (count === 0 && offset < page.total)
  )
    throw new Error(invalidPage)
}

// 按 TuneWeave 目录原序读取一页自建及收藏歌单。
export async function listKugouAccountPlaylists(
  identity: KugouIdentity,
  offset: number,
  signal: AbortSignal,
  snapshotId?: string
): Promise<KugouAccountPlaylistPage> {
  assertActive(identity)
  const account = tuneWeaveAccounts.kugou
  signal.throwIfAborted()
  const page = await invoke<KugouAccountPlaylistPage>(
    'tuneweave_kugou_account_playlists',
    {
      ...identity,
      offset,
      limit: kugouPlaylistPageSize,
    }
  )
  signal.throwIfAborted()
  if (tuneWeaveAccounts.kugou !== account)
    throw new Error('酷狗桌面账号已切换，请重新打开歌单。')
  validatePage(page, identity, offset, page.items.length, snapshotId)
  return page
}

// 逐页核对账号、歌单引用、总量和快照，只向调用方提交读取完成的全部曲目。
export async function readKugouAccountPlaylist(
  source: KugouPlaylistSource,
  signal: AbortSignal
): Promise<CatalogTrack[]> {
  assertActive(source)
  const account = tuneWeaveAccounts.kugou
  const tracks: CatalogTrack[] = []
  let snapshotId: string | undefined
  let total: number | undefined
  let offset = 0
  do {
    signal.throwIfAborted()
    const page: NativeTrackPage = await invoke(
      'tuneweave_kugou_account_playlist_tracks',
      {
        ...source,
        offset,
        limit: 60,
        snapshotId,
      }
    )
    signal.throwIfAborted()
    if (tuneWeaveAccounts.kugou !== account)
      throw new Error('酷狗桌面账号已切换，请重新打开歌单。')
    validatePage(page, source, offset, page.tracks.length, snapshotId)
    if (
      page.reference !== source.reference ||
      (total !== undefined && page.total !== total) ||
      page.tracks.some(track => track.platform !== 'kugou')
    )
      throw new Error(invalidPage)
    tracks.push(...page.tracks)
    total = page.total
    snapshotId = page.snapshotId
    if (page.nextOffset === null) break
    offset = page.nextOffset
  } while (offset < 38_400)
  if (tracks.length !== total) throw new Error(invalidPage)
  return tracks
}

// 私人歌单保存可重取的原生引用和完整曲目副本，来源信息中没有登录凭据或签名音源。
export async function importKugouAccountPlaylist(
  identity: KugouIdentity,
  item: KugouAccountPlaylist,
  signal: AbortSignal
): Promise<CatalogPlaylist & { accountSource: KugouPlaylistSource }> {
  const accountSource = { ...identity, reference: item.reference }
  const tracks = await readKugouAccountPlaylist(accountSource, signal)
  return {
    platform: 'kugou',
    id: kugouAccountPlaylistId(accountSource),
    title: item.title,
    coverUrl: item.coverUrl,
    sourceUrl: '',
    pageNum: 1,
    pageSize: tracks.length || 1,
    total: tracks.length,
    tracks,
    accountSource,
    favoriteOwnerId: item.systemRole === 'favorites' ? identity.uid : undefined,
  }
}
