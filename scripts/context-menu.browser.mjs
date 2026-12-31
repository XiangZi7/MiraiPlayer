import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// 真实浏览器与模拟平台；--artist-avatar-only 验证歌手头像，--saved-playlist-only 验证已存歌单，--local-playlist-routes 验证自建歌单历史。
const titles = ['测试歌曲壹', '测试歌曲贰', '测试歌曲叁', '测试歌曲肆']
const mvFields = [{ mvid: 9001 }, { mvid: 0 }, {}, { mvId: '9001' }]
const artistRefs = [{ id: '901', name: '测试歌手' }, { id: '902', name: '合作歌手' }]
const albumRef = { id: '903', name: '测试专辑' }
const tracks = titles.map((title, index) => ({
  platform: 'netease', id: String(index + 301), title, artists: artistRefs.map(artist => artist.name),
  artistRefs, albumRef, durationMs: 120000, coverUrl: null, album: albumRef.name,
  sourceUrl: 'https://music.163.com/song?id=' + (index + 301),
  ...mvFields[index],
}))
const playlist = {
  platform: 'netease', id: '10002', title: '右键菜单测试', tracks,
  pageNum: 1, pageSize: 100, total: tracks.length, coverUrl: null,
  sourceUrl: 'https://music.163.com/playlist?id=10002',
}
const longQueueArtist = '巡演合唱组'
const guestPositions = [3, 421, 732]
const capability = { search: true, detail: true, playback: true, related: false, comments: false }
const cover = {
  platform: 'netease', id: '9001', title: '测试 MV', artists: ['测试歌手'],
  durationMs: 120000, coverUrl: null, playCount: 78, sourceUrl: 'https://music.163.com/mv?id=9001',
  description: '测试简介', publishedAt: null, qualities: [],
}
let browser
let server
let session
let requestId = 0
const testOrigin = process.env.MIRAI_CONTEXT_ORIGIN
let origin = testOrigin || 'http://127.0.0.1:1420'
let lookupCount = 0
let capabilityCount = 0
let playbackCount = 0
const playbackPaths = []
let playlistTracks = tracks
let playlistReads = 0
const pending = new Map()
const exceptions = []

// 调试管道只连接本次启动的浏览器，事件发送有终止时间。
function send(method, params = {}, target = session) {
  const id = ++requestId
  return new Promise((resolve, reject) => {
    const timeout = method === 'Page.navigate' ? 60000 : 19000
    const timer = setTimeout(() => reject(new Error(method + ' 超时')), timeout).unref()
    pending.set(id, ({ error, result }) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(method + ' ' + error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target ?? undefined }) + '\0')
  })
}

// 模拟列表字段及播放页，记录不应由歌曲菜单发起的关联请求。
async function respond({ requestId, request }) {
  const url = new URL(request.url)
  const path = url.pathname
  if (process.argv.includes('--listen-only') && request.method !== 'OPTIONS' && path.includes('/listen/')) {
    const { respondListening } = await import('./listen.fixture.mjs')
    return respondListening({url, requestId, request, send})
  }
  if (url.hostname === 'p1.music.126.net' && path.startsWith('/test-album/')) {
    // 同一路由覆盖正常缩略图、仅原图可用、原图也失效三种情况，所有图片都从本机读取。
    const available = path.endsWith('/0.jpg') || (path.endsWith('/1.jpg') && !url.search)
    return send('Fetch.fulfillRequest', {
      requestId, responseCode: available ? 200 : 404,
      responseHeaders: [{ name: 'Content-Type', value: 'image/webp' }],
      body: available ? (await readFile('public/images/pop-radio.webp')).toString('base64') : '',
    })
  }
  let body
  let code = request.method === 'OPTIONS' ? 204 : 404
  if (code !== 204) {
    if (path.endsWith('/netease/playlists/10002')) {
      playlistReads++
      const pageNum = Number(url.searchParams.get('pageNum') || 1)
      const start = (pageNum - 1) * playlist.pageSize
      const covers = ['pop-radio', 'pop-stage', 'pop-boombox', 'pop-library']
      body = { ...playlist, pageNum, total: playlistTracks.length,
        tracks: playlistTracks.slice(start, start + playlist.pageSize).map((track, offset) => ({
          ...track, coverUrl: origin + '/images/' + covers[(start + offset) % covers.length] + '.webp',
        })) }
    }
    if (path.endsWith('/platforms/mv')) {
      capabilityCount++
      body = { netease: capability }
    }
    if (path.endsWith('/netease/mvs/9001')) body = cover
    const collection = /\/netease\/(artists|albums)\/(\d+)$/.exec(path)
    if (collection) {
      const kind = collection[1] === 'artists' ? 'artist' : 'album'
      const ref = (kind === 'artist' ? artistRefs : [albumRef]).find(item => item.id === collection[2])
      if (ref) body = { platform: 'netease', kind, ...ref, total: 1, tracks: [tracks[0]],
        pageNum: 1, pageSize: 100, hasMore: false, coverUrl: null, description: null, sourceUrl: request.url }
    }
    if (path.endsWith('/playback')) {
      playbackCount++
      playbackPaths.push(path)
      body = { status: 'unavailable', url: null, quality: null, sourceUrl: cover.sourceUrl }
    }
    if (path.endsWith('/lyrics')) body = { lrc: '', translatedLrc: '' }
    if (/\/tracks\/\d+\/mv$/.test(path)) {
      lookupCount++
      body = { id: '9001' }
    }
    if (body !== undefined) code = 200
  }
  try {
    await send('Fetch.fulfillRequest', { requestId, responseCode: code,
      responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Headers', value: 'authorization,content-type' },
        { name: 'Content-Type', value: 'application/json' }],
      ...(body === undefined ? {} : { body: Buffer.from(JSON.stringify(body)).toString('base64') }),
    })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier|Invalid state/.test(error.message)) throw error
  }
}

// 脚本只观察和初始化页面。菜单行为由真实键鼠事件触发。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

// 首次加载允许路由和资源就绪，后续交互沿用较短的检查时间。
async function wait(label, expression, timeout = 10000) {
  for (const end = Date.now() + timeout; Date.now() < end;) {
    if (await evaluate(expression)) return
    await delay(45)
  }
  throw new Error(label + '\n' + await evaluate('location.href + "\\n" + (document.body.innerText.trim() || document.body.outerHTML).slice(-1000)') + '\n' + exceptions.join('\n'))
}

// 等布局稳定且控件能命中，再把真实鼠标事件发送到该位置。
async function pointer(selector, button = 'left') {
  let point
  for (const end = Date.now() + 10000; Date.now() < end && !point;) {
    point = await evaluate(`(async () => {
      const target = ${selector}
      if (!target) return null
      const before = target.getBoundingClientRect()
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const rect = target.getBoundingClientRect()
      const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2
      return rect.width && Math.abs(rect.x - before.x) < 0.5 && Math.abs(rect.y - before.y) < 0.5 &&
        target.contains(document.elementFromPoint(x, y)) ? { x, y } : null
    })()`)
    if (!point) await delay(30)
  }
  if (!point) {
    const hit = await evaluate(`(() => {
      const rect = (${selector})?.getBoundingClientRect()
      if (!rect) return '未挂载'
      const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
      return [rect.toJSON(), target?.outerHTML.slice(0, 250), document.activeElement?.outerHTML.slice(0, 160)]
    })()`)
    await screenshot('pointer-blocked')
    assert.fail('控件未能稳定接收点击 ' + selector + ' ' + JSON.stringify(hit))
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, ...point, button, clickCount: 1 })
}

// 发送完整按键，以真实焦点验证菜单、队列翻页与退出顺序。
async function key(name, shift = false) {
  const codes = { ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36, PageDown: 34, PageUp: 33, Escape: 27, Enter: 13, Backspace: 8, F10: 121 }
  const options = { key: name, code: name, modifiers: shift ? 8 : 0, windowsVirtualKeyCode: codes[name],
    ...(name === 'Enter' ? { text: '\r' } : {}) }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...options })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...options })
}

async function screenshot(name) {
  if (!process.env.MIRAI_CONTEXT_SCREENSHOTS) return
  const dir = resolve(process.env.MIRAI_CONTEXT_SCREENSHOTS)
  await mkdir(dir, { recursive: true })
  await delay(200)
  const { data } = await send('Page.captureScreenshot', { format: 'png', fromSurface: true })
  await writeFile(resolve(dir, 'context-' + name + '.png'), Buffer.from(data, 'base64'))
}

