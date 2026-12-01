import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// node scripts/context-menu.browser.mjs 使用真实浏览器、应用路由和队列，平台响应由测试提供。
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
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target }) + '\0')
  })
}

// 模拟列表字段及播放页，记录不应由歌曲菜单发起的关联请求。
async function respond({ requestId, request }) {
  const path = new URL(request.url).pathname
  let body
  let code = request.method === 'OPTIONS' ? 204 : 404
  if (code !== 204) {
    if (path.endsWith('/netease/playlists/10002')) body = playlist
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
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

async function wait(label, expression) {
  for (const end = Date.now() + 10000; Date.now() < end;) {
    if (await evaluate(expression)) return
    await delay(45)
  }
  throw new Error(label + '\n' + await evaluate('location.href + "\\n" + document.body.innerText.slice(-700)') + '\n' + exceptions.join('\n'))
}

async function pointer(selector, button = 'left') {
  const point = await evaluate('(() => { const rect = (' + selector + ').getBoundingClientRect(); return {' +
    ' x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; })()')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, ...point, button, clickCount: 1 })
}

async function key(name, shift = false) {
  const codes = { ArrowDown: 40, ArrowUp: 38, End: 35, Home: 36, Escape: 27, Enter: 13, F10: 121 }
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

// 从真实更多按钮验证重复点击、连续切换和外部关闭，避免窗口级监听器抢先重开。
async function assertQueueMore(rows, outside, glass) {
  const first = queueMore(rows, 1)
  const second = queueMore(rows, 2)
  assert.equal(await evaluate(rows + '.every(row => row.querySelectorAll("button").length === 1)'), true)
  await pointer(first)
  await wait('队列更多展开并聚焦动作', `${first}.getAttribute('aria-expanded') === 'true' && ${active} === 'play'`)
  assert.equal(await evaluate(`${action('play-next')}.textContent.trim()`), '下一首播放')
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
  assert.ok(bounds.width <= 148, `菜单宽度为 ${bounds.width}px`)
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
      const last = ${action('mv')}
      return document.activeElement === last && panel.scrollTop > 0 &&
        last.getBoundingClientRect().bottom <= panel.getBoundingClientRect().bottom
    })()`)
    await key('Home')
    assert.equal(await evaluate(active), 'play')
  } finally {
    await evaluate("document.getElementById('context-test-height').remove()")
  }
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
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess', '--remote-debugging-pipe',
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
      if (packet.method === 'Runtime.exceptionThrown') exceptions.push(packet.params.exceptionDetails.text)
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
    const source = "if (location.hostname === '127.0.0.1') {" +
      "localStorage.setItem('miraiMusic.publicPlaylists.v1', " + JSON.stringify(JSON.stringify([playlist])) + ");" +
      "if (!localStorage.getItem('miraiMusic.preferences.v1')) localStorage.setItem('miraiMusic.preferences.v1', " +
      "JSON.stringify({version:1, settings:{glassStyle:'frosted', weather:false, autoUpdate:false}})); }"
    await send('Page.addScriptToEvaluateOnNewDocument', { source })
    await send('Page.navigate', { url: origin + '/#/playlist?playlist=netease%3A10002' })
    await wait('导入歌单载入', song(2) + '?.textContent.includes(' + JSON.stringify(titles[2]) + ')')

    const backing = select('[data-nav-back]')
    const artist = song(0) + '.querySelectorAll(".track-row-artists a")[1]'
    const album = song(0) + '.querySelector(".alb a")'
    const beforeMetadata = playbackCount
    await pointer(artist)
    await wait('合作署名单独进入歌手详情', `location.hash.startsWith('#/artist?') &&
      location.hash.includes('id=902') && ${select('[data-panel="artist"] .trow')}?.textContent.includes(${JSON.stringify(titles[0])})`)
    await pointer(backing)
    await wait('播放器后退回到原歌单', `location.hash.startsWith('#/playlist?playlist=') && !!${album}`)
    await evaluate(`${album}.focus()`)
    await key('Enter')
    await wait('专辑链接支持键盘进入详情', `location.hash.startsWith('#/album?') &&
      location.hash.includes('id=903') && ${select('[data-panel="album"] .trow')}?.textContent.includes(${JSON.stringify(titles[0])})`)
    await pointer(backing)
    await wait('返回歌单继续使用原来的曲目操作', `location.hash.startsWith('#/playlist?playlist=') && !!${artist}`)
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
    assert.equal(await evaluate(active), 'mv')
    await key('Escape')
    await wait('Esc 恢复歌曲播放入口的焦点', '!' + menu + ' && document.activeElement === ' + songPlay(0))
    await key('F10', true)
    await wait('Shift+F10 打开歌曲菜单', active + ' === "play"')
    await pointer(action('mv'))
    await wait('按真实 MV 标识进入播放页', "location.hash.includes('/mv/netease/9001')")
    await evaluate('history.back()')
    await wait('返回原来的歌单', '!!' + song(2))

    const openedCapabilities = capabilityCount
    for (const index of [1, 2]) {
      const more = song(index) + '.parentElement.querySelector("[aria-haspopup=menu]")'
      await wait('歌单返回后更多操作可点击', `(() => {
        const trigger = ${more}
        const box = trigger?.getBoundingClientRect()
        return box && box.width > 0 && trigger.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
      })()`)
      await pointer(more)
      await wait('更多操作打开歌曲菜单', '!!' + action('play'))
      assert.equal(await evaluate('!!' + action('mv')), false)
      assert.doesNotMatch(await evaluate(menu + '.textContent'), /MV/)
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
      await wait('关闭无 MV 的歌曲菜单', '!' + select('.context-menu'))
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

    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: "if (location.hostname === '127.0.0.1') { const key = 'miraiMusic.preferences.v1'; const prefs = JSON.parse(localStorage.getItem(key));" +
        "prefs.settings.glassStyle = 'liquid'; localStorage.setItem(key, JSON.stringify(prefs)); }",
    })
    await send('Page.reload')
    await wait('液态玻璃配置应用', '!!' + select('.liquid-win [data-player]') + ' && !!' + song(0))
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
    await pointer(select('.win-bottom [data-stage-toggle]'))
    const fullscreenQueue = select('.fs-queue')
    const fullscreenRows = '[...document.querySelectorAll(".fs-queue .qrow")]'
    await wait('全屏舞台已准备', `${select('[data-fs] [data-fsq-toggle]')}?.getBoundingClientRect().width > 0`)
    await pointer(select('[data-fs] [data-fsq-toggle]'))
    await wait('全屏队列已展开', `!${fullscreenQueue}.inert && ${fullscreenRows}.length === 4`)
    await assertQueueMore(fullscreenRows, select('.fs-queue-head > span:first-child'), 'liquid')
    await pointer(select('.fs-queue [data-fsq-toggle]'))
    await pointer(select('[data-fs] [data-stage-toggle]'))
    await wait('返回曲目界面', `${song(0)}?.getBoundingClientRect().width > 0`)
    await pointer(song(0), 'right')
    await wait('曲目菜单重新展开', active + ' === "play"')
    await send('Emulation.setDeviceMetricsOverride', { width: 510, height: 560, deviceScaleFactor: 1, mobile: false })
    assert.ok(await evaluate('(() => { const r = ' + menu + '.getBoundingClientRect(); return r.right <= innerWidth && r.bottom <= innerHeight; })()'),
      '缩窄后菜单仍能在当前窗口内访问')
    await assertScrollableMenu()
    assert.deepEqual(exceptions, [])
    console.log('Chromium 右键回归通过：双材质、菜单边距与滚动、键盘返回、按列表字段显示 MV、队列操作和减少动效。')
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
