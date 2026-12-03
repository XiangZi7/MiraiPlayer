import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/track-comments.browser.mjs 可用 MIRAI_TRACK_COMMENTS_ORIGIN 指定打包预览。
const tracks = ['评论验证第一首', '评论验证第二首 · 一段明显更长、需要在全屏底栏截断的曲名'].map((title, index) => ({
  platform: 'netease',
  id: String(301 + index),
  title,
  artists: ['测试歌手'],
  album: '歌曲评论验证专辑',
  durationMs: 45_000,
  coverUrl: null,
  sourceUrl: 'https://music.163.com/song?id=' + (301 + index),
  mvid: 9001,
  subtitle: index ? '用于验证切歌时底栏垂直位置稳定的副标题' : undefined,
}))
const playlist = {
  platform: 'netease',
  id: '10002',
  title: '歌曲评论验证歌单',
  coverUrl: null,
  pageNum: 1,
  pageSize: 2,
  total: 2,
  tracks,
  sourceUrl: 'https://music.163.com/playlist?id=10002',
}
const knownTotal = 106
const knownTopLevel = 77
const lastPage = Math.ceil(knownTopLevel / 10)
const lastPageContent = '第一首歌曲末页评论'
const staleText = '切歌不应出现的旧评论'
// 用一页有长有短的评论验证实际可视行数，长评也能滚到末尾。
const additionalComments = [
  ['云边散步', '下雨的时候听刚好合适。'],
  ['鲸鱼睡着了', '这一段前奏好熟悉。'],
  ['夜车', '后来路过同一条街又听到了。'],
  ['旧磁带', '耳机里听到的那层和声好清楚。'],
  ['小纸船', '又回来听一遍。'],
  ['微风见过你', '后半段越听越喜欢。'],
  ['橙子汽水', '收藏了，下次通勤再听。'],
  [
    '河岸边',
    '主歌进来的时候我以为会到熟悉的旋律，没想到第二段用了另一种唱法。伴奏很轻，但鼓点又特别清楚。戴着耳机走过江边，正好和路灯亮起来的时间对上了。'.repeat(
      3
    ),
  ],
  [
    '一盏路灯',
    '这个版本我从第一遍一直听到现在。慢慢熟悉之后才发现，歌手在每次唱到同一句的时候都会有一点变化。结尾的乐器留了很长的尾音，等它完全落下去再关掉播放器，感觉像把一整段小故事听完。'.repeat(
      3
    ),
  ],
]
const emojiBase = 'https://s1.music.126.net/style/web2/emt/emoji_'
const emojiImage =
  'iVBORw0KGgoAAAANSUhEUgAAABUAAAAVCAIAAAAmdTLBAAAAGklEQVR42mP4f9qXEsQwqn9U/6j+Uf0jVD8ABx2ZzbTE/ekAAAAASUVORK5CYII='
const glassStyle =
  process.env.MIRAI_TRACK_COMMENTS_GLASS_STYLE === 'liquid'
    ? 'liquid'
    : 'frosted'
const requests = []
let actionFixturesEnabled = false
let likedInFixture = false
let rejectNextWrite = false
const pending = new Map()
const errors = []
let heldPage
let heldTrack
let browser
let session
let serial = 0
let server

// 生成无声 PCM 夹具，保持连续播放与播放时钟由真实浏览器处理。
function silentAudio() {
  const rate = 8000
  const size = rate * 45 * 2
  const wav = Buffer.alloc(size + 44)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(rate, 24)
  wav.writeUInt32LE(rate * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(size, 40)
  return wav
}
const wav = silentAudio()

// 调试连接只作用于测试启动的 Chromium 进程。
function send(method, params = {}, target = session) {
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(method + ' 超时'))
    }, 20_000).unref()
    pending.set(id, ({ error, result }) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(method + ' ' + error.message))
      else resolve(result)
    })
    browser.stdio[3].write(
      JSON.stringify({ id, method, params, sessionId: target }) + '\0'
    )
  })
}

