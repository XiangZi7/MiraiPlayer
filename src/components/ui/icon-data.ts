import arrowDown from '@iconify-icons/lucide/arrow-down'
import arrowUp from '@iconify-icons/lucide/arrow-up'
import arrowUpDown from '@iconify-icons/lucide/arrow-up-down'
import audioLines from '@iconify-icons/lucide/audio-lines'
import calendarDays from '@iconify-icons/lucide/calendar-days'
import check from '@iconify-icons/lucide/check'
import chevronLeft from '@iconify-icons/lucide/chevron-left'
import chevronRight from '@iconify-icons/lucide/chevron-right'
import circleAlert from '@iconify-icons/lucide/circle-alert'
import download from '@iconify-icons/lucide/download'
import ellipsis from '@iconify-icons/lucide/ellipsis'
import filePlus from '@iconify-icons/lucide/file-plus'
import folderOpen from '@iconify-icons/lucide/folder-open'
import gripVertical from '@iconify-icons/lucide/grip-vertical'
import heart from '@iconify-icons/lucide/heart'
import house from '@iconify-icons/lucide/house'
import keyboard from '@iconify-icons/lucide/keyboard'
import info from '@iconify-icons/lucide/info'
import palette from '@iconify-icons/lucide/palette'
import rotateCcw from '@iconify-icons/lucide/rotate-ccw'
import link from '@iconify-icons/lucide/link'
import list from '@iconify-icons/lucide/list'
import listChecks from '@iconify-icons/lucide/list-checks'
import listMusic from '@iconify-icons/lucide/list-music'
import listPlus from '@iconify-icons/lucide/list-plus'
import loaderCircle from '@iconify-icons/lucide/loader-circle'
import locateFixed from '@iconify-icons/lucide/locate-fixed'
import logOut from '@iconify-icons/lucide/log-out'
import mapPin from '@iconify-icons/lucide/map-pin'
import messageCircleMore from '@iconify-icons/lucide/message-circle-more'
import messageSquareText from '@iconify-icons/lucide/message-square-text'
import minus from '@iconify-icons/lucide/minus'
import monitor from '@iconify-icons/lucide/monitor'
import music from '@iconify-icons/lucide/music'
import pause from '@iconify-icons/lucide/pause'
import pencil from '@iconify-icons/lucide/pencil'
import play from '@iconify-icons/lucide/play'
import plus from '@iconify-icons/lucide/plus'
import radio from '@iconify-icons/lucide/radio'
import refreshCw from '@iconify-icons/lucide/refresh-cw'
import repeat from '@iconify-icons/lucide/repeat'
import reply from '@iconify-icons/lucide/reply'
import search from '@iconify-icons/lucide/search'
import settings2 from '@iconify-icons/lucide/settings-2'
import shuffle from '@iconify-icons/lucide/shuffle'
import skipBack from '@iconify-icons/lucide/skip-back'
import skipForward from '@iconify-icons/lucide/skip-forward'
import square from '@iconify-icons/lucide/square'
import thumbsUp from '@iconify-icons/lucide/thumbs-up'
import trash2 from '@iconify-icons/lucide/trash-2'
import tvMinimalPlay from '@iconify-icons/lucide/tv-minimal-play'
import video from '@iconify-icons/lucide/video'
import x from '@iconify-icons/lucide/x'

// 按名收口实际使用的图标数据，客户端打包后可直接离线渲染。
export const uiIcons = {
  'arrow-down': arrowDown,
  'arrow-up': arrowUp,
  'arrow-up-down': arrowUpDown,
  'audio-lines': audioLines,
  'calendar-days': calendarDays,
  check,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  'circle-alert': circleAlert,
  download,
  ellipsis,
  'file-plus': filePlus,
  'folder-open': folderOpen,
  'grip-vertical': gripVertical,
  heart,
  house,
  keyboard,
  info,
  palette,
  'rotate-ccw': rotateCcw,
  link,
  'list-checks': listChecks,
  'list-music': listMusic,
  'list-plus': listPlus,
  list,
  'loader-circle': loaderCircle,
  'locate-fixed': locateFixed,
  'log-out': logOut,
  'map-pin': mapPin,
  'message-circle-more': messageCircleMore,
  'message-square-text': messageSquareText,
  minus,
  monitor,
  music,
  pause,
  pencil,
  play,
  plus,
  radio,
  'refresh-cw': refreshCw,
  repeat,
  reply,
  search,
  'settings-2': settings2,
  shuffle,
  'skip-back': skipBack,
  'skip-forward': skipForward,
  square,
  'thumbs-up': thumbsUp,
  'trash-2': trash2,
  'tv-minimal-play': tvMinimalPlay,
  video,
  x,
}

export type UiIconName = keyof typeof uiIcons
