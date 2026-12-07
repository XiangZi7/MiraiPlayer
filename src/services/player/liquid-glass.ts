import { createNavigationField } from '@/services/player/liquid-glass-field'

const svgNamespace = 'http://www.w3.org/2000/svg'
const surfacesSelector = [
  '.win-chrome',
  '.settings-chrome',
  '.win-bottom',
  '.weather-pill',
  '.fs-weather',
  '.fs-dock',
  '.main-queue',
  '.fs-queue',
  '.choice-panel',
].join(',')
const filterProperty = '--liquid-optics-filter'
const filterMarker = 'data-liquid-optics'
const maxFieldSamples = 64 * 1024
const maxCacheBytes = 8 * 1024 * 1024
const maxCacheEntries = 24
let filterSequence = 0

type EncodedField = {
  url: string
  scale: number
  ready: Promise<void>
  bytes: number
}

type Surface = {
  filter?: SVGFilterElement
  request?: symbol
  sizeKey?: string
  resizeTimer?: number
}

// 创建独立的 SVG 滤镜节点。背景由浏览器合成器实时提供。
function svg<T extends keyof SVGElementTagNameMap>(
  document: Document,
  name: T,
  attributes: Record<string, string | number> = {}
): SVGElementTagNameMap[T] {
  const element = document.createElementNS(svgNamespace, name)
  for (const [key, value] of Object.entries(attributes)) {
    element.setAttribute(key, String(value))
  }
  return element
}

// 从同一张不透明 sRGB 贴图读取双轴位移，仅为最大位移和双线性采样保留取景边缘。
function renderFilter(
  document: Document,
  field: EncodedField,
  width: number,
  height: number
): SVGFilterElement {
  const padding = Math.ceil(field.scale / 2) + 1
  const filter = svg(document, 'filter', {
    id: `mirai-liquid-optics-${++filterSequence}`,
    filterUnits: 'userSpaceOnUse',
    primitiveUnits: 'userSpaceOnUse',
    'color-interpolation-filters': 'sRGB',
    x: -padding,
    y: -padding,
    width: width + 2 * padding,
    height: height + 2 * padding,
  })
  const area = { x: 0, y: 0, width, height }
  filter.append(
    svg(document, 'feImage', {
      ...area,
      preserveAspectRatio: 'none',
      href: field.url,
      result: 'rimVector',
    }),
    svg(document, 'feDisplacementMap', {
      ...area,
      in: 'SourceGraphic',
      in2: 'rimVector',
      scale: field.scale,
      xChannelSelector: 'R',
      yChannelSelector: 'G',
    })
  )
  return filter
}