// 捕捉真正发出的 GET，并用不同歌曲的内容与回帖验证平台和资源编号。
function fixture(url) {
  const route = url.pathname.split('/api/v1/')[1]
  if (['platforms/track-comments', 'platforms/playlist-comments'].includes(route))
    return {
      netease: {
        comments: true,
        commentSorts: ['latest', 'hot'],
        commentReplies: true,
      },
      kugou: { comments: false },
      kuwo: { comments: false },
    }
  if (route === 'netease/playlists/' + playlist.id) return playlist
  const [platform, section, id, operation, parentCommentId, collection] =
    route.split('/')
  if (platform === 'netease' && section === 'playlists' && id === playlist.id && operation === 'comments') {
    const hot = url.searchParams.get('sort') === 'hot'
    const pageNum = Number(url.searchParams.get('pageNum'))
    const pageSize = Number(url.searchParams.get('pageSize'))
    const hasMore = pageNum === 1 && !hot
    const comment = {
      id: '81', author: '歌单听众', avatarUrl: null, createdAt: 1720000000000,
      content: hot ? '歌单热门评论' : '歌单最新评论',
      likeCount: 2, replyCount: 1,
    }
    if (parentCommentId === comment.id && collection === 'replies') return {
      platform, playlistId: id, parentCommentId, total: 1, hasMore: false, nextCursor: null,
      replies: [{ ...comment, id: '82', content: '歌单评论的公开回复', replyCount: null }],
    }
    return {
      platform, pageNum, pageSize, total: hot ? 1 : 11, hasMore,
      nextCursor: hasMore ? '1720000000000' : null,
      comments: hot
        ? [comment]
        : hasMore
          ? [comment, ...Array.from({ length: 9 }, (_, index) => ({
            ...comment, id: String(91 + index), content: `第 ${index + 2} 条歌单评论`, replyCount: 0,
          }))]
          : [{ ...comment, id: '101', content: '歌单下一页评论', replyCount: 0 }],
    }
  }
  if (platform !== 'netease' || section !== 'tracks') return null
  const track = tracks.find(entry => entry.id === id)
  if (!track) return null
  if (!operation) return track
  if (operation === 'lyrics')
    return { lrc: '[00:00.00]浏览器评论测试歌词', translatedLrc: '' }
  if (operation === 'playback')
    return {
      status: 'full',
      url: new URL(url.pathname.replace(/playback$/, 'audio'), url).href,
      quality: 'standard',
      bitrateKbps: 128,
      sourceUrl: track.sourceUrl,
    }
  if (operation !== 'comments') return null
  const comment = {
    id: id === '301' ? '51' : '52',
    author: '歌曲评论作者',
    avatarUrl: null,
    content:
      id === '301'
        ? '第一首歌曲公开评论[流泪]🙂[保留字面]'
        : '第二首歌曲公开评论',
    createdAt: 1720000000000,
    likeCount: 3,
    ipLocation: '江苏',
    replyCount: id === '301' ? 1 : null,
  }
  if (collection === 'replies')
    return {
      platform,
      trackId: id,
      parentCommentId,
      total: 1,
      hasMore: false,
      nextCursor: null,
      replies: [
        {
          ...comment,
          id: '71',
          author: '歌曲回复作者',
          content: '真实楼层中的公开回复[大笑]',
          replyCount: null,
          replyTo: {
            id: parentCommentId,
            author: comment.author,
            content: comment.content,
          },
        },
      ],
    }
  const pageNum = Number(url.searchParams.get('pageNum') ?? 1)
  const pageSize = Number(url.searchParams.get('pageSize') ?? 10)
  const hot = url.searchParams.get('sort') === 'hot'
  const total = id === '301' && !hot ? knownTotal : null
  const rootCount = id === '301' ? knownTopLevel : 20
  const comments = hot
    ? [{ ...comment, content: staleText }]
    : [
        comment,
        ...additionalComments.map(([author, content], index) => ({
          ...comment,
          id: String(110 + index),
          author,
          content,
          likeCount: index + 1,
          replyCount: null,
        })),
        ...Array.from({ length: rootCount - 1 - additionalComments.length }, (_, index) => ({
          ...comment,
          id: String(500 + index),
          content: index + 1 + additionalComments.length === (lastPage - 1) * 10
            ? lastPageContent
            : '较早的公开评论 ' + (index + 1),
          createdAt: 1710000000000 - index,
          replyCount: null,
        })),
      ]
  const hasMore = comments.length > pageNum * pageSize
  return {
    platform,
    pageNum,
    pageSize,
    total,
    hasMore,
    nextCursor: hasMore ? String(1720000000002 - pageNum) : null,
    comments: comments.slice((pageNum - 1) * pageSize, pageNum * pageSize),
  }
}

// 媒体夹具正确响应 Range，以便真实音频在两首歌中连续播放。
function audioResponse(headers) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(headers.Range ?? headers.range ?? '')
  const start = Number(range?.[1] ?? 0)
  const end = Math.min(
    range?.[2] ? Number(range[2]) : wav.length - 1,
    wav.length - 1
  )
  const chunk = wav.subarray(start, end + 1)
  return {
    responseCode: range ? 206 : 200,
    responseHeaders: [
      { name: 'Content-Type', value: 'audio/wav' },
      { name: 'Accept-Ranges', value: 'bytes' },
      { name: 'Content-Length', value: String(chunk.length) },
      ...(range
        ? [
            {
              name: 'Content-Range',
              value: `bytes ${start}-${end}/${wav.length}`,
            },
          ]
        : []),
    ],
    body: chunk.toString('base64'),
  }
}

// 所有 API 由本地调试管道返回，任何意外写请求也不离开本次浏览器。
async function respond({ requestId, request }) {
  if (request.url.startsWith(emojiBase)) {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'image/png' }],
      body: emojiImage,
    })
    return
  }
  const url = new URL(request.url)
  const secret = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
  const action = /^\/api\/v1\/netease\/auth\/comments\/track\/(301|302)(?:\/(\d+)\/(replies|like))?$/.exec(url.pathname)
  const payload = action && request.postData ? JSON.parse(request.postData) : undefined
  requests.push({
    method: request.method,
    path: url.pathname,
    params: url.searchParams,
    authorized: secret === 'Bearer ' + 'C'.repeat(43),
    payload,
  })
  const hold =
    heldPage &&
    url.pathname.endsWith('/tracks/301/comments') &&
    url.searchParams.get('sort') === 'hot'
      ? heldPage
      : null
  if (hold) {
    heldPage = undefined
    hold.started()
    await hold.release
  }
  if (heldTrack && request.method === 'GET' && url.pathname.endsWith('/tracks/302/playback')) {
    const pendingTrack = heldTrack
    heldTrack = undefined
    await pendingTrack.promise
  }
  let data = request.method === 'GET' ? fixture(url) : null
  let status
  if (actionFixturesEnabled && url.pathname.endsWith('/platforms/comment-actions'))
    data = [{ platform: 'netease', resourceKinds: ['track', 'playlist', 'mv'], post: true, reply: true, like: true }]
  else if (actionFixturesEnabled && request.method === 'POST' && url.pathname.endsWith('/netease/auth/qr')) {
    data = { platform: 'netease', status: 'waiting', sessionId: 'Q'.repeat(43), expiresAt: new Date(Date.now() + 60000).toISOString(),
      qrCodeUrl: 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64') }
  } else if (actionFixturesEnabled && action && request.method !== 'OPTIONS') {
    const [, resourceId, parent, operation] = action
    const fields = { platform: 'netease', resourceKind: 'track', resourceId }
    if (secret !== 'Bearer ' + 'C'.repeat(43)) {
      status = 401
      data = { detail: { code: 'login_required' } }
    } else if (request.method === 'POST' && rejectNextWrite) {
      rejectNextWrite = false
      status = 409
      data = { detail: { code: 'comment_update_unconfirmed' } }
    } else if (operation === 'like') {
      if (request.method === 'POST') likedInFixture = payload.liked
      data = { ...fields, commentId: parent, liked: likedInFixture, likeCount: likedInFixture ? 9 : 8 }
    } else if (request.method === 'POST') {
      status = 201
      data = { ...fields, commentId: '812', parentCommentId: parent ?? null, state: 'submitted' }
    }
  }
  const response =
    request.method === 'OPTIONS'
      ? { responseCode: 204, responseHeaders: [] }
      : request.method === 'GET' &&
          /\/tracks\/(301|302)\/audio$/.test(url.pathname)
        ? audioResponse(request.headers)
        : {
            responseCode: status ?? (data ? 200 : request.method === 'GET' ? 404 : 405),
            responseHeaders: [
              { name: 'Content-Type', value: 'application/json' },
            ],
            body: Buffer.from(
              JSON.stringify(data ?? { detail: 'Not Found' })
            ).toString('base64'),
          }
  try {
    await send('Fetch.fulfillRequest', {
      requestId,
      ...response,
      responseHeaders: [
        ...response.responseHeaders,
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
        {
          name: 'Access-Control-Allow-Headers',
          value: 'content-type,range,authorization',
        },
      ],
    })
  } catch (error) {
    if (
      !/Invalid InterceptionId|No resource with given identifier/.test(
        String(error)
      )
    )
      throw error
  } finally {
    hold?.finished()
  }
}

