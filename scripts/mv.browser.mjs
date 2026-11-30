import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 运行 node scripts/mv.browser.mjs，MIRAI_MV_ORIGIN 可指定本地打包预览地址。
const mediaUrl = 'https://media.example.test/test-video.webm'
const mediaPlatform = 'netease'
const album = {
  platform: mediaPlatform,
  id: '101',
  title: '浏览器验证 MV',
  artists: ['测试歌手'],
  coverUrl: '/images/pop-library.webp',
  durationMs: 1200,
  playCount: 23,
  sourceUrl: 'https://music.163.com/#/mv?id=101',
}
const related = {
  ...album,
  id: '102',
  title: '下一部推荐 MV',
  sourceUrl: 'https://music.163.com/#/mv?id=102',
}
const missingId = '14298179'
const playableWithoutDetailId = '104'
const missingSourceUrl = `https://music.163.com/mv?id=${missingId}`
const missingDetail = { detail: { code: 'not_found' } }
const linkedPlaylist = {
  platform: 'netease',
  id: '5103',
  title: 'MV 关联验证',
  coverUrl: null,
  pageNum: 1,
  pageSize: 1,
  total: 1,
  sourceUrl: 'https://music.163.com/playlist?id=5103',
  tracks: [
    {
      platform: 'netease',
      id: '1859245776',
      title: 'STAY',
      artists: ['The Kid LAROI', 'Justin Bieber'],
      album: 'STAY',
      durationMs: 141000,
      coverUrl: null,
      sourceUrl: 'https://music.163.com/song?id=1859245776',
      mvid: Number(missingId),
    },
  ],
}
const all = {
  search: true,
  detail: true,
  playback: true,
  comments: true,
  related: true,
}
const noComments = { ...all, comments: false }
const requests = []
let failMvCapabilities = false
const errors = []
const browserLogs = []
const pending = new Map()
let id = 0
let server
let browser
let browserExit
let session
let bytes
const glassStyle =
  process.env.MIRAI_MV_GLASS_STYLE === 'liquid' ? 'liquid' : 'match'

// 使用单独浏览器配置和调试管道，测试不会触碰用户浏览器状态。
async function startBrowser() {
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/mv-browser-'))
  browser = spawn(
    process.env.MIRAI_TEST_BROWSER ||
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    [
      '--headless=new',
      '--no-first-run',
      '--disable-background-networking',
      '--disable-gpu',
      '--remote-debugging-pipe',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--user-data-dir=' + profile,
      'about:blank',
    ],
    { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }
  )
  browserExit = once(browser, 'exit').catch(() => undefined)
  await once(browser, 'spawn')
  browser.once('exit', code => {
    for (const receive of pending.values())
      receive({ error: { message: `浏览器已退出 (${code})` } })
  })
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const messages = (rest + data).split('\0')
    rest = messages.pop()
    for (const message of messages) {
      const packet = JSON.parse(message)
      if (packet.id) pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused')
        void respond(packet.params).catch(error => errors.push(error.message))
      if (packet.method === 'Runtime.exceptionThrown') {
        const detail = packet.params.exceptionDetails
        errors.push(detail.exception?.description ?? detail.text)
      }
      if (
        packet.method === 'Log.entryAdded' &&
        packet.params.entry.level === 'error'
      ) {
        const { text, url } = packet.params.entry
        browserLogs.push(url ? `${url}: ${text}` : text)
      }
    }
  })
}

// 等待一次调试响应，并为断开连接的命令保留可定位的错误。
function send(method, params = {}, target = session) {
  const request = ++id
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => {
      pending.delete(request)
      reject(new Error(`${method} 超时`))
    }, 20000)
    pending.set(request, packet => {
      pending.delete(request)
      clearTimeout(timer)
      if (packet.error) reject(new Error(`${method} ${packet.error.message}`))
      else accept(packet.result)
    })
    browser.stdio[3].write(
      JSON.stringify({ id: request, method, params, sessionId: target }) + '\0'
    )
  })
}

