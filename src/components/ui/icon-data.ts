import audioLines from '@iconify-icons/lucide/audio-lines'
import chevronLeft from '@iconify-icons/lucide/chevron-left'
import chevronRight from '@iconify-icons/lucide/chevron-right'
import fileDown from '@iconify-icons/lucide/file-down'
import fileUp from '@iconify-icons/lucide/file-up'
import house from '@iconify-icons/lucide/house'
import link from '@iconify-icons/lucide/link'
import list from '@iconify-icons/lucide/list'
import loaderCircle from '@iconify-icons/lucide/loader-circle'
import monitor from '@iconify-icons/lucide/monitor'
import music from '@iconify-icons/lucide/music'
import pencil from '@iconify-icons/lucide/pencil'
import plus from '@iconify-icons/lucide/plus'
import podcast from '@iconify-icons/lucide/podcast'
import radio from '@iconify-icons/lucide/radio'
import search from '@iconify-icons/lucide/search'
import trash2 from '@iconify-icons/lucide/trash-2'
import tvMinimalPlay from '@iconify-icons/lucide/tv-minimal-play'
import x from '@iconify-icons/lucide/x'

// 按名收口实际使用的图标数据，客户端打包后可直接离线渲染。
export const uiIcons = {
  'audio-lines': audioLines,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'file-down': fileDown,
  'file-up': fileUp,
  house,
  link,
  list,
  'loader-circle': loaderCircle,
  monitor,
  music,
  pencil,
  plus,
  podcast,
  radio,
  search,
  'trash-2': trash2,
  'tv-minimal-play': tvMinimalPlay,
  x,
}

export type UiIconName = keyof typeof uiIcons
