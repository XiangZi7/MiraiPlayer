import assert from 'node:assert/strict'
import test from 'node:test'
import { createShuffleOrder, shuffledOrder } from '../src/services/player/shuffle.ts'

test('同一轮按位置去重，跳过不可用项，下一轮不会立即重播末项', () => {
  const queue = Array.from({ length: 733 }, (_, i) => i % 19)
  const order = createShuffleOrder(queue, 0, index => index !== 7)
  const heard = new Set([0])
  let last = 0
  while (order.peek() !== undefined) {
    const position = order.next(false)
    assert.equal(position, order.peek())
    assert.ok(!heard.has(position))
    assert.notEqual(queue[position], 7)
    heard.add(position)
    order.select(position)
    last = position
  }
  assert.equal(heard.size, queue.filter(item => item !== 7).length)
  assert.equal(order.next(false), undefined)
  assert.notEqual(order.next(true), last)
})

test('随机历史按真实位置前进和回退，移动、移除与撤销保留重复项', () => {
  const queue = [8, 8, 9, 10]
  const order = createShuffleOrder(queue, 0, () => true)
  order.select(3)
  order.select(1)
  assert.equal(order.previous(), 3)
  assert.equal(order.peek(), 1)
  queue.splice(2, 0, queue.splice(1, 1)[0])
  order.move(1, 2)
  assert.equal(order.peek(), 2)
  queue.splice(2, 1)
  order.remove(2)
  assert.equal(order.peek(), 1)
  queue.splice(2, 0, 8)
  order.restore(2)
  assert.equal(order.peek(), 2)
  queue.push(11)
  order.move(-1, 4, true)
  assert.equal(order.peek(), 4)
  order.select(4)
  assert.equal(order.peek(), 2)
  assert.equal(order.previous(), 3)
  assert.equal(order.previous(), 0)
})

test('空队列和单曲循环全部在关闭循环后不会残留待播项', () => {
  assert.equal(createShuffleOrder([], -1, () => true).next(true), undefined)
  const order = createShuffleOrder([11], 0, () => true)
  assert.equal(order.next(true), 0)
  order.select(0)
  assert.equal(order.next(false), undefined)
  assert.equal(order.previous(), undefined)
})

test('临时打乱不改原表，全局随机时只抽一次首曲', t => {
  const random = t.mock.method(Math, 'random', () => 0.99)
  const tracks = [1, 2, 3, 4]
  assert.deepEqual(shuffledOrder(tracks, true), [4, 2, 3, 1])
  assert.equal(random.mock.callCount(), 1)
  assert.deepEqual(shuffledOrder(tracks), [4, 1, 2, 3])
  assert.deepEqual(tracks, [1, 2, 3, 4])
})
