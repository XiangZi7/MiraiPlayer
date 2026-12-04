import {
  computed,
  shallowReactive,
  toValue,
  watch,
  type MaybeRefOrGetter,
} from 'vue'
import {
  getPopularPlaylists,
  getRecommendedPlaylists,
  type MusicPlatform,
} from '@/api'
import { chartRouteUnavailable, getCharts, getChartTracks } from '@/api/charts'
import { HttpError } from '@/utils/http'

// 两个网易云推荐区共用平台排序；旧服务未发布推荐接口时，上方入口可回退到热门歌单。
export async function readHomeRecommendations(
  _platform: MusicPlatform,
  signal: AbortSignal
) {
  try {
    const playlists = await getRecommendedPlaylists(signal)
    if (
      !Array.isArray(playlists) ||
      playlists.some(list => !/^\d+$/.test(list?.id) || !list.title?.trim())
    )
      throw new Error('音乐服务返回的推荐歌单无效。')
    return playlists
  } catch (error) {
    if (
      error instanceof HttpError &&
      (error.name === 'route_not_found' || error.status === 422)
    )
      return null
    throw error
  }
}

// 对照平台与分页后才将热门歌单用于当前来源的首页卡片。
export async function readHomePopular(
  platform: MusicPlatform,
  signal: AbortSignal
) {
  const result = await getPopularPlaylists(platform, 1, 8, signal)
  if (
    result.platform !== platform ||
    result.pageNum !== 1 ||
    result.pageSize !== 8 ||
    !Array.isArray(result.playlists)
  )
    throw new Error('音乐服务返回的热门歌单不一致。')
  return result.playlists
}

// 首页榜单使用平台首榜的前四首，区别服务不支持、空榜与读取失败。
export async function readHomeChart(
  platform: MusicPlatform,
  signal: AbortSignal
) {
  try {
    const charts = await getCharts(platform, signal)
    signal.throwIfAborted()
    if (!charts) return { phase: 'unsupported' as const }
    if (!charts.length) return { phase: 'empty' as const }
    const chart = await getChartTracks(platform, charts[0]!.id, 1, 4, signal)
    return {
      phase: chart.tracks.length ? ('ready' as const) : ('empty' as const),
      chart,
    }
  } catch (error) {
    if (chartRouteUnavailable(error)) return { phase: 'unsupported' as const }
    throw error
  }
}

// 全屏只覆盖原页面，允许同一目标的在途请求完成；覆盖期间的新目标等到页面重新可见再启动。
export function useHomeReadTarget(
  target: () => string | undefined,
  covered: MaybeRefOrGetter<boolean>
) {
  return computed<string | undefined>(previous => {
    const current = target()
    return toValue(covered) && current !== previous ? undefined : current
  })
}

// 首页和日推详情按期复用成功结果，离开路由或更换目标时取消旧请求。
export function useHomeFeed<T>(
  period: MaybeRefOrGetter<string>,
  platform: MaybeRefOrGetter<MusicPlatform | undefined>,
  visible: MaybeRefOrGetter<boolean>,
  read: (platform: MusicPlatform, signal: AbortSignal) => Promise<T>,
  covered: MaybeRefOrGetter<boolean> = false
) {
  const saved = new Map<MusicPlatform, T>()
  let savedPeriod = ''
  const view = shallowReactive({
    // undefined 表示尚未取得结果，平台明确返回的空列表也可以命中缓存。
    data: undefined as T | undefined,
    // 当前可见来源是否正在读取。
    loading: false,
    // 临时失败时保留原位重试入口。
    failed: false,
    // 只有用户手动重试才强制重新读取已确认的兼容状态。
    retry: 0,
  })
  const readTarget = useHomeReadTarget(
    () =>
      toValue(visible) && toValue(platform)
        ? JSON.stringify([toValue(period), toValue(platform), view.retry])
        : undefined,
    covered
  )

  // 每期最多保存各平台一份结果，身份或日期变更时同时释放上一期的数据。
  watch(
    [
      () => toValue(period),
      () => toValue(platform),
      readTarget,
      () => view.retry,
    ],
    async ([currentPeriod, source, target, retry], previous, onCleanup) => {
      if (savedPeriod !== currentPeriod) {
        saved.clear()
        savedPeriod = currentPeriod
      }
      if (source && previous.length && retry !== previous[3])
        saved.delete(source)
      view.data = source ? saved.get(source) : undefined
      view.failed = false
      view.loading = false
      if (!target || !source || saved.has(source)) return
      const request = new AbortController()
      onCleanup(() => request.abort())
      view.loading = true
      try {
        const data = await read(source, request.signal)
        if (request.signal.aborted) return
        saved.set(source, data)
        view.data = data
      } catch {
        if (!request.signal.aborted) view.failed = true
      } finally {
        if (!request.signal.aborted) view.loading = false
      }
    },
    { immediate: true }
  )
  return view
}
