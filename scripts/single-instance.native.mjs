import assert from 'node:assert/strict'
import { win32 } from 'node:path'
import { buildNativeFixture, createNativeFixture, exec, withNativeFixture } from './native-webview-fixture.mjs'

// 用同一个编译前标识分别构建两个模式，避免已运行的正式版参与验证。
const release = await createNativeFixture('instance-release')
const development = await createNativeFixture('instance-dev')
development.identifier = release.identifier
development.development = true
const prefix = 'MiraiInstanceTest:'
const page = String.raw`<!doctype html><meta charset="utf-8"><title>MiraiPlayer</title><script>
(() => {
  const bridge = window.__TAURI_INTERNALS__;
  const invoke = (command, args) => bridge.invoke(command, args);
  const show = value => invoke('plugin:window|set_title', { label: 'main', value: '${prefix}' + value });
  async function ready() {
    if (bridge.metadata.currentWindow.label !== 'main') return;
    const [identifier, configDir] = await Promise.all([
      invoke('plugin:app|identifier'),
      invoke('plugin:path|resolve_directory', { directory: 13 }), // BaseDirectory.AppConfig
    ]);
    await invoke('plugin:window|minimize', { label: 'main' });
    if (!await invoke('plugin:window|is_minimized', { label: 'main' })) throw new Error('Fixture did not minimize');
    await show('ready:' + JSON.stringify({ identifier, configDir }));
  }
  ready().catch(error => show('error:' + error));
})();
</script>`
const permissions = ['core:window:allow-set-title', 'core:window:allow-minimize', 'core:window:allow-is-minimized']
await buildNativeFixture(release, page, permissions)
await buildNativeFixture(development, page, permissions)

const signalWindows = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class MiraiInstanceWindow {
  private delegate bool Visit(IntPtr window, IntPtr context);
  [DllImport("user32.dll")] private static extern bool EnumWindows(Visit callback, IntPtr context);
  [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  private static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);

  public static IntPtr Find(uint process, string prefix) {
    var match = IntPtr.Zero;
    EnumWindows(delegate(IntPtr window, IntPtr context) {
      uint owner;
      GetWindowThreadProcessId(window, out owner);
      if (owner != process) return true;
      var title = new StringBuilder(1024);
      if (GetWindowText(window, title, title.Capacity) == 0 || !title.ToString().StartsWith(prefix)) return true;
      match = window;
      return false;
    }, IntPtr.Zero);
    return match;
  }
}
'@
$process = Get-Process -Id ([int]$env:MIRAI_TEST_INSTANCE_PID) -ErrorAction Stop
if ($process.Path -ne $env:MIRAI_TEST_INSTANCE_EXECUTABLE) { throw 'Test process identity mismatch' }
$window = [MiraiInstanceWindow]::Find([uint32]$process.Id, $env:MIRAI_TEST_INSTANCE_PREFIX)
if ($window -eq [IntPtr]::Zero) { throw 'Missing fixture window' }
$expectMinimized = $env:MIRAI_TEST_INSTANCE_STATE -eq 'minimized'
$deadline = [DateTime]::UtcNow.AddSeconds(12)
do {
  if ($process.HasExited) { throw 'Fixture unexpectedly exited' }
  $iconic = [MiraiInstanceWindow]::IsIconic($window)
  $visible = [MiraiInstanceWindow]::IsWindowVisible($window)
  if ($iconic -eq $expectMinimized -and ($expectMinimized -or $visible)) { exit 0 }
  Start-Sleep -Milliseconds 80
} while ([DateTime]::UtcNow -lt $deadline)
throw ('The fixture window did not enter state ' + $env:MIRAI_TEST_INSTANCE_STATE + '; minimized=' + $iconic + ', visible=' + $visible)
`

// 只读查询本次测试启动的窗口，恢复状态由第二次启动触发。
async function assertWindow(fixture, pid, state) {
  await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', signalWindows], {
    windowsHide: true, timeout: 16000,
    env: { ...process.env, MIRAI_TEST_INSTANCE_PID: String(pid), MIRAI_TEST_INSTANCE_PREFIX: prefix + 'ready:',
      MIRAI_TEST_INSTANCE_EXECUTABLE: fixture.executable, MIRAI_TEST_INSTANCE_STATE: state },
  }).catch(error => { throw new Error(error.stderr.trim() || error.message) })
}

// 会话内再次启动同类副本时，它必须把恢复请求交给已有窗口并正常退出。
async function startDuplicate(fixture) {
  await exec(fixture.executable, [], {
    windowsHide: true, timeout: 15000, env: { ...process.env, WEBVIEW2_USER_DATA_FOLDER: fixture.profile },
  })
}

await withNativeFixture(release, prefix, async (waitForRelease, releasePid) => {
  const releaseContext = JSON.parse(await waitForRelease('ready:'))
  assert.equal(releaseContext.identifier, release.identifier)
  assert.equal(win32.basename(releaseContext.configDir), release.identifier)
  await withNativeFixture(development, prefix, async (waitForDevelopment, developmentPid) => {
    const devContext = JSON.parse(await waitForDevelopment('ready:'))
    assert.equal(devContext.identifier, release.identifier + '.dev')
    assert.equal(win32.basename(devContext.configDir), devContext.identifier)
    assert.notEqual(releaseContext.configDir, devContext.configDir)
    await assertWindow(release, releasePid, 'minimized')
    await assertWindow(development, developmentPid, 'minimized')
    await startDuplicate(development)
    await assertWindow(development, developmentPid, 'restored')
    await assertWindow(release, releasePid, 'minimized')
    await startDuplicate(release)
    await assertWindow(release, releasePid, 'restored')
  })
})
console.log('Windows 开发版和正式版可同时运行，重复启动各自唤醒原窗口，应用配置目录隔离。')
