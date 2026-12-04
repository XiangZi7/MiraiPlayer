// 仅使用成对的原生标签，保留 2% 峰值余量并限制曲目增益的调整幅度。
export function replayGainScale(tags: unknown): number {
  if (!tags || typeof tags !== 'object') return 1
  const { gainDb, peak } = tags as { gainDb?: unknown; peak?: unknown }
  if (
    typeof gainDb !== 'number' ||
    !Number.isFinite(gainDb) ||
    Math.abs(gainDb) > 60 ||
    typeof peak !== 'number' ||
    !Number.isFinite(peak) ||
    peak <= 0 ||
    peak > 8
  )
    return 1
  const gain = 10 ** (Math.max(-24, Math.min(6, gainDb)) / 20)
  return Math.min(gain, 0.98 / peak)
}
