<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseContextMenu from '@/components/ui/BaseContextMenu.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import TrackPlaybackBars from '@/components/player/TrackPlaybackBars.vue'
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
  selectable?: boolean
  selected?: boolean
}>()
const emit = defineEmits<{ play: []; select: [selected: boolean] }>()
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
  const container = row.value?.parentElement
  const position = row.value && container
    ? Array.from(container.children).indexOf(row.value)
    : -1
  menu.value.open(event, {
    label: `《${props.track.title}》的操作`,
    sections: sections(props.track, () => emit('play')),
    trigger,
    toggleTrigger:
      row.value?.querySelector<HTMLButtonElement>('.context-trigger'),
    fallbackFocus: () => {
      if (!container) return null
      const rows = Array.from(container.children).filter(
        (child): child is HTMLElement =>
          child instanceof HTMLElement &&
          child.matches('.track-table-row')
      )
      const neighbor = rows[Math.min(Math.max(position, 0), rows.length - 1)]
      return (
        neighbor?.querySelector<HTMLButtonElement>(
          '.context-trigger:not(:disabled)'
        ) ??
        neighbor ??
        container
      )
    },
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
      :class="{
        on: active,
        'cursor-pointer': playable,
        'has-selection': selectable,
      }"
      :title="unavailableHint"
      @click="play"
    >
      <!-- 批量选择列停止冒泡，勾选曲目不触发播放。 -->
      <span
        v-if="selectable"
        class="row-select flex items-center justify-center"
        @click.stop
      >
        <BaseCheckbox
          :model-value="selected === true"
          :aria-label="`选择《${track.title}》`"
          @update:model-value="emit('select', $event)"
        />
      </span>
      <span class="num">{{ String(number).padStart(2, '0') }}</span>
      <span class="tt">
        <!-- 始终保留封面，紧凑布局隐藏序号时将标记移到封面中央。 -->
        <CoverThumbnail
          :size="40"
          :src="track.cover"
          alt=""
          loading="lazy"
        />
        <Transition
          name="track-signal"
          :css="state.settings.motion"
        >
          <TrackPlaybackBars
            v-if="active"
            active
          />
        </Transition>
        <span class="min-w-0">
          <BaseButton
            class="track-row-play block w-fit max-w-full border-0 bg-transparent p-0 text-left text-inherit"
            :disabled="!playable"
            :aria-current="active ? 'true' : undefined"
            :aria-description="
              active ? (state.playing ? '正在播放' : '当前曲目') : undefined
            "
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
</style>
