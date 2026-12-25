import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build, preview } from 'vite'

// node scripts/liquid-glass.browser.mjs 使用本项目的 Vite 和隔离的 Chromium 数据目录。
const configuredOrigin = process.env.MIRAI_LIQUID_GLASS_ORIGIN
let origin = configuredOrigin || 'http://127.0.0.1:1420'
const output = process.env.MIRAI_LIQUID_GLASS_SCREENSHOTS
const definitions = 'svg[data-liquid-optics-defs]'
const queueTrigger = '[data-bottom-queue-toggle]'
const stageTrigger = '.win-bottom [data-stage-toggle]'
const stageQueueTrigger = '.fs-top [data-fsq-toggle]'
const settingsTrigger = '[data-titlebar-settings]'
const appearance = 'aside [data-slide-value="appearance"]'
const localeTrigger = '.choice-trigger[aria-label^="界面语言"]'
const qualityTrigger = '.win-bottom button[aria-label*="播放音质"]'
const qualityMenu = '.choice-panel[aria-label*="播放音质"]:not([inert])'

await mkdir('.tmp', { recursive: true })
const profile = await mkdtemp(resolve('.tmp/liquid-glass-browser-'))

// 仅复用播放器地址。没有可用实例时在隔离目录构建，并用临时端口预览产物。
const onPlayer = await fetch(origin, { signal: AbortSignal.timeout(1600) }).then(async response =>
  response.ok && (await response.text()).includes('<title>MiraiPlayer</title>'), () => false)
assert.ok(onPlayer || !configuredOrigin, 'MIRAI_LIQUID_GLASS_ORIGIN 未指向 MiraiPlayer')
let server
if (!onPlayer) {
  const config = {
    configLoader: 'runner', logLevel: 'warn', cacheDir: resolve(profile, 'vite'),
    build: { outDir: resolve(profile, 'bundle'), emptyOutDir: false, reportCompressedSize: false },
  }
  await build(config)
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0 } })
  origin = `http://127.0.0.1:${server.httpServer.address().port}`
}
console.log(`液态玻璃回归地址 ${origin}`)
const browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
  '--headless=new', '--no-first-run', '--disable-background-networking', '--remote-debugging-pipe',
  '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
  '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] })
const closed = once(browser, 'close')
const pending = new Map()
let sessionId
let serial = 0
let remainder = ''
let browserLog = ''
browser.stderr.setEncoding('utf8').on('data', chunk => { browserLog = (browserLog + chunk).slice(-2000) })
browser.on('close', code => {
  for (const callback of pending.values()) callback({ error: { message: `Chromium 关闭 (${code})\n${browserLog}` } })
})
browser.stdio[4].setEncoding('utf8').on('data', chunk => {
  const packets = (remainder + chunk).split('\0')
  remainder = packets.pop()
  for (const packet of packets) {
    const value = JSON.parse(packet)
    pending.get(value.id)?.(value)
  }
})

// 通过独立调试管道驱动真实浏览器，超时保留操作名。
function send(method, params = {}) {
  const id = ++serial
  return new Promise((accept, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`${method} 超时`))
    }, 12_000).unref()
    pending.set(id, message => {
      clearTimeout(timer)
      pending.delete(id)
      if (message.error) reject(new Error(`${method} ${message.error.message}`))
      else accept(message.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0')
  })
}

// 查询真实页面状态，保留脚本异常与失败条件便于定位。
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

// 等待浏览器绘制或弹层状态达到条件，避开固定动画时长。
async function wait(label, expression) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const result = await evaluate(expression)
    if (result) return result
    await delay(50)
  }
  throw new Error(`${label} · ${await evaluate('location.href')}\n${await evaluate('document.body.innerText.slice(0, 1100)')}`)
}

// 把选择器转为浏览器内查询，保持断言的组件关系可读。
function select(selector) {
  return `document.querySelector(${JSON.stringify(selector)})`
}

