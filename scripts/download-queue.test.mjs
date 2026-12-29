import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build, normalizePath } from 'vite'

// node --test scripts/download-queue.test.mjs 用受控原生回调验证队列逻辑。
const src = fileURLToPath(new URL('../src/', import.meta.url))
const entry = normalizePath(fileURLToPath(import.meta.url))
const mocks = 'virtual:download-queue-mocks'
const [bundle] = await build({
  configFile: false,
  logLevel: 'silent',
  resolve: { alias: {
    '@/services/player/playback-session': mocks,
    '@/services/player/download-access': mocks,
    '@/utils/http': mocks,
    '@tauri-apps/api/core': mocks,
    '@': src,
  } },
  plugins: [{
    name: 'download-queue-fixtures',
    // 只替换平台登录、设备权限与 IPC，实际打包队列和存储请求。
    resolveId(id) {
      if (normalizePath(id) === entry) return entry
      if (id === mocks) return id
    },
    // 使用虚拟模块控制异步恢复顺序，不访问真实凭据、服务器或文件。
    load(id) {
      if (id === entry) return `
        export { createDownloadQueue } from '@/services/player/download-queue'
        export { isPlayableTrack } from '@/services/player/local-audio'
        export { fixture, downloadAccess } from '${mocks}'
      `
      if (id === mocks) return `
        import { reactive } from 'vue'
        export const fixture = {}
        export const downloadAccess = reactive({ allowed: true })
        export const apiBaseUrl = 'https://music.example.test/api/v1'
        export const isTauri = () => true
        export class Channel {}
        export const convertFileSrc = () => ''
        export const invoke = (...args) => fixture.invoke(...args)
        export const restorePlaybackGrant = () => fixture.restore()
        export const playbackBearer = () => fixture.bearer()
      `
    },
  }],
  build: { lib: { entry, formats: ['es'] }, write: false },
})
const code = bundle.output.find(item => item.type === 'chunk' && item.isEntry).code
const { createDownloadQueue, isPlayableTrack, fixture, downloadAccess } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))

// 创建只含公开标题与来源的测试曲目，下载操作由各用例决定何时结束。
const track = id => ({
  title: '曲目 ' + id, artist: '测试歌手', album: '测试专辑',
  catalog: { platform: 'netease', id, sourceUrl: 'https://example.test/song/' + id },
})

// 点播与下载分开判定，补全资料不会赋予下载权限。
test('网易云补全曲目允许按原编号点播，但不打开下载选档且不能直接下载', () => {
  const queue = createDownloadQueue()
  const display = track('822')
  display.catalog.metadataOnly = true
  assert.equal(isPlayableTrack(display), true)
  queue.choose(display, 'standard')
  assert.equal(queue.choice.value, undefined)
  assert.equal(queue.enqueue(display), false)
  assert.equal(queue.state.tasks.length, 0)
})

test('缺失资料、无效编号和其他平台的展示项仍不能点播', () => {
  const catalog = { ...track('822').catalog, metadataOnly: true }
  assert.equal(isPlayableTrack({ catalog: { ...catalog, metadataUnavailable: true } }), false)
  for (const id of ['', '0', '-1', 'unavailable:1:2', '1'.repeat(21)])
    assert.equal(isPlayableTrack({ catalog: { ...catalog, id } }), false)
  assert.equal(isPlayableTrack({ catalog: { ...catalog, platform: 'kugou' } }), false)
})

// 选择音质期间切歌不改动原请求，关闭、替换选择或撤销授权均不应启动下载。
test('选档冻结曲目和偏好，取消与重置不入队也不通知', () => {
  const calls = []
  const queue = createDownloadQueue(async () => calls.push('下载'))
  const song = track('81')
  queue.choose(song, 'standard', () => calls.push('通知'))
  const first = queue.choice.value
  song.title = '另一首歌'
  song.catalog.id = '82'
  assert.equal(first.track.title, '曲目 81')
  assert.equal(first.track.catalog.id, '81')
  assert.equal(first.preferred, 'standard')
  queue.choose(song, 'exhigh')
  assert.equal(queue.choice.value.track.catalog.id, '82')
  assert.equal(queue.choice.value.preferred, 'exhigh')
  queue.choice.value = undefined
  assert.equal(queue.waiting.value, 0)
  queue.choose(song, 'higher', () => calls.push('通知'))
  queue.reset()
  assert.equal(queue.choice.value, undefined)
  assert.deepEqual(queue.state.tasks, [])
  assert.deepEqual(calls, [])
})

