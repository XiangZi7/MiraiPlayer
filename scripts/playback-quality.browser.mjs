import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// node scripts/playback-quality.browser.mjs 使用 Chromium 与拦截的播放、扫码服务。
// MIRAI_PLAYBACK_QUALITY_ORIGIN 可指定已有播放器，MIRAI_PLAYBACK_QUALITY_SCREENSHOTS 可保存实拍。
const platforms = ['netease', 'kugou', 'kuwo']
const levels = ['auto', 'standard', 'higher', 'exhigh', 'lossless', 'hires', 'jyeffect', 'sky', 'jymaster', 'vivid', 'dolby']
const firstTrackLevels = levels.filter(level => !['jyeffect', 'sky'].includes(level))
const platformNames = { netease: '网易云音乐', kugou: '酷狗音乐', kuwo: '酷我音乐' }
const desktopLevels = {
  kugou: ['auto', 'standard', 'high', 'lossless', 'hires', 'master'],
  kuwo: ['auto', 'low', 'standard', 'high', 'lossless', 'hires', 'vinyl'],
}
const playbackToken = 'p'.repeat(43)
const account = { userId: '201', displayName: '音质回归账号', avatarUrl: null }
const qrImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR42mNgAAIAAAUAAXpeqz8AAAAASUVORK5CYII='
const lists = platforms.map((platform, index) => {
  const id = String(10001 + index)
  const trackId = platform === 'kugou' ? 'c4'.repeat(16) : String(301 + index)
  return {
    platform, id, title: platform + ' 音质回归歌单', coverUrl: null,
    pageNum: 1, pageSize: platform === 'netease' ? 2 : 1, total: platform === 'netease' ? 2 : 1,
    sourceUrl: 'https://example.test/playlist/' + id,
    tracks: [{
      platform, id: trackId, title: platform + ' 音质回归曲目',
      artists: ['音质回归歌手'], album: '音质回归专辑', durationMs: platform === 'netease' ? 180_000 : 45_000,
      coverUrl: null, sourceUrl: 'https://example.test/track/' + trackId,
      playbackQualities: Object.fromEntries((desktopLevels[platform] ?? firstTrackLevels).slice(1).map(level => [level, {
        available: true, ...(level === 'exhigh' ? { sizeBytes: 6 * 1024 * 1024 } : {}),
      }])),
      ...(platform === 'kugou' ? { kugouAlbumAudioId: '302' } : {}),
    }],
  }
})
lists[0].tracks.push({ ...lists[0].tracks[0], id: '399', title: '只有部分音源的曲目', sourceUrl: 'https://example.test/track/399',
  playbackQualities: { sky: { available: false }, standard: { available: false }, exhigh: { available: true } },
})
const requests = []
const errors = []
const pending = new Map()
let heldPlayback
let heldDetails
let browser
let session
let serial = 0
let server

// WAV 使播放、暂停、切换音源均使用 Chromium 的真实媒体时钟。
function silentAudio() {
  const rate = 8000
  const size = 45 * rate * 2
  const wav = Buffer.alloc(size + 44)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(size + 36, 4)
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

// 模拟设备内存会话和 IPC 声明，仍由真实媒体元素加载返回的波形流。
function installPlaybackIpc(fixtures) {
  const callbacks = new Map()
  const accounts = {
    kugou: { uid: '404', edition: 'standard', name: '酷狗测试账号', canAddFavorites: true },
    kuwo: { uid: '405', name: '酷我测试账号', canAddFavorites: true },
  }
  window.playbackIpc = { calls: [], accounts }
  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
    transformCallback(callback) {
      const id = callbacks.size + 1
      callbacks.set(id, callback)
      return id
    },
    async invoke(command, args) {
      if (command === 'plugin:event|listen') return args.handler
      if (command === 'tuneweave_account') return accounts[args.platform]
      if (command === 'tuneweave_favorites') return { items: [], nextOffset: null, snapshotId: null }
      if (command !== 'tuneweave_playback') return null
      window.playbackIpc.calls.push(args)
      const source = fixtures.find(list => list.platform === args.platform)?.tracks[0]
      const account = accounts[args.platform]
      if (!source || !account || args.uid !== account.uid || args.edition !== account.edition ||
        args.trackId !== (source.kugouAlbumAudioId ?? source.id))
        throw new Error('模拟桌面点播的账号或曲目不匹配')
      const url = new URL(`https://fixture.test/api/v1/${args.platform}/tracks/${source.id}/stream`)
      url.searchParams.set('quality', args.quality)
      return {
        status: 'full', url: url.href,
        quality: args.quality === 'master' ? 'high' : args.quality,
        bitrateKbps: args.quality === 'master' ? 320 : null,
      }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_name, id) { callbacks.delete(id) },
  }
}

