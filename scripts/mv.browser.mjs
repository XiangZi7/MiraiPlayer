import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 运行 node scripts/mv.browser.mjs，MIRAI_MV_ORIGIN 可指定本地打包预览地址。
const mediaUrl = 'https://media.example.test/test-video.webm'
const emojiBase = 'https://s1.music.126.net/style/web2/emt/emoji_'
const emojiImage =
  'iVBORw0KGgoAAAANSUhEUgAAABUAAAAVCAIAAAAmdTLBAAAAGklEQVR42mP4f9qXEsQwqn9U/6j+Uf0jVD8ABx2ZzbTE/ekAAAAASUVORK5CYII='
const emojiRequests = new Set()
const mediaPlatform = 'netease'
const album = {
  platform: mediaPlatform,
  id: '101',
  title: '浏览器验证 MV',
  artists: ['测试歌手'],
  coverUrl: '/images/pop-library.webp',
  durationMs: 4300,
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
const lookupTrackId = '1859245777'
const lookupTrackTitle = '待查找 MV 的歌曲'
const trackLookupPath = `/api/v1/netease/tracks/${lookupTrackId}/mv`
const missingSourceUrl = `https://music.163.com/mv?id=${missingId}`
const missingDetail = { detail: { code: 'not_found' } }
const commentPageCursor = '1720000000015'
const replyCursor = '1720000000001'
const replyPath = `/api/v1/netease/mvs/${album.id}/comments/1/replies`
const firstReply = {
  id: '11',
  author: '回复作者',
  avatarUrl: null,
  content: '第一条楼中楼回复[流泪]',
  createdAt: 1720000000001,
  likeCount: null,
  ipLocation: '浙江',
  replyTo: { id: '18', author: '听众', content: '原来的对话' },
}
const secondReply = {
  ...firstReply,
  id: '12',
  content: '重复边界回复',
  replyTo: null,
}
const lastReply = {
  ...firstReply,
  id: '13',
  content: '第二页的新回复',
  replyTo: {
    id: firstReply.id,
    author: firstReply.author,
    content: firstReply.content,
  },
}
const staleReplyText = '收起后迟到的回复'
const linkedPlaylist = {
  platform: 'netease',
  id: '5103',
  title: 'MV 关联验证',
  coverUrl: null,
  pageNum: 1,
  pageSize: 2,
  total: 2,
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
    {
      platform: 'netease',
      id: lookupTrackId,
      title: lookupTrackTitle,
      artists: ['测试歌手'],
      album: '测试专辑',
      durationMs: 96000,
      coverUrl: null,
      sourceUrl: `https://music.163.com/song?id=${lookupTrackId}`,
    },
  ],
}
const all = {
  search: true,
  detail: true,
  playback: true,
  comments: true,
  related: true,
  trackLookup: true,
}
const noComments = { ...all, comments: false }
const requests = []
let failMvCapabilities = false
let heldReply
let heldTail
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
      '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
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
  for (let frame = 0; frame < 96; frame++) {
    context.fillStyle = frame % 2 ? '#282255' : '#7461ae'
    context.fillRect(0, 0, 96, 54)
    await new Promise(resolve => setTimeout(resolve, 45))
  }
  recorder.stop()
  const buffer = await (await done).arrayBuffer()
  stream.getTracks().forEach(track => track.stop())
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
}

const commentPageSize = 30
const knownCommentTotal = 106
const knownRootComments = 77
const lastCommentPage = Math.ceil(knownRootComments / commentPageSize)
const relatedRootComments = 217
const relatedCommentTotal = 244
const relatedLastCommentPage = Math.ceil(relatedRootComments / commentPageSize)
const oldPageSizeError = {
  detail: [
    {
      type: 'less_than_equal',
      loc: ['query', 'pageSize'],
      msg: 'Input should be less than or equal to 100',
      input: String(relatedCommentTotal),
      ctx: { le: 100 },
    },
  ],
}