const select = selector => 'document.querySelector(' + JSON.stringify(selector) + ')'
const song = index => "document.querySelectorAll('[data-vue-tracklist] .trow')[" + index + ']'
const songPlay = index => song(index) + '.querySelector(".track-row-play")'
const menu = select('.context-menu:not(.context-menu-leave-active)')
const action = id => select('.context-menu:not(.context-menu-leave-active) [data-action="' + id + '"]')
const active = 'document.activeElement.dataset.action'
const queueMore = (rows, index) => rows + '[' + index + '].querySelector("[data-queue-more]")'
const stageTrigger = select('.win-bottom [data-stage-toggle]')
const topQueueTrigger = select('.fs-top [data-fsq-toggle]')
const dockQueueTrigger = select('.dock-right [data-fsq-toggle]')
const closeQueue = select('.fs-queue [aria-label*="关闭"]')
const fullscreenQueue = select('.fs-queue')
const fullscreenRows = '[...document.querySelectorAll(".fs-queue .qrow")]'
const stageOpen = '!!' + select('[data-player].fs-open')

// 歌手详情在主题和窗口尺寸切换后保留 132px 圆形头像，内外环均在滚动区可见范围内。
async function checkArtistAvatar() {
  for (const [glass, width, height] of [['frosted', 1080, 740], ['liquid', 510, 690]]) {
    const preference = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({ version: 1,
        settings: { glassStyle: ${JSON.stringify(glass)}, weather: false, autoUpdate: false } }))`,
    })
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    if (glass === 'frosted')
      await send('Page.navigate', { url: origin + '/#/artist?platform=netease&id=902' })
    else await send('Page.reload')
    const rootClass = glass === 'liquid' ? '.liquid-win' : '.glass-win'
    const avatar = select(rootClass + ' [data-panel="artist"] [data-ard-cover]')
    await wait(`${glass} 歌手详情已加载头像和歌曲`, `!!${avatar}?.naturalWidth &&
      ${select('[data-ard-name]')}?.textContent.trim() === '合作歌手' && !!${song(0)}`)
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: preference.identifier })

    const frame = await evaluate(`(() => {
      const avatar = ${avatar}
      const scroll = avatar.closest('.panel-scroll')
      const imageBounds = avatar.getBoundingClientRect()
      const viewport = scroll.getBoundingClientRect()
      const style = getComputedStyle(avatar)
      const outsideRing = style.outlineStyle === 'none' ? 0 :
        Math.max(0, parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset))
      return {
        width: imageBounds.width, height: imageBounds.height, radius: style.borderTopLeftRadius,
        outerRing: parseFloat(style.borderLeftWidth), innerRing: parseFloat(style.paddingLeft),
        outerColor: style.borderLeftColor, innerColor: style.backgroundColor,
        overflow: scroll.scrollWidth - scroll.clientWidth,
        fits: imageBounds.left - outsideRing >= viewport.left &&
          imageBounds.top - outsideRing >= viewport.top &&
          imageBounds.right + outsideRing <= viewport.left + scroll.clientWidth &&
          imageBounds.bottom + outsideRing <= viewport.top + scroll.clientHeight,
      }
    })()`)
    assert.equal(frame.width, 132)
    assert.equal(frame.height, 132)
    assert.equal(frame.radius, '50%')
    assert.equal(frame.overflow, 0, '歌手页不能出现额外的横向滚动条')
    assert.ok(frame.fits, '头像描边不能超出滚动容器的可见区域')
    assert.ok(frame.outerRing > 0 && frame.innerRing > 0 && frame.outerColor !== frame.innerColor,
      '头像应绘制两层颜色不同的圆环')
    await screenshot('artist-avatar-' + glass)
  }
  console.log('Chromium 歌手头像通过：毛玻璃宽窗和液态玻璃窄窗内完整显示 132px 双层圆环。')
}

// 每个队列入口拥有独立的工具栏、搜索值与列表。
const queueControl = (panel, name) => panel + '.querySelector("[data-queue-' + name + ']")'

// 在搜索框内选中旧词并输入查询，Home、End 应只移动输入光标。
async function setQueueSearch(panel, text) {
  const input = queueControl(panel, 'search')
  await pointer(input)
  await key('Home')
  await key('End', true)
  assert.ok(await evaluate(`document.activeElement === ${input} && ${input}.selectionStart === 0 &&
    ${input}.selectionEnd === ${input}.value.length`), '搜索框保留文本选择快捷键')
  if (text) await send('Input.insertText', { text })
  else await key('Backspace')
  await wait('搜索框接收查询', `${input}.value === ${JSON.stringify(text)}`)
}

// 按屏幕顺序核对筛选结果的真实队列位置和曲名，并检查工具栏的匹配数。
async function assertQueueMatches(panel, positions) {
  const expected = positions.map(position => [position, playlistTracks[position].title])
  await wait('按队列位置匹配 ' + positions.join(', '), `(() => {
    const rows = Array.from(${panel}.querySelectorAll('.qrow'), row => [
      Number(row.dataset.qpos), row.querySelector('.qt b').textContent
    ])
    return JSON.stringify(rows) === ${JSON.stringify(JSON.stringify(expected))} &&
      /\\b${positions.length}\\b/.test(${queueControl(panel, 'results')}?.textContent)
  })()`)
}

// 从顶部或底栏进入时，两处按钮的展开状态和键盘焦点必须一致。
async function assertQueueOpen() {
  await wait('焦点进入队列，两个入口同步展开', `${stageOpen} && !${fullscreenQueue}.inert &&
    ${fullscreenQueue}.contains(document.activeElement) &&
    ${topQueueTrigger}.getAttribute('aria-expanded') === 'true' && ${dockQueueTrigger}.getAttribute('aria-expanded') === 'true'`)
}

// 检查指定入口收回焦点，且退出的只有队列。
async function assertQueueClosed(trigger) {
  await wait('队列关闭并还原实际入口的焦点', `${stageOpen} && ${fullscreenQueue}.inert &&
    document.activeElement === ${trigger} && ${topQueueTrigger}.getAttribute('aria-expanded') === 'false' &&
    ${dockQueueTrigger}.getAttribute('aria-expanded') === 'false'`)
}

// 封面占第一列，抓手光标提示整行拖动，图片自身不能发起文件拖拽。
async function assertQueueCovers(panel) {
  await wait('队列封面与歌名之间不再占用额外手柄列', `(() => {
    const rows = [...${panel}.querySelectorAll('.qrow')]
    return rows.length > 0 && rows.every(row => {
      const image = row.querySelector('img')
      if (!image || image.draggable || !row.draggable || row.firstElementChild !== image || row.querySelector('.qdrag')) return false
      const cover = image.getBoundingClientRect()
      const box = row.getBoundingClientRect()
      return cover.width === 40 && cover.height === 40 && box.height === 56 && getComputedStyle(image).cursor === 'grab' && Math.abs(cover.left - box.left - 8) < 1 &&
        Math.abs(row.querySelector('.qt').getBoundingClientRect().left - cover.right - 10) < 1
    })
  })()`)
}

// 在两种材质下用真实键鼠逐层关闭菜单、队列和舞台，再尝试连续切换入口。
async function assertStageQueue(glass) {
  await pointer(stageTrigger)
  await pointer(topQueueTrigger)
  await assertQueueOpen()
  await assertQueueCovers(fullscreenQueue)
  assert.equal(await evaluate('!!document.querySelector(\'[data-fs] button[aria-label^="歌曲输出设备"]\')'), false)
  await wait('标题与计数常显，鼠标未停留的行只显示时长或频谱', `(() => {
    const panel = ${fullscreenQueue}
    const row = ${fullscreenRows}[1]
    return panel.querySelector('h3')?.textContent.trim() === '播放队列' &&
      !!panel.querySelector('.flyout-count') &&
      panel.querySelectorAll('[aria-current="true"] .bars i').length === 3 &&
      getComputedStyle(row.querySelector('.qd')).opacity === '1' &&
      getComputedStyle(row.querySelector('.qnext')).opacity === '0' &&
      getComputedStyle(panel).opacity === '1'
  })()`)
  await screenshot('fullscreen-covers-' + glass)
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  await wait('触屏同时保留时长和更多操作', `(() => {
    const row = ${fullscreenRows}[1]
    const action = row.querySelector('.qnext')
    return getComputedStyle(action).opacity === '1' &&
      action.getBoundingClientRect().left >= row.querySelector('.qd').getBoundingClientRect().right
  })()`)
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  const material = await evaluate('getComputedStyle(' + fullscreenQueue + ').backdropFilter')
  await setQueueSearch(fullscreenQueue, titles[0])
  await wait('按歌名显示一条匹配曲目', `${fullscreenRows}.length === 1 && ${fullscreenRows}[0].textContent.includes(${JSON.stringify(titles[0])})`)
  await screenshot('queue-search-' + glass)
  await setQueueSearch(fullscreenQueue, '这首歌不在队列里')
  await wait('当前材质下显示搜索空态', `${queueControl(fullscreenQueue, 'no-match')}?.getClientRects().length > 0`)
  await pointer(queueControl(fullscreenQueue, 'clear'))
  await wait('清除后恢复队列', `${fullscreenRows}.length > 0 && ${queueControl(fullscreenQueue, 'search')}.value === ''`)
  await pointer(closeQueue)
  await assertQueueClosed(topQueueTrigger)
  await key('End')
  await assertQueueOpen()
  await wait('从入口按 End 直接浏览末首', `document.activeElement === ${fullscreenRows}.at(-1)`)
  await key('Escape')
  await assertQueueClosed(topQueueTrigger)
  await pointer(dockQueueTrigger)
  await assertQueueOpen()
  if (glass === 'liquid') await assertQueueMore(fullscreenRows, select('.fs-queue header h3'), glass)
  const more = queueMore(fullscreenRows, 1)
  await pointer(more)
  await wait('队列子菜单已聚焦', `${active} === 'play'`)
  await key('Escape')
  await wait('第一个 Esc 只收起更多菜单', `!${menu} && !${fullscreenQueue}.inert && document.activeElement === ${more}`)
  await key('Escape')
  await assertQueueClosed(dockQueueTrigger)

  await pointer(topQueueTrigger)
  await pointer(topQueueTrigger)
  await pointer(dockQueueTrigger)
  await assertQueueOpen()
  await key('Escape')
  await assertQueueClosed(dockQueueTrigger)
  await key('Escape')
  await wait('队列关闭后下一次 Esc 才退出舞台', `!(${stageOpen}) && document.activeElement === ${stageTrigger}`)
  await checkSidebar(glass)
  return material
}

// 两种材质都要留出列表空间，普通和紧凑布局共用真实播放位置与全屏入口。
async function checkSidebar(glass) {
  const toggle = select('[data-np-toggle]')
  const panel = select('.win-body > .right')
  const collapsed = await evaluate(`${toggle}.getAttribute('aria-expanded') === 'false'`)
  if (collapsed) await pointer(toggle)
  for (const height of [880, 670]) {
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height, deviceScaleFactor: 1, mobile: false })
    await wait('侧栏封套和列表均可见，播放序号与队列长度一致', `(() => {
      const panel = ${panel}
      const sleeve = panel.querySelector('.sleeve')
      const viewport = panel.querySelector('.queue-viewport')
      const rows = viewport.querySelectorAll('.qrow')
      return panel.offsetWidth >= 260 && panel.scrollHeight <= panel.clientHeight &&
        panel.querySelector('.r-cover')?.naturalWidth > 0 && !!panel.querySelector('.vinyl') &&
        (sleeve.offsetHeight > 110) === ${height > 700} &&
        viewport.clientHeight >= 168 &&
        panel.querySelector('.queue-position')?.textContent.replace(/\\s/g, '') === '1/' + rows.length
    })()`)
    if (process.env.MIRAI_CONTEXT_SCREENSHOTS)
      await wait('通知退场后保留完整侧栏截图', "!document.querySelector('.notification-toast')")
    await screenshot('sidebar-' + glass + '-' + height)
  }
  await pointer(select('.win-body > .right .sleeve'))
  await wait('封套可进入全屏', stageOpen)
  await wait('全屏保留居中悬浮玻璃外框和上排时钟，音质位于下排', `(() => {
    const dock = document.querySelector('.fs-dock')
    const rect = dock.getBoundingClientRect()
    return dock.offsetWidth === 920 && Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1 &&
      Math.abs(innerHeight - rect.bottom - 20) < 1 && getComputedStyle(dock).borderRadius === '28px' &&
      dock.querySelector('.fs-dock-top [data-remain]')?.offsetWidth > 0 &&
      dock.querySelector('.fs-dock-main .bar-quality')?.offsetWidth > 0 && !dock.getAnimations().length
  })()`)
  await screenshot('stage-bar-' + glass)
  await key('Escape')
  await wait('退出全屏后焦点回到封套', `!(${stageOpen}) && document.activeElement.matches('.right .sleeve')`)
  if (collapsed) await pointer(toggle)
  await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 740, deviceScaleFactor: 1, mobile: false })
}

// 从真实更多按钮验证重复点击、连续切换和外部关闭，避免窗口级监听器抢先重开。
async function assertQueueMore(rows, outside, glass) {
  const first = queueMore(rows, 1)
  const second = queueMore(rows, 2)
  assert.equal(await evaluate(rows + '.every(row => row.querySelectorAll("button").length === 1)'), true)
  await pointer(first)
  await wait('队列更多展开并聚焦动作', `${first}.getAttribute('aria-expanded') === 'true' && ${active} === 'play'`)
  assert.equal(await evaluate(`${action('play-next')}.textContent.trim()`), '下一首播放')
  await wait('操作菜单展开时持续显示更多按钮', `getComputedStyle(${first}).opacity === '1' &&
    getComputedStyle(${first}.closest('.qrow').querySelector('.qd')).opacity === '0'`)
  await screenshot('queue-' + glass)
  await pointer(first)
  await wait('再点同一个按钮收起并还原焦点', `!${menu} && ${first}.getAttribute('aria-expanded') === 'false' && document.activeElement === ${first}`)
  await key('Enter')
  await wait('Enter 可再次打开队列更多', `${first}.getAttribute('aria-expanded') === 'true' && ${active} === 'play'`)
  await pointer(second)
  await wait('相邻行的更多按钮立即切换到对应歌曲', `${first}.getAttribute('aria-expanded') === 'false' && ${second}.getAttribute('aria-expanded') === 'true' && ${menu}.getAttribute('aria-label').includes(${JSON.stringify(titles[2])})`)
  await key('Escape')
  await wait('队列更多 Esc 还原第二个按钮焦点', `!${menu} && document.activeElement === ${second}`)
  await pointer(second)
  await wait('队列更多再次展开', `${second}.getAttribute('aria-expanded') === 'true'`)
  await pointer(outside)
  await wait('点击队列标题仅收起更多菜单', `!${menu} && ${rows}.length === 4`)
}

// 测量菜单项到外框的左右距离，捕捉看不见的滚动槽。
async function assertCompactMenu() {
  const bounds = await evaluate(`(() => {
    const panel = ${menu}
    const item = ${action('play')}
    const border = panel.getBoundingClientRect()
    const row = item.getBoundingClientRect()
    return {
      left: row.left - border.left,
      right: border.right - row.right,
      width: border.width,
      overflows: panel.scrollHeight > panel.clientHeight,
    }
  })()`)
  assert.equal(bounds.overflows, false)
  assert.ok(Math.abs(bounds.left - bounds.right) <= 1,
    `短菜单两侧边距一致，实测左 ${bounds.left}px、右 ${bounds.right}px`)
  assert.ok(bounds.width <= 168, `菜单宽度为 ${bounds.width}px`)
}

// 模拟浮层高度受限，检查滚动时键盘仍能访问最后一项。
async function assertScrollableMenu() {
  await evaluate(`(() => {
    const style = document.createElement('style')
    style.id = 'context-test-height'
    style.textContent = '.context-menu { max-height: 84px !important; }'
    document.head.append(style)
  })()`)
  try {
    await wait('高度受限时菜单可滚动', `${menu}.scrollHeight > ${menu}.clientHeight`)
    await key('End')
    await wait('最后一项随键盘滚动进入可见区域', `(() => {
      const panel = ${menu}
      const items = panel.querySelectorAll('button:not(:disabled)')
      const last = items[items.length - 1]
      return document.activeElement === last && panel.scrollTop > 0 &&
        last.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom
    })()`)
    await key('Home')
    assert.equal(await evaluate(active), 'play')
  } finally {
    await evaluate("document.getElementById('context-test-height').remove()")
  }
}

// 对照真实曲名和滚动边界，以活动视口的高度约束已挂载的虚拟行数。
async function assertFocusedTrack(panel, position) {
  await wait('虚拟焦点到达队列位置 ' + position, `(() => {
    const viewport = ${panel}.querySelector('.queue-viewport')
    const row = document.activeElement
    if (!row?.matches('.qrow') || !viewport.contains(row)) return false
    const box = row.getBoundingClientRect()
    const bounds = viewport.getBoundingClientRect()
    const count = viewport.querySelectorAll('.qrow').length
    return Number(row.dataset.qpos) === ${position} &&
      row.querySelector('.qt b').textContent === ${JSON.stringify(playlistTracks[position].title)} &&
      box.top >= bounds.top - 1 && box.bottom <= bounds.bottom + 1 &&
      count <= Math.ceil(viewport.clientHeight / box.height) + 10
  })()`)
}

// 在首页、末尾和翻页后确认焦点对应实际队列位置，浏览期间当前曲目及音量保持一致。
async function assertLongNavigation(panel) {
  const last = playlistTracks.length - 1
  const volume = select('.win-bottom .vol') + '.value'
  const initialVolume = await evaluate(volume)
  await key('Home')
  await assertFocusedTrack(panel, 0)
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-current")'), 'true')
  const { pageSize, pageHeight } = await evaluate(`(() => {
    const viewport = ${panel}.querySelector('.queue-viewport')
    const rows = viewport.querySelectorAll('.qrow')
    const step = rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top
    const pageSize = Math.max(1, Math.floor(viewport.clientHeight / step))
    return { pageSize, pageHeight: pageSize * step }
  })()`)
  await key('PageDown')
  await assertFocusedTrack(panel, pageSize)
  const { scrollAfterPage, mounted } = await evaluate(`(() => {
    const viewport = ${panel}.querySelector('.queue-viewport')
    return { scrollAfterPage: viewport.scrollTop, mounted: viewport.querySelectorAll('.qrow').length }
  })()`)
  assert.ok(Math.abs(scrollAfterPage - pageHeight) <= pageHeight / pageSize,
    `翻页应滚动约 ${pageHeight}px，实测 ${scrollAfterPage}px`)
  await key('PageUp')
  await assertFocusedTrack(panel, 0)
  assert.equal(await evaluate(panel + '.querySelector(".queue-viewport").scrollTop'), 0)
  await key('End')
  await assertFocusedTrack(panel, last)
  await key('PageDown')
  await assertFocusedTrack(panel, last)
  assert.ok(await evaluate(`(() => {
    const viewport = ${panel}.querySelector('.queue-viewport')
    return viewport.scrollTop > 0 && Math.abs(viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop) <= 1
  })()`), 'End 到达实际滚动边界')
  await key('Home')
  await assertFocusedTrack(panel, 0)
  assert.equal(await evaluate(panel + '.querySelector(".queue-viewport").scrollTop'), 0)
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-current")'), 'true')
  assert.equal(await evaluate(volume), initialVolume)
  return mounted
}

// 同一浏览器任务先滚动再派发菜单键，使开菜单前产生的 scroll 在菜单已显示时送达。
async function checkPendingQueueScroll(panel) {
  const viewport = panel + '.querySelector(".queue-viewport")'
  await evaluate(`(async () => {
    const view = ${viewport}
    const row = document.activeElement
    if (row.dataset.qpos !== '0' || !view.contains(row) || view.scrollTop !== 0)
      throw new Error('预期首行已聚焦且队列在顶部')
    view.scrollTop = 1
    row.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'F10', code: 'F10', shiftKey: true, bubbles: true, cancelable: true
    }))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })()`)
  await wait('打开菜单前发起的 1px 滚动不会收起刚打开的菜单',
    `${viewport}.scrollTop === 1 && ${menu}?.contains(document.activeElement)`)
  await evaluate(`(() => {
    const view = ${viewport}
    const [first, second] = view.querySelectorAll('.qrow')
    view.scrollTop += second.getBoundingClientRect().top - first.getBoundingClientRect().top
  })()`)
  await wait('菜单打开后实际滚动一行会收起菜单', `!${menu} && ${viewport}.scrollTop > 1`)
  await key('Home')
  await assertFocusedTrack(panel, 0)
}

// 从队列首尾及筛选出的单首歌打开菜单，按真实队列边界移动并移除目标。
async function editLongQueue(panel) {
  const last = guestPositions.at(-1)
  const middle = guestPositions[1]
  const title = playlistTracks[middle].title
  const rows = panel + '.querySelectorAll(".qrow")'
  const playbackBefore = playbackCount
  await key('F10', true)
  await wait('队首禁止上移和移除当前歌曲', `${action('move-up')}?.disabled && ${action('remove')}?.disabled`)
  await key('Escape')
  await setQueueSearch(panel, longQueueArtist)
  await assertQueueMatches(panel, guestPositions)
  await key('ArrowDown')
  await assertFocusedTrack(panel, guestPositions[0])
  await key('End')
  await assertFocusedTrack(panel, last)
  await key('F10', true)
  await wait('筛选结果中的实际队尾不可下移', `${action('move-down')}?.disabled && ${action('move-up')}?.matches(':enabled')`)
  await key('Escape')

  await setQueueSearch(panel, title)
  await assertQueueMatches(panel, [middle])
  const more = queueMore(rows, 0)
  await pointer(more)
  await wait('单条匹配仍可上移', `${action('move-up')}?.matches(':enabled')`)
  const choices = await evaluate(`${menu}.querySelectorAll('button:enabled').length`)
  for (let step = 0; step < choices && await evaluate(active) !== 'move-up'; step++)
    await key('ArrowDown')
  assert.equal(await evaluate(active), 'move-up', '方向键可到达上移操作')
  await key('Enter')
  await wait('目标上移一位并保留筛选', `!${menu} && ${rows}.length === 1 &&
    Number(${rows}[0].dataset.qpos) === ${middle - 1} && ${rows}[0].querySelector('.qt b').textContent === ${JSON.stringify(title)}`)
  await pointer(more)
  await wait('上移后可下移还原', `${action('move-down')}?.matches(':enabled')`)
  await pointer(action('move-down'))
  await assertQueueMatches(panel, [middle])
  await pointer(more)
  await wait('定位到要移除的曲目', `${menu}?.getAttribute('aria-label').includes(${JSON.stringify(title)})`)
  await pointer(action('remove'))
  await wait('移除唯一匹配后可撤销', `${rows}.length === 0 && ${queueControl(panel, 'no-match')}?.getClientRects().length &&
    ${queueControl(panel, 'undo')}?.matches(':enabled') && ${queueControl(panel, 'search')}.value === ${JSON.stringify(title)}`)
  assert.equal(playbackCount, playbackBefore, '整理队列不会发起播放')
}

// 从另一个入口恢复上次移除的歌，再用与当前曲目无关的查询检验「定位当前播放」。
async function checkQueueRestoreAndLocate(panel) {
  const middle = guestPositions[1]
  const undo = queueControl(panel, 'undo')
  await setQueueSearch(panel, playlistTracks[middle].title)
  await wait('全屏队列同步底栏的移除记录', `${queueControl(panel, 'no-match')}?.getClientRects().length && ${undo}?.matches(':enabled')`)
  await pointer(undo)
  await assertQueueMatches(panel, [middle])
  await assertFocusedTrack(panel, middle)
  await wait('上次移除只能撤销一次', `!${undo} || ${undo}.disabled || !${undo}.getClientRects().length`)
  await key('Enter')
  await wait('从筛选结果选择了正确的当前歌曲', `document.activeElement.dataset.qpos === '${middle}' &&
    document.activeElement.getAttribute('aria-current') === 'true'`)
  await setQueueSearch(panel, '没有这位歌手')
  await wait('搜索结果为空', `${queueControl(panel, 'no-match')}?.getClientRects().length > 0`)
  await pointer(queueControl(panel, 'current'))
  await assertFocusedTrack(panel, middle)
  assert.ok(await evaluate(`${queueControl(panel, 'search')}.value === '' && document.activeElement.getAttribute('aria-current') === 'true'`),
    '清除过滤后聚焦到实际选中的歌曲')
}

// 保持侧栏筛选，检查底栏可独立移出曲目；重新点播整份歌单后旧撤销记录作废。
async function checkQueueReplacement(side, panel, bottom) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  const toggle = select('[data-np-toggle]')
  if (await evaluate(`${toggle}.getAttribute('aria-expanded') === 'false'`)) await pointer(toggle)
  await wait('右侧队列展开后再检查独立筛选', `${queueControl(side, 'search')}.offsetWidth > 60`)
  await screenshot('sidebar-long')
  await evaluate(`${queueControl(side, 'search')}.scrollIntoView({block:'center', behavior:'instant'})`)
  await setQueueSearch(side, longQueueArtist)
  await assertQueueMatches(side, guestPositions)
  await pointer(bottom)
  await wait('侧栏搜索不会改变主队列筛选', `${queueControl(panel, 'search')}.value === '' && ${panel}.querySelectorAll('.qrow').length > 3`)
  await key('End')
  await assertFocusedTrack(panel, guestPositions.at(-1))
  await key('F10', true)
  await wait('末首允许移出', `${action('remove')}?.matches(':enabled')`)
  await pointer(action('remove'))
  await assertQueueMatches(side, guestPositions.slice(0, -1))
  assert.ok(await evaluate(`${queueControl(side, 'undo')}.matches(':enabled')`))
  await key('Escape')
  await pointer(songPlay(1))
  await assertQueueMatches(side, guestPositions)
  await wait('整份替换后撤销入口消失', `!${queueControl(side, 'undo')}`)
}

// 在低矮窗口核对工具栏可命中、末行和头部仍在窗口内，再实际执行定位。
async function checkNarrowQueue(panel, bottom) {
  await send('Emulation.setDeviceMetricsOverride', { width: 580, height: 560, deviceScaleFactor: 1, mobile: false })
  await pointer(bottom)
  await key('End')
  await assertFocusedTrack(panel, playlistTracks.length - 1)
  assert.ok(await evaluate(`(() => {
    const box = ${panel}.getBoundingClientRect()
    const controls = [${queueControl(panel, 'search')}, ${queueControl(panel, 'current')}, ${panel}.querySelector('header button')]
    return box.left >= 0 && box.top >= 0 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1 &&
      controls.every(control => {
        const r = control.getBoundingClientRect()
        return r.width > 0 && r.height > 0 && r.left >= box.left && r.right <= box.right &&
          r.top >= box.top && r.bottom <= box.bottom
      })
  })()`), '窄窗中的输入框和工具按钮都能完整显示')
  await pointer(queueControl(panel, 'current'))
  await assertFocusedTrack(panel, 1)
  const input = queueControl(panel, 'search')
  const inputTop = await evaluate(input + '.getBoundingClientRect().top')
  await setQueueSearch(panel, playlistTracks[guestPositions[1]].title)
  await assertQueueMatches(panel, [guestPositions[1]])
  assert.ok(Math.abs(await evaluate(input + '.getBoundingClientRect().top') - inputTop) <= 1,
    '缩减到单条结果时窄窗搜索框保持原位')
  await setQueueSearch(panel, '窄窗无匹配验证')
  await wait('窄窗搜索空态可见', `${queueControl(panel, 'no-match')}?.getClientRects().length > 0`)
  assert.ok(Math.abs(await evaluate(input + '.getBoundingClientRect().top') - inputTop) <= 1,
    '搜索空态与完整队列的输入框位置相差不超过 1px')
  await key('Escape')
}

// 在真实浏览器中用合成拖放事件移动两个不相邻的匹配项，清除搜索后核对真实相邻歌曲。
async function checkFilteredDrop(side) {
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await assertQueueMatches(side, guestPositions)
  await assertQueueCovers(side)
  await evaluate(`(() => {
    const rows = ${side}.querySelectorAll('.qrow')
    const source = rows[2], target = rows[0]
    const transfer = new DataTransfer()
    const options = { bubbles: true, cancelable: true, dataTransfer: transfer, clientY: target.getBoundingClientRect().top + 1 }
    source.querySelector('img').dispatchEvent(new DragEvent('dragstart', options))
    target.dispatchEvent(new DragEvent('dragover', options))
    target.dispatchEvent(new DragEvent('drop', options))
    source.dispatchEvent(new DragEvent('dragend', options))
  })()`)
  const query = queueControl(side, 'clear')
  await evaluate(`${query}.scrollIntoView({block:'center', behavior:'instant'})`)
  await pointer(query)
  await wait('过滤下拖放只移动目标歌曲，当前曲目仍是第二首', `(() => {
    const rows = Array.from(${side}.querySelectorAll('.qrow'))
    return rows.find(row => row.dataset.qpos === '1')?.getAttribute('aria-current') === 'true' &&
      [2, 3, 4].map(position => rows.find(row => Number(row.dataset.qpos) === position)?.querySelector('.qt b').textContent).join('|') ===
        ${JSON.stringify([2, 732, 3].map(index => playlistTracks[index].title).join('|'))}
  })()`)
}

// 刷新后用已保存的稳定曲目标识核对全部顺序，撤销记录只存在于原先的播放会话。
async function checkQueueReload(side, mainQueue, bottom) {
  const more = side + '.querySelector(\'.qrow[data-qpos="2"] [data-queue-more]\')'
  await evaluate(`${more}.scrollIntoView({ block: 'center', behavior: 'instant' })`)
  await pointer(more)
  await wait('刷新前可移出第三首', `${action('remove')}?.matches(':enabled')`)
  await pointer(action('remove'))
  const expected = playlistTracks.map(track => 'netease:' + track.id)
  expected.splice(3, 0, expected.pop())
  expected.splice(2, 1)
  const preferences = `JSON.parse(localStorage.getItem('miraiMusic.preferences.v1'))`
  await wait('当前可撤销，偏好中已保存剩下的 732 首', `${queueControl(side, 'undo')}?.matches(':enabled') && ${preferences}.queue.length === 732`)
  assert.deepEqual(await evaluate(`${preferences}.queue`), expected)
  const beforeReload = playbackCount
  const started = await evaluate('performance.timeOrigin')
  await send('Page.reload')
  await wait('新页面已从保存的偏好恢复', `performance.timeOrigin !== ${started} && !!${bottom} && !!${song(0)}`, 40000)
  await pointer(bottom)
  await wait('刷新后恢复同一队列、当前曲目和暂停状态', `
    ${mainQueue}?.textContent.includes('732 首') && !${queueControl(mainQueue, 'undo')} &&
    ${mainQueue}.querySelector('.qrow[aria-current="true"] .qt b')?.textContent === ${JSON.stringify(playlistTracks[1].title)} &&
    ${mainQueue}.querySelector('.qrow[data-qpos="2"] .qt b')?.textContent === ${JSON.stringify(playlistTracks[732].title)} &&
    ${select('.win-bottom [data-play]')}?.getAttribute('aria-label') === '播放' &&
    Array.from(document.querySelectorAll('audio')).every(audio => audio.paused)`)
  assert.deepEqual(await evaluate(`${preferences}.queue`), expected)
  assert.equal(playbackCount, beforeReload, '重新载入不会主动申请音频')
  await key('Escape')
}

// 正常分页读取 733 首模拟歌曲，分别从底栏和全屏入口检查关闭应用动效时的键盘浏览。
async function assertLongQueue() {
  playlistTracks = Array.from({ length: 733 }, (_, index) => {
    const id = String(50001 + index)
    const performers = guestPositions.includes(index) ? [{ id: '904', name: longQueueArtist }] : artistRefs
    return { ...tracks[0], id, title: '长队列歌曲 ' + (index + 1), artists: performers.map(artist => artist.name),
      artistRefs: performers, sourceUrl: 'https://music.163.com/song?id=' + id }
  })
  await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 740, deviceScaleFactor: 1, mobile: false })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const motionSeed = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.hostname === '127.0.0.1') {
      const key = 'miraiMusic.preferences.v1'
      const prefs = JSON.parse(localStorage.getItem(key))
      prefs.settings.motion = false
      localStorage.setItem(key, JSON.stringify(prefs))
    }`,
  })
  await send('Page.reload')
  await wait('733 首歌单完成分页同步', `${select('[data-pl-meta]')}?.textContent.includes('733')`)
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: motionSeed.identifier })
  const syncedReads = playlistReads
  const library = select('[data-nav="library"]')
  const pageTwo = select('[data-vue-pager="lib"] [data-slide-value="2"]')
  await pointer(library)
  await wait('大曲库可分页', `!!${pageTwo}`)
  await pointer(pageTwo)
  await pointer(select('[data-nav="connect"]'))
  await wait('离开曲库第二页进入内容导入', `!!${select('[data-panel="connect"].active')}`)
  await pointer(library)
  await wait('返回大曲库保留第 2 页', `${pageTwo}?.getAttribute('aria-current') === 'page'`)
  const imported = select('[data-custom="netease:10002"]')
  await pointer(imported)
  await wait('返回最近完整同步的 733 首歌单', `${select('[data-pl-meta]')}?.textContent.includes('733')`)
  assert.equal(playlistReads, syncedReads, '往返期间不重新发起整份歌单的分页请求')
  await pointer(imported)
  await wait('主动重选完成重新同步', `!${select('[data-panel="playlist"]')}?.textContent.includes('正在同步')`)
  assert.ok(playlistReads > syncedReads, '重选歌单仍会回源')
  await pointer(song(0))
  const bottom = select('[data-bottom-queue-toggle]')
  await pointer(bottom)
  const mainQueue = select('.main-queue')
  await wait('底栏显示长队列并获得焦点', `${mainQueue}?.contains(document.activeElement) && ${mainQueue}.textContent.includes('733 首')`)
  const mainRows = await assertLongNavigation(mainQueue)
  await screenshot('long-queue')
  await checkPendingQueueScroll(mainQueue)
  await editLongQueue(mainQueue)
  await key('Escape')
  await wait('主队列关闭', `!${mainQueue} && document.activeElement === ${bottom}`)
  await pointer(stageTrigger)
  await pointer(dockQueueTrigger)
  await assertQueueOpen()
  assert.equal(await evaluate('getComputedStyle(' + fullscreenQueue + ').transitionDuration'), '0s')
  await checkQueueRestoreAndLocate(fullscreenQueue)
  await key('Home')
  await assertFocusedTrack(fullscreenQueue, 0)
  await key('Enter')
  await wait('使用首曲继续全屏翻页回归', "document.activeElement.getAttribute('aria-current') === 'true'")
  const stageRows = await assertLongNavigation(fullscreenQueue)
  await key('Escape')
  await assertQueueClosed(dockQueueTrigger)
  await key('Escape')
  await wait('离开全屏后继续操作侧栏', `!(${stageOpen}) && document.activeElement === ${stageTrigger}`)
  const side = select('.win-body > .right')
  await checkQueueReplacement(side, mainQueue, bottom)
  await checkNarrowQueue(mainQueue, bottom)
  await checkFilteredDrop(side)
  await checkQueueReload(side, mainQueue, bottom)
  console.log(`733 首队列翻页后，底栏挂载 ${mainRows} 行，全屏挂载 ${stageRows} 行。`)
}