// 按组件中心发送指针事件，滚动后仍需由真实命中测试确认目标。
async function click(expression) {
  const point = await wait(`点击 ${expression}`, `(() => {
    const node = ${expression}
    if (!node || node.disabled || !node.getClientRects().length) return null
    node.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    const {left, top, width, height} = node.getBoundingClientRect()
    const x = left + width / 2, y = top + height / 2
    return node.contains(document.elementFromPoint(x, y)) ? {x, y} : null
  })()`)
  for (const type of ['mousePressed', 'mouseReleased'])
    await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
}

// 以真实 Esc 事件关闭浮层，并供断言检查焦点恢复。
async function escape() {
  for (const type of ['keyDown', 'keyUp'])
    await send('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
}

// 同时显示天气和头像，核对窄窗的控件边界、菜单取景、锚点以及关闭后的焦点。
async function checkTitlebarAccessories(material) {
  const avatar = select('.account-avatar')
  const menu = select('.account-bubble')
  await wait('天气数值和附近地名都已就绪', `${select('.weather-pill .weather-place')}?.offsetWidth > 0`)
  await send('Emulation.setDeviceMetricsOverride', { width: 641, height: 540, mobile: false, deviceScaleFactor: 1 })
  await wait('窄窗保留温度并为窗口按钮留出空间', `(() => {
    const weather = ${select('.weather-pill')}.getBoundingClientRect()
    const controls = ${select('.titlebar-window-controls')}.getBoundingClientRect()
    return weather.height === 32 && ${select('.weather-pill .wx-temp')}.offsetWidth > 0 &&
      ${select('.chrome-search')}.getBoundingClientRect().right <= weather.left &&
      weather.right <= ${select(settingsTrigger)}.getBoundingClientRect().left && Math.abs(controls.right - innerWidth) < 1
  })()`)
  await click(avatar)
  await wait('账号菜单贴合头像并直接从窗口根层取景', `(() => {
    const panel = ${menu}
    if (!panel?.parentElement.hasAttribute('data-player') || getComputedStyle(panel).opacity !== '1') return false
    const box = panel.getBoundingClientRect()
    const anchor = ${avatar}.getBoundingClientRect()
    return box.top >= anchor.bottom && Math.abs(box.right - anchor.right) < 1 &&
      box.left >= 8 && box.bottom <= innerHeight && panel.scrollWidth <= panel.clientWidth
  })()`)
  const filter = await evaluate(`getComputedStyle(${menu}).backdropFilter`)
  assert.ok(filter.includes('blur(') && filter.includes('saturate(') === (material === 'liquid'))
  if (output) await screenshot('account-' + material)
  await escape()
  await wait('账号菜单关闭并归还头像焦点', `!${menu} && document.activeElement === ${avatar}`)
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 740, mobile: false, deviceScaleFactor: 1 })
}

// 允许玻璃表面自身或在它后方绘制的装饰层使用原生 SVG 取景。
function appliedLens(selector) {
  return `(() => {
    const element = ${select(selector)}
    if (!element?.hasAttribute('data-liquid-optics')) return null
    const filter = ['', '::before', '::after'].map(part => getComputedStyle(element, part || null).backdropFilter)
      .find(value => value.includes('url('))
    const id = filter?.match(/#([^"' )]+)/)?.[1]
    if (!id) return null
    const definition = document.getElementById(id)
    const warp = definition?.querySelector('feDisplacementMap')
    if (!definition?.closest(${JSON.stringify(definitions)}) || !warp) return null
    const image = definition.querySelector('feImage')
    return {
      id, scale: +warp.getAttribute('scale'), width: +image?.getAttribute('width'), height: +image?.getAttribute('height'),
      primitives: Array.from(definition.children, node => node.localName),
      axes: [warp.getAttribute('xChannelSelector'), warp.getAttribute('yChannelSelector')],
      colorSpace: definition.getAttribute('color-interpolation-filters'),
    }
  })()`
}

