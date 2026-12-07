export type StageLyricsStatus =
  'idle' | 'loading' | 'ready' | 'instrumental' | 'empty' | 'error' | 'preview'

export interface StageLyricRange {
  /** 音频时间轴上已经应用歌词校准的起点。 */
  start: number
  /** 音频时间轴上下一行或文件结束的位置。 */
  end: number
}

export interface StageLoop {
  /** 已经选中的循环起点。 */
  start: number
  /** 尚未选定 B 点时为 null。 */
  end: number | null
}

export interface StageTrackNotes {
  /** 歌词相对音频的延后毫秒数，负值表示提前。 */
  offset: number
  /** 按实际音频时间排列的本机书签，单位为秒。 */
  bookmarks: number[]
}

export const stageNotesKey = 'miraiMusic.stageTrackNotes.v1'
export const maxStageNoteTracks = 400
export const maxStageBookmarks = 32
export const minStageLoopSeconds = 0.25
const maxNoteBytes = 256 * 1024

// 使用 100 毫秒步长限制每首曲目可保存的校准量。
export function normalizeStageOffset(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(-5000, Math.min(5000, Math.round(value / 100) * 100)) || 0
}

// 只接受来源单独返回的纯音乐占位行，正常歌词和空结果分别处理。
export function isInstrumentalMarker(
  lines: ReadonlyArray<{ o: string; tr?: string; romanized?: string }>
): boolean {
  const line = lines[0]
  return (
    lines.length === 1 &&
    !!line &&
    !line.tr?.trim() &&
    !line.romanized?.trim() &&
    /^纯音乐[，,]?请欣赏[。.!！]?$/.test(line.o.replace(/\s/g, ''))
  )
}

// 将带校准的歌词或用户选区约束在实际可播媒体时长内。
export function stageMediaRange(
  start: number,
  end: number,
  duration: number
): StageLyricRange | null {
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    !Number.isFinite(duration) ||
    duration <= 0
  )
    return null
  const from = Math.max(0, Math.min(duration, start))
  const to = Math.max(0, Math.min(duration, end))
  return to > from ? { start: from, end: to } : null
}

// 持久化只接受既有的曲目键，选择器临时文件与原始地址只留在本次会话。
export function isPersistableStageKey(key: string): boolean {
  if (key.startsWith('local:')) return /^local:[a-f0-9]{32}$/i.test(key)
  return (
    !key.startsWith('demo:') && /^[a-z][a-z\d-]*:[\w.~:-]{1,220}$/i.test(key)
  )
}

// 从存储读取已校验的曲目键、偏移和秒数；丢弃损坏结构与旧的非法字段。
export function parseStageNotes(
  raw: string | null
): Map<string, StageTrackNotes> {
  const notes = new Map<string, StageTrackNotes>()
  if (!raw || raw.length > maxNoteBytes) return notes
  try {
    const rows: unknown = JSON.parse(raw)
    if (!Array.isArray(rows)) return notes
    for (const row of rows.slice(0, maxStageNoteTracks)) {
      if (!Array.isArray(row)) continue
      const [key, offset, bookmarks] = row
      if (typeof key !== 'string' || !isPersistableStageKey(key)) continue
      const points: number[] = Array.isArray(bookmarks)
        ? [
            ...new Set<number>(
              bookmarks.filter(
                point =>
                  typeof point === 'number' &&
                  Number.isFinite(point) &&
                  point >= 0 &&
                  point <= 86400
              )
            ),
          ]
            .sort((a, b) => a - b)
            .slice(0, maxStageBookmarks)
        : []
      const adjusted =
        typeof offset === 'number' ? normalizeStageOffset(offset) : 0
      if (points.length || adjusted)
        notes.set(key, { offset: adjusted, bookmarks: points })
    }
  } catch {
    // 无法复原的数据不影响播放器打开。
  }
  return notes
}

// 只写曲目键与受限数值；过大的或不可写的存储由调用方反馈。
export function writeStageNotes(
  storage: Storage,
  notes: ReadonlyMap<string, StageTrackNotes>
): void {
  const rows = [...notes]
    .filter(([key]) => isPersistableStageKey(key))
    .map(([key, values]) => [key, values.offset, values.bookmarks])
  const raw = JSON.stringify(rows)
  if (rows.length > maxStageNoteTracks || raw.length > maxNoteBytes)
    throw new Error('舞台记录已满')
  storage.setItem(stageNotesKey, raw)
}
