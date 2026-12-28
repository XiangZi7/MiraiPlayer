import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { renderSVG } from 'uqr'
import { createServer } from 'vite'

// node scripts/track-comments.browser.mjs 可用 MIRAI_TRACK_COMMENTS_ORIGIN 指定打包预览。
// --authorization-only 只运行扫码预览和评论写入夹具。
// --ordinary-qr-only 验证普通扫码、确认后读取重试和重开直接出码。
// --fullscreen-cover-only 验证全屏封面请求尺寸和切歌动画。
const fullscreenCoverOnly = process.argv.includes('--fullscreen-cover-only')
const stageCoverPrefix = 'https://p1.music.126.net/mirai-stage-cover-'
const tracks = ['评论验证第一首', '评论验证第二首 · 一段明显更长、需要在全屏底栏截断的曲名'].map((title, index) => ({
  platform: 'netease',
  id: String(301 + index),
  title,
  artists: ['测试歌手'],
  album: '歌曲评论验证专辑',
  durationMs: 45_000,
  coverUrl: fullscreenCoverOnly ? `${stageCoverPrefix}${301 + index}.jpg` : null,
  sourceUrl: 'https://music.163.com/song?id=' + (301 + index),
  mvid: 9001,
  subtitle: index ? '用于验证切歌时底栏垂直位置稳定的副标题' : undefined,
}))
const playlist = {
  platform: 'netease',
  id: '10002',
  title: '歌曲评论验证歌单',
  coverUrl: fullscreenCoverOnly ? '/images/music-placeholder.svg' : null,
  pageNum: 1,
  pageSize: 2,
  total: 2,
  tracks,
  sourceUrl: 'https://music.163.com/playlist?id=10002',
}
const knownTotal = 106
const knownTopLevel = 77
const commentsPageSize = 30
const lastPage = Math.ceil(knownTopLevel / commentsPageSize)
const secondPageContent = '第一首歌曲第 31 条主评论'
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
const fixtureQrImage = 'data:image/svg+xml;base64,' + Buffer.from(renderSVG('MiraiPlayer browser test', { border: 3 })).toString('base64')
const fixtureAvatarUrl = 'https://p1.music.126.net/mirai-test-comment-account.svg'
const fixtureScanPreview = { displayName: '扫码时的公开昵称', avatarUrl: 'https://p1.music.126.net/mirai-test-scanned-account.svg' }
const fixtureAvatarImage = Buffer.from(`
  <svg xmlns="http://www.w3.org/2000/svg" width="72" height="72" viewBox="0 0 72 72">
    <rect width="72" height="72" fill="#4a627d"/>
    <circle cx="36" cy="28" r="11" fill="#c6deec"/>
    <path d="M15 59a21 21 0 0 1 42 0" fill="#c6deec"/>
  </svg>`).toString('base64')
const coverRequests = []
let rejectedStageCover = ''
const glassStyle =
  process.env.MIRAI_TRACK_COMMENTS_GLASS_STYLE === 'liquid'
    ? 'liquid'
    : 'frosted'
