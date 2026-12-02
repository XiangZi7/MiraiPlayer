import { createI18n } from 'vue-i18n'

export const interfaceLanguages = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
]

export const i18n = createI18n({
  legacy: false,
  locale: 'zh-CN',
  fallbackLocale: 'zh-CN',
  messages: {
    'zh-CN': {
      nav: {
        home: '首页', daily: '每日推荐', charts: '榜单', discovery: '发现歌单', search: '搜索', mv: 'MV 播放',
        library: '音乐库', playlists: '歌单', albums: '专辑', artists: '歌手', album: '专辑', artist: '歌手',
        liked: '我喜欢的', recent: '最近播放', smart: '智能歌单', playlist: '歌单', settings: '设置',
        connect: '内容导入', upload: '内容导入', downloads: '内容导入', hub: '功能全景', radio: '歌曲电台',
        myPlaylists: '我的歌单', allSongs: '全部歌曲', catalogSearch: '搜索曲库', back: '后退', forward: '前进',
        openSettings: '打开设置', newPlaylist: '新建', podcasts: '播客',
      },
      playback: { play: '播放', pause: '暂停', cancelLoad: '正在获取音频，点击取消' },
      settings: {
        language: '界面语言', languageHint: '切换导航、设置分组和常用控件的语言。',
        back: '上一个设置分类', forward: '下一个设置分类', categories: '设置分类', categoryNav: '设置分类导航',
        loading: '正在读取设置', cancel: '取消', reset: '重置为默认', save: '保存设置', apply: '应用',
        groups: {
          general: { label: '通用', title: '通用设置', description: '窗口关闭、播放衔接、音量与睡眠定时。' },
          audio: { label: '音质', title: '音质设置', description: '播放音质、输出设备与预设音效。' },
          storage: { label: '缓存与下载', title: '缓存与下载', description: '本机目录、下载音质、占用与安全清理。' },
          appearance: { label: '外观', title: '外观设置', description: '语言、玻璃材质、天气与播放器界面。' },
          desktop: { label: '桌面', title: '桌面设置', description: '悬浮歌词、窗口锁定与迷你播放器。' },
          shortcuts: { label: '快捷键', title: '快捷键', description: '播放器常用键盘操作。' },
          about: { label: '关于', title: '关于播放器', description: '检查播放器更新，查看应用信息与数据来源。' },
        },
      },
    },
    en: {
      nav: {
        home: 'Home', daily: 'Daily recommendations', charts: 'Charts', discovery: 'Discover playlists', search: 'Search',
        mv: 'Music video', library: 'Library', playlists: 'Playlists', albums: 'Albums', artists: 'Artists', album: 'Album',
        artist: 'Artist', liked: 'Liked songs', recent: 'Recently played', smart: 'Smart playlists', playlist: 'Playlist',
        settings: 'Settings', connect: 'Import', upload: 'Import', downloads: 'Import', hub: 'Discover features',
        radio: 'Song radio', myPlaylists: 'My playlists', allSongs: 'All songs', catalogSearch: 'Search music',
        back: 'Back', forward: 'Forward', openSettings: 'Open settings', newPlaylist: 'New', podcasts: 'Podcasts',
      },
      playback: { play: 'Play', pause: 'Pause', cancelLoad: 'Loading audio. Click to cancel' },
      settings: {
        language: 'Interface language', languageHint: 'Changes the language of navigation, settings categories and common controls.',
        back: 'Previous settings category', forward: 'Next settings category', categories: 'Settings categories',
        categoryNav: 'Settings navigation', loading: 'Loading settings', cancel: 'Cancel', reset: 'Reset defaults',
        save: 'Save', apply: 'Apply',
        groups: {
          general: { label: 'General', title: 'General settings', description: 'Window behavior, playback transitions, volume and sleep timer.' },
          audio: { label: 'Audio', title: 'Audio settings', description: 'Audio quality, output devices and equalizer presets.' },
          storage: { label: 'Storage', title: 'Storage and downloads', description: 'Local folders, download quality and disk usage.' },
          appearance: { label: 'Appearance', title: 'Appearance settings', description: 'Language, glass style, weather and player appearance.' },
          desktop: { label: 'Desktop', title: 'Desktop settings', description: 'Floating lyrics, window lock and mini player.' },
          shortcuts: { label: 'Shortcuts', title: 'Keyboard shortcuts', description: 'Keyboard controls for the player.' },
          about: { label: 'About', title: 'About the player', description: 'Updates, application information and data sources.' },
        },
      },
    },
  },
})

// 在当前窗口应用语言并更新文档发音语言，旧版和未知值使用简体中文。
export function applyInterfaceLanguage(value: string): void {
  const language = value === 'en' ? 'en' : 'zh-CN'
  i18n.global.locale.value = language
  document.documentElement.lang = language
}
