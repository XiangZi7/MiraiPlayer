import type { CatalogTrack } from '@/api'

interface SavedPlaylistCopy {
  id: string
  name: string
  description: string
  tracks: CatalogTrack[]
}

const copyId = /^uni:[\da-f-]{36}$/
const numericId = /^[1-9]\d{0,19}$/
const copiesKey = 'miraiMusic.uniPlaylists.v1'

// 将磁盘中的旧数据限制为普通 JSON 对象。
function storedRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
}

// 使用原平台和曲目编号恢复显示资料，链接只由已知平台的详情地址生成。
function readSavedTrack(value: unknown): CatalogTrack | undefined {
  const item = storedRecord(value)
  const snapshot = storedRecord(item?.snapshot)
  if (
    item?.kind !== 'track' ||
    typeof item.source_ref !== 'string' ||
    !snapshot ||
    typeof snapshot.title !== 'string' ||
    !snapshot.title.trim() ||
    !Array.isArray(snapshot.artists) ||
    !snapshot.artists.every(artist => typeof artist === 'string')
  )
    return

  const [platform, id = '', ...suffix] = item.source_ref.split(':')
  if (suffix.length) return
  const track = {
    id,
    title: snapshot.title,
    artists: snapshot.artists,
    album: typeof snapshot.album === 'string' ? snapshot.album : null,
    durationMs:
      typeof snapshot.duration_ms === 'number' &&
      Number.isSafeInteger(snapshot.duration_ms) &&
      snapshot.duration_ms >= 0
        ? snapshot.duration_ms
        : null,
    coverUrl: null,
  }
  if (platform === 'netease' && numericId.test(id)) {
    return {
      ...track,
      platform,
      sourceUrl: `https://music.163.com/#/song?id=${id}`,
    }
  }
  if (platform === 'kuwo' && numericId.test(id)) {
    return {
      ...track,
      platform,
      sourceUrl: `https://www.kuwo.cn/play_detail/${id}`,
    }
  }
  if (platform === 'qq' && /^[A-Za-z0-9]{14}$/.test(id)) {
    return {
      ...track,
      platform,
      sourceUrl: `https://y.qq.com/n/ryqq/songDetail/${id}`,
    }
  }
  if (platform === 'migu' && numericId.test(id)) {
    const query = new URLSearchParams({
      search: track.title,
      playlistType: 'ordinary',
    })
    return {
      ...track,
      platform,
      sourceUrl: `https://music.migu.cn/v5/#/playlist?${query}`,
    }
  }
  if (platform === 'soda' && /^[1-9]\d{18}$/.test(id)) {
    return {
      ...track,
      platform,
      sourceUrl: `https://www.qishui.com/track/${id}`,
    }
  }
}

// 只读恢复旧版本已保存的歌单，保留原编号和曲目出现顺序。
export function readSavedPlaylistCopies(): SavedPlaylistCopy[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(copiesKey) || '[]')
    if (!Array.isArray(saved)) return []
    return saved.flatMap((value): SavedPlaylistCopy[] => {
      const item = storedRecord(value)
      const document = storedRecord(item?.document)
      if (
        typeof item?.id !== 'string' ||
        !copyId.test(item.id) ||
        document?.format !== 'tuneweave_uni_playlist_v1' ||
        typeof document.name !== 'string' ||
        !document.name.trim() ||
        !Array.isArray(document.items)
      )
        return []

      const tracks = document.items.map(readSavedTrack)
      if (tracks.some(track => track === undefined)) return []
      return [
        {
          id: item.id,
          name: document.name,
          description:
            typeof document.description === 'string'
              ? document.description
              : '',
          tracks: tracks.filter(track => track !== undefined),
        },
      ]
    })
  } catch {
    return []
  }
}

// 用户确认移除后仅删指定的旧版副本，其他条目按原始结构保留，避免丢失未识别的字段。
export function removeSavedPlaylistCopy(id: string): boolean {
  if (!copyId.test(id)) return false
  const saved: unknown = JSON.parse(localStorage.getItem(copiesKey) || '[]')
  if (!Array.isArray(saved)) return false
  const next = saved.filter(item => storedRecord(item)?.id !== id)
  if (next.length !== saved.length - 1) return false
  localStorage.setItem(copiesKey, JSON.stringify(next))
  return true
}
