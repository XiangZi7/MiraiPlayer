// 从前向后洗牌。全局随机已开启时，歌单入口只抽取首曲，其余位置由播放器安排。
export function shuffledOrder<T>(
  items: readonly T[],
  pickFirstOnly = false
): T[] {
  const order = [...items]
  for (let i = 0; i < order.length - 1; i++) {
    const j = i + Math.floor(Math.random() * (order.length - i))
    ;[order[i], order[j]] = [order[j]!, order[i]!]
    if (pickFirstOnly) break
  }
  return order
}

// 每个队列位置持有自己的对象，同一首的重复项、拖放和撤销都不会混淆播放历史。
export function createShuffleOrder(
  queue: number[],
  position: number,
  playable: (index: number) => boolean
) {
  const entries = queue.map(index => ({ index }))
  type Entry = (typeof entries)[number]
  let current = entries[position]
  const history: Entry[] = []
  let upcoming = shuffledOrder(entries.filter(entry => entry !== current))
  let removed: { entry: Entry; upcomingIndex: number } | undefined

  // 预览与实际推进使用同一顺序，忽略无法播放的本地文件。
  function peek(): number | undefined {
    const entry = upcoming.find(item => playable(item.index))
    return entry ? entries.indexOf(entry) : undefined
  }

  // 本轮耗尽才开启下一轮，在有多个可播位置时避免首尾连播同一项。
  function next(wrap: boolean): number | undefined {
    const position = peek()
    if (position !== undefined || !wrap) return position
    upcoming = shuffledOrder(entries.filter(entry => playable(entry.index)))
    if (removed) removed.upcomingIndex = upcoming.length
    // 只有当前项可播时直接重放，不给关闭循环后的下一轮留下重复项。
    if (upcoming.length === 1 && upcoming[0] === current) {
      upcoming.length = 0
      return entries.indexOf(current)
    }
    if (upcoming.length > 1 && upcoming[0] === current)
      upcoming.push(upcoming.shift()!)
    return peek()
  }

  // 在选曲实际生效时消费位置，手动跳过的其他曲目仍留在本轮中。
  function select(position: number): void {
    const selected = entries[position]
    if (!selected || current === selected) return
    if (current) history.push(current)
    if (history.length > entries.length) history.shift()
    current = selected
    const index = upcoming.indexOf(selected)
    if (index >= 0) upcoming.splice(index, 1)
  }

  // 回到真实听过的上一项，并让下一次前进返回刚才的歌曲。
  function previous(): number | undefined {
    while (history.length) {
      const entry = history.pop()!
      const position = entries.indexOf(entry)
      if (position < 0 || !playable(entry.index)) continue
      if (current) upcoming.unshift(current)
      current = entry
      return position
    }
  }

  // 拖动只改变位置映射，明确指定下一首时才把该项提到本轮最前面。
  function move(from: number, to: number, playNext = false): void {
    const entry = from < 0 ? { index: queue[to]! } : entries.splice(from, 1)[0]!
    entries.splice(to, 0, entry)
    if (!playNext) return
    const index = upcoming.indexOf(entry)
    if (index >= 0) upcoming.splice(index, 1)
    upcoming.unshift(entry)
  }

  // 保存被移除项在随机顺序中的位置，已播放项撤销后不会重复加入本轮。
  function remove(position: number): void {
    const entry = entries.splice(position, 1)[0]!
    const upcomingIndex = upcoming.indexOf(entry)
    // 跨轮回退后，同一位置可能同时出现在前进历史与新一轮中。
    if (upcomingIndex >= 0) upcoming = upcoming.filter(item => item !== entry)
    removed = { entry, upcomingIndex }
  }

  // 撤销只恢复对应的那一次出现，也兼容移除之后才开启随机的情况。
  function restore(position: number): void {
    const entry = removed?.entry ?? { index: queue[position]! }
    entries.splice(position, 0, entry)
    const index = removed?.upcomingIndex ?? upcoming.length
    if (index >= 0) upcoming.splice(index, 0, entry)
    removed = undefined
  }

  return { queue, peek, next, select, previous, move, remove, restore }
}