// 读取页面状态，交互仍通过浏览器真实键鼠进入业务处理。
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

// 验证实际加载的官方表情图片对应正确的原始文字。
function loadedEmoji(container, token, id) {
  const selector = JSON.stringify(`[data-comment-emoji][alt="${token}"]`)
  const image = `(${container})?.querySelector(${selector})`
  return `${image}?.naturalWidth === 21 && ${image}.src === ${JSON.stringify(`${emojiBase}${id}.png`)}`
}

// 等待可观察的状态，失败时保留画面文字与最近接口方便复现。
async function wait(label, expression) {
  for (const end = Date.now() + 15_000; Date.now() < end;) {
    if (await evaluate(expression)) return
    await delay(40)
  }
  throw new Error(
    label +
      '\n' +
      (await evaluate('document.body.innerText.slice(-480)')) +
      '\n' +
      requests
        .slice(-10)
        .map(request => request.path + '?' + request.params)
        .join('\n') +
      '\n' +
      errors.join('\n')
  )
}

// 模拟用户点击目标控件的可见中心。
async function click(expression) {
  const point = await evaluate(`(() => {
    const target = ${expression}
    if (!target) return null
    target.scrollIntoView({ block: 'nearest' })
    const { left, top, width, height } = target.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })()`)
  assert.ok(point, '未找到可点击控件 ' + expression)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', {
      type,
      ...point,
      button: 'left',
      clickCount: 1,
    })
}

// Escape 必须先由评论面板消费，全屏舞台保持打开。
async function escape() {
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', {
      type,
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
    })
}

// 只有明确提供输出目录时保存本次回归截图。
async function screenshot(entry) {
  const directory = process.env.MIRAI_TRACK_COMMENTS_SCREENSHOTS
  if (!directory) return
  await mkdir(directory, { recursive: true })
  const { data } = await send('Page.captureScreenshot', { fromSurface: true })
  await writeFile(
    resolve(directory, `track-comments-${entry}-${glassStyle}.png`),
    Buffer.from(data, 'base64')
  )
}

const select = query => `document.querySelector(${JSON.stringify(query)})`
const visible = expression => `!!(${expression})?.getClientRects().length`
const clickable = expression => `(() => {
  const button = ${expression}
  if (!button) return false
  const bounds = button.getBoundingClientRect()
  return button.contains(document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2))
})()`
const panel = select('[data-track-comments-panel]')
const panelTitle = select(
  '[data-track-comments-panel] [data-track-comments-title]'
)
const commentsScroll = `${panel}.querySelector('[data-music-comments-list]')`
const commentsList = `${commentsScroll}.querySelector('[aria-label="歌曲评论列表"]')`
const commentsFooter = `${panel}.querySelector('.panel-actions')`
const bottom = select('.win-bottom [data-track-comments-trigger]')
const full = select('[data-fs] [data-track-comments-trigger]')
const dock = select('[data-fs] .fs-dock')
const stage = select('[data-fs]')
const audio = select('.native-player audio')
const clearDock = `${dock} && ${panel}.getBoundingClientRect().bottom <= ${dock}.getBoundingClientRect().top + 1`
const button = name => `[...${panel}.querySelectorAll('button')].find(element =>
  (element.getAttribute('aria-label') || element.textContent.trim()) === ${JSON.stringify(name)} &&
  !element.disabled && element.getClientRects().length)`

// 用真实布局坐标检查歌曲资料变化时播放键和两侧工具的位置。
function dockControlPositions() {
  return evaluate(`Array.from(${dock}.querySelectorAll(
    '.dock-controls button, .dock-left [data-like], .dock-right button:not([data-track-comments-trigger])'
  ), button => {
    const { x, y, width, height } = button.getBoundingClientRect()
    return [x, y, width, height]
  })`)
}

// 测量实际渲染的图标和滑轨，检查全屏右侧工具共用中线与等距按钮位。
async function assertDockToolAlignment(volumeVisible = true) {
  const centers = await evaluate(`Array.from(${dock}.querySelectorAll(
    '.dock-right button svg, .dock-right input[type="range"]'
  )).filter(element => element.getClientRects().length).map(element => {
    const { x, y, width, height } = element.getBoundingClientRect()
    return [x + width / 2, y + height / 2]
  })`)
  assert.equal(centers.length, volumeVisible ? 5 : 3)
  const [[firstX, centerY], [secondX]] = centers
  const buttons = volumeVisible ? centers.slice(0, -1) : centers
  const step = secondX - firstX
  assert.ok(centers.every(([, y]) => Math.abs(y - centerY) < 0.5), '右侧图标和滑轨共用水平中线')
  assert.ok(buttons.every(([x], index) => Math.abs(x - firstX - index * step) < 0.5), '右侧图标等距排列')
}

