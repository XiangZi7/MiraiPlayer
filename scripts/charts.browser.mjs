import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/charts.browser.mjs 使用真实 Chromium、播放器路由与可控制的公开榜单 API。
const platformNames = { netease: '网易云', kugou: '酷狗', kuwo: '酷我' }
const charts = { netease: ['3101', '3102'], kugou: ['8201'], kuwo: ['16'] }
const paths = []
const failures = []
const pending = new Map()
let failScene = false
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

// 截获公开音乐网关，独立提供视频、目录和榜单业务所需的最小响应。
function apiData(url) {
  const path = url.pathname.slice('/api/v1/'.length)
  if (path === 'platforms') return [200, Object.keys(charts)]
  if (path === 'platforms/recent-history') return [200, ['netease']]
  const [platform, section, id, action] = path.split('/')
  // 电台测试独立拦截公开歌单，验证分类编号与关键词走不同入口。
  if (process.argv.includes('--scene-only')) {
    if (path === 'platforms/playlist-search') return [200, ['netease']]
    if (path === 'netease/playlists/filters')
      return [200, { platform, categories: [{label:'学习',value:'study'}, {label:'运动',value:'run'}] }]
    if (path === 'netease/search/playlists' || path === 'netease/playlists/popular') {
      const term = url.searchParams.get('category') || url.searchParams.get('q')
      const code = { '夜驾':'931', study:'932', '放空':'933', run:'934', '助眠':'935' }[term]
      if (code === '933' && failScene) return [502, {detail:'test outage'}]
      const playlists = !code || code === '934' ? [] : [{id:code, title:term+'精选', trackCount:12}]
      if (term==='夜驾') playlists.push({id:'939',title:'其他歌单',trackCount:8})
      return [200, { platform, pageNum:1, playlists }]
    }
    if (section==='playlists' && /^93\d$/.test(id)) {
      const tracks=Array.from({length:10},(_,i)=>song(platform, id + i, '场景 ' + id + ' 曲目 ' + i))
      tracks[0].metadataUnavailable = true
      tracks[1].title = tracks[2].title
      tracks[9].title = '很长的真实曲目标题'.repeat(15)
      return [200, {platform, id, pageNum:1, tracks}]
    }
  }
  if (section !== 'charts') {
    if (section === 'playlists' && id === 'recommended') {
      if (!homePreview) return [200, []]
      // 超过旧版首屏八张的分界，并重复第一张，验证不拆出第二组也不吞掉尾部歌单。
      const cards = Array.from({ length: 10 }, (_, i) => ({
        id: String(9210 + i), title: ['独立现场', '海风来信', '今日新声', '夏夜'][i] ?? '歌单 ' + (i + 1),
        coverUrl: '/images/' + ['private-fm.jpg', 'pop-stage.webp', 'pop-library.webp', 'pop-radio.webp'][i % 4],
        trackCount: 6,
      }))
      return [200, [...cards.slice(0, 8), cards[0], ...cards.slice(8)]]
    }
    if (section === 'playlists' && /^\d+$/.test(id || '')) {
      const pageNum = Number(url.searchParams.get('pageNum') ?? 1)
      const pageSize = Number(url.searchParams.get('pageSize') ?? 20)
      // 预览测试保留六首日推，首页只展示前四首。
      const tracks = homePreview
        ? Array.from({ length: 6 }, (_, i) => song(platform, id + i, '推荐歌曲 ' + (i + 1)))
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
  if (url.search === '?slow-cover') {
    await delay(540)
    await send('Fetch.continueRequest', { requestId }).catch(error => {
      if (!/Invalid InterceptionId|No resource with given identifier/.test(error.message)) throw error
    })
    return
  }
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

// 从无主题偏好的旧存档进入经典版，验证真实设置入口、取消、保存和刷新后的选择。
async function checkInterfaceThemes(origin, style) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1354, height: 856, mobile: false, deviceScaleFactor: 1 })
  await send('Page.navigate', { url: `${origin}/?style=${style}&theme=default#/` })
  const classic = "!!document.querySelector('.player-classic .daily-tile') && !!document.querySelector('.classic-banner') && !!document.querySelector('.sidebar .brand') && !!document.querySelector('.chart-tile')"
  const magazine = "!!document.querySelector('.player-shell .magazine-deck') && !!document.querySelector('.magazine-banner')"
  const gear = select('.windows-titlebar [data-titlebar-settings]')
  const tab = select('.settings-sidebar [data-slide-value="appearance"]')
  const save = select('.settings-main footer .main-chips button.on')
  const cancel = select('.settings-main footer .main-chips button:first-child')
  await wait('旧存档默认显示经典首页和右上角的设置', classic + ' && !!' + gear)
  await wait('经典版使用深色主区域及单独的歌曲榜单', `getComputedStyle(document.querySelector('main.main')).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
    document.querySelectorAll('[data-banner-spectrum]').length === 1 && !document.querySelector('.magazine-deck')`)
  await capture('home-classic-' + style)
  // 切换草稿不能提前写回，点保存才切换主窗口。
  async function choose(theme, commit) {
    await click(gear)
    await wait('设置分类就绪', '!!' + tab)
    await click(tab)
    const choice = select('input[name="interfaceTheme"][value="' + theme + '"]')
    await wait('主题选择就绪', '!!' + choice + ' && !' + save + '.disabled')
    await click(choice + '.closest("label")')
    await wait('选中主题草稿', choice + '.checked')
    await click(commit ? save : cancel)
  }
  await choose('magazine', false)
  await wait('取消仍为经典首页', classic)
  await choose('magazine', true)
  await wait('应用后进入杂志版', magazine)
  await send('Page.navigate', { url: origin + '/?theme=restore#/' })
  await wait('重新读取本地主题和玻璃偏好', magazine + " && location.search==='?theme=restore' && !!document.querySelector('." + (style === 'liquid' ? 'liquid-win' : 'glass-win') + "')")
  await choose('classic', true)
  await wait('从杂志切回经典', classic)
  for (const width of [1354, 760, 410]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 730, mobile: false, deviceScaleFactor: 1 })
    await wait('设置和原生窗口按钮不重叠', `(() => {
      const gear = ${gear}.getBoundingClientRect()
      const controls = document.querySelector('.titlebar-window-controls').getBoundingClientRect()
      return gear.width >= 30 && gear.right < controls.left && Math.abs(innerWidth - controls.right) <= 1
    })()`)
  }
}

