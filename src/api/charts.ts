import type { CatalogTrack, MusicPlatform } from '@/api'
import { HttpError, httpGet } from '@/utils/http'

export interface ChartSummary {
  id: string
  title: string
  coverUrl: string | null
  description: string | null
  updateLabel: string | null
  trackCount: number | null
}

interface ChartTrack {
  rank: number
  track: CatalogTrack
}

export interface ChartTrackPage {
  platform: MusicPlatform
  chart: ChartSummary
  pageNum: number
  pageSize: number
  total: number | null
  hasMore: boolean
  tracks: ChartTrack[]
  periodId?: string | null
}

export interface ChartPeriod {
  id: string
  label: string
  isCurrent: boolean
}

const chartIdPattern = /^[1-9]\d{0,19}$/
const periodIdPattern = /^[A-Za-z0-9_-]{1,64}$/

// 旧音乐网关可能尚未部署榜单接口，独立识别这一情况以保留其他公开目录。
export function chartRouteUnavailable(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    (error.status === 501 ||
      error.name === 'route_not_found' ||
      error.name === 'chart_unsupported')
  )
}

// 核对榜单身份与标题，避免用不完整响应打开其他公开资源。
function validChart(chart: ChartSummary): boolean {
  return (
    !!chart &&
    typeof chart.title === 'string' &&
    !!chart.title.trim() &&
    typeof chart.id === 'string' &&
    chartIdPattern.test(chart.id)
  )
}

// 按平台原始顺序读取榜单目录，无可用接口时返回明确的兼容状态。
export async function getCharts(
  platform: MusicPlatform,
  signal: AbortSignal
): Promise<ChartSummary[] | null> {
  try {
    const result = await httpGet<{
      platform: MusicPlatform
      charts: ChartSummary[]
    }>(`/${platform}/charts`, { signal })
    if (
      result?.platform !== platform ||
      !Array.isArray(result.charts) ||
      result.charts.some(chart => !validChart(chart)) ||
      new Set(result.charts.map(chart => chart.id)).size !==
        result.charts.length
    )
      throw new Error('音乐服务返回的榜单目录不一致。')
    return result.charts
  } catch (error) {
    if (
      chartRouteUnavailable(error) ||
      (error instanceof HttpError && error.status === 404)
    )
      return null
    throw error
  }
}

// 读取同平台同一榜单的实排名次，翻页时附上已经确认的期号。
export async function getChartTracks(
  platform: MusicPlatform,
  id: string,
  pageNum: number,
  pageSize: number,
  signal: AbortSignal,
  periodId?: string
): Promise<ChartTrackPage> {
  const result = await httpGet<ChartTrackPage>(
    `/${platform}/charts/${encodeURIComponent(id)}/tracks`,
    {
      signal,
      params: { pageNum, pageSize, periodId },
    }
  )
  if (
    result?.platform !== platform ||
    !validChart(result.chart) ||
    result.chart.id !== id ||
    result.pageNum !== pageNum ||
    result.pageSize !== pageSize ||
    typeof result.hasMore !== 'boolean' ||
    (result.total !== null &&
      (!Number.isSafeInteger(result.total) || result.total < 0)) ||
    (result.periodId != null &&
      (typeof result.periodId !== 'string' ||
        !periodIdPattern.test(result.periodId))) ||
    (periodId && result.periodId !== periodId) ||
    !Array.isArray(result.tracks) ||
    result.tracks.length > pageSize ||
    result.tracks.some(
      row =>
        !Number.isSafeInteger(row?.rank) ||
        row.rank <= 0 ||
        row.track?.platform !== platform ||
        typeof row.track.id !== 'string' ||
        !row.track.id ||
        typeof row.track.title !== 'string' ||
        !Array.isArray(row.track.artists)
    )
  )
    throw new Error('音乐服务返回的榜单曲目不一致。')
  return result
}

// 按平台明示的期次列表启用历史切换，旧网关保留当前榜单。
export async function getChartPeriods(
  platform: MusicPlatform,
  id: string,
  signal: AbortSignal
): Promise<ChartPeriod[]> {
  try {
    const result = await httpGet<{
      platform: MusicPlatform
      periods: ChartPeriod[]
    }>(`/${platform}/charts/${encodeURIComponent(id)}/periods`, { signal })
    if (
      result?.platform !== platform ||
      !Array.isArray(result.periods) ||
      result.periods.some(
        period =>
          !period ||
          typeof period.id !== 'string' ||
          !periodIdPattern.test(period.id) ||
          typeof period.label !== 'string' ||
          !period.label.trim() ||
          typeof period.isCurrent !== 'boolean'
      ) ||
      new Set(result.periods.map(period => period.id)).size !==
        result.periods.length
    )
      throw new Error('音乐服务返回的榜单期次不一致。')
    return result.periods
  } catch (error) {
    if (
      chartRouteUnavailable(error) ||
      (error instanceof HttpError && error.status === 404)
    )
      return []
    throw error
  }
}