// 普通页面按最近访问回收，音乐库多选和本地资料草稿跨多次切换也必须保留。
async function checkPageCache() {
  await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 740, deviceScaleFactor: 1, mobile: false })
  // 通过路由切换检查真实组件的挂载与恢复。
  async function navigate(page) {
    await evaluate(`location.hash = '#/${page}'`)
    await wait('打开' + page, `!!${select('[data-panel="' + page + '"].active')}`)
  }
  await navigate('library')
  const row = select('[data-panel="library"] .row-select input')
  await pointer(select('[data-library-multiselect]'))
  await pointer(row)
  await wait('音乐库勾选一首歌', `${row}?.checked`)
  await navigate('upload')
  await evaluate(`${select('[data-local-manual-toggle]')}.click()`)
  const title = select('[data-up-title]')
  await evaluate(`${title}.value = '未提交的曲目'`)
  const albums = select('[data-panel="albums"]')
  await navigate('albums')
  await evaluate(`${albums}.dataset.cacheProbe = 'first'`)
  await navigate('artists')
  await navigate('albums')
  assert.equal(await evaluate(`${albums}.dataset.cacheProbe`), 'first', '相邻页面往返复用已有组件')
  for (const page of ['liked', 'recent', 'smart', 'albums']) await navigate(page)
  assert.equal(await evaluate(`${albums}.hasAttribute('data-cache-probe')`), false, '较早页面不再常驻')
  await navigate('upload')
  assert.equal(await evaluate(`${title}.value`), '未提交的曲目')
  await navigate('library')
  await wait('切换多页后多选仍保留', `${row}?.checked`)
  console.log('页面缓存回归通过，最近页面复用、旧页面释放，多选和手填草稿保留。')
}

