import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 运行 node scripts/tray-menu.browser.mjs；可用 MIRAI_TEST_BROWSER 指定 Chromium，MIRAI_TRAY_SCREENSHOTS 指定截图目录。
const menuWidth = 248
const inset = 24
const generation = 7
const screenshotDir = process.env.MIRAI_TRAY_SCREENSHOTS
const browserErrors = []
let origin = 'http://127.0.0.1:1420'
let server
let browser
let exited
let messageId = 0
let sessionId
const pending = new Map()

// 通过 Chromium 调试管道发送真实键盘、鼠标输入，不依赖浏览器驱动包。
function send(method, params = {}, session = sessionId) {
  const id = ++messageId
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} 超时`))
    }, 30000)
    pending.set(id, (result, error) => {
      clearTimeout(timer)
      pending.delete(id)
      if (error) reject(new Error(error.message))
      else resolve(result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + '\0')
  })
}

// 复用项目已有的开发服务器。需要另启服务时由系统分配端口。
async function start() {
  const existing = await fetch(origin + '/src/pages/tray.vue', { signal: AbortSignal.timeout(1500) })
    .then(async response => response.ok && (await response.text()).includes('useTrayMenu'), () => false)
  if (!existing) {
    server = await createServer({
      configLoader: 'runner', cacheDir: '.tmp/tray-menu-vite-cache',
      server: { port: 0, hmr: false },
    })
    await server.listen(0)
    origin = 'http://127.0.0.1:' + server.httpServer.address().port
  }
  await mkdir(resolve('.tmp'), { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/tray-menu-edge-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill', '--remote-debugging-pipe',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
  exited = once(browser, 'exit').catch(error => error)
  let diagnostics = ''
  browser.stderr.setEncoding('utf8').on('data', data => {
    diagnostics = (diagnostics + data).slice(-1500)
  })
  await once(browser, 'spawn')
  browser.once('exit', code => {
    const message = `Chromium 已退出 (${code})${code ? '\n' + diagnostics : ''}`
    for (const receive of pending.values()) receive(null, { message })
  })
  let rest = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    const packets = (rest + data).split('\0')
    rest = packets.pop()
    for (const raw of packets) {
      const packet = JSON.parse(raw)
      pending.get(packet.id)?.(packet.result, packet.error)
      if (packet.method === 'Runtime.exceptionThrown') {
        const details = packet.params.exceptionDetails
        browserErrors.push(details.exception?.description ?? details.text)
      }
    }
  })
}

// 从页面加载开始模拟 Tauri 事件和命令，保留应用真实路由、状态、DOM、焦点和布局。
function installTrayIpc(sessionGeneration) {
  const callbacks = new Map()
  const listeners = new Map()
  const calls = []
  const libraryReads = []
  const getItem = Storage.prototype.getItem
  // 记录启动和快照同步期间的重型读取，避免托盘重新初始化主窗曲库。
  Storage.prototype.getItem = function (key) {
    if (/^miraiMusic\.(?:publicPlaylists|localPlaylists|uniPlaylists|preferences)\.v1$/.test(key))
      libraryReads.push(key)
    return getItem.call(this, key)
  }
  let nextCallback = 0
  let finishAction
  let pendingVolume
  function emit(event, payload) {
    for (const [id, name] of listeners) {
      if (name === event) callbacks.get(id)?.({ event, id, payload })
    }
  }

  window.isTauri = true
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'tray' }, currentWebview: { label: 'tray' } },
    transformCallback(callback) {
      callbacks.set(++nextCallback, callback)
      return nextCallback
    },
    async invoke(command, args) {
      calls.push({ command, args })
      switch (command) {
        case 'plugin:event|listen':
          listeners.set(args.handler, args.event)
          return args.handler
        case 'plugin:event|unlisten':
          listeners.delete(args.eventId)
          return
        case 'start_tray_session':
          return sessionGeneration
        case 'resize_tray_menu':
          return
        case 'dismiss_tray_menu':
          emit('tray-closed')
          return
        case 'run_tray_action':
          return new Promise((resolve, reject) => {
            finishAction = error => error ? reject(error) : resolve()
          })
        case 'set_tray_volume': {
          const blocked = pendingVolume?.promise
          pendingVolume = null
          return blocked
        }
        default:
          throw new Error(`未模拟命令 ${command}`)
      }
    },
  }
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_name, id) { callbacks.delete(id) },
  }
  window.trayTest = {
    emit,
    calls,
    libraryReads,
    completeAction: error => finishAction(error),
    holdNextVolume() {
      pendingVolume = Promise.withResolvers()
      this.releaseVolume = pendingVolume.resolve
    },
  }
}

// 浏览器表达式仅用于观察状态和发送模拟的原生事件，交互通过输入协议触发。
async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', {
    expression, returnByValue: true, awaitPromise: true,
  })
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
  return result.value
}

async function wait(label, expression) {
  for (const end = Date.now() + 20000; Date.now() < end;) {
    if (await evaluate(expression)) return
    await delay(35)
  }
  throw new Error(`${label}：${await evaluate('document.body.innerText + JSON.stringify(window.trayTest?.calls)')}`)
}

async function key(key, shift = false) {
  const virtualKey = { Tab: 9, Enter: 13, Escape: 27, End: 35, Home: 36, ArrowUp: 38, ArrowDown: 40 }[key]
  const event = { key, code: key, windowsVirtualKeyCode: virtualKey, modifiers: shift ? 8 : 0 }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(key === 'Enter' ? { text: '\r' } : {}) })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
}

// 与实际用户一样在控件中心点击，并沿音量轨道派发有按键状态的拖动。
async function pointer(selector, type, fraction = 0.5) {
  const { x, y } = await evaluate(`(() => {
    const rect = ${selector}.getBoundingClientRect();
    return { x: rect.left + rect.width * ${fraction}, y: rect.top + rect.height / 2 };
  })()`)
  await send('Input.dispatchMouseEvent', {
    type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1,
  })
}

function resize(height) {
  return send('Emulation.setDeviceMetricsOverride', {
    width: menuWidth + inset * 2, height: height + inset * 2, deviceScaleFactor: 1, mobile: false,
  })
}

// 在 WebView 页面内加高对比背景，便于对照字样和色带雾化后的可读性。
async function screenshot(name) {
  if (!screenshotDir) return
  await mkdir(resolve(screenshotDir), { recursive: true })
  await wait('等待菜单入场结束', `${menu}.getAnimations().length === 0`)
  await evaluate(`(() => {
    if (document.getElementById('tray-test-backdrop')) return
    document.documentElement.style.setProperty('background',
      'repeating-linear-gradient(0deg, transparent 0 9px, rgb(255 255 255 / .3) 9px 12px), linear-gradient(155deg, #ddd6ea 24%, #784da0 55%, #191321 76%)', 'important')
    const backdrop = document.createElement('div')
    backdrop.id = 'tray-test-backdrop'
    backdrop.setAttribute('aria-hidden', 'true')
    backdrop.style.cssText = 'position: fixed; z-index: -1; inset: 0; pointer-events: none; color: #12101a; font: 800 15px/54px sans-serif; letter-spacing: .1em; overflow: hidden'
    backdrop.textContent = 'DESKTOP 背景 '.repeat(36)
    document.body.prepend(backdrop)
  })()`)
  const { data } = await send('Page.captureScreenshot', { fromSurface: true })
  await writeFile(resolve(screenshotDir, `tray-${name}.png`), Buffer.from(data, 'base64'))
}

// 在右侧滚动槽边界取实拍像素，覆盖高光短一截、形成竖直切边的回归。
async function verifyLiquidHighlight() {
  await wait('等待液态高光淡入', `${menu}.getAnimations({ subtree: true }).length === 0`)
  const edge = await evaluate(`(() => {
    const shell = ${menu}
    const viewport = ${scroll}
    const shellBounds = shell.getBoundingClientRect()
    const scrollBounds = viewport.getBoundingClientRect()
    return {
      shellWidth: shell.clientWidth,
      paintWidth: parseFloat(getComputedStyle(shell, '::before').width),
      gutter: Math.round(scrollBounds.width - viewport.clientWidth),
      x: Math.round(Math.min(scrollBounds.left + viewport.clientWidth, shellBounds.right - 9)),
      y: Math.round(shellBounds.top + 22),
    }
  })()`)
  assert.equal(edge.paintWidth, edge.shellWidth, '液态高光应绘制完整壳层宽度')
  // 隐去文字和滚动滑块的像素，保留滚动槽宽度及键盘焦点，只测背后的材质。
  const opacity = await evaluate(`(() => {
    const viewport = ${scroll}
    const previous = viewport.style.opacity
    viewport.style.opacity = '0'
    return previous
  })()`)
  let data
  try {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const frame = await send('Page.captureScreenshot', { fromSurface: true })
    data = frame.data
  } finally {
    await evaluate(`(${scroll}).style.opacity = ${JSON.stringify(opacity)}`)
  }
  const contrast = await evaluate(`(async () => {
    const image = new Image()
    image.src = 'data:image/png;base64,${data}'
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const left = ctx.getImageData(${edge.x - 2}, ${edge.y}, 1, 1).data
    const right = ctx.getImageData(${edge.x + 2}, ${edge.y}, 1, 1).data
    return Math.max(...[0, 1, 2].map(channel => Math.abs(left[channel] - right[channel])))
  })()`)
  assert.ok(contrast <= 16, `液态高光在滚动槽边缘有明显断层（色差 ${contrast}，滚动槽 ${edge.gutter}px）`)
}

// 在白色桌面上采样四角，区分圆角外的柔和阴影和矩形底层露出的深色像素。
async function verifyWhiteDesktopCorners(material, name) {
  await wait('等待菜单入场结束', `${menu}.getAnimations().length === 0`)
  const originalPaint = await evaluate(`(() => {
    const style = document.documentElement.style
    const backdrop = document.getElementById('tray-test-backdrop')
    const previous = {
      background: style.getPropertyValue('background'),
      priority: style.getPropertyPriority('background'),
      visibility: backdrop?.style.visibility ?? '',
    }
    style.setProperty('background', '#fff', 'important')
    if (backdrop) backdrop.style.visibility = 'hidden'
    return previous
  })()`)
  let data
  try {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const frame = await send('Page.captureScreenshot', { fromSurface: true })
    data = frame.data
    if (name && screenshotDir) {
      await mkdir(resolve(screenshotDir), { recursive: true })
      await writeFile(resolve(screenshotDir, `tray-white-${name}.png`), Buffer.from(data, 'base64'))
    }
  } finally {
    await evaluate(`(() => {
      const previous = ${JSON.stringify(originalPaint)}
      document.documentElement.style.setProperty('background', previous.background, previous.priority)
      const backdrop = document.getElementById('tray-test-backdrop')
      if (backdrop) backdrop.style.visibility = previous.visibility
    })()`)
  }
  const contrasts = await evaluate(`(async () => {
    const image = new Image()
    image.src = 'data:image/png;base64,${data}'
    await image.decode()
    const canvas = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height })
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const { left, top, right, bottom } = ${menu}.getBoundingClientRect()
    const edges = [[left - 1, left + 1], [right, right - 2]]
    // 比较左右边缘外侧与向内一像素的位置，避开可见圆弧。
    return [top + 1, bottom - 2].flatMap(y => edges.map(([outer, inner]) => {
      const outside = ctx.getImageData(outer, y, 1, 1).data
      const inside = ctx.getImageData(inner, y, 1, 1).data
      return Math.max(...[0, 1, 2].map(channel => Math.abs(outside[channel] - inside[channel])))
    }))
  })()`)
  assert.ok(contrasts.every(delta => delta <= 20), `${material}的圆角有矩形露底，左上、右上、左下、右下的色差：${contrasts.join('、')}`)
}

const query = selector => `document.querySelector(${JSON.stringify(selector)})`
const menu = query('.tray-menu')
const scroll = query('.tray-menu-scroll')
const toggle = query('.tray-toggle')
const loadingIcon = query('.tray-play-loading')
const previous = query('.tray-prev')
const next = query('.tray-next')
const volume = query('.tray-volume')
const action = id => query(`[data-tray-action="${id}"]`)
const argsFor = name => `trayTest.calls.filter(call => call.command === ${JSON.stringify(name)}).map(call => call.args)`
const resizeArgs = argsFor('resize_tray_menu')
const actionArgs = argsFor('run_tray_action')
const volumeArgs = argsFor('set_tray_volume')
const dismissArgs = argsFor('dismiss_tray_menu')
const active = 'document.activeElement'

try {
  await start()
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  const attached = await send('Target.attachToTarget', { targetId, flatten: true })
  sessionId = attached.sessionId
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Page.bringToFront')
  await resize(352)
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installTrayIpc})(${generation})` })
  await send('Page.navigate', { url: origin + '/#/desktop/tray' })
  await wait('等待首次尺寸握手', `window.trayTest && ${resizeArgs}.length > 0`)
  const commands = await evaluate('trayTest.calls.map(call => call.command)')
  assert.deepEqual(commands.slice(0, 6), [...Array(5).fill('plugin:event|listen'), 'start_tray_session'])
  const [{ contentHeight, generation: actualGeneration }] = await evaluate(resizeArgs)
  assert.equal(actualGeneration, generation)
  assert.equal(contentHeight, 352, '实测菜单高度应与原生窗口首次打开的高度一致')
  assert.equal(await evaluate(`getComputedStyle(${menu}).borderTopLeftRadius`), '18px')
  await resize(contentHeight)
  assert.equal(await evaluate(`${menu}.offsetWidth`), menuWidth)
  assert.equal(await evaluate(`${menu}.getBoundingClientRect().left`), inset)
  assert.equal(await evaluate(`${scroll}.scrollHeight <= ${scroll}.clientHeight + 1`), true)
  assert.equal(await evaluate(`getComputedStyle(${menu}).scrollbarGutter`), 'auto')
  assert.equal(await evaluate(`getComputedStyle(${scroll}).scrollbarGutter`), 'stable')
  assert.equal(await evaluate(`${menu}.dataset.material`), 'frosted')
  assert.equal(await evaluate(`${toggle}.disabled && ${previous}.disabled && ${next}.disabled && ${volume}.disabled`), true)
  assert.equal(await evaluate(`${query('.tray-track-title')}.textContent.trim()`), '暂无播放')
  assert.deepEqual(await evaluate('[...document.querySelectorAll(\'[role="menuitem"]\')].map(item => item.dataset.trayAction)'),
    ['main', 'mini', 'lyrics', 'media', 'settings', 'exit'])

  await evaluate("trayTest.emit('tray-opened', false)")
  await wait('展开后聚焦主播放器', `${active} === ${action('main')}`)
  assert.equal(await evaluate(`${action('mini')}.disabled`), true)
  await key('ArrowDown')
  assert.equal(await evaluate(`${active} === ${action('lyrics')}`), true)
  await key('End')
  assert.equal(await evaluate(`${active} === ${action('exit')}`), true)
  await key('ArrowDown')
  assert.equal(await evaluate(`${active} === ${action('main')}`), true)
  await key('ArrowUp')
  assert.equal(await evaluate(`${active} === ${action('exit')}`), true)
  await key('Escape')
  await wait('Escape 发送收起命令', `${dismissArgs}.length === 1`)
  assert.deepEqual(await evaluate(dismissArgs), [{ generation }])
  const background = `getComputedStyle(${menu}).backdropFilter`
  const glassOpacity = `parseFloat(getComputedStyle(${menu}).getPropertyValue('--tray-glass-opacity'))`
  const frostedPaint = await evaluate(background)
  const frostedFallbackOpacity = await evaluate(glassOpacity)
  assert.equal(await evaluate(`${menu}.hasAttribute('data-native-backdrop')`), false)
  await verifyWhiteDesktopCorners('毛玻璃')

  const track = {
    title: '今晚像是一场和现实无关的漫长梦境，直到清晨才醒来', artist: 'Sansssss 与另一位名字很长的歌手',
    cover: '/src/assets/miraiplayer.png', glow: 'rgba(134, 100, 240, .55)',
  }
  const snapshot = { track, playing: true, playable: true, volume: 43 }
  await evaluate(`trayTest.emit('tray-opened', true); trayTest.emit('player-snapshot', ${JSON.stringify(snapshot)})`)
  await wait('打开菜单后显示真实播放按钮状态', `${toggle}.getAttribute('aria-label') === '暂停播放' && !${toggle}.disabled`)
  assert.equal(await evaluate(`!${previous}.disabled && !${next}.disabled && !${volume}.disabled && ${volume}.valueAsNumber === 43`), true)
  const title = query('.tray-track-title')
  assert.equal(await evaluate(`${title}.textContent.trim()`), track.title)
  assert.equal(await evaluate(`${title}.scrollWidth > ${title}.clientWidth && getComputedStyle(${title}).textOverflow === 'ellipsis'`), true)
  await wait('等待封面加载', `${query('.tray-cover img')}.naturalWidth > 0`)
  await evaluate("trayTest.emit('tray-opened', {miniEnabled:false, nativeBackdrop:true})")
  const nativeBackdrop = `${menu}.dataset.nativeBackdrop === 'true'`
  await wait('可用原生雾化时压低磨砂底色浓度', `${nativeBackdrop} && ${glassOpacity} < ${frostedFallbackOpacity} && ${action('mini')}.disabled`)
  await evaluate("trayTest.emit('tray-opened', {miniEnabled:true, nativeBackdrop:true})")
  await wait('双材质截图使用同一菜单状态', `!${action('mini')}.disabled`)
  await screenshot('frosted')
  await verifyWhiteDesktopCorners('毛玻璃原生底色', 'frosted')
  await evaluate("trayTest.emit('settings-snapshot', {settings:{glassStyle:'liquid', motion:true, trayMini:true}})")
  await wait('菜单随偏好切换材质', `${menu}.dataset.material === 'liquid'`)
  assert.notEqual(await evaluate(background), frostedPaint)
  const liquidNativeOpacity = await evaluate(glassOpacity)
  await verifyLiquidHighlight()
  await screenshot('liquid')
  await verifyWhiteDesktopCorners('液态玻璃原生底色', 'liquid')
  await key('ArrowDown')
  assert.equal(await evaluate(`${active} === ${action('mini')}`), true)
  await evaluate("trayTest.emit('tray-backdrop-changed', false)")
  await wait('雾化不可用时恢复底色并保留键盘焦点', `!(${nativeBackdrop}) && ${glassOpacity} > ${liquidNativeOpacity} && ${active} === ${action('mini')}`)
  await verifyWhiteDesktopCorners('液态玻璃')

  await pointer(toggle, 'mousePressed')
  await pointer(toggle, 'mouseReleased')
  await wait('播放键在操作中禁用重复提交', `${toggle}.disabled && ${toggle}.getAttribute('aria-busy') === 'true' && ${actionArgs}.length === 1`)
  await pointer(toggle, 'mousePressed')
  await pointer(toggle, 'mouseReleased')
  assert.deepEqual(await evaluate(actionArgs), [{ action: 'toggle', generation }])
  await evaluate("trayTest.completeAction('播放暂不可用')")
  await wait('失败提示和焦点恢复', `document.body.innerText.split('播放暂不可用').length === 2 && ${active} === ${toggle}`)

  assert.equal(await evaluate(`(() => {
    const host = document.querySelector('.notification-host').getBoundingClientRect()
    const bounds = ${menu}.getBoundingClientRect()
    return host.left >= bounds.left && host.right <= bounds.right && host.top >= bounds.top && host.bottom <= bounds.bottom
  })()`), true, '失败提示应位于托盘菜单内')

  const loadingSnapshot = { ...snapshot, playing: false, audioLoading: true }
  await evaluate(`trayTest.emit('player-snapshot', ${JSON.stringify(loadingSnapshot)})`)
  await wait('播放按钮显示可取消的音频加载', `!!${loadingIcon} && !${toggle}.disabled &&
    ${toggle}.getAttribute('aria-busy') === 'true' && ${toggle}.getAttribute('aria-label').includes('取消')`)
  await key('Enter')
  await wait('可再次按键取消主窗的音频加载', `${actionArgs}.length === 2 && ${actionArgs}.at(-1).action === 'toggle'`)
  await evaluate(`trayTest.completeAction(); trayTest.emit('player-snapshot', ${JSON.stringify({ ...loadingSnapshot, audioLoading: false })})`)
  await wait('取消后恢复可播放按钮和焦点', `!${loadingIcon} && !${toggle}.disabled && ${active} === ${toggle} &&
    ${toggle}.getAttribute('aria-label') === '继续播放' && ${toggle}.getAttribute('aria-busy') !== 'true'`)

  await pointer(previous, 'mousePressed')
  await pointer(previous, 'mouseReleased')
  await wait('菜单内点击上一首', `${actionArgs}.at(-1)?.action === 'prev'`)
  await evaluate('trayTest.completeAction()')
  await wait('上一首完成后保留菜单焦点', `${active} === ${previous} && !${next}.disabled`)
  await key('Tab')
  assert.equal(await evaluate(`${active} === ${toggle}`), true)
  await key('Tab')
  assert.equal(await evaluate(`${active} === ${next}`), true)
  await key('Enter')
  await wait('菜单内按键下一首', `${actionArgs}.at(-1)?.action === 'next'`)
  await evaluate('trayTest.completeAction()')
  await wait('切歌完成后焦点恢复', `${active} === ${next} && !${volume}.disabled`)
  assert.deepEqual(await evaluate(actionArgs), [
    { action: 'toggle', generation }, { action: 'toggle', generation }, { action: 'prev', generation }, { action: 'next', generation },
  ])

  await key('Tab')
  assert.equal(await evaluate(`${active} === ${volume}`), true)
  await key('Tab', true)
  assert.equal(await evaluate(`${active} === ${next}`), true)
  await key('Tab')
  await key('ArrowUp')
  await wait('音量方向键保留输入焦点', `${active} === ${volume} && ${volume}.valueAsNumber > 43 && ${volumeArgs}.at(-1)?.volume === ${volume}.valueAsNumber`)
  const initialVolumeCalls = await evaluate(`${volumeArgs}.length`)
  await evaluate('trayTest.holdNextVolume()')
  await pointer(volume, 'mousePressed', 0.18)
  await wait('拖动音量发送首值', `${volumeArgs}.length > ${initialVolumeCalls}`)
  for (const fraction of [0.4, 0.65, 0.87]) await pointer(volume, 'mouseMoved', fraction)
  await pointer(volume, 'mouseReleased', 0.87)
  const finalVolume = await evaluate(`${volume}.valueAsNumber`)
  assert.ok(finalVolume >= 75, `音量滑块拖动结果偏低：${finalVolume}`)
  assert.equal(await evaluate(`${volume}.getAttribute('aria-valuetext')`), `${finalVolume}%`)
  assert.equal(await evaluate(`${volumeArgs}.length`), initialVolumeCalls + 1)
  await evaluate('trayTest.releaseVolume()')
  await wait('快速拖动最终值送达', `${volumeArgs}.at(-1)?.volume === ${finalVolume}`)
  assert.equal(await evaluate(`${volumeArgs}.length`), initialVolumeCalls + 2)
  assert.ok((await evaluate(volumeArgs)).every(args => args.generation === generation && args.volume >= 0 && args.volume <= 100))
  await evaluate(`trayTest.emit('player-snapshot', ${JSON.stringify(snapshot)})`)
  assert.equal(await evaluate(`${volume}.valueAsNumber`), finalVolume)
  await evaluate(`trayTest.emit('player-snapshot', ${JSON.stringify({ ...snapshot, volume: finalVolume })})`)
  await evaluate(`trayTest.emit('player-snapshot', ${JSON.stringify({ ...snapshot, playing: false, playable: false, volume: 67 })})`)
  await wait('暂停时同步音量、无可播曲目时禁用播放和切歌', `${volume}.valueAsNumber === 67 && !${volume}.disabled && ${toggle}.disabled && ${previous}.disabled && ${next}.disabled`)
  assert.equal(await evaluate(`${dismissArgs}.length`), 1)

  await resize(154)
  await evaluate("trayTest.emit('tray-closed'); trayTest.emit('tray-opened', true)")
  await wait('快速收起后立即重新打开', `${active} === ${action('main')}`)
  await key('End')
  assert.equal(await evaluate(`${active} === ${action('exit')} && ${scroll}.scrollTop > 0 && ${menu}.scrollTop === 0 &&
    ${action('exit')}.getBoundingClientRect().bottom <= ${scroll}.getBoundingClientRect().bottom + 1`), true)
  await key('Home')
  assert.equal(await evaluate(`${active} === ${action('main')}`), true)
  await evaluate(`(${scroll}).scrollTop = 0`)
  await verifyLiquidHighlight()
  await screenshot('liquid-short')

  await evaluate("trayTest.emit('settings-snapshot', {settings:{glassStyle:'liquid', motion:false, trayMini:true}}); trayTest.emit('tray-opened', true)")
  await evaluate(`trayTest.emit('player-snapshot', ${JSON.stringify(loadingSnapshot)})`)
  const staticMenu = `${menu}.dataset.trayMotion === 'off' && ${menu}.getAnimations().length === 0 &&
    !!${loadingIcon} && getComputedStyle(${loadingIcon}).animationName === 'none' && !${toggle}.disabled`
  await wait('关动效后静态显示可取消的等待状态', staticMenu)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await evaluate("trayTest.emit('settings-snapshot', {settings:{glassStyle:'liquid', motion:true, trayMini:true}}); trayTest.emit('tray-opened', true)")
  await wait('尊重系统减少动效', `matchMedia('(prefers-reduced-motion: reduce)').matches && ${staticMenu}`)

  const outside = { x: 5, y: 5, button: 'left', clickCount: 1 }
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...outside })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...outside })
  await wait('点击菜单外区域收起', `${dismissArgs}.length === 2`)
  await evaluate("trayTest.emit('settings-snapshot', {settings:{language:'en', glassStyle:'liquid', motion:true, trayMini:true}})")
  await wait('托盘语言随主窗快照更新', "document.documentElement.lang === 'en'")
  assert.deepEqual(await evaluate('trayTest.libraryReads'), [])
  assert.deepEqual(browserErrors, [])
  console.log('托盘 Chromium 回归通过（模拟 Tauri IPC）：双材质雾化与降级、白底四角、右侧高光连续、音频等待取消、切歌和音量、键盘、动效、失败与窄窗。')
} finally {
  if (browser?.pid && browser.exitCode === null) {
    await Promise.race([send('Browser.close', {}, null).catch(() => {}), delay(350)])
    await Promise.race([exited, delay(1200)])
    if (browser.exitCode === null) browser.kill()
  }
  await server?.close()
}
