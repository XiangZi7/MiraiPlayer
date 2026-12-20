import type { LinkedMusicPlatform, MusicPlatform } from '@/api'
import type { SourceTrack } from '@/types/prototype'

export const defaultCover = '/images/music-placeholder.svg'
// 时尚、字幕、对话舞台可切换的歌词字体，按顺序循环切换。
export const lyricFontOptions = [
  { value: 'songti', label: '宋体', short: '宋体' },
  { value: 'hanyi', label: '汉仪细行楷W', short: '行楷' },
  { value: 'fz', label: '方正叶根友特楷', short: '特楷' },
] as const
export type LyricFont = (typeof lyricFontOptions)[number]['value']
export const defaultLyricFont: LyricFont = 'songti'
// 普通目录、搜索和详情在当前窗口内复用刚加载的结果；账号与日推使用各自的更新周期。
export const catalogPageFreshnessMs = 5 * 60_000

// 已接通账号或公开资料的三个平台提供各自的音质、下载及歌单入口。
export function isLinkedMusicPlatform(
  platform: MusicPlatform | undefined
): platform is LinkedMusicPlatform {
  return platform === 'netease' || platform === 'kugou' || platform === 'kuwo'
}

const discIcon =
  'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Zm0 7a2 2 0 1 0 0 4 2 2 0 1 0 0-4Zm-6 2a6 6 0 0 1 6-6'
const waveIcon = 'M3 10v4m4-8v12m5-15v18m5-15v12m4-8v4'
const barIcon = 'M4 15v4m5-8v8m5-12v12m5-16v16'
const noteIcon =
  'M9 17V6l11-2v11M9 17a3 2.5 0 1 1-3-2.5c1.7 0 3 1.1 3 2.5Zm11-2a3 2.5 0 1 1-3-2.5c1.7 0 3 1.1 3 2.5Z'

interface PlaybackQualityOption {
  label: string
  value: string
  icon: string
  membership?: 'VIP' | 'SVIP' | '会员'
}

const autoQuality = {
  label: '自动',
  value: 'auto',
  icon: 'M4 10a8 8 0 0 1 13-4l3 3m0-5v5h-5M20 14a8 8 0 0 1-13 4l-3-3m0 5v-5h5',
} as const

const neteasePlaybackQualities = [
  autoQuality,
  {
    label: '标准',
    value: 'standard',
    icon: noteIcon,
  },
  {
    label: '较高',
    value: 'higher',
    icon: barIcon,
  },
  {
    label: '极高',
    value: 'exhigh',
    icon: barIcon,
    membership: 'VIP',
  },
  {
    label: '无损',
    value: 'lossless',
    icon: discIcon,
    membership: 'VIP',
  },
  {
    label: 'Hi-Res',
    value: 'hires',
    icon: waveIcon,
    membership: 'VIP',
  },
  { label: '高清臻音', value: 'jyeffect', icon: waveIcon },
  { label: '沉浸环绕声', value: 'sky', icon: waveIcon, membership: '会员' },
  { label: '超清母带', value: 'jymaster', icon: discIcon, membership: '会员' },
  { label: '臻音全景声', value: 'vivid', icon: waveIcon },
  { label: '杜比全景声', value: 'dolby', icon: waveIcon, membership: 'SVIP' },
] as const

const tuneWeaveMusicQualities = [
  { label: '标准音质', value: 'standard', icon: noteIcon },
  { label: '高品音质', value: 'high', icon: barIcon },
  { label: '无损音质', value: 'lossless', icon: discIcon, membership: 'VIP' },
  { label: 'Hi-Res', value: 'hires', icon: waveIcon },
] as const

const qualitiesByPlatform = {
  netease: neteasePlaybackQualities,
  kugou: [
    autoQuality,
    ...tuneWeaveMusicQualities,
    { label: '蝰蛇母带', value: 'master', icon: discIcon },
  ],
  kuwo: [
    autoQuality,
    { label: '流畅音质', value: 'low', icon: noteIcon },
    ...tuneWeaveMusicQualities,
    { label: '黑胶音质', value: 'vinyl', icon: discIcon },
  ],
} as const

// 保留网易云原设置键，新增的两个平台各自记住所选档位。
export const playbackQualityKeys = {
  netease: 'quality',
  kugou: 'kugouQuality',
  kuwo: 'kuwoQuality',
} as const

export const neteaseDownloadQualities = neteasePlaybackQualities.filter(
  option => option.value !== 'auto' && option.value !== 'higher'
)

// 返回平台授权取源所用的档位；本机文件不使用在线音质选项。
export function playbackQualityOptions(
  platform?: MusicPlatform
): readonly PlaybackQualityOption[] {
  return isLinkedMusicPlatform(platform) ? qualitiesByPlatform[platform] : []
}

// 恢复同平台保存的音质，兼容旧版网易云展示名称。
export function normalizePlaybackQuality(
  platform: MusicPlatform,
  value: string
): string {
  if (platform === 'netease' && value === 'FLAC · 16-BIT') return 'lossless'
  if (platform === 'netease' && value === 'FLAC · 24-BIT') return 'hires'
  return (
    playbackQualityOptions(platform).find(
      option => option.value === value || option.label === value
    )?.value ?? 'auto'
  )
}

// 下载沿用独立的档位范围，未知旧偏好回退到默认的极高音质。
export function normalizeDownloadQuality(value: string): string {
  const quality = normalizePlaybackQuality('netease', value)
  return neteaseDownloadQualities.some(option => option.value === quality)
    ? quality
    : 'exhigh'
}

// 仅按音源所属平台解释档位，保留服务端报告的原始码率。
export function playbackQualityLabel(
  platform: MusicPlatform | undefined,
  value: string
): string {
  return (
    playbackQualityOptions(platform).find(option => option.value === value)
      ?.label ?? value
  )
}

// 空播放状态的界面占位，不属于曲库、播放队列或收藏。
export const emptyTrack: Readonly<SourceTrack> = {
  title: '未选择歌曲',
  artist: '',
  album: '',
  dur: 0,
  cover: defaultCover,
  q: '',
  glow: 'rgba(110,140,255,.55)',
}
