<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseContextMenu from '@/components/ui/BaseContextMenu.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { useTrackContext } from '@/components/player/track-context'
import { usePlayer } from '@/composables/usePlayer'
import { collectionRoute, trackArtistNames } from '@/services/player/library'
import { isPlayableTrack } from '@/services/player/local-audio'
import { isLinkedMusicPlatform } from '@/constants/music'
import type { SourceTrack } from '@/types/prototype'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  track: SourceTrack
  number: number
  active: boolean
}>()
const emit = defineEmits<{ play: [] }>()
const { state, tracks, controller } = usePlayer()
const router = useRouter()
const menu = useTemplateRef<InstanceType<typeof BaseContextMenu>>('menu')
const row = useTemplateRef<HTMLElement>('row')
const { sections } = useTrackContext()
const playable = computed(() => isPlayableTrack(props.track))
const unavailableHint = computed(() => {
  if (playable.value) return undefined
  if (props.track.catalog?.metadataUnavailable)
    return '音乐平台暂未返回曲目信息'
  return props.track.localAudio ? '本机音频不可用' : '已登记曲目信息，暂无音源'
})
const localIndex = computed(() =>
  props.track.catalog ? undefined : tracks.indexOf(props.track)
)
const supportsCollections = computed(
  () =>
    !props.track.catalog || isLinkedMusicPlatform(props.track.catalog.platform)
)
const artistLinks = computed(() =>
  localIndex.value === -1 || !supportsCollections.value
    ? []
    : trackArtistNames(props.track).map(name => ({
        name,
        route: router.resolve(
          collectionRoute('artist', props.track, localIndex.value ?? 0, name)
        ),
      }))
)
const albumLink = computed(() => {
  const name = props.track.album.trim()
  if (
    localIndex.value === -1 ||
    !supportsCollections.value ||
    !name ||
    name === '—' ||
    name === '未知专辑'
  )
    return
  return {
    name,
    route: router.resolve(
      collectionRoute('album', props.track, localIndex.value ?? 0, name)
    ),
  }
})

// 行内空白、封面和标题交给上层播放，保留所在列表的队列顺序。
function play(): void {
  if (playable.value) emit('play')
}

// 进入署名对应的详情页，并让组合键继续使用浏览器的链接操作。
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
  player.navigate(page, localIndex.value, false, path)
}

// 右键、键盘菜单键和更多按钮共用歌曲操作与焦点恢复。
function openMenu(event: MouseEvent | KeyboardEvent): void {
  if (!menu.value?.handles(event)) return
  const control =
    event.target instanceof Element
      ? event.target.closest<HTMLElement>('button:enabled, a[href]')
      : null
  const trigger =
    control ?? row.value?.querySelector<HTMLButtonElement>('button:enabled')
  if (!trigger) return
  menu.value.open(event, {
    label: `《${props.track.title}》的操作`,
    sections: sections(props.track, () => emit('play')),
    trigger,
    toggleTrigger:
      row.value?.querySelector<HTMLButtonElement>('.context-trigger'),
  })
}
</script>

