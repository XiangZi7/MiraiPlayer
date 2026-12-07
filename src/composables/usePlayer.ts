import { inject, type ComputedRef, type InjectionKey } from 'vue'
import type { CatalogTrack, LinkedMusicPlatform, MusicPlatform } from '@/api'
import type { SourcePlayer, SourceTrack } from '@/types/prototype'
import type { PlayerPage, PlayerState, PlayerSettings } from '@/stores/player'
import type { StageSpectrumListener } from '@/services/player/spectrum'
import type { StageLyricRange } from '@/services/player/stage-practice'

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
  /** 舞台布局变化后，只对齐当前唱句和可视歌词分组。 */
  alignStageLyrics(): void
  /** 复用当前播放链提供舞台的真实音频分析帧。 */
  subscribeStageSpectrum(listener: StageSpectrumListener): () => void
  /** 定位当前媒体时间轴上的位置。 */
  seekStage(seconds: number): void
  /** 取得指定歌词行已校准的实际音频起止时间。 */
  getStageLyricRange(index: number): StageLyricRange | null
  /** 按曲目校准原文、译文和罗马音的统一时间轴。 */
  setStageLyricOffset(offsetMs: number): void
  /** 记录或移除当前曲目内按秒定位的时间书签。 */
  addStageBookmark(): void
  removeStageBookmark(seconds: number): void
  /** 在当前媒体位置设置 A 点或 B 点。 */
  setStageLoopPoint(point: 'start' | 'end'): void
  /** 从整曲波形选择一个实际可播放的循环区间。 */
  setStageLoopRange(start: number, end: number): void
  /** 循环指定歌词行或当前同步句，重复操作取消循环。 */
  loopStageLyric(index?: number): void
  clearStageLoop(): void
  /** 对当前曲目重新发起歌词请求。 */
  retryStageLyrics(): void
  reloadPlayback(resume?: boolean): void
  setOutputDevice(device: string): Promise<boolean>
  playTracks(indices: number[], index: number): void
  playOrderedTracks(indices: number[], position: number): void
  startRadio(index?: number): void
  startPrivateFm(songs: CatalogTrack[]): boolean
  toggleRadio(): void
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
  requestOutputDevice?: () => void
}

export const playerKey: InjectionKey<PlayerContext> = Symbol('player')

// 页面和公共播放器组件读取同一个 Pinia 状态与原稿控制器。
export function usePlayer(): PlayerContext {
  const player = inject(playerKey)
  if (!player) throw new Error('播放器组件必须位于 PlayerLayout 内。')
  return player
}