// 歌曲菜单与下载页按全曲可选档位判断，弹窗和重试仍按具体档位去重。
test('偏好音质已入队仍可选择其他音质，取消或失败重新开放相应档位', async () => {
  const queue = createDownloadQueue(async () => { throw new Error('中断') })
  const song = track('83')
  const levels = ['standard', 'exhigh']
  queue.togglePause()
  assert.equal(queue.enqueue(song, 'exhigh', levels), true)
  assert.equal(queue.contains(song, 'exhigh'), true)
  assert.equal(queue.allQueued(song, 'exhigh'), false)
  assert.equal(queue.enqueue(song, 'exhigh', levels), false)
  assert.equal(queue.enqueue(song, 'standard', levels), true)
  assert.equal(queue.allQueued(track('83'), 'exhigh'), true)
  assert.equal(queue.allQueued(song, 'hires'), true)
  assert.equal(queue.allQueued(track('84'), 'exhigh'), false)
  const standard = queue.state.tasks[1]
  await queue.cancelTask(standard)
  assert.equal(queue.allQueued(song, 'exhigh'), false)
  assert.equal(queue.contains(song, 'standard'), false)
  assert.equal(queue.retry(standard), true)
  assert.equal(queue.allQueued(song, 'exhigh'), true)
  queue.togglePause()
  await wait()
  assert.equal(queue.allQueued(song, 'exhigh'), false)
  assert.equal(queue.retry(standard, 'hires'), false)
  assert.equal(standard.phase, 'failed')
})

// 单档曲目不受全局偏好影响；无档位信息的旧任务和平台默认请求保留原去重行为。
test('单档、旧任务及平台默认音质按各自来源判断是否已入队', () => {
  const queue = createDownloadQueue()
  queue.togglePause()
  queue.enqueue(track('85'), 'standard', ['standard'])
  assert.equal(queue.allQueued(track('85'), 'exhigh'), true)
  queue.enqueue(track('86'), 'standard')
  assert.equal(queue.allQueued(track('86'), 'standard'), true)
  assert.equal(queue.allQueued(track('86'), 'exhigh'), false)
  const other = track('85')
  other.catalog.platform = 'kuwo'
  assert.equal(queue.allQueued(other), false)
  queue.enqueue(other)
  assert.equal(queue.allQueued(other), true)
  queue.reset()
  assert.equal(queue.allQueued(track('85'), 'standard'), false)
  assert.equal(queue.allQueued(other), false)
})

// 从选中的曲目传递真实专辑与适合内嵌的封面，缺资料时不下载应用占位图。
test('下载请求携带曲名、歌手、专辑和封面，缺省专辑使用目录引用', async () => {
  const calls = []
  fixture.restore = async () => {}
  fixture.bearer = () => ''
  fixture.invoke = async (_command, { input }) => {
    calls.push(input)
    return { key: input.id }
  }
  const queue = createDownloadQueue()
  const full = track('91')
  full.cover = 'https://p1.music.126.net/test/album.jpg'
  const partial = track('92')
  partial.artist = '未知歌手'
  partial.album = '—'
  partial.catalog.albumRef = { name: '目录专辑' }
  partial.cover = '/images/music-placeholder.svg'
  queue.enqueue(full)
  queue.enqueue(partial)
  await wait()
  assert.equal(calls[0].title, full.title)
  assert.equal(calls[0].artist, full.artist)
  assert.equal(calls[0].album, full.album)
  assert.equal(calls[0].coverUrl, full.cover + '?param=640y640')
  assert.equal(calls[1].album, '目录专辑')
  assert.equal(calls[1].artist, '')
  assert.equal(calls[1].coverUrl, null)
})

