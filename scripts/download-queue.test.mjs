import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// node --test scripts/download-queue.test.mjs 用受控原生回调验证队列逻辑。
const src = fileURLToPath(new URL('../src/', import.meta.url))
const entry = fileURLToPath(new URL('../src/services/player/download-queue.ts', import.meta.url))
const [bundle] = await build({
  configFile: false,
  logLevel: 'silent',
  resolve: { alias: { '@': src } },
  build: { lib: { entry, formats: ['es'] }, write: false },
})
const code = bundle.output.find(item => item.type === 'chunk' && item.isEntry).code
const { createDownloadQueue } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

// 创建只含公开标题与来源的测试曲目，下载操作由各用例决定何时结束。
const track = id => ({
  title: '曲目 ' + id, artist: '测试歌手', album: '测试专辑',
  catalog: { platform: 'netease', id, sourceUrl: 'https://example.test/song/' + id },
})

test('串行队列保留真实进度，活动取消后暂停下一首，重新下载从零开始', async () => {
  const calls = []
  const controls = []
  const queue = createDownloadQueue((track, options) => {
    const result = Promise.withResolvers()
    calls.push({ track, options, result })
    return result.promise
  }, async id => {
    controls.push(id)
    const running = calls.find(call => call.options.taskId === id)
    running.result.reject(new Error('已从原生取消'))
    return true
  })
  queue.enqueue(track('1'), 'standard')
  queue.enqueue(track('1'), 'standard')
  queue.enqueue(track('2'))
  assert.equal(calls.length, 1)
  assert.equal(queue.waiting.value, 1)
  const first = queue.state.tasks[0]
  assert.equal(first.ready, false)
  calls[0].options.onProgress({ receivedBytes: 100, totalBytes: null })
  calls[0].options.onProgress({ receivedBytes: 10, totalBytes: 1000 })
  assert.equal(first.received, 100)
  assert.equal(first.total, null)
  queue.togglePause()
  await queue.cancelTask(first)
  await wait()
  assert.equal(first.phase, 'cancelled')
  assert.deepEqual(controls, [calls[0].options.taskId])
  assert.equal(calls.length, 1)
  assert.equal(queue.lastSaved.value, undefined)
  queue.retry(first)
  assert.equal(first.received, 0)
  queue.togglePause()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].track.catalog.id, '1')
  assert.notEqual(calls[1].options.taskId, calls[0].options.taskId)
  calls[0].options.onProgress({ receivedBytes: 900, totalBytes: 1000 })
  assert.equal(first.received, 0)
  calls[1].options.onProgress({ receivedBytes: 200, totalBytes: 400 })
  assert.equal(first.total, 400)
  calls[1].result.resolve({ key: 'saved-preview', status: 'preview' })
  await wait()
  assert.equal(queue.lastSaved.value.status, 'preview')
  assert.equal(calls[2].track.catalog.id, '2')
  calls[2].result.reject(new Error('网络断开'))
  await wait()
  assert.equal(queue.state.tasks[0].error, '网络断开')
  queue.dismiss(queue.state.tasks[0])
  assert.deepEqual(queue.state.tasks, [])
})

test('已在提交阶段的文件仍可完成，等待中的取消不发送原生请求', async () => {
  const result = Promise.withResolvers()
  let progress
  let cancels = 0
  const queue = createDownloadQueue((_track, options) => {
    progress = options.onProgress
    return result.promise
  }, async () => {
    cancels++
    return false
  })
  queue.enqueue(track('3'))
  queue.enqueue(track('4'))
  await queue.cancelTask(queue.state.tasks[1])
  assert.equal(cancels, 0)
  progress({ receivedBytes: 0, totalBytes: null })
  const active = queue.state.tasks[0]
  await queue.cancelTask(active)
  assert.equal(cancels, 1)
  assert.equal(active.phase, 'running')
  result.resolve({ key: 'saved-complete', status: 'full' })
  await wait()
  assert.equal(queue.lastSaved.value.key, 'saved-complete')
  assert.equal(queue.state.tasks[0].phase, 'cancelled')
})

test('设备锁定丢弃排队项，晚到的原生结果不会重新填充下载页', async () => {
  const calls = []
  const stopped = []
  const queue = createDownloadQueue((item, options) => {
    const result = Promise.withResolvers()
    calls.push({ item, options, result })
    options.onProgress({ receivedBytes: 0, totalBytes: null })
    return result.promise
  }, async id => {
    stopped.push(id)
    return false
  })
  assert.equal(queue.enqueue(track('5'), 'exhigh'), true)
  assert.equal(queue.enqueue(track('5'), 'exhigh'), false)
  assert.equal(queue.contains(track('5'), 'standard'), false)
  queue.enqueue(track('6'))
  queue.togglePause()
  queue.reset()
  assert.deepEqual(stopped, [calls[0].options.taskId])
  assert.equal(queue.waiting.value, 0)
  assert.equal(queue.state.paused, false)
  calls[0].result.resolve({ key: 'completed-before-lock' })
  await wait()
  assert.equal(calls.length, 1)
  assert.deepEqual(queue.state.tasks, [])
  assert.equal(queue.lastSaved.value, undefined)
  assert.equal(queue.enqueue(track('7')), true)
  assert.equal(calls[1].item.catalog.id, '7')
  calls[1].result.reject(new Error('后台下载失败'))
  await wait()
  assert.equal(queue.lastFailure.value.message, '后台下载失败')
})
