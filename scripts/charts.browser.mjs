import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/charts.browser.mjs 使用真实 Chromium、播放器路由与可控制的公开榜单 API。
// --home-preview-only 核对首页双材质，设置 MIRAI_CHART_SCREENSHOTS 后另存首屏和榜单截图。
const platformNames = { netease: '网易云', kugou: '酷狗', kuwo: '酷我' }
const charts = { netease: ['3101', '3102'], kugou: ['8201'], kuwo: ['16'] }
const paths = []
const failures = []
const pending = new Map()
let failKuwo = false
let legacy = false
let homePreview
let slowPage
let browser
let server
let session
let sequence = 0

// 目录和曲目页保留真实可见字段，故意让排名不连续以捕捉本地排序回归。
function chart(platform, id) {
  return {
    id, title: `${platformNames[platform]}真实榜 ${id}`, coverUrl: '/images/pop-library.webp',
    description: '平台榜单说明与真实更新顺序', updateLabel: '平台更新于周五', trackCount: 23,
  }
}

// 构造能被播放器直接登记并尝试点播的排行榜歌曲。
function song(platform, id, title) {
  return { platform, id, title, artists: ['榜单歌手'], album: '榜单专辑', durationMs: 181000,
    coverUrl: null, sourceUrl: `https://example.test/${platform}/song/${id}` }
}

// 只在首页预览中使用本地插画和模拟曲目，覆盖中英文长短歌名、署名及不同时长。
const dailySamples = [
  ['夏日回声', '蓝色时刻', 'pop-radio', 212],
  ['Morning Light', 'June & Co.', 'pop-hero-whitehair', 193],
  ['下一站是海边', '七月放映室', 'pop-hero-tealtwin', 226],
  ['In the Night (Live in the Summer Studio)', 'Paper Skies', 'pop-boombox', 244],
  ['落日来信', '南风', 'pop-hero-mirai-blade', 158],
  ['Afterglow', 'Lumi', 'pop-hero', 203],
  ['蓝色星期天', '日落俱乐部', 'pop-hero-minttwin', 176],
  ['Last Train', 'The Dunes', 'pop-stage', 242],
]

// 截获公开音乐网关，独立提供视频、目录和榜单业务所需的最小响应。
function apiData(url) {
  const path = url.pathname.slice('/api/v1/'.length)
  if (path === 'platforms') return [200, Object.keys(charts)]
  if (path === 'platforms/recent-history') return [200, ['netease']]
  const [platform, section, id, action] = path.split('/')
  if (section !== 'charts') {
    if (section === 'playlists' && id === 'recommended') return [200, []]
    if (section === 'playlists' && /^\d+$/.test(id || '')) {
      const pageNum = Number(url.searchParams.get('pageNum') ?? 1)
      const pageSize = Number(url.searchParams.get('pageSize') ?? 20)
      const tracks = homePreview
        ? dailySamples.slice(0, homePreview.length === 2 ? 6 : 8).map(([title, artist, cover, duration], index) => ({
            ...song(platform, id + index, title), artists: [artist], durationMs: duration * 1000,
            coverUrl: '/images/' + cover + '.webp',
          }))
        : [song(platform, id + '1', '普通歌单曲目')]
      return [200, { platform, id, title: '普通歌单榜样本', coverUrl: null, pageNum, pageSize,
        total: tracks.length, tracks, sourceUrl: 'https://example.test/playlist' }]
    }
    if (section === 'tracks' && action === 'playback')
      return [200, { status: 'unavailable', url: null, bitrateKbps: null }]
    return [404, { detail: 'Not Found' }]
  }
  if (legacy) return [404, { detail: 'Not Found' }]
  if (platform === 'kuwo' && failKuwo) return [502, { detail: { code: 'upstream_error' } }]
  if (!id) return [200, { platform, charts: charts[platform].map(item => chart(platform, item)) }]
  if (action === 'periods') return [200, { platform, periods: platform === 'kugou' ? [
    { id: '882', label: '2026 年 48 期', isCurrent: true },
    { id: '881', label: '2026 年 47 期', isCurrent: false },
  ] : [] }]
  const pageNum = Number(url.searchParams.get('pageNum'))
  const pageSize = Number(url.searchParams.get('pageSize'))
  const periodId = platform === 'kugou' ? url.searchParams.get('periodId') || '882' : undefined
  const empty = platform === 'kuwo'
  const ranks = empty ? [] : periodId === '881' ? [4, 9] : pageNum === 1 ? [1, 7, 13] : [29, 42]
  const tracks = homePreview ?? ranks.map(rank => ({ rank, track: song(platform, `${id}${rank}`, `${platformNames[platform]}曲目 ${rank}`) }))
  return [200, { platform, chart: chart(platform, id), pageNum, pageSize,
    total: empty ? 0 : 23, hasMore: !empty && pageNum === 1 && periodId !== '881', tracks, periodId }]
}