// 播放和扫码网络请求都经过本测试启动的浏览器调试管道。
function send(method, params = {}, target = session) {
  const id = ++serial
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(method + ' 超时'))
    }, 15_000).unref()
    pending.set(id, ({ error, result }) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(method + ' ' + error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: target }) + '\0')
  })
}

// 点播结果刻意给出不同于请求的档位，覆盖上游降级及无可用地址。
function fixture(url, method) {
  const route = url.pathname.split('/api/v1/')[1]
  const [platform, group, id, operation] = route.split('/')
  if (method === 'POST') {
    const expiresAt = new Date(Date.now() + 120_000).toISOString()
    if (route === 'netease/auth/qr')
      return { platform, sessionId: 'q'.repeat(43), qrCodeUrl: qrImage, expiresAt, status: 'waiting' }
    if (route === 'netease/auth/qr/status')
      return { platform, status: 'authorized', profile: account, playback: { token: playbackToken, expiresAt, isVip: true, vipLevel: null } }
    if (route === 'netease/auth/qr/cancel' || route === 'netease/auth/playback/end') return {}
    return null
  }
  // 桌面账号只有在网关公布支持的平台后才会读入本次模拟会话。
  if (route === 'platforms/account-auth') return { platforms: ['kugou', 'kuwo'] }
  if (route === 'platforms/track-comments') return { netease: { comments: true } }
  if (platform === 'netease' && group === 'users' && id === account.userId)
    return { platform, ...account, pageNum: 1, pageSize: 20, hasMore: false, playlists: [] }
  const list = lists.find(item => item.platform === platform)
  if (!list) return null
  if (group === 'playlists' && id === list.id) return list
  const track = list.tracks.find(item => item.id === id)
  if (group !== 'tracks' || !track) return null
  if (!operation) return track.id === '399' ? { ...track, playbackQualities: {
    lossless: { available: true, sizeBytes: 12 * 1024 * 1024 },
  } } : track
  if (operation === 'lyrics') return { lrc: '[00:00.00]音质浏览器验证', translatedLrc: '' }
  if (operation !== 'playback') return null
  const level = url.searchParams.get('quality')
  if (level === 'dolby') return { status: 'unavailable', url: null, bitrateKbps: null, sourceUrl: track.sourceUrl }
  const stream = new URL(url)
  stream.pathname = stream.pathname.replace(/playback$/, 'stream')
  return {
    status: level === 'sky' ? 'preview' : 'full', url: stream.href, sourceUrl: track.sourceUrl,
    bitrateKbps: platform === 'kuwo' ? 320 : level === 'higher' ? 192 : 128,
    ...(platform === 'netease' ? { quality: level === 'jymaster' ? 'jyeffect' : level === 'higher' ? 'higher' : 'standard' } : {}),
  }
}