// 每块玻璃都在同一张贴图读取两个位移轴，SVG 内只保留取图与位移两步。
async function expectLens(selector) {
  const lens = await wait(`${selector} 应使用原生折射`, appliedLens(selector))
  assert.ok(lens.scale > 0, selector)
  assert.deepEqual(lens.primitives, ['feImage', 'feDisplacementMap'], selector)
  assert.deepEqual(lens.axes, ['R', 'G'], selector)
  assert.equal(lens.colorSpace, 'sRGB', selector)
  return lens.id
}

// 在浏览器中解码滤镜实际使用的贴图，检查原生像素而非 SVG 拉伸后的尺寸。
async function lensBitmap(id) {
  return await evaluate(`(async () => {
    const source = document.getElementById(${JSON.stringify(id)}).querySelector('feImage')
    const image = new Image()
    image.src = source.getAttribute('href')
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const context = canvas.getContext('2d')
    context.drawImage(image, Math.floor(width / 2), Math.floor(height / 2), 1, 1, 0, 0, 1, 1)
    const [red, green, , alpha] = context.getImageData(0, 0, 1, 1).data
    return { width, height, center: [red, green, alpha] }
  })()`)
}

// 使用浏览器截取实拍，可选保存供双材质人工对照。
async function screenshot(name, clip) {
  const { data } = await send('Page.captureScreenshot', { fromSurface: true, ...(clip && { clip }) })
  if (output) {
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, `${name}.png`), Buffer.from(data, 'base64'))
  }
  return data
}

// 加载对应页面的样式，再用透明宿主检查材质包裹层和两个顶部圆角。
async function verifyWindowCorners(path, pageSelector) {
  await evaluate(`location.hash = ${JSON.stringify(path)}`)
  await wait(`${path} 页面已加载`, `!!${select(pageSelector)}`)
  await evaluate(`(() => {
    document.documentElement.dataset.windowFrame = 'windows10'
    const frame = document.querySelector('.native-player')
    frame.classList.add('win10-frame')
    frame.style.padding = '24px'
  })()`)
  try {
    await send('Emulation.setDefaultBackgroundColorOverride', { color: { r: 0, g: 0, b: 0, a: 0 } })
    const windowRoot = select('.native-player.win10-frame .liquid-win > .win')
    assert.equal(await evaluate(`getComputedStyle(${windowRoot}.parentElement).boxShadow`), 'none', `${path} 卡片阴影应留在页面内`)
    await expectLens('.win-chrome')
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
    const clip = await evaluate(`(() => {
      const {left, top, width} = ${windowRoot}.getBoundingClientRect()
      return {x: left - 2, y: top - 2, width: width + 4, height: 16, scale: 1}
    })()`)
    const data = await screenshot(`${path.slice(1)}-liquid-corners`, clip)
    const pixels = await evaluate(`(async () => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + ${JSON.stringify(data)}
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      const alpha = (x, y) => context.getImageData(x, y, 1, 1).data[3]
      return {
        corners: [2, 3, canvas.width - 4, canvas.width - 3].map(x => alpha(x, 2)),
        interior: alpha(16, 2),
      }
    })()`)
    assert.ok(pixels.corners.every(alpha => alpha <= 20), `${path} 圆角外侧仅有软阴影 ${JSON.stringify(pixels)}`)
    assert.equal(pixels.interior, 255, `${path} 顶部内侧应保持实绘`)
  } finally {
    await send('Emulation.setDefaultBackgroundColorOverride')
    await evaluate(`(() => {
      delete document.documentElement.dataset.windowFrame
      const frame = document.querySelector('.native-player')
      frame.classList.remove('win10-frame')
      frame.style.removeProperty('padding')
    })()`)
  }
}