test('网易云开始下载前恢复当前登录，凭证只随该次请求发送，其他平台与匿名请求不带凭证', async () => {
  const restored = Promise.withResolvers()
  const release = Promise.withResolvers()
  const calls = []
  const token = 'a'.repeat(43)
  let active = ''
  let restores = 0
  let reads = 0
  fixture.restore = async () => {
    restores++
    await restored.promise
  }
  fixture.bearer = () => {
    reads++
    return active
  }
  fixture.invoke = async (command, args) => {
    calls.push({ command, args })
    await release.promise
    return { key: args.input.id }
  }
  const queue = createDownloadQueue()
  queue.enqueue(track('11'), 'exhigh')
  for (const platform of ['kugou', 'kuwo']) {
    const song = track('12')
    song.catalog.platform = platform
    queue.enqueue(song)
  }
  await wait()
  assert.equal(calls.length, 0)
  assert.equal(reads, 0)
  active = token
  restored.resolve()
  await wait()
  assert.equal(calls.length, 1)
  assert.equal(queue.state.tasks[0].phase, 'running')
  assert.equal(JSON.stringify(queue.state).includes(token), false)
  release.resolve()
  await wait()
  assert.equal(calls.length, 3)
  assert.equal(restores, 1)
  assert.equal(reads, 1)
  assert.equal(calls[0].command, 'download_catalog_track')
  assert.deepEqual(calls[0].args.input.playback, { server: 'https://music.example.test/api/v1', token })
  assert.equal(calls[0].args.input.quality, 'exhigh')
  active = ''
  queue.enqueue(track('13'))
  await wait()
  assert.equal(calls.length, 4)
  for (const { args } of calls.slice(1)) assert.equal('playback' in args.input, false)
})

// 切换失败行的档位只影响下一次手动下载，原生仍应重新取得当前授权。
test('网易云单曲改档后手动重试，保留行和下载端点，按实际返回记录音质', async () => {
  const calls = []
  const pending = Promise.withResolvers()
  let restores = 0
  fixture.restore = async () => { restores++ }
  fixture.bearer = () => 'p'.repeat(43)
  fixture.invoke = async (command, args) => {
    calls.push({ command, ...args })
    if (calls.length === 1) throw new Error('平台拒绝本次下载')
    return pending.promise
  }
  const queue = createDownloadQueue()
  const song = track('22')
  queue.enqueue(song, 'exhigh')
  await wait()
  const item = queue.state.tasks[0]
  item.retryQuality = 'standard'
  await wait()
  assert.equal(calls.length, 1)
  assert.equal(item.phase, 'failed')
  assert.equal(item.quality, 'exhigh')
  assert.equal(item.error, '平台拒绝本次下载')
  assert.equal(queue.retry(item, item.retryQuality), true)
  assert.equal(queue.retry(item, 'standard'), false)
  assert.equal(queue.enqueue(song, 'standard'), false)
  await wait()
  assert.equal(queue.state.tasks[0], item)
  assert.equal(item.phase, 'running')
  assert.equal(item.quality, 'standard')
  assert.equal(item.retryQuality, undefined)
  assert.equal(item.error, '')
  assert.equal(queue.contains(song, 'exhigh'), false)
  assert.equal(queue.contains(song, 'standard'), true)
  assert.equal(restores, 2)
  assert.deepEqual(calls.map(call => call.input.quality), ['exhigh', 'standard'])
  assert.notEqual(calls[0].taskId, calls[1].taskId)
  for (const call of calls) {
    assert.equal(call.command, 'download_catalog_track')
    assert.equal(call.input.playback.token, 'p'.repeat(43))
  }
  pending.resolve({ key: 'saved', quality: null, status: 'unknown' })
  await wait()
  assert.equal(queue.lastSaved.value.quality, null)
  assert.equal(queue.lastSaved.value.status, 'unknown')
  assert.deepEqual(queue.state.tasks, [])
})

