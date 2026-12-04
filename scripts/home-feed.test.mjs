import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

// 在内存构建首页读取器和 Vue 的响应式实现，把网络替换为可控的异步请求。
async function loadHomeFeeds() {
  const entry = fileURLToPath(new URL('../src/pages/index/use-home-feed.ts', import.meta.url))
  const [bundle] = await build({
    configFile: false,
    logLevel: 'silent',
    resolve: { alias: { '@': fileURLToPath(new URL('../src/', import.meta.url)) } },
    plugins: [{
      name: 'home-feed-fixture',
      transform(code, id) {
        if (id.replaceAll('\\', '/') === entry.replaceAll('\\', '/'))
          return code + "\nexport { effectScope, nextTick, shallowRef } from 'vue'\nexport { HttpError } from '@/utils/http'"
      },
      load(id) {
        const path = id.replaceAll('\\', '/')
        if (path.endsWith('/src/api/index.ts')) return `
          export const getRecommendedPlaylists = (...args) => globalThis.homeTestApi.recommend(...args)
          export const getPopularPlaylists = (...args) => globalThis.homeTestApi.popular(...args)`
        if (path.endsWith('/src/api/charts.ts')) return `
          export const getCharts = (...args) => globalThis.homeTestApi.charts(...args)
          export const getChartTracks = (...args) => globalThis.homeTestApi.tracks(...args)
          export const chartRouteUnavailable = () => false`
        if (path.endsWith('/src/utils/http.ts')) return 'export class HttpError extends Error {}'
      },
    }],
    build: { write: false, lib: { entry, formats: ['es'] } },
  })
  const code = bundle.output.find(item => item.type === 'chunk' && item.isEntry).code
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
}

test('首页复访、空结果、跨平台、日期或身份失效以及离页取消', async t => {
  const { useHomeFeed, effectScope, nextTick, shallowRef, HttpError, readHomeRecommendations, readHomeChart } = await loadHomeFeeds()
  const visible = shallowRef(true)
  const platform = shallowRef('netease')
  const period = shallowRef('第一期')
  const calls = []
  const scope = effectScope()
  t.after(() => scope.stop())
  // 每次请求可独立完成，验证取消后迟到的响应无法覆盖新来源。
  const feed = scope.run(() => useHomeFeed(period, platform, visible, (source, signal) => {
    const request = Promise.withResolvers()
    calls.push({ source, signal, ...request })
    return request.promise
  }))
  assert.equal(calls.length, 1)
  calls[0].resolve([])
  await setImmediate()
  assert.deepEqual(feed.data, [])
  visible.value = false
  await nextTick()
  visible.value = true
  await nextTick()
  assert.equal(calls.length, 1)
  assert.equal(feed.loading, false)
  platform.value = 'kuwo'
  await nextTick()
  assert.equal(feed.data, undefined)
  assert.equal(calls.length, 2)
  platform.value = 'netease'
  await nextTick()
  assert.equal(calls[1].signal.aborted, true)
  calls[1].resolve(['迟到的酷我数据'])
  await setImmediate()
  assert.deepEqual(feed.data, [])
  assert.equal(calls.length, 2)
  visible.value = false
  await nextTick()
  period.value = '第二期或新授权'
  await nextTick()
  assert.equal(feed.data, undefined)
  assert.equal(calls.length, 2)
  visible.value = true
  await nextTick()
  calls[2].reject(new Error('暂时离线'))
  await setImmediate()
  assert.equal(feed.failed, true)
  feed.retry++
  await nextTick()
  assert.equal(feed.loading, true)
  calls[3].resolve(['新推荐'])
  await setImmediate()
  assert.deepEqual(feed.data, ['新推荐'])
  assert.equal(feed.failed, false)

  const signal = new AbortController().signal
  const unsupported = Object.assign(new HttpError('旧服务'), { status: 422 })
  globalThis.homeTestApi = {
    recommend: async () => { throw unsupported },
    charts: async () => [],
    tracks: () => assert.fail('空榜单应跳过曲目请求'),
  }
  t.after(() => { delete globalThis.homeTestApi })
  assert.equal(await readHomeRecommendations('netease', signal), null)
  globalThis.homeTestApi.recommend = async () => [{ title: '错误数据' }]
  await assert.rejects(readHomeRecommendations('netease', signal), /无效/)
  assert.equal((await readHomeChart('netease', signal)).phase, 'empty')
})

test('全屏覆盖时延后新读取，保留有效在途请求，更换账号或离页时取消失效请求', async t => {
  const { useHomeFeed, effectScope, nextTick, shallowRef } = await loadHomeFeeds()
  const scope = effectScope()
  t.after(() => scope.stop())
  const period = shallowRef('今天|账号甲')
  const routeActive = shallowRef(true)
  const covered = shallowRef(true)
  const calls = []
  const feed = scope.run(() => useHomeFeed(period, 'netease', routeActive, (_source, signal) => {
    const pending = Promise.withResolvers()
    calls.push({ ...pending, signal })
    return pending.promise
  }, covered))
  assert.equal(calls.length, 0)
  covered.value = false
  await nextTick()
  covered.value = true
  await nextTick()
  assert.equal(calls[0].signal.aborted, false)
  calls[0].resolve(['账号甲推荐'])
  await setImmediate()
  assert.deepEqual(feed.data, ['账号甲推荐'])
  covered.value = false
  await nextTick()
  assert.equal(calls.length, 1)

  covered.value = true
  period.value = '今天|账号乙'
  await nextTick()
  assert.equal(feed.data, undefined)
  assert.equal(calls.length, 1)
  covered.value = false
  await nextTick()
  assert.equal(calls.length, 2)
  covered.value = true
  await nextTick()
  period.value = '明天|账号丙'
  await nextTick()
  assert.equal(calls[1].signal.aborted, true)
  calls[1].resolve(['迟到的账号乙推荐'])
  await setImmediate()
  assert.equal(feed.data, undefined)
  assert.equal(calls.length, 2)
  covered.value = false
  await nextTick()
  assert.equal(calls.length, 3)
  routeActive.value = false
  await nextTick()
  assert.equal(calls[2].signal.aborted, true)
})