// 支持浏览器真实的媒体 Range 请求并提供可供 Web Audio 读写的跨域响应。
function audioResponse(headers) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(headers.Range ?? headers.range ?? '')
  const start = Number(range?.[1] ?? 0)
  const end = Math.min(range?.[2] ? Number(range[2]) : wav.length - 1, wav.length - 1)
  const chunk = wav.subarray(start, end + 1)
  return {
    responseCode: range ? 206 : 200,
    responseHeaders: [
      { name: 'Content-Type', value: 'audio/wav' },
      { name: 'Content-Length', value: String(chunk.length) },
      { name: 'Accept-Ranges', value: 'bytes' },
      ...(range ? [{ name: 'Content-Range', value: `bytes ${start}-${end}/${wav.length}` }] : []),
    ],
    body: chunk.toString('base64'),
  }
}

// 所有模拟接口停留在测试浏览器，保留真实请求的 URL 和内存授权头供断言。
async function respond({ requestId, request }) {
  const url = new URL(request.url)
  const quality = url.searchParams.get('quality')
  if (request.method !== 'OPTIONS')
    requests.push({
      path: url.pathname, quality, authorization: request.headers.Authorization ?? request.headers.authorization,
    })
  const hold = heldPlayback && request.method === 'GET' && url.pathname.endsWith('/playback') && quality === 'jymaster'
    ? heldPlayback : null
  if (hold) await hold.promise
  if (heldDetails && request.method === 'GET' && url.pathname.endsWith('/tracks/399'))
    await heldDetails.promise
  const data = fixture(url, request.method)
  const response = request.method === 'OPTIONS'
    ? { responseCode: 204, responseHeaders: [] }
    : /\/tracks\/[a-f\d]+\/(audio|stream)$/.test(url.pathname)
      ? audioResponse(request.headers)
      : {
          responseCode: data ? 200 : 404,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
          body: Buffer.from(JSON.stringify(data ?? { detail: 'Not Found' })).toString('base64'),
        }
  try {
    await send('Fetch.fulfillRequest', {
      requestId, ...response,
      responseHeaders: [
        ...response.responseHeaders,
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
        { name: 'Access-Control-Allow-Headers', value: 'authorization, content-type, range' },
      ],
    })
  } catch (error) {
    if (!/Invalid InterceptionId|No resource with given identifier/.test(String(error))) throw error
  }
}

// 使用可访问标签和渲染状态断言，交互通过真实键鼠触发。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression, awaitPromise: true, returnByValue: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

// 等待实测状态，失败时输出限量诊断且不记录授权头。
async function wait(label, condition) {
  for (const end = Date.now() + 12_000; Date.now() < end;) {
    if (typeof condition === 'string' ? await evaluate(condition) : condition()) return
    await delay(35)
  }
  throw new Error(label + '\n' + (await evaluate('document.body.innerText.slice(-320)')) + '\n' +
    requests.slice(-8).map(({ path, quality }) => path + '?' + (quality ?? '')).join('\n') +
    '\n' + errors.join('\n'))
}

// 浏览器实际点击元素中心，避免直接触发 Vue 事件。
async function click(expression) {
  const location = await evaluate(`(() => {
    const target = ${expression}
    if (!target) return null
    target.scrollIntoView({ block: 'nearest' })
    const { left, top, width, height } = target.getBoundingClientRect()
    return { x: left + width / 2, y: top + height / 2 }
  })()`)
  assert.ok(location, '未找到可点击控件 ' + expression)
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...location })
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, ...location, button: 'left', clickCount: 1 })
}

// 键盘选择、关闭和滚到末项通过浏览器原生按键进行。
async function press(key, windowsVirtualKeyCode) {
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', {
      type, key, code: key, windowsVirtualKeyCode,
      ...(key === 'Enter' && type === 'keyDown' ? { text: '\r', unmodifiedText: '\r' } : {}),
    })
}

// 切换真实视口与系统减少动态效果设置。
async function resize(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
}

// 不改应用设置即可验证系统偏好的优先级。
async function setReducedMotion(reduce) {
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }],
  })
}