// 夹具覆盖缺失的 MV、平台能力、评论翻页和推荐切换的真实接口形状。
function responseFor(url) {
  const route = url.pathname.split('/api/v1/')[1]
  if (route === 'platforms/mv')
    return failMvCapabilities
      ? null
      : {
          netease: { ...all, commentReplies: true },
          kugou: noComments,
          kuwo: noComments,
        }
  if (route === 'platforms/comment-actions')
    return [{ platform: 'netease', resourceKinds: ['mv'], post: true, reply: true, like: false }]
  if (route === 'platforms/playlist-search') return ['netease']
  if (url.pathname === trackLookupPath) return { id: related.id }
  const [platform, section, resource, operation, parentCommentId, collection] =
    route.split('/')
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
      videos: resource === missingId
        ? Array.from({ length: 16 }, (_, index) => ({
            ...related, platform, id: String(index + 201), title: '同歌手推荐 ' + (index + 1),
          }))
        : resource === album.id ? [{ ...related, platform }] : [],
    }
  if (operation === 'comments' && collection === 'replies') {
    const nextPage = url.searchParams.has('cursor')
    return {
      platform,
      mvId: resource,
      parentCommentId,
      total: 3,
      hasMore: !nextPage,
      nextCursor: nextPage ? null : replyCursor,
      replies: nextPage ? [secondReply, lastReply] : [firstReply, secondReply],
    }
  }
  if (operation === 'comments') {
    const hot = url.searchParams.get('sort') === 'hot'
    const threaded = url.searchParams.get('threaded') === 'true'
    if (threaded && !hot && pageSize > 100) return oldPageSizeError
    const start = (pageNum - 1) * pageSize
    const rootCount =
      hot ? commentPageSize * 2
      : resource === album.id ? knownRootComments
      : resource === related.id ? relatedRootComments
      : 20
    const hasMore = pageNum * pageSize < rootCount
    const total =
      hot ? null
      : resource === album.id ? knownCommentTotal
      : resource === related.id ? relatedCommentTotal
      : null
    return {
      platform,
      pageNum,
      pageSize,
      total,
      hasMore,
      nextCursor:
        threaded && !hot && hasMore
          ? String(Number(commentPageCursor) - (pageNum - 1))
          : null,
      comments: Array.from(
        { length: Math.min(pageSize, rootCount - start) },
        (_, index) => {
          const position = start + index
          const hasReplies = threaded && !hot && position === 0
          const customAddress = position === commentPageSize + 1
          return {
            id: String(position + 1),
            author: '评论作者',
            avatarUrl: null,
            content: customAddress
              ? '地址字段校验评论'
              : `${hot ? '热门' : ''}第 ${Math.floor(position / commentPageSize) + 1} 页评论 · 第 ${position + 1} 条${hasReplies ? '[流泪][大笑][流泪]🙂[保留字面][男孩]' : ''}`,
            ipLocation: position === 0 ? '江苏' : customAddress ? '192.0.2.7' : null,
            replyCount: hasReplies ? 3 : null,
            replyTo: hasReplies
              ? { id: '19', author: '听众', content: '上方引用的短评[大笑]' }
              : null,
            createdAt: customAddress ? null : 1720000000000 - position,
            likeCount: customAddress ? null : 8,
          }
        }
      ),
    }
  }
  return {
    ...item,
    description:
      '这段简介用于验证长文的折叠和展开，也包含足够多的文字以便覆盖桌面与窄窗口。'.repeat(
        12
      ),
    publishedAt: 1720000000000,
    qualities: ['720', '1080'],
  }
}

// 为生成的试播素材提供字节范围，浏览器才能验证真实拖动跳转。
function mediaResponse(headers) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(headers.Range ?? headers.range ?? '')
  const start = Number(range?.[1] ?? 0)
  const end = Math.min(
    range?.[2] ? Number(range[2]) : bytes.length - 1,
    bytes.length - 1
  )
  const available = start <= end
  const body = available ? bytes.subarray(start, end + 1) : Buffer.alloc(0)
  const responseHeaders = [
    { name: 'accept-ranges', value: 'bytes' },
    { name: 'content-length', value: String(body.length) },
  ]
  if (range) {
    responseHeaders.push({
      name: 'content-range',
      value: available
        ? `bytes ${start}-${end}/${bytes.length}`
        : `bytes */${bytes.length}`,
    })
  }
  return {
    responseCode: range ? (available ? 206 : 416) : 200,
    responseHeaders,
    body: body.toString('base64'),
  }
}