// 标题栏留足搜索框上下间距，按钮的悬停色块收在热区内，右上角仍可命中关闭键。
async function checkWindowControlSpacing(style) {
  const close = select('.titlebar-window-controls button:last-child')
  const bar = select('.windows-titlebar')
  for (const width of [1354, 900, 760, 641, 410]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 856, mobile: false, deviceScaleFactor: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: width - 1, y: 1 })
    await wait('窗口操作保留贴边热区，颜色与搜索框居中对齐', `(() => {
      const rect = ${bar}.getBoundingClientRect()
      const search = ${bar}.querySelector('.chrome-search').getBoundingClientRect()
      const button = ${close}
      const paint = getComputedStyle(button, '::before')
      return rect.height === 48 && search.height === 32 &&
        Math.abs(search.top - rect.top - 8) <= 1 &&
        button.contains(document.elementFromPoint(innerWidth - 1, 1)) &&
        paint.width === (innerWidth > 640 ? '36px' : '30px') &&
        (!matchMedia('(prefers-reduced-motion: reduce)').matches || paint.transitionDuration === '0s') &&
        paint.height === '32px' && paint.backgroundColor === 'rgb(196, 43, 28)' &&
        getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)'
    })()`)
    if (width === 1354) await capture('window-hover-' + style)
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 16 })
  await send('Emulation.setDeviceMetricsOverride', { width: 1354, height: 856, mobile: false, deviceScaleFactor: 1 })
  await wait('移出关闭键后悬停色消失', `getComputedStyle(${close}, '::before').backgroundColor === 'rgba(0, 0, 0, 0)'`)
}

