import assert from 'node:assert/strict'
import test from 'node:test'
import { createNavigationField } from '../src/services/player/liquid-glass-field.ts'

// 读取双轴位移与不透明度，蓝色通道不参与位移采样。
function channels(field, x, y) {
  const offset = (y * field.width + x) * 4
  return [...field.pixels.subarray(offset, offset + 4)]
}

test('液态玻璃沿用 MiraiTV 的圆角轮廓和纵横位移', () => {
  const field = createNavigationField(240, 64, 16)
  assert.equal(field.scale, 18)
  assert.equal(field.pixels.length, 240 * 64 * 4)
  assert.deepEqual(channels(field, 0, 0), [128, 128, 0, 255])
  assert.deepEqual(channels(field, 9, 6), [211, 203, 0, 255])
  assert.deepEqual(channels(field, 32, 0), [170, 233, 0, 255])
  assert.deepEqual(channels(field, 207, 0), [86, 233, 0, 255])
  assert.deepEqual(channels(field, 32, 63), [170, 23, 0, 255])
  assert.deepEqual(channels(field, 32, 12), [140, 158, 0, 255])
  assert.deepEqual(channels(field, 32, 19), [128, 128, 0, 255])
  assert.deepEqual(channels(field, 120, 32), [128, 128, 0, 255])
})

test('窄尺寸按像素网格取样，宽面板的法向位移保持在 9 像素内', () => {
  const narrow = createNavigationField(19.5, 14.8, 17)
  assert.equal(narrow.width, 20)
  assert.equal(narrow.height, 15)
  assert.equal(narrow.scale, 6)
  assert.deepEqual(channels(narrow, 0, 0), [128, 128, 0, 255])
  assert.deepEqual(channels(narrow, 0, 7), [199, 128, 0, 255])

  const wide = createNavigationField(480, 96, 12)
  assert.equal(wide.scale, 20)
  const range = wide.scale / 2
  const normalOffset = (channels(wide, 240, 0)[1] - 128) * range / 127
  assert.ok(normalOffset > 8.5 && normalOffset <= 9)
})

test('大面板限制贴图面积，缩小贴图后仍按面板尺寸计算折射', () => {
  const dock = createNavigationField(360, 64, 16, 65536)
  assert.equal(dock.width, 180)
  assert.equal(dock.height, 32)
  assert.equal(dock.scale, 18)
  assert.deepEqual(channels(dock, 90, 16), [128, 128, 0, 255])
  assert.ok(channels(dock, 90, 0)[1] > 230)

  const panel = createNavigationField(3840, 1200, 24, 65536)
  assert.ok(panel.width * panel.height <= 65536)
  assert.equal(panel.scale, 20)
  assert.deepEqual(channels(panel, Math.floor(panel.width / 2), Math.floor(panel.height / 2)), [128, 128, 0, 255])
})
