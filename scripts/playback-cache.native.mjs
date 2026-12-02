import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { buildNativeFixture, createNativeFixture, exec, withNativeFixture } from './native-webview-fixture.mjs'

// 使用一首后端允许匿名整曲缓存的公开曲目和独立于已安装应用的缓存设置。
const selection = await createNativeFixture('playback-cache')
const seed = { cacheDirectory: resolve(selection.root, 'initial-cache'), downloadDirectory: resolve(selection.root, 'initial-downloads') }
const chosen = { cacheDirectory: resolve(selection.root, 'cache'), downloadDirectory: resolve(selection.root, 'downloads') }
await Promise.all([...Object.values(seed), ...Object.values(chosen)].map(path => mkdir(path)))
const appData = (await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
  '[Environment]::GetFolderPath([Environment+SpecialFolder]::ApplicationData)',
], { windowsHide: true, timeout: 5000 })).stdout.trim()
assert.ok(isAbsolute(appData), '未能读取当前 Windows 的应用数据路径')
const configDir = resolve(appData, selection.identifier)
await mkdir(configDir)
// 预置专属测试标识的初始目录，让原生配置命令从首轮起只检查工作区内的文件夹。
const configFile = resolve(configDir, 'storage-v1.json')
await writeFile(configFile, JSON.stringify(seed), { flag: 'wx' })

const input = {
  apiBaseUrl: 'https://music-api.yxcr.top/api/v1', platform: 'netease', id: '478507889',
  quality: 'standard', actualQuality: 'standard', bitrateKbps: 128,
}
const page = `<!doctype html><meta charset="utf-8"><title>MiraiPlayer</title>
<audio muted></audio><script>
(() => {
  const input = ${JSON.stringify(input)};
  const chosen = ${JSON.stringify(chosen)};
  const seed = ${JSON.stringify(seed)};
  const bridge = window.__TAURI_INTERNALS__;
  const invoke = (command, args) => bridge.invoke(command, args);
  const status = value => invoke('plugin:window|set_title', { label: 'main', value: 'MiraiCacheSmoke:' + value });
  const samePath = (first, second) => first.toLowerCase() === second.toLowerCase();
  const assertPaths = info => {
    if (!samePath(info.cacheDirectory, chosen.cacheDirectory) || !samePath(info.downloadDirectory, chosen.downloadDirectory))
      throw new Error('selected-directories-not-restored');
  };
  const waitForProgress = async position => {
    const audio = document.querySelector('audio');
    for (let round = 0; round < 45; round++) {
      if (audio.error) throw new Error('media-decode-error:' + audio.error.code);
      if (!audio.seeking && audio.currentTime > position + 0.07) return audio;
      await new Promise(resolve => setTimeout(resolve, 75));
    }
    throw new Error('media-did-not-advance');
  };
  async function run() {
    if (bridge?.metadata?.currentWindow?.label !== 'main') return;
    const stat = await invoke('get_storage_info');
    const args = { input };
    if (samePath(stat.cacheDirectory, seed.cacheDirectory) && samePath(stat.downloadDirectory, seed.downloadDirectory)) {
      const applied = await invoke('update_storage_config', { config: chosen });
      assertPaths(applied);
      if (await invoke('find_playback_cache', args)) throw new Error('unexpected-existing-cache');
      await status('filling');
      const began = performance.now();
      await invoke('cache_playback_audio', args);
      const fillMs = Math.round(performance.now() - began);
      if (!await invoke('find_playback_cache', args)) throw new Error('authorized-public-cache-fill-failed');
      const stored = await invoke('get_storage_info');
      if (stored.cacheFiles !== 1 || stored.cacheBytes <= 0) throw new Error('no-files');
      return status('stored:' + [stored.cacheBytes, fillMs].join(','));
    }
    assertPaths(stat);
    if (stat.cacheFiles !== 1 || stat.cacheBytes <= 0) throw new Error('cache-file-not-restored');
    const ticket = await invoke('find_playback_cache', args);
    if (!ticket) throw new Error('cache-miss-after-restart');
    const url = bridge.convertFileSrc(ticket, 'mirai-audio-cache');
    const part = await fetch(url, { headers: { Range: 'bytes=0-4095' } });
    const bytes = (await part.arrayBuffer()).byteLength;
    const range = part.headers.get('Content-Range');
    const payloadBytes = Number(range?.split('/').at(-1));
    if (part.status !== 206 || bytes !== 4096 || !range?.startsWith('bytes 0-4095/') || !(payloadBytes > bytes))
      throw new Error('invalid-range');
    const audio = document.querySelector('audio');
    audio.src = url;
    await audio.play();
    await waitForProgress(0);
    if (!Number.isFinite(audio.duration) || audio.duration <= 2) throw new Error('invalid-duration');
    const position = audio.duration * 0.6;
    const seekBegan = performance.now();
    audio.currentTime = position;
    await waitForProgress(position);
    const remoteRequests = performance.getEntriesByType('resource').filter(entry => {
      const request = new URL(entry.name);
      const nativeHosts = ['tauri.localhost', 'ipc.localhost', 'mirai-audio-cache.localhost'];
      return ['http:', 'https:'].includes(request.protocol) && !nativeHosts.includes(request.hostname);
    });
    if (remoteRequests.length) throw new Error('unexpected-remote-webview-request');
    return status('replayed:' + [stat.cacheBytes, payloadBytes, audio.duration.toFixed(3), bytes, Math.round(performance.now() - seekBegan)].join(','));
  }
  run().catch(error => { if (bridge) void status('error:' + String(error)); });
})();
</script>`

await buildNativeFixture(selection, page, ['core:window:allow-set-title'], { VITE_APP_BASE_API: new URL(input.apiBaseUrl).origin })
console.log(`隔离缓存目录 ${selection.root}`)
const initial = await withNativeFixture(selection, 'MiraiCacheSmoke:', wait => wait('stored:', 75_000))
const [stored, fillMs] = initial.split(',').map(Number)
assert.ok(stored > 0 && fillMs >= 0)
assert.deepEqual(JSON.parse(await readFile(configFile, 'utf8')), chosen)
await delay(900)
const replay = await withNativeFixture(selection, 'MiraiCacheSmoke:', wait => wait('replayed:', 30_000))
const [bytes, payloadBytes, seconds, range, seekMs] = replay.split(',').map(Number)
assert.equal(bytes, stored)
assert.ok(seconds > 2 && payloadBytes < bytes && seekMs >= 0)
assert.equal(range, 4096)
console.log(`公开音频缓存写入 ${fillMs} ms。重启后恢复已选目录及 ${bytes} 字节缓存，媒体正文 ${payloadBytes} 字节，解码时长 ${seconds.toFixed(3)} 秒。`)
console.log(`验证 ${range} 字节 Range，跳转后 ${seekMs} ms 恢复推进。重启阶段 WebView 远程资源请求为 0。`)
