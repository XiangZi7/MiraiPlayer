import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { watch } from 'vue'
import type { MusicPlatform } from '@/api'
import type { SourceTrack } from '@/types/prototype'
import { isLinkedMusicPlatform } from '@/constants/music'
import { coverThumbnail } from '@/services/player/cover-thumbnail'
import { downloadAccess } from '@/services/player/download-access'
import {
  playbackBearer,
  restorePlaybackGrant,
} from '@/services/player/playback-session'
import { apiBaseUrl } from '@/utils/http'

export type StorageDirectoryKind = 'cache' | 'download'

export interface StorageConfig {
  cacheDirectory: string
  downloadDirectory: string
}

export interface StorageInfo extends StorageConfig {
  supported: true
  audioCacheDirectory: string
  cacheBytes: number
  cacheFiles: number
  downloadBytes: number
  downloadCount: number
}

export interface DownloadedTrack {
  key: string
  platform: MusicPlatform
  id: string
  title: string
  artist: string
  album: string
  /** 本地保存的封面缩略图，旧记录和没有封面的歌曲可以为空。 */
  coverUrl?: string | null
  fileName: string
  path: string
  bytes: number
  downloadedAt: number
  status: 'full' | 'preview' | 'unknown'
  quality: string | null
}

export interface CacheClearResult {
  removedFiles: number
  removedBytes: number
}

export interface DownloadProgress {
  receivedBytes: number
  totalBytes: number | null
  /** 仅原生端重试初始请求时携带，正常进度可省略。 */
  retryAttempt?: 1 | 2 | null
}

// 浏览器预览不具备原生文件系统，调用方可据此禁用目录与下载入口。
export function isNativeStorageSupported(): boolean {
  return isTauri()
}

// 原生操作统一转换可读错误；通知仍由页面负责，避免重复反馈。
async function storageCommand<T>(
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (!isTauri())
    throw new Error('浏览器预览不支持原生目录与歌曲下载，请使用桌面版本。')
  try {
    return await invoke<T>(command, args)
  } catch (error) {
    throw error instanceof Error
      ? error
      : new Error(typeof error === 'string' ? error : '原生存储操作失败。')
  }
}

// 读取持久目录配置及本应用音频缓存、已登记下载的实际统计。
export function getStorageInfo(): Promise<StorageInfo> {
  return storageCommand('get_storage_info')
}

// 只更新提供的目录字段；旧缓存、歌单、账户和已有下载不会迁移或删除。
export function updateStorageConfig(
  config: Partial<StorageConfig>
): Promise<StorageInfo> {
  return storageCommand('update_storage_config', { config })
}

// 打开系统文件夹选择器，取消返回 null；选择后由调用方明确提交配置。
export function chooseStorageDirectory(
  kind: StorageDirectoryKind
): Promise<string | null> {
  return storageCommand('choose_storage_directory', { kind })
}

// 使用系统文件管理器打开实际目录，不拼接 shell 命令。
export function openStorageDirectory(
  kind: StorageDirectoryKind
): Promise<void> {
  return storageCommand('open_storage_directory', { kind })
}

// 仅清理固定自有子目录中的已识别缓存文件，不递归删除选择的目录。
export function clearAudioCache(): Promise<CacheClearResult> {
  return storageCommand('clear_audio_cache')
}

// 只列出元数据与实际文件均通过校验的下载，不把缺失文件当作完成。
export function listDownloads(): Promise<DownloadedTrack[]> {
  return storageCommand('list_downloads')
}

// 只为原生层能核对的下载记录保存本地缩略图，不修改已保存的音乐。
export function cacheDownloadCover(
  key: string,
  coverUrl: string
): Promise<string | null> {
  return storageCommand('cache_download_cover', {
    key,
    coverUrl: coverThumbnail(coverUrl, 640),
  })
}

export interface DownloadQuality {
  quality: string
  sizeBytes?: number | null
  bitrateKbps?: number | null
}

// 查档和正式下载各自读取当次会话，确认弹窗和队列不持有登录凭据。
async function downloadIdentity(track: SourceTrack) {
  if (!downloadAccess.allowed) throw new Error('此设备尚未获得下载授权。')
  const { catalog } = track
  if (!catalog || !isLinkedMusicPlatform(catalog.platform))
    throw new Error('此曲目没有可下载的音源。')
  let token = ''
  if (catalog.platform === 'netease') {
    // 恢复期间若设备被锁定，即使随后重新解锁也不启动已被清空的旧任务。
    let revoked = false
    const stop = watch(
      () => downloadAccess.allowed,
      () => {
        revoked = true
      },
      { flush: 'sync', once: true }
    )
    try {
      await restorePlaybackGrant()
    } finally {
      stop()
    }
    if (revoked) throw new Error('此设备尚未获得下载授权。')
    token = playbackBearer()
  }
  return {
    platform: catalog.platform,
    id: catalog.id,
    ...(token ? { playback: { server: apiBaseUrl, token } } : {}),
  }
}

// 仅旧服务没有查档路由时返回 null。权限错误与空列表均保留真实结果。
export async function downloadCatalogQualities(
  track: SourceTrack
): Promise<DownloadQuality[] | null> {
  const result = await storageCommand<{ qualities: DownloadQuality[] } | null>(
    'download_catalog_qualities',
    { input: await downloadIdentity(track) }
  )
  return result?.qualities ?? null
}

// 任务实际启动后才申请音频，保留用户确认时的曲目和所选音质。
export async function downloadCatalogTrack(
  track: SourceTrack,
  options: {
    quality?: string
    taskId?: string
    onProgress?: (progress: DownloadProgress) => void
  } = {}
): Promise<DownloadedTrack> {
  const identity = await downloadIdentity(track)
  return storageCommand('download_catalog_track', {
    taskId: options.taskId,
    onProgress: options.onProgress
      ? new Channel(options.onProgress)
      : undefined,
    input: {
      ...identity,
      title: track.title,
      artist: track.artist === '未知歌手' ? '' : track.artist,
      album:
        track.album && track.album !== '—'
          ? track.album
          : (track.catalog?.albumRef?.name ?? ''),
      // 仅传平台封面，原生层按平台核验来源，记录中只保留离线缩略图。
      coverUrl: /^https?:\/\//i.test(track.cover)
        ? coverThumbnail(track.cover, 640)
        : null,
      quality: options.quality ?? null,
    },
  })
}

// 取消指定下载的未提交部分，原生端返回是否仍可取消。
export function cancelCatalogDownload(taskId: string): Promise<boolean> {
  return storageCommand('cancel_catalog_download', { taskId })
}