// 通过 Chrome DevTools 管道执行真实页面行为，前端继续用自身请求和响应处理。
function send(method, params = {}, target = session) {
  const id = ++sequence
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} 超时`)) }, method === 'Page.navigate' ? 60_000 : 15_000)
    pending.set(id, packet => {
      clearTimeout(timer)
      pending.delete(id)
      if (packet.error) reject(new Error(`${method}: ${packet.error.message}`))
      else resolve(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target }) + '\0')
  })
}

// 根据夹具响应请求，允许模拟旧榜单页迟到以验证快速切换。
async function respond({ requestId, request }) {
  const url = new URL(request.url)
  const authorization = Object.keys(request.headers).some(name => name.toLowerCase() === 'authorization')
  paths.push({ path: url.pathname, periodId: url.searchParams.get('periodId'), page: url.searchParams.get('pageNum'), authorization })
  if (slowPage && url.pathname === '/api/v1/netease/charts/3102/tracks') {
    const held = slowPage
    slowPage = null
    held.started.resolve()
    await held.release.promise
  }
  const [status, data] = apiData(url)
  try {
    await send('Fetch.fulfillRequest', {
      requestId, responseCode: status,
      responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(data)).toString('base64'),
    })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier/.test(error.message)) throw error
  }
}

// 到浏览器渲染树读取文本与状态，避免查询内部 Vue 数据代替界面验收。
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

// 等待目标状态稳定出现，失败时报告实际界面文字。
async function wait(label, expression) {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (await evaluate(expression)) return
    await delay(60)
  }
  const location = await evaluate('location.href')
  const visible = await evaluate('document.body.innerText.slice(0, 1300)')
  throw new Error(`${label} · ${location}\n${visible}\n${failures.join('\n')}`)
}

// 使用真实指针点击所见控件，验证触发按钮、选项与分页均可命中。
async function click(expression) {
  const point = await evaluate(`(async () => {
    const el = ${expression}; if (!el) return null;
    el.scrollIntoView({block:'center', behavior:'instant'});
    await new Promise(requestAnimationFrame);
    const box = el.getBoundingClientRect();
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const target = document.elementFromPoint(x, y);
    return box.width && box.height ? { x, y, hit: el.contains(target), actual: target?.outerHTML.slice(0, 180) } : null;
  })()`)
  assert.ok(point, expression)
  assert.ok(point.hit, `${expression} 被 ${point.actual} 遮住`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: point.x, y: point.y })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: point.x, y: point.y })
}

// 发送完整真实键盘事件，验证菜单关闭后的焦点恢复。
async function press(key, code) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: code })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: code })
}

const select = value => `document.querySelector(${JSON.stringify(value)})`
const body = value => `document.body.innerText.includes(${JSON.stringify(value)})`
const platformButton = name => select(`[data-chart-platform] [data-slide-value="${name}"]`)
const rankText = scope => `[...document.querySelectorAll(${JSON.stringify(`${scope} [data-chart-rank]`)})].map(row => Number(row.dataset.chartRank || row.textContent.trim()))`
const chartPane = '[data-panel="charts"].active'

// 只有显式设置截图目录时保存双材质验收画面。
async function capture(name, area) {
  const output = process.env.MIRAI_CHART_SCREENSHOTS
  if (!output) return
  await delay(240)
  await mkdir(output, { recursive: true })
  // 宽窗首屏能放下整张榜单，窄窗等横幅收起后再居中，避免截到移动中的卡片。
  const clip = area && await evaluate(`(async () => {
    const card = ${area}
    if (innerWidth <= 640) {
      const banner = document.querySelector('[data-banner]')
      await Promise.allSettled((banner?.getAnimations() ?? []).filter(a => a instanceof CSSTransition).map(a => a.finished))
      card.scrollIntoView({ block: 'center', behavior: 'instant' })
    }
    await Promise.all([...card.querySelectorAll('img')].map(image => image.decode()))
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    const { x, y, width, height } = card.getBoundingClientRect()
    return { x: x - 10, y: y - 14, width: width + 20, height: height + 24, scale: 1 }
  })()`)
  const { data } = await send('Page.captureScreenshot', { format: 'png', clip, captureBeyondViewport: false })
  await writeFile(resolve(output, name + '.png'), Buffer.from(data, 'base64'))
}

// 按接口返回数量验证首页榜单，宽窗同高、窄窗收紧，名次仍以平台为准。
async function checkHomePreviews(origin) {
  const card = select('[data-home-chart]')
  const rows = "[...document.querySelectorAll('[data-home-chart] .chart-row')]"
  const picks = "[...document.querySelectorAll('.daily-tile .daily-rows .daily-row[data-tooltip]')]"
  const dailyFits = `${picks}.every(row => row.scrollWidth <= row.clientWidth + 1 &&
    ['.track-row-play', '.track-row-artists a', '.context-trigger'].every(selector =>
      row.querySelector(selector)?.getBoundingClientRect().width > 0))`
  // 展开与折叠共用一组操作，横幅收起后也不能把播放和详情挤出边界。
  const bannerFits = `(() => {
    const banner = document.querySelector('[data-banner]')?.getBoundingClientRect()
    const buttons = [...document.querySelectorAll('[data-banner] [data-banner-play], [data-banner] [data-open-daily]')]
    return banner && buttons.length === 2 && buttons.some(button => button.hasAttribute('data-banner-play')) &&
      buttons.some(button => button.hasAttribute('data-open-daily')) && buttons.every(button => {
      const box = button.getBoundingClientRect()
      return box.width > 0 && box.height > 0 && box.left >= banner.left - 1 && box.right <= banner.right + 1 &&
        box.top >= banner.top - 1 && box.bottom <= banner.bottom + 1
    })
  })()`
  const names = ['海风来信', '星河漫游', '夜色里的城市与远方', '雨后']
  const covers = ['pop-stage', 'pop-hero-pinkwave', 'pop-hero-minttwin', 'pop-library']
  const samples = names.map((title, index) => ({
    rank: [1, 2, 3, 7][index],
    track: { ...song('netease', String(1811 + index), title), coverUrl: '/images/' + covers[index] + '.webp',
      durationMs: [123000, 119000, 181000, 147000][index] },
  }))
  for (const style of ['frosted', 'liquid']) {
    const reduced = style === 'liquid'
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }] })
    for (const count of [4, 2, 1, 3, 0]) {
      homePreview = samples.slice(0, count)
      if (count === 3) homePreview[2] = { rank: 13, track: song('netease', '1840', names[2].repeat(5)) }
      await send('Emulation.setDeviceMetricsOverride', { width: 1660, height: 910, mobile: false, deviceScaleFactor: 1 })
      await send('Page.navigate', { url: `${origin}/?style=${style}&preview=${count}#/` })
      if (!count) {
        await wait('空榜只显示空态', `!!document.body && ${body('暂无榜单曲目。')} && !${rows}.length`)
        continue
      }
      await wait('首页保留实际名次', `${rankText('[data-home-chart]')}.join(',') === '${homePreview.map(item => item.rank).join(',')}'`)
      await wait('推荐与榜单内容就绪', `${picks}.length === ${count === 2 ? 6 : 8} &&
        ${rows}.every(row => row.querySelector('img')?.naturalWidth > 0)`)
      await evaluate('document.fonts.ready.then(() => true)')
      await wait('主打标题和操作只出现一次，今日曲目保留播放、歌手和更多入口', `
        ${select('[data-banner-title]')}.textContent.trim() === '今日主打歌单' &&
        ${select('#daily-tile-title')}.textContent.trim() === '今日曲目' &&
        !document.querySelector('.home-picks, .daily-tile .daily-cover, .daily-tile .daily-play') &&
        ${bannerFits} && ${dailyFits}`)
      const inside = `${rows}.every(row => row.scrollWidth <= row.clientWidth + 1 && row.offsetHeight >= 44) &&
        ${card}.scrollWidth <= ${card}.clientWidth + 1`
      await wait('宽窗榜单与每日推荐同高，标题不溢出', `${inside} &&
        ${card}.offsetHeight === document.querySelector('.daily-tile').offsetHeight`)
      if (count <= 2) {
        assert.ok(await evaluate(`${rows}.every(row => row.querySelector('img').offsetWidth >= 110 &&
          row.offsetTop === ${rows}[0].offsetTop)`), '短榜并排展示大封面')
      } else {
        assert.ok(await evaluate(`${rows}.every((row, i, list) => row.offsetHeight <= 80 &&
          (!i || Math.abs(row.getBoundingClientRect().top - list[i - 1].getBoundingClientRect().bottom) < 1))`), '榜单行之间没有分散的空白')
      }
      await capture(`home-chart-${style}-${count}`, card)
      if (count === 4) {
        await send('Emulation.setDeviceMetricsOverride', { width: 1354, height: 854, mobile: false, deviceScaleFactor: 1 })
        await wait('常用窗口的横幅和今日曲目完整显示', `${bannerFits} && ${dailyFits} &&
          ${picks}.every(row => row.querySelector('img')?.naturalWidth > 0) &&
          ${select('[data-banner] .banner-landscape')}?.naturalWidth > 0`)
        // 模拟收起正在播放面板的首屏，检查两个列表每一行的封面基线。
        await evaluate(`${select('[data-np-toggle][aria-expanded="true"]')}?.click()`)
        await wait('收起播放面板后每日曲目与榜单逐行对齐', `${bannerFits} && ${dailyFits} &&
          ${rows}.every((row, i) => Math.abs(row.querySelector('img').getBoundingClientRect().top -
            ${picks}[i * 2].querySelector('img').getBoundingClientRect().top) < 2)`)
        await wait('心动与雷达的操作在首屏播放栏上方', `['.hb-action', '.radar-action'].every(selector =>
          document.querySelector(selector)?.getBoundingClientRect().bottom <=
            document.querySelector('.win-bottom').getBoundingClientRect().top)`)
        await capture(`home-${style}-1354`)
      }
      await send('Emulation.setDeviceMetricsOverride', { width: 410, height: 800, mobile: false, deviceScaleFactor: 1 })
      await wait('窄窗横幅与曲目操作仍在内容区内', `${bannerFits} && ${dailyFits}`)
      if (count === 4) await capture(`home-${style}-410`)
      if (count === 4) {
        // 先越过收起阈值，再回到展开阈值上方，让迷你条完整出现在截图中。
        await evaluate("document.querySelector('main.main').scrollTop = 90")
        await wait('折叠后保留整单播放和查看入口', `!!document.querySelector('main.compact') &&
          !document.querySelector('[data-banner]').getAnimations().some(animation => animation.transitionProperty === 'height') &&
          ${bannerFits}`)
        await evaluate("document.querySelector('main.main').scrollTop = 16")
        await capture(`home-${style}-compact`)
      }
      await evaluate(`${card}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
      await wait('窄窗榜单按实际首数收起，标题与时长不越界', `${inside} &&
        ${card}.offsetHeight <= 90 + 66 * ${count} &&
        ${rows}.every((row, index, list) => !index || row.offsetTop > list[index - 1].offsetTop)`)
      if (count <= 2) await capture(`home-chart-narrow-${style}-${count}`, card)
      if (count === 2) {
        await evaluate(`${select('[data-open-charts]')}.focus()`)
        await press('Tab', 9)
        await wait('键盘进入首行时浮现播放图标', `document.activeElement === ${rows}[0] &&
          getComputedStyle(${rows}[0].querySelector('.chart-play')).opacity === '1'`)
        if (reduced) assert.equal(await evaluate(`getComputedStyle(${rows}[0].querySelector('.chart-play')).transitionDuration`), '0s')
      }
    }
  }
  homePreview = undefined
  console.log('首页通过双材质、横幅收展、6 和 8 首日推、0 到 4 首榜单、缺失封面及长标题宽窄窗回归。')
}

// 验证原有中文榜单流程，沿用中文控件及真实键盘操作。
async function checkCharts(origin) {
  await send('Page.navigate', { url: `${origin}/?style=frosted#/` })
  await wait('首页显示平台实际排名', `${rankText('[data-home-chart]')}.join(',') === '1,7,13'`)
  assert.equal(await evaluate(`${select('[data-home-chart]')}.innerText.includes('普通歌单曲目')`), false)
  const main = select('main.main')
  const homeContent = select('.home-content')
  const searchPanel = select('[data-panel="search"].active')
  const routeEffects = select('main.route-motion, main > .player-route-enter-active, main > .player-route-leave-active')
  const homeTop = await evaluate(`(() => { const m = ${main}; m.scrollTop = 460; return m.scrollTop })()`)
  assert.ok(homeTop > 200, '首页有可恢复的实际滚动距离')
  const homeReads = () => paths.filter(item => /\/playlists\/|\/charts(?:\/|$)/.test(item.path)).length
  const firstReads = homeReads()
  await evaluate(`window.cachedRouteHome = ${homeContent}`)
  await click(select('[data-nav="library"]'))
  await wait('音乐库从自己的起点进入', `!!${select('[data-panel="library"].active')} && ${main}.scrollTop === 0`)
  assert.equal(await evaluate(`!!${routeEffects}`), false, '页面切换没有路由层过渡')
  await click(select('[data-nav="home"]'))
  await wait('首页恢复内容与纵向位置', `${rankText('[data-home-chart]')}.length === 3 && ${main}.scrollTop === ${homeTop}`)
  assert.equal(await evaluate(`${homeContent} === window.cachedRouteHome`), true, '返回时复用已挂载的首页')
  assert.equal(homeReads(), firstReads, '回到首页没有重新读取推荐、精选或榜单')
  await evaluate(`${select('[data-nav="search"]')}.click(); ${select('[data-nav="home"]')}.click()`)
  await delay(250)
  assert.ok(await evaluate(`location.hash === '#/' && ${main}.scrollTop === ${homeTop}`), '连续点击以最后一次导航为准')
  await evaluate(`${select('[data-nav="search"]')}.click()`)
  await wait('搜索页成为可交互的活动页', `!!${searchPanel} && !${searchPanel}.closest('[inert]')`)
  assert.equal(await evaluate(`!!${routeEffects}`), false, '搜索页无需等待路由层过渡')
  await evaluate(`${select('[data-nav="home"]')}.click()`)
  await wait('折返首页恢复缓存页的交互与位置', `location.hash === '#/' && ${homeContent} === window.cachedRouteHome &&
    !${homeContent}.closest('[inert]') && ${main}.scrollTop === ${homeTop}`)
  await evaluate(`${select('[data-open-daily]')}.click()`)
  await wait('每日推荐详情完成切换', `!!${select('[data-panel="daily"] [data-pl-name]')}`)
  await click(select('[data-nav-back]'))
  await wait('从每日推荐返回后恢复首页内容与位置', `${rankText('[data-home-chart]')}.length === 3 && ${main}.scrollTop === ${homeTop}`)
  assert.equal(homeReads(), firstReads, '日推与首页共用已有数据')
  await evaluate(`${select('[data-home-chart] .chart-row')}.click()`)
  const opener = select('.win-bottom [data-stage-toggle]')
  const closer = select('.fs-top [data-stage-toggle]')
  await wait('已选曲目可以打开全屏', `${opener}?.matches(':enabled')`)
  await evaluate(`window.cachedHome = ${select('.home-content')}; ${main}.scrollTop = ${homeTop}`)
  await click(opener)
  await wait('全屏独占交互，首页保持挂载', `!!${select('.fs-open .win-body[inert]')} &&
    document.activeElement === ${closer} && window.cachedHome.isConnected`)
  await evaluate(`window.cachedStage = ${select('[data-fs]')}; ${select('[data-nav="home"]')}.focus()`)
  assert.ok(await evaluate(`document.activeElement === ${closer}`), '后台入口不能抢走全屏焦点')
  await press('Escape', 27)
  await wait('退出全屏回到原来的首页位置和入口', `document.activeElement === ${opener} &&
    !${select('.win-body')}.inert && ${main}.scrollTop === ${homeTop} && ${select('.home-content')} === window.cachedHome`)
  await evaluate(`${opener}.click(); ${closer}.click(); ${opener}.click()`)
  await wait('快速开关复用舞台且最后一次打开生效', `!!${select('.fs-open:not(.fs-closing)')} &&
    ${select('[data-fs]')} === window.cachedStage && document.activeElement === ${closer}`)
  await press('Escape', 27)
  await wait('再次退出全屏仍保留首页滚动', `document.activeElement === ${opener} && ${main}.scrollTop === ${homeTop}`)
  assert.equal(homeReads(), firstReads, '全屏往返不重复加载首页数据')
  await evaluate(`${select('[data-open-charts]')}.click()`)
  await wait('点开完整榜单', `location.hash.endsWith('/charts/netease/3101') && ${rankText(chartPane)}.join(',') === '1,7,13'`)
  await capture('chart-frosted')
  await click(select(`${chartPane} [aria-label="下一页"]`))
  await wait('下一页保留真正排名', `${rankText(chartPane)}.join(',') === '29,42'`)
  assert.ok(paths.some(item => item.path.endsWith('/netease/charts/3101/tracks') && item.page === '2'))

  const held = { started: Promise.withResolvers(), release: Promise.withResolvers() }
  slowPage = held
  await click(select('[data-chart-select] button'))
  await wait('榜单选项显示', `!!${select('[role="option"]')}`)
  await click(`[...document.querySelectorAll('[role="option"]')].find(option => option.textContent.includes('3102'))`)
  await held.started.promise
  await click(platformButton('kugou'))
  await wait('切换到酷狗当前榜单', `${body('酷狗真实榜 8201')} && ${rankText(chartPane)}.join(',') === '1,7,13'`)
  held.release.resolve()
  await wait('迟到的网易云榜单没有覆盖酷狗', `${body('酷狗真实榜 8201')} && !${body('网易云真实榜 3102')}`)
  const periodTrigger = select('[data-chart-period] button')
  await wait('酷狗显示官方期次入口', `!!${periodTrigger}`)
  await click(select(`${chartPane} [aria-label="下一页"]`))
  await wait('同一期翻页内容完成', `${rankText(chartPane)}.join(',') === '29,42'`)
  assert.ok(paths.some(item => item.path.endsWith('/kugou/charts/8201/tracks') && item.page === '2' && item.periodId === '882'))
  const chartReads = paths.filter(item => item.path.includes('/kugou/charts')).length
  await click(select('[data-nav="connect"]'))
  await wait('离开榜单进入内容导入', `!!${select('[data-panel="connect"].active')}`)
  await click(select('[data-nav-back]'))
  await wait('返回榜单保留第二页', `${rankText(chartPane)}.join(',') === '29,42'`)
  assert.equal(paths.filter(item => item.path.includes('/kugou/charts')).length, chartReads)
  await click(select('[data-nav-fwd]'))
  await wait('标题栏前进到内容导入', `!!${select('[data-panel="connect"].active')}`)
  await evaluate('history.back()')
  await wait('浏览器后退与标题栏使用相同历史', `${rankText(chartPane)}.join(',') === '29,42'`)
  await click(periodTrigger)
  await wait('历史期次菜单显示', `!!${select('[role="listbox"]')} && ${body('2026 年 47 期')}`)
  await press('Escape', 27)
  await wait('关闭期次菜单恢复触发器焦点', `document.activeElement === ${periodTrigger}`)
  await click(periodTrigger)
  await click(`[...document.querySelectorAll('[role="option"]')].find(option => option.textContent.includes('47 期'))`)
  await wait('历史榜单独立回到第一页', `location.hash.includes('period=881') && ${rankText(chartPane)}.join(',') === '4,9'`)

  failKuwo = true
  await click(platformButton('kuwo'))
  await wait('单个平台目录失败有重试', body('榜单目录读取失败。'))
  failKuwo = false
  await click(`[...document.querySelectorAll('${chartPane} button')].find(button => button.textContent.trim() === '重试')`)
  await wait('酷我有效的空榜单不冒充普通歌单', body('该期暂无可显示的曲目。'))
  assert.equal(await evaluate(`${rankText(chartPane)}.length`), 0)

  await send('Emulation.setDeviceMetricsOverride', { width: 960, height: 700, mobile: false, deviceScaleFactor: 1 })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await send('Page.navigate', { url: `${origin}/?style=liquid#/charts/kugou/8201?period=881` })
  await wait('液态玻璃窄窗可打开历史榜单', `!!${select('.liquid-win')} && ${rankText(chartPane)}.join(',') === '4,9'`)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'))
  await capture('chart-liquid')

  await evaluate(`location.hash = '/discovery/netease/2151'`)
  const detailRows = select('[data-panel="discovery"].active .trow')
  const detailReads = () => paths.filter(item => item.path.endsWith('/netease/playlists/2151')).length
  await wait('打开公开歌单详情', `!!${detailRows}`)
  const initialDetailReads = detailReads()
  await click(select('[data-nav="library"]'))
  await wait('减动模式切换音乐库', `!!${select('[data-panel="library"].active')}`)
  assert.equal(await evaluate(`${main}.getAnimations().length`), 0)
  await click(select('[data-nav-back]'))
  await wait('返回已读公开歌单', `!!${detailRows}`)
  assert.equal(detailReads(), initialDetailReads, '近期打开的完整歌单直接复用')
  await click(select('[data-nav="library"]'))
  await wait('离开详情后模拟缓存过期', `!!${select('[data-panel="library"].active')}`)
  await evaluate('const originalNow = Date.now; Date.now = () => originalNow() + 6 * 60_000')
  await click(select('[data-nav-back]'))
  await wait('过期后重新读完公开歌单', `!!${detailRows}`)
  assert.equal(detailReads(), initialDetailReads + 1)

  legacy = true
  await send('Page.navigate', { url: `${origin}/?style=liquid#/` })
  await wait('旧网关明确显示没有榜单', body('当前音乐服务暂未提供榜单。'))
  assert.equal(await evaluate(`${rankText('[data-home-chart]')}.length`), 0)
  assert.equal(await evaluate(`${select('[data-home-chart]')}.innerText.includes('普通歌单曲目')`), false)
  assert.equal(paths.filter(item => item.path.includes('/charts')).some(item => item.authorization), false)
  console.log('榜单浏览器验证通过：真实名次、分页、历史、切换、失败重试、空态、双材质与旧网关。')
  legacy = false
}