// 用真实图片元素确认高分屏选图及失败回退，不访问平台 CDN。
async function checkAlbumCovers() {
  const base = 'https://p1.music.126.net/test-album/'
  const entries = tracks.slice(0, 3).map((track, i) => ({
    ...track, album: '专辑 ' + i, albumRef: { id: String(950 + i), name: '专辑 ' + i }, coverUrl: base + i + '.jpg',
  }))
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: base + '*' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 740, deviceScaleFactor: 2, mobile: false })
  await send('Page.navigate', { url: 'about:blank' })
  const seed = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.removeItem('miraiMusic.preferences.v1')
      localStorage.setItem('miraiMusic.publicPlaylists.v1', ${JSON.stringify(JSON.stringify([{ ...playlist, total: entries.length, tracks: entries }]))})`,
  })
  await send('Page.navigate', { url: origin + '/#/albums' })
  const images = `[...document.querySelectorAll('[data-panel="albums"] .feat img')]`
  await wait('三张专辑封面均成功解码', `${images}.length === 3 && ${images}.every(image => image.complete && image.naturalWidth)`)
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed.identifier })
  const urls = await evaluate(`${images}.map(image => image.currentSrc)`)
  assert.ok(urls.includes(base + '0.jpg?param=640y640'))
  assert.ok(urls.includes(base + '1.jpg'))
  assert.equal(urls.filter(url => !url.startsWith(base)).length, 1, '原图也失效时显示本机默认封面')
}

// 操作同一窗口的两份自建歌单，检查新建、改名、前进后退与删除后的历史地址。
async function checkLocalPlaylistRoutes() {
  await send('Page.navigate', { url: origin + '/#/playlist?index=0' })
  const name = select('[data-pl-name]')
  const create = select('[data-newpl]')
  const back = select('[data-nav-back]')
  const forward = select('[data-nav-fwd]')
  await wait('本机索引歌单挂载', `!!${name} && !!${create}`, 40000)
  const albumName = await evaluate(`${name}.textContent`)
  await pointer(create)
  await wait('新建第一份歌单', `${name}?.textContent === '新建歌单 1'`)
  const first = await evaluate('location.hash')
  assert.match(
    decodeURIComponent(first),
    /playlist=custom:[\da-f-]{36}$/
  )
  await pointer(create)
  await wait('新建第二份歌单', `${name}?.textContent === '新建歌单 2'`)
  const second = await evaluate('location.hash')
  assert.notEqual(first, second)
  await pointer(back)
  await wait('后退恢复第一份歌单', `location.hash === ${JSON.stringify(first)} && ${name}?.textContent === '新建歌单 1'`)
  const firstButton = select('.plist-row [data-custom].on')
  await pointer(firstButton)
  await pointer(firstButton, 'right')
  await pointer(action('rename-playlist'))
  await wait('名称获得焦点', 'document.activeElement?.getAttribute("aria-label") === "歌单名称"')
  await send('Input.insertText', { text: '改名后的歌单' })
  await key('Enter')
  await wait('原地址展示改名后的歌单', `location.hash === ${JSON.stringify(first)} && ${name}?.textContent === '改名后的歌单'`)
  await pointer(back)
  await wait('本机索引恢复原专辑标题', `location.hash === '#/playlist?index=0' && ${name}?.textContent === ${JSON.stringify(albumName)}`)
  await pointer(forward)
  await wait('前进恢复改名记录', `location.hash === ${JSON.stringify(first)} && ${name}?.textContent === '改名后的歌单'`)
  await pointer(forward)
  await wait('前进恢复第二份歌单', `location.hash === ${JSON.stringify(second)} && ${name}?.textContent === '新建歌单 2'`)
  await pointer(select('.plist-row [data-custom].on'))
  await pointer(firstButton, 'right')
  await pointer(action('delete-playlist'))
  await pointer(select('.plist-confirm .danger'))
  await wait('删除当前歌单返回首页', "location.hash === '#/'")
  await pointer(back)
  await wait('被删除的历史地址显示确切空态', `location.hash === ${JSON.stringify(second)} &&
    !${name} && !${select('.sidebar .plist.on')} && ${select('[data-panel="playlist"]')}?.textContent.includes('当前窗口找不到这份歌单。')`)
  await pointer(back)
  await wait('仍能返回保留的歌单', `location.hash === ${JSON.stringify(first)} && ${name}?.textContent === '改名后的歌单'`)
  await send('Page.reload')
  await wait(
    '重启后自建歌单仍按原地址恢复',
    `location.hash === ${JSON.stringify(first)} && ${name}?.textContent === '改名后的歌单'`
  )
  console.log('Chromium 自建歌单路由与持久化通过，新建、重选、重命名、删除和重启后均按原地址恢复。')
}

// 从旧版存储恢复歌单，验证界面去除旧入口并保留按位置播放、编辑与重载。
async function checkSavedPlaylist() {
  const refs = ['netease:301', 'netease:302', 'netease:301', 'netease:303']
  const savedKey = 'miraiMusic.uniPlaylists.v1'
  const savedId = 'uni:94023973-8753-4401-a2ec-11961c20f292'
  const playlistDoc = {
    format: 'tuneweave_uni_playlist_v1', id: 'portable-document-1', name: '旧版保存的合辑', description: '保留重复曲目',
    item_count: refs.length, created_at_ms: 1, updated_at_ms: 2, extensions: { duplicates_preserved: true },
    items: refs.map((source_ref, position) => ({
      id: `portable-entry-0${position}`, position, kind: 'track', source_ref, added_at_ms: 2, extensions: {},
      snapshot: { title: '已保存歌曲 ' + source_ref, artists: ['测试歌手'], album: null, duration_ms: 120000,
        isrc: null, cover_url: null, version_tags: [], extensions: { available_qualities: [] } },
    })),
  }
  const oldValue = JSON.stringify([{ id: savedId, document: playlistDoc }])
  const queue = select('.main-queue')
  const queueButton = select('[data-bottom-queue-toggle]')
  const positions = ids => `JSON.stringify(Array.from(${queue}?.querySelectorAll('.qrow .qt b') ?? [], row => Number(row.textContent.split(':').at(-1)))) === ${JSON.stringify(JSON.stringify(ids))}`
  const current = position => `${queue}?.querySelector('.qrow[aria-current="true"]')?.dataset.qpos === '${position}'`
  const row = position => select(`.main-queue .qrow[data-qpos="${position}"]`)
  // 底栏播放控制在队列浮层外；查看选择结果时从触发按钮重新打开队列。
  async function openQueue() {
    if (!await evaluate(`${queueButton}?.getAttribute('aria-expanded') === 'true'`)) await pointer(queueButton)
  }

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const seed = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `if (location.hostname === '127.0.0.1') localStorage.setItem(${JSON.stringify(savedKey)}, ${JSON.stringify(oldValue)});`,
  })
  await send('Page.navigate', { url: origin + '/#/connect' })
  await wait('内容导入页仍提供分享链接入口', `!!${select('#public-playlist-link')}`, 40000)
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: seed.identifier })
  assert.doesNotMatch(await evaluate(`${select('[data-panel="connect"]')}.textContent`), /Uni Playlist/i)
  await send('Page.navigate', { url: origin + '/#/playlist?playlist=' + encodeURIComponent(savedId) })
  await wait('旧的歌单地址仍能打开原副本', `${select('[data-pl-name]')}?.textContent === ${JSON.stringify(playlistDoc.name)}`)
  assert.doesNotMatch(await evaluate(`${select('[data-panel="playlist"]')}.textContent`), /Uni Playlist/i)
  assert.equal(await evaluate(`!!${select('[data-uni-export-playlist]')}`), false)
  assert.equal(playbackCount, 0)
  assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(savedKey)})`), oldValue)

  await pointer(select('[data-panel="playlist"] .banner-play'))
  await wait('播放歌单使用同一目录授权接口', `${select('[data-panel="playlist"] .trow.on')}?.textContent.includes('301')`)
  await wait('页面发起了播放权限查询', `${select('.win-bottom [data-play]')}?.getAttribute('aria-busy') === 'false'`)
  assert.ok(playbackPaths.some(path => path.endsWith('/netease/tracks/301/playback')))
  await openQueue()
  await wait('完整队列保留重复歌曲', positions([301, 302, 301, 303]))
  assert.equal(await evaluate(`!!${select('.main-queue [data-uni-export-queue]')}`), false)
  assert.doesNotMatch(await evaluate(`Array.from(${queue}.querySelectorAll('button'), button => [button.dataset.tooltip, button.dataset.nativeTooltip, button.getAttribute('aria-label')].join(' ')).join(' ')`), /Uni Playlist/i)
  await evaluate(`${row(1)}.focus()`)
  await key('ArrowDown')
  await wait('方向键选中第二次出现的歌曲', `document.activeElement === ${row(2)}`)
  await key('Enter')
  await wait('第二次出现的歌曲独立高亮', current(2))
  await pointer(select('.win-bottom [data-next]'))
  await openQueue()
  await wait('下一首沿真实位置向后播放', current(3))
  await pointer(select('.win-bottom [data-prev]'))
  await openQueue()
  await wait('上一首保持相同重复位置', current(2))
  await pointer(row(0) + '.querySelector("[data-queue-more]")')
  await wait('第一份重复项可独立移除', `${action('remove')}?.matches(':enabled')`)
  await pointer(action('remove'))
  await wait('只移除一次并重新定位当前项', `${positions([302, 301, 303])} && ${current(1)}`)
  await pointer(queueControl(queue, 'undo'))
  await wait('撤销恢复原位与原焦点', `${positions([301, 302, 301, 303])} && ${current(2)} && document.activeElement === ${row(0)}`)
  const shuffle = select('.win-bottom [data-shuffle]')
  await evaluate('window.testPlaylistRandom = Math.random; Math.random = () => 0')
  await pointer(shuffle)
  await pointer(select('.win-bottom [data-next]'))
  await evaluate('Math.random = window.testPlaylistRandom')
  await openQueue()
  await wait('随机下一首允许抽到同一歌曲的另一次出现', current(0))
  await pointer(select('.win-bottom [data-prev]'))
  await openQueue()
  await wait('随机上一首返回实际播放的重复位置', current(2))
  await pointer(row(3) + '.querySelector("[data-queue-more]")')
  await pointer(action('play-next'))
  await pointer(select('.win-bottom [data-next]'))
  await openQueue()
  await wait('指定下一首覆盖随机历史中的前进位置', current(3))
  await pointer(shuffle)
  await openQueue()
  await pointer(row(2))
  await pointer(row(2) + '.querySelector("[data-queue-more]")')
  await wait('当前项可下移且仍受移除保护', `${action('move-down')}?.matches(':enabled') && ${action('remove')}?.disabled`)
  await pointer(action('move-down'))
  await wait('移动后保持当前播放的那次出现', `${positions([301, 302, 303, 301])} && ${current(3)}`)
  await pointer(shuffle)
  const repeat = select('.win-bottom [data-repeat]')
  await pointer(repeat)
  await key('Enter')
  await wait('键盘切到单曲循环', `${repeat}.classList.contains('one')`)
  const beforeReload = playbackCount
  await send('Page.reload')
  await wait('重载后可打开本地歌单', `${select('[data-pl-name]')}?.textContent === ${JSON.stringify(playlistDoc.name)}`, 30000)
  await openQueue()
  await wait('重启保留队列顺序、重复项与当前项', `${positions([301, 302, 303, 301])} && ${current(3)}`)
  assert.equal(await evaluate(`${shuffle}.getAttribute('aria-pressed') === 'true' &&
    ${repeat}.getAttribute('aria-label') === '单曲循环' && ${repeat}.classList.contains('one')`), true)
  assert.equal(playbackCount, beforeReload)
  assert.equal(await evaluate(`localStorage.getItem(${JSON.stringify(savedKey)})`), oldValue)
  console.log('Chromium 旧歌单通过：无交换入口，旧地址仍有效，重复项可用键盘按位置播放并在重载后保留。')
}

