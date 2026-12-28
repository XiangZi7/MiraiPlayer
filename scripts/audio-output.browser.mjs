import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'

// 真实 Chromium 播放 WAV 和运行 Web Audio，系统设备与物理路由 API 由测试替身提供。
const ids = ['610201', '610202']
const tracks = ids.map((id, index) => ({
  title: `输出验证 ${index + 1}`, artist: '测试歌手', album: '测试专辑', cover: '/images/music-placeholder.svg', dur: 30,
  catalog: { platform: 'netease', id, sourceUrl: `https://music.163.com/song?id=${id}` },
}))
const preference = { version: 1,
  settings: { output: 'device-speakers', eqEnabled: true, weather: false, autoUpdate: false, motion: false, glassStyle: 'frosted' },
  current: { key: `netease:${ids[0]}`, time: 0 }, catalogTracks: tracks, queue: ids.map(id => `netease:${id}`),
}
const callbacks = new Map()
const failures = []
let browser
let server
let session
let serial = 0

// 以 8kHz PCM 生成足够测试路由变化的媒体，调用实际媒体解码器。
function wavBytes() {
  const rate = 8_000
  const wav = Buffer.alloc(44 + rate * 30 * 2)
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
  wav.writeUInt32LE(wav.length - 44, 40)
  for (let i = 0; i < (wav.length - 44) / 2; i++)
    wav.writeInt16LE(Math.round(1800 * Math.sin(i * Math.PI * 2 * 440 / rate)), 44 + i * 2)
  return wav.toString('base64')
}
const audioBytes = wavBytes()

// 通过当前测试进程独占的 DevTools 管道发送浏览器命令。
function send(method, params = {}) {
  const id = ++serial
  return new Promise((resolveCommand, reject) => {
    const timeout = setTimeout(() => { callbacks.delete(id); reject(new Error(`${method} 超时`)) }, 12_000)
    callbacks.set(id, packet => {
      clearTimeout(timeout)
      callbacks.delete(id)
      if (packet.error) reject(new Error(packet.error.message))
      else resolveCommand(packet.result)
    })
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId: session }) + '\0')
  })
}

// 第一首代理音源可以经 EQ 播放，第二首只能经无 CORS 直链恢复原声。
async function respond({ requestId, request }) {
  const path = new URL(request.url).pathname
  const proxy = path.endsWith(`/tracks/${ids[0]}/audio`)
  const direct = path === '/direct-second.wav'
  const id = ids.find(id => path.endsWith(`/tracks/${id}/playback`))
  const data = id ? { status: 'full', url: 'https://output-fixture.example.test/direct-second.wav', bitrateKbps: 128, quality: 'standard' }
    : path === '/api/v1/platforms' ? ['netease', 'kugou', 'kuwo'] : null
  const responseHeaders = [{ name: 'Content-Type', value: proxy || direct ? 'audio/wav' : 'application/json' }]
  if (!direct) responseHeaders.push({ name: 'Access-Control-Allow-Origin', value: '*' })
  await send('Fetch.fulfillRequest', { requestId, responseCode: proxy || direct || data ? 200 : 404, responseHeaders,
    body: proxy || direct ? audioBytes : Buffer.from(JSON.stringify(data ?? { detail: 'Not Found' })).toString('base64'),
  })
}

// 调用实际页面状态并保留错误详情，便于重跑时定位失败。
async function evaluate(expression) {
  const output = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (output.exceptionDetails) throw new Error(output.exceptionDetails.exception?.description || output.exceptionDetails.text)
  return output.result.value
}

// 等待媒体、界面或设备切换，页面重载销毁旧执行上下文时在新页面重试断言。
async function wait(label, expression) {
  for (let attempt = 0; attempt < 180; attempt++) {
    try {
      if (await evaluate(expression)) return
    } catch (error) {
      if (!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) throw error
    }
    await delay(60)
  }
  throw new Error(`${label} · ${await evaluate('location.href')}\n${await evaluate('document.body.innerText.slice(0, 1300)')}\n${failures.join('\n')}`)
}

// 通过实际鼠标测试元素可见、定位在同一玻璃根层且未被其他面板遮挡。
async function click(expression, button = 'left') {
  const point = await evaluate(`(async () => {
    const el = ${expression}; if (!el) return null;
    el.scrollIntoView({block:'nearest', behavior:'instant'});
    await new Promise(requestAnimationFrame);
    const r = el.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2;
    return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  })()`)
  assert.ok(point, expression)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button, clickCount: 1, ...point })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button, clickCount: 1, ...point })
}

