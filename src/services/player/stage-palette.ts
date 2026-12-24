import type { ArtworkColor } from '@/services/player/artwork-color'

// 复用播放器的封面取色结果。近灰色没有可靠的色相，改用歌曲种子。
function coverHue(rgb?: ArtworkColor): number | undefined {
  if (!rgb) return
  const [r, g, b] = rgb
  const peak = Math.max(r, g, b)
  const range = peak - Math.min(r, g, b)
  if (peak < 60 || range < 25) return
  const sector =
    peak === r
      ? (g - b) / range
      : peak === g
        ? 2 + (b - r) / range
        : 4 + (r - g) / range
  return (Math.round(sector * 60) + 360) % 360
}

// 三种舞台共享主色。按色相分档调整票根和色块明度，保持小字对比度。
export function stagePalette(
  seed: number,
  rgb?: ArtworkColor
): Record<string, string> {
  const base = coverHue(rgb) ?? seed % 360
  const deep = (base + 345) % 360
  const signal = (base + 160) % 360
  const darkText = signal >= 20 && signal <= 210
  const lightness = darkText ? 56 : signal >= 220 && signal <= 280 ? 54 : 41
  return {
    '--stage-azure': `hsl(${base} 75% 51%)`,
    '--stage-glow': `hsl(${base} 58% 31%)`,
    '--stage-base': `hsl(${base} 52% 12%)`,
    '--stage-black': `hsl(${base} 42% 7%)`,
    '--rail-deep': `hsl(${deep} 61% 15%)`,
    '--rail-shore': `hsl(${deep} 50% 24%)`,
    '--rail-horizon': `hsl(${deep} 42% 33%)`,
    '--stage-signal': `hsl(${signal} 89% ${lightness}%)`,
    '--stage-paper': `hsl(${(base + 180) % 360} 43% 94%)`,
    '--stage-stamp': darkText ? '#171c20' : '#fff9e8',
  }
}
