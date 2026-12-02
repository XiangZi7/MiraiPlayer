import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { buildNativeFixture, createNativeFixture, exec, withNativeFixture } from './native-webview-fixture.mjs'

// 离线夹具独立注册一个空闲组合键，只观察自身最小化窗口收到的播放事件。
const fixture = await createNativeFixture('global-shortcuts')
const page = `<!doctype html><meta charset="utf-8"><title>MiraiPlayer 快捷键验证</title>
<script>
(() => {
  const bridge = window.__TAURI_INTERNALS__;
  const invoke = (command, args) => bridge.invoke(command, args);
  const status = value => invoke('plugin:window|set_title', { label: 'main', value: 'MiraiShortcutTest:' + value });
  async function run() {
    if (bridge?.metadata?.currentWindow?.label !== 'main') return;
    if (!await invoke('global_shortcuts_supported')) throw new Error('unsupported');
    await invoke('plugin:event|listen', { event: 'player-action', target: { kind: 'Any' }, handler: bridge.transformCallback(event => {
      void status('action:' + event.payload.type);
    }) });
    let key;
    for (const candidate of [9, 10, 11]) {
      try {
        await invoke('configure_global_shortcuts', { config: {
          enabled: true, toggle: 'Ctrl+Alt+Shift+F' + candidate, previous: '', next: '', show: '',
        } });
        key = candidate;
        break;
      } catch {}
    }
    if (!key) throw new Error('no-available-test-chord');
    await invoke('plugin:window|minimize', { label: 'main' });
    if (!await invoke('plugin:window|is_minimized', { label: 'main' })) throw new Error('window-not-minimized');
    await status('configured:' + key);
  }
  run().catch(error => { if (bridge) void status('error:' + String(error)); });
})();
</script>`

// 用应用锁定的同版依赖解析组合键 ID，保持测试消息与真实注册格式一致。
async function buildShortcutIdReader() {
  const helper = resolve(fixture.root, 'shortcut-id')
  await mkdir(resolve(helper, 'src'), { recursive: true })
  const lock = await readFile(new URL('../src-tauri/Cargo.lock', import.meta.url), 'utf8')
  const version = /^name = "global-hotkey"\r?\nversion = "([0-9]+\.[0-9]+\.[0-9]+)"$/m.exec(lock)?.[1]
  assert.ok(version, '应用未锁定 global-hotkey 依赖')
  const manifest = resolve(helper, 'Cargo.toml')
  await Promise.all([
    writeFile(manifest, `[package]\nname = "mirai-native-hotkey-id"\nversion = "0.0.0"\nedition = "2024"\n[dependencies]\nglobal-hotkey = "=${version}"\n`),
    writeFile(resolve(helper, 'Cargo.lock'), lock),
    writeFile(resolve(helper, 'src/main.rs'), `use global_hotkey::hotkey::HotKey;
fn main() {
    let chord = std::env::args().nth(1).expect("test chord");
    let shortcut: HotKey = chord.parse().expect("valid test chord");
    println!("{}", shortcut.id());
}
`),
  ])
  await exec('cargo', ['build', '--quiet', '--offline', '--manifest-path', manifest, '--target-dir', fixture.buildTarget], {
    windowsHide: true, timeout: 90_000, env: { ...process.env, CARGO_PROFILE_DEV_DEBUG: '0' },
  })
  return resolve(fixture.buildTarget, 'debug/mirai-native-hotkey-id.exe')
}

// 只给本次隔离进程的 global-hotkey 窗口投递已注册的 Windows 消息。
async function postRegisteredShortcut(reader, pid, key) {
  assert.ok([9, 10, 11].includes(key) && Number.isSafeInteger(pid))
  const { stdout } = await exec(reader, [`Ctrl+Alt+Shift+F${key}`], { windowsHide: true, timeout: 3500 })
  const shortcutId = Number(stdout.trim())
  assert.ok(Number.isSafeInteger(shortcutId) && shortcutId > 0 && shortcutId <= 0xFFFFFFFF)
  const command = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class MiraiHotKeyFixtureMessage {
    private delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc call, IntPtr data);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int cap);
    [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)] private static extern bool PostMessage(IntPtr window, uint message, UIntPtr wParam, IntPtr lParam);

    public static void Send(uint ownProcess, uint registeredId, int key) {
        IntPtr target = IntPtr.Zero;
        EnumWindows(delegate(IntPtr window, IntPtr data) {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid != ownProcess) return true;
            var name = new StringBuilder(255);
            GetClassName(window, name, name.Capacity);
            if (name.ToString() != "global_hotkey_app") return true;
            target = window;
            return false;
        }, IntPtr.Zero);
        if (target == IntPtr.Zero) throw new InvalidOperationException("Registered fixture window absent");
        const uint wmHotkey = 0x0312;
        const int altControlShift = 7;
        if (!PostMessage(target, wmHotkey, new UIntPtr(registeredId), new IntPtr((key << 16) | altControlShift)))
            throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
'@
[MiraiHotKeyFixtureMessage]::Send([uint32]$env:MIRAI_FIXTURE_PID, [uint32]$env:MIRAI_FIXTURE_HOTKEY_ID, [int]$env:MIRAI_FIXTURE_VKEY)
`
  await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], { windowsHide: true, timeout: 8000, env: {
    ...process.env, MIRAI_FIXTURE_PID: String(pid), MIRAI_FIXTURE_HOTKEY_ID: String(shortcutId),
    MIRAI_FIXTURE_VKEY: String(0x6f + key),
  } }).catch(error => { throw new Error(error.stderr.trim() || error.message) })
}

await buildNativeFixture(fixture, page, ['core:window:allow-set-title', 'core:window:allow-minimize', 'core:window:allow-is-minimized'])
const shortcutIdReader = await buildShortcutIdReader()
await withNativeFixture(fixture, 'MiraiShortcutTest:', async (wait, pid) => {
  const key = Number(await wait('configured:'))
  await postRegisteredShortcut(shortcutIdReader, pid, key)
  assert.equal(await wait('action:'), 'toggle')
  console.log(`Windows 最小化 WebView 经隔离窗口 WM_HOTKEY 消息收到 Ctrl+Alt+Shift+F${key} 的播放／暂停事件。`)
})
