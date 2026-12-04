import type { LinkedMusicPlatform } from '@/api'
import type { PlayerSettings } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'
import type { AudioOutputState } from '@/services/player/audio-output'

export interface SettingsSnapshot {
  settings: PlayerSettings
  npOpen: boolean
  track: SourceTrack
  qualityPlatform: LinkedMusicPlatform
  equalizerStatus?: 'active' | 'bypassed' | 'pending' | 'unavailable'
  sleepDeadline?: number | null
  audioOutput?: AudioOutputState
  outputReceipt?: string
  globalShortcutsActive?: boolean
}

export type SettingsSection =
  | 'general'
  | 'audio'
  | 'storage'
  | 'appearance'
  | 'desktop'
  | 'shortcuts'
  | 'about'

export type SettingsAction =
  | {
      kind: 'setting'
      key: keyof PlayerSettings
      value: PlayerSettings[keyof PlayerSettings]
    }
  | { kind: 'panel'; value: boolean }
  | {
      kind: 'apply'
      settings: PlayerSettings
      npOpen: boolean
      sleepChanged?: boolean
      outputRequest?: string
      shortcutsApplied?: boolean
    }
