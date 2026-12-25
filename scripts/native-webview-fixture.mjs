import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { basename, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const exec = promisify(execFile)
const workspace = fileURLToPath(new URL('..', import.meta.url))
const tmp = resolve(workspace, '.tmp')
const target = resolve(tmp, 'native-playback-cache-test')
const waitForTestTitle = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class MiraiFixtureWindows {
    private delegate bool VisitWindow(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(VisitWindow callback, IntPtr context);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder title, int count);
    public static string[] Titles(uint fixtureProcess) {
        var result = new List<string>();
        EnumWindows(delegate(IntPtr window, IntPtr context) {
            uint actual;
            GetWindowThreadProcessId(window, out actual);
            if (actual != fixtureProcess) return true;
            var title = new StringBuilder(1024);
            if (GetWindowText(window, title, title.Capacity) > 0) result.Add(title.ToString());
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
}
'@
$fixturePid = [uint32]$env:MIRAI_FIXTURE_PID
$prefix = $env:MIRAI_FIXTURE_TITLE_PREFIX
$expected = $prefix + $env:MIRAI_FIXTURE_TITLE_EXPECTED
$deadline = [DateTime]::UtcNow.AddMilliseconds([int]$env:MIRAI_FIXTURE_TIMEOUT_MS)
do {
    $process = Get-Process -Id $fixturePid -ErrorAction SilentlyContinue
    if (!$process -or $process.Path -ne $env:MIRAI_FIXTURE_EXECUTABLE) { throw 'Isolated mirai process exited' }
    $titles = [MiraiFixtureWindows]::Titles($fixturePid)
    foreach ($title in $titles) {
        if ($title.StartsWith($prefix + 'error:') -or $title.StartsWith($expected)) {
            Write-Output $title
            exit 0
        }
    }
    Start-Sleep -Milliseconds 175
} while ([DateTime]::UtcNow -lt $deadline)
throw ('Waiting for ' + $expected + '. Last fixture windows: ' + ($titles -join ', '))
`

// 每次运行创建自己的应用标识、素材、可执行文件和 WebView 数据目录。
export async function createNativeFixture(suite) {
  assert.equal(process.platform, 'win32', '原生 WebView 回归需要 Windows')
  await mkdir(tmp, { recursive: true })
  const root = await mkdtemp(resolve(tmp, `native-${suite}-`))
  const assets = resolve(root, 'assets')
  const profile = resolve(root, 'webview')
  await Promise.all([mkdir(assets), mkdir(profile)])
  return {
    root, assets, profile, buildTarget: target, executable: resolve(root, 'miraiplayer.exe'),
    identifier: `com.admin.miraiplayer.qa.${basename(root).slice('native-'.length).toLowerCase()}`,
  }
}

// 复用离线构建缓存，嵌入本次测试页面并复制独立可执行文件。
export async function buildNativeFixture(fixture, page, permissions, buildEnvironment = {}) {
  await writeFile(resolve(fixture.assets, 'index.html'), page)
  const tauriConfig = {
    identifier: fixture.identifier,
    build: { devUrl: null, frontendDist: relative(resolve(workspace, 'src-tauri'), fixture.assets) },
    app: { security: { capabilities: [{
      identifier: 'native-fixture', windows: fixture.windows ?? ['main'], permissions: ['core:default', ...permissions],
    }] } },
  }
  const child = spawn('cargo', [
    'build', '--locked', '--offline', '--manifest-path', 'src-tauri/Cargo.toml',
    '--target-dir', target, '--bin', 'miraiplayer',
    ...(fixture.development ? [] : ['--features', 'tauri/custom-protocol']),
  ], { cwd: workspace, env: {
    ...process.env, ...buildEnvironment, TAURI_CONFIG: JSON.stringify(tauriConfig), CARGO_PROFILE_DEV_DEBUG: '0',
  }, windowsHide: true, stdio: 'inherit' })
  assert.equal((await once(child, 'close'))[0], 0, '隔离 WebView 构建失败')
  await copyFile(resolve(target, 'debug', 'miraiplayer.exe'), fixture.executable)
}

// 只观察和结束本次创建的子进程，避免使用可重复的进程名或窗口标题定位实例。
export async function withNativeFixture(fixture, titlePrefix, run) {
  const child = spawn(fixture.executable, [], { env: {
    ...process.env, WEBVIEW2_USER_DATA_FOLDER: fixture.profile,
  }, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  const closed = once(child, 'close')
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })

  // 枚举本进程窗口读取状态，最小化后也能区分播放器和单实例辅助窗口。
  async function waitForTitle(expected, timeout = 30_000) {
    assert.ok(Number.isSafeInteger(child.pid), '未能启动隔离播放器')
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', waitForTestTitle], {
      windowsHide: true, timeout: timeout + 8000, env: {
        ...process.env,
        MIRAI_FIXTURE_PID: String(child.pid), MIRAI_FIXTURE_EXECUTABLE: fixture.executable,
        MIRAI_FIXTURE_TITLE_PREFIX: titlePrefix, MIRAI_FIXTURE_TITLE_EXPECTED: expected,
        MIRAI_FIXTURE_TIMEOUT_MS: String(timeout),
      },
    }).catch(error => { throw new Error(error.stderr.trim() || error.message) })
    const title = stdout.trim()
    if (title.startsWith(titlePrefix + 'error:')) throw new Error(title)
    assert.ok(title.startsWith(titlePrefix + expected), '隔离窗口未返回预期状态')
    return title.slice(titlePrefix.length + expected.length)
  }

  try {
    return await run(waitForTitle, child.pid)
  } catch (error) {
    throw new Error([error.message, stderr.trim()].filter(Boolean).join('\n'), { cause: error })
  } finally {
    if (child.exitCode === null && child.pid) child.kill()
    await closed
  }
}
