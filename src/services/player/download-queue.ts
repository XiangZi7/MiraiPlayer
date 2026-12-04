import { computed, reactive, shallowRef } from 'vue'
import {
  cancelCatalogDownload,
  downloadCatalogTrack,
  type DownloadedTrack,
  type DownloadProgress,
} from '@/services/storage'
import { catalogPlaybackKey } from '@/services/player/preferences'
import type { SourceTrack } from '@/types/prototype'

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
  /** 队列或原生操作的真实阶段。 */
  phase: DownloadPhase
  /** 收到启动进度后，原生下载已经注册并可取消。 */
  ready: boolean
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
  const waiting = computed(
    () => state.tasks.filter(task => task.phase === 'queued').length
  )
  let current: RunningDownload | undefined

  // 只有当前任务的进度回调可以更新 UI，完成后的旧消息不影响其他行。
  function update(item: DownloadTask, progress: DownloadProgress): void {
    if (
      !Number.isSafeInteger(progress.receivedBytes) ||
      progress.receivedBytes < item.received
    )
      return
    item.ready = true
    item.received = progress.receivedBytes
    const total = progress.totalBytes
    item.total =
      total !== null &&
      Number.isSafeInteger(total) &&
      total >= item.received &&
      total > 0
        ? total
        : null
  }

  // 只在前一个原生任务完整结束后启动下一首，取消已被拒绝时保留实际完成结果。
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
      lastSaved.value = result
      state.tasks = state.tasks.filter(task => task.id !== item.id)
    } catch (error) {
      const cancelled = await run.cancelling
      item.phase = cancelled ? 'cancelled' : 'failed'
      if (!cancelled)
        item.error = error instanceof Error ? error.message : String(error)
    } finally {
      current = undefined
      void runNext()
    }
  }

  // 保存点击当时的来源和音质，阻止重复提交仍在执行的同一曲目。
  function enqueue(track: SourceTrack, quality?: string): void {
    const catalog = track.catalog
    if (!catalog) return
    const resource = catalogPlaybackKey(catalog) + ':' + (quality ?? 'auto')
    if (
      state.tasks.some(
        task =>
          task.resource === resource &&
          task.phase !== 'cancelled' &&
          task.phase !== 'failed'
      )
    )
      return
    const existing = state.tasks.find(task => task.resource === resource)
    if (existing) {
      retry(existing)
      return
    }
    state.tasks.push({
      id: crypto.randomUUID(),
      resource,
      track: { ...track, catalog: { ...catalog } },
      quality,
      phase: 'queued',
      ready: false,
      received: 0,
      total: null,
      error: '',
    })
    void runNext()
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

  // 从头重试已结束的任务，取消或读失败的部分不会作为断点续用。
  function retry(item: DownloadTask): void {
    if (item.phase !== 'cancelled' && item.phase !== 'failed') return
    if (
      state.tasks.some(
        task =>
          task.id !== item.id &&
          task.resource === item.resource &&
          task.phase !== 'cancelled' &&
          task.phase !== 'failed'
      )
    )
      return
    item.phase = 'queued'
    item.error = ''
    item.received = 0
    item.total = null
    void runNext()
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
    waiting,
    enqueue,
    cancelTask,
    retry,
    togglePause,
    dismiss,
  }
}

export const downloadQueue = createDownloadQueue()
