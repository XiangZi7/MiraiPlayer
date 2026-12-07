<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import PlayerQueueMenu from '@/components/player/PlayerQueueMenu.vue'
import PlayerOutputMenu from '@/components/player/PlayerOutputMenu.vue'
import PlayerPlayButton from '@/components/player/PlayerPlayButton.vue'
import PlayerTrackMetadata from '@/components/player/PlayerTrackMetadata.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { computed, toRefs } from 'vue'
import { usePlayer } from '@/composables/usePlayer'
import { platformAccountPlatforms } from '@/composables/useCatalogCapabilities'
import {
  emptyTrack,
  isLinkedMusicPlatform,
  playbackQualityKeys,
  playbackQualityLabel,
  playbackQualityOptions,
} from '@/constants/music'
import { platformNames } from '@/services/player/catalog'
import {
  tuneWeaveAccounts,
  tuneWeaveDesktop,
} from '@/services/player/tuneweave-session'
import { formatSize } from '@/utils/format'

defineProps<{ trackCommentsAvailable: boolean; trackCommentsOpen: boolean }>()
const emit = defineEmits<{ 'track-comments': [event: MouseEvent] }>()
const { state, tracks, qualityPlatform, setSetting, controller } = usePlayer()
const { settings, stage } = toRefs(state)
const current = computed(() => tracks[state.idx])

// 已选曲目以其音源为准，未选曲目时使用当前账号对应的平台。
const sourcePlatform = computed(() => {
  const platform = current.value
    ? current.value.catalog?.platform
    : qualityPlatform.value
  return isLinkedMusicPlatform(platform) ? platform : undefined
})
const qualityPlatformName = computed(() =>
  sourcePlatform.value ? platformNames[sourcePlatform.value] : undefined
)
const needsPlaybackAccount = computed(() => {
  const platform = sourcePlatform.value
  return (
    !!platform &&
    platform !== 'netease' &&
    (!tuneWeaveDesktop || !tuneWeaveAccounts[platform])
  )
})
const supportsQuality = computed(() => !!sourcePlatform.value)
const qualityValue = computed(() => {
  const platform = sourcePlatform.value
  if (!platform) return ''
  return needsPlaybackAccount.value
    ? 'auto'
    : state.settings[playbackQualityKeys[platform]]
})
const qualityLabel = computed(() =>
  current.value?.catalog?.platform === 'qq'
    ? 'QQ 音乐试听'
    : current.value?.catalog?.platform === 'bilibili'
      ? 'B 站公开音频'
      : current.value?.catalog?.platform === 'migu'
        ? '咪咕音乐公开音频'
        : current.value?.catalog?.platform === 'soda'
          ? '汽水音乐'
          : qualityPlatformName.value
            ? `${qualityPlatformName.value}播放音质`
            : '本地音频音质'
)
const qualityContext = computed(() => {
  const source = current.value?.catalog
  return source
    ? [source.platform, source.id, source.kugouAlbumAudioId].join(':')
    : ''
})
const actualLabel = computed(() =>
  playbackQualityLabel(current.value?.catalog?.platform, state.actualQuality)
)
const sourceQualities = computed(
  () => current.value?.catalog?.playbackQualities
)
const qualityDisplay = computed(() => {
  if (
    current.value?.catalog?.platform === 'soda' &&
    state.catalogStatus === 'preview'
  )
    return '试听'
  if (actualLabel.value) return actualLabel.value
  if (state.audioLoading) return '切换中'
  if (state.catalogStatus === 'unavailable' || state.catalogStatus === 'error')
    return '不可用'
  if (current.value?.catalog?.platform === 'qq') return '试听'
  if (current.value?.catalog?.platform === 'bilibili') return '公开音频'
  if (current.value?.catalog?.platform === 'migu') return '公开音频'
  if (current.value?.catalog?.platform === 'soda')
    return state.catalogStatus === 'full' ? '公开音频' : '汽水音乐'
  if (!supportsQuality.value) return '本地音频'
  if (current.value && state.catalogStatus) return '未确认'
})
const qualitySelection = computed(() => {
  if (state.actualQuality) return state.actualQuality
  if (qualityDisplay.value) return ''
  return qualityOptions.value.some(
    option => option.value === qualityValue.value
  )
    ? qualityValue.value
    : 'auto'
})
const preview = computed(() => state.catalogStatus === 'preview')
const actualDuration = computed(
  () =>
    state.streamDuration ||
    (state.catalogStatus === 'full' ? current.value?.dur : undefined)
)
const actualSize = computed(() =>
  estimateSize(actualDuration.value, state.actualBitrateKbps)
)
const qualityOptions = computed(() =>
  playbackQualityOptions(sourcePlatform.value)
    .filter(
      option =>
        !current.value ||
        option.value === 'auto' ||
        option.value === state.actualQuality ||
        sourceQualities.value?.[option.value]?.available === true
    )
    .map(option => {
      const active = option.value === state.actualQuality
      const source = sourceQualities.value?.[option.value]
      const bitrate = active ? state.actualBitrateKbps : source?.bitrateKbps
      const estimated = active
        ? actualSize.value
        : estimateSize(current.value?.dur, bitrate)
      const size =
        (!active || !preview.value) &&
        source?.available === true &&
        validSize(source.sizeBytes)
          ? formatSize(source.sizeBytes)
          : ''
      const estimate = estimated
        ? `${active && preview.value ? '试听约' : '约'} ${estimated}`
        : ''
      const detail =
        option.value === 'auto'
          ? ''
          : (active ? estimate || size : size || estimate) ||
            (bitrate ? `${bitrate} kbps` : '')
      return {
        ...option,
        disabled: option.value !== 'auto' && needsPlaybackAccount.value,
        badge: option.membership,
        detail,
        title: [option.label, option.membership, detail]
          .filter(Boolean)
          .join(' · '),
      }
    })
)
const accountInstruction = computed(() => {
  const platform = sourcePlatform.value
  return needsPlaybackAccount.value &&
    platform &&
    platformAccountPlatforms.value.includes(platform)
    ? `连接${qualityPlatformName.value}账号后可切换档位`
    : ''
})
const qualityHint = computed(() => {
  const bitrate = state.actualBitrateKbps
    ? `${state.actualBitrateKbps} kbps`
    : ''
  const data = actualSize.value
    ? `${preview.value ? '试听流量' : '音源流量'}约 ${actualSize.value}`
    : ''
  return [
    qualityDisplay.value || qualityLabel.value,
    bitrate !== actualLabel.value ? bitrate : '',
    data,
    accountInstruction.value,
  ]
    .filter(Boolean)
    .join(' · ')
})