// 浏览器内录制一段确定的小视频，保持媒体解码和播放由真实播放器处理。
async function recordVideo() {
  const canvas = Object.assign(document.createElement('canvas'), {
    width: 96,
    height: 54,
  })
  const context = canvas.getContext('2d')
  const stream = canvas.captureStream(20)
  const recorder = new MediaRecorder(stream, {
    mimeType: 'video/webm;codecs=vp8',
  })
  const done = new Promise(
    resolve => (recorder.ondataavailable = event => resolve(event.data))
  )
  recorder.start()
  for (let frame = 0; frame < 24; frame++) {
    context.fillStyle = frame % 2 ? '#282255' : '#7461ae'
    context.fillRect(0, 0, 96, 54)
    await new Promise(resolve => setTimeout(resolve, 45))
  }
  recorder.stop()
  const buffer = await (await done).arrayBuffer()
  stream.getTracks().forEach(track => track.stop())
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
}

// 夹具覆盖缺失的 MV、平台能力、评论翻页和推荐切换的真实接口形状。
function responseFor(url) {
  const route = url.pathname.split('/api/v1/')[1]
  if (route === 'platforms/mv')
    return failMvCapabilities
      ? null
      : { netease: all, kugou: noComments, kuwo: noComments }
  if (route === 'platforms/playlist-search') return ['netease']
  const [platform, section, resource, operation] = route.split('/')
  const pageNum = Number(url.searchParams.get('pageNum') ?? 1)
  const pageSize = Number(url.searchParams.get('pageSize') ?? 10)
  if (
    platform === linkedPlaylist.platform &&
    section === 'playlists' &&
    resource === linkedPlaylist.id
  )
    return linkedPlaylist
  if (section === 'search') {
    const page = { platform, pageNum, pageSize, total: 1, hasMore: false }
    if (resource === 'mvs') return { ...page, videos: [{ ...album, platform }] }
    return {
      ...page,
      total: 0,
      [resource === 'playlists' ? 'playlists' : 'tracks']: [],
    }
  }
  if (section !== 'mvs') return null
  if (
    platform === 'netease' &&
    !operation &&
    [missingId, playableWithoutDetailId].includes(resource)
  )
    return missingDetail
  const item = { ...(resource === related.id ? related : album), platform }
  if (
    operation === 'playback' &&
    (platform === 'kuwo' || resource === missingId)
  )
    return {
      status: 'unavailable',
      url: null,
      sourceUrl: resource === missingId ? missingSourceUrl : item.sourceUrl,
      quality: null,
    }
  if (operation === 'playback')
    return {
      status: 'full',
      url: mediaUrl,
      sourceUrl: item.sourceUrl,
      quality: null,
    }
  if (operation === 'related')
    return {
      kind: 'artist',
      videos: [album.id, missingId].includes(resource)
        ? [{ ...related, platform }]
        : [],
    }
  if (operation === 'comments')
    return {
      platform,
      pageNum,
      pageSize,
      total: null,
      hasMore: pageNum === 1,
      comments: [
        {
          id: String(pageNum),
          author: '评论作者',
          avatarUrl: null,
          content: `第 ${pageNum} 页评论`,
          createdAt: 1720000000000,
          likeCount: 8,
        },
      ],
    }
  return {
    ...item,
    description: '验证 MV 详情和播放器状态',
    publishedAt: 1720000000000,
    qualities: [],
  }
}

// 向浏览器返回只含安全公开占位数据的 API 和生成的试播素材。
async function respond({ requestId, request }) {
  const url = new URL(request.url)
  const media = request.url === mediaUrl
  const data = media ? true : responseFor(url)
  requests.push(url.pathname + url.search)
  try {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: data && data !== missingDetail ? 200 : 404,
      responseHeaders: [
        { name: 'access-control-allow-origin', value: '*' },
        {
          name: 'content-type',
          value: media ? 'video/webm' : 'application/json',
        },
      ],
      body: media
        ? bytes
        : Buffer.from(JSON.stringify(data ?? { detail: 'Not Found' })).toString(
            'base64'
          ),
    })
  } catch (error) {
    if (!error.message.includes('Invalid InterceptionId')) throw error
  }
}

