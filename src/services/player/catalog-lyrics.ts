import type { CatalogLyrics, MusicPlatform } from '@/api'

interface LyricWord {
  start: number
  duration: number
  text: string
}

interface LyricLine {
  t: number
  o: string
  tr: string
  words?: LyricWord[]
  trWords?: LyricWord[]
  romanized?: string
  romanizedWords?: LyricWord[]
}

const lyricCacheDatabase = 'mirai_music_lyrics'
const lyricCacheLifetime = 30 * 24 * 60 * 60 * 1000
const maxCachedLyrics = 500
const maxCachedLyricBytes = 256 * 1024
const maxLyricCacheBytes = 12 * 1024 * 1024

interface LyricCacheEntry {
  /** 音乐服务地址与平台曲目的稳定编号。 */
  key: string
  /** 从音乐服务取得歌词的时间，用于过期与容量淘汰。 */
  savedAt: number
  /** 所有歌词轨道文本的 UTF-8 字节数。 */
  bytes: number
}

type LyricTracks = Required<CatalogLyrics>

interface CachedLyrics {
  /** 与容量索引中的缓存条目对应。 */
  key: string
  /** 校验过的歌词时间轴与译文文本。 */
  lyrics: LyricTracks
  /** 从音乐服务取得歌词的时间，读缓存时不顺延。 */
  savedAt: number
}

let lyricDatabase: Promise<IDBDatabase> | undefined

// 只在整曲音源或已知对齐时间的来源同步歌词，试听歌词仍可完整阅读。
export function readOnlyCatalogLyrics(
  platform: MusicPlatform | undefined,
  status: string | null
): boolean {
  return platform === 'qq' || (platform === 'soda' && status !== 'full')
}

// 以音乐服务地址和稳定曲目标识隔离歌词，带凭据或查询参数的地址不进入磁盘。
function lyricCacheKey(baseUrl: string, trackKey: string): string | null {
  try {
    const url = new URL(baseUrl, globalThis.location?.href)
    if (
      !/^https?:$/.test(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null
    return JSON.stringify([
      url.origin + url.pathname.replace(/\/+$/, ''),
      trackKey,
    ])
  } catch {
    return null
  }
}

// 只读取歌词轨道字段，保留旧后端缺少可选译文和逐字歌词时的兼容性。
function lyricTracks(value: CatalogLyrics | undefined): LyricTracks {
  return {
    lrc: typeof value?.lrc === 'string' ? value.lrc : '',
    translatedLrc:
      typeof value?.translatedLrc === 'string' ? value.translatedLrc : '',
    yrc: typeof value?.yrc === 'string' ? value.yrc : '',
    ytlrc: typeof value?.ytlrc === 'string' ? value.ytlrc : '',
    romanizedLrc:
      typeof value?.romanizedLrc === 'string' ? value.romanizedLrc : '',
    yrlrc: typeof value?.yrlrc === 'string' ? value.yrlrc : '',
  }
}

// 打开专用歌词库，内容与容量索引用同一事务更新，避免跨窗口写入时丢失记录。
function openLyricDatabase(): Promise<IDBDatabase> {
  if (!lyricDatabase) {
    lyricDatabase = new Promise<IDBDatabase>((resolve, reject) => {
      const request = globalThis.indexedDB.open(lyricCacheDatabase, 1)
      let blocked = false
      request.onupgradeneeded = () => {
        request.result.createObjectStore('lyrics', { keyPath: 'key' })
        request.result.createObjectStore('entries', { keyPath: 'key' })
      }
      request.onblocked = () => {
        blocked = true
        reject(new Error('歌词缓存暂不可用'))
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const database = request.result
        if (blocked) {
          database.close()
          return
        }
        // 其它窗口升级或清理数据库后，下次取歌词重新打开连接。
        function disconnectDatabase() {
          database.close()
          lyricDatabase = undefined
        }
        database.onversionchange = disconnectDatabase
        database.onclose = disconnectDatabase
        resolve(database)
      }
    }).catch(error => {
      lyricDatabase = undefined
      throw error
    })
  }
  return lyricDatabase
}

// 使用有效期内的歌词快照，损坏或空白数据仍交给在线请求恢复。
async function readCachedLyrics(
  key: string
): Promise<{ lines: LyricLine[]; includesRomanization: boolean } | undefined> {
  const database = await openLyricDatabase()
  return new Promise((resolve, reject) => {
    const request = database
      .transaction('lyrics')
      .objectStore('lyrics')
      .get(key)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const item = request.result as CachedLyrics | undefined
      if (
        !item ||
        !Number.isFinite(item.savedAt) ||
        item.savedAt <= Date.now() - lyricCacheLifetime
      ) {
        resolve(undefined)
        return
      }
      const lines = parseCatalogLyrics(lyricTracks(item.lyrics))
      resolve(
        lines.length
          ? {
              lines,
              includesRomanization:
                typeof item.lyrics?.romanizedLrc === 'string',
            }
          : undefined
      )
    }
  })
}

// 保存有效歌词，原子替换同曲记录，并按保存时间淘汰过期或超出容量的歌词。
async function writeCachedLyrics(
  key: string,
  lyrics: LyricTracks,
  bytes: number,
  signal: AbortSignal
): Promise<void> {
  const database = await openLyricDatabase()
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const savedAt = Date.now()
    const transaction = database.transaction(['lyrics', 'entries'], 'readwrite')
    const contents = transaction.objectStore('lyrics')
    const entries = transaction.objectStore('entries')
    const read = entries.getAll() as IDBRequest<LyricCacheEntry[]>
    // 切歌只取消本次写入，事务回滚会保留上一版本及容量索引。
    function abortWrite() {
      try {
        transaction.abort()
      } catch {
        /* 事务已经结束 */
      }
    }
    signal.addEventListener('abort', abortWrite, { once: true })
    transaction.oncomplete = () => {
      signal.removeEventListener('abort', abortWrite)
      resolve()
    }
    transaction.onabort = () => {
      signal.removeEventListener('abort', abortWrite)
      reject(transaction.error ?? signal.reason)
    }
    read.onsuccess = () => {
      let count = 1
      let totalBytes = bytes
      const existing = read.result.sort(
        (left, right) => right.savedAt - left.savedAt
      )
      for (const entry of existing) {
        if (entry.key === key) continue
        if (
          entry.savedAt > savedAt - lyricCacheLifetime &&
          Number.isSafeInteger(entry.bytes) &&
          entry.bytes > 0 &&
          entry.bytes <= maxCachedLyricBytes &&
          count < maxCachedLyrics &&
          totalBytes + entry.bytes <= maxLyricCacheBytes
        ) {
          count++
          totalBytes += entry.bytes
        } else {
          contents.delete(entry.key)
          entries.delete(entry.key)
        }
      }
      contents.put({ key, lyrics, savedAt } satisfies CachedLyrics)
      entries.put({ key, bytes, savedAt } satisfies LyricCacheEntry)
    }
  })
}

