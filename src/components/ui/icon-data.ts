import audioLines from '@iconify-icons/lucide/audio-lines'
import calendarDays from '@iconify-icons/lucide/calendar-days'
import check from '@iconify-icons/lucide/check'
import chevronLeft from '@iconify-icons/lucide/chevron-left'
import chevronRight from '@iconify-icons/lucide/chevron-right'
import download from '@iconify-icons/lucide/download'
import filePlus from '@iconify-icons/lucide/file-plus'
import folderOpen from '@iconify-icons/lucide/folder-open'
import house from '@iconify-icons/lucide/house'
import link from '@iconify-icons/lucide/link'
import list from '@iconify-icons/lucide/list'
import loaderCircle from '@iconify-icons/lucide/loader-circle'
import logOut from '@iconify-icons/lucide/log-out'
import mapPin from '@iconify-icons/lucide/map-pin'
import monitor from '@iconify-icons/lucide/monitor'
import music from '@iconify-icons/lucide/music'
import pause from '@iconify-icons/lucide/pause'
import pencil from '@iconify-icons/lucide/pencil'
import play from '@iconify-icons/lucide/play'
import plus from '@iconify-icons/lucide/plus'
import podcast from '@iconify-icons/lucide/podcast'
import radio from '@iconify-icons/lucide/radio'
import refreshCw from '@iconify-icons/lucide/refresh-cw'
import reply from '@iconify-icons/lucide/reply'
import search from '@iconify-icons/lucide/search'
import settings2 from '@iconify-icons/lucide/settings-2'
import skipForward from '@iconify-icons/lucide/skip-forward'
import square from '@iconify-icons/lucide/square'
import thumbsUp from '@iconify-icons/lucide/thumbs-up'
import trash2 from '@iconify-icons/lucide/trash-2'
import tvMinimalPlay from '@iconify-icons/lucide/tv-minimal-play'
import x from '@iconify-icons/lucide/x'

// 按名收口实际使用的图标数据，客户端打包后可直接离线渲染。
export const uiIcons = {
  'audio-lines': audioLines,
  'calendar-days': calendarDays,
  check,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  download,
  'file-plus': filePlus,
  'folder-open': folderOpen,
  house,
  link,
  list,
  'loader-circle': loaderCircle,
  'log-out': logOut,
  'map-pin': mapPin,
  monitor,
  music,
  pause,
  pencil,
  play,
  plus,
  podcast,
  radio,
  'refresh-cw': refreshCw,
  reply,
  search,
  'settings-2': settings2,
  'skip-forward': skipForward,
  square,
  'thumbs-up': thumbsUp,
  'trash-2': trash2,
  'tv-minimal-play': tvMinimalPlay,
  x,
}

export type UiIconName = keyof typeof uiIcons