// 从搜索页直达和连续切换都应保留相同的公共栏、背景及播放面板状态。
async function checkPlayerShell(origin, style) {
  const routes = ['search', 'library', 'connect', 'home']
  await send('Emulation.setDeviceMetricsOverride', { width: 1354, height: 856, mobile: false, deviceScaleFactor: 1 })
  await send('Page.navigate', { url: `${origin}/?style=${style}#/search` })
  await wait('直达搜索显示公共栏', "!!document.querySelector('.player-brand')?.offsetHeight && !!document.querySelector('[data-panel=search].active')")
  const geometry = `(() => {
    const box = selector => {
      const {x,y,width,height} = document.querySelector(selector).getBoundingClientRect()
      return [x,y,width,height]
    }
    return ['.windows-titlebar', '.player-brand', '.chrome-search', '.sidebar', '[data-titlebar-settings]', '.win-bottom'].map(box)
  })()`
  await checkWindowControlSpacing(style)
  const initial = await evaluate(geometry)
  const toggle = select('[data-np-toggle]')
  for (const route of routes) {
    if (route !== 'search') await click(select('[data-nav="' + route + '"]'))
    await wait(route + ' 高亮框与按钮居中对齐', `(() => {
      const active = document.querySelector('.sidebar .navitem.on')
      if (active?.dataset.nav !== '${route}' || !document.querySelector('${route === 'home' ? '.home-content' : '[data-panel="' + route + '"].active'}')) return false
      const button = active.getBoundingClientRect()
      const pill = document.querySelector('.sidebar [data-pill]').getBoundingClientRect()
      return Math.abs(button.top-pill.top)<1 && Math.abs(button.bottom-pill.bottom)<1 &&
        document.querySelector('.windows-titlebar [data-titlebar-settings]').offsetWidth > 0 &&
        !document.querySelector('.sidebar-settings') &&
        ['.windows-titlebar', '.sidebar', 'main.main'].every(selector => {
          const style = getComputedStyle(document.querySelector(selector))
          return style.backgroundColor==='rgba(0, 0, 0, 0)' && style.backgroundImage==='none'
        })
    })()`)
    assert.deepEqual(await evaluate(geometry), initial, route + ' 切换不改变公共控件位置')
    assert.equal(await evaluate(`${toggle}.getAttribute('aria-expanded')`), 'false')
    await capture('shell-' + style + '-' + route)
  }
  await click(toggle)
  await click(select('[data-nav="search"]'))
  await wait('右栏展开偏好跨路由保留', `!!document.querySelector('[data-panel=search].active') && ${toggle}.getAttribute('aria-expanded')==='true'`)
  await click(toggle)
}

// 从默认日推进入平台榜单，不绕过实际的切换入口。
async function showHomeCharts() {
  await wait('默认展示今日曲目', "document.querySelector('[data-daily-tab]')?.getAttribute('aria-pressed')==='true'")
  await evaluate("document.querySelector('[data-chart-tab]').click()")
}

