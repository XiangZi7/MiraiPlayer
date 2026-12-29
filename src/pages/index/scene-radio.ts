import {
  getCatalogPlaylist,
  getPlaylistBrowseFilters,
  getPopularPlaylists,
  searchCatalogPlaylists,
  type CatalogTrack,
  type MusicPlatform,
  type PublicPlaylistSummary,
} from '@/api'
import { recordingKey } from '@/pages/index/public-playlists'
import { catalogKey } from '@/services/player/catalog'
import { canRequestCatalogPlayback } from '@/services/player/library'
import { metaSeed } from '@/utils/stable-seed'

// 夜驾与助眠没有通用分类，直接检索场景歌单；其他场景优先使用平台公布的分类。
export const scenes = [
  {
    name: '夜行',
    title: '霓虹夜行',
    category: null,
    query: '夜驾',
    matches: /夜驾|夜间驾驶|夜晚开车|深夜|夜行|午夜|night drive/i,
  },
  {
    name: '专注',
    title: '雨声书房',
    category: '学习',
    query: '专注学习',
    matches: /专注|学习|自习|自修|写作|工作|专心|focus|study/i,
  },
  {
    name: '放空',
    title: '落日海岸',
    category: '治愈',
    query: '放空',
    matches: /放空|治愈|放松|松弛|发呆|解压|chill/i,
  },
  {
    name: '运动',
    title: '极速开跑',
    category: '运动',
    query: '运动跑步',
    matches: /运动|跑步|健身|燃脂|训练|晨跑|夜跑|workout/i,
  },
  {
    name: '入眠',
    title: '星河入梦',
    category: null,
    query: '助眠',
    matches: /助眠|睡眠|催眠|睡前|入眠|入睡|安眠|晚安|白噪音|sleep/i,
  },
] as const
type Scene = (typeof scenes)[number]

// 将同名标签映射回平台自己的分类编号，成功后复用，接口失败则允许重试。
const categories = new Map<MusicPlatform, Map<string, string>>()
// 查询目标场景在该平台上的可用分类。
async function sceneCategory(
  platform: MusicPlatform,
  scene: Scene,
  signal: AbortSignal
) {
  if (!scene.category) return
  let values = categories.get(platform)
  if (!values) {
    const filters = await getPlaylistBrowseFilters(platform, signal)
    signal.throwIfAborted()
    if (filters.platform !== platform) throw new Error('歌单分类来源不一致')
    values = new Map(filters.categories.map(item => [item.label, item.value]))
    categories.set(platform, values)
  }
  return values.get(scene.category)
}

// 按场景取得平台分类热门歌单，旧版服务使用匹配场景的公开歌单搜索。
async function sceneLists(
  platform: MusicPlatform,
  scene: Scene,
  searchable: boolean,
  signal: AbortSignal
) {
  const size = 8
  try {
    const category = await sceneCategory(platform, scene, signal)
    if (category) {
      const page = await getPopularPlaylists(platform, 1, size, signal, {
        category,
      })
      if (page.platform !== platform || page.pageNum !== 1)
        throw new Error('分类歌单来源不一致')
      if (page.playlists.length) return page.playlists
    }
  } catch (error) {
    if (signal.aborted || !searchable) throw error
  }
  if (!searchable) return []
  const page = await searchCatalogPlaylists(
    platform,
    scene.query,
    1,
    size,
    signal
  )
  if (page.platform !== platform || page.pageNum !== 1)
    throw new Error('场景歌单来源不一致')
  return page.playlists.filter(list => scene.matches.test(list.title))
}

// 交替读取每份歌单的原序，优先近期听过的歌手的新歌，排除日推及重复录音。
export function mixSceneTracks(
  lists: CatalogTrack[][],
  preview: CatalogTrack[],
  recent: Pick<CatalogTrack, 'title' | 'artists'>[]
) {
  const ids = new Set(preview.map(catalogKey))
  const recordings = new Set(preview.map(recordingKey))
  const history = new Set(recent.map(recordingKey))
  const familiar = new Set(recent.flatMap(track => track.artists))
  const fresh: CatalogTrack[] = []
  const usual: CatalogTrack[] = []
  const heard: CatalogTrack[] = []
  const longest = Math.max(0, ...lists.map(list => list.length))
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      const track = list[i]
      if (
        !track ||
        !canRequestCatalogPlayback(track) ||
        !track.title?.trim() ||
        !Array.isArray(track.artists)
      )
        continue
      const key = catalogKey(track)
      const recording = recordingKey(track)
      if (ids.has(key) || recordings.has(recording)) continue
      ids.add(key)
      recordings.add(recording)
      if (history.has(recording)) heard.push(track)
      else if (track.artists.some(artist => familiar.has(artist)))
        fresh.push(track)
      else usual.push(track)
    }
  }
  return [...fresh, ...usual, ...heard]
}

// 按天轮换平台前列的两个歌单。每次最多读取两份曲目页，单份失败时仍能用另一份。
export async function readSceneTracks(
  platform: MusicPlatform,
  scene: Scene,
  day: string,
  searchable: boolean,
  signal: AbortSignal
) {
  const result = await sceneLists(platform, scene, searchable, signal)
  signal.throwIfAborted()
  const lists = [
    ...new Map(
      result
        .filter(item => item.id && item.trackCount !== 0)
        .map(item => [item.id, item])
    ).values(),
  ]
  if (!lists.length) return []
  const start = metaSeed(day + scene.name) % lists.length
  const choices = [...lists.slice(start), ...lists.slice(0, start)].slice(0, 2)
  // 仅接纳与摘要匹配的原平台曲目，保留完整的播放版本和来源字段。
  async function readList(list: PublicPlaylistSummary) {
    const page = await getCatalogPlaylist(platform, list.id, 1, 16, signal)
    if (page.platform !== platform || page.id !== list.id || page.pageNum !== 1)
      throw new Error('场景曲目来源不一致')
    return page.tracks.filter(track => track.platform === platform)
  }
  const pages = await Promise.allSettled(choices.map(readList))
  signal.throwIfAborted()
  const tracks = pages.flatMap(page =>
    page.status === 'fulfilled' ? [page.value] : []
  )
  if (
    !tracks.some(list => list.length) &&
    pages.some(page => page.status === 'rejected')
  )
    throw new Error('未能读取场景曲目')
  return tracks
}