try {
  if (!testOrigin && (process.env.MIRAI_CONTEXT_ISOLATE === '1' ||
      !await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1400) }).then(response => response.ok, () => false))) {
    const { createServer } = await import('vite')
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/context-menu-vite-cache', server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/context-menu-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu', '--mute-audio',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (rest + chunk).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => exceptions.push(error.message))
      if (packet.method === 'Runtime.exceptionThrown')
        exceptions.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })
  const closed = once(browser, 'close')
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
    await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 740, deviceScaleFactor: 1, mobile: false })
    if (process.argv.includes('--listen-only')) {
      const { checkListening } = await import('./listen.fixture.mjs')
      await checkListening({ origin, send, select, evaluate, wait, pointer, key, screenshot })
      assert.deepEqual(exceptions, [])
    } else if (process.argv.includes('--artist-avatar-only')) {
      await checkArtistAvatar()
      assert.deepEqual(exceptions, [])
    } else if (process.argv.includes('--local-playlist-routes')) {
      await checkLocalPlaylistRoutes()
      assert.deepEqual(exceptions, [])
    } else if (process.argv.includes('--saved-playlist-only')) {
      await checkSavedPlaylist()
      assert.deepEqual(exceptions, [])
    } else {
    const source = "if (location.hostname === '127.0.0.1') {" +
      "localStorage.setItem('miraiMusic.publicPlaylists.v1', " + JSON.stringify(JSON.stringify([playlist])) + ");" +
      "if (!localStorage.getItem('miraiMusic.preferences.v1')) localStorage.setItem('miraiMusic.preferences.v1', " +
      "JSON.stringify({version:1, settings:{glassStyle:'frosted', weather:false, autoUpdate:false}})); }"
    const initialSeed = await send('Page.addScriptToEvaluateOnNewDocument', { source })
    await send('Page.navigate', { url: origin + '/#/playlist?playlist=netease%3A10002' })
    await wait('导入歌单载入', song(2) + '?.textContent.includes(' + JSON.stringify(titles[2]) + ')', 40000)
    assert.doesNotMatch(await evaluate(`${select('[data-panel="playlist"]')}.textContent`), /Uni Playlist/i)
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: initialSeed.identifier })
    const bottomQueue = select('[data-bottom-queue-toggle]')
    await pointer(bottomQueue)
    await wait('首次启动的队列提供空态', `!!${select('.main-queue [data-empty-state][aria-label="播放队列为空"]')}`)
    await key('End')
    await key('Escape')
    await wait('空队列也能用键盘收起', `!${select('.main-queue')} && document.activeElement === ${bottomQueue}`)

    const backing = select('[data-nav-back]')
    const artist = song(0) + '.querySelectorAll(".track-row-artists a")[1]'
    const album = song(0) + '.querySelector(".alb a")'
    const beforeMetadata = playbackCount
    await pointer(artist)
    await wait('合作署名单独进入歌手详情', `location.hash.startsWith('#/artist?') &&
      location.hash.includes('id=902') && ${select('[data-panel="artist"] .trow')}?.textContent.includes(${JSON.stringify(titles[0])})`)
    await pointer(backing)
    const visiblePlaylist = select('[data-panel="playlist"].active:not([inert])')
    await wait('播放器后退回到原歌单', `location.hash.startsWith('#/playlist?playlist=') && !!${visiblePlaylist} && !!${album}`)
    await evaluate(`${album}.focus()`)
    await key('Enter')
    await wait('专辑链接支持键盘进入详情', `location.hash.startsWith('#/album?') &&
      location.hash.includes('id=903') && ${select('[data-panel="album"] .trow')}?.textContent.includes(${JSON.stringify(titles[0])})`)
    await pointer(backing)
    await wait('返回歌单继续使用原来的曲目操作', `location.hash.startsWith('#/playlist?playlist=') && !!${visiblePlaylist} && !!${artist}`)
    assert.equal(playbackCount, beforeMetadata, '点击歌手和专辑链接不会触发所在行的点播')

    await pointer(song(0), 'right')
    await wait('右键聚焦第一个菜单项', active + ' === "play"')
    assert.equal(await evaluate(action('mv') + '.textContent.trim()'), '观看 MV')
    assert.equal(capabilityCount, 0, '显示菜单前无需读取 MV 平台能力')
    assert.ok(await evaluate('(() => { const a = ' + menu + '.getBoundingClientRect(); const b = ' +
      select('[data-player]') + '.getBoundingClientRect(); return a.top >= b.top && a.left >= b.left && ' +
      'a.right <= b.right && a.bottom <= b.bottom; })()'), '菜单应在玻璃窗口范围内')
    const frosted = await evaluate('getComputedStyle(' + menu + ').backdropFilter')
    await assertCompactMenu()
    await screenshot('frosted')
    await key('End')
    assert.equal(await evaluate(active), 'add-to-new-playlist')
    await key('Escape')
    await wait('Esc 恢复歌曲播放入口的焦点', '!' + menu + ' && document.activeElement === ' + songPlay(0))
    await key('F10', true)
    await wait('Shift+F10 打开歌曲菜单', active + ' === "play"')
    await pointer(action('mv'))
    await wait('按真实 MV 标识进入播放页', "location.hash.includes('/mv/netease/9001')")
    await evaluate('history.back()')
    await wait('返回歌单并等右栏展开', `location.hash.startsWith('#/playlist?') && !!${song(2)} &&
      !!${select('.win-body:not(.mv-layout)')} && !${select('.win-body')}.getAnimations().length`)

    const openedCapabilities = capabilityCount
    for (const index of [1, 2]) {
      const more = song(index) + '.parentElement.querySelector("[aria-haspopup=menu]")'
      await pointer(more)
      await wait('更多操作打开歌曲菜单', '!!' + action('play'))
      assert.equal(await evaluate(action('mv') + '.textContent.trim()'), '查找 MV')
      await assertCompactMenu()
      if (index === 1) {
        const next = action('play-next')
        const nearRight = await evaluate(`(() => {
          const row = ${next}.getBoundingClientRect()
          return { x: row.right - 2, y: row.top + row.height / 2 }
        })()`)
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...nearRight })
        await wait('下一首播放的悬停区可到达右侧边距', `${next}.matches(':hover')`)
        await screenshot('frosted-short')
      }
      await key('Escape')
      await wait('关闭含关联查找的歌曲菜单', '!' + select('.context-menu'))
    }
    await pointer(song(3) + '.parentElement.querySelector("[aria-haspopup=menu]")')
    await wait('规范化字段也直接显示观看入口', '!!' + action('mv'))
    await key('Escape')
    await wait('关闭有 MV 的更多操作菜单', '!' + menu)
    assert.equal(lookupCount, 0, '歌曲菜单无需发起任何 MV 关联请求')
    assert.equal(capabilityCount, openedCapabilities)

    await pointer(song(0))
    await pointer(select('[data-bottom-queue-toggle]'))
    const rows = '[...document.querySelectorAll(".main-queue .qrow")]'
    await wait('播放后队列包含原歌曲', rows + '.length === 4')
    await assertQueueCovers(select('.main-queue'))
    assert.equal(await evaluate(`!!${queueControl(select('.main-queue'), 'undo')}`), false, '没有移除记录时不占用搜索空间')
    await screenshot('main-covers-frosted')
    await assertQueueMore(rows, select('.main-queue header h3'), 'frosted')
    await pointer(rows + '[1]', 'right')
    await wait('传送后的操作菜单聚焦且外围队列仍打开', active + ' === "play" && ' + rows + '.length === 4')
    await key('Escape')
    await wait('首次 Esc 只关闭队列子菜单', '!' + menu + ' && ' + rows + '.length === 4')
    await pointer(queueMore(rows, 2))
    await wait('队列第三首可在菜单里加入下一首', `${action('play-next')}?.matches(':enabled')`)
    await pointer(action('play-next'))
    await wait('菜单内的下一首播放调整实际队列顺序', `${rows}[1].textContent.includes(${JSON.stringify(titles[2])})`)
    await pointer(rows + '[2]', 'right')
    await wait('队列项提供移出动作', '!!' + action('remove'))
    await pointer(action('remove'))
    await wait('按真实身份移除后外围队列仍展开', rows + '.length === 3 && ' + rows +
      '.every(row => !row.textContent.includes(' + JSON.stringify(titles[1]) + '))')
    await key('Escape')

    const frostedQueue = await assertStageQueue('frosted')
    const materialSeed = await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "if (location.hostname === '127.0.0.1') { const key = 'miraiMusic.preferences.v1'; const prefs = JSON.parse(localStorage.getItem(key));" +
        "prefs.settings.glassStyle = 'liquid'; localStorage.setItem(key, JSON.stringify(prefs)); }",
    })
    await send('Page.reload')
    await wait('液态玻璃配置应用', '!!' + select('.liquid-win [data-player]') + ' && !!' + song(0))
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier: materialSeed.identifier })
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
    await pointer(song(0), 'right')
    await wait('液态菜单立即获得可用焦点', active + ' === "play"')
    assert.notEqual(await evaluate('getComputedStyle(' + menu + ').backdropFilter'), frosted)
    assert.equal(await evaluate('getComputedStyle(' + menu + ').transitionDuration'), '0s')
    await assertCompactMenu()
    await screenshot('liquid')
    await key('Escape')
    await wait('关闭曲目菜单后可操作全屏播放器', '!' + menu)
    await pointer(song(0))
    assert.notEqual(await assertStageQueue('liquid'), frostedQueue, '同一队列应随窗口切换材质')
    await wait('返回曲目界面', `${song(0)}?.getBoundingClientRect().width > 0`)
    await pointer(song(0), 'right')
    await wait('曲目菜单重新展开', active + ' === "play"')
    await send('Emulation.setDeviceMetricsOverride', { width: 510, height: 560, deviceScaleFactor: 1, mobile: false })
    assert.ok(await evaluate('(() => { const r = ' + menu + '.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; })()'),
      '缩窄后菜单仍能在当前窗口内访问')
    await assertScrollableMenu()
    await key('Escape')
    await assertLongQueue()
    await checkPageCache()
    await checkAlbumCovers()
    assert.deepEqual(exceptions, [])
    console.log('Chromium 回归通过：双材质队列搜索、窄窗与长队列导航、按真实位置整理、跨入口单步撤销。筛选下拖放使用合成 DragEvent。')
    }
  } finally {
    if (browser.exitCode === null) {
      await Promise.race([send('Browser.close', {}, null).catch(() => {}), delay(500)])
      await Promise.race([closed, delay(1000)])
      if (browser.exitCode === null) browser.kill()
    }
    await closed
  }
} finally {
  await server?.close()
}
