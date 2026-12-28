import {
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  watch,
  type Ref,
} from 'vue'
import { useEventListener, useResizeObserver, useTimeoutFn } from '@vueuse/core'
import { useRoute } from 'vue-router'
import { startNativeTooltipBridge } from '@/utils/native-tooltip-bridge'
import { positionTooltip, tooltipOutline } from '@/utils/tooltip-geometry'

const triggerSelector = '[data-tooltip], [data-native-tooltip], [title]'

let restoringTrigger: HTMLElement | undefined

// 面板关闭时只恢复焦点，避免新弹出的提示抢走用户下一次 Escape。
export function restorePanelFocus(trigger?: HTMLElement | null): void {
  if (!trigger) return
  restoringTrigger = trigger
  try {
    trigger.focus({ preventScroll: true })
  } finally {
    restoringTrigger = undefined
  }
}

// MiraiHub 同样只为每个窗口挂载一份提示，所有可见触发器通过事件委托共享。
export function useAppTooltip(
  bubble: Ref<HTMLElement | null>,
  layer: Ref<HTMLElement | null>,
  id: string
) {
  const route = useRoute()
  const state = reactive({
    // 当前触发器提供的纯文本。
    text: '',
    // 气泡是否挂载，以及是否完成定位。
    open: false,
    // 首次测量前隐去内容，避免先在窗口角落闪现。
    positioned: false,
    // 所属窗口或弹窗的玻璃材质。
    material: 'glass' as 'glass' | 'liquid',
    // 原生对话框里的提示挂在对话框树内，其余走窗口顶层。
    portal: 'body' as string | HTMLElement,
    // 相对提示层的实际位置和可用宽度。
    left: 0,
    // 相对提示层的纵向位置。
    top: 0,
    // 上下翻转后箭头的方向。
    side: 'bottom' as 'top' | 'bottom',
    // 当前窗口用于换行的最大宽度。
    maxWidth: 320,
    // 内容的可见最大高度。
    maxHeight: 240,
    // SVG 描边与玻璃底共用的一条闭合边界。
    outline: tooltipOutline(0, 0, 'bottom', 0),
  })

  let anchor: HTMLElement | null = null
  let dismissed: HTMLElement | null = null
  let source: 'pointer' | 'focus' = 'pointer'
  let pointerX = 0
  let frame = 0
  let stopBridge: (() => void) | undefined
  let materialObserver: MutationObserver | undefined

  // 显式提示优先；兼容层的文案供尚未迁移的 title 使用。
  function textFor(element: HTMLElement): string {
    // 行内标题完整显示时不再弹出同名气泡，避免遮住下一行的点击区域。
    if (element.hasAttribute('data-tooltip-overflow')) {
      const label = element.querySelector('.truncate') ?? element
      if (label.scrollWidth <= label.clientWidth) return ''
    }
    return (
      element.getAttribute('data-tooltip') ??
      element.getAttribute('data-native-tooltip') ??
      ''
    ).trim()
  }

  // 在图标和文字的子元素上也能找到同一个触发器，气泡自身不会再触发提示。
  function findAnchor(target: EventTarget | null): HTMLElement | null {
    if (!(target instanceof Element) || bubble.value?.contains(target))
      return null
    const candidate = target.closest<HTMLElement>(triggerSelector)
    return candidate instanceof HTMLElement && textFor(candidate)
      ? candidate
      : null
  }

  // 保留控件已有的说明，只增删当前提示的 ID。
  function describe(element: HTMLElement, show: boolean): void {
    const ids = (element.getAttribute('aria-describedby') ?? '')
      .split(/\s+/)
      .filter(value => value && value !== id)
    if (show) ids.push(id)
    if (ids.length) element.setAttribute('aria-describedby', ids.join(' '))
    else if (element.hasAttribute('aria-describedby'))
      element.removeAttribute('aria-describedby')
  }

  // 单独监听活跃窗口的主题类，动效和时间轴更新不需要观察整棵 DOM 的 class。
  function syncMaterial(): void {
    state.material = anchor
      ?.closest('.liquid-win, .glass-win')
      ?.classList.contains('liquid-win')
      ? 'liquid'
      : 'glass'
  }

  // 限制在可见的播放器外框内，普通页面和独立窗口使用当前视口。
  function visibleBounds(element: HTMLElement) {
    const frameBounds = element
      .closest('[data-context-menu-root], [data-player]')
      ?.getBoundingClientRect()
    const viewWidth = document.documentElement.clientWidth
    const viewHeight = document.documentElement.clientHeight
    return {
      left: Math.max(0, frameBounds?.left ?? 0),
      top: Math.max(0, frameBounds?.top ?? 0),
      right: Math.min(viewWidth, frameBounds?.right ?? viewWidth),
      bottom: Math.min(viewHeight, frameBounds?.bottom ?? viewHeight),
    }
  }

  // 只在可见气泡上测量，窄控件和键盘提示居中，宽列表行的提示贴近光标。
  function align(): void {
    const element = anchor
    const surface = bubble.value
    const host = layer.value
    if (!state.open || !element?.isConnected || !surface || !host) return
    const bounds = visibleBounds(element)
    const rect = element.getBoundingClientRect()
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      rect.bottom <= bounds.top ||
      rect.top >= bounds.bottom ||
      rect.right <= bounds.left ||
      rect.left >= bounds.right
    ) {
      hide()
      return
    }
    state.maxWidth = Math.max(
      20,
      Math.min(320, bounds.right - bounds.left - 16)
    )
    state.maxHeight = Math.max(
      20,
      Math.min(240, bounds.bottom - bounds.top - 24)
    )
    const wide = source === 'pointer' && rect.width > 160
    const size = surface.getBoundingClientRect()
    if (!size.width || !size.height) return
    const placement = positionTooltip(
      {
        x: wide
          ? Math.min(rect.right, Math.max(rect.left, pointerX))
          : (rect.left + rect.right) / 2,
        top: rect.top,
        bottom: rect.bottom,
        pointer: wide,
      },
      size,
      bounds
    )
    const origin = host.getBoundingClientRect()
    state.left = placement.left - origin.left
    state.top = placement.top - origin.top
    state.side = placement.side
    state.outline = tooltipOutline(
      size.width,
      size.height,
      placement.side,
      placement.arrowX
    )
    state.positioned = true
  }

  // 合并同一帧内的指针移动、文字换行和窗口尺寸更新。
  function queueAlign(): void {
    if (frame || !state.open) return
    frame = requestAnimationFrame(() => {
      frame = 0
      align()
    })
  }

  // 首次显示时先选择弹窗层和宽度，再读取文字框尺寸。
  async function show(): Promise<void> {
    const element = anchor
    if (!element?.isConnected || !state.text) return
    const bounds = visibleBounds(element)
    state.portal = element.closest<HTMLDialogElement>('dialog[open]') ?? 'body'
    state.maxWidth = Math.max(
      20,
      Math.min(320, bounds.right - bounds.left - 16)
    )
    state.maxHeight = Math.max(
      20,
      Math.min(240, bounds.bottom - bounds.top - 24)
    )
    syncMaterial()
    materialObserver = new MutationObserver(syncMaterial)
    const materialRoot =
      element.closest('.liquid-win, .glass-win') ??
      element.closest('[data-player]')
    if (materialRoot)
      materialObserver.observe(materialRoot, {
        attributes: true,
        attributeFilter: ['class'],
      })
    state.open = true
    await nextTick()
    if (anchor !== element || !state.open) return
    align()
    if (state.positioned) describe(element, true)
  }

  const {
    start: startShow,
    stop: stopShow,
    isPending: showPending,
  } = useTimeoutFn(show, 350, { immediate: false })
  const {
    start: startHide,
    stop: stopHide,
    isPending: hidePending,
  } = useTimeoutFn(hide, 135, { immediate: false })

  // 收起气泡并释放触发器的可访问关联和材质监听。
  function hide(): void {
    stopShow()
    stopHide()
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    materialObserver?.disconnect()
    materialObserver = undefined
    if (anchor) describe(anchor, false)
    anchor = null
    state.open = false
    state.positioned = false
  }

  // Esc 和控件操作后，同一触发器离开前保持收起。
  function dismiss(): void {
    if (anchor) dismissed = anchor
    hide()
  }

  // 快速跨行只保留最后一个触发器，键盘不等待悬停延迟。
  function activate(element: HTMLElement, mode: 'pointer' | 'focus'): void {
    if (element === dismissed) return
    dismissed = null
    if (anchor !== element) {
      hide()
      anchor = element
    }
    stopHide()
    source = mode
    state.text = textFor(element)
    if (state.open) queueAlign()
    else if (mode === 'focus') {
      stopShow()
      void show()
    } else if (!showPending.value) startShow()
  }

  // 光标能跨过箭头间距进入气泡，跨过别的触发器则立即切换目标。
  function pointerOver(event: PointerEvent): void {
    if (event.pointerType === 'touch') return
    if (event.target instanceof Node && bubble.value?.contains(event.target)) {
      stopHide()
      return
    }
    pointerX = event.clientX
    const element = findAnchor(event.target)
    if (element && !(anchor === element && source === 'focus'))
      activate(element, 'pointer')
  }

  // 不重启悬停延迟，宽行内移动只改下一帧的箭头落点。
  function pointerMove(event: PointerEvent): void {
    if (
      event.pointerType === 'touch' ||
      source !== 'pointer' ||
      !anchor ||
      !state.open
    )
      return
    if (
      event.target instanceof Node &&
      anchor.contains(event.target) &&
      anchor.offsetWidth > 160
    ) {
      pointerX = event.clientX
      queueAlign()
    }
  }

  // 指针离开触发器和提示正文后延迟收起，给跨越间距留下时间。
  function pointerOut(event: PointerEvent): void {
    const next = event.relatedTarget
    if (dismissed && (!(next instanceof Node) || !dismissed.contains(next)))
      dismissed = null
    if (!anchor || source !== 'pointer' || event.pointerType === 'touch') return
    if (
      next instanceof Node &&
      (anchor.contains(next) || bubble.value?.contains(next))
    )
      return
    stopShow()
    if (!state.open) hide()
    else if (!hidePending.value) startHide()
  }

  // 键盘焦点显示提示，关闭菜单交还焦点时避免立即弹出气泡遮挡相邻行。
  function focusIn(event: FocusEvent): void {
    if (event.target === restoringTrigger) {
      hide()
      return
    }
    const element = findAnchor(event.target)
    if (
      element?.matches('[aria-haspopup="menu"]') &&
      event.relatedTarget instanceof Element &&
      event.relatedTarget.closest('.context-menu, .choice-panel')
    ) {
      hide()
      return
    }
    if (
      element &&
      event.target instanceof Element &&
      event.target.matches(':focus-visible')
    )
      activate(element, 'focus')
    else if (source === 'focus') hide()
  }

  // 离开键盘触发器时清理气泡与 Esc 的撤销状态。
  function focusOut(event: FocusEvent): void {
    if (event.target instanceof Node && dismissed?.contains(event.target))
      dismissed = null
    if (source === 'focus') hide()
  }

  // 选择菜单、队列和评论内的提示随所属面板一起收起，保留面板自己的 Esc 与焦点恢复。
  function handleKeys(event: KeyboardEvent): void {
    if (
      event.key === 'Escape' &&
      event.target instanceof Element &&
      event.target.closest('.choice-panel:not([inert]), .player-flyout:not([inert])')
    ) {
      dismiss()
      return
    }
    if (event.key === 'Escape' && state.open && state.positioned) {
      event.preventDefault()
      event.stopPropagation()
      dismiss()
    } else if (
      event.key === 'Tab' ||
      event.key === 'Escape' ||
      event.key === 'Enter' ||
      event.key === ' '
    ) {
      dismiss()
    }
  }

  // 内容区滚动时撤掉旧锚点；气泡自己的长文本可独立滚动。
  function handleScroll(event: Event): void {
    if (!(event.target instanceof Node && bubble.value?.contains(event.target)))
      dismiss()
  }

  // 用户可以选择气泡内的说明文字，点击其他位置时才撤下提示。
  function handlePointerAction(event: Event): void {
    if (!(event.target instanceof Node && bubble.value?.contains(event.target)))
      dismiss()
  }

  // 动态 title、显式文案和虚拟列表卸载共用一次刷新。
  function refresh(): void {
    if (!anchor) return
    if (!anchor.isConnected || !textFor(anchor)) hide()
    else if (state.text !== textFor(anchor)) {
      state.text = textFor(anchor)
      queueAlign()
    }
  }

  useEventListener(document, 'pointerover', pointerOver, { passive: true })
  useEventListener(document, 'pointermove', pointerMove, { passive: true })
  useEventListener(document, 'pointerout', pointerOut, { passive: true })
  useEventListener(document, 'focusin', focusIn)
  useEventListener(document, 'focusout', focusOut)
  useEventListener(
    document,
    ['pointerdown', 'contextmenu'],
    handlePointerAction,
    { capture: true }
  )
  useEventListener(window, 'keydown', handleKeys, { capture: true })
  useEventListener(window, 'scroll', handleScroll, {
    capture: true,
    passive: true,
  })
  useEventListener(window, 'resize', queueAlign)
  useEventListener(window, 'blur', dismiss)
  useResizeObserver(bubble, queueAlign)
  watch(() => route.fullPath, dismiss)

  onMounted(() => {
    stopBridge = startNativeTooltipBridge(document.body, refresh)
  })
  onBeforeUnmount(() => {
    hide()
    stopBridge?.()
  })

  return { state, enter: stopHide }
}
