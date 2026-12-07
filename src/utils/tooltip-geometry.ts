type TooltipSide = 'top' | 'bottom'

interface TooltipAnchor {
  x: number
  top: number
  bottom: number
  pointer?: boolean
}

interface TooltipSize {
  width: number
  height: number
}

interface TooltipBounds {
  left: number
  top: number
  right: number
  bottom: number
}

const arrowHeight = 6
const edgePadding = 8

// 将定位值限制在可用区间，给比窗口还宽的气泡保留起始位置。
function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

// 窄控件居中、宽行可跟随指针，并在窗口边缘翻转且为尖角留出空间。
export function positionTooltip(
  anchor: TooltipAnchor,
  size: TooltipSize,
  bounds: TooltipBounds,
  preferred: TooltipSide = 'bottom'
) {
  const gap = anchor.pointer ? 18 : 8
  const horizontalPadding = Math.min(
    edgePadding,
    Math.max(0, (bounds.right - bounds.left - size.width) / 2)
  )
  const verticalPadding = Math.min(
    edgePadding,
    Math.max(0, (bounds.bottom - bounds.top - size.height - arrowHeight) / 2)
  )
  const edges = {
    top: bounds.top + verticalPadding,
    bottom: bounds.bottom - verticalPadding,
  }
  const room = {
    top: anchor.top - gap - edges.top,
    bottom: edges.bottom - anchor.bottom - gap,
  }
  const alternative = preferred === 'top' ? 'bottom' : 'top'
  const side =
    room[preferred] < size.height && room[alternative] > room[preferred]
      ? alternative
      : preferred
  const left = clamp(
    anchor.pointer ? anchor.x + 12 : anchor.x - size.width / 2,
    bounds.left + horizontalPadding,
    bounds.right - horizontalPadding - size.width
  )
  const top = clamp(
    side === 'top' ? anchor.top - gap - size.height : anchor.bottom + gap,
    edges.top + (side === 'bottom' ? arrowHeight : 0),
    edges.bottom - size.height - (side === 'top' ? arrowHeight : 0)
  )
  const arrowInset = Math.min(12, size.width / 2)
  return {
    left,
    top,
    side,
    arrowX: clamp(anchor.x - left, arrowInset, size.width - arrowInset),
  }
}

// 保留亚像素尺寸，让裁剪和描边使用稳定、相同的路径坐标。
function coordinate(value: number): number {
  return Number(value.toFixed(3))
}

// 沿用 MiraiHub 的单一闭合轮廓，玻璃裁剪与描边共用四角和尖角。
export function tooltipOutline(
  width: number,
  height: number,
  side: TooltipSide,
  arrowX: number
) {
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 1 ||
    height <= 1
  )
    return { path: '', width: 0, height: 0, top: 0 }

  const outlineHeight = height + arrowHeight
  const upward = side === 'bottom'
  const minX = 0.5
  const maxX = width - 0.5
  const minY = upward ? arrowHeight + 0.5 : 0.5
  const maxY = (upward ? outlineHeight : height) - 0.5
  const tip = upward ? 0.5 : outlineHeight - 0.5
  const radius = Math.min(6, (width - 1) / 2, (height - 1) / 2)
  const halfArrow = Math.min(5, Math.max(0, (width - 1) / 2 - radius))
  const minArrow = Math.min(width / 2, Math.max(12, minX + radius + halfArrow))
  const maxArrow = Math.max(
    width / 2,
    Math.min(width - 12, maxX - radius - halfArrow)
  )
  const arrow = clamp(
    Number.isFinite(arrowX) ? arrowX : width / 2,
    minArrow,
    maxArrow
  )
  const n = coordinate
  const path = [
    `M ${n(minX + radius)} ${n(minY)}`,
    ...(upward
      ? [
          `H ${n(arrow - halfArrow)}`,
          `L ${n(arrow)} ${n(tip)}`,
          `L ${n(arrow + halfArrow)} ${n(minY)}`,
        ]
      : []),
    `H ${n(maxX - radius)}`,
    `A ${n(radius)} ${n(radius)} 0 0 1 ${n(maxX)} ${n(minY + radius)}`,
    `V ${n(maxY - radius)}`,
    `A ${n(radius)} ${n(radius)} 0 0 1 ${n(maxX - radius)} ${n(maxY)}`,
    ...(upward
      ? []
      : [
          `H ${n(arrow + halfArrow)}`,
          `L ${n(arrow)} ${n(tip)}`,
          `L ${n(arrow - halfArrow)} ${n(maxY)}`,
        ]),
    `H ${n(minX + radius)}`,
    `A ${n(radius)} ${n(radius)} 0 0 1 ${n(minX)} ${n(maxY - radius)}`,
    `V ${n(minY + radius)}`,
    `A ${n(radius)} ${n(radius)} 0 0 1 ${n(minX + radius)} ${n(minY)}`,
    'Z',
  ].join(' ')

  return { path, width, height: outlineHeight, top: upward ? -arrowHeight : 0 }
}