const requests = []
let actionFixturesEnabled = false
let commentQrStatus = 'waiting'
const commentQrSessions = new Map()
let likedInFixture = false
let rejectNextWrite = false
let heldLikeState
const pending = new Map()
const errors = []
let heldPage
let heldTrack
let heldPublicPlaylists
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
      platform, pageNum, pageSize, total: hot ? 1 : commentsPageSize + 1, hasMore,
      nextCursor: hasMore ? '1720000000000' : null,
      comments: hot
        ? [comment]
        : hasMore
          ? [comment, ...Array.from({ length: commentsPageSize - 1 }, (_, index) => ({
            ...comment, id: String(91 + index), content: `第 ${index + 2} 条歌单评论`, replyCount: 0,
          }))]
          : [{ ...comment, id: '130', content: '歌单下一页评论', replyCount: 0 }],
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
  if (collection === 'replies' && actionFixturesEnabled && parentCommentId === '51' && url.searchParams.has('cursor'))
    return {
      platform, trackId: id, parentCommentId, total: 2, hasMore: false, nextCursor: null,
      replies: [{
        ...comment, id: '72', author: '楼中楼作者', content: '回复里又有一条回复', replyCount: null,
        replyTo: { id: '71', author: '歌曲回复作者', content: null },
      }],
    }
  if (collection === 'replies')
    return {
      platform,
      trackId: id,
      parentCommentId,
      total: 1,
      hasMore: actionFixturesEnabled && parentCommentId === '51',
      nextCursor: actionFixturesEnabled && parentCommentId === '51' ? '1720000000000' : null,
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
  const rootCount = id === '301' ? knownTopLevel : 48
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
          content: index + 1 + additionalComments.length === (lastPage - 1) * commentsPageSize
            ? lastPageContent
            : index + 1 + additionalComments.length === commentsPageSize
              ? secondPageContent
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
  if (request.url.startsWith(stageCoverPrefix)) {
    coverRequests.push(request.url)
    if (request.url === rejectedStageCover) {
      await send('Fetch.failRequest', { requestId, errorReason: 'Failed' })
      return
    }
    const size = Number(new URL(request.url).searchParams.get('param')?.split('y')[0]) || 4000
    const cover = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="100%" height="100%" fill="#4a627d"/></svg>`
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'image/svg+xml' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
      body: Buffer.from(cover).toString('base64'),
    })
    return
  }
  if (request.url === fixtureAvatarUrl || request.url === fixtureScanPreview.avatarUrl) {
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: 'image/svg+xml' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
      ],
      body: fixtureAvatarImage,
    })
    return
  }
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
  if (actionFixturesEnabled && url.pathname.endsWith('/platforms/recent-history'))
    data = ['netease']
  else if (actionFixturesEnabled && url.pathname.endsWith('/platforms/account-library'))
    data = [{ platform: 'netease', playlistRead: true }]
  else if (actionFixturesEnabled && url.pathname.endsWith('/platforms/account-collections'))
    data = [{ platform: 'netease', albumRead: true, artistRead: true }]
  else if (actionFixturesEnabled && url.pathname.endsWith('/platforms/comment-actions'))
    data = [{ platform: 'netease', resourceKinds: ['track', 'playlist', 'mv'], post: true, reply: true, nestedReply: true, like: true }]
  else if (actionFixturesEnabled && request.method === 'POST' && url.pathname.endsWith('/netease/auth/qr')) {
    const sessionId = String(commentQrSessions.size + 1).padStart(43, 'Q')
    commentQrSessions.set(sessionId, url.searchParams.get('comments') === 'true')
    data = { platform: 'netease', status: 'waiting', sessionId, expiresAt: new Date(Date.now() + 60000).toISOString(),
      qrCodeUrl: fixtureQrImage }
  } else if (actionFixturesEnabled && request.method === 'POST' && url.pathname.endsWith('/netease/auth/qr/status')) {
    const { sessionId } = JSON.parse(request.postData)
    if (commentQrStatus.startsWith('authorized')) {
      data = {
        platform: 'netease', status: 'authorized',
        profile: commentQrStatus === 'authorized'
          ? { userId: '801', displayName: '评论测试账号', avatarUrl: fixtureAvatarUrl }
          : { userId: '801', displayName: '首次扫码账号', avatarUrl: null },
        playback: {
          token: 'C'.repeat(43), expiresAt: new Date(Date.now() + 90000).toISOString(),
          comments: commentQrStatus === 'authorized' && commentQrSessions.get(sessionId) === true,
          isVip: false, vipLevel: null,
        },
      }
    } else if (commentQrStatus === 'scanned-with-preview') {
      data = { platform: 'netease', status: 'scanned', scanPreview: fixtureScanPreview }
    } else data = { platform: 'netease', status: commentQrStatus }
  } else if (actionFixturesEnabled && request.method === 'POST' && url.pathname.endsWith('/netease/auth/qr/cancel')) {
    data = {}
  } else if (actionFixturesEnabled && request.method === 'GET' && url.pathname.endsWith('/netease/users/801/playlists')) {
    if (heldPublicPlaylists) {
      const release = heldPublicPlaylists
      heldPublicPlaylists = undefined
      await release
      status = 502
      data = { detail: { code: 'upstream_error' } }
    } else {
      data = {
        platform: 'netease', userId: '801', displayName: '首次扫码账号', avatarUrl: fixtureAvatarUrl,
        pageNum: 1, pageSize: 20, hasMore: false,
        playlists: [{ id: playlist.id, title: playlist.title, trackCount: tracks.length }],
      }
    }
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
      if (parent === '51' && request.method === 'GET' && heldLikeState) {
        const pendingLike = heldLikeState
        heldLikeState = undefined
        pendingLike.started.resolve()
        await pendingLike.release.promise
      }
      if (parent === '51' && request.method === 'POST') likedInFixture = payload.liked
      const liked = parent === '51' && likedInFixture
      data = { ...fields, commentId: parent, liked, likeCount: liked ? 9 : 8 }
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

const fixtureCommentDate = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: 'short', day: 'numeric',
}).format(1720000000000)

// 时间和属地保留完整提示与原值，赞数用一个图标标明，避免每条评论重复绘制三枚图标。
function metadataPair(container, field, value, label) {
  return `(() => {
    const item = (${container})?.querySelector(${JSON.stringify('[data-' + field + ']')})
    if (!item) return false
    const data = item.lastElementChild
    const icon = item.querySelector('svg')
    const tooltip = item.dataset.tooltip ?? item.dataset.nativeTooltip
    return tooltip === ${JSON.stringify(label)} && item.getAttribute('aria-label') === tooltip && !item.title &&
      data?.textContent.trim() === ${JSON.stringify(value)} && data.getBoundingClientRect().width > 0 &&
      (${field === 'comment-meta-likes'}
        ? icon?.getBoundingClientRect().right <= data.getBoundingClientRect().left + 0.5
        : !icon)
  })()`
}

// 检查两行短评的文字与按钮不重叠，并且折叠状态下不另占操作行。
async function checkCompactComments() {
  await wait('作者与赞数同排，正文使用头像右侧的完整宽度', `(() => {
    const row = ${commentsList}?.firstElementChild
    if (!row) return false
    const [author, like, body, copy] = ['.comment-author', '[data-comment-meta-likes]', '.comment-body', '.comment-copy']
      .map(selector => row.querySelector(selector).getBoundingClientRect())
    return author.right < like.left && like.top < author.bottom && author.top < like.bottom &&
      body.top >= like.bottom && Math.abs(body.width - copy.width) < 1 && row.offsetHeight >= 78 && row.offsetHeight <= 86
  })()`)
  await wait('浮窗跟随播放器材质取景', `(() => {
    const node = ${panel}
    const style = getComputedStyle(node)
    return style.borderRadius === '22px' && style.backdropFilter.includes('blur(') &&
      style.backdropFilter.includes('url(') === ${glassStyle === 'liquid'}
  })()`)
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
    (await evaluate(`performance.getEntriesByType('resource')
      .filter(resource => resource.responseStatus >= 400)
      .map(resource => resource.responseStatus + ' ' + new URL(resource.name).pathname).slice(-8).join('\\n')`)) +
    '\n' +
      requests
        .slice(-10)
        .map(request => request.path + '?' + request.params)
        .join('\n') +
      '\n' +
      errors.join('\n')
  )
}

// 将浏览器的真实鼠标移到目标中央，滚动到目标时不等待平滑动画。
async function movePointer(expression) {
  const point = await evaluate(`(() => {
    const target = ${expression}
    if (!target) return null
    target.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    const { left, top, width, height } = target.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })()`)
  assert.ok(point, '未找到可定位元素 ' + expression)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
  return point
}

// 模拟用户点击目标控件的可见中心。
async function click(expression) {
  const point = await movePointer(expression)
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', {
      type,
      ...point,
      button: 'left',
      clickCount: 1,
    })
}

// 用 Chromium 的键盘事件触发表单与弹窗的原生交互。
async function pressKey(key, code, windowsVirtualKeyCode) {
  const event = { key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode }
  const character = key === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...character })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}

// Escape 必须先由评论面板消费，全屏舞台保持打开。
async function escape() {
  await pressKey('Escape', 'Escape', 27)
}

// 只有明确提供输出目录时保存本次回归截图。
async function screenshot(entry) {
  const directory = process.env.MIRAI_TRACK_COMMENTS_SCREENSHOTS
  if (!directory) return
  await mkdir(directory, { recursive: true })
  const { data } = await send('Page.captureScreenshot', { fromSurface: true })
  if (entry === 'fullscreen' || entry === 'narrow') {
    const clip = await evaluate(`(() => {
      const r = ${dock}.getBoundingClientRect()
      return { x: r.left - 10, y: r.top - 8, width: r.width + 20, height: r.height + 16, scale: 1 }
    })()`)
    const shot = await send('Page.captureScreenshot', { fromSurface: true, clip })
    await writeFile(resolve(directory, `dock-${entry}-${glassStyle}.png`), Buffer.from(shot.data, 'base64'))
  }
  await writeFile(
    resolve(directory, `track-comments-${entry}-${glassStyle}.png`),
    Buffer.from(data, 'base64')
  )
}

const select = query => `document.querySelector(${JSON.stringify(query)})`
const visible = expression => `!!(${expression})?.getClientRects().length`

// 检查评论操作实际绘出的透明度，兼容按钮及其组合容器。
function actionOpacity(expression) {
  return `(() => {
    const action = ${expression}
    if (!action?.getClientRects().length) return 0
    let opacity = 1
    for (let layer = action; layer && layer.tagName !== 'ARTICLE'; layer = layer.parentElement) {
      const style = getComputedStyle(layer)
      if (style.visibility !== 'visible') return 0
      opacity *= Number(style.opacity)
    }
    return opacity
  })()`
}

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
const commentsTotal = `${panel}.querySelector('[data-music-comments-header] [data-comment-total]')`
const commentsFooter = `${panel}.querySelector('[data-music-comments-footer]')`
const bottom = select('.win-bottom [data-track-comments-trigger]')
const full = select('[data-fs] [data-track-comments-trigger]')
const dock = select('[data-fs] .fs-dock')
const stage = select('[data-fs]')
const audio = select('.native-player audio')
const clearDock = `${dock} && ${panel}.getBoundingClientRect().bottom <= ${dock}.getBoundingClientRect().top + 1`
const button = name => `[...(${panel}?.querySelectorAll('button') ?? [])].find(element =>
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

// 全屏保留双层浮栏，仅下排工具分组与主窗口一致，顶栏时间与滑杆始终独立。
async function assertDockToolAlignment() {
  const result = await evaluate(`(() => {
    const dock = ${dock}
    const rect = dock.getBoundingClientRect()
    const top = dock.querySelector('.fs-dock-top')
    const main = dock.querySelector('.fs-dock-main')
    const right = Array.from(main.querySelectorAll('.bar-quality button, [data-fsq-toggle], [data-volbtn], .vol'), el => el.getBoundingClientRect()).filter(box => box.width)
    const play = main.querySelector('[data-play]').getBoundingClientRect()
    const center = right[0].y + right[0].height / 2
    return {
      floating: rect.width <= 920 && rect.left >= 11 && rect.bottom < innerHeight &&
        Math.abs(rect.left + rect.width / 2 - innerWidth / 2) < 1,
      progress: top.getBoundingClientRect().bottom <= main.getBoundingClientRect().top &&
        !!top.querySelector('[data-cur] + [data-seek] + [data-remain]') &&
        top.querySelector('[data-remain]').textContent.startsWith('-'),
      aligned: right.length === (innerWidth > 490 ? 4 : 3) && right.every((r, i) =>
        Math.abs(r.y + r.height / 2 - center) < 1 && (!i || right[i - 1].right <= r.left) && r.right <= rect.right),
      centered: Math.abs(play.x + play.width / 2 - innerWidth / 2) < 2 && play.width === 52,
      tools: !!main.querySelector('.dock-left [data-like] + [data-track-comments-trigger]') &&
        !dock.querySelector('button[aria-label^="歌曲输出设备"], [data-spectrum], .bar-clock') &&
        !!document.querySelector('.win-bottom canvas[data-spectrum]')
    }
  })()`)
  assert.deepEqual(result, { floating: true, progress: true, aligned: true, centered: true, tools: true })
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
  await wait('无属地的歌单评论仅显示日期和点赞数', `${metadataPair(dialog, 'comment-meta-date', fixtureCommentDate, '评论日期 ' + fixtureCommentDate)} &&
    ${metadataPair(dialog, 'comment-meta-likes', '2', '2 赞')} && !${dialog}.querySelector('[data-mv-comment-location]')`)
  await click(action('查看 1 条回复'))
  await wait('歌单评论可查看楼层', `${dialog}.innerText.includes('歌单评论的公开回复')`)
  assert.ok(requests.some(request => request.path.endsWith('/playlists/' + playlist.id + '/comments/81/replies')))
  const listRequests = () => requests.filter(request => request.path.endsWith('/playlists/' + playlist.id + '/comments'))
  assert.equal(listRequests().length, 1, '打开大歌单时只读取第一页')
  assert.equal(listRequests()[0].params.get('pageSize'), String(commentsPageSize))
  assert.equal(await evaluate(`${dialog}.querySelector('[aria-label="歌单评论列表"]').children.length`), commentsPageSize)
  await click(action('下一页'))
  await wait('按游标加载用户选择的歌单评论下一页', `${dialog}.innerText.includes('歌单下一页评论')`)
  assert.equal(listRequests().at(-1).params.get('cursor'), '1720000000000')
  assert.equal(listRequests().at(-1).params.get('pageSize'), String(commentsPageSize))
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
    const rowStyle = getComputedStyle(rows[0])
    const bodyStyle = getComputedStyle(rows[0].querySelector('.comment-copy > p:not(.comment-meta)'))
    return {
      rows: rows.length,
      visible: rows.filter(row => {
        const bounds = row.getBoundingClientRect()
        return bounds.height > 0 && bounds.top >= viewport.top - 1 && bounds.bottom <= viewport.bottom + 1
      }).length,
      viewportHeight: Math.round(viewport.height),
      scrollHeight: ${commentsScroll}.scrollHeight,
      rowHeights: rows.map(row => Math.round(row.getBoundingClientRect().height)),
      rowPadding: [parseFloat(rowStyle.paddingBlockStart), parseFloat(rowStyle.paddingBlockEnd)],
      bodyLineHeight: parseFloat(bodyStyle.lineHeight),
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

// 对照实际解码尺寸、NetEase 的请求参数和倒影，模糊背板使用独立的较小档位。
async function expectStageArtwork(id, size, fallback = false) {
  const original = `${stageCoverPrefix}${id}.jpg`
  const source = fallback ? original : `${original}?param=${size}y${size}`
  await wait(`全屏 ${id} 封面与倒影加载 ${size}px，背景保持 240px`, `(() => {
    const stage = document.querySelector('[data-fs]')
    const images = stage?.querySelectorAll('.fs-coverkb > img.fs-cover[data-cover], .fs-reflect > img')
    return images?.length === 2 && [...images].every(image =>
      image.currentSrc === ${JSON.stringify(source)} && image.naturalWidth === ${size}
    ) && stage.querySelector('[data-fs-bg]').style.backgroundImage.includes(${JSON.stringify(`${original}?param=240y240`)}) &&
      !stage.classList.contains('fs-nocover')
  })()`)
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
  if (fullscreenCoverOnly) await expectStageArtwork('301', 400)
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
        }))${fullscreenCoverOnly ? ` &&
          (${ghosts}).some(ghost => ghost.matches('img:not(.fs-peek)') && ghost.src.endsWith('301.jpg?param=400y400')) &&
          (${ghosts}).some(ghost => ghost.matches('img.fs-peek') && ghost.src.endsWith('301.jpg?param=400y400')) &&
          (${ghosts}).some(ghost => ghost.matches('.fs-bg') && ghost.style.backgroundImage.includes('301.jpg?param=240y240'))` : ''}`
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
  if (fullscreenCoverOnly) {
    await send('Emulation.setDeviceMetricsOverride', { width: 850, height: 690, deviceScaleFactor: 1, mobile: false })
    await expectStageArtwork('301', 240)
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 2, mobile: false })
    await expectStageArtwork('301', 640)
    const rawRequests = coverRequests.filter(url => !new URL(url).searchParams.has('param'))
    assert.ok(coverRequests.length, '浏览器已请求测试封面')
    assert.deepEqual(rawRequests, [], '成功时舞台和播放器只请求尺寸图')

    const secondCover = `${stageCoverPrefix}302.jpg`
    rejectedStageCover = `${secondCover}?param=640y640`
    await click(next)
    await wait('缩略图失败时第二首仍能播放', playingTrack('302'))
    await expectStageArtwork('302', 4000, true)
    assert.ok(coverRequests.includes(rejectedStageCover) && coverRequests.includes(secondCover), '只在平台缩略图失败时请求原图')
  }
  await screenshot('track-motion')
  await escape()
  await wait('关闭全屏并返回底栏', `!${visible(stage)} && ${visible(bottom)}`)
}

// 检查每个新二维码首发即申请夹具声明的全部网易云权限。
function assertFullQrScopes(start) {
  assert.ok(start, '已创建网易云二维码')
  for (const key of ['playback', 'favorites', 'history', 'library', 'collections', 'comments'])
    assert.equal(start.params.get(key), 'true', `首发二维码申请 ${key} 权限`)
}

// 验证普通登录的待确认预览、取消以及确认后自动读取和重试。
async function checkOrdinaryQrPreview(origin) {
  const dialog = select('#platform-connection-dialog[open]')
  const qr = select('#platform-connection-dialog[open] [data-platform-qr-image]')
  const preview = select('#platform-connection-dialog[open] [data-platform-qr-scan-preview]')
  const avatar = select('#platform-connection-dialog[open] img[data-platform-qr-scan-avatar]')
  const close = select('#platform-connection-dialog[open] button[aria-label="关闭连接弹窗"]')
  const toastHost = select('.notification-host')
  const qrStarts = (offset = 0) => requests.slice(offset).filter(entry =>
    entry.method === 'POST' && entry.path.endsWith('/netease/auth/qr'))
  const beforeOpen = requests.length
  await send('Page.navigate', { url: `${origin}/?ordinaryQr=1#/connect?platform=netease` })
  await wait('普通连接入口进入扫码页', `${dialog}?.innerText.includes('连接网易云音乐') && ${qr}?.naturalWidth > 0`)
  assert.equal(qrStarts(beforeOpen).length, 1, '普通登录只创建一个二维码')
  assertFullQrScopes(qrStarts(beforeOpen)[0])
  assert.equal(await evaluate(`!!${dialog}.querySelector('input[type="checkbox"]')`), false)

  commentQrStatus = 'scanned-with-preview'
  await wait('普通登录在待确认阶段显示扫码者的头像和昵称', `(() => {
    const preview = ${preview}
    const dialog = ${dialog}
    const avatar = ${avatar}
    return preview?.closest('[data-platform-qr-phase="scanned"]') &&
      preview.textContent.includes(${JSON.stringify(fixtureScanPreview.displayName)}) &&
      avatar?.naturalWidth === 72 && avatar.currentSrc === ${JSON.stringify(fixtureScanPreview.avatarUrl)} &&
      dialog.innerText.includes('已扫码') && !dialog.querySelector('[data-platform-qr-account], [data-platform-authorization-done]')
  })()`)
  await screenshot('account-login-scanned')

  const notice = '单个分享链接过长。'
  // 真实表单验证发出错误通知，程序化提交让原生模态继续保持焦点。
  await evaluate(`(() => {
    const input = document.querySelector('#public-playlist-link')
    ${close}.focus()
    input.value = 'https://music.163.com/playlist?id=' + '1'.repeat(2049)
    input.dispatchEvent(new InputEvent('input', { bubbles: true }))
    input.form.requestSubmit()
  })()`)
  await wait('模态中的通知位于顶层，独立播报且保持按钮焦点', `(() => {
    const host = ${toastHost}
    const live = host?.previousElementSibling
    return ${dialog}?.contains(host) && host.matches(':popover-open') &&
      host.textContent.includes(${JSON.stringify(notice)}) && host.getAttribute('aria-hidden') === 'true' &&
      live?.matches('[role="status"]') && live.textContent.trim() === ${JSON.stringify(notice)} &&
      getComputedStyle(host).pointerEvents === 'none' && getComputedStyle(host, '::backdrop').pointerEvents === 'none' &&
      document.activeElement === ${close}
  })()`)
  await screenshot('notification-over-dialog')
  const beforeClose = requests.length
  await click(close)
  await wait('关闭普通登录后移除本次预览', `!${dialog} && !document.querySelector('[data-platform-qr-scan-preview]')`)
  await wait('关闭模态后仍显示剩余时长的页面通知', `(() => {
    const host = ${toastHost}
    return host?.matches(':popover-open') && !host.closest('dialog') &&
      host.textContent.includes(${JSON.stringify(notice)}) &&
      host.previousElementSibling?.textContent.trim() === ${JSON.stringify(notice)}
  })()`)
  const stopped = () => requests.slice(beforeClose).some(entry => entry.method === 'POST' && entry.path.endsWith('/netease/auth/qr/cancel'))
  for (const end = Date.now() + 8000; !stopped() && Date.now() < end;) await delay(50)
  assert.ok(stopped(), '关闭普通登录后取消本次二维码')

  commentQrStatus = 'waiting'
  await send('Page.navigate', { url: `${origin}/?ordinaryQr=2#/connect?platform=netease` })
  await wait('新一次普通扫码显示清晰二维码', `${qr}?.naturalWidth > 0 && !${preview}`)
  const beforeConfirm = requests.length
  const playlistReads = () => requests.slice(beforeConfirm).filter(entry =>
    entry.method === 'GET' && entry.path.endsWith('/netease/users/801/playlists'))
  const release = Promise.withResolvers()
  heldPublicPlaylists = release.promise
  commentQrStatus = 'authorized-without-comments'
  try {
    await wait('确认后自动进入读取状态，收起二维码和账号资料卡', `(() => {
      const dialog = ${dialog}
      return dialog?.innerText.includes('正在读取公开歌单') &&
        !dialog.querySelector('[data-platform-qr-phase], [data-platform-qr-account], [data-platform-qr-scan-preview]') &&
        !dialog.innerText.includes('首次扫码账号') && !dialog.innerText.includes('UID 801')
    })()`)
    assert.equal(playlistReads().length, 1, '确认手机扫码后只自动读取一次')
    await screenshot('account-login-reading')
  } finally {
    release.resolve()
  }
  const retry = `[...(${dialog}?.querySelectorAll('button') ?? [])].find(button => button.textContent.trim() === '重试读取公开歌单')`
  await wait('平台读取失败后可以重试', `${clickable(retry)} && !(${retry}).disabled`)
  await click(retry)
  const chooser = select('#platform-playlist-selection[open]')
  await wait('重试成功后直接打开公开歌单选择', `${chooser}?.innerText.includes(${JSON.stringify(playlist.title)}) && !${dialog}`)
  assert.equal(playlistReads().length, 2, '重试使用同一已确认账号')
  await click(select('#platform-playlist-selection[open] [aria-label="关闭歌单选择"]'))
  commentQrStatus = 'waiting'

  const platformCard = select('[data-plat-card="netease"] button')
  const originalStarts = qrStarts().length
  await wait('关闭选择后平台卡可以继续操作', `!${chooser} && ${clickable(platformCard)}`)
  await click(platformCard)
  await wait('重开网易云账号时直接显示新二维码，不再展示已登录卡片', `${qr}?.naturalWidth > 0 &&
    !${select('#platform-connection-dialog[open] [data-platform-signed-in]')}`)
  assert.equal(qrStarts().length, originalStarts + 1, '重开登录直接创建一个新二维码')
  assertFullQrScopes(qrStarts().at(-1))
  await screenshot('account-login-qr-again')
  await click(close)
  await wait('关闭账号弹窗后平台卡恢复可操作', `!${dialog} && ${clickable(platformCard)}`)
}

// 验证普通扫码登录、评论写入意图和服务读回，只使用同一浏览器的模拟接口。
async function checkCommentActions(origin) {
  actionFixturesEnabled = true
  const playlistPath = `#/playlist?playlist=netease%3A${playlist.id}`
  const play = select('[data-panel="playlist"] [data-vue-tracklist] .track-row-play')
  const dialog = select('dialog[open]')
  const editor = select('[data-comment-editor]')
  const submit = select('[data-comment-editor] button[type="submit"]')
  const cancel = select('[data-comment-editor] button[type="button"]')
  const authLink = select('[data-music-comments-authorize]')
  const qr = select('dialog[open] [data-platform-qr-image]')
  const formInput = select('[data-comment-editor] textarea')
  const writeCalls = () => requests.filter(entry => entry.method === 'POST' && entry.path.includes('/auth/comments/'))
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  })
  await send('Page.navigate', { url: `${origin}/?commentActions=1&fullscreenMotion=1${playlistPath}` })
  await wait('歌单在新场景挂载', `!!${play}`)
  await click(play)
  await wait('评论入口已核对平台能力', `!!${bottom} && !${bottom}.disabled`)
  await click(bottom)
  await wait('未登录时只浏览评论，发表与授权入口都不显示', `!(${button('发表评论')}) && !${authLink}`)
  assert.equal(writeCalls().length, 0)
  await checkOrdinaryQrPreview(origin)
  await send('Page.navigate', { url: `${origin}/?commentActions=1&fullscreenMotion=1#/connect?platform=netease` })
  commentQrStatus = 'authorized'
  const chooser = select('#platform-playlist-selection[open]')
  await wait('普通扫码确认后自动关联账号', `!!${chooser}`)
  await click(select('#platform-playlist-selection[open] [aria-label="关闭歌单选择"]'))
  await send('Page.navigate', { url: `${origin}/?commentActions=1&fullscreenMotion=1${playlistPath}` })
  await wait('登录后歌单可操作', `location.hash === ${JSON.stringify(playlistPath)} && !!${play} && !${dialog}`)
  await click(play)
  await wait('已登录账号的歌曲评论入口可用', `!!${bottom} && !${bottom}.disabled`)
  const rootReply = select('[aria-label="回复 歌曲评论作者"]')
  const rootBody = `${rootReply}.closest('article').querySelector('.comment-author')`
  const adjacentReply = select('[aria-label="回复 云边散步"]')
  const adjacentBody = `${adjacentReply}.closest('article').querySelector('.comment-author')`
  const threadToggle = button('查看 1 条回复')
  const commentsHeader = select('[data-track-comments-panel] [data-music-comments-header]')
  const likeAction = select('[aria-label="点赞 歌曲评论作者 的评论"]')
  const unlikeAction = select('[aria-label="取消点赞 歌曲评论作者 的评论"]')
  const lookup = { started: Promise.withResolvers(), release: Promise.withResolvers() }
  heldLikeState = lookup
  try {
    await click(bottom)
    await wait('登录后显示评论发布入口', `!!(${button('发表评论')}) && !${authLink}`)
    await wait('标题、排序、发布和关闭键位于同一个页头', `(() => {
      const header = ${commentsHeader}
      if (!header) return false
      const controls = [${panelTitle}, ${button('关闭歌曲评论')}, ${button('最新')}, ${button('热门')}, ${button('发表评论')}]
      if (!controls.every(control => header.contains(control)) || !header.innerText.includes('条评论')) return false
      const [heading, tools, close] = ['.comments-header-heading', '.comments-header-tools', '.comments-header-close']
        .map(selector => header.querySelector(selector).getBoundingClientRect())
      return heading.right <= tools.left && tools.right <= close.left &&
        Math.max(heading.top, tools.top, close.top) < Math.min(heading.bottom, tools.bottom, close.bottom) &&
        header.getBoundingClientRect().bottom <= ${commentsScroll}.getBoundingClientRect().top + 1
    })()`)
    await wait('评论总数随标题展示，页码固定在正文下方', `${commentsTotal}?.innerText.includes('${knownTotal} 条评论') &&
      ${commentsFooter}.contains(${button('第 1 页')}) &&
      ${commentsFooter}.getBoundingClientRect().top >= ${commentsScroll}.getBoundingClientRect().bottom - 1`)
    await wait('平台尚未返回点赞数据时不会生成点赞操作', `!!${rootReply} && !${likeAction} && !${unlikeAction} && !${panel}.innerText.includes('点赞状态')`)
    await Promise.race([lookup.started.promise, delay(5000).then(() => { throw new Error('可见评论未请求点赞状态') })])
  } finally {
    lookup.release.resolve()
    if (heldLikeState === lookup) heldLikeState = undefined
  }
  await wait('平台确认后准备好实际点赞操作', `${likeAction}?.getAttribute('aria-pressed') === 'false' && !!${adjacentReply}`)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  const motionStyle = `getComputedStyle(${rootReply}.closest('.comment-row-controls'))`
  assert.equal(await evaluate(`${motionStyle}.transitionDuration`), '0s', '减少动态效果时直接揭示操作')
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await wait('开启动态效果时操作淡入并轻微上移', `${motionStyle}.transitionProperty.includes('opacity') &&
    ${motionStyle}.transitionProperty.includes('transform') && parseFloat(${motionStyle}.transitionDuration) > 0`)
  await movePointer(panelTitle)
  await wait('赞数与查看回复常显，未悬停的回复键不拦截点击', `${clickable(threadToggle)} &&
    ${actionOpacity(rootReply)} === 0 && ${actionOpacity(likeAction)} === 1 &&
    !${clickable(rootReply)} && ${clickable(likeAction)}`)
  const originalNextRow = await evaluate(`${adjacentBody}.getBoundingClientRect().top`)
  await movePointer(rootBody)
  await wait('悬停评论时只有这一行揭示回复键', `${actionOpacity(rootReply)} === 1 && ${actionOpacity(likeAction)} === 1 &&
    ${clickable(rootReply)} && ${clickable(likeAction)} && ${actionOpacity(adjacentReply)} === 0`)
  assert.equal(await evaluate(`${adjacentBody}.getBoundingClientRect().top`), originalNextRow, '显示操作时保持评论行位置')
  assert.ok(await evaluate(`(() => {
    const [toggle, reply, like] = [${threadToggle}, ${rootReply}, ${likeAction}].map(button => button.getBoundingClientRect())
    const center = rect => rect.top + rect.height / 2
    return reply.right <= toggle.left && toggle.right <= like.left &&
      Math.abs(center(toggle) - center(reply)) < 2 && Math.abs(center(reply) - center(like)) < 2
  })()`), '回复、查看回复和点赞同排，赞数靠右对齐')
  await screenshot('comments-controls-hover')
  await movePointer(adjacentBody)
  await wait('移到下一条评论时只切换回复操作', `${actionOpacity(rootReply)} === 0 && ${actionOpacity(likeAction)} === 1 &&
    ${actionOpacity(adjacentReply)} === 1 && ${clickable(threadToggle)}`)
  await movePointer(panelTitle)
  await evaluate(`${commentsScroll}.focus({ preventScroll: true })`)
  await pressKey('Tab', 'Tab', 9)
  await wait('键盘从正文区进入第一条评论时直接显示回复和点赞', `document.activeElement === ${rootReply} &&
    ${rootReply}.matches(':focus-visible') && ${actionOpacity(rootReply)} === 1 && ${actionOpacity(likeAction)} === 1`)
  await evaluate('document.activeElement.blur()')
  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  await wait('触屏可直接看到回复与点赞操作', `matchMedia('(hover: none)').matches &&
    ${actionOpacity(rootReply)} === 1 && ${actionOpacity(likeAction)} === 1`)
  await send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 900, deviceScaleFactor: 1, mobile: false })
  await wait('窄窗工具栏与标题均在页头内且不重叠', `(() => {
    const header = ${commentsHeader}
    const [heading, tools, close] = ['.comments-header-heading', '.comments-header-tools', '.comments-header-close']
      .map(selector => header.querySelector(selector).getBoundingClientRect())
    const bounds = header.getBoundingClientRect()
    return header.contains(${button('发表评论')}) && (tools.top >= Math.max(heading.bottom, close.bottom) || (heading.right <= tools.left && tools.right <= close.left)) &&
      tools.left >= bounds.left && tools.right <= bounds.right
  })()`)
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await click(button('发表评论'))
  await wait('页头下方就地发表，显示当前账号并禁用空提交', `!${dialog} && ${editor}?.textContent.includes('UID 801') && ${submit}?.disabled && document.activeElement === ${formInput}`)
  await evaluate(`${formInput}.value = '  一条待平台审核的评论  '; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(submit)
  await wait('提交成功只显示平台已接收', `!${editor} && document.body.innerText.includes('平台已接收提交')`)
  assert.equal(writeCalls()[0].payload.content, '一条待平台审核的评论')
  assert.equal(await evaluate(`${panel}.innerText.includes('一条待平台审核的评论')`), false)

  await movePointer(rootBody)
  await click(rootReply)
  await wait('编辑器与实际回复目标同处一个楼层', `!${dialog} && ${editor}?.innerText.includes('回复 @歌曲评论作者') &&
    ${editor}.closest('article') === ${rootReply}.closest('article') && document.activeElement === ${formInput}`)
  await evaluate(`${formInput}.value = '留在原楼层的草稿'; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(button('发表评论'))
  await wait('切到发表不带入回复正文，切换时只挂载一个输入框', `${formInput}?.value === '' && document.querySelectorAll('[data-comment-editor]').length === 1`)
  await movePointer(rootBody)
  await click(rootReply)
  await wait('切回原楼层保留未发送的回复', `${formInput}?.value === '留在原楼层的草稿' && document.activeElement === ${formInput}`)
  await screenshot('reply-inline')
  await evaluate(`${formInput}.value = '文'.repeat(501); ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await wait('按字符计数，超长回复不能提交', `${submit}.disabled && ${editor}.innerText.includes('501 / 500')`)
  await escape()
  await wait('Esc 只收起回复框，恢复原按钮焦点', `!${editor} && !!${panel} && document.activeElement === ${rootReply}`)
  await click(rootReply)
  await wait('取消后再次打开是空白输入框', `${formInput}?.value === '' && ${submit}.disabled`)
  await click(cancel)
  await wait('取消按钮不发送内容', `!${editor} && document.activeElement === ${rootReply}`)
  assert.equal(writeCalls().length, 1)
  await movePointer(rootBody)
  await click(rootReply)
  await send('Emulation.setDeviceMetricsOverride', { width: 948, height: 668, deviceScaleFactor: 1, mobile: false })
  await wait('窄窗原文、编辑器和按钮完整显示在面板内', `(() => {
    const rect = ${commentsScroll}.getBoundingClientRect()
    const bounds = ${editor}.getBoundingClientRect()
    return bounds.left >= rect.left && bounds.top >= rect.top && bounds.right <= rect.right && bounds.bottom <= rect.bottom &&
      document.activeElement === ${formInput} && ${clickable(cancel)}
  })()`)
  await screenshot('reply-inline-narrow')
  await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false })
  await evaluate(`${formInput}.value = '一条回复'; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', modifiers: 2, windowsVirtualKeyCode: 13 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 })
  await wait('组合键提交成功并回到原回复按钮', `!${editor} && document.activeElement === ${rootReply}`)
  assert.ok(writeCalls()[1].path.endsWith('/track/301/51/replies'))

  await click(threadToggle)
  const loadReplies = button('加载更多回复')
  await wait('真实回复内容到达后开放本楼的回复按钮', `!!${select('[aria-label="回复 歌曲回复作者"]')} && !!(${loadReplies})`)
  await click(loadReplies)
  const nestedReply = select('[aria-label="回复 楼中楼作者"]')
  await wait('后续页也可回复具体的嵌套评论', `!!${nestedReply}`)
  await movePointer(`${nestedReply}.closest('article').querySelector('.comment-author')`)
  await wait('悬停嵌套评论时只显示当前回复的操作', `${actionOpacity(nestedReply)} === 1 &&
    ${actionOpacity(rootReply)} === 0 && ${actionOpacity(select('[aria-label="回复 歌曲回复作者"]'))} === 0`)
  await click(nestedReply)
  await wait('嵌套编辑器位于所选楼层内', `${editor}?.innerText.includes('回复 @楼中楼作者') &&
    ${editor}.closest('article') === ${nestedReply}.closest('article') && document.activeElement === ${formInput}`)
  await screenshot('reply-nested')
  await evaluate(`${formInput}.value = '楼中楼回复'; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(submit)
  await wait('回复确认后返回原楼层', `!${editor} && document.activeElement === ${nestedReply}`)
  assert.ok(writeCalls()[2].path.endsWith('/track/301/72/replies'))
  assert.deepEqual(writeCalls()[2].payload, { content: '楼中楼回复', rootCommentId: '51', replyCursor: '1720000000000' })

  const likeReads = () => requests.filter(entry => entry.method === 'GET' && entry.path.endsWith('/track/301/51/like')).length
  const oldReads = likeReads()
  rejectNextWrite = true
  await movePointer(rootBody)
  await click(likeAction)
  await wait('写入不明后先读回实际状态', `${likeAction}?.getAttribute('aria-pressed') === 'false' && !${likeAction}.disabled`)
  assert.equal(likeReads(), oldReads + 1)
  assert.equal(writeCalls().length, 4)
  await click(likeAction)
  await wait('仅平台读回后更新点赞数及图标提示', `${unlikeAction}?.getAttribute('aria-pressed') === 'true' &&
    ${unlikeAction}.textContent.trim() === '9' &&
    (${unlikeAction}.dataset.tooltip ?? ${unlikeAction}.dataset.nativeTooltip) === '9 赞'`)
  await click(unlikeAction)
  await wait('取消点赞也使用平台读回数量', `${likeAction}?.getAttribute('aria-pressed') === 'false' &&
    ${likeAction}.textContent.trim() === '8' &&
    (${likeAction}.dataset.tooltip ?? ${likeAction}.dataset.nativeTooltip) === '8 赞'`)
  await click(rootReply)
  await wait('撤销前打开回复编辑框', `!!${formInput}`)
  rejectNextWrite = true
  await evaluate(`${formInput}.value = '失败保留草稿'; ${formInput}.dispatchEvent(new InputEvent('input', { bubbles: true }))`)
  await click(submit)
  await wait('提交失败保留草稿且不重复发送', `${formInput}?.value === '失败保留草稿' && !${submit}.disabled && !${formInput}.readOnly`)
  // 使用播放器已加载的模块地址，开发服务器的查询参数不能被省略。
  await evaluate(`(async () => {
    const session = performance.getEntriesByType('resource').find(({ name }) =>
      new URL(name).pathname.endsWith('/src/services/player/playback-session.ts'))
    const { clearPlaybackGrant } = await import(session?.name ?? '/src/services/player/playback-session.ts')
    clearPlaybackGrant()
  })()`)
  await wait('退出登录后清理编辑器并回到公开评论', `!${editor} && !${dialog} && !${authLink} && !(${button('发表评论')})`)
  assert.equal(writeCalls().length, 7)
  assert.ok(writeCalls().every(entry => entry.authorized))
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  const sortPill = select('[data-track-comments-panel] .sort-seg [data-slide-pill]')
  const hotTab = button('热门')
  await wait('评论排序胶囊已定位在最新', `${sortPill}?.style.opacity === '1' && (${button('最新')})?.getAttribute('aria-pressed') === 'true'`)
  await evaluate(`(() => {
    window.commentSortPill = ${sortPill}
    window.commentSortSlide = false
    window.commentSortPill.addEventListener('transitionrun', event => {
      if (event.propertyName === 'transform') window.commentSortSlide = true
    })
  })()`)
  await click(hotTab)
  await wait('排序切换时原胶囊滑到热门', `(() => {
    const pill = ${sortPill}
    const hot = ${hotTab}
    return pill === window.commentSortPill && window.commentSortSlide && hot.getAttribute('aria-pressed') === 'true' &&
      Math.abs(pill.getBoundingClientRect().left - hot.getBoundingClientRect().left) <= 1
  })()`)
  console.log('通过评论写入、操作悬停、键盘与触屏、楼中楼回复、点赞读回及退出保护')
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
      '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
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
  browserChecks: try {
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
        { urlPattern: fixtureAvatarUrl },
        { urlPattern: fixtureScanPreview.avatarUrl },
        { urlPattern: `${stageCoverPrefix}*` },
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
    if (process.argv.includes('--ordinary-qr-only')) {
      actionFixturesEnabled = true
      await checkOrdinaryQrPreview(origin)
      assert.deepEqual(errors, [])
      console.log('通过扫码预览、确认后读取重试和重开直接出码')
      break browserChecks
    }
    if (process.argv.includes('--authorization-only')) {
      await checkCommentActions(origin)
      assert.deepEqual(errors, [])
      break browserChecks
    }
    const firstSongPlay = select('[data-panel="playlist"] [data-vue-tracklist] .track-row-play')
    if (fullscreenCoverOnly) {
      await checkFullscreenTrackMotion(origin, firstSongPlay)
      assert.deepEqual(errors, [])
      console.log('通过全屏封面请求尺寸和切歌夹具')
      break browserChecks
    }
    await send('Page.navigate', {
      url: `${origin}/#/playlist?playlist=netease%3A${playlist.id}`,
    })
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
      '歌曲评论保留日期、公开属地及点赞数',
      `${metadataPair(panel, 'comment-meta-date', fixtureCommentDate, '评论日期 ' + fixtureCommentDate)} &&
        ${metadataPair(panel, 'mv-comment-location', '江苏', 'IP 属地 江苏')} &&
        ${metadataPair(panel, 'comment-meta-likes', '3', '3 赞')}`
    )
    await checkCompactComments()
    const density = await commentDensity()
    assert.equal(density.rows, commentsPageSize, '首页完整渲染三十条主评论')
    assert.ok(density.rowPadding.every(padding => padding >= 10), '主评论上下留白各至少 10px')
    assert.ok(density.bodyLineHeight >= 19, '评论正文行高至少 19px')
    assert.equal(await evaluate(`${panel}.innerText.includes('每页 30 条')`), false, '正文与页脚不重复显示分页说明')
    assert.ok(
      density.visible >= 7,
      `900px 高度可完整看到至少七条短评，实测 ${JSON.stringify(density)}`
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
    await wait('展开后楼中楼与正文同宽', `Math.abs(${panel}.querySelector('[data-mv-comment-replies]').offsetWidth -
      ${panel}.querySelector('.comment-copy').offsetWidth) <= 1`)
    await screenshot('replies')
    const lastPageButton = button(`第 ${lastPage} 页`)
    await wait(
      '页头显示总评论数，底栏可以直接跳到末页',
      `${commentsTotal}?.innerText.includes('${knownTotal} 条评论') &&
        !${panel}.innerText.includes('共 ${lastPage} 页') &&
        (${button('第 1 页')})?.getAttribute('aria-current') === 'page' &&
        ${commentsFooter}.contains(${lastPageButton}) &&
        ${clickable(lastPageButton)}`
    )
    const beforeJump = requests.length
    await click(button('下一页'))
    await wait(
      '第二页从第 31 条主评论开始并滚回正文顶部',
      `${commentsList}.firstElementChild?.innerText.includes(${JSON.stringify(secondPageContent)}) &&
        ${commentsList}.children.length === ${commentsPageSize} && ${commentsScroll}.scrollTop === 0`
    )
    await click(lastPageButton)
    await wait(
      '直接打开末页的评论，页码标记及下一页状态同步',
      `${commentsList}.firstElementChild?.innerText.includes(${JSON.stringify(lastPageContent)}) &&
        ${commentsList}.children.length === ${knownTopLevel % commentsPageSize} &&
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
    const time = select('[data-fs] .fs-dock-top [data-remain]')
    assert.equal(await evaluate(`!!${select('[data-fs] .fs-dock [data-meta1]')}`), false)
    assert.equal(await evaluate(`${visible(time)} && ${time}.textContent.startsWith('-')`), true)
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
          request.params.get('pageSize') === String(commentsPageSize) &&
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
    assert.equal(await evaluate(visible(time)), true)
    const narrowDensity = await commentDensity()
    assert.ok(narrowDensity.rowPadding.every(padding => padding >= 10), '窄窗保留主评论上下留白')
    assert.ok(
      narrowDensity.visible >= 4,
      `720px 宽的全屏视图可完整看到至少四条短评，实测 ${JSON.stringify(narrowDensity)}`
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
    await assertDockToolAlignment()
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