// 只替换隔离窗口中的曲目元数据，验证真实图片解码、连续切换和减少动态效果。
async function checkBackdrop(samples, reduced) {
  const covers = samples.map(({ track }) => track.coverUrl)
  const tracks = [...samples.map(({ track }) => track),
    { ...song('netease', '1999', '慢封面'), coverUrl: '/images/pop-stage.webp?slow-cover' }]
  await evaluate(`(async () => {
    const { usePlayerStore } = await import('/src/stores/player.ts')
    const store = usePlayerStore()
    const indices = store.registerCatalogTracks(${JSON.stringify(tracks)})
    window.selectCover = index => { store.state.idx = indices[index] }
    window.selectCover(0)
  })()`)
  const layers = "Array.from(document.querySelectorAll('.cover-backdrop'))"
  const bar = select('.win-bottom')
  const tint = `getComputedStyle(${bar}).backgroundColor`
  const fading = `${bar}.getAnimations().some(a => a.transitionProperty === 'background-color')`
  // 取色和背景解码各自异步完成，核对最后实际呈现的曲目，避免慢图回写旧颜色。
  const tinted = index => `import('/src/services/player/artwork-color.ts').then(async ({ artworkColor }) => {
    const rgb = await artworkColor(${JSON.stringify(covers[index])}, document)
    return rgb && ${bar}.style.getPropertyValue('--bar-artwork') === 'rgb(' + rgb.join(' ') + ')'
  })`
  // 以呈现出来的最后一层为准，旧层必须在动画结束后回收。
  const visible = index => `${layers}.at(-1).querySelector('[data-bg]').style.backgroundImage.includes('${covers[index]}')`
  await wait('初始封面就绪', `${visible(0)} && ${layers}.length === 1`)
  await wait('底栏取得首张封面主色', tinted(0))
  await wait('首张底栏颜色稳定', `!${fading}`)
  const initialTint = await evaluate(tint)
  await evaluate('window.selectCover(4)')
  await wait('慢封面开始请求', "Array.from(document.images).some(img=>img.src.includes('slow-cover')) || document.querySelector('.win-bottom').innerText.includes('慢封面')")
  assert.ok(await evaluate(`${visible(0)} && ${layers}.length === 1`), '等待解码时保留旧背景')
  await evaluate('window.selectCover(1)')
  await wait('切歌显示新封面', visible(1))
  if (reduced) {
    assert.ok(await evaluate(`${layers}.length === 1 && !document.querySelector('.cover-fade')`))
    await wait('减少动态效果时底栏直接换色', tinted(1))
    assert.equal(await evaluate(fading), false)
  } else {
    await wait('淡入中旧底图仍不透明', `${layers}.length === 2 &&
      Number(getComputedStyle(${layers}[0]).opacity) === 1 &&
      Number(getComputedStyle(${layers}[1]).opacity) > 0 &&
      Number(getComputedStyle(${layers}[1]).opacity) < 1`)
    await wait('底栏颜色随封面平滑过渡', fading)
  }
  await evaluate('window.selectCover(2)')
  await wait('第二次切歌显示新封面', visible(2))
  await evaluate('window.selectCover(3)')
  await delay(800)
  await wait('连续切歌只留下最后一张封面', `${visible(3)} && ${layers}.length === 1`)
  await wait('底栏最终使用最后一张封面的主色', tinted(3))
  await wait('底栏换色结束', `!${fading}`)
  assert.notEqual(await evaluate(tint), initialTint, '底栏的实际背景色应随封面变化')
}

