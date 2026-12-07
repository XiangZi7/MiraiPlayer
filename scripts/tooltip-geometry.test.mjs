import assert from 'node:assert/strict'
import test from 'node:test'
import {
  positionTooltip,
  tooltipOutline,
} from '../src/utils/tooltip-geometry.ts'

const bounds = { left: 24, top: 24, right: 656, bottom: 456 }
const size = { width: 160, height: 50 }

test('键盘和窄控件提示居中，宽行上的提示可以随指针定位', () => {
  assert.deepEqual(
    positionTooltip({ x: 320, top: 120, bottom: 150 }, size, bounds),
    {
      left: 240,
      top: 158,
      side: 'bottom',
      arrowX: 80,
    }
  )
  assert.deepEqual(
    positionTooltip(
      { x: 320, top: 150, bottom: 150, pointer: true },
      size,
      bounds
    ),
    { left: 332, top: 168, side: 'bottom', arrowX: 12 }
  )
})

test('在窗口留白内夹紧气泡和箭头，顶部和底部可分别翻转', () => {
  const lower = positionTooltip({ x: 652, top: 418, bottom: 452 }, size, bounds)
  assert.deepEqual(lower, { left: 488, top: 360, side: 'top', arrowX: 148 })
  const upper = positionTooltip(
    { x: 27, top: 28, bottom: 50 },
    size,
    bounds,
    'top'
  )
  assert.deepEqual(upper, { left: 32, top: 58, side: 'bottom', arrowX: 12 })
})

test('紧凑窗口保留整个轮廓的空间，包括突出气泡的尖角', () => {
  const tight = { left: 30, top: 50, right: 142, bottom: 114 }
  const bubble = { width: 108, height: 54 }
  for (const preferred of ['top', 'bottom']) {
    const result = positionTooltip(
      { x: 86, top: 78, bottom: 84 },
      bubble,
      tight,
      preferred
    )
    const outline = tooltipOutline(
      bubble.width,
      bubble.height,
      result.side,
      result.arrowX
    )
    assert.ok(result.left >= tight.left)
    assert.ok(result.left + outline.width <= tight.right)
    assert.ok(result.top + outline.top >= tight.top)
    assert.ok(result.top + outline.top + outline.height <= tight.bottom)
  }
})

test('上下尖角与四段圆弧共享完整描边路径，保留亚像素尺寸', () => {
  const bottom = tooltipOutline(160.75, 50.25, 'bottom', 28)
  const top = tooltipOutline(160.75, 50.25, 'top', 28)
  assert.equal(bottom.width, 160.75)
  assert.equal(bottom.height, 56.25)
  assert.equal(bottom.top, -6)
  assert.equal(top.top, 0)
  assert.match(bottom.path, /L 28 0\.5 /)
  assert.match(top.path, /L 28 55\.75 /)
  for (const shape of [bottom, top]) {
    assert.equal(shape.path.match(/ A /g).length, 4)
    assert.match(shape.path, / Z$/)
  }
  assert.deepEqual(tooltipOutline(0, 10, 'top', 0), {
    width: 0,
    height: 0,
    top: 0,
    path: '',
  })
})
