<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import TrackPlaybackBars from '@/components/player/TrackPlaybackBars.vue'
import { usePlayer } from '@/composables/usePlayer'
import { emptyTrack, isLinkedMusicPlatform } from '@/constants/music'
import { collectionRoute, trackArtistNames } from '@/services/player/library'

const props = defineProps<{ fullscreen?: boolean }>()
const emit = defineEmits<{ 'cover-error': [] }>()
const { state, tracks, controller } = usePlayer()
const router = useRouter()
const current = computed(() => tracks[state.idx])
const supportsCollections = computed(
  () =>
    !current.value?.catalog ||
    isLinkedMusicPlatform(current.value.catalog.platform)
)

// 根据正在播放的原曲生成同平台的歌手或专辑入口。
function detailLink(kind: 'artist' | 'album', name: string) {
  return {
    name,
    route: router.resolve(
      collectionRoute(kind, current.value!, state.idx, name)
    ),
  }
}
const artistLinks = computed(() =>
  supportsCollections.value
    ? trackArtistNames(current.value).map(name => detailLink('artist', name))
    : []
)
const albumLink = computed(() => {
  const name = current.value?.album.trim()
  if (
    !supportsCollections.value ||
    !name ||
    name === '—' ||
    name === '未知专辑'
  )
    return
  return detailLink('album', name)
})

// 退出全屏舞台后，以原曲的来源搜索歌名或作品说明。
function searchMetadata(text: string): void {
  const player = controller()
  const track = current.value
  if (!player || !track || !text.trim()) return
  if (props.fullscreen) player.closeStage()
  player.setQuery(text, track.catalog?.platform ?? 'local')
}

// 普通点击保留播放器的导航历史，带修饰键的点击交给链接本身。
function openDetail(
  event: MouseEvent,
  page: 'artist' | 'album',
  path: string
): void {
  const player = controller()
  if (
    !player ||
    event.defaultPrevented ||
    event.button !== 0 ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    event.altKey
  )
    return
  event.preventDefault()
  if (props.fullscreen) player.closeStage()
  player.navigate(page, state.idx, false, path)
}
</script>

<template>
  <component
    v-if="fullscreen"
    :is="albumLink ? 'a' : 'div'"
    class="dock-cover-link size-[44px] shrink-0 rounded-[10px]"
    :href="albumLink?.route.href"
    :aria-label="albumLink && '查看专辑：' + albumLink.name"
    :title="albumLink && '查看专辑：' + albumLink.name"
    @click="albumLink && openDetail($event, 'album', albumLink.route.fullPath)"
  >
    <slot name="cover">
      <CoverThumbnail
        loading="lazy"
        class="dock-cover size-full rounded-[inherit] object-cover"
        data-cover
        :src="current?.cover || emptyTrack.cover"
        :size="44"
        alt="专辑封面"
        @error="emit('cover-error')"
      />
    </slot>
  </component>
  <div
    :class="
      fullscreen ? 'dock-meta max-w-[154px] min-w-0 flex-1' : 'mini-txt min-w-0'
    "
    :inert="!fullscreen && state.stage"
  >
    <b v-if="!current">{{ emptyTrack.title }}</b>
    <template v-else>
      <b :class="{ 'flex items-center gap-2': !fullscreen }">
        <BaseButton
          class="metadata-link block"
          :aria-label="'搜索歌曲：' + current.title"
          :title="'搜索歌曲：' + current.title"
          @click="searchMetadata(current.title)"
        >
          {{ current.title }}
        </BaseButton>
        <Transition
          v-if="!fullscreen"
          name="track-signal"
          :css="state.settings.motion"
        >
          <TrackPlaybackBars
            v-if="state.playing && state.settings.bottomSpectrum"
            active
          />
        </Transition>
      </b>
      <div
        class="metadata-credits flex min-w-0 items-baseline gap-1 text-[12px]"
      >
        <template
          v-for="(artist, index) in artistLinks"
          :key="artist.name"
        >
          <i
            v-if="index"
            class="shrink-0 not-italic"
            aria-hidden="true"
            >/</i
          >
          <a
            class="metadata-link"
            :href="artist.route.href"
            :aria-label="'查看歌手：' + artist.name"
            :title="'查看歌手：' + artist.name"
            @click="openDetail($event, 'artist', artist.route.fullPath)"
            >{{ artist.name }}</a
          >
        </template>
        <i
          v-if="!artistLinks.length && current.artist"
          class="truncate not-italic"
          >{{ current.artist }}</i
        >
        <i
          v-if="current.artist && albumLink"
          class="shrink-0 not-italic"
          aria-hidden="true"
          >·</i
        >
        <a
          v-if="albumLink"
          class="metadata-link"
          :href="albumLink.route.href"
          :aria-label="'查看专辑：' + albumLink.name"
          :title="'查看专辑：' + albumLink.name"
          @click="openDetail($event, 'album', albumLink.route.fullPath)"
          >{{ albumLink.name }}</a
        >
      </div>
      <small
        v-if="current.subtitle"
        class="track-subtitle"
      >
        <BaseButton
          class="metadata-link block"
          :aria-label="'搜索：' + current.subtitle"
          :title="'搜索：' + current.subtitle"
          @click="searchMetadata(current.subtitle)"
        >
          {{ current.subtitle }}
        </BaseButton>
      </small>
    </template>
  </div>
</template>

<style scoped>
.dock-meta b {
  line-height: 18px;
}
.dock-meta .metadata-credits {
  overflow: hidden;
  margin-top: 2px;
  line-height: 16px;
}
.dock-meta .metadata-credits > :first-child:nth-last-child(3) {
  max-width: 54%;
  flex-shrink: 0;
}
.metadata-credits {
  color: rgb(255 255 255 / 65%);
}
.metadata-link {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  padding: 0;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  text-decoration: none;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.metadata-link:hover,
.metadata-link:focus-visible {
  color: white;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.metadata-link:focus-visible,
.dock-cover-link:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}
.dock-cover-link:focus-visible {
  outline-offset: 2px;
}
</style>
