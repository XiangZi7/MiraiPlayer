import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// 在内存中加载实际电台服务，只替换外部曲库请求及曲目索引适配层。
async function loadRadio() {
  const directory = fileURLToPath(new URL('../src/', import.meta.url))
  const entry = fileURLToPath(new URL('../src/services/player/song-radio.ts', import.meta.url))
  const [bundle] = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': directory } },
    plugins: [{
      name: 'controlled-radio-api',
      load(id) {
        const path = id.replaceAll('\\', '/')
        if (path.endsWith('/src/api/index.ts'))
          return 'export const getSimilarTracks = (...args) => globalThis.testRadioRequest(...args)'
        if (path.endsWith('/src/services/player/preferences.ts'))
          return 'export const catalogPlaybackKey = item => item.platform + ":" + item.id'
      },
    }],
    build: { lib: { entry, formats: ['es'] }, write: false },
  })
  const { code } = bundle.output.find(item => item.type === 'chunk' && item.isEntry)
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

const { createSongRadio } = await loadRadio()

// 构造目录的原始 API 曲目，种子与其他曲目可以来自不同平台。
function track(id, platform = 'netease', album = '共用专辑') {
  return {
    id,
    platform,
    title: platform + '曲目' + id,
    artists: ['测试歌手'],
    album,
    sourceUrl: 'https://source.example/music',
  }
}

// 用可控制响应顺序的网络与实际可变队列模拟播放器入口，逐次记录播放。
function setup(t, inputs) {
  const queueState = { idx: 0, queue: [0], queueRemoval: null, radioOn: false, radioSeed: null, radioLoading: false }
  const requests = []
  const selections = []
  const registered = []
  let finishes = 0

  const tracks = inputs.map(sourceTrack)
  globalThis.testRadioRequest = (id, signal) => {
    const request = Promise.withResolvers()
    requests.push({ id, signal, resolve: request.resolve, reject: request.reject })
    return request.promise
  }
  t.after(() => { delete globalThis.testRadioRequest })

  // 转换曲库索引所需的小部分字段，其余交给真实应用的注册服务。
  function sourceTrack(item) {
    return { ...item, artist: item.artists.join(' / '), catalog: item }
  }

  const radio = createSongRadio({
    state: queueState,
    tracks,
    registerCatalogTracks(items) {
      registered.push(...items.map(item => item.id))
      return items.map(item => {
        const index = tracks.findIndex(current => current.id === item.id && current.platform === item.platform)
        if (index >= 0) return index
        return tracks.push(sourceTrack(item)) - 1
      })
    },
    selectTrack(index) {
      radio.cancelAdvance()
      queueState.idx = index
      selections.push(index)
    },
    resume() {
      selections.push(queueState.idx)
    },
    finishWithoutNext() {
      finishes++
    },
    refresh() {},
  })

  return {
    radio,
    state: queueState,
    requests,
    selections,
    registered,
    get finishes() { return finishes },
    queueIds: () => queueState.queue.map(index => tracks[index].id),
  }
}

test('即时播放种子和本机候选，在线结果去重后按上游顺序补在当前歌曲后', async t => {
  const radio = setup(t, [track('1'), track('2'), track('3'), track('4')])
  radio.radio.start()
  assert.deepEqual(radio.selections, [0])
  assert.deepEqual(radio.queueIds(), ['1', '2', '3', '4'])
  assert.equal(radio.state.radioLoading, true)
  assert.deepEqual(radio.requests.map(request => request.id), ['1'])

  radio.state.idx = 1
  radio.requests[0].resolve([
    track('1'), track('6'), track('3'), track('6'),
    track('9', 'kugou'), { ...track('7'), artists: null }, track('2'), track('5'),
  ])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['1', '2', '6', '3', '5', '4'])
  assert.deepEqual(radio.registered, ['6', '3', '2', '5'])
  assert.equal(radio.state.idx, 1)
  assert.equal(radio.state.radioLoading, false)
})

