import type { ArtworkColor } from '@/services/player/artwork-color'

export type StageVisualEffect = 'spectrum' | 'aurora' | 'butterchurn'

export interface StageRenderer {
  resize: (width: number, height: number) => void
  draw: (levels: Float32Array, timestamp: number) => void
  dispose: () => void
}

export const fallbackStageColor: ArtworkColor = [134, 184, 222]
const arcPoints = 72
const arcCoordinates = new Float32Array(arcPoints + 1)

// 给深色专辑补一点亮度，同时沿用原始主色的色相。
export function stageLight(color: ArtworkColor): ArtworkColor {
  return [
    Math.round(color[0] + (255 - color[0]) * 0.32),
    Math.round(color[1] + (255 - color[1]) * 0.32),
    Math.round(color[2] + (255 - color[2]) * 0.32),
  ]
}

// 把可见尺寸和像素预算换算成画布大小，超宽屏仍然只分配有限像素。
export function fitStageCanvas(
  canvas: HTMLCanvasElement,
  limit: number,
  deviceScale = 1
): readonly [number, number] {
  const width = Math.max(1, canvas.clientWidth)
  const height = Math.max(1, canvas.clientHeight)
  const scale = Math.min(deviceScale, limit / Math.max(width, height))
  return [
    Math.max(1, Math.round(width * scale)),
    Math.max(1, Math.round(height * scale)),
  ]
}

// 低亮频谱的底形在静态时仍成立，实时输入只调制有限高度和透光强度。
export function paintStageArc(
  canvas: HTMLCanvasElement,
  color: ArtworkColor,
  levels?: Float32Array
): void {
  const context = canvas.getContext('2d')
  if (!context) return

  const { width, height } = canvas
  context.clearRect(0, 0, width, height)
  const tint = stageLight(color).join(', ')
  const baseTint = color.join(', ')
  const stroke = context.createLinearGradient(
    0,
    height * 0.68,
    width,
    height * 0.24
  )
  stroke.addColorStop(0.02, `rgba(${tint}, 0)`)
  stroke.addColorStop(0.3, `rgba(${tint}, .5)`)
  stroke.addColorStop(0.62, `rgba(${tint}, .82)`)
  stroke.addColorStop(0.86, `rgba(${tint}, .44)`)
  stroke.addColorStop(1, `rgba(${tint}, 0)`)

  const wash = context.createRadialGradient(
    width * 0.57,
    height * 0.49,
    0,
    width * 0.57,
    height * 0.49,
    Math.min(width * 0.48, height * 0.45)
  )
  wash.addColorStop(0, `rgba(${baseTint}, .19)`)
  wash.addColorStop(1, `rgba(${baseTint}, 0)`)
  context.fillStyle = wash
  context.fillRect(0, 0, width, height)

  for (let index = 0; index <= arcPoints; index++) {
    const progress = index / arcPoints
    const position = progress * Math.max(0, (levels?.length ?? 0) - 1)
    const band = Math.floor(position)
    const left = levels?.[band] ?? 0
    const right = levels?.[band + 1] ?? left
    const energy = left + (right - left) * (position - band)
    const arch = Math.sin(progress * Math.PI)
    arcCoordinates[index] =
      height * (0.64 - 0.17 * arch - 0.065 * progress - 0.17 * energy * arch)
  }

  const strokeWidth = Math.max(1, Math.min(height, width) * 0.004)
  context.strokeStyle = stroke
  for (let ridge = 3; ridge >= 0; ridge--) {
    context.beginPath()
    const gap = height * ridge * 0.027
    context.moveTo(0, arcCoordinates[0]! + gap)
    for (let index = 1; index < arcPoints; index++) {
      context.quadraticCurveTo(
        (index / arcPoints) * width,
        arcCoordinates[index]! + gap,
        ((index + 0.5) / arcPoints) * width,
        (arcCoordinates[index]! + arcCoordinates[index + 1]!) / 2 + gap
      )
    }
    context.lineTo(width, arcCoordinates[arcPoints]! + gap)
    context.globalAlpha = ridge === 0 ? 0.94 : (4 - ridge) * 0.11
    context.lineWidth = ridge === 0 ? strokeWidth : strokeWidth * (ridge + 1)
    context.stroke()
  }
  context.globalAlpha = 1
}