// 点播时先查持久歌词，未命中时读取公开接口并只保存能解析出时间轴的响应。
export async function loadCachedCatalogLyrics(
  baseUrl: string,
  trackKey: string,
  signal: AbortSignal,
  requestLyrics: (signal: AbortSignal) => Promise<CatalogLyrics>
): Promise<LyricLine[]> {
  signal.throwIfAborted()
  const key = lyricCacheKey(baseUrl, trackKey)
  const cached = key
    ? await readCachedLyrics(key).catch(() => undefined)
    : undefined
  signal.throwIfAborted()
  if (
    cached &&
    (!trackKey.startsWith('netease:') || cached.includesRomanization)
  )
    return cached.lines

  let lyrics: LyricTracks
  try {
    lyrics = lyricTracks(await requestLyrics(signal))
  } catch (error) {
    signal.throwIfAborted()
    if (cached) return cached.lines
    throw error
  }
  signal.throwIfAborted()
  const lines = parseCatalogLyrics(lyrics)
  if (key && lines.length) {
    const combined = Object.values(lyrics).join('')
    if (combined.length <= maxCachedLyricBytes) {
      const bytes = new TextEncoder().encode(combined).byteLength
      if (bytes <= maxCachedLyricBytes)
        await writeCachedLyrics(key, lyrics, bytes, signal).catch(() => {})
    }
  }
  signal.throwIfAborted()
  return lines.length ? lines : (cached?.lines ?? [])
}

// 仅识别整份歌词里的明确纯音乐声明，不凭空响应或歌名推断。
export function instrumentalLyrics(lines: readonly LyricLine[]): boolean {
  return (
    lines.length === 1 &&
    /^(?:纯音乐(?:，?请欣赏)?|纯音乐，?没有填词的歌曲|instrumental)[。.!！]?$/i.test(
      lines[0]!.o.replace(/\s+/g, '').replace(/,/g, '，')
    )
  )
}

// 本地 LRC 允许同一时刻的第二行或竖线后的文字作为译文。
export function parseLocalLrc(source: string): LyricLine[] {
  const lyrics = new Map<number, LyricLine>()
  for (const row of source.split(/\r?\n/)) {
    for (const [ms, text] of parseLrc(row)) {
      const [original, translation] = text.split(/[|｜]/, 2)
      const o = original?.trim()
      if (!o) continue
      const existing = lyrics.get(ms)
      if (!existing)
        lyrics.set(ms, { t: ms / 1000, o, tr: translation?.trim() || '' })
      else if (!existing.tr && existing.o !== o) existing.tr = o
    }
  }
  return [...lyrics.values()].sort((a, b) => a.t - b.t)
}

