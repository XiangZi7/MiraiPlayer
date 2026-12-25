import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import { buildNativeFixture, createNativeFixture, withNativeFixture } from './native-webview-fixture.mjs'

// node scripts/library-layout.native.mjs 在隔离的 Windows WebView2 中加载实际生产构建。
const fixture = await createNativeFixture('library-layout')
fixture.windows = ['main', 'settings']
await build({ build: { outDir: fixture.assets, emptyOutDir: false }, logLevel: 'warn' })
const html = await readFile(resolve(fixture.assets, 'index.html'), 'utf8')

// 使用测试进程自己的应用标识和本地存储。页面只读模拟曲库，不连接在线服务。
async function inspectWindow() {
  const bridge = window.__TAURI_INTERNALS__
  const label = bridge?.metadata.currentWindow.label
  if (!['main', 'settings'].includes(label)) return
  const liquid = sessionStorage.getItem('second-pass') === '1'
  const theme = liquid ? 'liquid' : 'frosted'
  // 通过测试进程的原生标题报告结果，避免开调试端口。
  const report = value => bridge.invoke('plugin:window|set_title', { label, value: 'MiraiLayout:' + value })
  // 等路由、字号与 ResizeObserver 完成更新，失败时记录实际页面。
  async function wait(test, label) {
    for (let i = 0; i < 120; i++) {
      await new Promise(resolve => setTimeout(resolve, 60))
      if (test()) return
    }
    throw Error(theme + ' ' + label + ' ' + location.hash + ' ' + document.body.innerText.slice(0, 160))
  }
  // 独立窗口先接收真实快照，再检查两种材质的内容边界，不提交任何用户偏好。
  async function inspectSettings() {
    await wait(() => document.querySelector('.liquid-win .settings-body [data-section="general"]'), 'settings snapshot')
    await document.fonts.ready
    const area = document.querySelector('.settings-main > [role="region"]')
    const actions = document.querySelector('.settings-main > .panel-actions')
    const nav = document.querySelector('.settings-sidebar')
    // 等内容切换结束再滚到最后，避免把出场中的旧表单当作检查对象。
    async function select(key) {
      nav.querySelector('[data-slide-value="' + key + '"]').click()
      await wait(() => {
        const form = area.querySelector('[data-section="' + key + '"]')
        return form && !form.getAnimations().length && nav.querySelector('[aria-current="page"]').dataset.slideValue === key
      }, 'select ' + key)
    }
    for (const [width, height, glass] of [[860, 740, 'liquid'], [680, 520, 'frosted']]) {
      await bridge.invoke('plugin:window|set_size', { label, value: { Logical: { width, height } } })
      await wait(() => Math.abs(innerWidth - width) <= 1, 'settings width ' + width)
      await select('appearance')
      area.querySelector('input[name="glassStyle"][value="' + glass + '"]').click()
      await wait(() => document.querySelector(glass === 'liquid' ? '.liquid-win' : '.glass-win'), 'preview ' + glass)
      for (const key of ['general', 'audio', 'storage', 'appearance', 'desktop', 'shortcuts', 'about']) {
        await select(key)
        await wait(() => {
          area.scrollTop = area.scrollHeight
          const footer = actions.getBoundingClientRect()
          return area.scrollWidth <= area.clientWidth + 1 && area.scrollHeight - area.scrollTop <= area.clientHeight + 1 &&
            area.getBoundingClientRect().bottom <= footer.top + 1 && Math.abs(footer.bottom - innerHeight) <= 1 &&
            actions.scrollWidth <= actions.clientWidth + 1 &&
            getComputedStyle(area, '::-webkit-scrollbar').width === '6px' &&
            !!document.querySelector('.draft-status') === (glass === 'frosted')
        }, 'settings ' + key + ' ' + width)
      }
    }
    await select('appearance')
    area.querySelector('input[name="glassStyle"][value="liquid"]').click()
    await wait(() => !document.querySelector('.draft-status') && document.querySelector('.liquid-win'), 'revert draft')
  }
  try {
    if (label === 'settings') {
      await inspectSettings()
      await report('ok')
      return
    }
    const tracks = Array.from({ length: 38 }, (_, i) => ({
      platform: 'netease', id: String(4200 + i), title: '窗口测试 ' + (i + 1),
      artists: ['测试歌手'], album: '测试专辑', durationMs: 181000, coverUrl: null,
      sourceUrl: 'https://example.invalid/song/' + i,
    }))
    localStorage.setItem('miraiMusic.publicPlaylists.v1', JSON.stringify([{
      platform: 'netease', id: '12345', title: '本地布局测试', tracks, pageNum: 1,
      total: tracks.length, pageSize: 100, coverUrl: null, sourceUrl: 'https://example.invalid/playlist',
    }]))
    localStorage.setItem('miraiMusic.preferences.v1', JSON.stringify({
      version: 1, recent: tracks.map(track => 'netease:' + track.id).reverse(),
      settings: { glassStyle: theme, motion: !liquid, weather: false, autoUpdate: false },
    }))
    location.hash = '/recent'
    await wait(() => document.querySelector('.' + (liquid ? 'liquid' : 'glass') + '-win [data-panel="recent"].active .trow'), 'recent')
    await document.fonts.ready
    for (const [width, height] of [[1360, 860], [900, 620]]) {
      await bridge.invoke('plugin:window|set_size', { label: 'main', value: { Logical: { width, height } } })
      await wait(() => Math.abs(innerWidth - width) <= 1, 'width ' + innerWidth)
      await wait(() => {
        const root = document.querySelector('[data-panel="recent"]')
        const list = root?.querySelector('[data-vue-tracklist]')
        const time = list?.querySelector('.dur')
        const header = root?.querySelector('.table-head')
        return time && header && root.querySelector('[data-clear-recent]') &&
          list.querySelector('.num').textContent === '01' && list.clientHeight > 0 &&
          list.scrollHeight <= list.clientHeight + 1 && list.scrollWidth <= list.clientWidth + 1 &&
          getComputedStyle(list, '::-webkit-scrollbar').width === '6px' &&
          Math.abs(header.lastElementChild.getBoundingClientRect().right - time.getBoundingClientRect().right) < 1
      }, 'columns ' + width)
    }
    location.hash = '/search'
    await wait(() => {
      const bar = document.querySelector('[data-search-toolbar]')
      return bar?.clientHeight > 0 && bar.clientHeight <= 40 && bar.scrollWidth <= bar.clientWidth + 1 &&
        document.querySelectorAll('[data-search-input]').length === 1
    }, 'search')
    if (!liquid) {
      sessionStorage.setItem('second-pass', '1')
      location.reload()
    } else await bridge.invoke('open_settings_window')
  } catch (error) {
    await report('error:' + String(error))
  }
}

const guard = '<meta http-equiv="Content-Security-Policy" content="connect-src \'self\' ipc: http://ipc.localhost https://ipc.localhost; img-src \'self\' data: blob:">'
const page = html.replace('<head>', '<head>' + guard + '<script>(' + inspectWindow.toString() + ')()</script>')
await buildNativeFixture(fixture, page, ['core:window:allow-set-title', 'core:window:allow-set-size'])
// 仅向本次启动的 WebView2 传入额外参数，保留项目已经使用的功能开关。
process.env.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,HardwareMediaKeyHandling,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill'
await withNativeFixture(fixture, 'MiraiLayout:', wait => wait('ok', 45000))
console.log('Tauri 原生 WebView2 通过双材质、歌曲表格、搜索工具栏及 860×740 和 680×520 独立设置窗七个分类验证。')
