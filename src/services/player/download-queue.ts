import { computed, reactive, shallowRef } from 'vue'
import {
  cancelCatalogDownload,
  downloadCatalogTrack,
  type DownloadedTrack,
  type DownloadProgress,
} from '@/services/storage'
import { catalogPlaybackKey } from '@/services/player/preferences'
import {
  isLinkedMusicPlatform,
  neteaseDownloadQualities,
  normalizeDownloadQuality,
} from '@/constants/music'
import { downloadAccess } from '@/services/player/download-access'
import type { CatalogSource, SourceTrack } from '@/types/prototype'

type DownloadPhase =
  'queued' | 'running' | 'cancelling' | 'failed' | 'cancelled'
interface DownloadTask {
  /** 本会话列表使用的标识，重试仍保留同一行。 */
  id: string
  /** 曲目与档位标识，待处理的相同请求只进队一次。 */
  resource: string
  /** 点击下载时的曲目信息，切歌不会改动原任务。 */
  track: SourceTrack
  /** 当次选择的请求音质。 */
  quality?: string
  /** 失败行暂选的重试音质，只在点击重新下载后应用一次。 */
  retryQuality?: string
  /** 本次选歌时实际查到的档位，用于筛选失败行中的重试选项。 */
  choices?: string[]
  /** 队列或原生操作的真实阶段。 */
  phase: DownloadPhase
  /** 收到启动进度后，原生下载已经注册并可取消。 */
  ready: boolean
  /** 原生端当前的超时重试次数，开始接收音频后恢复为普通进度。 */
  retryAttempt: 1 | 2 | null
  /** 原生端已接收和写入的字节数。 */
  received: number
  /** 只有原生端能确认总量时才显示百分比。 */
  total: number | null
  /** 下载失败或无法执行操作时的状态说明。 */
  error: string
}

interface RunningDownload {
  item: DownloadTask
  taskId: string
  cancelling?: Promise<boolean>
}

// 只接受已授权设备上有真实编号、资料可用的在线歌曲。
export function canDownloadTrack(track?: SourceTrack): boolean {
  return Boolean(
    downloadAccess.allowed &&
    track?.catalog?.id &&
    !track.catalog.metadataUnavailable &&
    !track.catalog.metadataOnly &&
    isLinkedMusicPlatform(track.catalog.platform)
  )
}

// 歌曲菜单与下载页共用当前已应用的音质偏好，其他平台沿用默认音质。
export function requestedDownloadQuality(
  track: SourceTrack | undefined,
  preference: string
): string | undefined {
  return track?.catalog?.platform === 'netease'
    ? normalizeDownloadQuality(preference)
    : undefined
}

// 所有入口和改档重试共用相同的曲目与音质标识。
function downloadResource(catalog: CatalogSource, quality?: string): string {
  return catalogPlaybackKey(catalog) + ':' + (quality ?? 'auto')
}

