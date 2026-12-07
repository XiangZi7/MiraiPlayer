import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { build, createServer } from 'vite'

// 运行 node scripts/fullscreen-visualizer.browser.mjs，用独立浏览器验证真实音频输入和三个渲染器。
const fixturePath = '/__stage-visuals.html'
const fixture = `<!doctype html><meta charset="utf-8">
<style>#app{position:relative;width:960px;height:560px;background:#16191e}.stage-visualizer{position:absolute;inset:0}</style>
<div id="app"></div><script type="module">
  import { createApp, h, reactive } from 'vue'
  import FullscreenVisualizer from '/src/components/player/FullscreenVisualizer.vue'
  const context = new AudioContext()
  const source = context.createOscillator()
  const analyser = context.createAnalyser()
  const state = window.visualFixture = reactive({ effect: 'spectrum', active: true, moving: false, sound: true })
  const subscribers = new Set()
  const bins = new Uint8Array(analyser.frequencyBinCount)
  const sample = { levels: new Float32Array(32), context, source }
  const originalContext = HTMLCanvasElement.prototype.getContext
  source.connect(analyser)
  source.start()
  window.activateSound = () => context.resume()
  window.subscriberCount = () => subscribers.size
  window.disableWebGL = () => {
    HTMLCanvasElement.prototype.getContext = function (kind, options) {
      return kind === 'webgl2' ? null : originalContext.call(this, kind, options)
    }
  }
  window.gpuBrightness = {aurora: 0, butterchurn: 0}
  setInterval(() => {
    analyser.getByteFrequencyData(bins)
    for (let i = 0; i < sample.levels.length; i++) sample.levels[i] = bins[i] / 255
    for (const receiver of subscribers) receiver(state.sound ? sample : undefined)
    const canvas = document.querySelector('.stage-visualizer__advanced--ready canvas')
    const gl = canvas?.getContext('webgl2')
    if (gl && !gl.isContextLost()) {
      const data = new Uint8Array(64)
      const x = Math.floor(canvas.width * .53)
      for (let y = .34; y <= .66; y += .035) {
        gl.readPixels(x, Math.floor(canvas.height * y), 16, 1, gl.RGBA, gl.UNSIGNED_BYTE, data)
        for (let i = 0; i < data.length; i++) {
          if (i % 4 !== 3) window.gpuBrightness[state.effect] = Math.max(window.gpuBrightness[state.effect] || 0, data[i])
        }
      }
    }
  }, 34)
  function subscribe(listener) {
    subscribers.add(listener)
    return () => subscribers.delete(listener)
  }
  createApp(() => h(FullscreenVisualizer, {...state, foreground:true, color:[113,187,230], subscribe})).mount('#app')
</script>`

// 用真正的 Tauri WebView2 加载生产打包后的同一套渲染 fixture。
async function runNative() {
  const { createNativeFixture, buildNativeFixture, withNativeFixture } =
    await import('./native-webview-fixture.mjs')
  const native = await createNativeFixture('stage-visualizer')
  const entry = resolve(native.root, 'fixture.html')
  const prefix = 'MiraiStageVisualTest:'
  const nativeChecks = `
    const status = value => window.__TAURI_INTERNALS__.invoke('plugin:window|set_title', { label:'main', value:${JSON.stringify(prefix)}+value })
    async function waitState(check, label) {
      for (const deadline = performance.now() + 10000; !check(); ) {
        if (performance.now() > deadline) throw new Error(label)
        await new Promise(resolve => setTimeout(resolve, 60))
      }
    }
    async function verifyNative() {
      const renderer = () => document.querySelector('[data-stage-renderer]')?.dataset.stageRenderer
      await status('started')
      await activateSound()
      visualFixture.moving = true
      await waitState(() => renderer() === 'spectrum', 'canvas-spectrum')
      visualFixture.effect = 'aurora'
      await waitState(() => renderer() === 'aurora' && gpuBrightness.aurora > 0, 'three-aurora')
      visualFixture.effect = 'butterchurn'
      await waitState(() => renderer() === 'butterchurn' && gpuBrightness.butterchurn > 0, 'butterchurn-pixels')
      visualFixture.sound = false
      await waitState(() => renderer() === 'static' && document.querySelectorAll('canvas').length === 1, 'source-fallback')
      await status('passed')
    }
    if (window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label === 'main')
      verifyNative().catch(error => { void status('error:' + String(error)) })
  `
  await writeFile(
    entry,
    fixture.replace('</script>', `${nativeChecks}</script>`)
  )
  await build({
    configLoader: 'runner',
    publicDir: false,
    build: {
      outDir: native.assets,
      emptyOutDir: false,
      rolldownOptions: { input: entry },
    },
  })
  const page = await readFile(
    resolve(native.assets, relative(process.cwd(), entry)),
    'utf8'
  )
  await buildNativeFixture(native, page, ['core:window:allow-set-title'])
  const oldArguments = process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = [
    oldArguments,
    '--autoplay-policy=no-user-gesture-required',
  ]
    .filter(Boolean)
    .join(' ')
  try {
    await withNativeFixture(native, prefix, async wait => {
      assert.equal(await wait('passed', 45000), '')
      console.log(
        'Tauri WebView2 生产资源实测 Canvas 2D、Three.js、Butterchurn 和音源断开回退通过'
      )
    })
  } finally {
    if (oldArguments === undefined)
      delete process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
    else process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = oldArguments
  }
}