// 读取同一句的多个 LRC 时间戳，忽略没有时间的元数据和空行。
function parseLrc(lrc: string): Map<number, string> {
  const lines = new Map<number, string>()
  const timestamp = /\[(\d+):(\d{1,2}(?:\.\d+)?)\]/g
  for (const line of lrc.split(/\r?\n/)) {
    const text = line.replace(timestamp, '').trim()
    if (!text) continue
    for (const [, minutes, seconds] of line.matchAll(timestamp)) {
      const ms = Math.round((Number(minutes) * 60 + Number(seconds)) * 1000)
      if (Number.isSafeInteger(ms) && !lines.has(ms)) lines.set(ms, text)
    }
  }
  return lines
}

// 读取平台 YRC 的绝对毫秒起点和持续时间，缺损的句子交给 LRC 回退。
function parseYrc(yrc: string): Map<number, LyricWord[]> {
  const lines = new Map<number, LyricWord[]>()
  for (const line of yrc.split(/\r?\n/)) {
    const header = /^\[(\d+),(\d+)\]/.exec(line)
    if (!header) continue
    const start = Number(header[1])
    const duration = Number(header[2])
    if (!Number.isSafeInteger(start + duration) || duration <= 0) continue
    const content = line.slice(header[0].length)
    const marks = [...content.matchAll(/\((\d+),(\d+),-?\d+\)/g)]
    if (!marks.length || marks[0]?.index !== 0) continue
    const words = marks.map((mark, index) => ({
      start: Number(mark[1]) / 1000,
      duration: Number(mark[2]) / 1000,
      text: content.slice(mark.index + mark[0].length, marks[index + 1]?.index),
    }))
    if (!words.some(word => word.text.trim() && word.duration > 0)) continue
    if (
      words.some((word, index) => {
        const previous = words[index - 1]
        return (
          !Number.isFinite(word.start + word.duration) ||
          word.start * 1000 < start - 1 ||
          word.start * 1000 > start + duration + 1 ||
          (previous && word.start < previous.start)
        )
      })
    )
      continue
    lines.set(
      start,
      words.filter(word => word.text !== '')
    )
  }
  return lines
}

// 合并逐字和整句版本，按时间独立配对译文与罗马音。
export function parseCatalogLyrics(lyrics: CatalogLyrics): LyricLine[] {
  const plain = parseLrc(lyrics.lrc)
  const translated = parseLrc(lyrics.translatedLrc)
  const timed = parseYrc(lyrics.yrc ?? '')
  const translatedByYrc = parseLrc(lyrics.ytlrc ?? '')
  const timedTranslation = parseYrc(lyrics.ytlrc ?? '')
  const romanized = parseLrc(lyrics.romanizedLrc ?? '')
  const alignedRomanization = parseLrc(lyrics.yrlrc ?? '')
  const timedRomanization = parseYrc(lyrics.yrlrc ?? '')

  // 译文优先与 YRC 句时间对应，只有译文自己的词段才进行逐字填色。
  function translationAt(
    ms: number,
    fallback = ms
  ): Pick<LyricLine, 'tr' | 'trWords'> {
    const words = timedTranslation.get(ms) ?? timedTranslation.get(fallback)
    if (words)
      return {
        tr: words
          .map(word => word.text)
          .join('')
          .trim(),
        trWords: words,
      }
    return {
      tr:
        translatedByYrc.get(ms) ??
        translatedByYrc.get(fallback) ??
        translated.get(ms) ??
        translated.get(fallback) ??
        '',
    }
  }
  // 有逐字时间时保留独立词段，逐行版本只使用上游给出的行时间。
  function romanizationAt(
    ms: number,
    fallback = ms
  ): Pick<LyricLine, 'romanized' | 'romanizedWords'> {
    const words = timedRomanization.get(ms) ?? timedRomanization.get(fallback)
    if (words)
      return {
        romanized: words
          .map(word => word.text)
          .join('')
          .trim(),
        romanizedWords: words,
      }
    const romanizedText =
      alignedRomanization.get(ms) ??
      alignedRomanization.get(fallback) ??
      romanized.get(ms) ??
      romanized.get(fallback)
    return romanizedText ? { romanized: romanizedText } : {}
  }
  const lines: LyricLine[] = []
  for (const [ms, words] of timed) {
    const o = words
      .map(word => word.text)
      .join('')
      .trim()
    const normalized = o.replace(/\s/g, '')
    let match: number | undefined
    let distance = Infinity
    for (const [stamp, original] of plain) {
      const delta = Math.abs(stamp - ms)
      if (delta >= distance || delta > 1000) continue
      if (delta > 150 && original.replace(/\s/g, '') !== normalized) continue
      match = stamp
      distance = delta
    }
    if (match !== undefined) plain.delete(match)
    lines.push({
      t: ms / 1000,
      o,
      ...translationAt(ms, match),
      ...romanizationAt(ms, match),
      words,
    })
  }
  for (const [ms, o] of plain)
    lines.push({ t: ms / 1000, o, ...translationAt(ms), ...romanizationAt(ms) })
  return lines.sort((a, b) => a.t - b.t)
}
