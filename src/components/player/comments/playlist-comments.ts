import type { InjectionKey, Ref } from 'vue'
import type { CatalogPlaylist, MusicPlatform } from '@/api'
import type { CommentCapabilities } from '@/api/comments'

export type PlaylistCommentSource = Pick<CatalogPlaylist, 'platform' | 'id'>
export type PlaylistCommentTarget = PlaylistCommentSource & {
  title: string
  cover?: string
}

export const playlistCommentsKey: InjectionKey<{
  capabilities: Readonly<
    Ref<Partial<Record<MusicPlatform, CommentCapabilities>>>
  >
  target: Readonly<Ref<PlaylistCommentTarget | null>>
  toggle: (event: MouseEvent, target: PlaylistCommentTarget) => void
}> = Symbol('playlist-comments')
