export const sleepTimerOptions = [
  { label: '关闭', value: '关闭', minutes: 0 },
  { label: '15 分钟', value: '15 分钟', minutes: 15 },
  { label: '30 分钟', value: '30 分钟', minutes: 30 },
  { label: '60 分钟', value: '60 分钟', minutes: 60 },
]

// 生产环境用系统时间和一次性回调，测试可代入可控时钟。
const systemClock = {
  now: Date.now,
  schedule: (callback: () => void, delay: number) =>
    setTimeout(callback, delay),
  cancel: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
}

// 只接受设置页提供的时长，关闭时清空当前会话的时间戳。
export function sleepDeadlineFor(
  value: unknown,
  now = Date.now()
): number | null | undefined {
  const option = sleepTimerOptions.find(option => option.value === value)
  return option
    ? option.minutes
      ? now + option.minutes * 60_000
      : null
    : undefined
}

// 主播放器以会话内的绝对时间暂停歌曲，已替换或关闭的任务回调无法再次生效。
export function createSleepTimer(
  expire: (deadline: number) => void,
  clock = systemClock
) {
  let deadline: number | null = null
  let handle: ReturnType<typeof setTimeout> | undefined
  let revision = 0

  // 替换任务以及设备恢复时释放旧定时回调，下一次检查根据绝对时间安排。
  function clearScheduled(): void {
    revision++
    if (handle !== undefined) clock.cancel(handle)
    handle = undefined
  }

  // 浏览器计时可能因最小化或休眠延后，恢复后按真实时间决定是否需要暂停。
  function check(): void {
    clearScheduled()
    if (deadline === null) return
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      const expired = deadline
      deadline = null
      expire(expired)
      return
    }
    const current = revision
    handle = clock.schedule(
      () => {
        if (current !== revision) return
        handle = undefined
        check()
      },
      Math.min(remaining, 2_147_483_647)
    )
  }

  // 读取用户已应用的会话截止时间，关闭和布局卸载都通过 null 取消。
  function setDeadline(value: number | null): void {
    deadline =
      typeof value === 'number' && Number.isFinite(value) ? value : null
    check()
  }

  return { setDeadline, check }
}