// node scripts/charts.browser.mjs --scene-only：模拟公开歌单和不可播放响应，永不连接真实音频。
async function checkSceneRadio(origin) {
  const panel=select('.scene-radio')
  const visibleTitles="[...document.querySelectorAll('.scene-tracks b')].map(b=>b.textContent)"
  const first = select('.scene-tracks .daily-row')
  for(const style of ['frosted','liquid']) {
    failScene=true
    const theme = style === 'liquid' ? 'default' : 'magazine'
    const reduced = style === 'liquid'
    await send('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:reduced?'reduce':'no-preference'}]})
    await send('Emulation.setDeviceMetricsOverride',{width:1359,height:850,mobile:false,deviceScaleFactor:1})
    await send('Page.navigate',{url:origin+'/?style='+style+'&theme='+theme+'#/'})
    await wait('电台挂载', '!!'+panel)
    await evaluate(panel+".scrollIntoView({block:'center',behavior:'instant'})")
    await wait('夜行显示四首真实来源曲目', visibleTitles+".length===4 && "+visibleTitles+"[0]==='场景 931 曲目 2'")
    assert.equal(await evaluate("document.querySelector('.windows-titlebar').offsetHeight"), theme === 'default' ? 42 : 48)
    assert.equal(await evaluate("document.querySelector('.titlebar-window-controls button').offsetHeight"),await evaluate("document.querySelector('.windows-titlebar').clientHeight"))
    assert.equal(await evaluate("getComputedStyle(document.querySelector('.hb-text')).display"),'flex')
    assert.ok(!paths.some(item=>item.path.endsWith('/playlists/939')))
    const before=await evaluate(visibleTitles)
    await click(select('.scene-refresh'))
    await wait('换一批不重复歌曲',visibleTitles+".length===4 && "+visibleTitles+".every(t=>!"+JSON.stringify(before)+".includes(t))")
    const selectedColor=await evaluate("getComputedStyle(document.querySelector('#scene-tab-0')).backgroundColor")
    await click(select('#scene-tab-0'))
    await delay(190)
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#scene-tab-0')).backgroundColor"), selectedColor, '悬停不能覆盖当前标签底色')
    await press('ArrowRight',39)
    await wait('分类编号正确，键盘焦点跟随', "document.activeElement.id==='scene-tab-1' && "+visibleTitles+"[0]?.includes('932')")
    await click(select('#scene-tab-2'))
    await wait('失败后可重试',panel+".innerText.includes('加载失败') && !!document.querySelector('.scene-status button')")
    failScene=false
    await click(select('.scene-status button'))
    await wait('重试恢复场景',visibleTitles+"[0]?.includes('933')")
    await click(select('#scene-tab-3'))
    await wait('空列表不伪造歌曲',panel+".innerText.includes('没有匹配') && document.querySelector('.scene-play').disabled")
    await evaluate("[4,0,2,1,4].forEach(i=>document.getElementById('scene-tab-'+i).click())")
    await wait('连续切换只显示最后一项',visibleTitles+"[0]?.includes('935') && document.querySelectorAll('.scene-art').length===1 && document.querySelector('.scene-copy h6')?.innerText==='星河入梦'")
    await click(select('#scene-tab-0'))
    await wait('切回夜行保留换批位置',visibleTitles+"[0]?.includes('931') && "+visibleTitles+".length===4")
    if(reduced)assert.equal(await evaluate(panel+'.getAnimations({subtree:true}).length'),0)
    await send('Emulation.setDeviceMetricsOverride',{width:410,height:820,mobile:false,deviceScaleFactor:1})
    await evaluate(panel+".scrollIntoView({block:'center',behavior:'instant'})")
    await wait('窄屏长歌名省略，操作按钮不越界',panel+'.scrollWidth<='+panel+'.clientWidth+1 && '+first+'.scrollWidth<='+first+'.clientWidth+1')
    await click(select('.scene-tracks .preview-heart'))
    await wait('未授权时提示连接收藏账号，红心不伪亮',body('请扫码登录网易云并授权红心同步')+" && "+select('.scene-tracks .preview-heart')+".getAttribute('aria-pressed')==='false'")
    await click(select('.scene-play'))
    await wait('点播按当前批次进入队列', "document.querySelector('.win-bottom').innerText.includes('场景 931 曲目 6')")
    await click(select('.scene-tracks .song-preview:nth-child(2) .daily-row'))
    await wait('单曲点播位置准确', "document.querySelector('.win-bottom').innerText.includes('场景 931 曲目 7')")
  }
  console.log('场景电台通过双主题与双材质、分类与搜索、换批、重试、空态、键盘、收藏和队列测试。')
}

// 按接口返回数量验证首页榜单，名次仍以平台为准。
async function checkHomePreviews(origin) {
  const card = select('[data-home-chart]')
  const rows = "[...document.querySelectorAll('[data-home-chart] .chart-row')]"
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
    homePreview = samples
    await checkInterfaceThemes(origin, style)
    await checkPlayerShell(origin, style)
    for (const count of [4, 2, 1, 3, 0]) {
      homePreview = samples.slice(0, count)
      if (count === 3) homePreview[2] = { rank: 13, track: song('netease', '1840', names[2].repeat(5)) }
      await send('Emulation.setDeviceMetricsOverride', { width: 1738, height: 917, mobile: false, deviceScaleFactor: 1 })
      await send('Page.navigate', { url: `${origin}/?style=${style}&preview=${count}#/` })
      await wait('首页首屏显示四首日推和四张完整封面', `(() => {
        const rail = document.querySelector('.album-rail')
        const cards = [...document.querySelectorAll('.album-rail .album-cover')]
        const daily = document.querySelectorAll('.magazine-deck .daily-row')
        return daily.length === 4 && cards.length === 10 &&
          new Set(cards.map(card=>card.dataset.cardKey)).size===10 &&
          cards.at(-1)?.dataset.cardKey==='netease:9219' &&
          document.querySelectorAll('.home-content h5#home-recommend-title').length===1 &&
          !document.querySelector('.rec-section, .home-picks') &&
          cards.slice(0,4).every(card=>card.getBoundingClientRect().right <= rail.getBoundingClientRect().right+1 && card.querySelector('img').naturalWidth>0) &&
          rail.getBoundingClientRect().bottom <= document.querySelector('.win-bottom').getBoundingClientRect().top &&
          daily[3].getBoundingClientRect().bottom <= document.querySelector('.win-bottom').getBoundingClientRect().top &&
          cards[4].getBoundingClientRect().left > rail.getBoundingClientRect().right &&
          document.querySelector('.banner-cutout')?.naturalWidth>0 &&
          document.querySelector('.banner-cutout').getBoundingClientRect().top < document.querySelector('.banner-content').getBoundingClientRect().top
      })()`)
      if (count===4) {
        await capture('home-magazine-' + style)
        await checkBackdrop(samples, reduced)
        await evaluate("document.querySelector('[data-chart-tab]').click(); document.querySelector('[data-daily-tab]').click()")
        await wait('连续切换停在日推', "document.querySelectorAll('.magazine-deck .daily-row').length===4")
      }
      await showHomeCharts()
      if (!count) {
        await wait('空榜只显示空态', `!!document.body && ${body('暂无榜单曲目。')} && !${rows}.length`)
        continue
      }
      await wait('首页保留实际名次', `${rankText('[data-home-chart]')}.join(',') === '${homePreview.map(item => item.rank).join(',')}'`)
      await wait('榜单封面就绪', `${rows}.every(row => row.querySelector('img')?.naturalWidth > 0)`)
      await evaluate('document.fonts.ready.then(() => true)')
      const inside = `${rows}.every(row => row.scrollWidth <= row.clientWidth + 1 && row.offsetHeight >= 44) &&
        ${card}.scrollWidth <= ${card}.clientWidth + 1`
      await wait('宽窗榜单与推荐歌单并排对齐，标题不溢出', `${inside} &&
        ${card}.offsetHeight === document.querySelector('.recommend-section-featured').offsetHeight &&
        ${card}.getBoundingClientRect().left > document.querySelector('.recommend-section-featured').getBoundingClientRect().right`)
      assert.ok(await evaluate(`${rows}.every((row,i,list) => row.offsetHeight <= 80 &&
        (!i || Math.abs(row.getBoundingClientRect().top - list[i-1].getBoundingClientRect().bottom) < 18))`), '榜单不拉伸短列表')
      await capture(`home-chart-${style}-${count}`, card)
      await send('Emulation.setDeviceMetricsOverride', { width: 410, height: 800, mobile: false, deviceScaleFactor: 1 })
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
  console.log('首页榜单通过双材质、0 到 4 首、缺失封面、长标题及窄窗回归。')
}

// 验证原有中文榜单流程，沿用中文控件及真实键盘操作。
async function checkCharts(origin) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 640, mobile: false, deviceScaleFactor: 1 })
  await send('Page.navigate', { url: `${origin}/?style=frosted#/` })
  await showHomeCharts()
  await wait('首页显示平台实际排名', `${rankText('[data-home-chart]')}.join(',') === '1,7,13'`)
  assert.equal(await evaluate(`${select('[data-home-chart]')}.innerText.includes('普通歌单曲目')`), false)
  const main = select('main.main')
  const homeContent = select('.home-content')
  const searchPanel = select('[data-panel="search"].active')
  const routeEffects = select('main.route-motion, main > .player-route-enter-active, main > .player-route-leave-active')
  // 等海报折叠后读取真实滚动位置，避免保存动画中尚未收敛的滚动上限。
  await evaluate(`${main}.scrollTop = 460`)
  await wait('海报收起后确认首页滚动位置', `${main}.classList.contains('compact') && document.querySelector('[data-banner]').offsetHeight===58`)
  const homeTop = await evaluate(`${main}.scrollTop`)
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
  await wait('退场后释放舞台，首页保持挂载', `!${select('[data-fs]')} && window.cachedHome.isConnected`)
  await click(opener)
  await wait('重新挂载舞台并恢复焦点', `!!${select('.fs-open')} && document.activeElement === ${closer} &&
    ${select('[data-fs]')} !== window.cachedStage`)
  await delay(750)
  assert.ok(await evaluate(`!!${select('.fs-open [data-fs]')}`), '过期回收不能关闭重新打开的舞台')
  await press('Escape', 27)
  await wait('再次收起后回到原位置', `document.activeElement === ${opener} && ${main}.scrollTop === ${homeTop}`)
  assert.equal(homeReads(), firstReads, '全屏往返不重复加载首页数据')
  await evaluate(`${select('[data-open-charts]')}.click()`)
  await wait('点开完整榜单', `location.hash.endsWith('/charts/netease/3101') && ${rankText(chartPane)}.join(',') === '1,7,13'`)
  await capture('chart-frosted')
  await click(select(`${chartPane} [aria-label="下一页"]`))
  await wait('下一页保留真正排名', `${rankText(chartPane)}.join(',') === '29,42'`)
  assert.ok(paths.some(item => item.path.endsWith('/netease/charts/3101/tracks') && item.page === '2'))

  // 三种曾被右侧浮动按钮遮挡的宽度都要留出完整平台点击区。
  for (const width of [1024, 1100, 1360, 1280]) {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 640, mobile: false, deviceScaleFactor: 1 })
    await wait('平台按钮避开正在播放箭头 ' + width, `(() => {
      const platform = ${platformButton('kuwo')}.getBoundingClientRect()
      const arrow = document.querySelector('[data-np-toggle]').getBoundingClientRect()
      return platform.width > 0 && (platform.right <= arrow.left || platform.top >= arrow.bottom)
    })()`)
  }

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
  await showHomeCharts()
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
    && !${select(recent + ' [data-clear-recent]')}
    && !${select(recent + ' [aria-label="Sort history"]')}
    && ${select(recent + ' .empty-action')}?.textContent.trim() === 'Explore daily picks'`)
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
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: '*/images/*slow-cover' }] })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
      const query = new URL(location.href).searchParams;
      const glassStyle = query.get('style') || 'frosted';
      const language = query.get('lang') || 'zh-CN';
      const theme = query.get('theme')
      if (theme !== 'restore') localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
        version: 1,
        settings: {glassStyle, language, interfaceTheme: theme === 'default' ? undefined : 'magazine', weather: false, autoUpdate: false},
      }));
    }` })
    if (process.argv.includes('--scene-only')) await checkSceneRadio(origin)
    else if (process.argv.includes('--home-preview-only')) await checkHomePreviews(origin)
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