const select = query => `document.querySelector(${JSON.stringify(query)})`
const trigger = select('.win-bottom button[aria-label*="播放音质"]')
const triggerHint = `(${trigger}?.dataset.tooltip ?? ${trigger}?.dataset.nativeTooltip ?? '')`
const panel = select('[role="menu"][aria-label*="播放音质"]:not([inert])')
const option = level => `${panel}?.querySelector('[data-choice="${level}"]')`
const audio = select('.native-player audio')
const firstSong = select('[data-vue-tracklist] .trow .track-row-play')
const expanded = `${trigger}?.getAttribute('aria-expanded') === 'true'`
const hasOption = level => `!!(${option(level)})`
const playing = `${audio} && !${audio}.paused && ${audio}.currentTime > 0`
const button = label => `[...document.querySelectorAll('button')].find(item => item.textContent.trim() === '${label}')`
const optionDisabled = level => `(() => {
  const item = ${option(level)}
  return !!item && (item.disabled || item.getAttribute('aria-disabled') === 'true')
})()`

// 用真实的公开歌单入口切换到各个来源的在线曲目。
async function playPlatform(platform) {
  const list = lists.find(item => item.platform === platform)
  await evaluate(`location.hash = '/playlist?playlist=${platform}%3A${list.id}'`)
  await wait('来源歌单已显示', `${firstSong}?.textContent.includes('${list.tracks[0].title}')`)
  await click(firstSong)
  await wait('新来源的媒体已播放', `${playing} && ${audio}.src.includes('/${platform}/tracks/')`)
}

// 浏览器访客仍能打开该平台音质列表，付费或账户档位不可误选。
async function checkGuestQuality(platform, displayed = '自动') {
  await wait('访客可以打开来源平台的音质菜单', `${trigger} && !${trigger}.disabled &&
    ${trigger}.getAttribute('aria-label').includes('${platformNames[platform]}') &&
    ${trigger}.textContent.includes('${displayed}')`)
  await click(trigger)
  await wait('本平台音质列表已打开', `${expanded} && ${hasOption('hires')}`)
  assert.deepEqual(await evaluate(
    `[...(${panel}).querySelectorAll('[data-choice]')].map(item => item.dataset.choice)`
  ), desktopLevels[platform])
  const [brandValue, brandName] = platform === 'kugou'
    ? ['master', '蝰蛇母带'] : ['vinyl', '黑胶音质']
  assert.ok((await evaluate(`(${option(brandValue)}).textContent.trim()`)).startsWith(brandName))
  assert.equal(await evaluate(optionDisabled('auto')), false)
  assert.equal(await evaluate(optionDisabled('lossless')), true)
  await press('End', 35)
  assert.equal(await evaluate('document.activeElement?.dataset.choice'), 'auto')
  await press('Escape', 27)
  await wait('访客关闭选择后焦点回到入口', `!(${expanded}) && document.activeElement === ${trigger}`)
  await click(trigger)
  await wait('访客菜单再次打开', expanded)
  await click(option('lossless'))
  assert.equal(await evaluate(expanded), true)
  await press('Escape', 27)
  await wait('点击禁用档位后仍可用键盘关闭', `!(${expanded}) && document.activeElement === ${trigger}`)
}

// 网页设置允许先保存独立的平台音质偏好，之后进入桌面播放时继续沿用。
async function saveDefaultQuality(platform, level) {
  await evaluate("location.hash = '/settings'")
  const audioCategory = select('[data-slide-value="audio"]')
  await wait('设置的音质分类可点击', `!!${audioCategory}`)
  await click(audioCategory)
  const settingsQuality = select(`main button[aria-label^="${platformNames[platform]}默认播放音质"]`)
  const settingsOption = select(`[role="listbox"]:not([inert]) [data-choice="${level}"]`)
  await wait('显示当前平台的默认音质设置', `${settingsQuality} && !${settingsQuality}.disabled`)
  await click(settingsQuality)
  await wait('设置音质列表已打开', `${settingsOption} && !${settingsOption}.disabled`)
  await click(settingsOption)
  await click(button('保存设置'))
  await wait('保存后返回主窗口', `!!${trigger}`)
}

