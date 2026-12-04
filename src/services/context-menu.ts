import { reactive } from 'vue'

/** 右键菜单项：icon 为 24 视图的 SVG 内部标记（path/circle 等），与全站描边图标同语言。 */
export interface ContextMenuItem {
  label?: string
  icon?: string
  /** 右侧弱化的快捷键提示，仅作展示。 */
  shortcut?: string
  /** 危险操作（删除类）用红字呈现。 */
  danger?: boolean
  disabled?: boolean
  /** 带勾选态的项在标签前显示对勾。 */
  checked?: boolean
  /** 分隔线项，其余字段忽略。 */
  separator?: boolean
  /** 一级子菜单，悬停或方向右键展开。 */
  children?: ContextMenuItem[]
  action?: () => void | Promise<void>
}

interface ContextMenuState {
  open: boolean
  x: number
  y: number
  items: ContextMenuItem[]
  /** 打开序号：同一帧内重复打开时让宿主重启动画与定位。 */
  serial: number
}

// 全局唯一的右键菜单状态：任意页面/组件调用 openContextMenu，宿主在窗口框层统一渲染。
export const contextMenuState = reactive<ContextMenuState>({
  open: false,
  x: 0,
  y: 0,
  items: [],
  serial: 0,
})

// 在鼠标位置打开菜单：阻止浏览器默认菜单，坐标钳制与翻转由宿主按实测尺寸完成。
export function openContextMenu(
  event: MouseEvent,
  items: ContextMenuItem[]
): void {
  event.preventDefault()
  event.stopPropagation()
  contextMenuState.x = event.clientX
  contextMenuState.y = event.clientY
  contextMenuState.items = items
  contextMenuState.open = true
  contextMenuState.serial += 1
}

// 关闭菜单：点选、 Esc 、外部点击与滚动都走这里，重复关闭无副作用。
export function closeContextMenu(): void {
  contextMenuState.open = false
}