// 平台返回的字节数必须为正数才用于显示音源大小。
function validSize(bytes: number | null | undefined): bytes is number {
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0
}

// 按音源码率和时长估算音频数据量，缺少任意一项时交给平台确认。
function estimateSize(
  duration: number | undefined,
  bitrate: number | null | undefined
): string {
  if (!validSize(duration) || !validSize(bitrate)) return ''
  return formatSize((duration * bitrate * 1000) / 8)
}

// 保存当前平台的音质偏好；已保存的档位可在曲目资料补齐后重新请求。
function selectPlaybackQuality(value: string): void {
  const platform = sourcePlatform.value
  if (
    !platform ||
    !qualityOptions.value.some(
      option => option.value === value && !option.disabled
    )
  )
    return
  const key = playbackQualityKeys[platform]
  if (
    current.value &&
    value !== 'auto' &&
    state.settings[key] === value &&
    state.actualQuality !== value
  ) {
    controller()?.reloadPlayback()
    return
  }
  setSetting(key, value)
}
</script>

<template>
  <!-- 原稿迁移区：结构、类名、图标、文案与交互钩子直接保留。 -->
  <div
    class="win-bottom relative z-[4] grid h-[72px] flex-none grid-cols-[minmax(200px,1fr)_auto_minmax(295px,1fr)] items-center gap-[14px] p-[10px_18px_8px]"
  >
    <div class="mini flex min-w-[0] items-center gap-[11px]">
      <BaseButton
        class="mini-cover h-[48px] w-[48px] flex-none overflow-hidden rounded-[11px] border-none bg-none p-0"
        data-stage-toggle
        :aria-busy="state.stageLoading || undefined"
        aria-label="打开全屏播放页"
        title="打开全屏播放"
        ><CoverThumbnail
          :src="current?.cover || emptyTrack.cover"
          :size="48"
          loading="lazy"
          data-cover
          alt="专辑封面"
      /></BaseButton>
      <!-- 底栏曲目信息以独立入口呈现，封面和红心各自保留原有操作。 -->
      <PlayerTrackMetadata />
      <BaseButton
        class="heart grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
        data-like
        aria-label="收藏"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
        >
          <path
            d="M12 20.7C6.4 17 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4 1 4.4 2.6C13 6 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7.1-9 10.8z"
          /></svg
      ></BaseButton>
    </div>
    <div class="center-ctl flex min-w-[0] flex-col gap-[2px] self-center">
      <div class="controls flex items-center justify-center gap-[8px]">
        <BaseButton
          class="ctl small grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
          data-shuffle
          aria-label="随机播放"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5" /></svg
        ></BaseButton>
        <BaseButton
          class="ctl grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
          data-prev
          aria-label="上一首"
          ><svg
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M7 5h2.5v14H7zM19 5v14L9.5 12z" /></svg
        ></BaseButton>
        <PlayerPlayButton
          class="playbtn relative grid h-[48px] w-[48px] flex-none place-items-center rounded-full border-none"
        />
        <BaseButton
          class="ctl grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
          data-next
          aria-label="下一首"
          ><svg
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M14.5 5H17v14h-2.5zM5 5v14l9.5-7z" /></svg
        ></BaseButton>
        <BaseButton
          class="ctl small grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
          data-repeat
          aria-label="循环播放"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="M17 1l4 4-4 4" />
            <path d="M3 11V9a4 4 0 014-4h14M7 23l-4-4 4-4" />
            <path d="M21 13v2a4 4 0 01-4 4H3" /></svg
        ></BaseButton>
      </div>
    </div>
    <div class="right-ctl flex flex-wrap items-center justify-end gap-[6px]">
      <BaseChoiceMenu
        :label="qualityLabel"
        :hint="qualityHint"
        :value="qualitySelection"
        :display-value="qualityDisplay"
        :context-key="qualityContext"
        :enabled="supportsQuality && !stage"
        :motion="settings.motion"
        :options="qualityOptions"
        above
        @select="selectPlaybackQuality"
      />
      <BaseButton
        v-if="trackCommentsAvailable"
        class="ctl small grid size-9 flex-none cursor-pointer place-items-center rounded-full border-none bg-transparent text-inherit hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/75 aria-expanded:bg-white/10"
        :class="{
          on: trackCommentsOpen,
          'transition-colors duration-150 motion-reduce:transition-none':
            settings.motion,
        }"
        data-track-comments-trigger
        aria-label="歌曲评论"
        aria-haspopup="dialog"
        aria-controls="track-comments-panel"
        :aria-expanded="trackCommentsOpen"
        title="歌曲评论"
        @click.stop="emit('track-comments', $event)"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="M20 11.5c0 4-3.6 7.3-8 7.3-1.1 0-2.1-.2-3-.5L4 20l1.4-4.1A6.9 6.9 0 0 1 4 11.5c0-4 3.6-7.3 8-7.3s8 3.3 8 7.3ZM8.5 10h7m-7 3.2h4.5"
          />
        </svg>
      </BaseButton>
      <!-- 底栏队列：从当前按钮上方弹出，不改变全屏或页面状态。 -->
      <PlayerQueueMenu />
      <PlayerOutputMenu above />
      <BaseButton
        class="ctl small grid h-[36px] w-[36px] flex-none place-items-center rounded-full border-none bg-transparent text-inherit"
        data-volbtn
        aria-label="音量 70% — 点击静音"
        title="音量 70% — 点击静音"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M11 5L6 9H3v6h3l5 4z" />
          <path d="M15.5 8.5a5 5 0 010 7" />
          <path d="M18.6 5.4a9.5 9.5 0 010 13.2" /></svg
      ></BaseButton>
      <input
        type="range"
        class="vol"
        min="0"
        max="100"
        value="70"
        aria-label="音量"
        style="--p: 70%"
      />
      <span
        class="vol-tip pointer-events-none absolute z-[7] rounded-[8px] p-[5px_8px] font-mono text-[10.5px] leading-[1] font-bold tracking-[.02em] whitespace-nowrap text-white opacity-[0]"
        data-vol-tip
        aria-hidden="true"
        >70%</span
      >
    </div>
    <div
      class="prow edge-prow top-[0] right-[18px] left-[18px] z-[6] flex h-[15px] items-center gap-[10px] p-0 font-mono text-[9.5px]"
    >
      <span
        class="cur"
        data-cur
        >0:00</span
      ><input
        type="range"
        data-seek
        min="0"
        max="1000"
        value="0"
        aria-label="播放进度"
      /><span
        class="dur"
        data-dur
        >0:00</span
      ><span
        class="seek-tip pointer-events-none absolute bottom-[19px] left-[50%] rounded-[8px] p-[6px_9px] font-mono text-[10.5px] leading-[1] font-bold tracking-[.02em] whitespace-nowrap text-white opacity-[0]"
        data-seek-tip
        aria-hidden="true"
        >0:00 / 0:00</span
      >
    </div>
    <canvas
      v-show="settings.bottomSpectrum"
      class="player-spectrum pointer-events-none absolute inset-x-0 bottom-0 z-0 h-[14px] w-full"
      data-spectrum
      aria-hidden="true"
    />
  </div>
</template>