// 在页面里检查路由、焦点和真实 HTMLVideoElement 状态。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (exceptionDetails)
    throw new Error(
      exceptionDetails.exception?.description ?? exceptionDetails.text
    )
  return result.value
}

// 等到真实 DOM 和异步接口完成，再执行下一项交互。
async function wait(label, expression) {
  for (const end = Date.now() + 15000; Date.now() < end;) {
    if (await evaluate(expression)) return
    await delay(45)
  }
  throw new Error(
    `${label}：${await evaluate('location.hash + " / " + document.body.innerText.slice(-600)')}\n最近请求 ${requests.slice(-12).join(', ')}\n${[...errors, ...browserLogs.slice(-10)].join('\n')}`
  )
}

// 测试通过浏览器的指针输入触发交互，确保被点击的控件可以真正命中。
async function click(expression, button = 'left') {
  const point = await evaluate(`(() => {
    const target = ${expression}
    if (!target) return null
    target.scrollIntoView({block:'center'})
    const box = target.getBoundingClientRect()
    return {x: box.x + box.width / 2, y: box.y + box.height / 2}
  })()`)
  assert.ok(point, `未找到可点击控件 ${expression}`)
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    ...point,
    button,
    clickCount: 1,
  })
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    ...point,
    button,
    clickCount: 1,
  })
}

// 只有配置了输出目录时才保存当前验收画面。
async function saveScreenshot(name) {
  const directory = process.env.MIRAI_MV_SCREENSHOTS
  if (!directory) return
  await mkdir(directory, { recursive: true })
  const { data } = await send('Page.captureScreenshot', { fromSurface: true })
  await writeFile(resolve(directory, name), Buffer.from(data, 'base64'))
}

const section = 'document.querySelector(\'[data-panel="mv"]\')'
const text =
  label => `[...${section}.querySelectorAll('button,a,[role=tab]')].find(element =>
  (element.getAttribute('aria-label') || element.textContent.trim()) === ${JSON.stringify(label)} &&
  !element.matches(':disabled') && element.getClientRects().length)`
const body = value =>
  `document.body.innerText.includes(${JSON.stringify(value)})`