// 只置零位移强度作对照，固定取景和表面外观，最后扩大画框核对贴图预算。
async function verifyPixels() {
  await evaluate(`(() => {
    const root = document.querySelector('[data-player]')
    const background = document.createElement('div')
    background.id = 'liquid-optics-pattern'
    background.style.cssText = 'position:absolute;z-index:105;top:120px;left:120px;width:440px;height:144px;' +
      'background:linear-gradient(to bottom,#101826 52px,#94e6ff 52px 72px,#182036 72px);pointer-events:none'
    const lens = document.createElement('div')
    lens.className = 'win-chrome'
    lens.id = 'liquid-optics-pixel-probe'
    lens.style.cssText = 'position:absolute;z-index:106;top:160px;left:160px;width:360px;height:64px;' +
      'background:transparent;border:0;border-radius:16px;padding:0;pointer-events:none'
    root.append(background, lens)
  })()`)
  const probe = select('#liquid-optics-pixel-probe')
  const id = await expectLens('#liquid-optics-pixel-probe')
  const clip = await evaluate(`(() => {
    const {left: x, top: y, width, height} = ${probe}.getBoundingClientRect()
    return {x, y, width, height, scale: 1}
  })()`)
  assert.deepEqual(await lensBitmap(id), { width: 180, height: 32, center: [128, 128, 255] })
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const warped = await screenshot('refraction', clip)
  await evaluate(`document.getElementById(${JSON.stringify(id)}).querySelector('feDisplacementMap').setAttribute('scale', '0')`)
  await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
  const neutral = await screenshot('neutral-displacement', clip)
  const delta = await evaluate(`(async () => {
    const canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    const read = async data => {
      const image = new Image()
      image.src = 'data:image/png;base64,' + data
      await image.decode()
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      context.drawImage(image, 0, 0)
      return context.getImageData(0, 0, canvas.width, canvas.height)
    }
    const [a, b] = await Promise.all([read(${JSON.stringify(warped)}), read(${JSON.stringify(neutral)})])
    const mean = (top, bottom) => {
      let difference = 0, count = 0
      for (let y = top; y < bottom; y++) {
        for (let x = 60; x < a.width - 60; x++) {
          const index = (y * a.width + x) * 4
          for (let channel = 0; channel < 3; channel++) {
            difference += Math.abs(a.data[index + channel] - b.data[index + channel])
            count++
          }
        }
      }
      return difference / count
    }
    return {rim: mean(4, 12), center: mean(27, 37)}
  })()`)
  assert.ok(delta.rim > 6 && delta.rim > delta.center * 3, `轮廓应改变真实像素，主体保持稳定 ${JSON.stringify(delta)}`)

  await evaluate(`Object.assign(${probe}.style, { left: '20px', top: '20px', width: '630px', height: '460px' }); null`)
  const resized = await wait('调整尺寸后重新生成滤镜', `(() => {
    const lens = ${appliedLens('#liquid-optics-pixel-probe')}
    return lens?.width === 630 && lens.height === 460 ? lens.id : null
  })()`)
  const bitmap = await lensBitmap(resized)
  assert.ok(bitmap.width > 0 && bitmap.height > 0, JSON.stringify(bitmap))
  assert.ok(bitmap.width * bitmap.height <= 65_536, JSON.stringify(bitmap))
  assert.ok(bitmap.width <= 315 && bitmap.height <= 230, JSON.stringify(bitmap))
  await evaluate(`${probe}.remove(); ${select('#liquid-optics-pattern')}.remove()`)
  await wait('移除表面后销毁滤镜', `!document.getElementById(${JSON.stringify(resized)})`)
  return delta
}

