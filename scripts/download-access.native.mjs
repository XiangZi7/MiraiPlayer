import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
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

// 只在测试进程中生成伪口令与伪令牌。测试页面不会嵌入或收到令牌。
const passphrase = 'fixture-' + randomBytes(24).toString('hex')
const token = randomBytes(32).toString('base64url')
const expiresAt = Math.floor(Date.now() / 1000) + 3600
const media = Buffer.alloc(4096)
media.write('fLaC')
const requests = []
let granted = false
let serviceFailure

// 仅允许预期的授权与下载路径，匿名音频请求或泄露凭据的请求立即使测试失败。
async function mockRequest(request, response) {
  const path = request.method + ' ' + request.url
  requests.push(path)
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
  assert.equal(path, 'GET /api/v1/downloads/netease/tracks/123/audio?quality=exhigh')
  assert.ok(await fixtureCredential(), '下载授权未写入隔离凭据')
  response.writeHead(200, {
    'Content-Type': 'audio/flac', 'Content-Length': media.length,
    'X-Mirai-Playback-Status': 'preview', 'X-Mirai-Quality': 'standard',
  })
  response.end(media)
}

// 两个原生窗口执行同一页面，通过独立频道协调测试，状态事件必须来自实际 IPC。
async function runPage({ passphrase, prefix, seed, identifier }) {
  const bridge = window.__TAURI_INTERNALS__
  const label = bridge?.metadata?.currentWindow?.label
  if (!['main', 'settings'].includes(label)) return
  const invoke = (command, args) => bridge.invoke(command, args)
  const channel = new BroadcastChannel(identifier)
  const status = value => invoke('plugin:window|set_title', { label: 'main', value: prefix + value })
  const input = { platform: 'netease', id: '123', quality: 'exhigh', title: 'fixture', artist: 'test', album: '' }
  const download = () => invoke('download_catalog_track', { input, taskId: 'isolated-download' })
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
    await denied(download)
    phase = 'settings-open'
    await invoke('open_settings_window')
    await until(() => messages.includes('ready') && events[0] === true, 'settings-unlock')
    let downloadError
    try {
      phase = 'download'
      check(await invoke('download_access_status') === true, 'main-status')
      const record = await download()
      check(record.bytes === 4096 && record.status === 'preview' && record.quality === 'standard', 'wrong-download')
    } catch (error) { downloadError = error }
    channel.postMessage('finish')
    await until(() => messages.includes('locked') && events[1] === false, 'settings-lock')
    if (downloadError) throw downloadError
    phase = 'locked'
    check(await invoke('download_access_status') === false, 'main-still-enabled')
    await denied(download)
    check((await invoke('list_downloads')).length === 1 && events.length === 2, 'records-or-events')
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
  const options = JSON.stringify({ prefix, passphrase, seed, identifier: fixture.identifier }).replaceAll('<', '\\u003c')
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
  assert.deepEqual(requests, [
    'POST /api/v1/downloads/unlock', 'GET /api/v1/downloads/status', 'GET /api/v1/downloads/status',
    'GET /api/v1/downloads/netease/tracks/123/audio?quality=exhigh', 'POST /api/v1/downloads/lock',
  ])
  assert.ok(!(await readFile(resolve(configDir, 'storage-v1.json'), 'utf8')).includes(token))
  console.log('Windows 原生下载权限通过。设置窗解锁和锁定，主窗授权下载，跨窗事件、试听标记与独立凭据清除均正确。')
} finally {
  if (previous === undefined) delete process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
  else process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = previous
  service.close()
  service.closeAllConnections()
}
