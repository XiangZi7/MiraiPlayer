import assert from 'node:assert/strict'
import test from 'node:test'
import { createSleepTimer, sleepDeadlineFor } from '../src/services/player/sleep-timer.ts'

// 不等待真实分钟数，模拟休眠、迟到回调和用户快速重新应用设置。
function clockFixture() {
  let wallTime = 1_000
  let sequence = 0
  const jobs = new Map()
  return {
    jobs,
    clock: {
      now: () => wallTime,
      schedule(callback, delay) {
        const id = ++sequence
        jobs.set(id, { callback, delay })
        return id
      },
      cancel(id) { jobs.delete(id) },
    },
    // 将设备时间推进到指定位置，不提前执行尚在等待中的回调。
    moveTo(time) { wallTime = time },
  }
}

test('睡眠截止时间只接受实际设置选项，关闭不会留下任务', () => {
  assert.equal(sleepDeadlineFor('关闭', 1_000), null)
  assert.equal(sleepDeadlineFor('15 分钟', 1_000), 901_000)
  assert.equal(sleepDeadlineFor('30 分钟', 1_000), 1_801_000)
  assert.equal(sleepDeadlineFor('60 分钟', 1_000), 3_601_000)
  assert.equal(sleepDeadlineFor('旧版未知值', 1_000), undefined)
})

test('快速换挡与关闭仅保留最后一次生效的意图，迟到回调不会触发暂停', () => {
  const { jobs, clock, moveTo } = clockFixture()
  const paused = []
  const timer = createSleepTimer(deadline => paused.push(deadline), clock)
  timer.setDeadline(null)
  assert.equal(jobs.size, 0)
  timer.setDeadline(2_000)
  const first = jobs.get(1)
  timer.setDeadline(3_000)
  assert.equal(jobs.size, 1)
  assert.equal(jobs.get(2).delay, 2_000)
  moveTo(2_100)
  first.callback()
  assert.deepEqual(paused, [])
  const second = jobs.get(2)
  timer.setDeadline(null)
  moveTo(4_000)
  second.callback()
  assert.deepEqual(paused, [])
  assert.equal(jobs.size, 0)
})

test('恢复窗口时按绝对时间暂停一次，早到的回调只重排剩余时间', () => {
  const { jobs, clock, moveTo } = clockFixture()
  const paused = []
  const timer = createSleepTimer(deadline => paused.push(deadline), clock)
  timer.setDeadline(2_000)
  moveTo(1_400)
  const early = jobs.get(1)
  jobs.delete(1)
  early.callback()
  assert.equal(jobs.get(2).delay, 600)
  assert.deepEqual(paused, [])

  const delayed = jobs.get(2)
  moveTo(8_000)
  timer.check()
  assert.deepEqual(paused, [2_000])
  assert.equal(jobs.size, 0)
  delayed.callback()
  timer.check()
  assert.deepEqual(paused, [2_000])
})