// 歌单评论独立于正在播放的歌曲，按歌单编号读取留言及回复。
async function checkPlaylistComments() {
  const trigger = select('[data-playlist-comments-trigger]')
  const dialog = select('[data-playlist-comments-panel]')
  const title = select('[data-playlist-comments-title]')
  const close = select('[data-playlist-comments-close]')
  const action = name => `[...${dialog}.querySelectorAll('button')].find(button =>
    (button.getAttribute('aria-label') || button.textContent.trim()) === ${JSON.stringify(name)})`
  await wait('歌单来源支持评论时显示入口', clickable(trigger))
  assert.equal(requests.some(request => request.path.includes('/playlists/' + playlist.id + '/comments')), false)
  await click(trigger)
  await wait('歌单入口显示对应歌单和最新评论', `${title}?.textContent.includes(${JSON.stringify(playlist.title)}) &&
    ${dialog}?.innerText.includes('歌单最新评论') && document.activeElement === ${close}`)
  await click(action('查看 1 条回复'))
  await wait('歌单评论可查看楼层', `${dialog}.innerText.includes('歌单评论的公开回复')`)
  assert.ok(requests.some(request => request.path.endsWith('/playlists/' + playlist.id + '/comments/81/replies')))
  const listRequests = () => requests.filter(request => request.path.endsWith('/playlists/' + playlist.id + '/comments'))
  assert.equal(listRequests().length, 1, '打开大歌单时只读取第一页')
  await click(action('下一页'))
  await wait('按游标加载用户选择的歌单评论下一页', `${dialog}.innerText.includes('歌单下一页评论')`)
  assert.equal(listRequests().at(-1).params.get('cursor'), '1720000000000')
  await click(action('热门'))
  await wait('歌单热门评论走同一歌单接口', `${dialog}.innerText.includes('歌单热门评论')`)
  await click(select('.playlist-layout .table-head'))
  await wait('点击面板外空白可关闭歌单评论并恢复焦点', `!${visible(dialog)} && document.activeElement === ${trigger}`)
  await click(trigger)
  await wait('空白处关闭后仍能再次打开歌单评论', `${visible(dialog)} && document.activeElement === ${close}`)
  await escape()
  await wait('关闭歌单评论后焦点回到原入口', `!${visible(dialog)} && document.activeElement === ${trigger}`)
}

// 从全屏底栏打开资料页，当前音轨与播放队列继续工作。
async function checkDockNavigation() {
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1400, height: 900, deviceScaleFactor: 1, mobile: false,
  })
  const open = select('.win-bottom [data-stage-toggle]')
  const links = [
    ['.dock-meta b button', '#/search'],
    ['.dock-meta a[href^="#/artist"]', '#/artist'],
    ['.dock-meta a[href^="#/album"]', '#/album'],
    ['a.dock-cover-link', '#/album'],
  ]
  for (const [selector, route] of links) {
    await click(open)
    const link = select('[data-fs] ' + selector)
    await wait('底栏的曲目资料可操作', clickable(link))
    if (route === '#/artist') {
      await evaluate(`${link}.focus()`)
      for (const type of ['keyDown', 'keyUp'])
        await send('Input.dispatchKeyEvent', {
          type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13,
        })
    } else await click(link)
    await wait(
      '打开资料页并退出舞台，当前歌曲持续播放',
      `!${visible(stage)} && location.hash.startsWith(${JSON.stringify(route)}) &&
        ${audio}?.currentSrc.includes('/tracks/302/audio') && !${audio}.paused`
    )
    if (route !== '#/search')
      assert.equal(await evaluate("new URLSearchParams(location.hash.split('?')[1]).get('track')"), '302')
  }
}

// 统计完全落在滚动区域内的评论，裁切到一部分的评论不计数。
function commentDensity() {
  return evaluate(`(() => {
    const viewport = ${commentsScroll}.getBoundingClientRect()
    const rows = Array.from(${commentsList}.children)
    return {
      rows: rows.length,
      visible: rows.filter(row => {
        const bounds = row.getBoundingClientRect()
        return bounds.height > 0 && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
      }).length,
      viewportHeight: Math.round(viewport.height),
      scrollHeight: ${commentsScroll}.scrollHeight,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
    }
  })()`)
}

// 用实际滚轮滚到长评末尾，确认分页固定可点击，再恢复评论列表位置。
async function checkCommentScroll(scrollHeight) {
  const footerTop = await evaluate(
    `${commentsFooter}.getBoundingClientRect().top`
  )
  const wheelPoint = await evaluate(`(() => {
    const { left, top, width, height } = ${commentsScroll}.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })()`)
  await send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    ...wheelPoint,
    deltaX: 0,
    deltaY: scrollHeight,
  })
  await wait(
    '评论独立滚动且长评末尾可达，分页始终固定',
    `${commentsScroll}.scrollTop > 0 &&
    ${commentsList}.lastElementChild.getBoundingClientRect().bottom <= ${commentsScroll}.getBoundingClientRect().bottom + 1 &&
    Math.abs(${commentsFooter}.getBoundingClientRect().top - ${footerTop}) <= 1 &&
    ${clickable(button('下一页'))}`
  )
  await evaluate(`${commentsScroll}.scrollTop = 0`)
  await wait('评论可以滚回第一条', `${commentsScroll}.scrollTop === 0`)
}

