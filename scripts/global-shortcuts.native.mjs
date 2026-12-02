import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { createServer } from 'node:http'
import { resolve } from 'node:path'

// Windows 原生验证使用独立应用标识、WebView 配置和本机测试页面。
const configured = Promise.withResolvers()
const invoked = Promise.withResolvers()
const observed = { pages: 0, mainLoaded: false, lastStep: '' }
const fixturePage = `<!doctype html><meta charset="utf-8"><title>MiraiPlayer 快捷键验证</title>
<script>
const ipc = window.__TAURI_INTERNALS__;
const report = (stage, data) => fetch('/result', { method: 'POST', body: JSON.stringify({ stage, data }) });
async function run() {
  await report('loaded', ipc?.metadata?.currentWindow?.label ?? 'unknown');
  if (ipc?.metadata?.currentWindow?.label !== 'main') return;
  await new Promise(resolve => setTimeout(resolve, 900));
  if (!await ipc.invoke('global_shortcuts_supported')) throw new Error('宿主未开放全局快捷键');
  await report('supported');
  await ipc.invoke('plugin:event|listen', { event: 'player-action', target: { kind: 'Any' }, handler: ipc.transformCallback(event => {
    void report('action', event.payload);
  }) });
  await report('listening');
  let key;
  for (const candidate of [12, 11, 10, 9]) {
    try {
      await ipc.invoke('configure_global_shortcuts', { config: {
        enabled: true, toggle: 'Ctrl+Alt+Shift+F' + candidate, previous: '', next: '', show: '',
      } });
      key = candidate;
      break;
    } catch {}
  }
  if (!key) throw new Error('系统未注册测试用组合键');
  await ipc.invoke('plugin:window|minimize', { label: 'main' });
  await report('configured', key);
}
run().catch(error => report('error', String(error)));
</script>`
const server = createServer(async (request, response) => {
  if (request.method === 'POST' && request.url === '/result') {
    const chunks = []
    for await (const bytes of request) chunks.push(bytes)
    const { stage, data } = JSON.parse(Buffer.concat(chunks).toString())
    if (stage === 'loaded' && data === 'main') observed.mainLoaded = true
    observed.lastStep = stage
    if (stage === 'configured') configured.resolve(data)
    if (stage === 'action') invoked.resolve(data)
    if (stage === 'error') configured.reject(new Error(data))
    response.writeHead(204).end()
    return
  }
  observed.pages++
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(fixturePage)
})

// 等待真实原生事件时保留明确超时，失败后只清理自身进程与监听服务。
function deadline(promise, description) {
  const signal = AbortSignal.timeout(18_000)
  const timeout = new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error(`${description}超时`)), { once: true }))
  return Promise.race([promise, timeout])
}

// 使用 Windows 发出已由测试应用成功注册的组合键，保留真实系统快捷键分发链。
async function pressRegisteredShortcut(key) {
  assert.ok([12, 11, 10, 9].includes(key))
  const script = `Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class MiraiShortcutTestInput {
    [DllImport("user32.dll")] public static extern void keybd_event(byte code, byte scan, uint flags, UIntPtr data);
}
'@
$keys = @(0x11, 0x12, 0x10, ${0x6f + key})
foreach ($key in $keys) { [MiraiShortcutTestInput]::keybd_event($key, 0, 0, [UIntPtr]::Zero) }
[Array]::Reverse($keys)
foreach ($key in $keys) { [MiraiShortcutTestInput]::keybd_event($key, 0, 2, [UIntPtr]::Zero) }
`
  const input = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, stdio: 'inherit',
  })
  const [code] = await once(input, 'close')
  assert.equal(code, 0, 'Windows 按键调用失败')
}

let player
let closed
let stderr = ''
try {
  assert.equal(process.platform, 'win32', '该原生回归需要 Windows')
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const buildConfig = { identifier: 'com.admin.miraiplayer.global-shortcuts-smoke', build: { devUrl: `http://127.0.0.1:${server.address().port}` } }
  const target = resolve(process.env.MIRAI_NATIVE_TEST_TARGET || '.tmp/native-playback-cache-test')
  const build = spawn('cargo', ['build', '--locked', '--offline', '--manifest-path', 'src-tauri/Cargo.toml', '--target-dir', target, '--bin', 'miraiplayer'], {
    env: { ...process.env, TAURI_CONFIG: JSON.stringify(buildConfig), CARGO_PROFILE_DEV_DEBUG: '0' },
    windowsHide: true, stdio: 'inherit',
  })
  const [buildCode] = await once(build, 'close')
  assert.equal(buildCode, 0, '原生回归构建失败')
  await mkdir('.tmp', { recursive: true })
  const profile = await mkdtemp(resolve('.tmp/global-shortcuts-webview-'))
  player = spawn(resolve(target, 'debug/miraiplayer.exe'), [], {
    env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: profile }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
  })
  closed = once(player, 'close')
  player.stderr.setEncoding('utf8').on('data', data => { stderr += data })
  const exited = closed.then(([code]) => { throw new Error(`测试播放器提前退出 ${code}\n${stderr}`) })
  const key = await deadline(Promise.race([configured.promise, exited]), '注册系统快捷键')
  await pressRegisteredShortcut(key)
  assert.deepEqual(await deadline(Promise.race([invoked.promise, exited]), '接收后台播放操作'), { type: 'toggle' })
  console.log('Windows 全局快捷键验证通过，最小化的主窗口通过原生监听收到播放 / 暂停操作。')
} catch (error) {
  throw new Error(`${error.message}\n${JSON.stringify(observed)}\n${stderr}`, { cause: error })
} finally {
  if (player) {
    player.kill()
    await closed
  }
  server.closeAllConnections()
  await new Promise(done => server.close(done))
}