// 已在等待的同曲同档不能被覆盖，其他档位的重试也不能复用旧进度。
test('改档重试遵守队列暂停、去重与下载档位限制，旧行不能再次提交', async () => {
  const qualities = []
  const queue = createDownloadQueue(async (_song, options) => {
    qualities.push(options.quality)
    options.onProgress({ receivedBytes: 256, totalBytes: 1024 })
    throw new Error('下载中断')
  })
  const song = track('23')
  queue.enqueue(song, 'exhigh')
  await wait()
  const failed = queue.state.tasks[0]
  queue.togglePause()
  queue.enqueue(song, 'standard')
  const waiting = queue.state.tasks[1]
  for (const quality of ['standard', 'auto', 'high', 'invalid'])
    assert.equal(queue.retry(failed, quality), false)
  assert.equal(failed.quality, 'exhigh')
  assert.equal(failed.phase, 'failed')
  assert.equal(failed.error, '下载中断')
  assert.equal(failed.received, 256)
  await queue.cancelTask(waiting)
  assert.equal(queue.retry(failed, 'standard'), true)
  assert.equal(queue.state.tasks.length, 1)
  assert.equal(queue.state.tasks[0], failed)
  assert.equal(failed.phase, 'queued')
  assert.equal(failed.ready, false)
  assert.equal(failed.received, 0)
  assert.equal(failed.total, null)
  assert.deepEqual(qualities, ['exhigh'])
  queue.togglePause()
  await wait()
  assert.equal(queue.retry(waiting), false)
  assert.deepEqual(qualities, ['exhigh', 'standard'])
  assert.equal(failed.phase, 'failed')
  assert.equal(failed.error, '下载中断')
  assert.equal(queue.retry(failed, 'higher'), true)
  await wait()
  assert.deepEqual(qualities, ['exhigh', 'standard', 'higher'])
})

test('登录恢复失败保留可重试错误，恢复中锁定再解锁不会发起旧下载', async () => {
  const restored = Promise.withResolvers()
  const calls = []
  fixture.invoke = async command => calls.push(command)
  fixture.restore = async () => { throw new Error('登录已失效') }
  fixture.bearer = () => ''
  const queue = createDownloadQueue()
  queue.enqueue(track('21'))
  await wait()
  assert.equal(queue.lastFailure.value.message, '登录已失效')
  assert.equal(queue.state.tasks[0].phase, 'failed')
  fixture.restore = () => restored.promise
  queue.retry(queue.state.tasks[0])
  downloadAccess.allowed = false
  queue.reset()
  downloadAccess.allowed = true
  restored.resolve()
  await wait()
  assert.deepEqual(calls, [])
  assert.equal(queue.lastFailure.value, undefined)
  assert.equal(queue.lastSaved.value, undefined)
})

test('原生超时重试共用一个任务，可在重试中取消，恢复传输或失败后清除次数', async () => {
  const calls = []
  const queue = createDownloadQueue((_track, options) => {
    const result = Promise.withResolvers()
    calls.push({ ...options, result })
    return result.promise
  }, async id => {
    assert.equal(id, calls[0].taskId)
    calls[0].result.reject(new Error('原生已取消'))
    return true
  })
  queue.enqueue(track('31'))
  const item = queue.state.tasks[0]
  const start = { receivedBytes: 0, totalBytes: null }
  assert.equal(item.retryAttempt, null)
  for (const retryAttempt of [1, 2]) {
    calls[0].onProgress({ ...start, retryAttempt })
    assert.equal(item.retryAttempt, retryAttempt)
    assert.equal(item.phase, 'running')
    assert.equal(item.ready, true)
    assert.equal(item.total, null)
  }
  assert.equal(calls.length, 1)
  await queue.cancelTask(item)
  await wait()
  assert.equal(item.phase, 'cancelled')
  assert.equal(item.retryAttempt, null)
  assert.equal(queue.lastFailure.value, undefined)

  queue.retry(item)
  calls[0].onProgress({ ...start, retryAttempt: 2 })
  assert.equal(item.retryAttempt, null)
  calls[1].onProgress({ ...start, retryAttempt: 1 })
  calls[1].onProgress({ ...start, retryAttempt: null })
  assert.equal(item.retryAttempt, null)
  calls[1].onProgress({ ...start, retryAttempt: 2 })
  calls[1].onProgress({ receivedBytes: 128, totalBytes: 512 })
  assert.equal(item.retryAttempt, null)
  assert.equal(item.received, 128)
  assert.equal(item.total, 512)
  calls[1].result.resolve({ key: 'completed-after-timeout' })
  await wait()
  assert.equal(queue.lastSaved.value.key, 'completed-after-timeout')

  queue.enqueue(track('32'))
  calls[2].onProgress({ ...start, retryAttempt: 2 })
  calls[2].result.reject(new Error('重试后仍然超时'))
  await wait()
  assert.equal(queue.state.tasks[0].phase, 'failed')
  assert.equal(queue.state.tasks[0].retryAttempt, null)
  assert.equal(queue.lastFailure.value.message, '重试后仍然超时')
  assert.equal(calls.length, 3)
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
