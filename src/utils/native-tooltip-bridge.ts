interface NativeTooltip {
  content: string
  previousContent: string | null
  label: string | null
}

const tooltipSelector = '[title], [data-tooltip], [data-native-tooltip]'
const observedAttributes = [
  'title',
  'data-tooltip',
  'aria-label',
  'aria-labelledby',
]

// iframe 的 title 用来命名框架，SVG 自身的标题也不属于 HTML 悬停提示。
function isTooltipElement(node: Node): node is HTMLElement {
  return node instanceof HTMLElement && node.tagName !== 'IFRAME'
}

// 只有原先依赖 title 命名的图标或控件才需要补上等价名称。
function needsFallbackName(element: HTMLElement): boolean {
  if (
    !element.matches(
      'button, a[href], input:not([type="hidden"]), select, textarea, img:not([alt]), [role~="button"], [role~="link"], [role~="img"]'
    )
  )
    return false
  if (element.hasAttribute('aria-labelledby') || element.textContent?.trim())
    return false
  if ((element as HTMLInputElement).labels?.length) return false
  if (
    element instanceof HTMLInputElement &&
    (element.type === 'submit' ||
      element.type === 'reset' ||
      (element.type === 'button' && element.value.trim()) ||
      (element.type === 'image' && element.hasAttribute('alt')))
  )
    return false
  return !element.querySelector('img[alt]:not([alt=""])')
}

// 接管窗口内 HTML 原生 title，保留空属性供 Vue 或播放控制器后续更新与清除。
export function startNativeTooltipBridge(
  root: HTMLElement,
  onChange: () => void
): () => void {
  const entries = new Map<HTMLElement, NativeTooltip>()
  const settings: MutationObserverInit = {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: observedAttributes,
  }

  // 只撤回桥接器自己的值，组件后续显式设置的名称优先保留。
  function clear(element: HTMLElement, restoreTitle = false): void {
    const entry = entries.get(element)
    if (!entry) return
    if (element.getAttribute('data-native-tooltip') === entry.content) {
      if (entry.previousContent === null)
        element.removeAttribute('data-native-tooltip')
      else element.setAttribute('data-native-tooltip', entry.previousContent)
    }
    if (
      entry.label !== null &&
      element.getAttribute('aria-label') === entry.label
    )
      element.removeAttribute('aria-label')
    if (restoreTitle && element.getAttribute('title') === '')
      element.setAttribute('title', entry.content)
    entries.delete(element)
  }

  // 靠 title 命名的控件保留等价名称，有文字或显式名称时释放托管值。
  function updateName(element: HTMLElement, entry: NativeTooltip): void {
    const needed = needsFallbackName(element)
    if (entry.label !== null && !needed) {
      if (element.getAttribute('aria-label') === entry.label)
        element.removeAttribute('aria-label')
      entry.label = null
    }
    if (needed && !element.hasAttribute('aria-label')) {
      entry.label = entry.content.trim()
      element.setAttribute('aria-label', entry.label)
    }
  }

  // 把当前有效业务文案转成自定义提示，原地移动 DOM 时保留已经接管的空 title。
  function convert(element: HTMLElement, changedTitle: boolean): void {
    if (!root.contains(element)) {
      clear(element, !changedTitle)
      return
    }
    const previous = entries.get(element)
    const title = element.getAttribute('title')
    if (!changedTitle && previous && title === '') {
      updateName(element, previous)
      return
    }
    // 播放控制器可能在每次刷新写入同一句提示，仅重新压制原生气泡。
    if (
      previous &&
      title === previous.content &&
      element.getAttribute('data-native-tooltip') === previous.content
    ) {
      element.setAttribute('title', '')
      updateName(element, previous)
      return
    }
    clear(element)
    if (!title?.trim()) return

    const entry = {
      content: title,
      previousContent: element.getAttribute('data-native-tooltip'),
      label: null,
    }
    entries.set(element, entry)
    element.setAttribute('data-native-tooltip', title)
    element.setAttribute('title', '')
    updateName(element, entry)
  }

  // 扫描本次增删的分支，不必让频谱或歌词的文字更新遍历整个窗口。
  function collect(node: Node, targets: Set<HTMLElement>): void {
    if (!(node instanceof Element)) return
    if (
      isTooltipElement(node) &&
      (node.matches(tooltipSelector) || entries.has(node))
    )
      targets.add(node)
    for (const element of node.querySelectorAll(tooltipSelector)) {
      if (isTooltipElement(element)) targets.add(element)
    }
  }

  const observer = new MutationObserver(records => {
    const targets = new Set<HTMLElement>()
    const changedTitles = new Set<HTMLElement>()
    for (const record of records) {
      const element = record.target
      if (record.type === 'attributes' && isTooltipElement(element)) {
        if (record.attributeName === 'title') changedTitles.add(element)
        if (record.attributeName === 'aria-label') {
          const entry = entries.get(element)
          if (entry) entry.label = null
        }
        if (element.matches(tooltipSelector) || entries.has(element))
          targets.add(element)
      }
      if (record.type !== 'childList') continue
      if (element instanceof Element) {
        const named = element.closest('[data-native-tooltip]')
        if (named instanceof HTMLElement && entries.has(named))
          targets.add(named)
      }
      for (const node of record.addedNodes) collect(node, targets)
      for (const node of record.removedNodes) collect(node, targets)
    }
    if (!targets.size) return

    // 转换期间暂停观察，自己的 title 清空和名称补全不作为业务更新重跑。
    observer.disconnect()
    try {
      for (const element of targets)
        convert(element, changedTitles.has(element))
    } finally {
      observer.observe(root, settings)
    }
    onChange()
  })

  const initial = new Set<HTMLElement>()
  collect(root, initial)
  for (const element of initial) convert(element, false)
  observer.observe(root, settings)

  // 卸载时恢复仍属于桥接器的原始属性，包括此时尚未送达的显式名称更新。
  return () => {
    const changedTitles = new Set<HTMLElement>()
    for (const record of observer.takeRecords()) {
      if (!isTooltipElement(record.target)) continue
      if (record.attributeName === 'title') changedTitles.add(record.target)
      if (record.attributeName === 'aria-label') {
        const entry = entries.get(record.target)
        if (entry) entry.label = null
      }
    }
    observer.disconnect()
    for (const element of entries.keys())
      clear(element, !changedTitles.has(element))
  }
}