// 通过桌面播放列表实际选档、加载媒体，并确认会话与平台质量用于本次点播。
async function chooseDesktopQuality(platform, level) {
  await click(trigger)
  await wait('已登录平台的音质可选', `${hasOption(level)} && !${optionDisabled(level)}`)
  await checkMaterial('frosted', platform)
  await click(option(level))
  await wait('所选平台音质的媒体已播放', `${playing} && ${audio}.src.includes('quality=${level}')`)
  const calls = await evaluate('window.playbackIpc.calls')
  assert.equal(calls.at(-1)?.platform, platform)
  assert.equal(calls.at(-1)?.quality, level)
  assert.ok(requests.some(item => item.path.includes(`/${platform}/tracks/`) &&
    item.path.endsWith('/stream') && item.quality === level && !item.authorization))
}

// 渲染时确认弹层直属玻璃根，比较毛玻璃与液态玻璃的真实 CSS。
async function checkMaterial(material, platform = 'netease', expectedOptions = desktopLevels[platform] ?? levels) {
  await wait('音质菜单已打开', expanded)
  assert.deepEqual(await evaluate(
    `[...(${panel}).querySelectorAll('[data-choice]')].map(item => item.dataset.choice)`
  ), expectedOptions)
  if (expectedOptions.includes('jyeffect'))
    assert.match(await evaluate(`(${option('jyeffect')}).textContent`), /高清臻音/)
  const rendered = await evaluate(`(() => {
    const panel = ${panel}
    const style = getComputedStyle(panel)
    const filterId = style.backdropFilter.match(/#([^"' )]+)/)?.[1]
    return {
      material: panel.parentElement.parentElement.classList.contains('${material === 'liquid' ? 'liquid-win' : 'glass-win'}'),
      root: panel.parentElement.hasAttribute('data-player'),
      blur: style.backdropFilter,
      refraction: !!(filterId && document.getElementById(filterId)?.querySelector('feDisplacementMap')),
      background: style.backgroundImage,
      width: panel.getBoundingClientRect().width,
    }
  })()`)
  assert.ok(rendered.root && rendered.material, '弹层必须从对应玻璃根取景')
  if (material === 'liquid') assert.ok(rendered.refraction || /blur.*saturate/.test(rendered.blur))
  else assert.match(rendered.blur, /^blur\([\d.]+px\)$/)
  assert.equal(rendered.background.includes('gradient'), material === 'liquid')
  assert.ok(rendered.width <= 256, `音质菜单应保持紧凑，实际为 ${rendered.width}px`)
  const directory = process.env.MIRAI_PLAYBACK_QUALITY_SCREENSHOTS
  if (directory) {
    await wait('截图前淡入结束', `getComputedStyle(${panel}).opacity === '1'`)
    await mkdir(directory, { recursive: true })
    const { data } = await send('Page.captureScreenshot', { fromSurface: true })
    const name = platform === 'netease' ? material : `${platform}-${material}`
    await writeFile(resolve(directory, `playback-quality-${name}.png`), Buffer.from(data, 'base64'))
  }
}