// 向浏览器返回安全的 API 夹具与生成的试播素材。
async function respond({ requestId, request }) {
  if (request.url.startsWith(emojiBase)) {
    emojiRequests.add(request.url)
    const available = request.url !== `${emojiBase}0.png`
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: available ? 200 : 404,
      responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
      body: available ? emojiImage : '',
    })
    return
  }
  const url = new URL(request.url)
  const media = request.url === mediaUrl
  let data = media ? null : responseFor(url)
  let delayed
  if (
    heldReply &&
    url.pathname === replyPath &&
    url.searchParams.get('cursor') === replyCursor
  ) {
    delayed = heldReply
    heldReply = undefined
    data = { ...data, replies: [{ ...lastReply, content: staleReplyText }] }
  }
  if (
    heldTail &&
    url.pathname === `/api/v1/netease/mvs/${related.id}/comments` &&
    url.searchParams.get('sort') === 'latest' &&
    (Number(url.searchParams.get('pageSize')) > 100 ||
      url.searchParams.get('cursor') === commentPageCursor)
  ) {
    delayed = heldTail
    heldTail = undefined
  }
  const response = media
    ? mediaResponse(request.headers)
    : {
        responseCode:
          data === oldPageSizeError ? 422
          : data && data !== missingDetail ? 200
          : 404,
        responseHeaders: [],
        body: Buffer.from(JSON.stringify(data ?? { detail: 'Not Found' })).toString(
          'base64'
        ),
      }
  requests.push(url.pathname + url.search)
  if (delayed) {
    delayed.started()
    await delayed.release
  }
  try {
    await send('Fetch.fulfillRequest', {
      requestId,
      ...response,
      responseHeaders: [
        ...response.responseHeaders,
        { name: 'access-control-allow-origin', value: '*' },
        {
          name: 'content-type',
          value: media ? 'video/webm' : 'application/json',
        },
      ],
    })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier/.test(error.message))
      throw error
  } finally {
    delayed?.finished()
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

// 同时验证表情名称、官方来源和实际解码结果，不把失败的图片占位视为通过。
function loadedEmoji(container, token, id, count = 1) {
  const selector = JSON.stringify(`[data-comment-emoji][alt="${token}"]`)
  return `Array.from((${container})?.querySelectorAll(${selector}) ?? []).filter(image => image.naturalWidth === 21 && image.src === ${JSON.stringify(`${emojiBase}${id}.png`)}).length === ${count}`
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

// 通过真实按键事件覆盖快捷键与菜单的焦点流转。
async function pressKey(key, code, windowsVirtualKeyCode) {
  const params = { key, code, windowsVirtualKeyCode }
  await send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    ...params,
    text: key === 'Enter' ? '\r' : key.length === 1 ? key : '',
  })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...params })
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
const player = `${section}.querySelector('[data-mv-video-player]')`
const video = `${player}.querySelector('video')`
const details = `${section}.querySelector('[data-mv-details]')`
const comments = `${section}.querySelector('[data-mv-comments]')`
const commentList = `${comments}.querySelector('[aria-label="MV 评论"]')`
const commentHeader = `${comments}.querySelector('[data-music-comments-header]')`
const commentFooter = `${comments}.querySelector('[data-music-comments-footer]')`
const commentIndexStatus = `${commentFooter}?.querySelector('[role="status"]')`
const recommendations = `${section}.querySelector('[data-mv-related]')`
const relatedTab = `${section}.querySelector('[role="tab"][data-slide-value="related"]')`
const commentsTab = `${section}.querySelector('[role="tab"][data-slide-value="comments"]')`
const commentBody = `${comments}.querySelector('[data-music-comments-list]')`
const text =
  label => `[...${section}.querySelectorAll('button,a,[role=tab]')].find(element =>
  (element.getAttribute('aria-label') || element.textContent.trim()) === ${JSON.stringify(label)} &&
  !element.closest('[inert]') && !element.matches(':disabled') && element.getClientRects().length)`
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
  bytes = Buffer.from(await evaluate(`(${recordVideo})()`), 'base64')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1400,
    height: 950,
    mobile: false,
    deviceScaleFactor: 1,
  })
  await send('Fetch.enable', {
    patterns: [
      { urlPattern: '*/api/v1/*' },
      { urlPattern: mediaUrl },
      { urlPattern: `${emojiBase}*.png` },
    ],
  })
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `
      localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({version:1,settings:{motion:${glassStyle === 'liquid'},autoUpdate:false,weather:false,glassStyle:${JSON.stringify(glassStyle)}}}))
      localStorage.setItem('miraiMusic.publicPlaylists.v1', JSON.stringify(${JSON.stringify([linkedPlaylist])}))
    `,
  })
  await send('Page.navigate', { url: `${origin}/#/search` })
  await wait(
    'MV 搜索入口',
    "!!document.querySelector('[data-slide-value=mvs]')"
  )
  await evaluate("document.querySelector('[data-slide-value=mvs]').focus()")
  await pressKey('Enter', 'Enter', 13)
  await wait('切换到 MV 分类', "document.querySelector('[data-slide-value=mvs]')?.getAttribute('aria-pressed') === 'true'")
  await evaluate(
    "document.querySelector('[data-top-search][data-search-input]').focus()"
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
  const mvSearchCount = () => requests.filter(path => path.includes('/search/mvs?')).length
  const initialSearches = mvSearchCount()
  await evaluate("location.hash = '/connect'")
  await wait('切到内容导入', "!!document.querySelector('[data-panel=connect].active')")
  await evaluate("history.back()")
  await wait('返回时恢复同一关键词和 MV 分类', "!!document.querySelector('[data-panel=search].active .mv-hit')")
  assert.equal(mvSearchCount(), initialSearches, '返回搜索不重复请求这页结果')
  await evaluate("document.querySelector('[data-top-search]').form.requestSubmit()")
  await wait('重新提交后仍有 MV 结果', "!!document.querySelector('[data-panel=search] .mv-hit')")
  assert.equal(mvSearchCount(), initialSearches + 1, '主动提交同一关键词会重新搜索')
  await click("document.querySelector('.mv-hit')")
  await wait(
    '进入独立 MV 页面',
    `${section}?.classList.contains('active') && ${body(album.title)}`
  )
  assert.equal(await evaluate(`!!(${text('打开原平台')})`), false)
  await wait(
    '宽窗中视频位于标题上方，推荐位于画面右侧',
    `(() => {
      const frame = ${player}?.getBoundingClientRect()
      const heading = ${section}.querySelector('h1')?.getBoundingClientRect()
      const related = ${recommendations}?.getBoundingClientRect()
      return frame && heading && related &&
        heading.top >= frame.bottom - 1 && related.left >= frame.right - 1
    })()`
  )
  assert.equal(
    await evaluate(
      `${details} && ${relatedTab}?.getAttribute('aria-selected') === 'true' &&
        ${commentsTab}?.getAttribute('aria-controls') === ${comments}?.id &&
        ${relatedTab}.getAttribute('aria-controls') === ${recommendations}?.id &&
        ${comments}.inert && !${recommendations}.inert`
    ),
    true
  )
  assert.equal(
    await evaluate(
      `!!document.querySelector('.${glassStyle === 'liquid' ? 'liquid' : 'glass'}-win')`
    ),
    true
  )

  // 页面控件通过有意义的可访问名称定位，避免依赖视觉类名。
  const centerPlay = `[...${player}.querySelectorAll('button[aria-label="播放 MV"]')].find(element =>
    !element.closest('[data-mv-controls]') && element.getClientRects().length)`
  await wait('空闲画面中央有可见播放按钮', `!!(${centerPlay})`)
  await wait(
    '初始观看页已呈现推荐',
    `!!${recommendations}.querySelector('[data-mv-related-card="${related.id}"]')`
  )
  await wait('标题、资料与标签已稳定', `${section}.querySelector('[data-slide-pill]')?.style.opacity === '1' &&
    !${section}.getAnimations().length`)
  await saveScreenshot(
    `mv-watch-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )
  await evaluate(`${video}.loop = true`)
  await click(centerPlay)
  await wait('视频真实解码', `${video}?.currentTime > 0`)
  const volume = `${section}.querySelector('[aria-label="MV 音量"]')`
  await click(volume)
  await wait(
    '音量滑杆控制当前视频',
    `${section}.querySelector('video').volume === Number(${volume}.value) && ${volume}.value !== '0.7'`
  )
  const startingVolume = await evaluate(`${video}.volume`)
  await evaluate(`${player}.focus({ preventScroll: true })`)
  await pressKey('k', 'KeyK', 75)
  await wait('K 键暂停 MV', `${video}.paused`)
  await pressKey('m', 'KeyM', 77)
  await wait(
    'M 键静音',
    `(${video}.muted || ${video}.volume === 0) && !!(${text('取消静音 MV')})`
  )
  await click(text('取消静音 MV'))
  await wait(
    '取消静音恢复实际音量',
    `!${video}.muted && Math.abs(${video}.volume - ${startingVolume}) < 0.001`
  )

  const seek = `${player}.querySelector('[aria-label="MV 播放进度"]')`
  await wait(
    '进度条加载完成',
    `${seek} && !${seek}.disabled && ${video}.seekable.length > 0 && ${video}.seekable.end(0) > 0`
  )
  await click(seek)
  await wait(
    '进度条将视频跳到中段',
    `!${video}.seeking && Math.abs(${video}.currentTime / ${video}.duration - 0.5) < 0.15`
  )
  await evaluate(`${player}.focus({ preventScroll: true })`)
  await pressKey('j', 'KeyJ', 74)
  await wait('J 键快退至片头', `!${video}.seeking && ${video}.currentTime < 0.05`)

  const speed = `${player}.querySelector('button[aria-label^="MV 倍速"]')`
  const speedMenu = `document.getElementById(${speed}?.getAttribute('aria-controls'))`
  await click(speed)
  await wait(
    '倍速菜单聚焦于当前值',
    `${speedMenu}?.contains(document.activeElement) && document.activeElement.textContent.trim() === '1×'`
  )
  await pressKey('ArrowDown', 'ArrowDown', 40)
  await wait(
    '方向键移动到下一档倍速',
    `${speedMenu}?.contains(document.activeElement) && document.activeElement.textContent.trim() === '1.25×'`
  )
  await pressKey('Enter', 'Enter', 13)
  await wait(
    '键盘切换实际倍速并恢复入口焦点',
    `${video}.playbackRate === 1.25 && document.activeElement === ${speed}`
  )

  if (await evaluate('document.fullscreenEnabled')) {
    await evaluate(`${player}.focus({ preventScroll: true })`)
    await pressKey('f', 'KeyF', 70)
    await wait('F 键进入全屏', `document.fullscreenElement === ${player}`)
    await wait('全屏内可退出', `!!(${text('退出全屏')})`)
    await click(speed)
    await wait('全屏倍速在视频层展开并可以聚焦',
      `${player}.contains(${speedMenu}) && ${speedMenu}?.contains(document.activeElement)`)
    await click(`${speedMenu}.querySelector('[data-choice="1.5"]')`)
    await wait('全屏倍速生效', `${video}.playbackRate === 1.5 && document.activeElement === ${speed}`)
    const quality = `${player}.querySelector('button[aria-label^="MV 清晰度"]')`
    await click(quality)
    await wait('全屏清晰度菜单在画面内且不超过边界', `(() => {
      const menu = document.getElementById(${quality}.getAttribute('aria-controls'))
      const rect = menu?.getBoundingClientRect()
      return ${player}.contains(menu) && menu?.querySelector('[data-choice="1080"]') &&
        rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
    })()`)
    await saveScreenshot(`mv-fullscreen-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`)
    await click(text('退出全屏'))
    await wait('从控制栏退出全屏', '!document.fullscreenElement')
  }

  await evaluate(`${player}.focus({ preventScroll: true })`)
  await pressKey(' ', 'Space', 32)
  await wait(
    '空格继续播放并显示画面',
    `!${video}.paused && !${video}.seeking && ${video}.currentTime > 0.1`
  )
  await saveScreenshot(
    `mv-playing-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )
  await evaluate('document.activeElement?.blur()')
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2 })
  await wait(
    '播放时闲置自动隐藏控制栏',
    `${player}.dataset.chromeHidden === 'true'`
  )
  await evaluate(`${player}.focus({ preventScroll: true })`)
  await pressKey('k', 'KeyK', 75)
  await wait(
    '键盘唤醒控制栏并暂停',
    `${video}.paused && ${player}.dataset.chromeHidden !== 'true'`
  )
  await evaluate(`${video}.loop = false`)

  const descriptionToggle = `${details}.querySelector('button[aria-expanded]')`
  const description = `${details}.querySelector('[data-mv-description]')`
  await wait(
    '长简介默认折叠并关联对应正文',
    `${descriptionToggle}?.getAttribute('aria-expanded') === 'false' &&
      ${descriptionToggle}.getAttribute('aria-controls') === ${description}?.id`
  )
  const collapsedHeight = await evaluate(
    `${description}.getBoundingClientRect().height`
  )
  await click(text('展开简介'))
  await wait(
    '展开简介更新可访问状态并显示更多正文',
    `${descriptionToggle}?.getAttribute('aria-expanded') === 'true' &&
      !${description}.getAnimations().length &&
      ${description}.getBoundingClientRect().height > ${collapsedHeight} + 1`
  )
  await click(text('收起简介'))
  await wait(
    '收起简介恢复折叠高度',
    `${descriptionToggle}?.getAttribute('aria-expanded') === 'false' &&
      !${description}.getAnimations().length &&
      ${description}.getBoundingClientRect().height <= ${collapsedHeight} + 1`
  )

  await click(relatedTab)
  await pressKey('ArrowRight', 'ArrowRight', 39)
  await wait('方向键切换到评论并移动焦点',
    `document.activeElement === ${commentsTab} && ${recommendations}.inert && !${comments}.inert`)
  await wait('首屏 MV 评论显示 30 条主评论',
    `${body('第 1 页评论')} && ${commentList}?.children.length === ${commentPageSize}`)
  const topCommentText = `[...${comments}.querySelectorAll('[data-comment-text]')].find(text => text.textContent.includes('第 1 页评论'))`
  await evaluate(`(${topCommentText})?.scrollIntoView({ block: 'center' })`)
  await wait(
    '正文表情实际解码，普通文字和未知表情原样显示',
    `${loadedEmoji(topCommentText, '[流泪]', 356, 2)} &&
      ${loadedEmoji(topCommentText, '[大笑]', 86)} &&
      (${topCommentText}).textContent.includes('🙂[保留字面][男孩]')`
  )
  assert.ok(
    emojiRequests.has(`${emojiBase}0.png`),
    '编号为 0 的表情也应尝试加载'
  )
  const commentLocation = `${comments}.querySelector('[data-mv-comment-location]')`
  await wait(
    '紧凑评论保留属地与可访问提示，窄行可收起属地',
    `(() => {
      const marker = ${commentLocation}
      return marker?.lastElementChild?.textContent.trim() === '江苏' &&
        marker.getAttribute('aria-label') === 'IP 属地 江苏' &&
        (marker.dataset.tooltip ?? marker.dataset.nativeTooltip ?? marker.title) === 'IP 属地 江苏'
    })()`
  )
  const scroll = await evaluate(`${commentBody}.scrollTop = 160`)
  await click(relatedTab)
  await click(commentsTab)
  await wait('切回评论保留阅读位置', `!${comments}.inert && !${comments}.getAnimations().length && Math.abs(${commentBody}.scrollTop - ${scroll}) < 1`)
  await evaluate(`${commentBody}.scrollTop = 0`)
  await saveScreenshot(
    `mv-comments-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )
  await wait(
    '顶层评论显示回复对象与公开引用',
    `${comments}.querySelector('[data-mv-reply-target]')?.textContent.includes('@听众') &&
      ${comments}.querySelector('blockquote')?.textContent.includes('上方引用的短评')`
  )
  await wait(
    '引用正文同样渲染官方表情',
    loadedEmoji(`${comments}.querySelector('blockquote')`, '[大笑]', 86)
  )
  assert.equal(requests.some(path => path.startsWith(replyPath)), false)
  const thread = `${comments}.querySelector('[data-mv-comment-replies]')`
  await click(text('查看 3 条回复'))
  await wait(
    '点开回复才显示真实楼中楼',
    `${thread}?.getClientRects().length && ${thread}.innerText.includes('第一条楼中楼回复') &&
      [...${thread}.querySelectorAll('[data-mv-reply-target]')].some(target => target.textContent.includes('@听众'))`
  )
  await wait('楼中楼正文显示官方表情', loadedEmoji(thread, '[流泪]', 356))
  assert.ok(requests.includes(`${replyPath}?pageSize=10`))
  assert.equal(
    await evaluate(`${text('收起回复')}.getAttribute('aria-expanded')`),
    'true'
  )

  const intercepted = Promise.withResolvers()
  const release = Promise.withResolvers()
  const sent = Promise.withResolvers()
  heldReply = {
    started: intercepted.resolve,
    release: release.promise,
    finished: sent.resolve,
  }
  try {
    await click(text('加载更多回复'))
    const pendingRequest = await Promise.race([
      intercepted.promise.then(() => true),
      delay(5000, false, { ref: false }),
    ])
    assert.ok(pendingRequest, '等待中的楼中楼分页请求已经发出')
    await click(text('收起回复'))
    await wait('收起回复后隐藏楼中楼内容', `!${thread}?.getClientRects().length`)
  } finally {
    release.resolve()
  }
  await sent.promise
  await click(text('查看 3 条回复'))
  await wait('重新展开回复可继续分页', `!!(${text('加载更多回复')})`)
  assert.equal(await evaluate(body(staleReplyText)), false)
  await click(text('加载更多回复'))
  await wait(
    '楼中楼追加新回复并过滤跨页重复项',
    `${thread}?.innerText.includes('第二页的新回复') &&
      ${thread}.innerText.split('重复边界回复').length === 2 &&
      !(${text('加载更多回复')})`
  )
  await wait(
    '分页后的回复挂在已加载的回复目标下面',
    `${thread}.querySelector('[data-comment-reply-id="11"] ul [data-comment-reply-id="13"]')?.textContent.includes('第二页的新回复')`
  )
  assert.ok(
    requests
      .map(path => new URL(path, origin))
      .some(url =>
        url.pathname === replyPath &&
        url.searchParams.get('pageSize') === '10' &&
        url.searchParams.get('cursor') === replyCursor
      )
  )
  await evaluate(`${thread}.scrollIntoView({ block: 'center' })`)
  await saveScreenshot(
    `mv-comment-replies-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )
  const lastPageButton = text(`第 ${lastCommentPage} 页`)
  await wait(
    `MV 评论标签显示总数，底栏显示实际第 ${lastCommentPage} 页入口`,
    `${commentsTab}?.innerText.includes('${knownCommentTotal}') &&
      ${commentFooter}.contains(${lastPageButton}) &&
      ${commentFooter}.getBoundingClientRect().top >= ${commentBody}.getBoundingClientRect().bottom - 1 &&
      !${commentHeader}?.innerText.includes('条评论') &&
      !/共 [0-9]+ 页|每页 [0-9]+ 条/.test(${commentFooter}.innerText)`
  )
  const beforeJump = requests.length
  await click(lastPageButton)
  await wait(
    'MV 评论可以直接打开末页',
    `${body(`第 ${lastCommentPage} 页评论`)} &&
      (${lastPageButton})?.getAttribute('aria-current') === 'page' &&
      !(${text('下一页')})`
  )
  await click(text('第 1 页'))
  await wait(
    'MV 评论返回第一页后仍显示真实回复入口',
    `${body('第 1 页评论')} && !!(${text('查看 3 条回复')})`
  )
  await click(text('下一页'))
  await wait(
    'MV 评论第二页从第 31 条开始且包含待校验地址的评论',
    `${commentList}?.children.length === ${commentPageSize} &&
      ${commentList}.firstElementChild?.innerText.includes('第 2 页评论 · 第 31 条') &&
      ${body('地址字段校验评论')}`
  )
  assert.equal(
    requests.slice(beforeJump).some(path => path.includes(`/mvs/${album.id}/comments?`)),
    false,
    '末页、首页和第 2 页在同一批已加载评论内直接切换'
  )
  assert.equal(await evaluate(`!!(${text('查看 3 条回复')})`), false)
  assert.equal(await evaluate(`!!${commentLocation}`), false)
  assert.equal(await evaluate(`${comments}.innerText.includes('192.0.2.7')`), false)
  await click(text('热门'))
  await wait('切换热门评论回到第一页', body('热门第 1 页评论'))
  await click(text('下一页'))
  await wait('热门评论按页码继续翻页', body('热门第 2 页评论 · 第 31 条'))
  await click(relatedTab)
  await wait('同歌手 MV 推荐', `${body(related.title)} && !${recommendations}.getAnimations().length`)
  const endIntercepted = Promise.withResolvers()
  const endRelease = Promise.withResolvers()
  const endSent = Promise.withResolvers()
  heldTail = {
    started: endIntercepted.resolve,
    release: endRelease.promise,
    finished: endSent.resolve,
  }
  try {
    await click(
      `${recommendations}.querySelector('[data-mv-related-card="${related.id}"]')`
    )
    await wait(
      '推荐打开新 MV',
      `location.hash.endsWith('/102') && ${body(related.title)}`
    )
    await wait('更换 MV 后推荐回到第一页并显示空态', `!${recommendations}.inert && ${body('暂无相关推荐')}`)
    await click(commentsTab)
    const endPending = await Promise.race([
      endIntercepted.promise.then(() => true),
      delay(5000, false, { ref: false }),
    ])
    assert.ok(endPending, '后续批次无需点击便开始统计')
    await wait(
      '统计期间保留首页和数字分页',
      `${body('第 1 页评论')} &&
        (${text('第 1 页')})?.getAttribute('aria-current') === 'page' &&
        ${commentFooter}?.contains(${text('第 2 页')}) &&
        (${commentIndexStatus})?.classList.contains('sr-only') &&
        (${commentIndexStatus}).textContent.includes('正在统计总页数') &&
        !${comments}.innerText.includes('正在统计页数') &&
        !${comments}.innerText.includes('末页') &&
        !(${text(`第 ${relatedLastCommentPage} 页`)})`
    )
    const requestsBeforeCachedPage = requests.length
    await click(text('第 2 页'))
    await wait(
      '统计期间仍能直接翻阅已读取的页面',
      `${body('第 2 页评论')} && (${text('第 2 页')})?.getAttribute('aria-current') === 'page'`
    )
    assert.equal(
      requests
        .slice(requestsBeforeCachedPage)
        .some(path => path.includes(`/mvs/${related.id}/comments?`)),
      false
    )
  } finally {
    endRelease.resolve()
  }
  await endSent.promise
  const indexedLastPage = text(`第 ${relatedLastCommentPage} 页`)
  await wait(
    '后台统计完成后显示准确的末页数字并保留当前页',
    `${body('第 2 页评论')} &&
      (${text('第 2 页')})?.getAttribute('aria-current') === 'page' &&
      ${commentsTab}?.innerText.includes('${relatedCommentTotal}') &&
      ${commentFooter}.contains(${indexedLastPage}) &&
      !(${commentIndexStatus}) &&
      !/末页|共 [0-9]+ 页|每页 [0-9]+ 条/.test(${commentFooter}.innerText)`
  )
  await click(indexedLastPage)
  await wait(
    '点击已知的最后页码直接打开最后七条主评论',
    `${body(`第 ${relatedLastCommentPage} 页评论`)} &&
      ${commentList}?.children.length === 7 &&
      (${indexedLastPage})?.getAttribute('aria-current') === 'page' &&
      !(${text('下一页')})`
  )
  await click(text('第 1 页'))
  await wait('末页读取后仍能返回第一页', body('第 1 页评论'))
  const tailVerifiedThrough = requests.length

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
  await wait(
    '窄窗互动区在资料下方，播放控制无横向溢出，关闭动效时立即切换',
    `(() => {
      const controls = ${player}.querySelector('[data-mv-controls]')
      const commentBounds = ${comments}?.getBoundingClientRect()
      const tabBounds = ${commentsTab}?.getBoundingClientRect()
      return controls && controls.scrollWidth <= controls.clientWidth + 1 &&
        commentBounds && tabBounds && tabBounds.top >= ${details}.getBoundingClientRect().bottom - 1 &&
        commentBounds.top >= tabBounds.bottom && getComputedStyle(${comments}).transitionDuration === '0s'
    })()`
  )
  await saveScreenshot(
    `mv-narrow-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`
  )

  await click(text('热门'))
  await wait('重新切换热门评论', body('热门第 1 页评论'))
  const oldIndexIntercepted = Promise.withResolvers()
  const oldIndexRelease = Promise.withResolvers()
  const oldIndexSent = Promise.withResolvers()
  heldTail = {
    started: oldIndexIntercepted.resolve,
    release: oldIndexRelease.promise,
    finished: oldIndexSent.resolve,
  }
  try {
    await click(text('最新'))
    const oldIndexPending = await Promise.race([
      oldIndexIntercepted.promise.then(() => true),
      delay(5000, false, { ref: false }),
    ])
    assert.ok(oldIndexPending, '刷新最新排序时后台统计已开始')
    await click(text('热门'))
    await wait('切换排序会停止此前的页数统计', body('热门第 1 页评论'))
  } finally {
    oldIndexRelease.resolve()
  }
  await oldIndexSent.promise
  assert.equal(await evaluate(`!!(${indexedLastPage})`), false)
  assert.equal(
    requests
      .slice(tailVerifiedThrough)
      .some(path => path.includes(`/mvs/${related.id}/comments?`) && path.includes('pageNum=3')),
    false,
    '旧排序迟到的结果不会继续请求下一批或显示旧页数'
  )

  await send('Page.navigate', { url: `${origin}/#/mv/kuwo/101` })
  await wait(
    '换平台后显示对应 MV',
    `location.hash.endsWith('/kuwo/101') && ${body('酷我音乐')} && !!(${text('播放 MV')})`
  )
  await click(text('播放 MV'))
  await wait('未获授权时显示不可播', body('该 MV 当前不可播放'))
  await wait('不可播放时收起无效控制栏和未开放的评论区，保留返回入口',
    "!document.querySelector('[data-mv-controls], [data-mv-comments]') && !!document.querySelector('.mv-center [data-mv-return]')")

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
  assert.equal(await evaluate(`!!(${text('打开原平台')})`), false)
  assert.equal(await evaluate(`!!(${text('重新加载 MV 信息')})`), false)
  await click(text('播放 MV'))
  await wait('由播放接口确认不可播', body('该 MV 当前不可播放'))
  await saveScreenshot('mv-source-unavailable.png')
  await wait('详情缺失时独立获取 MV 推荐', body('同歌手推荐 16'))
  await evaluate(`${recommendations}.scrollTop = 240`)
  await click(commentsTab)
  await wait('详情缺失时独立获取 MV 评论', body('第 1 页评论'))
  // 开发服务中仅向隔离页面写入模拟账号，不提交评论、不接触真实授权。
  const sessionModule = await evaluate(`performance.getEntriesByType('resource').find(({ name }) =>
    new URL(name).pathname.endsWith('/src/services/player/playback-session.ts'))?.name`)
  if (sessionModule) {
    await evaluate(`(async () => {
      const { playbackAccount } = await import(${JSON.stringify(sessionModule)})
      playbackAccount.value = { userId: '987', nickname: '评论测试', comments: true }
    })()`)
    const reply = `${comments}.querySelector('[aria-label="回复 评论作者"]')`
    const input = `${comments}.querySelector('[data-comment-editor] textarea')`
    await wait('评论可在原楼层内回复', `!!${reply} && !!(${text('发表评论')})`)
    await evaluate(`${reply}.focus()`)
    await pressKey('Enter', 'Enter', 13)
    await wait('输入框在列表内获得焦点', `document.activeElement === ${input}`)
    await send('Input.insertText', { text: '未发送的 MV 回复' })
    await saveScreenshot(`mv-draft-${glassStyle === 'liquid' ? 'liquid' : 'frosted'}.png`)
    await click(relatedTab)
    await pressKey('Escape', 'Escape', 27)
    await wait('切回推荐恢复列表滚动位置', `!${recommendations}.inert && ${recommendations}.scrollTop === 240`)
    await click(commentsTab)
    await wait('切换分区和隐藏期间的 Esc 不清空未发送的回复', `${input}?.value === '未发送的 MV 回复'`)
    await evaluate(`${input}.focus()`)
    await pressKey('Escape', 'Escape', 27)
    await wait('Esc 收起当前回复并恢复焦点', `!${input} && document.activeElement === ${reply}`)
    await evaluate(`(async () => {
      const { playbackAccount } = await import(${JSON.stringify(sessionModule)})
      playbackAccount.value = null
    })()`)
  }

  await send('Page.navigate', {
    url: `${origin}/#/playlist?playlist=netease%3A${linkedPlaylist.id}`,
  })
  const lookupTrackRow = `[...document.querySelectorAll('[data-vue-tracklist] .trow')].find(row => row.textContent.includes(${JSON.stringify(lookupTrackTitle)}))`
  const lookupTrigger = `${lookupTrackRow}?.parentElement?.querySelector('.context-trigger')`
  await wait('缺少 MV 编号的曲目出现', `!!(${lookupTrigger})`)
  await evaluate(`${lookupTrigger}.focus()`)
  await pressKey('ContextMenu', 'ContextMenu', 93)
  await wait('键盘菜单显示查找 MV 命令', `${watchMv}?.textContent.includes('查找 MV')`)
  assert.equal(requests.includes(trackLookupPath), false)
  // 查找 MV 之后还有歌单操作，按实际可用项顺序逐项导航。
  await pressKey('Home', 'Home', 36)
  const mvPosition = await evaluate(`[...${watchMv}.closest('[role="menu"]').querySelectorAll('button:enabled')].indexOf(${watchMv})`)
  assert.ok(mvPosition >= 0)
  for (let i = 0; i < mvPosition; i++) await pressKey('ArrowDown', 'ArrowDown', 40)
  await wait('查找 MV 可通过键盘聚焦', `document.activeElement === ${watchMv}`)
  await pressKey('Enter', 'Enter', 13)
  await wait('从曲目查询到 MV 后沿用播放器历史打开', `location.hash.endsWith('/netease/${related.id}')`)
  assert.equal(requests.filter(path => path === trackLookupPath).length, 1)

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
  const commentRequests = requests
    .map(path => new URL(path, origin))
    .filter(url => url.pathname === `/api/v1/netease/mvs/${album.id}/comments`)
  assert.ok(commentRequests.some(({ searchParams }) =>
    searchParams.get('sort') === 'latest' &&
    searchParams.get('pageNum') === '1' &&
    searchParams.get('pageSize') === '100' &&
    searchParams.get('threaded') === 'true' &&
    !searchParams.has('cursor')
  ))
  const tailRequests = requests
    .slice(0, tailVerifiedThrough)
    .map(path => new URL(path, origin))
    .filter(
      ({ pathname, searchParams }) =>
        pathname === `/api/v1/netease/mvs/${related.id}/comments` &&
        searchParams.get('sort') === 'latest' &&
        (searchParams.get('pageNum') !== '1' || searchParams.get('pageSize') !== '100')
    )
    .map(({ searchParams }) => [
      searchParams.get('pageNum'),
      searchParams.get('pageSize'),
      searchParams.get('threaded'),
      searchParams.get('cursor'),
    ])
  assert.deepEqual(
    tailRequests,
    [
      ['1', String(relatedCommentTotal), 'true', null],
      ['2', '100', 'true', commentPageCursor],
      ['3', '100', 'true', String(Number(commentPageCursor) - 1)],
    ],
    '增大批次会重新从第一页校验，旧接口则复用已有首批和真实游标'
  )
  assert.ok(commentRequests.some(({ searchParams }) =>
    searchParams.get('sort') === 'hot' &&
    searchParams.get('pageNum') === '2' &&
    searchParams.get('pageSize') === String(commentPageSize) &&
    !searchParams.has('cursor')
  ))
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
        const detail = ${JSON.stringify({ ...album, id: missingId, title: 'STAY (Official Video)', sourceUrl: missingSourceUrl, qualities: ['1080'] })}
        if (name === 'netease_mv_detail') return args.id === detail.id ? detail : null
        if (args.id === detail.id) return { status: 'full', url: ${JSON.stringify(mediaUrl)}, quality: '1080', sourceUrl: detail.sourceUrl }
        return { status: 'unavailable', reason: 'rights_restricted', url: null, quality: null, sourceUrl: ${JSON.stringify(album.sourceUrl)} }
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
  await wait('网易云版权方停用提示', body('应版权方要求，该 MV 暂时无法播放'))
  assert.equal(await evaluate(`${section}.querySelector('video')?.hasAttribute('src')`), false)
  assert.equal(await evaluate(`!!(${text('打开原平台')})`), false)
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
    'MV Chromium 回归通过（接口与 IPC 夹具、真实视频元素）：搜索、播放、进度、静音、倍速、焦点、控制栏显隐、资源不可用、评论、推荐、观看页布局与减少动效。'
  )
} finally {
  if (browser?.pid && browser.exitCode === null) {
    void send('Browser.close', {}, null).catch(() => undefined)
    await Promise.race([browserExit, delay(1000)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}