// 为单个窗口管理折射表面和缓存，浮层通过现有的窗口根挂载。
function mountLiquidOptics(
  root: HTMLElement,
  window: Window & typeof globalThis
) {
  const document = root.ownerDocument
  const host = svg(document, 'svg', {
    width: 0,
    height: 0,
    'aria-hidden': 'true',
    'data-liquid-optics-defs': '',
  })
  host.style.cssText = 'position:fixed;pointer-events:none;overflow:hidden'
  const definitions = svg(document, 'defs')
  host.append(definitions)
  document.body.append(host)

  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  const cache = new Map<string, EncodedField>()
  const surfaces = new Map<HTMLElement, Surface>()
  let cacheBytes = 0

  // 丢弃失败或最久未用的位移贴图，已挂载的滤镜保留各自的资源。
  function evict(key: string) {
    const field = cache.get(key)
    if (!field) return
    cacheBytes -= field.bytes
    cache.delete(key)
  }

  // 仅在形状变化时生成贴图。一张降采样的 PNG 同时携带两个位移轴。
  function getField(
    key: string,
    width: number,
    height: number,
    radius: number
  ) {
    const cached = cache.get(key)
    if (cached) {
      cache.delete(key)
      cache.set(key, cached)
      return cached
    }
    if (!context) throw new Error('液态玻璃位移贴图无法使用 Canvas 2D')
    const field = createNavigationField(width, height, radius, maxFieldSamples)
    if (canvas.width !== field.width) canvas.width = field.width
    if (canvas.height !== field.height) canvas.height = field.height
    context.putImageData(new window.ImageData(field.pixels, field.width), 0, 0)
    const url = canvas.toDataURL()
    const probe = new window.Image()
    probe.src = url
    const ready = probe.decode()
    const bytes = 2 * url.length + field.pixels.length
    const encoded = { url, scale: field.scale, ready, bytes }
    if (bytes <= maxCacheBytes) {
      cache.set(key, encoded)
      cacheBytes += bytes
      while (cacheBytes > maxCacheBytes || cache.size > maxCacheEntries) {
        const oldest = cache.keys().next().value
        if (oldest === undefined) break
        evict(oldest)
      }
    }
    return encoded
  }

  // 隐藏、缩放或切换材质时撤下滤镜并让尚在解码的请求失效。
  function clearSurface(element: HTMLElement, surface: Surface) {
    window.clearTimeout(surface.resizeTimer)
    surface.resizeTimer = undefined
    surface.request = undefined
    if (surface.filter) {
      surface.filter.remove()
      surface.filter = undefined
      element.style.removeProperty(filterProperty)
      element.removeAttribute(filterMarker)
    }
  }

  // 贴图就绪后再接管样式。过期的尺寸请求不能覆盖新的尺寸或关闭状态。
  async function update(
    element: HTMLElement,
    surface: Surface,
    width: number,
    height: number
  ) {
    if (!root.contains(element) || surfaces.get(element) !== surface) return
    const radiusStyle = window.getComputedStyle(element).borderTopLeftRadius
    const radius = Math.min(
      width / 2,
      height / 2,
      (Number.parseFloat(radiusStyle) || 0) *
        (radiusStyle.endsWith('%') ? Math.min(width, height) / 100 : 1)
    )
    const key = `${width}:${height}:${radius}`
    const request = Symbol()
    surface.request = request
    let field: EncodedField | undefined
    try {
      field = getField(key, width, height, radius)
      await field.ready
    } catch {
      if (field && cache.get(key) === field) evict(key)
      if (surface.request === request) clearSurface(element, surface)
      return
    }
    if (surface.request !== request || !root.contains(element)) return
    const filter = renderFilter(document, field, width, height)
    definitions.append(filter)
    surface.filter = filter
    element.style.setProperty(filterProperty, `url(#${filter.id})`)
    element.setAttribute(filterMarker, '')
  }

  // 拖动窗口时暂用 CSS 材质，稳定后再恢复折射，避免逐帧重建或缩放旧贴图。
  const resize = new window.ResizeObserver(entries => {
    for (const entry of entries) {
      const element = entry.target as HTMLElement
      const surface = surfaces.get(element)
      if (!surface) continue
      const size = entry.borderBoxSize?.[0]
      const width =
        Math.round(2 * (size?.inlineSize ?? element.offsetWidth)) / 2
      const height =
        Math.round(2 * (size?.blockSize ?? element.offsetHeight)) / 2
      const sizeKey = `${width}:${height}`
      if (surface.sizeKey === sizeKey) continue
      const resizing = surface.sizeKey !== undefined
      surface.sizeKey = sizeKey
      clearSurface(element, surface)
      if (width < 1 || height < 1) continue
      if (resizing) {
        surface.resizeTimer = window.setTimeout(() => {
          surface.resizeTimer = undefined
          void update(element, surface, width, height)
        }, 80)
      } else {
        void update(element, surface, width, height)
      }
    }
  })

  // 复用窗口与浮层的 inert 状态，暂停被全屏盖住、已关闭或在后台的折射表面。
  function syncSurfaces() {
    const current = new Set(
      document.hidden
        ? []
        : Array.from(
            root.querySelectorAll<HTMLElement>(surfacesSelector)
          ).filter(element => !element.closest('[inert]'))
    )
    for (const [element, surface] of surfaces) {
      if (current.has(element)) continue
      clearSurface(element, surface)
      resize.unobserve(element)
      surfaces.delete(element)
    }
    for (const element of current) {
      if (surfaces.has(element)) continue
      surfaces.set(element, {})
      resize.observe(element, { box: 'border-box' })
    }
  }

  // 判断变更是否包含折射表面，跳过歌词行、队列行和其他控件状态变化。
  function containsSurface(node: Node) {
    return (
      node instanceof window.Element &&
      (node.matches(surfacesSelector) || node.querySelector(surfacesSelector))
    )
  }

  // 仅在折射表面增减或交互可见性变化时重扫，普通滚动由浏览器合成器取景。
  const tree = new window.MutationObserver(records => {
    if (document.hidden) return
    if (
      records.some(record =>
        record.type === 'attributes'
          ? containsSurface(record.target)
          : Array.from(record.addedNodes).some(containsSurface) ||
            Array.from(record.removedNodes).some(containsSurface)
      )
    )
      syncSurfaces()
  })
  tree.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['inert'],
  })
  document.addEventListener('visibilitychange', syncSurfaces)
  syncSurfaces()

  // 窗口卸载或关闭光学材质后释放观察器、滤镜和缓存。
  return () => {
    document.removeEventListener('visibilitychange', syncSurfaces)
    tree.disconnect()
    resize.disconnect()
    for (const [element, surface] of surfaces) clearSurface(element, surface)
    surfaces.clear()
    cache.clear()
    canvas.width = canvas.height = 1
    host.remove()
  }
}

// 启动 Chromium 的 SVG 背景折射。其他引擎和减少透明度偏好沿用 CSS 材质。
export function watchLiquidGlass(root: HTMLElement): (() => void) | undefined {
  const window = root.ownerDocument.defaultView
  if (
    !window?.CSS?.supports('backdrop-filter', 'url(#mirai-liquid-optics)') ||
    !/Chrome|Chromium|Edg\//.test(window.navigator.userAgent) ||
    !window.ResizeObserver
  )
    return

  const transparency = window.matchMedia(
    '(prefers-reduced-transparency: reduce)'
  )
  let stop: (() => void) | undefined
  // 系统偏好即时切换折射层，保留当前已打开的界面与焦点。
  const syncPreference = () => {
    if (transparency.matches) {
      stop?.()
      stop = undefined
    } else {
      stop ??= mountLiquidOptics(root, window)
    }
  }
  transparency.addEventListener('change', syncPreference)
  syncPreference()
  // 离开液态玻璃时停止监听，窗口重新开启时建立自己的会话。
  return () => {
    transparency.removeEventListener('change', syncPreference)
    stop?.()
  }
}
