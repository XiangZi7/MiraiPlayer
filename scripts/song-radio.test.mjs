import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// 在内存中加载实际的私人 FM 服务，隔离与播放偏好相关的其他依赖。
async function loadPrivateFm() {
  const directory = fileURLToPath(new URL('../src/', import.meta.url))
  const entry = fileURLToPath(
    new URL('../src/services/player/private-fm.ts', import.meta.url)
  )
  const [bundle] = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': directory } },
    plugins: [
      {
        name: 'private-fm-test-playback-key',
        load(id) {
          const path = id.replaceAll('\\', '/')
          if (path.endsWith('/src/services/player/preferences.ts'))
            return 'export const catalogPlaybackKey = item => item.platform + ":" + item.id'
        },
      },
    ],
    build: { lib: { entry, formats: ['es'] }, write: false },
  })
  const { code } = bundle.output.find(item => item.type === 'chunk' && item.isEntry)
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

const { createPrivateFm } = await loadPrivateFm()

// 构造平台原始曲目，用于验证来源、顺序和去重。
function track(id, platform = 'netease') {
  return {
    id,
    platform,
    title: platform + '曲目' + id,
    artists: ['测试歌手'],
    sourceUrl: 'https://source.example/music',
  }
}

// 用可控制响应顺序的网络与实际可变队列模拟播放器入口，逐次记录播放。
function setup() {
  const state = { idx: 0, queue: [0], queueRemoval: null, radioOn: false }
  const tracks = [{ catalog: track('99') }]
  const requests = []
  const selections = []
  const finished = []
  let finishes = 0
  const source = {
    load(signal) {
      const response = Promise.withResolvers()
      requests.push({ ...response, signal })
      return response.promise
    },
    finish(failed) {
      finished.push(failed)
    },
  }
  const radio = createPrivateFm({
    state,
    tracks,
    registerCatalogTracks(items) {
      return items.map(item => {
        const index = tracks.findIndex(
          ({ catalog }) => catalog.id === item.id && catalog.platform === item.platform
        )
        return index >= 0 ? index : tracks.push({ catalog: item }) - 1
      })
    },
    selectTrack(index) {
      radio.cancelAdvance()
      state.idx = index
      selections.push(tracks[index].catalog.id)
    },
    finishWithoutNext() {
      finishes++
    },
    refresh() {},
  })
  return {
    radio,
    source,
    state,
    tracks,
    requests,
    selections,
    finished,
    get finishes() {
      return finishes
    },
    queueIds: () => state.queue.map(index => tracks[index].catalog.id),
  }
}

test('私人 FM 队尾只合并同账号新节目，暂停或停止时保留最后的操作', async () => {
  const player = setup()
  const { radio, source, state, requests, selections, finished } = player
  assert.equal(radio.start([track('3'), track('2'), track('3')], source), true)
  assert.equal(state.radioOn, true)
  assert.deepEqual(player.queueIds(), ['3', '2'])

  radio.advanceAtTail(false)
  radio.advanceAtTail(true)
  radio.advanceAtTail(false)
  assert.equal(requests.length, 1)
  radio.cancelAdvance()
  requests[0].resolve([track('2'), track('4'), track('5'), track('9', 'kuwo')])
  await setImmediate()
  assert.deepEqual(selections, ['3', '2'])
  assert.deepEqual(player.queueIds(), ['3', '2', '4', '5'])

  radio.advanceAtTail(false)
  radio.advanceAtTail(false)
  radio.advanceAtTail(true)
  assert.equal(requests.length, 2)
  radio.stop()
  assert.equal(requests[1].signal.aborted, true)
  requests[1].resolve([track('6')])
  await setImmediate()
  assert.equal(state.radioOn, false)
  assert.deepEqual(player.queueIds(), ['5'])
  assert.deepEqual(finished, [])
})

test('队尾连续点击下一首与媒体结束合并为一次推进', async () => {
  const player = setup()
  const { radio, source, requests, selections } = player
  radio.start([track('1')], source)
  radio.advanceAtTail(false)
  radio.advanceAtTail(false)
  radio.advanceAtTail(true)
  assert.equal(requests.length, 1)
  assert.deepEqual(selections, ['1'])

  requests[0].resolve([track('2'), track('3')])
  await setImmediate()
  assert.deepEqual(player.queueIds(), ['1', '2', '3'])
  assert.deepEqual(selections, ['1', '2'])
  assert.equal(player.finishes, 0)
})

test('重开私人 FM 或换队列后忽略旧节目批次', async () => {
  const player = setup()
  const { radio, source, state, requests, tracks } = player
  radio.start([track('1')], source)
  radio.advanceAtTail(true)
  radio.start([track('2')], source)
  assert.equal(requests[0].signal.aborted, true)
  requests[0].resolve([track('81')])
  await setImmediate()
  assert.deepEqual(player.queueIds(), ['2'])

  radio.advanceAtTail(true)
  state.queue = [0]
  requests[1].resolve([track('82')])
  await setImmediate()
  assert.deepEqual(player.queueIds(), ['99'])
  assert.deepEqual(tracks.map(({ catalog }) => catalog.id), ['99', '1', '2'])
  assert.equal(state.radioOn, false)
})

test('手动编辑优先，追加新节目时跳过已移除的曲目', async () => {
  const player = setup()
  const { radio, source, state, requests } = player
  radio.start([track('1'), track('2'), track('3'), track('4')], source)
  const [, second, third, fourth] = state.queue
  state.queue.splice(1, 3, fourth, second)
  radio.editedQueue(third, true)
  radio.advanceAtTail(false)
  radio.advanceAtTail(false)
  radio.advanceAtTail(true)
  requests[0].resolve([track('3'), track('5'), track('2'), track('6')])
  await setImmediate()
  assert.deepEqual(player.queueIds(), ['1', '4', '2', '5', '6'])
})

test('区分私人 FM 播完和请求失败，只在自然播完时重置进度', async () => {
  const empty = setup()
  empty.radio.start([track('1')], empty.source)
  empty.radio.advanceAtTail(true)
  empty.requests[0].resolve([])
  await setImmediate()
  assert.deepEqual(empty.queueIds(), ['1'])
  assert.equal(empty.state.radioOn, false)
  assert.equal(empty.finishes, 1)
  assert.deepEqual(empty.finished, [false])

  const failed = setup()
  failed.radio.start([track('1')], failed.source)
  failed.radio.advanceAtTail(false)
  failed.requests[0].reject(new Error('接口不可用'))
  await setImmediate()
  assert.deepEqual(failed.queueIds(), ['1'])
  assert.equal(failed.state.radioOn, false)
  assert.equal(failed.finishes, 0)
  assert.deepEqual(failed.finished, [true])
})

test('首批没有有效节目时保留当前播放队列', () => {
  const player = setup()
  const { radio, source, state, selections } = player
  radio.start([track('1')], source)
  const invalid = [track('3', 'kugou'), { ...track('2'), artists: null }]
  assert.equal(radio.start(invalid, source), false)
  assert.equal(state.radioOn, true)
  assert.deepEqual(player.queueIds(), ['1'])
  assert.deepEqual(selections, ['1'])
})