try {
  let origin = process.env.MIRAI_PLAYBACK_QUALITY_ORIGIN || 'http://127.0.0.1:1420'
  if (!process.env.MIRAI_PLAYBACK_QUALITY_ORIGIN &&
    !(await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1400) }).then(response => response.ok, () => false))) {
    server = await createServer({
      configLoader: 'runner', cacheDir: '.tmp/playback-quality-vite-cache',
      server: { port: 0, hmr: false },
    })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/playback-quality-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
    '--remote-debugging-pipe', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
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
        errors.push(packet.params.exceptionDetails.exception?.description ?? packet.params.exceptionDetails.text)
    }
  })
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }] })
    await resize(1360, 860)
    await setReducedMotion(false)
    await send('Page.addScriptToEvaluateOnNewDocument', {
      source: `if (location.origin === ${JSON.stringify(origin)}) {
        const parameters = new URL(location.href).searchParams
        const liquid = parameters.get('material') === 'liquid'
        if (!parameters.has('keepPreferences')) localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
          version: 1,
          settings: { quality: 'FLAC · 24-BIT', glassStyle: liquid ? 'liquid' : 'frosted', weather: false, autoUpdate: false, motion: !liquid }
        }))
        localStorage.setItem('miraiMusic.publicPlaylists.v1', JSON.stringify(${JSON.stringify(lists)}))
        const profile = parameters.get('profile') === 'kuwo' ? 'kuwo' : 'kugou'
        localStorage.setItem('miraiMusic.publicPlatformProfiles.v1', liquid ? '{}' : JSON.stringify({
          [profile]: { userId: '204', displayName: '已关联的公开主页', syncedAt: 1720000000000 }
        }))
        if (parameters.has('desktop')) (${installPlaybackIpc.toString()})(${JSON.stringify(lists)})
      }`,
    })
    await send('Page.navigate', { url: origin + '/?material=frosted#/connect' })
    await checkGuestQuality('kugou')
    await saveDefaultQuality('kugou', 'lossless')
    await evaluate("location.hash = '/connect?platform=netease'")
    await wait('扫码授权后以网易云为默认平台', `${trigger} && !${trigger}.disabled && ${trigger}.textContent.includes('Hi-Res')`)
    const closePlaylistPicker = select('dialog[open] button[aria-label="关闭歌单选择"]')
    await wait('扫码授权后打开歌单选择', `!!${closePlaylistPicker}`)
    await click(closePlaylistPicker)
    await wait('扫码与歌单对话框均已关闭', `!${select('dialog[open]')}`)
    await playPlatform('netease')
    await wait('网易云实际音质来自返回值', `${triggerHint}.includes('标准')`)
    const firstPlayback = requests.find(item => item.path.endsWith('/netease/tracks/301/playback'))
    assert.equal(firstPlayback.quality, 'hires')
    assert.equal(firstPlayback.authorization, 'Bearer ' + playbackToken)
    assert.notEqual(await evaluate(`getComputedStyle(${trigger}).transitionDuration`), '0s')
    await click(trigger)
    await checkMaterial('frosted', 'netease', firstTrackLevels)
    assert.equal(await evaluate(`(${option('hires')}).getAttribute('aria-checked')`), 'false')
    assert.equal(await evaluate(`(${option('standard')}).getAttribute('aria-checked')`), 'true')
    assert.equal(await evaluate(`${trigger}.innerText.trim()`), '标准')
    assert.doesNotMatch(await evaluate(`${panel}.innerText`), /实际|播放偏好/)
    assert.match(await evaluate(`${option('standard')}.innerText`), /约 703 KB/)
    assert.match(await evaluate(`${option('exhigh')}.innerText`), /VIP\s*6\.0 MB/)
    assert.match(await evaluate(`${option('hires')}.innerText`), /VIP/)
    assert.match(await evaluate(`${option('dolby')}.innerText`), /SVIP/)

    await resize(1024, 260)
    await wait('窄矮窗口的音质菜单变为滚动区', `${panel}?.scrollHeight > ${panel}?.clientHeight`)
    await press('End', 35)
    await wait('窄矮窗口最末项可在键盘下滚动至可见', `(() => {
      const panel = ${panel}
      const row = ${option('dolby')}
      if (!panel || !row || document.activeElement !== row) return false
      const menuRect = panel.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      return panel.scrollTop > 0 && rowRect.bottom <= menuRect.bottom + 1 &&
        menuRect.top >= 0 && menuRect.left >= 0 && menuRect.right <= innerWidth + 1
    })()`)
    await press('Home', 36)
    assert.equal(await evaluate('document.activeElement?.dataset.choice'), 'auto')
    await press('Escape', 27)
    await wait('Escape 收起菜单并恢复入口焦点', `!(${expanded}) && document.activeElement === ${trigger}`)
    await resize(900, 620)
    await wait('最窄桌面窗口内音质与音量同排可访问', `(() => {
      const quality = ${trigger}
      const comments = document.querySelector('.win-bottom [data-track-comments-trigger]')
      const volume = document.querySelector('.win-bottom .vol')
      if (!quality || !comments || !volume) return false
      const box = quality.getBoundingClientRect()
      const volumeBox = volume.getBoundingClientRect()
      return volumeBox.right <= innerWidth && Math.abs(box.y + box.height / 2 - volumeBox.y - volumeBox.height / 2) < 1
    })()`)
    await resize(1360, 860)
    await setReducedMotion(true)
    assert.equal(await evaluate(`getComputedStyle(${trigger}).transitionDuration`), '0s')

    await click(trigger)
    await click(option('higher'))
    await wait('192 kbps 的较高档位可以点播', `${playing} && ${audio}.src.includes('quality=higher') &&
      ${trigger}.innerText.trim() === '较高' && ${triggerHint}.includes('192 kbps')`)
    assert.ok(requests.some(item => item.path.endsWith('/playback') && item.quality === 'higher'))

    heldPlayback = Promise.withResolvers()
    await click(trigger)
    await click(option('jymaster'))
    await wait('超清母带已请求且旧响应仍未完成', () => requests.some(item => item.quality === 'jymaster'))
    await click(trigger)
    await click(option('vivid'))
    await wait('最后一次选择已加载真实媒体', `${playing} && ${audio}.src.includes('quality=vivid')`)
    heldPlayback.resolve()
    assert.equal(await evaluate(`${trigger}.innerText.trim()`), '标准')
    assert.ok(requests.some(item => item.path.endsWith('/stream') && item.quality === 'vivid'))
    await click(trigger)
    await wait('重新打开的菜单聚焦平台返回档位', `document.activeElement?.dataset.choice === 'standard'`)
    await press('End', 35)
    await wait('末项获得焦点', `document.activeElement?.dataset.choice === 'dolby'`)
    await press('Enter', 13)
    await wait('不可播响应不会保留旧音质', `${trigger}.textContent.includes('不可用') &&
      !${triggerHint}.includes('标准') && ${audio}.paused &&
      document.body.innerText.includes('当前曲目没有可用的播放地址')`)
    assert.ok(requests.some(item => item.path.endsWith('/playback') && item.quality === 'dolby'))
    await click(trigger)
    await wait('无可用音源时没有错误勾选旧档位', `${expanded} && !${panel}.querySelector('[aria-checked="true"]')`)
    await press('Escape', 27)

    for (const [platform, bitrate] of [['kugou', '128 kbps'], ['kuwo', '320 kbps']]) {
      await playPlatform(platform)
      const countBeforeMenu = requests.length
      await checkGuestQuality(platform, bitrate)
      assert.equal(requests.slice(countBeforeMenu).some(item => item.path.endsWith('/playback')), false)
      const platformRequests = requests.filter(item => item.path.includes('/' + platform + '/tracks/') &&
        /\/(playback|audio)$/.test(item.path))
      assert.ok(platformRequests.some(item => item.path.endsWith('/playback')))
      assert.ok(platformRequests.some(item => item.path.endsWith('/audio')))
      assert.ok(platformRequests.every(item => item.quality === null && !item.authorization))
    }

    await saveDefaultQuality('netease', 'sky')
    await playPlatform('netease')
    assert.ok(requests.some(item => item.path.endsWith('/netease/tracks/301/playback') && item.quality === 'sky'))
    await click(trigger)
    await wait('试听流量按实际试听时长估算', `${option('standard')}?.innerText.includes('试听约 703 KB')`)
    await press('Escape', 27)

    const secondSong = select('[data-vue-tracklist] .track-row-play[aria-label*="只有部分音源"]')
    heldDetails = Promise.withResolvers()
    await click(secondSong)
    await wait('仅点播第二首的可用音源', `${playing} && ${audio}.src.includes('/tracks/399/')`)
    await click(trigger)
    await checkMaterial('frosted', 'netease', ['auto', 'standard', 'exhigh'])
    heldDetails.resolve()
    await wait('曲目档位补齐后弹层仍对齐触发器', `(() => {
      const above = ${panel}
      return !!${option('lossless')} && above.getBoundingClientRect().bottom < ${trigger}.getBoundingClientRect().top
    })()`)
    await checkMaterial('frosted', 'netease', ['auto', 'standard', 'exhigh', 'lossless'])
    assert.equal(await evaluate(`${option('standard')}.getAttribute('aria-checked')`), 'true')
    assert.match(await evaluate(`${option('lossless')}.innerText`), /12\.0 MB/)
    assert.equal(requests.findLast(item => item.path.endsWith('/tracks/399/playback'))?.quality, null)
    await press('Escape', 27)

    await send('Page.navigate', { url: origin + '/?keepPreferences=1&profile=kuwo#/connect' })
    await wait('切换已关联平台后主窗口可用', `!!${trigger}`)
    await saveDefaultQuality('kuwo', 'hires')

    const nativeStart = requests.length
    await send('Page.navigate', { url: origin + '/?keepPreferences=1&desktop=1#/connect' })
    await wait('桌面夹具已加载主窗口', `window.isTauri && !!${trigger}`)
    await playPlatform('kugou')
    await wait('酷狗采用独立保存的无损档位', `${playing} && ${audio}.src.includes('quality=lossless')`)
    await chooseDesktopQuality('kugou', 'master')
    await wait('酷狗显示降级后的实际音质', `${trigger}.innerText.trim() === '高品音质'`)
    await playPlatform('kuwo')
    await wait('酷我采用独立保存的 Hi-Res 档位', `${playing} && ${audio}.src.includes('quality=hires')`)
    await chooseDesktopQuality('kuwo', 'vinyl')
    await playPlatform('kugou')
    await wait('再次播放酷狗仍使用其自己的请求档位', `${playing} && ${audio}.src.includes('quality=master')`)
    assert.deepEqual(await evaluate(`window.playbackIpc.calls.map(({ platform, uid, edition, trackId, quality }) =>
      [platform, uid, edition ?? null, trackId, quality])`), [
      ['kugou', '404', 'standard', '302', 'lossless'],
      ['kugou', '404', 'standard', '302', 'master'],
      ['kuwo', '405', null, '303', 'hires'],
      ['kuwo', '405', null, '303', 'vinyl'],
      ['kugou', '404', 'standard', '302', 'master'],
    ])
    assert.equal(requests.slice(nativeStart).some(item => /\/(kugou|kuwo)\/tracks\/[^/]+\/(playback|audio)$/.test(item.path)), false)
    await evaluate("window.playbackIpc.accounts.kugou = null; window.dispatchEvent(new Event('focus'))")
    await wait('账号退出后释放授权媒体并恢复自动档', `${audio}.paused && !${audio}.hasAttribute('src') &&
      ${trigger}.textContent.includes('自动')`)
    await checkGuestQuality('kugou')

    await setReducedMotion(false)
    await send('Page.navigate', { url: origin + '/?material=liquid#/connect' })
    await wait('空播放器游客音质跟随默认网易云', `${trigger} && !${trigger}.disabled`)
    assert.equal(await evaluate(`getComputedStyle(${trigger}).transitionDuration`), '0s')
    await click(trigger)
    await wait('新的菜单已显示', hasOption('dolby'))
    await checkMaterial('liquid')
    await press('Escape', 27)
    assert.equal(await evaluate(`document.activeElement === ${trigger}`), true)
    assert.deepEqual(errors, [])
    console.log('音质浏览器回归通过（真实浏览器及模拟平台和桌面 IPC），涵盖双材质、键盘焦点、独立平台偏好与真实媒体加载。')
  } finally {
    heldPlayback?.resolve()
    heldDetails?.resolve()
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
