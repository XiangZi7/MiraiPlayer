import type { SourcePlayerOptions, SourceTrack } from '@/types/prototype'
import type { PlayerPage, PlayerState } from '@/stores/player'
import type { PlayerController } from '@/composables/usePlayer'
import type { CatalogTrack } from '@/api'
export function mountSourcePlayer(
  root: HTMLElement,
  options: SourcePlayerOptions & {
    state: PlayerState
    tracks: SourceTrack[]
    registerCatalogTracks: (tracks: CatalogTrack[]) => number[]
    toggleFavorite: (index: number) => Promise<void>
    onNavigate: (page: PlayerPage, index: number, path?: string) => void
    currentPath: () => string
    detailName?: () => string | undefined
  }
): PlayerController
