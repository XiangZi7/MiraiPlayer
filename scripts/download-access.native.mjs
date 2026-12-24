import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isAbsolute, resolve } from 'node:path'
import { buildNativeFixture, createNativeFixture, exec, withNativeFixture } from './native-webview-fixture.mjs'

// node scripts/download-access.native.mjs 只运行本次构建的隔离应用、临时 WebView 与回环服务。
const fixture = await createNativeFixture('download-access')
const prefix = 'MiraiDownloadCheck:'
const seed = {
  cacheDirectory: resolve(fixture.root, 'cache'),
  downloadDirectory: resolve(fixture.root, 'downloads'),
}
await Promise.all(Object.values(seed).map(path => mkdir(path)))
const appData = (await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  '[Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)',
], { windowsHide: true, timeout: 8000 })).stdout.trim()
assert.ok(isAbsolute(appData))
assert.match(fixture.identifier, /^com\.admin\.miraiplayer\.qa\.download-access-[a-z0-9]+$/)
const configDir = resolve(appData, fixture.identifier)
await mkdir(configDir)
await writeFile(resolve(configDir, 'storage-v1.json'), JSON.stringify(seed), { flag: 'wx' })

// 只合并本次 WebView2 子进程的参数，保留播放器和本地测试已禁用的特性。
function browserArguments(previous = '') {
  const disabled = new Set([
    'msWebOOUI', 'msPdfOOUI', 'msSmartScreenProtection', 'HardwareMediaKeyHandling',
    'AutofillAiWalletPrivatePasses', 'AutofillAmbientAutofill',
  ])
  const rest = previous.replace(/(^|\s)--disable-features=(?:"([^"]*)"|'([^']*)'|(\S+))/g,
    (_, space, doubleQuoted, singleQuoted, bare) => {
      for (const value of (doubleQuoted ?? singleQuoted ?? bare).split(',')) {
        if (value.trim()) disabled.add(value.trim())
      }
      return space
    })
  return [rest.trim(), '--disable-features=' + [...disabled].join(',')].filter(Boolean).join(' ')
}

