import { usePlayerStore } from '@/stores/player'

// 复用已打开的隔离 Vite 测试页，分别在 1360×860、900×620 下以主窗口为前台执行：
// await (await import('/scripts/player-bar.browser.mjs')).checkPlayerBar()
// 支持空队列和已恢复的测试曲目，不发起播放或访问真实设备。

// 保留当前视口及失败条件，便于区分不同断点的回归。
function check(value, label) {
  if (!value) throw new Error(`底栏 ${innerWidth}×${innerHeight} · ${label}`)
}

// 等待 Vue 提交及真实布局稳定，不依赖某个固定的动画时长。
async function wait(label, ready) {
  const deadline = performance.now() + 4000
  do {
    await new Promise(resolve => requestAnimationFrame(resolve))
    const result = ready()
    if (result) return result
  } while (performance.now() < deadline)
  check(false, label)
}

// 检查弹层取景位置、键盘关闭和焦点恢复，避免检查动画中的临时位置。
async function checkMenu(button, frame) {
  if (button.disabled) return
  const name = button.getAttribute('aria-label')
  if (button.hasAttribute('data-volbtn'))
    button.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  else button.click()
  const panel = await wait(`${name} 展开`, () => {
    const node = document.getElementById(button.getAttribute('aria-controls'))
    return (
      node?.contains(document.activeElement) &&
      getComputedStyle(node).opacity === '1' &&
      node
    )
  })
  const bounds = panel.getBoundingClientRect()
  const seek = frame
    .querySelector('.win-bottom [data-seek]')
    .getBoundingClientRect()
  check(panel.parentElement === frame, `${name} 应挂在窗口玻璃根层`)
  check(
    bounds.left >= 0 &&
      bounds.right <= innerWidth &&
      bounds.top >= 0 &&
      bounds.bottom <= seek.top,
    `${name} 应在进度条上方完整显示`
  )
  document.activeElement.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    })
  )
  await wait(
    `${name} 关闭后返回入口`,
    () =>
      button.getAttribute('aria-expanded') === 'false' &&
      document.activeElement === button &&
      !panel.getClientRects().length
  )
}

// 以真实命中和窗口坐标检查控件，防止视觉居中但点击区偏移或被频谱覆盖。
function checkLayout(bar, frame, spectrum) {
  const box = bar.getBoundingClientRect()
  const win = frame.getBoundingClientRect()
  const play = bar.querySelector('[data-play]')
  const center = play.getBoundingClientRect()
  const seek = bar.querySelector('[data-seek]').getBoundingClientRect()
  const peaks = spectrum.getBoundingClientRect()
  check(
    Math.abs(box.left - win.left) <= 1 &&
      Math.abs(box.right - win.right) <= 1 &&
      Math.abs(box.bottom - win.bottom) <= 1,
    '通栏贴合窗口底边'
  )
  check(
    Math.abs((center.left + center.right - win.left - win.right) / 2) <= 1,
    '主播放键水平居中'
  )
  if (innerWidth >= 900)
    check(
      bar.offsetHeight === 80 &&
        play.offsetWidth === 46 &&
        play.offsetHeight === 46,
      '桌面通栏高度和主播放键尺寸'
    )
  check(
    Math.abs(seek.left - box.left) <= 1 &&
      Math.abs(seek.right - box.right) <= 1 &&
      Math.abs((seek.top + seek.bottom) / 2 - box.top) <= 2,
    '进度条沿顶边贯穿'
  )
  check(
    Math.abs(peaks.width - box.width) <= 2 &&
      Math.abs(peaks.bottom - box.bottom) <= 1 &&
      peaks.height === 14 &&
      getComputedStyle(spectrum).pointerEvents === 'none',
    '全宽 14px 背景频谱贴底'
  )
  for (const selector of [
    '[data-play]',
    '[data-prev]',
    '[data-next]',
    '[data-seek]',
    '[data-volbtn]',
    '.vol',
    '[data-bottom-queue-toggle]',
    '.choice-trigger',
  ]) {
    const control = bar.querySelector(selector)
    check(control, `缺少 ${selector}`)
    const { left, right, top, bottom } = control.getBoundingClientRect()
    check(
      right > left &&
        bottom > top &&
        left >= box.left &&
        right <= box.right &&
        bottom <= box.bottom,
      `${selector} 在通栏内可见`
    )
    if (innerWidth >= 900 && selector !== '[data-seek]')
      check(
        Math.abs((top + bottom - center.top - center.bottom) / 2) <= 2,
        `${selector} 与主播放键同排`
      )
    if (!control.disabled)
      check(
        control.contains(
          document.elementFromPoint((left + right) / 2, (top + bottom) / 2)
        ),
        `${selector} 中心可点击`
      )
  }
  const comments = bar.querySelector('[data-track-comments-trigger]')
  if (comments)
    check(bar.querySelector('.mini').contains(comments), '评论与曲目信息同组')
  if (innerWidth >= 1360) {
    for (const selector of ['[data-cur]', '[data-dur]'])
      check(
        bar.querySelector(selector)?.offsetWidth > 0,
        `宽窗显示 ${selector}`
      )
  }
}

// 原地切换材质和频谱开关，始终检查最初绑定给音频管线的同一张画布。
export async function checkPlayerBar() {
  const bar = await wait('主窗口就绪', () =>
    document.querySelector('[data-player] .win-bottom')
  )
  const frame = bar.closest('[data-player]')
  const spectrum = bar.querySelector('canvas[data-spectrum]')
  check(
    spectrum && !frame.classList.contains('fs-open'),
    '在非全屏的播放器页面运行'
  )
  const { settings } = usePlayerStore().state
  const original = {
    glassStyle: settings.glassStyle,
    bottomSpectrum: settings.bottomSpectrum,
  }
  const results = []
  try {
    await document.fonts.ready
    for (const glassStyle of ['frosted', 'liquid']) {
      settings.glassStyle = glassStyle
      settings.bottomSpectrum = false
      await wait('关闭背景频谱', () => !spectrum.getClientRects().length)
      settings.bottomSpectrum = true
      await wait(
        `${glassStyle} 恢复背景频谱`,
        () =>
          spectrum.offsetHeight &&
          bar.closest(glassStyle === 'liquid' ? '.liquid-win' : '.glass-win')
      )
      check(
        bar.querySelector('[data-spectrum]') === spectrum,
        '频谱切换不替换画布'
      )
      checkLayout(bar, frame, spectrum)
      await checkMenu(bar.querySelector('[data-bottom-queue-toggle]'), frame)
      await checkMenu(bar.querySelector('.choice-trigger'), frame)
      check(!bar.querySelector('.choice-trigger-icon'), '不再单列输出设备按钮')
      const volume = bar.querySelector('[data-volbtn]')
      if (volume.hasAttribute('aria-haspopup')) await checkMenu(volume, frame)
      results.push({
        glassStyle,
        width: innerWidth,
        bar: bar.offsetHeight,
        peaks: spectrum.offsetHeight,
      })
    }
    return results
  } finally {
    Object.assign(settings, original)
  }
}
