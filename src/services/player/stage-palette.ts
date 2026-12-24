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

// 每组包含主墨、鲜色墨与纸张。让中间调保留封面层次，浅色区域露出纸色。
const inkPairs = [
  ['#1c275d', '#ed432c', '#fff2d7'],
  ['#612235', '#f0621d', '#fff3d9'],
  ['#09433d', '#ed502d', '#f9f2d7'],
  ['#0b3d51', '#e43d59', '#fff2dd'],
  ['#152c86', '#fa4823', '#fff3dc'],
  ['#4b256c', '#ef3a62', '#fff0df'],
] as const

// 将封面亮度映射到两种油墨和纸色。无法获取色相时，同一首歌仍使用固定的墨色组合。
export function printPalette(seed: number, rgb?: ArtworkColor) {
  const hue = coverHue(rgb) ?? seed % 360
  const [ink, accent, paper] = inkPairs[Math.floor(((hue + 15) % 360) / 60)]!
  // 按通道创建 SVG 查找表，最深和最浅两端分别用实墨和纸白收尾。
  function channel(start: number) {
    const [dark, bright, light] = [ink, accent, paper].map(
      color => parseInt(color.slice(start, start + 2), 16) / 255
    ) as [number, number, number]
    return [dark, dark, (dark * 2 + light) / 3, bright, light, light].join(' ')
  }
  return {
    colors: {
      '--print-ink': ink,
      '--print-accent': accent,
      '--print-paper': paper,
    },
    red: channel(1),
    green: channel(3),
    blue: channel(5),
  }
}

// 按色相分档调整封面和色块明度，保持小字对比度。
export function stagePalette(
  seed: number,
  rgb?: ArtworkColor
): Record<string, string> {
  const base = coverHue(rgb) ?? seed % 360
  const signal = (base + 160) % 360
  const darkText = signal >= 20 && signal <= 210
  const lightness = darkText ? 56 : signal >= 220 && signal <= 280 ? 54 : 41
  return {
    '--stage-azure': `hsl(${base} 62% 51%)`,
    '--stage-glow': `hsl(${base} 58% 31%)`,
    '--stage-base': `hsl(${base} 52% 12%)`,
    '--stage-black': `hsl(${base} 42% 7%)`,
    '--stage-signal': `hsl(${signal} ${signal > 65 && signal < 165 ? 58 : 89}% ${lightness}%)`,
    '--stage-paper': `hsl(${(base + 180) % 360} 43% 94%)`,
    '--stage-stamp': darkText ? '#171c20' : '#fff9e8',
  }
}
