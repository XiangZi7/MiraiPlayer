import { inject, type ComputedRef, type InjectionKey } from 'vue'
import type { CatalogTrack, LinkedMusicPlatform, MusicPlatform } from '@/api'
import type { SourcePlayer, SourceTrack } from '@/types/prototype'
import type { PlayerPage, PlayerState, PlayerSettings } from '@/stores/player'

export interface PlayerController extends SourcePlayer {
  bind(): void
  refresh(): void
  navigate(
    page: PlayerPage,
    index?: number,
    fromRoute?: boolean,
    path?: string
  ): void
  selectTrack(index: number, autoplay?: boolean, direction?: number): void
  selectQueuePosition(position: number, direction?: number): void
  openStage(trigger?: HTMLElement): void
  closeStage(): void
  /** 与进度条使用同一播放时长，未确定的试听时长返回零。 */
  currentDuration(): number
  /** 舞台布局变化后，只对齐当前唱句和可视歌词分组。 */
  alignStageLyrics(): void
  /** 仅为当前曲目重新请求歌词，不重启音频管线。 */
  retryStageLyrics(): void
  /** 本次播放使用用户选择的本地 LRC，不写入平台歌词缓存。 */
  importStageLyrics(file: File): Promise<void>
  reloadPlayback(resume?: boolean): void
  setOutputDevice(device: string): Promise<boolean>
  playTracks(indices: number[], index: number): void
  playOrderedTracks(indices: number[], position: number): void
  startPrivateFm(songs: CatalogTrack[]): boolean
  stopPrivateFm(): void
  setQuery(query: string, songPlatform?: MusicPlatform | 'local'): void
  playSmart(): void
  smartList(day?: string): number[]
  playNext(index: number, position?: number): void
  moveQueue(from: number, to: number): void
  removeQueue(index: number, position?: number): void
  undoQueueRemoval(): number | undefined
  render(): void
  addUploadToLibrary(index?: number): void
}

export interface PlayerContext {
  state: PlayerState
  tracks: SourceTrack[]
  qualityPlatform: ComputedRef<LinkedMusicPlatform>
  controller: () => PlayerController | undefined
  setSetting: <K extends keyof PlayerSettings>(
    key: K,
    value: PlayerSettings[K]
  ) => void
  setNowPlaying: (open: boolean) => void
  /** 侧栏和歌单详情共用主窗口的本机移除确认。 */
  requestPlaylistRemoval?: (id: string) => void
  requestOutputDevice?: () => void
}

export const playerKey: InjectionKey<PlayerContext> = Symbol('player')

// 页面和公共播放器组件读取同一个 Pinia 状态与原稿控制器。
export function usePlayer(): PlayerContext {
  const player = inject(playerKey)
  if (!player) throw new Error('播放器组件必须位于 PlayerLayout 内。')
  return player
}