test('私人 FM 队尾只合并同账号新节目，暂停或停止时保留最后的操作', async t => {
  const setupPlayer = setup(t, [track('1')])
  const requests = []
  const finished = []
  const source = {
    load(signal) {
      const response = Promise.withResolvers()
      requests.push({ ...response, signal })
      return response.promise
    },
    finish(failed) { finished.push(failed) },
  }
  assert.equal(setupPlayer.radio.startPrivateFm([track('3'), track('2'), track('3')], source), true)
  assert.equal(setupPlayer.state.radioMode, 'private-fm')
  assert.deepEqual(setupPlayer.queueIds(), ['3', '2'])
  setupPlayer.radio.advanceAtTail(false)
  assert.equal(setupPlayer.state.idx > 0, true)
  setupPlayer.radio.advanceAtTail(true)
  setupPlayer.radio.advanceAtTail(false)
  assert.equal(requests.length, 1)
  setupPlayer.radio.cancelAdvance()
  const lastSelected = setupPlayer.state.idx
  requests[0].resolve([track('2'), track('4'), track('5'), track('9', 'kuwo')])
  await setImmediate()
  assert.equal(setupPlayer.state.idx, lastSelected)
  assert.deepEqual(setupPlayer.queueIds(), ['3', '2', '4', '5'])
  setupPlayer.radio.advanceAtTail(false)
  setupPlayer.radio.advanceAtTail(false)
  setupPlayer.radio.advanceAtTail(true)
  assert.equal(requests.length, 2)
  setupPlayer.radio.stop()
  assert.equal(requests[1].signal.aborted, true)
  requests[1].resolve([track('6')])
  await setImmediate()
  assert.equal(setupPlayer.state.radioMode, null)
  assert.deepEqual(setupPlayer.queueIds(), ['5'])
  assert.deepEqual(finished, [])
})

test('队尾连续点击下一首与媒体结束合并为一次晋位', async t => {
  const radio = setup(t, [track('1')])
  radio.radio.start()
  radio.radio.advanceAtTail(false)
  radio.radio.advanceAtTail(false)
  radio.radio.advanceAtTail(true)
  assert.deepEqual(radio.selections, [0])

  radio.requests[0].resolve([track('2'), track('3')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['1', '2', '3'])
  assert.deepEqual(radio.selections, [0, 1])
  assert.equal(radio.finishes, 0)
})

test('快速换种子、停止、替换队列均无法用迟到的旧推荐修改曲库或队列', async t => {
  const radio = setup(t, [track('1'), track('2')])
  radio.radio.start()
  radio.radio.start(1)
  assert.equal(radio.requests[0].signal.aborted, true)
  assert.equal(radio.state.radioSeed, 1)
  radio.requests[0].resolve([track('81')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['2', '1'])
  assert.deepEqual(radio.registered, [])

  radio.radio.stop()
  assert.equal(radio.requests[1].signal.aborted, true)
  radio.requests[1].resolve([track('82')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['2'])
  assert.equal(radio.state.radioLoading, false)

  radio.radio.start(0)
  radio.state.queue = [1]
  radio.requests[2].resolve([track('83')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['2'])
  assert.deepEqual(radio.registered, [])
  assert.equal(radio.state.radioOn, false)
  assert.equal(radio.state.radioLoading, false)
})

test('手动编辑优先，远端列表按顺序追加且不恢复移除的曲目', async t => {
  const radio = setup(t, [track('1'), track('2'), track('3'), track('4')])
  radio.radio.start()
  radio.state.queue.splice(1, 3, 3, 1)
  radio.radio.editedQueue(2, true)
  radio.requests[0].resolve([track('3'), track('5'), track('2'), track('6')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['1', '4', '2', '5', '6'])
  assert.deepEqual(radio.registered, ['5', '2', '6'])
})

test('平台失败时继续现有曲库，单曲空结果自然结束，其他平台沿用本机逻辑', async t => {
  const withFallback = setup(t, [track('1'), track('2')])
  withFallback.radio.start()
  withFallback.requests[0].reject(new Error('接口不可用'))
  await setImmediate()
  assert.deepEqual(withFallback.queueIds(), ['1', '2'])
  assert.equal(withFallback.state.radioOn, true)
  assert.equal(withFallback.state.radioLoading, false)

  const empty = setup(t, [track('10')])
  empty.radio.start()
  empty.radio.advanceAtTail(true)
  empty.requests[0].resolve([])
  await setImmediate()
  assert.deepEqual(empty.queueIds(), ['10'])
  assert.equal(empty.state.radioOn, false)
  assert.equal(empty.state.radioLoading, false)
  assert.equal(empty.finishes, 1)
  assert.deepEqual(empty.selections, [0])

  const local = setup(t, [track('20', 'kuwo'), track('21', 'kuwo')])
  local.radio.start()
  assert.deepEqual(local.queueIds(), ['20', '21'])
  assert.deepEqual(local.requests, [])
  assert.equal(local.state.radioLoading, false)
})

test('在等候在线结果时暂停或选歌只保留新节目，不自动跳到下一首', async t => {
  const radio = setup(t, [track('1')])
  radio.radio.start()
  radio.radio.advanceAtTail(true)
  radio.radio.cancelAdvance()
  radio.requests[0].resolve([track('2')])
  await setImmediate()
  assert.deepEqual(radio.queueIds(), ['1', '2'])
  assert.deepEqual(radio.selections, [0])
  assert.equal(radio.finishes, 0)
})
