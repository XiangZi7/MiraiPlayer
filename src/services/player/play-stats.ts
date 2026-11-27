import type { SourceTrack } from '@/types/prototype'
import { preferenceTrackKey } from '@/services/player/preferences'
import { playbackBearer } from '@/services/player/playback-session'
import { httpGet, httpPost } from '@/utils/http'

const statsKey = 'miraiMusic.playStats.v1'

export interface PlayStats {
  /** 每首歌的真实播放次数，按稳定曲目标识计。 */
  counts: Record<string, number>
  /** 每天真实聆听的秒数，键为本地日期 YYYY-MM-DD。 */
  days: Record<string, number>
  /** 统计开始积累的本地日期，启用前为空串。 */
  since: string
}

// 本地日期键：按用户本地日历分桶，不用 UTC，避免深夜聆听记错天。
export function localDayKey(date = new Date()): string {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-')
}

// 读取真实播放统计，损坏或旧数据一律回退空统计，不伪造历史。
export function readPlayStats(): PlayStats {
  const empty: PlayStats = { counts: {}, days: {}, since: '' }
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(statsKey) || 'null')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return empty
    const row = saved as Record<string, unknown>
    const counts: Record<string, number> = {}
    const days: Record<string, number> = {}
    if (row.counts && typeof row.counts === 'object' && !Array.isArray(row.counts)) {
      for (const [key, value] of Object.entries(row.counts as Record<string, unknown>)) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) counts[key] = Math.floor(value)
      }
    }
    if (row.days && typeof row.days === 'object' && !Array.isArray(row.days)) {
      for (const [key, value] of Object.entries(row.days as Record<string, unknown>)) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(key) && typeof value === 'number' && Number.isFinite(value) && value > 0) {
          days[key] = Math.floor(value)
        }
      }
    }
    return {
      counts,
      days,
      since: typeof row.since === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.since) ? row.since : '',
    }
  } catch {
    return empty
  }
}

// 保存播放统计，写入失败静默忽略，不影响播放。
function writePlayStats(stats: PlayStats): void {
  try {
    localStorage.setItem(statsKey, JSON.stringify(stats))
  } catch {
    /* 本机存储不可用时不记录，不打断播放。 */
  }
}

// 记录一次真实播放开始：同一首歌每次被切到并开始播放计一次。
export function recordPlayStart(track: SourceTrack): void {
  const stats = readPlayStats()
  if (!stats.since) stats.since = localDayKey()
  const key = preferenceTrackKey(track)
  stats.counts[key] = (stats.counts[key] || 0) + 1
  writePlayStats(stats)
  scheduleStatsSync()
}

// 累加一段真实聆听时长：只在音频实际播放时由布局层按固定间隔调用。
export function recordListeningSeconds(seconds: number): void {
  if (!Number.isFinite(seconds) || seconds <= 0) return
  const stats = readPlayStats()
  if (!stats.since) stats.since = localDayKey()
  const day = localDayKey()
  stats.days[day] = (stats.days[day] || 0) + Math.floor(seconds)
  writePlayStats(stats)
  scheduleStatsSync()
}

/* ===== 服务端同步：统计以服务端为跨设备主存，本机 localStorage 是离线缓存 =====
   身份用现有的网易云播放授权 Bearer；未登录或服务不可达时静默跳过，本地照常积累。
   合并规则为逐项取大：计数与时长只增不减，多台设备各自的快照取并集最大值即正确。 */

interface StatsSnapshot {
  counts: Record<string, number>
  days: Record<string, number>
}

// 把一份远端快照逐项取大合并进本地统计，返回合并后的结果。
function mergeSnapshot(local: PlayStats, remote: StatsSnapshot): PlayStats {
  const merged: PlayStats = { counts: { ...local.counts }, days: { ...local.days }, since: local.since }
  for (const [key, value] of Object.entries(remote.counts || {})) {
    if (typeof value === 'number' && value > 0) merged.counts[key] = Math.max(merged.counts[key] || 0, Math.floor(value))
  }
  for (const [key, value] of Object.entries(remote.days || {})) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(key) && typeof value === 'number' && value > 0) {
      merged.days[key] = Math.max(merged.days[key] || 0, Math.floor(value))
    }
  }
  if (!merged.since) {
    const days = Object.keys(merged.days).sort()
    if (days.length) merged.since = days[0]!
  }
  return merged
}

let syncing = false
let syncTimer: ReturnType<typeof setTimeout> | undefined

// 与服务端对账一次：先拉远端合并进本地，再把本地快照推上去存档，换电脑时反向恢复。
export async function syncPlayStats(): Promise<void> {
  const token = playbackBearer()
  if (!token || syncing) return
  syncing = true
  try {
    const config = { headers: { Authorization: `Bearer ${token}` } }
    const remote = await httpGet<StatsSnapshot>('/netease/stats', config)
    const merged = mergeSnapshot(readPlayStats(), remote)
    writePlayStats(merged)
    const saved = await httpPost<StatsSnapshot>('/netease/stats/sync', { counts: merged.counts, days: merged.days }, config)
    writePlayStats(mergeSnapshot(readPlayStats(), saved))
  } catch {
    /* 离线或未部署统计接口时保持本地积累，下次再对账。 */
  } finally {
    syncing = false
  }
}

// 记录变化后防抖触发同步：连续播放时合并成一次对账，不逐首打扰服务端。
export function scheduleStatsSync(): void {
  if (syncTimer) clearTimeout(syncTimer)
  syncTimer = setTimeout(() => {
    syncTimer = undefined
    void syncPlayStats()
  }, 8000)
}
