import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

const feed = 'https://www.ximalaya.com/album/1234.xml'
const show = {
  id: '1234',
  feed,
  title: '公开测试播客',
  artist: '测试主播',
  link: 'https://www.ximalaya.com/album/1234',
}
const song = {
  id: '1314',
  title: '曲库测试条目',
  artist: '测试歌手',
  durationMs: 93000,
  link: 'https://music.apple.com/cn/song/1314',
}

// 仅生成 12 秒无声 PCM，测试媒体时钟不访问任何外部音频。
function silence() {
  const audio = Buffer.alloc(44 + 12 * 16000)
  audio.write('RIFF')
  audio.writeUInt32LE(audio.length - 8, 4)
  audio.write('WAVEfmt ', 8)
  audio.writeUInt32LE(16, 16)
  audio.writeUInt16LE(1, 20)
  audio.writeUInt16LE(1, 22)
  audio.writeUInt32LE(8000, 24)
  audio.writeUInt32LE(16000, 28)
  audio.writeUInt16LE(2, 32)
  audio.writeUInt16LE(16, 34)
  audio.write('data', 36)
  audio.writeUInt32LE(audio.length - 44, 40)
  return audio
}

let capabilityRequests = 0

// 隔离环境模拟目录和 RSS，保留现有播放器的真实媒体管线。
export async function respondListening({ url, requestId, request, send }) {
  const path = url.pathname
  const wav = path.endsWith('.wav')
  let body = {}
  if (path.endsWith('/capabilities'))
    body = {
      apple: ++capabilityRequests > 1,
      ximalaya: 'https://h5.ximalaya.com/api/v1/listen/partner',
    }
  if (path.endsWith('/search')) {
    if (url.searchParams.get('term') === 'slow') await delay(800)
    body = {
      items:
        url.searchParams.get('term') === 'empty'
          ? []
          : url.searchParams.get('kind') === 'song'
            ? [song]
            : [show],
    }
  }
  if (path.endsWith('/feed')) {
    assert.equal(JSON.parse(request.postData).url, feed)
    body = {
      ...show,
      items: Array.from({ length: 26 }, (_, i) => ({
        id: String(i + 1).padStart(64, '0'),
        title: '公开节目第' + (i + 1) + '期',
        durationMs: 12000,
        audio:
          url.origin + '/api/v1/listen/silence.wav?temporary-signature=' + i,
      })),
    }
  }
  if (path.endsWith('/playlist'))
    body = { items: [song], title: '导入测试歌单', next: null }
  const headers = [
    { name: 'Access-Control-Allow-Origin', value: '*' },
    { name: 'Content-Type', value: wav ? 'audio/wav' : 'application/json' },
  ]
  const buffer = wav ? silence() : Buffer.from(JSON.stringify(body))
  if (wav)
    headers.push(
      { name: 'Accept-Ranges', value: 'bytes' },
      {
        name: 'Content-Range',
        value: 'bytes 0-' + (buffer.length - 1) + '/' + buffer.length,
      }
    )
  await send('Fetch.fulfillRequest', {
    requestId,
    responseCode: wav ? 206 : 200,
    responseHeaders: headers,
    body: buffer.toString('base64'),
  }).catch(error => {
    if (!/Invalid InterceptionId|Invalid state/.test(error.message)) throw error
  })
}