// 精确检查此次测试标识下的专用目标是否存在，不枚举凭据，也不读取凭据正文。
async function fixtureCredential(cleanup = false) {
  const target = fixture.identifier + '/downloads/' + createHash('sha256').update(origin + '/api/v1/downloads/').digest('hex')
  const command = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MiraiFixtureGrant {
    [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredReadW(string target, uint type, uint flags, out IntPtr value);
    [DllImport("advapi32")]
    static extern void CredFree(IntPtr value);
    [DllImport("advapi32", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool CredDeleteW(string target, uint type, uint flags);
    public static bool Exists(string target, bool cleanup) {
        IntPtr value;
        if (!CredReadW(target, 1, 0, out value)) {
            if (Marshal.GetLastWin32Error() == 1168) return false;
            throw new InvalidOperationException("Cannot check fixture credential");
        }
        CredFree(value);
        if (cleanup && !CredDeleteW(target, 1, 0))
            throw new InvalidOperationException("Cannot revoke leftover fixture credential");
        return true;
    }
}
'@
[MiraiFixtureGrant]::Exists($env:MIRAI_TEST_TARGET, $env:MIRAI_TEST_CLEANUP -eq '1')`
  const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 12_000,
    env: { ...process.env, MIRAI_TEST_TARGET: target, MIRAI_TEST_CLEANUP: cleanup ? '1' : '0' },
  })
  assert.match(stdout.trim(), /^(True|False)$/)
  return stdout.trim() === 'True'
}

// 两种凭据互相独立，下载令牌只交给原生端，模拟播放会话单独构造。
const passphrase = 'fixture-' + randomBytes(24).toString('hex')
const token = randomBytes(32).toString('base64url')
const playbackToken = 'P'.repeat(43)
const expiresAt = Math.floor(Date.now() / 1000) + 3600
const media = Buffer.alloc(4096)
media.write('fLaC')
// 授权成功时返回静音 PCM 容器，验证标签写入及实际文件大小。匿名样本保留原格式回退用例。
const silentWav = Buffer.alloc(4096)
Buffer.from('52494646f80f000057415645666d74201000000001000100401f0000803e00000200100064617461d40f0000', 'hex').copy(silentWav)
const requests = []
const licensedQualities = 'GET /api/v1/downloads/netease/tracks/789/qualities'
const anonymousAudio = 'GET /api/v1/downloads/netease/tracks/123/audio?quality=exhigh'
const deniedAudio = 'GET /api/v1/downloads/netease/tracks/456/audio?quality=exhigh'
const licensedAudio = 'GET /api/v1/downloads/netease/tracks/789/audio?quality=exhigh'
const stalledAudio = 'GET /api/v1/downloads/netease/tracks/504/audio?quality=exhigh'
const cancelledAudio = 'GET /api/v1/downloads/netease/tracks/408/audio?quality=exhigh'
const expectedRequests = [
  'POST /api/v1/downloads/unlock', 'GET /api/v1/downloads/status', 'GET /api/v1/downloads/status',
  licensedQualities, deniedAudio, 'GET /api/v1/downloads/status',
  stalledAudio, stalledAudio, stalledAudio, cancelledAudio,
  licensedAudio, licensedAudio, anonymousAudio, 'POST /api/v1/downloads/lock',
]
let granted = false
let serviceFailure

// 逐项核对授权、音质查询和下载路径，查询时若额外发起取源请求立即失败。
async function mockRequest(request, response) {
  const path = request.method + ' ' + request.url
  // 只记录已核对的固定路径，异常时不把包含未知参数的请求写入日志。
  assert.ok(path === expectedRequests[requests.length], '出现非预期请求或下载凭据进入了 URL')
  requests.push(path)
  const hasPlayback = [licensedQualities, deniedAudio, stalledAudio, cancelledAudio, licensedAudio].includes(path)
  assert.ok(request.headers['x-mirai-playback-token'] === (hasPlayback ? playbackToken : undefined),
    '网易云播放授权缺失、格式不正确或出现在无关请求中')
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json')
  assert.equal(request.headers['cache-control'], 'no-store')
  if (path === 'POST /api/v1/downloads/unlock') {
    assert.ok(!request.headers.authorization && !granted)
    const parts = []
    for await (const chunk of request) parts.push(chunk)
    const body = JSON.parse(Buffer.concat(parts))
    assert.ok(Object.keys(body).length === 1 && body.passphrase === passphrase)
    granted = true
    return response.end(JSON.stringify({ token, expiresAt }))
  }
  assert.ok(granted && request.headers.authorization === 'Bearer ' + token, '受保护路由需要本次测试签发的凭据')
  if (path === 'GET /api/v1/downloads/status') return response.end(JSON.stringify({ expiresAt }))
  if (path === 'POST /api/v1/downloads/lock') {
    granted = false
    response.statusCode = 204
    return response.end()
  }
  if (path === licensedQualities) {
    assert.equal(request.headers.accept, 'application/json')
    return response.end(JSON.stringify({ qualities: [
      { quality: 'standard', bitrateKbps: 128, sizeBytes: 2048 },
      { quality: 'exhigh', bitrateKbps: 320, sizeBytes: 8192, url: 'https://example.invalid/private' },
    ], playbackToken }))
  }
  if (path === deniedAudio) {
    response.statusCode = 409
    return response.end(JSON.stringify({ detail: {
      code: 'download_license_denied', platformCode: -120,
      message: 'private-fixture-data', url: 'https://example.invalid/private', playbackToken,
    } }))
  }
  if (path === stalledAudio) {
    response.statusCode = 504
    return response.end(JSON.stringify({ detail: { code: 'upstream_timeout', upstreamStatus: 408 } }))
  }
  if (path === cancelledAudio || (path === licensedAudio && requests.indexOf(path) === requests.length - 1)) {
    response.writeHead(path === cancelledAudio ? 408 : 504, { 'Content-Type': 'text/html' })
    return response.end('<html>private-fixture-data</html>')
  }
  if (path === licensedAudio) assert.ok(await fixtureCredential(), '下载授权未写入隔离凭据或被 409 清除')
  response.writeHead(200, {
    'Content-Type': hasPlayback ? 'audio/wav' : 'audio/flac', 'Content-Length': media.length,
    'X-Mirai-Playback-Status': hasPlayback ? 'full' : 'preview', 'X-Mirai-Quality': hasPlayback ? 'higher' : 'standard',
  })
  response.end(hasPlayback ? silentWav : media)
}

// 两个原生窗口执行同一页面，通过独立频道协调测试，状态事件必须来自实际 IPC。
async function runPage({ passphrase, prefix, seed, identifier, origin }) {
  const bridge = window.__TAURI_INTERNALS__
  const label = bridge?.metadata?.currentWindow?.label
  if (!['main', 'settings'].includes(label)) return
  const invoke = (command, args) => bridge.invoke(command, args)
  const channel = new BroadcastChannel(identifier)
  const status = value => invoke('plugin:window|set_title', { label: 'main', value: prefix + value })
  const input = { platform: 'netease', id: '123', quality: 'exhigh', title: 'fixture', artist: 'test', album: '' }
  const playback = { server: origin + '/api/v1', token: 'P'.repeat(43) }
  // 两个窗口都使用同一首歌和同一份测试登录，仅主窗口在设备解锁后可以查询。
  function qualities() {
    return invoke('download_catalog_qualities', { input: { platform: 'netease', id: '789', playback } })
  }
  // 使用原生 Channel 的回调和序号协议，验证重试通知与正常下载进度能在同一通道传递。
  function download(changes = {}, onProgress) {
    const args = { input: { ...input, ...changes }, taskId: 'isolated-download' }
    if (onProgress) {
      const id = bridge.transformCallback(packet => {
        if ('end' in packet) bridge.unregisterCallback(id)
        else onProgress(packet.message)
      })
      args.onProgress = '__CHANNEL__:' + id
    }
    return invoke('download_catalog_track', args)
  }
  const check = (condition, message) => { if (!condition) throw new Error(message) }
  // 验证命令确实被原生窗口或权限检查拒绝。
  async function denied(action) {
    try { await action() } catch { return }
    throw new Error('unexpected-access')
  }
  // 设置窗即使遇到异常也要走原生锁定命令。
  if (label === 'settings') {
    let failed = false
    const done = new Promise(resolve => {
      channel.onmessage = event => { if (event.data === 'finish') resolve() }
      setTimeout(resolve, 25_000)
    })
    try {
      check(await invoke('download_access_status') === false, 'settings-unexpected-grant')
      check(await invoke('unlock_downloads', { passphrase }) == null, 'leaked-unlock-response')
      check(await invoke('download_access_status') === true, 'settings-status')
      await denied(qualities)
      await denied(download)
      channel.postMessage('ready')
      await done
    } catch { failed = true }
    try {
      await invoke('lock_downloads')
      check(await invoke('download_access_status') === false, 'settings-still-enabled')
    } catch { failed = true }
    channel.postMessage(failed ? 'settings-error' : 'locked')
    return
  }

  const events = []
  const messages = []
  channel.onmessage = event => messages.push(event.data)
  // 等待两个窗口的异步消息，不以某个消息必然先到为前提。
  async function until(condition, phase) {
    const deadline = performance.now() + 30_000
    while (!condition()) {
      check(!messages.includes('settings-error'), 'settings-error')
      check(performance.now() < deadline, phase)
      await new Promise(resolve => setTimeout(resolve, 40))
    }
  }
  let phase = 'main'
  try {
    await invoke('plugin:event|listen', {
      event: 'download-access-changed', target: { kind: 'Any' },
      handler: bridge.transformCallback(event => events.push(event.payload)),
    })
    const info = await invoke('get_storage_info')
    check(info.downloadDirectory.toLowerCase() === seed.downloadDirectory.toLowerCase(), 'wrong-directory')
    check(await invoke('download_access_status') === false, 'unexpected-initial-grant')
    await denied(() => invoke('unlock_downloads', { passphrase: 'main-must-not-send' }))
    await denied(() => invoke('lock_downloads'))
    await denied(qualities)
    await denied(download)
    phase = 'settings-open'
    await invoke('open_settings_window')
    await until(() => messages.includes('ready') && events[0] === true, 'settings-unlock')
    let downloadError
    try {
      phase = 'quality-lookup'
      check(await invoke('download_access_status') === true, 'main-status')
      const available = await qualities()
      check(available?.qualities?.length === 2 && available.qualities[0].quality === 'standard' &&
        available.qualities[1].quality === 'exhigh' && available.qualities[1].bitrateKbps === 320 &&
        available.qualities[1].sizeBytes === 8192, 'wrong-quality-list')
      check(![playback.token, 'example.invalid'].some(value => JSON.stringify(available).includes(value)), 'leaked-quality-response')
      check((await invoke('list_downloads')).length === 0, 'quality-lookup-started-download')
      phase = 'playback'
      await denied(() => download({ playback: { ...playback, server: origin + '/other/api/v1' } }))
      let message = ''
      try {
        await download({ id: '456', playback })
      } catch (error) { message = String(error) }
      check(message.includes('下载权益') && message.includes('HTTP 409，网易云返回码 -120'), 'license-error')
      check(!['private-fixture-data', 'example.invalid', playback.token].some(value => message.includes(value)), 'leaked-error')
      check(await invoke('download_access_status') === true && events.length === 1, 'grant-lost')
      check((await invoke('list_downloads')).length === 0, 'failed-download-written')
      phase = 'retry-exhaustion'
      const exhausted = []
      let timeoutMessage = ''
      try {
        await download({ id: '504', playback }, event => exhausted.push(event))
      } catch (error) { timeoutMessage = String(error) }
      check(timeoutMessage.includes('HTTP 504，音源 HTTP 408') && timeoutMessage.includes('重试 2 次'), 'retry-count')
      check(exhausted.filter(event => event.retryAttempt).map(event => event.retryAttempt).join() === '1,2', 'retry-progress')
      phase = 'cancel-retry'
      let cancellation
      let cancelledMessage = ''
      try {
        await download({ id: '408', playback }, event => {
          if (event.retryAttempt === 1) cancellation = invoke('cancel_catalog_download', { taskId: 'isolated-download' })
        })
      } catch (error) { cancelledMessage = String(error) }
      check(await cancellation === true && cancelledMessage.includes('已取消'), 'retry-not-cancelled')
      check((await invoke('list_downloads')).length === 0, 'timeout-download-written')
      phase = 'retry-success'
      const progress = []
      const licensed = await download({ id: '789', playback, quality: available.qualities[1].quality, album: '测试专辑' }, event => progress.push(event))
      await until(() => progress.some(event => event.receivedBytes === 4096), 'no-body-progress')
      const retries = progress.filter(event => 'retryAttempt' in event)
      check(retries.length === 1 && retries[0].retryAttempt === 1 &&
        retries[0].receivedBytes === 0 && retries[0].totalBytes === null, 'wrong-retry-progress')
      check(licensed.id === '789' && licensed.bytes > 4096 && licensed.status === 'full' &&
        licensed.quality === 'higher' && licensed.album === '测试专辑', 'wrong-licensed-download')
      check(!JSON.stringify(licensed).includes(playback.token), 'leaked-playback')
      phase = 'download'
      const record = await download()
      check(record.bytes === 4096 && record.status === 'preview' && record.quality === 'standard', 'wrong-download')
    } catch (error) { downloadError = error }
    channel.postMessage('finish')
    await until(() => messages.includes('locked') && events[1] === false, 'settings-lock')
    if (downloadError) throw downloadError
    phase = 'locked'
    check(await invoke('download_access_status') === false, 'main-still-enabled')
    await denied(qualities)
    await denied(download)
    check((await invoke('list_downloads')).length === 2 && events.length === 2, 'records-or-events')
    await status('ok')
  } catch (error) {
    channel.postMessage('finish')
    await status('error:' + phase + ':' + (error instanceof Error ? error.message : 'ipc-rejected'))
  }
}

const service = createServer((request, response) => {
  mockRequest(request, response).catch(error => {
    serviceFailure ??= error
    response.writeHead(500).end()
  })
})
service.listen(0, '127.0.0.1')
await once(service, 'listening')
const origin = 'http://127.0.0.1:' + service.address().port
const previous = process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
try {
  const options = JSON.stringify({ prefix, passphrase, seed, identifier: fixture.identifier, origin }).replaceAll('<', '\\u003c')
  const page = '<!doctype html><meta charset="utf-8"><title>下载权限验证</title><script>(' + runPage + ')(' + options + ')</script>'
  await buildNativeFixture(fixture, page, ['core:window:allow-set-title'], { VITE_APP_BASE_API: origin })
  assert.equal(await fixtureCredential(), false, '已有同名测试凭据，拒绝覆盖')
  process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = browserArguments(previous)
  try {
    await withNativeFixture(fixture, prefix, wait => wait('ok', 65_000))
  } finally {
    // 只有本次服务签发过授权且测试异常中断时才会有残留，清理后仍报告失败。
    const leftover = await fixtureCredential(requests.includes('POST /api/v1/downloads/unlock'))
    if (serviceFailure) throw serviceFailure
    assert.equal(leftover, false, '原生锁定没有清除本次测试授权')
  }
  assert.equal(granted, false)
  assert.deepEqual(requests, expectedRequests)
  const recordsDir = resolve(seed.downloadDirectory, '.mirai-music-downloads-v1')
  const records = (await readdir(recordsDir)).filter(name => name.endsWith('.json'))
  assert.equal(records.length, 2)
  const published = (await readdir(seed.downloadDirectory)).find(name => name.endsWith('.wav'))
  assert.ok(published)
  const fileBytes = await readFile(resolve(seed.downloadDirectory, published))
  assert.ok(['TIT2', 'TPE1', 'TALB'].every(field => fileBytes.includes(field)))
  assert.ok(fileBytes.includes(silentWav.subarray(36)))
  for (const file of [resolve(configDir, 'storage-v1.json'), ...records.map(name => resolve(recordsDir, name))]) {
    const contents = await readFile(file, 'utf8')
    assert.ok(![token, playbackToken, passphrase, origin, 'private-fixture-data'].some(value => contents.includes(value)),
      '测试授权或私密响应被写入目录配置或下载记录')
  }
  console.log('Windows 原生下载测试通过。音质查询受窗口与设备授权约束，不自动下载。409 不自动重试，504 退避可取消，成功后按实际音质写入标签，进度与凭据隔离正常。')
} finally {
  if (previous === undefined) delete process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  else process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = previous
  service.close()
  service.closeAllConnections()
}