// 加载真实英语偏好，核对榜单与最近播放的无障碍文案和平台原文字段。
async function checkFeatureLanguage(origin) {
  await send('Page.navigate', { url: `${origin}/?style=liquid&lang=en#/charts/kugou/8201?period=881` })
  await wait('英文榜单保留平台原标题和期次', `document.documentElement?.lang === 'en'
    && ${select('#charts-title')}?.textContent.trim() === 'Charts'
    && ${select('[data-chart-platform]')}?.getAttribute('aria-label') === 'Chart platform'
    && ${select('[data-chart-title]')}?.textContent === '酷狗真实榜 8201'
    && ${select('[data-chart-updated]')}?.textContent.includes('2026 年 47 期')
    && ${select('[data-chart-updated]')}?.textContent.includes('23 tracks')
    && ${select(chartPane + ' .track-table-title')}?.textContent === 'Title'`)
  await evaluate('location.hash = "/charts/kugou/8201"')
  await wait('英文分页使用独立可访问名称', `!!${select(chartPane + ' [aria-label="Song pages"] [aria-label="Next page"]')}`)

  await evaluate('location.hash = "/recent"')
  const recent = '[data-panel="recent"].active'
  await wait('英文最近播放显示本机历史空态和操作', `${select(recent)}?.innerText.includes('No listening history yet.')
    && ${select(recent + ' [data-clear-recent]')}?.textContent.trim() === 'Clear history'
    && !!${select(recent + ' [aria-label="Sort history"]')}`)
  await evaluate('location.hash = "/charts/kugou/8201"')
  await wait('英文榜单恢复可点播的原页', `!!${select(chartPane + ' [data-chart-tracks] .track-row-play')}`)
  assert.ok(await evaluate('document.documentElement.scrollWidth <= innerWidth'))
  console.log('英文功能页校验通过，覆盖榜单与最近播放。')
}

