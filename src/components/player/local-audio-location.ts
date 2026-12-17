import { isTauri } from '@tauri-apps/api/core'
import { reactive } from 'vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { relocateLocalAudio } from '@/services/player/local-audio'
import { usePlayerStore } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'

const location = reactive({
  /** 等待原生选择器或索引提交的曲目，菜单和侧栏共用。 */
  activeId: null as string | null,
})

// 提供歌曲菜单和正在播放侧栏共用的一次性授权入口。
export function useLocalAudioLocation() {
  const { state, tracks, controller } = usePlayer()
  const { registerLocalTracks, savePreferences } = usePlayerStore()

  // 目录已失效或播放刚刚确认失败时提供入口，原生会再次验证当前文件。
  function canRelocate(track: SourceTrack | undefined): boolean {
    const source = track?.localAudio
    return (
      !!source &&
      isTauri() &&
      (!source.available ||
        (state.catalogStatus === 'error' &&
          tracks[state.idx]?.localAudio?.localId === source.localId))
    )
  }

  // 只合并原生确认的稳定 ID，保持队列和进度，完成后等待用户主动播放。
  async function relocate(track: SourceTrack | undefined): Promise<void> {
    const id = track?.localAudio?.localId
    if (!id || location.activeId || !canRelocate(track)) return
    location.activeId = id
    try {
      const result = await relocateLocalAudio(id)
      if (!result) return
      if (result.id !== id || !result.available)
        throw new Error('无法确认重新定位的本机文件。')
      registerLocalTracks([result])
      if (
        tracks[state.idx]?.localAudio?.localId === id &&
        state.catalogStatus === 'error'
      )
        state.catalogStatus = null
      const saved = savePreferences()
      controller()?.refresh()
      if (saved) notify('已重新定位本机音频。')
    } catch (error) {
      notify(
        error instanceof Error ? error.message : '无法重新定位本机音频。',
        'error'
      )
    } finally {
      location.activeId = null
    }
  }

  return { location, canRelocate, relocate }
}