// 延迟新音源，检查加载期间浏览器渲染的封面大小和原有切歌方向。
async function checkFullscreenTrackMotion(origin, firstSongPlay) {
  const artwork = select('[data-fs] .fs-coverwrap')
  const cover = select('[data-fs] .fs-coverkb > img[data-cover]')
  const play = select('[data-fs] button[data-play]')
  const next = select('[data-fs] button[data-next]')
  const previous = select('[data-fs] button[data-prev]')
  const scale = `(${artwork}.getBoundingClientRect().width / ${artwork}.offsetWidth)`
  const currentFrames = `${cover}.getAnimations().flatMap(animation => animation.effect.getKeyframes())`
  const ghosts = `[...${stage}.querySelectorAll('.fs-xghost')]`
  // 使用真实媒体元素的当前地址区分上一首残留音源与新曲目实际开始播放。
  function playingTrack(id) {
    return `${audio}?.currentSrc.includes('/tracks/${id}/audio') && !${audio}.paused && ${audio}.currentTime > 0`
  }

  await send('Emulation.setDeviceMetricsOverride', {
    width: 1400, height: 900, deviceScaleFactor: 1, mobile: false,
  })
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  })
  await send('Page.navigate', {
    url: `${origin}/?fullscreenMotion=1#/playlist?playlist=netease%3A${playlist.id}`,
  })
  await wait('动效夹具已加载歌单', `!!${firstSongPlay}`)
  await click(firstSongPlay)
  await wait('第一首开始真实媒体播放', playingTrack('301'))
  await click(select('.win-bottom [data-stage-toggle]'))
  await wait('全屏分层入场结束', `${visible(cover)} && !${cover}.getAnimations().length && !${dock}.getAnimations().length`)
  const positions = await dockControlPositions()

  const request = Promise.withResolvers()
  heldTrack = request
  try {
    await click(next)
    await wait(
      '边加载音源边向右侧进入，并保留旧封面的退出淡化',
      `${play}.getAttribute('aria-busy') === 'true' &&
        (${currentFrames}).some(frame => frame.opacity === '0' && new DOMMatrix(frame.transform).m41 > 0) &&
        (${ghosts}).some(ghost => ghost.matches('img:not(.fs-peek)') && ghost.getAnimations().some(animation => {
          const frames = animation.effect.getKeyframes()
          return frames[0].opacity === '1' && frames.at(-1).opacity === '0' && new DOMMatrix(frames.at(-1).transform).m41 < 0
        }))`
    )
    await delay(420)
    assert.equal(await evaluate(`${play}.getAttribute('aria-busy')`), 'true')
    assert.ok(Math.abs(await evaluate(scale) - 1) < 0.01, '等待音源期间封面保持原尺寸')
  } finally {
    heldTrack = undefined
    request.resolve()
  }
  await wait('加载完成后保持尺寸并播放下一首', `${playingTrack('302')} && Math.abs(${scale} - 1) < 0.01`)

  await click(previous)
  await wait('上一首从左侧进入', `(${currentFrames}).some(frame => frame.opacity === '0' && new DOMMatrix(frame.transform).m41 < 0)`)
  await evaluate(`window.previousTrackGhosts = ${ghosts}`)
  await click(next)
  await wait('连续切歌取消早先叠层，保留最后一次方向', `window.previousTrackGhosts.length > 0 &&
    window.previousTrackGhosts.every(ghost => !ghost.isConnected) &&
    (${currentFrames}).some(frame => frame.opacity === '0' && new DOMMatrix(frame.transform).m41 > 0)`)
  await wait('快速切换后只播放最后选中的曲目', playingTrack('302'))
  assert.deepEqual(await dockControlPositions(), positions)

  await wait('连续切歌动画已清理', `!(${ghosts}).length && !${cover}.getAnimations().length`)
  const coverSize = `[${artwork}, ${cover}].map(element => {
    const { width, height } = element.getBoundingClientRect()
    return [Math.round(width * 10), Math.round(height * 10)]
  })`
  const playingSize = await evaluate(coverSize)
  for (const resume of [false, true, false, true]) {
    await click(play)
    await wait(resume ? '继续播放当前音轨' : '暂停当前音轨', resume ? playingTrack('302') : `${audio}.paused`)
    await evaluate(`new Promise(resolve => requestAnimationFrame(() =>
      Promise.allSettled([${artwork}, ${cover}].flatMap(element =>
        element.getAnimations().map(animation => animation.finished)
      )).then(resolve)
    ))`)
    assert.deepEqual(await evaluate(coverSize), playingSize, '播放和暂停时封面尺寸一致')
  }
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  await click(previous)
  await wait('减少动效时静态切歌', playingTrack('301'))
  assert.equal(await evaluate(`(${ghosts}).length + ${cover}.getAnimations().length`), 0)
  await screenshot('track-motion')
  await escape()
  await wait('关闭全屏并返回底栏', `!${visible(stage)} && ${visible(bottom)}`)
}

