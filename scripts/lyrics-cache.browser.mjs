import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import ts from 'typescript'

// 运行 node scripts/lyrics-cache.browser.mjs。真实浏览器存储配合模拟的公开歌词接口。
const source = await readFile(new URL('../src/services/player/catalog-lyrics.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
})
const server = createServer((request, response) => {
  if (request.url?.startsWith('/catalog-lyrics.js')) {
    response.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(outputText)
  } else {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>歌词缓存回归</title>')
  }
})
await mkdir(resolve('.tmp'), { recursive: true })
const profile = await mkdtemp(resolve('.tmp/lyrics-cache-edge-'))
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = `http://127.0.0.1:${server.address().port}`

// 用同一独立资料目录运行两次浏览器，关闭上一进程后再验证歌词确实落盘。
async function runBrowser(check) {
  const browser = spawn(process.env.MIRAI_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--no-first-run', '--disable-background-networking', '--disable-gpu',
    '--disable-features=SpareRendererForSitePerProcess,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',
    '--remote-debugging-pipe', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const closed = once(browser, 'close').catch(() => {})
  const commands = new Map()
  let nextId = 0
  let sessionId
  let buffered = ''
  let failure
  browser.once('error', error => { failure = error })
  browser.stdio[3].on('error', error => { failure = error })
  browser.stdio[4].setEncoding('utf8').on('data', chunk => {
    const lines = (buffered + chunk).split('\0')
    buffered = lines.pop()
    for (const line of lines) {
      const packet = JSON.parse(line)
      commands.get(packet.id)?.(packet)
    }
  })

  // 通过调试管道执行浏览器命令并限制等待时长。
  function send(method, params = {}, target = sessionId) {
    if (failure) return Promise.reject(failure)
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        commands.delete(id)
        reject(new Error(`${method} 超时`))
      }, 30_000).unref()
      commands.set(id, ({ error, result }) => {
        clearTimeout(timer)
        commands.delete(id)
        if (error) reject(new Error(error.message))
        else resolve(result)
      })
      browser.stdio[3].write(JSON.stringify({ id, method, params, ...(target ? { sessionId: target } : {}) }) + '\0')
    })
  }

  try {
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' })
    sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId
    await send('Page.navigate', { url: origin })
    for (const deadline = Date.now() + 10_000; ; ) {
      const { result } = await send('Runtime.evaluate', { expression: 'location.origin' })
      if (result.value === origin) break
      assert.ok(Date.now() < deadline, '测试页面未加载')
      await delay(25)
    }
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${check.toString()})()`, awaitPromise: true, returnByValue: true,
    })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  } finally {
    if (browser.pid && browser.exitCode === null) {
      void send('Browser.close', {}, null).catch(() => {})
      await Promise.race([closed, delay(3000, undefined, { ref: false })])
      if (browser.exitCode === null) browser.kill()
      await closed
    }
  }
}

try {
  const seeded = await runBrowser(async () => {
    const { loadCachedCatalogLyrics } = await import('/catalog-lyrics.js')
    const signals = new AbortController()
    return loadCachedCatalogLyrics('https://music-source.test/api/v1', 'netease:1', signals.signal, async () => ({
      lrc: '[00:01.00]原文', translatedLrc: '[00:01.00]译文',
      yrc: '[1000,700](1000,700,0)原文', ytlrc: '[1000,700](1000,700,0)译文',
      romanizedLrc: '[00:01.00]romanized line', yrlrc: '[00:01.00]aligned romanization',
    }))
  })
  assert.deepEqual(seeded, [{ t: 1, o: '原文', tr: '译文', romanized: 'aligned romanization',
    words: [{ start: 1, duration: 0.7, text: '原文' }], trWords: [{ start: 1, duration: 0.7, text: '译文' }] }])

  // 重启后验证命中、来源隔离、过期刷新、错误后重试与迟到请求取消。
  const verified = await runBrowser(async () => {
    const { loadCachedCatalogLyrics } = await import('/catalog-lyrics.js')
    const base = 'https://music-source.test/api/v1'
    const signal = new AbortController().signal
    const lyrics = text => ({ lrc: `[00:01.00]${text}`, translatedLrc: '' })
    const load = (trackKey, text, url = base) => loadCachedCatalogLyrics(url, trackKey, signal, async () => lyrics(text))
    const offline = async () => { throw new Error('模拟断网') }
    const restored = await loadCachedCatalogLyrics(`${base}/`, 'netease:1', signal, offline)
    const otherPlatform = await load('kuwo:1', '酷我')
    const otherSource = await load('netease:1', '其他服务器', 'https://another-source.test/api/v1')
    const otherPath = await load('netease:1', '同域不同目录', 'https://music-source.test/alternate/api/v1')
    // 用旧客户端的存储形状验证离线仍可用，在线补齐后重播只读缓存。
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('mirai_music_lyrics', 1)
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const db = request.result
        const transaction = db.transaction('lyrics', 'readwrite')
        transaction.objectStore('lyrics').put({ key: JSON.stringify([base, 'netease:900']), lyrics: lyrics('旧缓存'), savedAt: Date.now() })
        transaction.oncomplete = () => { db.close(); resolve() }
        transaction.onerror = () => { db.close(); reject(transaction.error) }
      }
    })
    const legacyOffline = await loadCachedCatalogLyrics(base, 'netease:900', signal, offline)
    const upgraded = await loadCachedCatalogLyrics(base, 'netease:900', signal, async () => ({
      ...lyrics('旧缓存'), yrlrc: '[1000,500](1000,500,0)romanized',
    }))
    const upgradedOffline = await loadCachedCatalogLyrics(base, 'netease:900', signal, offline)
    const empty = await loadCachedCatalogLyrics(base, 'netease:2', signal, async () => lyrics(''))
    const recovered = await load('netease:2', '空歌词恢复')
    const failed = await loadCachedCatalogLyrics(base, 'netease:3', signal, offline).catch(error => error.message)
    const retried = await load('netease:3', '失败后重试')

    const abort = new AbortController()
    const requested = Promise.withResolvers()
    const late = Promise.withResolvers()
    const queued = loadCachedCatalogLyrics(base, 'netease:4', abort.signal, () => {
      requested.resolve()
      return late.promise
    }).catch(error => error.name)
    await requested.promise
    abort.abort()
    late.resolve(lyrics('迟到响应'))
    const aborted = await queued
    const afterAbort = await load('netease:4', '最新响应')

    const now = Date.now
    let expiry
    try {
      Date.now = () => now() + 31 * 24 * 60 * 60 * 1000
      expiry = await load('netease:1', '过期后更新')
    } finally {
      Date.now = now
    }

    const { loadCachedCatalogLyrics: loadWithoutStorage } = await import('/catalog-lyrics.js?storage-disabled')
    const indexedDBDescriptor = Object.getOwnPropertyDescriptor(window, 'indexedDB')
    let unsupported
    try {
      Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined })
      unsupported = await loadWithoutStorage(base, 'netease:5', signal, async () => lyrics('存储不可用仍可读歌词'))
    } finally {
      if (indexedDBDescriptor) Object.defineProperty(window, 'indexedDB', indexedDBDescriptor)
      else Reflect.deleteProperty(window, 'indexedDB')
    }

    // 给计数和字节上限分别施压，并核对最近保存的有效歌词仍然命中。
    const loadOffline = trackKey => loadCachedCatalogLyrics(base, trackKey, signal, offline)
    for (let index = 0; index < 501; index++) {
      await load(`netease:${1000 + index}`, `第 ${index + 1} 首`)
    }
    const countEvicted = await loadOffline('netease:1000').catch(error => error.message)
    const recent = await loadOffline('netease:1500')
    const largeText = '文'.repeat(85_000)
    for (let index = 0; index < 51; index++) await load(`netease:${2000 + index}`, largeText)
    const bytesEvicted = await loadOffline('netease:2000').catch(error => error.message)
    const largeRecent = await loadOffline('netease:2050')
    await load('netease:3000', largeText + largeText)
    const oversize = await loadOffline('netease:3000').catch(error => error.message)

    return {
      restored, otherPlatform: otherPlatform[0].o, otherSource: otherSource[0].o, otherPath: otherPath[0].o,
      legacyOffline, upgraded, upgradedOffline,
      empty, recovered: recovered[0].o, failed, retried: retried[0].o, aborted, afterAbort: afterAbort[0].o,
      expiry: expiry[0].o, unsupported: unsupported[0].o, countEvicted, recent: recent[0].o,
      bytesEvicted, largeRecent: largeRecent[0].o.length, oversize,
    }
  })
  assert.deepEqual(verified, {
    restored: seeded, otherPlatform: '酷我', otherSource: '其他服务器', otherPath: '同域不同目录',
    legacyOffline: [{ t: 1, o: '旧缓存', tr: '' }],
    upgraded: [{ t: 1, o: '旧缓存', tr: '', romanized: 'romanized', romanizedWords: [{ start: 1, duration: 0.5, text: 'romanized' }] }],
    upgradedOffline: [{ t: 1, o: '旧缓存', tr: '', romanized: 'romanized', romanizedWords: [{ start: 1, duration: 0.5, text: 'romanized' }] }],
    empty: [], recovered: '空歌词恢复', failed: '模拟断网', retried: '失败后重试', aborted: 'AbortError',
    afterAbort: '最新响应', expiry: '过期后更新', unsupported: '存储不可用仍可读歌词',
    countEvicted: '模拟断网', recent: '第 501 首', bytesEvicted: '模拟断网', largeRecent: 85_000, oversize: '模拟断网',
  })
  console.log('歌词缓存通过真实 Chromium 重启、来源隔离、容量、过期更新、空态、失败及取消验证。')
} finally {
  await new Promise(resolve => server.close(resolve))
}