// 在同一无头浏览器验证双材质、窄窗、订阅、播放、取消、持久化和本机歌单。
export async function checkListening({
  origin,
  send,
  select,
  evaluate,
  wait,
  pointer,
  key,
  screenshot,
}) {
  const panel = select('[data-panel="listen"]')
  const input = select('.listen-page input')
  const row = select('.listen-page .media-main')
  // 按可访问文字找到当前按钮。
  const button = text =>
    '[...document.querySelectorAll(".listen-page button")].find(b=>b.textContent.trim()===' +
    JSON.stringify(text) +
    ')'
  // 用实际输入事件触发提交，保留组合键和焦点行为。
  async function search(value) {
    await pointer(input)
    await evaluate(input + '.select()')
    await send('Input.insertText', { text: value })
    await key('Enter')
  }
  const prefs = 'miraiMusic.preferences.v1'
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source:
      'if(location.hostname==="127.0.0.1"&&!localStorage.getItem("' +
      prefs +
      '")) localStorage.setItem("' +
      prefs +
      '",JSON.stringify({version:1,settings:{glassStyle:"frosted",autoUpdate:false,weather:false,rememberPlayback:true}}))',
  })
  await send('Page.navigate', { url: origin + '/#/listen' })
  await wait('节目页就绪', '!!' + input, 42000)
  await screenshot('listen-home')
  await search('https://www.ximalaya.com/album/1234')
  await wait('公开专辑进入单集列表', row + '?.textContent.includes("第1期")')
  assert.equal(
    await evaluate(
      'document.querySelectorAll(".listen-page .media-main").length'
    ),
    20
  )
  await pointer(button('订阅'))
  await wait(
    '订阅持久化',
    'localStorage.getItem("mirai.podcast.subscriptions.v1")?.includes("1234.xml")'
  )
  await screenshot('listen-episodes')
  await pointer(button('喜马拉雅会员与有声书'))
  await wait(
    '仅点击后挂载合作页',
    '!!' + select('dialog[open] iframe[title="喜马拉雅官方合作页面"]')
  )
  await pointer(select('dialog[open] [aria-label="关闭喜马拉雅"]'))
  await wait('关闭后释放合作页', '!' + select('dialog[open]'))
  await pointer(row)
  await wait('真实静音时钟启动', row + '?.textContent.includes("暂停")')
  await pointer(select('.listen-page button[aria-label^="播客倍速"]'))
  await pointer(select('[data-choice="1.5"]'))
  await wait(
    '倍速作用于实际媒体元素',
    '[...document.querySelectorAll("audio")].some(el=>el.playbackRate===1.5)'
  )
  await delay(1600)
  await pointer(row)
  await wait('暂停保存读点', row + '?.textContent.includes("续听")')
  await pointer(button('Apple Music'))
  await search('苹果')
  await wait('无授权提供原站回退', row + '?.textContent.includes("原站")')
  await pointer(button('保存为歌单'))
  await wait(
    '保存本机歌单',
    'localStorage.getItem("miraiMusic.localPlaylists.v1")?.includes("1314")'
  )
  await screenshot('listen-music')
  await search('https://music.apple.com/cn/playlist/demo/pl.abc')
  await wait('导入歌单链接', panel + '.innerText.includes("导入测试歌单")')
  await search('empty')
  await wait(
    '公开曲库空结果',
    panel + '.innerText.includes("没有可显示的结果")'
  )
  await pointer(button('Apple 播客'))
  await search('slow')
  await pointer(button('取消'))
  await delay(900)
  assert.ok(await evaluate(panel + '.innerText.includes("我的订阅")'))
  assert.ok(
    !(await evaluate(
      'JSON.stringify(localStorage).includes("temporary-signature")'
    ))
  )
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source:
      '(()=>{const key="' +
      prefs +
      '";const p=JSON.parse(localStorage.getItem(key));p.settings.glassStyle="liquid";p.settings.motion=false;localStorage.setItem(key,JSON.stringify(p))})()',
  })
  await send('Emulation.setDeviceMetricsOverride', {
    width: 680,
    height: 680,
    deviceScaleFactor: 1,
    mobile: false,
  })
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
  })
  await send('Page.reload')
  await wait(
    '恢复订阅',
    '!!' + select('.liquid-win .listen-page .media-main'),
    30000
  )
  await pointer(row)
  await wait(
    '重启后显示续听，默认不播放',
    row +
      '?.textContent.includes("续听") && !' +
      row +
      '.textContent.includes("暂停")'
  )
  await screenshot('listen-liquid')
  assert.ok(await evaluate(panel + '.scrollWidth<=' + panel + '.clientWidth+1'))
  await pointer(row)
  await wait('恢复后继续收听', row + '?.textContent.includes("暂停")')
  await pointer(row)
  await pointer(button('Apple Music'))
  await pointer(button('登录 Apple Music'))
  await wait(
    '挂载独立授权窗口',
    '!!' + select('dialog[open] iframe[title="Apple Music 登录"]')
  )
  await pointer(select('dialog[open] [aria-label="关闭授权"]'))
  await wait(
    '未完成授权时移除播放器',
    '!' + select('iframe[title="Apple Music 登录"]')
  )
  console.log(
    '播客和 Apple Music 的目录、订阅、静音媒体、重启、取消与两种玻璃材质验证通过'
  )
}