// 用键盘打开和关闭实际弹层，核对取消后是否即时恢复焦点。
async function press(key, windowsVirtualKeyCode, modifiers = 0) {
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode, modifiers })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode })
}

const output = scope => `document.querySelector(${JSON.stringify(`${scope} button[aria-label^="歌曲输出设备"]`)})`
const volume = "document.querySelector('.win-bottom [data-volbtn]')"
const settingsOutput = output('main')
const menuItem = name => `[...document.querySelectorAll('[data-choice]')].find(button => !button.closest('[inert]') && button.textContent.trim() === ${JSON.stringify(name)})`
const activeMenu = `document.querySelector('.choice-panel[aria-label="歌曲输出设备"]:not([inert])')`
const play = `document.querySelector('.win-bottom [data-play]')`
const next = `document.querySelector('.win-bottom [data-next]')`
const audio = `document.querySelector('audio[src]')`
const footer = name => `[...document.querySelectorAll('footer.panel-actions button')].find(button => button.textContent.trim() === ${JSON.stringify(name)})`
const button = name => `[...document.querySelectorAll('button')].find(button => button.textContent.trim() === ${JSON.stringify(name)})`

try {
  let origin = process.env.MIRAI_AUDIO_OUTPUT_ORIGIN || 'http://127.0.0.1:1420'
  if (!process.env.MIRAI_AUDIO_OUTPUT_ORIGIN &&
    !(await fetch(origin + '/@vite/client', { signal: AbortSignal.timeout(1400) }).then(result => result.ok, () => false))) {
    server = await createServer({ configLoader: 'runner', cacheDir: '.tmp/audio-output-vite-cache', server: { port: 0, hmr: false } })
    await server.listen(0)
    origin = `http://127.0.0.1:${server.httpServer.address().port}`
  }
  await mkdir('.tmp', { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/audio-output-browser-'))
  browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--remote-debugging-pipe',
    '--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
    '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const closed = once(browser, 'close')
  let remainder = ''
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const packets = (remainder + chunk).split('\0')
    remainder = packets.pop()
    for (const packet of packets.map(JSON.parse)) {
      callbacks.get(packet.id)?.(packet)
      if (packet.method === 'Fetch.requestPaused') void respond(packet.params).catch(error => failures.push(String(error)))
      if (packet.method === 'Runtime.exceptionThrown') failures.push(packet.params.exceptionDetails.exception?.description || packet.params.exceptionDetails.text)
    }
  })
  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    session = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Page.bringToFront')
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 840, mobile: false, deviceScaleFactor: 1 })
    await send('Fetch.enable', { patterns: [{ urlPattern: '*/api/v1/*' }, { urlPattern: '*output-fixture.example.test/*' }] })
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `if (location.origin === ${JSON.stringify(origin)}) {
      if (!sessionStorage.getItem('output-fixture-loaded')) {
        sessionStorage.setItem('output-fixture-loaded', '1');
        localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify(${JSON.stringify(preference)}));
      }
      window.outputFixture = { graph: null, routes: [], devices: [
        {kind:'audiooutput', deviceId:'default', label:'系统别名'},
        {kind:'audioinput', deviceId:'microphone', label:'测试麦克风'},
        {kind:'audiooutput', deviceId:'device-speakers', label:'Chromium 测试音箱'},
        {kind:'audiooutput', deviceId:'device-headphones', label:'Chromium 测试耳机'},
        {kind:'audiooutput', deviceId:'device-denied', label:'Chromium 受限输出'},
      ] };
      const sinks = new WeakMap();
      for (const target of [HTMLMediaElement.prototype, AudioContext.prototype]) {
        const kind = target === AudioContext.prototype ? 'eq' : 'element';
        Object.defineProperty(target, 'sinkId', { get() { return sinks.get(this) || ''; }, configurable: true });
        Object.defineProperty(target, 'setSinkId', { configurable: true, value: async function(id) {
          window.outputFixture.routes.push([kind, id]);
          if (window.outputFixture.hold?.id === id) await window.outputFixture.hold.promise;
          if (id === 'device-denied' && kind === 'eq') throw new DOMException('测试拒绝', 'NotAllowedError');
          sinks.set(this, id);
        } });
      }
      if (sessionStorage.getItem('output-fixture-unsupported'))
        Object.defineProperty(AudioContext.prototype, 'setSinkId', {value: undefined, configurable:true});
      Object.defineProperty(navigator.mediaDevices, 'enumerateDevices', { value: async () => window.outputFixture.devices });
      Object.defineProperty(navigator.mediaDevices, 'selectAudioOutput', { value: async () => {
        if (!window.outputFixture.authorized) throw new DOMException('测试取消', 'AbortError');
        return window.outputFixture.authorized;
      } });
      const createSource = AudioContext.prototype.createMediaElementSource;
      AudioContext.prototype.createMediaElementSource = function(element) {
        window.outputFixture.graph = this;
        return createSource.call(this, element);
      };
    }` })
    await send('Page.navigate', { url: `${origin}/#/` })
    await wait('旧版输出值不会自动恢复，真实设备可选', `${volume}?.ariaDescription?.includes('系统默认') && !${volume}.disabled`)
    assert.ok(await evaluate(`!${output('.win-bottom')} && ${volume}.getAttribute('aria-haspopup') === 'menu'`))
    await evaluate(`${volume}.focus(); null`)
    await press('F10', 121, 8)
    await wait('键盘打开时焦点移到当前项', `${activeMenu}?.contains(document.activeElement)`)
    await press('Escape', 27)
    await wait('Escape 收起弹层并恢复焦点', `!${activeMenu} && document.activeElement === ${volume}`)
    await click(volume, 'right')
    await wait('输出菜单显示宿主返回的设备', `!!${menuItem('Chromium 测试耳机')}`)
    assert.equal(await evaluate(`${activeMenu}.parentElement.matches('[data-player]') && !${activeMenu}.innerText.includes('麦克风') && !${activeMenu}.innerText.includes('系统别名')`), true)
    const frosted = await evaluate(`getComputedStyle(${activeMenu}).backdropFilter`)
    assert.match(frosted, /blur/)
    await click(menuItem('Chromium 测试耳机'))
    await wait('音量键提示已确认的输出', `${volume}.ariaDescription?.includes('测试耳机')`)
    await click(play)
    await wait('Web Audio 开启前也已切到指定耳机，真实解码时钟继续', `${audio}?.currentTime > 0 && ${audio}.sinkId === 'device-headphones' && window.outputFixture.graph?.sinkId === 'device-headphones'`)
    await click(volume, 'right')
    await click(menuItem('Chromium 受限输出'))
    await wait('EQ 路由拒绝时双管线恢复原选择', `window.outputFixture.routes.some(([kind,id]) => kind === 'eq' && id === 'device-denied') && ${volume}.ariaDescription?.includes('测试耳机') && ${volume}.getAttribute('aria-busy') !== 'true' && ${audio}.sinkId === 'device-headphones' && !${audio}.paused`)

    const stage = `document.querySelector('.win-bottom [data-stage-toggle]')`
    const stageExit = `document.querySelector('[data-fs] [data-stage-toggle]')`
    const stageOutput = output('[data-fs]')
    await click(stage)
    await wait('全屏底栏沿用当前输出，保留音量键', `${stageExit}?.getBoundingClientRect().width > 0 &&
      !${stageOutput} && !${activeMenu} && document.querySelector('.fs-dock [data-volbtn]') &&
      ${audio}.sinkId === 'device-headphones' && window.outputFixture.graph?.sinkId === 'device-headphones'`)
    const fullVolume = "document.querySelector('.fs-dock [data-volbtn]')"
    const fullQuality = "document.querySelector('.fs-dock .bar-quality button')"
    await click(fullVolume, 'right')
    await wait('全屏右键音量键也可选设备，设备菜单在进度条上方', `${activeMenu}?.contains(document.activeElement) && ${activeMenu}.getBoundingClientRect().bottom <= document.querySelector('.fs-dock [data-seek]').getBoundingClientRect().top`)
    await press('Escape', 27)
    await wait('只收起设备菜单并返回音量键', `!${activeMenu} && document.activeElement === ${fullVolume}`)
    await click(fullQuality)
    await wait('全屏音质菜单聚焦', `${fullQuality}.ariaExpanded === 'true' && document.activeElement.matches('[data-choice]')`)
    await press('Escape', 27)
    await wait('全屏音质菜单恢复焦点', `document.activeElement === ${fullQuality}`)
    await click(stageExit)
    await wait('离开全屏后保留已选设备，右侧面板不再重复显示输出入口', `!document.querySelector('[data-player].fs-open') &&
      ${volume}?.ariaDescription?.includes('测试耳机') && !${output('.win-body > .right')}`)

    await click(next)
    await wait('原声直链更换媒体后保持已选输出', `${audio}?.src.includes('direct-second.wav') && ${audio}.currentTime > 0 && !${audio}.crossOrigin && ${audio}.sinkId === 'device-headphones'`)
    await evaluate(`window.outputFixture.devices = window.outputFixture.devices.filter(device => device.deviceId !== 'device-headphones'); navigator.mediaDevices.dispatchEvent(new Event('devicechange'))`)
    await wait('拔出活动设备后播放继续且回到默认', `${volume}.ariaDescription?.includes('系统默认') && ${audio}.sinkId === '' && !${audio}.paused`)
    await evaluate(`(() => { const hold = { id: 'device-speakers' }; hold.promise = new Promise(resolve => hold.release = resolve); window.outputFixture.hold = hold })()`)
    await click(volume, 'right')
    await click(menuItem('Chromium 测试音箱'))
    await wait('较早输出请求仍在等待', `${volume}.getAttribute('aria-busy') === 'true' && window.outputFixture.routes.some(([kind,id]) => kind === 'element' && id === 'device-speakers')`)
    await click(volume, 'right')
    await click(menuItem('系统默认'))
    await evaluate(`window.outputFixture.hold.release(); null`)
    await wait('快速重复选择保留最后一次用户意图', `${volume}.getAttribute('aria-busy') !== 'true' && ${volume}.ariaDescription?.includes('系统默认') && ${audio}.sinkId === ''`)

    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('进入设置页', `!!${button('音质')}`)
    await click(button('音质'))
    await wait('设置选择器显示当前输出', `${settingsOutput}?.ariaLabel.includes('系统默认') && !${settingsOutput}.disabled`)
    await click(settingsOutput)
    await click(menuItem('Chromium 测试音箱'))
    assert.equal(await evaluate(`${settingsOutput}.ariaLabel.includes('测试音箱')`), true)
    await click(footer('取消'))
    await wait('取消不应用设置草稿', `${volume}?.ariaDescription?.includes('系统默认')`)

    await send('Page.navigate', { url: `${origin}/#/settings` })
    await wait('再次打开设置', `!!${button('音质')}`)
    await click(button('音质'))
    await wait('再次进入输出区域', `${settingsOutput} && !${settingsOutput}.disabled`)
    await click(settingsOutput)
    await click(menuItem('Chromium 测试音箱'))
    await click(button('外观'))
    await wait('进入液态玻璃设置', `!!document.querySelector('[data-slide-value="liquid"]')`)
    await click(`document.querySelector('[data-slide-value="liquid"]')`)
    await click(footer('保存设置'))
    await wait('保存后路由到所选输出', `${volume}?.ariaDescription?.includes('测试音箱')`)
    assert.equal(await evaluate(`JSON.parse(localStorage.getItem('miraiMusic.preferences.v1')).settings.output`), undefined)
    await click(volume, 'right')
    await wait('液态玻璃的菜单仍可用', `!!${menuItem('授权音频设备…')}`)
    assert.equal(await evaluate(`(() => {
      const material = getComputedStyle(${activeMenu}).backdropFilter
      const filterId = material.match(/#([^"' )]+)/)?.[1]
      return /blur.*saturate/.test(material) ||
        !!(filterId && document.getElementById(filterId)?.querySelector('feDisplacementMap'))
    })()`), true)
    await click(menuItem('授权音频设备…'))
    await wait('取消系统授权不会改动已确认的选择', `${volume}.ariaDescription?.includes('测试音箱') && ${volume}.getAttribute('aria-busy') !== 'true'`)
    await evaluate(`window.outputFixture.authorized = {kind:'audiooutput', deviceId:'device-authorized', label:'新授权的设备'}; null`)
    await click(volume, 'right')
    await click(menuItem('授权音频设备…'))
    await wait('系统授权返回的设备可立即路由', `${volume}.ariaDescription?.includes('新授权的设备') && document.querySelector('audio').sinkId === 'device-authorized'`)

    await evaluate(`sessionStorage.setItem('output-fixture-unsupported','1')`)
    await send('Page.reload')
    await wait('缺少 Web Audio 路由 API 时保留系统默认', `${volume} && !${volume}.hasAttribute('aria-haspopup') && !${volume}.disabled && !${output('.win-bottom')}`)
    assert.deepEqual(failures, [])
    console.log('音频输出 Chromium 验证通过：真实音频与 EQ、设备 API 替身、原声回退、权限、断开、重复选择、设置、全屏、双材质与重启。')
  } finally {
    browser.kill()
    await closed
  }
} finally {
  await server?.close()
}