// 所有下载页面共用串行任务，切换路由不会丢弃正在写入的文件。
export function createDownloadQueue(
  download = downloadCatalogTrack,
  cancel = cancelCatalogDownload
) {
  const state = reactive({
    // 等待、正在执行以及可重试的任务，成功后交给真实下载记录列表。
    tasks: [] as DownloadTask[],
    // 暂停接续时允许已经开始的任务安全完成。
    paused: false,
  })
  const lastSaved = shallowRef<DownloadedTrack>()
  // 全窗口只保留最后一次选歌，取消或收回权限时立即丢弃。
  const choice = shallowRef<{
    track: SourceTrack
    preferred?: string
    onQueued?: () => void
  }>()
  // 以本次任务标识区分重复失败，供下载页之外的菜单显示反馈。
  const lastFailure = shallowRef<{ taskId: string; message: string }>()
  const waiting = computed(
    () => state.tasks.filter(task => task.phase === 'queued').length
  )
  // 入口、选档面板与失败行共用活动任务索引，结束的任务不再占用任何档位。
  const activeDownloads = computed(() => {
    const resources = new Set<string>()
    const choices = new Map<string, string[]>()
    for (const task of state.tasks) {
      if (task.phase === 'cancelled' || task.phase === 'failed') continue
      resources.add(task.resource)
      if (task.choices?.length && task.track.catalog)
        choices.set(catalogPlaybackKey(task.track.catalog), task.choices)
    }
    return { resources, choices }
  })
  let current: RunningDownload | undefined

  // 初始请求重试时保持任务可取消，普通进度到达后立即移除重试提示。
  function update(item: DownloadTask, progress: DownloadProgress): void {
    if (
      !Number.isSafeInteger(progress.receivedBytes) ||
      progress.receivedBytes < item.received
    )
      return
    item.ready = true
    item.received = progress.receivedBytes
    item.retryAttempt =
      item.received === 0 &&
      (progress.retryAttempt === 1 || progress.retryAttempt === 2)
        ? progress.retryAttempt
        : null
    const total = progress.totalBytes
    item.total =
      total !== null &&
      Number.isSafeInteger(total) &&
      total >= item.received &&
      total > 0
        ? total
        : null
  }

  // 由原生端在同一任务内处理超时重试，完整结束后才清除状态并启动下一首。
  async function runNext(): Promise<void> {
    if (current || state.paused) return
    const item = state.tasks.find(task => task.phase === 'queued')
    if (!item) return
    const run: RunningDownload = { item, taskId: crypto.randomUUID() }
    current = run
    item.phase = 'running'
    item.ready = false
    item.error = ''
    item.received = 0
    item.total = null
    try {
      const result = await download(item.track, {
        quality: item.quality,
        taskId: run.taskId,
        onProgress: progress => {
          if (current === run) update(item, progress)
        },
      })
      if (state.tasks.includes(item)) lastSaved.value = result
      state.tasks = state.tasks.filter(task => task.id !== item.id)
    } catch (error) {
      const cancelled = await run.cancelling
      item.phase = cancelled ? 'cancelled' : 'failed'
      if (!cancelled) {
        item.error = error instanceof Error ? error.message : String(error)
        if (state.tasks.includes(item))
          lastFailure.value = { taskId: run.taskId, message: item.error }
      }
    } finally {
      item.retryAttempt = null
      current = undefined
      void runNext()
    }
  }

  // 选档面板和手动重试只检查目标档位，允许同一首歌选择其他音质。
  function contains(track?: SourceTrack, quality?: string): boolean {
    const catalog = track?.catalog
    if (!catalog) return false
    return activeDownloads.value.resources.has(
      downloadResource(catalog, quality)
    )
  }

  // 只有本曲已知档位全部在队列里才禁用入口，未查过档位时沿用单档判断。
  function allQueued(track?: SourceTrack, preference?: string): boolean {
    const catalog = track?.catalog
    if (!catalog) return false
    const levels = activeDownloads.value.choices.get(
      catalogPlaybackKey(catalog)
    )
    return levels
      ? levels.every(quality => contains(track, quality))
      : contains(track, preference)
  }

  // 打开选择器时冻结当前曲目信息，查询音质不会创建下载任务。
  function choose(
    track: SourceTrack,
    preferred?: string,
    onQueued?: () => void
  ): void {
    if (!canDownloadTrack(track) || !track.catalog) return
    choice.value = {
      track: { ...track, catalog: { ...track.catalog } },
      preferred,
      onQueued,
    }
  }

  // 入队时复核来源与权限，只有展示资料的记录不能经批量入口加入下载。
  function enqueue(
    track: SourceTrack,
    quality?: string,
    choices?: string[]
  ): boolean {
    const catalog = track.catalog
    if (!catalog || !canDownloadTrack(track) || contains(track, quality))
      return false
    const resource = downloadResource(catalog, quality)
    const existing = state.tasks.find(task => task.resource === resource)
    if (existing) {
      existing.track = { ...track, catalog: { ...catalog } }
      existing.choices = choices
      return retry(existing)
    }
    state.tasks.push({
      id: crypto.randomUUID(),
      resource,
      track: { ...track, catalog: { ...catalog } },
      quality,
      choices,
      phase: 'queued',
      ready: false,
      retryAttempt: null,
      received: 0,
      total: null,
      error: '',
    })
    void runNext()
    return true
  }

  // 权限收回后丢弃等待项并停止当前请求，重新解锁也不自动接续旧任务。
  function reset(): void {
    choice.value = undefined
    const active = current?.item
    state.tasks = []
    state.paused = false
    lastSaved.value = undefined
    lastFailure.value = undefined
    if (active) void cancelTask(active)
  }

  // 取消等待中的任务无需访问上游，活动任务只有原生确认后才显示已取消。
  async function cancelTask(item: DownloadTask): Promise<void> {
    if (item.phase === 'queued') {
      item.phase = 'cancelled'
      return
    }
    const run = current
    if (!run || run.item !== item || item.phase !== 'running' || !item.ready)
      return
    item.phase = 'cancelling'
    run.cancelling = cancel(run.taskId).catch(error => {
      item.error = error instanceof Error ? error.message : String(error)
      return false
    })
    if (
      !(await run.cancelling) &&
      current === run &&
      item.phase === 'cancelling'
    )
      item.phase = 'running'
  }

  // 仅在用户确认后改档，先核对新档位和排队状态，再从头走原生下载授权流程。
  function retry(item: DownloadTask, quality = item.quality): boolean {
    const catalog = item.track.catalog
    if (
      !catalog ||
      !canDownloadTrack(item.track) ||
      !state.tasks.includes(item) ||
      (item.choices?.length && quality && !item.choices.includes(quality)) ||
      (item.phase !== 'cancelled' && item.phase !== 'failed') ||
      contains(item.track, quality)
    )
      return false
    if (quality !== item.quality) {
      if (
        item.phase !== 'failed' ||
        catalog.platform !== 'netease' ||
        !neteaseDownloadQualities.some(option => option.value === quality)
      )
        return false
      const resource = downloadResource(catalog, quality)
      // 目标档位若也曾失败或取消，合并到用户正在操作的行。
      state.tasks = state.tasks.filter(task => task.resource !== resource)
      item.resource = resource
      item.quality = quality
    }
    item.retryQuality = undefined
    item.phase = 'queued'
    item.error = ''
    item.ready = false
    item.received = 0
    item.total = null
    void runNext()
    return true
  }

  // 已开始的任务可单独取消，暂停队列只阻止下一项自动启动。
  function togglePause(): void {
    state.paused = !state.paused
    if (!state.paused) void runNext()
  }

  // 清除列表中的已结束任务，不访问文件系统。
  function dismiss(item: DownloadTask): void {
    if (item.phase === 'cancelled' || item.phase === 'failed')
      state.tasks = state.tasks.filter(task => task.id !== item.id)
  }

  return {
    state,
    lastSaved,
    lastFailure,
    waiting,
    choice,
    choose,
    contains,
    allQueued,
    enqueue,
    reset,
    cancelTask,
    retry,
    togglePause,
    dismiss,
  }
}

export const downloadQueue = createDownloadQueue()