try {
  let origin = process.env.MIRAI_MV_ORIGIN || 'http://127.0.0.1:1420'
  const running =
    process.env.MIRAI_MV_ORIGIN ||
    (await fetch(`${origin}/src/api/mv.ts`, {
      signal: AbortSignal.timeout(1200),
    }).then(
      response =>
        response.ok &&
        response.headers.get('content-type')?.includes('javascript'),
      () => false
    ))
  if (!running) {
    server = await createServer({
      configLoader: 'runner',
      cacheDir: '.tmp/mv-vite-cache',
      server: { port: 0, hmr: false },
    })
    await server.listen(0)
    origin = `http://127.0.0.1:${server.httpServer.address().port}`
  }
  await startBrowser()
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  session = (await send('Target.attachToTarget', { targetId, flatten: true }))
    .sessionId
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Log.enable')
  await send('Page.bringToFront')
  bytes = await evaluate(`(${recordVideo})()`)
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1400,
    height: 950,
    mobile: false,
    deviceScaleFactor: 1,
  })
  await send('Fetch.enable', {
    patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: mediaUrl }],
  })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({version:1,settings:{motion:false,autoUpdate:false,weather:false,glassStyle:${JSON.stringify(glassStyle)}}}))
      localStorage.setItem('miraiMusic.publicPlaylists.v1', JSON.stringify(${JSON.stringify([linkedPlaylist])}))
    `,
  })
  await send('Page.navigate', { url: `${origin}/#/search` })
  await wait(
    'MV 搜索入口',
    "!!document.querySelector('[data-slide-value=mvs]')"
  )
  await click("document.querySelector('[data-slide-value=mvs]')")
  await evaluate(
    "document.querySelector('[data-panel=search] [data-search-input]').focus()"
  )
  await send('Input.insertText', { text: '测试 MV' })
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
    text: '\r',
  })
  await send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: 'Enter',
    code: 'Enter',
    windowsVirtualKeyCode: 13,
  })
  await wait('MV 搜索结果', "!!document.querySelector('.mv-hit')")
  await click("document.querySelector('.mv-hit')")
  await wait(
    '进入独立 MV 页面',
    `${section}?.classList.contains('active') && ${body(album.title)}`
  )
  assert.equal(
    await evaluate(
      `!!document.querySelector('.${glassStyle === 'liquid' ? 'liquid' : 'glass'}-win')`
    ),
    true
  )

  // 页面控件通过有意义的可访问名称定位，避免依赖视觉类名。
  await wait('播放按钮', `!!(${text('播放 MV')})`)
  await click(text('播放 MV'))
  await wait(
    '视频真实解码',
    `${section}.querySelector('video')?.currentTime > 0`
  )
  const volume = `${section}.querySelector('[aria-label="MV 音量"]')`
  await click(volume)
  await wait(
    '音量滑杆控制当前视频',
    `${section}.querySelector('video').volume === Number(${volume}.value) && ${volume}.value !== '0.7'`
  )
  await click(text('评论'))
  await wait('首屏 MV 评论', body('第 1 页评论'))
  await click(text('下一页'))
  await wait('翻到下一页 MV 评论', body('第 2 页评论'))
  await click(text('相关推荐'))
  await wait('同歌手 MV 推荐', body(related.title))
  await click(
    `[...${section}.querySelectorAll('button,a')].find(element => element.textContent.includes(${JSON.stringify(related.title)}))`
  )
  await wait(
    '推荐打开新 MV',
    `location.hash.endsWith('/102') && ${body(related.title)}`
  )

  await saveScreenshot(
    `mv-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )
  await send('Emulation.setDeviceMetricsOverride', {
    width: 720,
    height: 800,
    mobile: false,
    deviceScaleFactor: 1,
  })
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  assert.equal(
    await evaluate(`${section}.scrollWidth <= ${section}.clientWidth + 1`),
    true
  )

  await send('Page.navigate', { url: `${origin}/#/mv/kuwo/101` })
  await wait(
    '换平台后显示对应 MV',
    `location.hash.endsWith('/kuwo/101') && ${body('酷我音乐')} && !!(${text('播放 MV')})`
  )
  await click(text('播放 MV'))
  await wait('未获授权时显示不可播', body('该 MV 当前不可播放'))
  await click(text('评论'))
  await wait('未接通的平台明确显示评论状态', body('当前平台暂未提供 MV 评论。'))

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1400,
    height: 950,
    mobile: false,
    deviceScaleFactor: 1,
  })
  await send('Page.navigate', {
    url: `${origin}/#/playlist?playlist=netease%3A${linkedPlaylist.id}`,
  })
  const linkedTrackRow = `document.querySelector('[data-vue-tracklist] .trow')`
  await wait(
    '打开带 mvid 的歌曲列表',
    `${linkedTrackRow}?.textContent.includes('STAY')`
  )
  await click(linkedTrackRow, 'right')
  const watchMv = `document.querySelector('.context-menu [data-action="mv"]')`
  await wait('关联歌曲右键显示观看 MV', `!!${watchMv}`)
  await click(watchMv)
  await wait(
    '详情返回资源不存在时说明缺失并保留播放查询入口',
    `location.hash.endsWith('/netease/${missingId}') && ${body('原平台暂未返回该 MV 的公开详情')} && !!(${text('播放 MV')})`
  )
  assert.equal(
    await evaluate(`${section}.querySelector('h1').textContent.trim()`),
    'STAY'
  )
  const openSource = text('打开原平台')
  assert.equal(await evaluate(`${openSource}?.href`), missingSourceUrl)
  assert.equal(await evaluate(`!!(${text('重新加载 MV 信息')})`), false)
  await click(text('播放 MV'))
  await wait('由播放接口确认不可播', body('该 MV 当前不可播放'))
  await saveScreenshot('mv-source-unavailable.png')
  await click(text('评论'))
  await wait('详情缺失时独立获取 MV 评论', body('第 1 页评论'))
  await click(text('相关推荐'))
  await wait('详情缺失时独立获取 MV 推荐', body(related.title))

  await send('Page.navigate', {
    url: `${origin}/#/mv/netease/${playableWithoutDetailId}`,
  })
  await wait(
    '另一部详情缺失的 MV 也可单独请求播放',
    `${body('原平台暂未返回该 MV 的公开详情')} && !!(${text('播放 MV')})`
  )
  await click(text('播放 MV'))
  await wait(
    '独立播放接口成功时视频真实解码',
    `${section}.querySelector('video')?.currentTime > 0`
  )

  assert.ok(requests.some(path => path.includes('/search/mvs?')))
  assert.ok(
    requests.some(
      path => path.includes('/mvs/101/comments?') && path.includes('pageNum=2')
    )
  )
  assert.ok(requests.some(path => path.includes('/mvs/102')))
  assert.ok(requests.some(path => path.includes('/kuwo/mvs/101/playback')))
  assert.ok(requests.includes(`/api/v1/netease/mvs/${missingId}`))
  assert.ok(requests.includes(`/api/v1/netease/mvs/${missingId}/playback`))
  assert.ok(
    requests.includes(`/api/v1/netease/mvs/${playableWithoutDetailId}/playback`)
  )
  assert.equal(
    requests.some(path => path.includes('/kuwo/mvs/101/comments')),
    false
  )

  // 模拟 IPC，验证桌面版无需线上详情或能力接口也能解码同一支 MV。
  failMvCapabilities = true
  await evaluate(`(() => {
    globalThis.isTauri = true
    globalThis.mvCommands = []
    window.__TAURI_INTERNALS__ = {
      async invoke(name, args) {
        if (!name.startsWith('netease_mv_')) return null
        globalThis.mvCommands.push([name, args.id])
        const detail = ${JSON.stringify({ ...album, id: missingId, title: 'STAY (Official Video)', sourceUrl: missingSourceUrl, qualities: ['1080p'] })}
        if (name === 'netease_mv_detail') return args.id === detail.id ? detail : null
        if (args.id === detail.id) return { status: 'full', url: ${JSON.stringify(mediaUrl)}, quality: '1080p', sourceUrl: detail.sourceUrl }
        return { status: 'unavailable', url: null, quality: null, sourceUrl: ${JSON.stringify(album.sourceUrl)} }
      }
    }
  })()`)
  const desktopRequestsFrom = requests.length
  await send('Page.navigate', { url: `${origin}/#/mv/netease/${missingId}` })
  await wait('桌面版显示网易云直连详情', body('STAY (Official Video)'))
  await click(text('播放 MV'))
  await wait(
    '线上能力接口失败时桌面版仍真实解码',
    `${section}.querySelector('video')?.currentTime > 0`
  )
  await send('Page.navigate', { url: `${origin}/#/mv/netease/${album.id}` })
  await wait('桌面原平台详情缺失', body('原平台暂未返回该 MV 的公开详情'))
  await click(text('播放 MV'))
  await wait('桌面原平台返回不可播放', body('该 MV 当前不可播放'))
  assert.deepEqual(await evaluate('globalThis.mvCommands'), [
    ['netease_mv_detail', missingId],
    ['netease_mv_playback', missingId],
    ['netease_mv_detail', album.id],
    ['netease_mv_playback', album.id],
  ])
  assert.equal(
    requests.slice(desktopRequestsFrom).some(path => path.includes('/netease/mvs/')),
    false
  )
  assert.deepEqual(errors, [])
  console.log(
    'MV Chromium 回归通过（接口与 IPC 夹具、真实视频元素）：搜索、播放、资源不可用、评论、推荐、窄窗与减少动效。'
  )
} finally {
  if (browser?.pid && browser.exitCode === null) {
    void send('Browser.close', {}, null).catch(() => undefined)
    await Promise.race([browserExit, delay(1000)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}