try {
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
  await send('Page.enable')
  await send('Page.bringToFront')
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 740, mobile: false, deviceScaleFactor: 1 })
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
    const track = {
      title: '折射测试曲目', artist: '测试歌手', album: '测试专辑', dur: 45,
      cover: '/images/music-placeholder.svg',
      catalog: { platform: 'netease', id: '510201', sourceUrl: 'https://music.163.com/song?id=510201' },
    }
    localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
      version: 1, settings: { glassStyle: 'frosted', weather: true, autoUpdate: false, motion: true },
      current: { key: 'netease:510201', time: 0 }, catalogTracks: [track], queue: ['netease:510201'],
    }))
    const queryPermission = navigator.permissions.query.bind(navigator.permissions)
    navigator.permissions.query = request => request.name === 'geolocation'
      ? Promise.resolve(Object.assign(new EventTarget(), { state: 'granted' }))
      : queryPermission(request)
    navigator.geolocation.getCurrentPosition = accept => queueMicrotask(() => accept({
      timestamp: Date.now(), coords: { latitude: 31.2, longitude: 121.5 },
    }))
    const load = window.fetch.bind(window)
    window.fetch = (input, options) => String(input).startsWith('https://api.open-meteo.com/v1/forecast?')
      ? Promise.resolve(Response.json({
        current_units: { temperature_2m: '°C', time: 'unixtime' },
        current: { temperature_2m: 22, weather_code: 0, is_day: 1, time: Math.floor(Date.now() / 1000) },
      }))
      : load(input, options)
  }` })
  await send('Page.navigate', { url: `${origin}/#/library` })
  await wait('播放器毛玻璃可见', `!!${select('.glass-win .win-bottom')}`)
  await checkTitlebarAccessories('frosted')
  await click(select(qualityTrigger))
  await wait('毛玻璃音质菜单展开', `!!${select(qualityMenu)}`)
  assert.match(await evaluate(`getComputedStyle(${select(qualityMenu)}).backdropFilter`), /^blur\([\d.]+px\)$/)
  await escape()
  await wait('关闭毛玻璃音质菜单', `!${select(qualityMenu)} && document.activeElement === ${select(qualityTrigger)}`)
  await click(select(queueTrigger))
  await wait('毛玻璃队列打开并完成进场', `${select('.glass-win .main-queue')} && getComputedStyle(${select('.main-queue')}).opacity === '1'`)
  assert.equal(await evaluate(`!!${select(definitions)}`), false)
  assert.match(await evaluate(`getComputedStyle(${select('.main-queue')}).backdropFilter`), /blur\(/)
  await screenshot('queue-frosted')
  await escape()
  await wait('毛玻璃队列关闭并回到入口', `!${select('.main-queue')} && document.activeElement === ${select(queueTrigger)}`)

  await click(select(settingsTrigger))
  await click(select(appearance))
  await click(select('[data-slide-value="liquid"]'))
  await expectLens('.settings-chrome')
  await click(select('[data-slide-value="frosted"]'))
  await wait('独立设置窗切回毛玻璃并清理位移图', `!!${select('.glass-win .settings-chrome')} && !${select(definitions)}`)
  await click(select('[data-slide-value="liquid"]'))
  await expectLens('.settings-chrome')
  await click(select(localeTrigger))
  const localeMenu = '.choice-panel[aria-label="界面语言"]'
  const localeLens = await expectLens(`${localeMenu}:not([inert])`)
  await escape()
  await wait('关闭选择菜单释放滤镜并归还界面语言的键盘焦点', `
    ${select(localeMenu)}?.inert && !${select(`${localeMenu}[data-liquid-optics]`)} &&
    !document.getElementById(${JSON.stringify(localeLens)}) &&
    document.activeElement === ${select(localeTrigger)}`)
  await screenshot('settings-liquid')
  await click(`[...document.querySelectorAll('footer.panel-actions button')].find(button => button.textContent.trim() === '保存设置')`)

  await expectLens('.win-chrome')
  await expectLens('.win-bottom')
  await expectLens('.weather-pill')
  await checkTitlebarAccessories('liquid')
  await click(select(qualityTrigger))
  const qualityLens = await expectLens(qualityMenu)
  assert.equal(await evaluate(`${select(qualityMenu)}.parentElement.hasAttribute('data-player')`), true)
  await escape()
  await wait('关闭液态音质菜单释放滤镜', `!${select(qualityMenu)} &&
    !document.getElementById(${JSON.stringify(qualityLens)}) && document.activeElement === ${select(qualityTrigger)}`)
  await click(select(queueTrigger))
  const queue = await expectLens('.main-queue')
  await wait('液态玻璃队列完成进场', `getComputedStyle(${select('.main-queue')}).opacity === '1'`)
  assert.equal(await evaluate(`${select('.main-queue')}.parentElement.hasAttribute('data-player')`), true)
  await screenshot('queue-liquid')
  await escape()
  await wait('关闭液态队列释放滤镜并恢复焦点', `!document.getElementById(${JSON.stringify(queue)}) && document.activeElement === ${select(queueTrigger)}`)

  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await send('Emulation.setDeviceMetricsOverride', { width: 780, height: 520, mobile: false, deviceScaleFactor: 1 })
  const mainSurfaces = ['.win-chrome', '.win-bottom', '.weather-pill']
  const mainLenses = []
  for (const surface of mainSurfaces) mainLenses.push(await expectLens(surface))
  await click(select(stageTrigger))
  await expectLens('.fs-dock')
  await expectLens('.fs-weather')
  await wait('全屏时暂停被覆盖的主窗口折射', `
    ${JSON.stringify(mainSurfaces)}.every(selector => !document.querySelector(selector + '[data-liquid-optics]')) &&
    ${JSON.stringify(mainLenses)}.every(id => !document.getElementById(id))`)
  assert.ok(await evaluate(`${select('.fs-queue')}.inert && !${select('.fs-queue[data-liquid-optics]')}`))
  await click(select(stageQueueTrigger))
  const stageQueue = await expectLens('.fs-queue:not([inert])')
  const reduced = await evaluate(`getComputedStyle(${select('.fs-queue')}).transitionDuration`)
  assert.match(reduced, /^0s(?:, 0s)*$/)
  await screenshot('stage-queue-liquid')
  await escape()
  await wait('全屏队列关闭时释放滤镜并归还焦点', `${select('.fs-queue')}.inert &&
    !${select('.fs-queue[data-liquid-optics]')} && !document.getElementById(${JSON.stringify(stageQueue)}) &&
    document.activeElement === ${select(stageQueueTrigger)}`)
  await escape()
  await wait('退出全屏舞台', `!${select('[data-player].fs-open')}`)
  for (const surface of mainSurfaces) await expectLens(surface)

  const delta = await verifyPixels()
  await click(select(queueTrigger))
  await expectLens('.main-queue')
  await send('Emulation.setEmulatedMedia', { features: [
    { name: 'prefers-reduced-motion', value: 'reduce' },
    { name: 'prefers-reduced-transparency', value: 'reduce' },
  ] })
  await wait('减少透明度设置退回 CSS，保留打开的队列和焦点', `!${select(definitions)} &&
    ${select('.main-queue')}?.contains(document.activeElement) &&
    getComputedStyle(${select('.main-queue')}).backdropFilter.includes('blur(')`)
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await expectLens('.main-queue')
  await escape()
  await wait('关闭队列后检查页面圆角', `!${select('.main-queue')}`)
  await verifyWindowCorners('/search', '[data-search-toolbar]')
  await verifyWindowCorners('/connect', '.platform-grid .platform-card')
  console.log(`液态玻璃浏览器回归通过，实际轮廓平均像素变化 ${delta.rim.toFixed(2)}，表面中心 ${delta.center.toFixed(2)}`)
} finally {
  try {
    if (browser.exitCode === null) {
      sessionId = undefined
      await Promise.race([send('Browser.close').catch(() => {}), delay(2500)])
      if (await Promise.race([closed.then(() => true), delay(2500, false)]) === false) browser.kill()
    }
    await closed
  } finally {
    await server?.close()
  }
}