<template>
  <!-- 曲目行同时用于在线搜索和曲库，点击交给上层选择播放队列。 -->
  <div
    ref="row"
    class="track-table-row grid min-w-0 items-center rounded-[12px]"
    @keydown="openMenu"
    @contextmenu="openMenu"
  >
    <div
      class="trow track-table-columns min-h-[52px] w-full items-center py-[7px] text-left text-[13px] text-inherit"
      :class="{ on: active, 'cursor-pointer': playable }"
      :title="unavailableHint"
      @click="play"
    >
      <span class="num">{{ String(number).padStart(2, '0') }}</span>
      <span class="tt">
        <!-- 正在播放的行：封面位换绿色均衡器条，与效果图一致；暂停时仍显示封面。 -->
        <span
          v-if="active && state.playing"
          class="row-eq"
          :class="{ 'row-eq-static': !state.settings.motion }"
          aria-hidden="true"
          ><i /><i /><i /><i /><i
        /></span>
        <CoverThumbnail
          v-else
          :size="40"
          :src="track.cover"
          alt=""
          loading="lazy"
        />
        <span class="min-w-0">
          <BaseButton
            class="track-row-play block w-fit max-w-full border-0 bg-transparent p-0 text-left text-inherit"
            :disabled="!playable"
            :aria-current="active ? 'true' : undefined"
            :aria-label="`播放《${track.title}》`"
            @click.stop="play"
          >
            <b :title="track.title">{{ track.title }}</b>
            <small
              v-if="track.subtitle"
              class="track-subtitle"
              :title="track.subtitle"
              >{{ track.subtitle }}</small
            >
          </BaseButton>
          <span class="track-row-artists flex min-w-0 items-baseline gap-1">
            <template v-if="artistLinks.length">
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
                  class="track-row-link"
                  :href="artist.route.href"
                  :aria-label="'查看歌手：' + artist.name"
                  :title="artist.name"
                  @click.stop="
                    openDetail($event, 'artist', artist.route.fullPath)
                  "
                  >{{ artist.name }}</a
                >
              </template>
            </template>
            <i
              v-else
              class="truncate not-italic"
              :title="track.artist"
              >{{ track.artist }}</i
            >
            <slot name="after-artist" />
          </span>
        </span>
      </span>
      <span
        class="alb"
        :title="track.album"
      >
        <a
          v-if="albumLink"
          class="track-row-link block w-fit max-w-full"
          :href="albumLink.route.href"
          :aria-label="'查看专辑：' + albumLink.name"
          @click.stop="openDetail($event, 'album', albumLink.route.fullPath)"
          >{{ albumLink.name }}</a
        >
        <template v-else>{{ track.album }}</template>
      </span>
      <span class="dur">{{ track.dur ? formatTime(track.dur) : '—' }}</span>
    </div>
    <BaseButton
      class="context-trigger mr-1 grid size-7 cursor-pointer place-items-center rounded-md text-white/65 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-white/70"
      :class="{
        'transition-colors duration-150 motion-reduce:transition-none':
          state.settings.motion,
      }"
      :aria-label="`《${track.title}》的更多操作`"
      aria-haspopup="menu"
      :aria-expanded="!!menu?.activeToggleTrigger"
      title="更多操作"
      @click="openMenu"
    >
      <svg
        viewBox="0 0 20 20"
        fill="currentColor"
        class="size-4"
        aria-hidden="true"
      >
        <circle
          cx="4"
          cy="10"
          r="1.35"
        />
        <circle
          cx="10"
          cy="10"
          r="1.35"
        />
        <circle
          cx="16"
          cy="10"
          r="1.35"
        />
      </svg>
    </BaseButton>
    <BaseContextMenu
      ref="menu"
      :motion="state.settings.motion"
    />
  </div>
</template>

<style scoped>
.track-row-link {
  min-width: 0;
  overflow: hidden;
  border-radius: 2px;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.track-row-link:hover,
.track-row-link:focus-visible {
  color: white;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.track-row-link:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: -2px;
}

/* 播放行均衡器：五根绿色竖条在封面位跳动，只动 transform；关动效时静止定格。 */
.row-eq {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  gap: 3px;
  padding-bottom: 8px;
}
.row-eq i {
  width: 4px;
  border-radius: 2px;
  background: #3ddc84;
}
.row-eq i:nth-child(1) {
  height: 45%;
}
.row-eq i:nth-child(2) {
  height: 80%;
}
.row-eq i:nth-child(3) {
  height: 60%;
}
.row-eq i:nth-child(4) {
  height: 95%;
}
.row-eq i:nth-child(5) {
  height: 55%;
}
@media (prefers-reduced-motion: no-preference) {
  .row-eq:not(.row-eq-static) i {
    animation: row-eq-bounce 0.9s ease-in-out infinite alternate;
    transform-origin: bottom;
  }
  .row-eq i:nth-child(2) {
    animation-delay: 0.15s;
  }
  .row-eq i:nth-child(3) {
    animation-delay: 0.3s;
  }
  .row-eq i:nth-child(4) {
    animation-delay: 0.45s;
  }
  .row-eq i:nth-child(5) {
    animation-delay: 0.6s;
  }
}
@keyframes row-eq-bounce {
  from {
    transform: scaleY(0.45);
  }
  to {
    transform: scaleY(1);
  }
}
</style>