// 在浏览器中用软件 WebGL 验证绘制、快速切换和减少动态效果分支。
async function runBrowser() {
  const vite = await createServer({
    configLoader: 'runner',
    cacheDir: '.tmp/fullscreen-visualizer-vite',
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [
      {
        name: 'fullscreen-visualizer-fixture',
        // 将测试页面挂在临时 Vite 端口，和实际 SFC 使用同样的依赖解析。
        configureServer(server) {
          server.middlewares.use(fixturePath, (_request, response) => {
            void server.transformIndexHtml(fixturePath, fixture).then(
              html =>
                response
                  .writeHead(200, { 'Content-Type': 'text/html' })
                  .end(html),
              error => response.writeHead(500).end(String(error))
            )
          })
        },
      },
    ],
  })

  let browser
  let browserClosed
  let sessionId
  let sequence = 0
  let buffered = ''
  const callbacks = new Map()

  // 使用浏览器进程的调试管道，并为每项操作设定可失败的超时。
  function send(method, params = {}, target = sessionId) {
    return new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => {
        callbacks.delete(id)
        reject(new Error(method + ' 超时'))
      }, 15000).unref()
      callbacks.set(id, ({ error, result }) => {
        clearTimeout(timer)
        callbacks.delete(id)
        if (error) reject(new Error(error.message))
        else resolve(result)
      })
      browser.stdio[3].write(
        JSON.stringify({
          id,
          method,
          params,
          ...(target ? { sessionId: target } : {}),
        }) + '\0'
      )
    })
  }

  // 读取真实浏览器页面的绘制结果和 Vue 界面状态。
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

  // 给 Vite 转换、真实播放采样及 GPU 编译提供有限等待时间。
  async function waitFor(expression, reason) {
    for (const deadline = Date.now() + 18000; ;) {
      if (await evaluate(expression)) return
      assert.ok(Date.now() < deadline, reason)
      await delay(75)
    }
  }

  const rendered = `document.querySelector('[data-stage-renderer]')?.dataset.stageRenderer`

  try {
    await vite.listen()
    const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
    await mkdir(resolve('.tmp'), { recursive: true })
    const profile = await mkdtemp(resolve('.tmp/stage-visualizer-edge-'))
    browser = spawn(
      process.env.MIRAI_TEST_BROWSER ||
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      [
        '--headless=new',
        '--no-first-run',
        '--disable-background-networking',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        '--autoplay-policy=no-user-gesture-required',
        '--remote-debugging-pipe',
        `--user-data-dir=${profile}`,
        'about:blank',
      ],
      {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'],
      }
    )
    browserClosed = once(browser, 'close').catch(() => {})
    browser.stdio[4].setEncoding('utf8').on('data', chunk => {
      const messages = (buffered + chunk).split('\0')
      buffered = messages.pop()
      for (const message of messages) {
        const packet = JSON.parse(message)
        callbacks.get(packet.id)?.(packet)
      }
    })
    const { targetId } = await send(
      'Target.createTarget',
      { url: 'about:blank' },
      null
    )
    sessionId = (
      await send('Target.attachToTarget', { targetId, flatten: true }, null)
    ).sessionId
    await send('Page.navigate', { url: origin + fixturePath })
    await waitFor(
      `${rendered} === 'static' && !!window.activateSound`,
      '静态弧线未挂载'
    )
    const staticArc = await evaluate(
      "document.querySelector('canvas').toDataURL()"
    )
    await evaluate('activateSound()')
    await evaluate('visualFixture.moving = true')
    await waitFor(`${rendered} === 'spectrum'`, '真实频谱未启动')
    await waitFor(
      `document.querySelector('canvas').toDataURL() !== ${JSON.stringify(staticArc)}`,
      '真实音频未改变弧线像素'
    )

    await evaluate("visualFixture.effect = 'aurora'")
    await waitFor(
      `${rendered} === 'aurora' && gpuBrightness.aurora > 0`,
      'Three.js 未产生光带像素'
    )
    await evaluate("visualFixture.effect = 'butterchurn'")
    await waitFor(
      `${rendered} === 'butterchurn' && gpuBrightness.butterchurn > 0`,
      'Butterchurn 未产生专辑色画面'
    )

    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
    })
    await waitFor(
      `${rendered} === 'static' && subscriberCount() === 0 && document.querySelectorAll('canvas').length === 1`,
      '减少动态效果未释放 GPU 和音频采样'
    )
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
    })
    await waitFor(`${rendered} === 'butterchurn'`, '减少动态效果关闭后未恢复')
    await evaluate('visualFixture.sound = false')
    await waitFor(
      `${rendered} === 'static' && document.querySelectorAll('canvas').length === 1`,
      '音源撤销后仍有旧的 GPU 画面'
    )

    await evaluate(
      "disableWebGL(); visualFixture.effect = 'aurora'; visualFixture.sound = true"
    )
    await waitFor(
      `${rendered} === 'spectrum' && document.querySelectorAll('canvas').length === 1`,
      'GPU 不可用时未保持普通频谱'
    )
    await evaluate(
      "visualFixture.effect = 'butterchurn'; visualFixture.effect = 'spectrum'; visualFixture.active = false"
    )
    await waitFor(
      "subscriberCount() === 0 && document.querySelector('.stage-visualizer').style.display === 'none'",
      '快速切换和关闭后未停止采样'
    )
    console.log(
      '真实音频与 Canvas 2D、Three.js、Butterchurn、GPU 缺失回退及减少动态效果通过'
    )
  } finally {
    if (browser?.pid && browser.exitCode === null) {
      void send('Browser.close', {}, null).catch(() => {})
      await Promise.race([
        browserClosed,
        delay(3000, undefined, { ref: false }),
      ])
      if (browser.exitCode === null) browser.kill()
      await browserClosed
    }
    await vite.close()
  }
}

if (process.argv.includes('--native')) await runNative()
else await runBrowser()