try {
  let origin = process.env.MIRAI_CHART_ORIGIN || 'http://127.0.0.1:1420'
  if (!process.env.MIRAI_CHART_ORIGIN &&
    !(await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1400) }).then(res => res.ok, () => false))) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/chart-browser-vite-cache', server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = `http://127.0.0.1:${server.httpServer.address().port}`
  }
  await mkdir('.tmp', { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/chart-browser-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--remote-debugging-pipe',
    '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  browser.on('error', error => failures.push(String(error)))
  const closed = once(browser, 'close')
  let remainder = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const parts = (remainder + chunk).split('\0')
    remainder = parts.pop()
    for (const packet of parts.map(JSON.parse)) {
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => failures.push(String(error)))
      if (packet.method === 'Runtime.exceptionThrown') failures.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })
  try {
    const { browserContextId } = await send('Target.createBrowserContext')
    const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 840, mobile: false, deviceScaleFactor: 1 })
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
      const query = new URL(location.href).searchParams;
      const glassStyle = query.get('style') || 'frosted';
      const language = query.get('lang') || 'zh-CN';
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({version:1, settings:{glassStyle, language, weather:false, autoUpdate:false}}));
    }` })
    if (process.argv.includes('--home-preview-only')) await checkHomePreviews(origin)
    else {
      if (!process.argv.includes('--language-only')) await checkCharts(origin)
      await checkFeatureLanguage(origin)
    }
    assert.deepEqual(failures, [])
  } finally {
    browser.kill()
    await closed
  }
} finally {
  await server?.close()
}