// 验证评论授权、写入意图和服务读回，只使用同一浏览器的模拟接口。
async function checkCommentActions(origin) {
  actionFixturesEnabled = true
  const playlistPath = `#/playlist?playlist=netease%3A${playlist.id}`
  const play = select('[data-panel="playlist"] [data-vue-tracklist] .track-row-play')
  const dialog = select('dialog[open]')
  const dialogButton = name => `[...(${dialog}?.querySelectorAll('button') ?? [])].find(button => button.textContent.trim() === ${JSON.stringify(name)})`
  const authLink = select('[data-music-comments-list] a[href*="account=comments"], [href*="account=comments"]')
  const formInput = select('dialog[open] textarea')
  const writeCalls = () => requests.filter(entry => entry.method === 'POST' && entry.path.includes('/auth/comments/'))
  await send('Page.navigate', { url: `${origin}/?commentActions=1${playlistPath}` })
  await wait('歌单在新场景挂载', `!!${play}`)
  await click(play)
  await wait('评论入口已核对平台能力', `!!${bottom} && !${bottom}.disabled`)
  await click(bottom)
  await wait('服务声明评论操作后显示授权入口', `!!${authLink}`)
  assert.equal(writeCalls().length, 0)
  await click(authLink)
  const consent = `([...(${dialog}?.querySelectorAll('label') ?? [])].find(label => label.textContent.includes('提交评论') || label.textContent.includes('发表评论'))?.querySelector('input'))`
  await wait('评论授权入口展示独立勾选项', `${consent}?.checked === false && !!${consent}.getClientRects().length`)
  await click(consent)
  for (const end = Date.now() + 8000; !requests.some(entry => entry.params.get('comments') === 'true') && Date.now() < end;)
    await delay(50)
  assert.ok(requests.some(entry => entry.params.get('comments') === 'true' && !entry.params.has('library') && !entry.params.has('collections') && !entry.params.has('history')))
  await evaluate(`(async () => {
    const { acceptPlaybackGrant } = await import('/src/services/player/playback-session.ts')
    await acceptPlaybackGrant({ userId: '801', displayName: '评论测试账号', avatarUrl: null }, {
      token: 'C'.repeat(43), expiresAt: new Date(Date.now() + 90000).toISOString(), comments: true, isVip: false, vipLevel: null,
    });
    location.hash = ${JSON.stringify(playlistPath)};
  })()`)
  await wait('从扫码返回后歌单可操作', `location.hash === ${JSON.stringify(playlistPath)} && !!${play} && !${dialog}`)
  await click(play)
  await wait('已授权账号的歌曲评论入口可用', `!!${bottom} && !${bottom}.disabled`)
  await click(bottom)
  await wait('评论发布入口就绪', `!!(${button('发表评论')})`)
  const likeAction = select('[aria-label="查看 歌曲评论作者 的评论点赞状态"]')
  await wait('评论行显示操作', `!!${likeAction}`)
  await click(likeAction)
  await wait('首次直接打开也读取真实点赞状态', `${dialog}?.innerText.includes('尚未点赞')`)
  await click(dialogButton('关闭'))
  await wait('关掉点赞弹窗保留歌曲评论', `!${dialog} && ${visible(panel)}`)
  await click(button('发表评论'))
  await wait('发布弹窗显示实际账号并禁用空提交', `${dialog}?.innerText.includes('UID 801') && (${dialogButton('提交评论')})?.disabled`)
  await evaluate(`${formInput}.value = '  一条待平台审核的评论  '; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(dialogButton('提交评论'))
  await wait('提交成功只显示平台已接收', `!${dialog} && document.body.innerText.includes('平台已接收提交')`)
  assert.equal(writeCalls()[0].payload.content, '一条待平台审核的评论')
  assert.equal(await evaluate(`${panel}.innerText.includes('一条待平台审核的评论')`), false)

  await click(select('[aria-label="回复 歌曲评论作者"]'))
  await wait('回复框显示原评论作者与目标', `${dialog}?.innerText.includes('回复 歌曲评论作者')`)
  await evaluate(`${formInput}.value = '一条回复'; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(dialogButton('提交回复'))
  await wait('有效回复沿用平台确认状态', `!${dialog}`)
  assert.ok(writeCalls()[1].path.endsWith('/track/301/51/replies'))

  await click(likeAction)
  await wait('先读实际点赞状态', `${dialog}?.innerText.includes('尚未点赞')`)
  rejectNextWrite = true
  await click(dialogButton('点赞'))
  await wait('写入不明后须主动重新读取', `!!(${dialogButton('重新读取点赞状态')})`)
  assert.equal(writeCalls().length, 3)
  await click(dialogButton('重新读取点赞状态'))
  await wait('确认平台尚未点赞后可再次手动提交', `${dialog}?.innerText.includes('尚未点赞')`)
  await click(dialogButton('点赞'))
  await wait('仅平台读回后显示点赞', `!!(${dialogButton('取消点赞')}) && ${panel}.innerText.includes('9 赞')`)
  await evaluate(`(async () => { const { clearPlaybackGrant } = await import('/src/services/player/playback-session.ts'); clearPlaybackGrant(); })()`)
  await wait('撤销授权后关弹窗并回到公开评论', `!${dialog} && !!${authLink}`)
  assert.equal(writeCalls().length, 4)
  assert.ok(writeCalls().every(entry => entry.authorized))
  console.log('通过独立评论授权、提交与回复回执、点赞读回及撤销保护')
}

try {
  let origin =
    process.env.MIRAI_TRACK_COMMENTS_ORIGIN || 'http://127.0.0.1:1420'
  if (
    !process.env.MIRAI_TRACK_COMMENTS_ORIGIN &&
    !(await fetch(origin + '/@vite/client', {
      signal: AbortSignal.timeout(1400),
    }).then(
      response => response.ok,
      () => false
    ))
  ) {
    server = await createServer({
      configLoader: 'runner',
      cacheDir: '.tmp/track-comments-vite-cache',
      server: { port: 0, hmr: false },
    })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/track-comments-edge-'))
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
  const closed = once(browser, 'close')
  let remainder = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (remainder + chunk).split('\0')
    remainder = packets.pop()
    for (const packet of packets.map(value => JSON.parse(value))) {
      pending.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused')
        void respond(packet.params).catch(error => errors.push(String(error)))
      if (packet.method === 'Runtime.exceptionThrown')
        errors.push(
          packet.params.exceptionDetails.exception?.description ??
            packet.params.exceptionDetails.text
        )
    }
  })
  try {
    const { targetId } = await send('Target.createTarget', {
      url: 'about:blank',
    })
    session = (await send('Target.attachToTarget', { targetId, flatten: true }))
      .sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Fetch.enable', {
      patterns: [
        { urlPattern: '*/api/v1/*' },
        { urlPattern: `${emojiBase}*.png` },
      ],
    })
    await send('Emulation.setDeviceMetricsOverride', {
      width: 1400,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (location.hostname === '127.0.0.1') {
        localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
          version: 1, settings: { glassStyle: ${JSON.stringify(glassStyle)}, weather: false, autoUpdate: false, motion: new URL(location.href).searchParams.has('fullscreenMotion') }
        }))
        localStorage.setItem('miraiMusic.publicPlaylists.v1', JSON.stringify(${JSON.stringify([playlist])}))
      }`,
    })
    await send('Page.navigate', {
      url: `${origin}/#/playlist?playlist=netease%3A${playlist.id}`,
    })
    const firstSongPlay = select('[data-panel="playlist"] [data-vue-tracklist] .track-row-play')
    await wait(
      '导入歌单已显示歌曲',
      `${firstSongPlay}?.textContent.includes(${JSON.stringify(tracks[0].title)})`
    )
    assert.equal(
      await evaluate("JSON.parse(localStorage.getItem('miraiMusic.lyricIsland'))?.lyricIsland"),
      false,
      '首次启动默认关闭桌面灵动岛'
    )
    await checkPlaylistComments()
    assert.equal(
      await evaluate(
        `!!(${bottom} && !${bottom}.disabled && ${visible(bottom)})`
      ),
      false
    )
    await click(firstSongPlay)
    await wait(
      '原生音频正在播放',
      `${audio} && !${audio}.paused && ${audio}.currentTime > 0`
    )
    await wait(
      '歌曲选中后底栏评论入口可用',
      `${visible(bottom)} && !${bottom}.disabled`
    )
    assert.equal(
      await evaluate(`${bottom}.getAttribute('aria-label')`),
      '歌曲评论'
    )
    assert.equal(
      requests.some(request => request.path.includes('/tracks/301/comments')),
      false
    )
    const beforeComments = await evaluate(`${audio}.currentTime`)
    await click(bottom)
    await wait(
      '底栏打开第一首歌的评论',
      `${panelTitle}?.textContent.includes(${JSON.stringify(tracks[0].title)}) &&
      ${panel}.innerText.includes('第一首歌曲公开评论')`
    )
    const songText = `${panel}.querySelector('[data-comment-text]')`
    await wait(
      '歌曲评论还原官方表情，普通 Emoji 和未知名称保留',
      `${loadedEmoji(songText, '[流泪]', 356)} && ${songText}.textContent.includes('🙂[保留字面]')`
    )
    assert.equal(await evaluate(`${panel}.getAttribute('role')`), 'dialog')
    await wait(
      '底栏入口亮起并仍可点击',
      `${bottom}.getAttribute('aria-expanded') === 'true' && ${clickable(bottom)}`
    )
    await wait(
      '打开评论保留当前播放时钟',
      `!${audio}.paused && ${audio}.currentTime > ${beforeComments}`
    )
    await wait(
      '只显示公开属地',
      `${panel}.querySelector('[data-mv-comment-location]')?.textContent.includes('江苏')`
    )
    const density = await commentDensity()
    assert.equal(density.rows, 10, '密度夹具完整渲染一页的十条评论')
    assert.ok(
      density.visible >= 8,
      `900px 高度可完整看到至少八条短评，实测 ${JSON.stringify(density)}`
    )
    await checkCommentScroll(density.scrollHeight)
    await screenshot('bottom')
    assert.equal(
      requests.some(request => request.path.endsWith('/comments/51/replies')),
      false
    )
    await click(button('查看 1 条回复'))
    await wait(
      '打开对应歌曲的楼中楼',
      `${panel}.querySelector('[data-mv-comment-replies]')?.innerText.includes('真实楼层中的公开回复')`
    )
    await wait(
      '歌曲楼中楼还原回复正文表情',
      loadedEmoji(
        `${panel}.querySelector('[data-mv-comment-replies]')`,
        '[大笑]',
        86
      )
    )
    assert.ok(
      requests.some(request =>
        request.path.endsWith('/tracks/301/comments/51/replies')
      )
    )
    const lastPageButton = button(`第 ${lastPage} 页`)
    await wait(
      '首页显示 106 条评论与可直接打开的 8 页根评论',
      `${panel}.innerText.includes('${knownTotal} 条评论') &&
        ${panel}.innerText.includes('共 ${lastPage} 页') &&
        ${clickable(lastPageButton)}`
    )
    const beforeJump = requests.length
    await click(lastPageButton)
    await wait(
      '直接打开末页的评论，页码标记及下一页状态同步',
      `${panel}.innerText.includes(${JSON.stringify(lastPageContent)}) &&
        (${lastPageButton})?.getAttribute('aria-current') === 'page' &&
        !(${button('下一页')})`
    )
    await click(button('第 1 页'))
    await wait(
      '可从末页直接回到首页',
      `${panel}.innerText.includes('第一首歌曲公开评论') &&
        (${button('第 1 页')})?.getAttribute('aria-current') === 'page'`
    )
    assert.equal(
      requests.slice(beforeJump).some(
        request => request.path.endsWith('/tracks/301/comments')
      ),
      false,
      '跳到末页和回到首页均使用已加载的同一批根评论'
    )
    await escape()
    await wait(
      'Esc 关闭评论并归还底栏焦点',
      `!${visible(panel)} && document.activeElement === ${bottom}`
    )

    await click(select('.win-bottom [data-stage-toggle]'))
    await wait('进入应用全屏舞台', `${visible(stage)} && ${visible(full)}`)
    await assertDockToolAlignment()
    const beforeTrackChange = await dockControlPositions()
    const nextSong = select('[data-fs] .dock-next')
    assert.equal(await evaluate(`!!${select('[data-fs] .fs-dock [data-meta1]')}`), false)
    assert.equal(await evaluate(`${visible(nextSong)} && ${nextSong}.textContent.includes('下一首')`), true)
    assert.equal(await evaluate(`!!${bottom}`), false)
    assert.equal(
      await evaluate(`${full}.getAttribute('aria-label')`),
      '歌曲评论'
    )
    await click(full)
    await wait(
      '全屏入口使用同一歌曲评论面板',
      `${panelTitle}?.textContent.includes(${JSON.stringify(tracks[0].title)}) &&
      ${panel}.innerText.includes('第一首歌曲公开评论')`
    )
    await wait('面板未遮挡舞台控制栏', `${clickable(full)} && ${clearDock}`)
    await screenshot('fullscreen')
    const intercepted = Promise.withResolvers()
    const release = Promise.withResolvers()
    const sent = Promise.withResolvers()
    heldPage = {
      started: intercepted.resolve,
      release: release.promise,
      finished: sent.resolve,
    }
    try {
      await click(button('热门'))
      const started = await Promise.race([
        intercepted.promise.then(() => true),
        delay(5000, false, { ref: false }),
      ])
      assert.ok(started, '第一首的热门评论请求已发出')
      await click(select('[data-fs] [data-next]'))
      await wait(
        '面板保持展开并跟随下一首歌曲',
        `${panelTitle}?.textContent.includes(${JSON.stringify(tracks[1].title)}) &&
        ${panel}.innerText.includes('第二首歌曲公开评论')`
      )
      assert.deepEqual(await dockControlPositions(), beforeTrackChange)
    } finally {
      release.resolve()
    }
    await sent.promise
    await evaluate('new Promise(resolve => requestAnimationFrame(resolve))')
    assert.equal(
      await evaluate(`!!(${lastPageButton})`),
      false,
      '第二首没有总数时不继承上一首歌的末页'
    )
    assert.equal(
      await evaluate(
        `${panel}.innerText.includes(${JSON.stringify(staleText)})`
      ),
      false
    )
    assert.ok(
      requests.some(
        request =>
          request.path.endsWith('/tracks/301/comments') &&
          request.params.get('sort') === 'latest' &&
          request.params.get('pageNum') === '1' &&
          request.params.get('pageSize') === '100' &&
          request.params.get('threaded') === 'true' &&
          !request.params.has('cursor')
      )
    )
    assert.ok(
      requests.some(
        request =>
          request.path.endsWith('/tracks/301/comments') &&
          request.params.get('sort') === 'hot' &&
          request.params.get('pageSize') === '10' &&
          !request.params.has('cursor')
      )
    )
    await send('Emulation.setDeviceMetricsOverride', {
      width: 720,
      height: 670,
      deviceScaleFactor: 1,
      mobile: false,
    })
    await wait(
      '窄窗面板完全位于窗口内',
      `(() => {
      const box = ${panel}.getBoundingClientRect()
      return box.width > 0 && box.left >= -1 && box.top >= -1 &&
        box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1
    })()`
    )
    await wait(
      '窄窗面板也不遮挡舞台控制栏',
      `${clickable(full)} && ${clearDock}`
    )
    await assertDockToolAlignment()
    assert.equal(await evaluate(visible(nextSong)), false)
    const narrowDensity = await commentDensity()
    assert.ok(
      narrowDensity.visible >= 5,
      `720px 宽的全屏视图可完整看到至少五条短评，实测 ${JSON.stringify(narrowDensity)}`
    )
    await checkCommentScroll(narrowDensity.scrollHeight)
    await screenshot('narrow')
    await escape()
    await wait(
      '首次 Esc 只关评论并还原全屏入口焦点',
      `!${visible(panel)} && ${visible(stage)} &&
      document.activeElement === ${full}`
    )
    await click(full)
    await wait(
      '第二首仍可通过全屏入口再次打开',
      `${visible(panel)} && ${panel}.innerText.includes('第二首歌曲公开评论')`
    )
    await send('Emulation.setDeviceMetricsOverride', {
      width: 600, height: 670, deviceScaleFactor: 1, mobile: false,
    })
    await wait('更窄的窗体里评论面板和底栏仍分开', `${clickable(full)} && ${clearDock}`)
    await assertDockToolAlignment(false)
    await click(button('关闭歌曲评论'))
    await wait(
      '关闭按钮也让全屏舞台继续显示',
      `!${visible(panel)} && ${visible(stage)}`
    )
    const queueButton = select('[data-fs] .dock-right [data-fsq-toggle]')
    const queue = select('[data-fs] .fs-queue')
    await click(queueButton)
    await wait('全屏队列获得焦点', `!${queue}.inert && ${queue}.contains(document.activeElement)`)
    await click(full)
    await wait('从队列上方打开评论', `${visible(panel)} && !${queue}.inert`)
    await escape()
    await wait('Esc 先关闭评论并保留队列', `!${visible(panel)} && !${queue}.inert && document.activeElement === ${full}`)
    await escape()
    await wait('再次 Esc 返回队列入口', `${queue}.inert && ${visible(stage)} && document.activeElement === ${queueButton}`)
    const narrowPositions = await dockControlPositions()
    const next = select('[data-fs] [data-next]')
    for (const track of tracks) {
      await click(next)
      await wait('窄窗切歌后仍可操作播放键', `${clickable(next)} &&
        ${audio}?.currentSrc.includes('/tracks/${track.id}/audio') && !${audio}.paused`)
      assert.deepEqual(await dockControlPositions(), narrowPositions)
    }
    await escape()
    await wait(
      '关闭舞台后仅恢复底栏评论入口',
      `!${visible(stage)} && !${full} && ${visible(bottom)}`
    )
    assert.equal(
      requests.some(request => request.path.includes('/mvs/')),
      false
    )
    assert.equal(
      requests.some(
        request =>
          request.path.includes('/comments') && request.method === 'POST'
      ),
      false
    )
    await checkDockNavigation()
    await checkFullscreenTrackMotion(origin, firstSongPlay)
    if (process.argv.includes('--with-actions')) await checkCommentActions(origin)
    assert.deepEqual(errors, [])
    console.log(
      `歌曲及歌单评论与全屏 Chromium 回归通过（只读夹具、真实音频）：大窗 ${density.visible} 条和窄窗 ${narrowDensity.visible} 条完整可见，覆盖分页、楼中楼、请求隔离、焦点与切歌动效。`
    )
  } finally {
    if (browser.exitCode === null) {
      await Promise.race([
        send('Browser.close', {}, null).catch(() => {}),
        delay(500),
      ])
      await Promise.race([closed, delay(1000)])
      if (browser.exitCode === null) browser.kill()
    }
    await closed
  }
} finally {
  await server?.close()
}
