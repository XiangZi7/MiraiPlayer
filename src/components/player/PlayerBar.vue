<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import PlayerQueueMenu from '@/components/player/PlayerQueueMenu.vue'
import PlayerOutputMenu from '@/components/player/PlayerOutputMenu.vue'
import PlayerPlayButton from '@/components/player/PlayerPlayButton.vue'
import PlayerTrackMetadata from '@/components/player/PlayerTrackMetadata.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { computed, reactive, toRefs, watch } from 'vue'
import { usePlayer } from '@/composables/usePlayer'
import { platformAccountPlatforms } from '@/composables/useCatalogCapabilities'
import {
  defaultCover,
  emptyTrack,
  isLinkedMusicPlatform,
  playbackQualityKeys,
  playbackQualityLabel,
  playbackQualityOptions,
} from '@/constants/music'
import { artworkColor } from '@/services/player/artwork-color'
import { platformNames } from '@/services/player/catalog'
import {
  tuneWeaveAccounts,
  tuneWeaveDesktop,
} from '@/services/player/tuneweave-session'
import { formatSize } from '@/utils/format'

const props = defineProps<{
  trackCommentsAvailable: boolean
  trackCommentsOpen: boolean
  fullscreen?: boolean
}>()
const emit = defineEmits<{ 'track-comments': [event: MouseEvent] }>()
const { state, tracks, qualityPlatform, setSetting, controller } = usePlayer()
const { settings, stage } = toRefs(state)
const current = computed(() => tracks[state.idx])
const backdrop = reactive({
  /** 当前封面的主色，取不到时让底栏直接透出窗口背景。 */
  tint: '',
})

// 与频谱共用封面取色缓存，等待新颜色时保留旧色，忽略快速切歌后迟到的结果。
watch(
  () => (props.fullscreen ? undefined : current.value?.cover),
  async (cover, _, onCleanup) => {
    if (!cover || cover === defaultCover) {
      backdrop.tint = ''
      return
    }
    let active = true
    onCleanup(() => {
      active = false
    })
    const rgb = await artworkColor(cover, document)
    if (active) backdrop.tint = rgb ? `rgb(${rgb.join(' ')})` : ''
  },
  { immediate: true }
)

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
// 播客和 MusicKit 由来源控制音质，区分本地文件。
const listeningLabel = computed(() =>
  current.value?.listening?.kind === 'podcast'
    ? '播客'
    : current.value?.listening?.kind === 'apple'
      ? 'Apple Music'
      : ''
)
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
            : listeningLabel.value || '本地音频音质'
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
  if (!supportsQuality.value) return listeningLabel.value || '本地音频'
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
  <!-- 两侧等宽，中间控制组始终以窗口中心对齐。 -->
  <div
    class="player-bar relative grid flex-none grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center"
    :class="[
      fullscreen
        ? 'fs-dock-main gap-2.5'
        : 'win-bottom z-4 h-(--player-bar-height) gap-3.5 px-[23px] max-[1150px]:gap-2 max-[1150px]:px-4',
      { 'bar-calm': !settings.motion },
    ]"
    :style="{ '--bar-artwork': backdrop.tint || undefined }"
  >
    <div
      class="mini flex min-w-0 items-center gap-[13px] max-[1150px]:gap-2.5"
      :class="{ 'dock-left': fullscreen }"
    >
      <BaseButton
        v-if="!fullscreen"
        class="mini-cover size-13 flex-none overflow-hidden rounded-xl max-[1000px]:size-12"
        data-stage-toggle
        :aria-busy="state.stageLoading || undefined"
        aria-label="打开全屏播放页"
        title="打开全屏播放"
      >
        <CoverThumbnail
          class="size-full object-cover"
          :src="current?.cover || emptyTrack.cover"
          :size="52"
          loading="lazy"
          data-cover
          alt="专辑封面"
        />
      </BaseButton>
      <PlayerTrackMetadata :fullscreen="fullscreen">
        <template
          v-if="$slots.cover"
          #cover
          ><slot name="cover"
        /></template>
      </PlayerTrackMetadata>
      <div class="flex shrink-0 items-center gap-0.5">
        <BaseButton
          class="heart"
          icon="heart"
          data-like
          aria-label="收藏"
        />
        <BaseButton
          v-if="trackCommentsAvailable"
          class="ctl"
          icon="message-circle-more"
          data-track-comments-trigger
          aria-label="歌曲评论"
          aria-haspopup="dialog"
          aria-controls="track-comments-panel"
          :aria-expanded="trackCommentsOpen"
          title="歌曲评论"
          @click.stop="emit('track-comments', $event)"
        />
      </div>
    </div>
    <div class="center-ctl">
      <div
        :class="{ 'dock-controls': fullscreen }"
        class="controls flex items-center justify-center gap-2.5 max-[1150px]:gap-1.5 max-[1000px]:gap-1"
      >
        <BaseButton
          class="ctl small"
          icon="shuffle"
          data-shuffle
          aria-label="随机播放"
        />
        <BaseButton
          class="ctl"
          icon="skip-back"
          data-prev
          aria-label="上一首"
          title="上一首"
        />
        <PlayerPlayButton
          class="playbtn relative grid size-[46px] flex-none place-items-center rounded-full"
        />
        <BaseButton
          class="ctl"
          icon="skip-forward"
          data-next
          data-next-title
          aria-label="下一首"
          title="下一首"
        />
        <BaseButton
          class="ctl small"
          icon="repeat"
          data-repeat
          aria-label="循环播放"
        />
      </div>
    </div>
    <div
      :class="{ 'dock-right': fullscreen }"
      class="right-ctl flex min-w-0 items-center justify-end gap-1.5 max-[1150px]:gap-[3px]"
    >
      <!-- 读数由媒体时钟直接更新，收窄时仍可在进度条上查看时间。 -->
      <div
        v-if="!fullscreen"
        class="bar-clock mr-3.5 flex shrink-0 items-center gap-1.5 text-xs font-semibold tracking-[.04em] whitespace-nowrap text-white/90 tabular-nums max-[1150px]:mr-2 max-[1150px]:gap-1 max-[1150px]:text-[11px] max-[1000px]:hidden"
      >
        <span data-cur>00:00</span>
        <span class="text-white/40">/</span>
        <span
          class="text-white/65"
          data-dur
          >00:00</span
        >
      </div>
      <BaseChoiceMenu
        class="bar-quality"
        trigger-icon="audio-lines"
        :label="qualityLabel"
        :hint="qualityHint"
        :value="qualitySelection"
        :display-value="qualityDisplay"
        :context-key="qualityContext"
        :enabled="supportsQuality && !!fullscreen === stage"
        :motion="settings.motion"
        :options="qualityOptions"
        above
        @select="selectPlaybackQuality"
      />
      <slot name="queue"><PlayerQueueMenu /></slot>
      <!-- 音量键左击静音，右击打开输出设备菜单。 -->
      <PlayerOutputMenu above />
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
        class="vol-tip pointer-events-none absolute z-7 rounded-lg px-2 py-[5px] font-mono text-[10.5px] leading-none font-bold tracking-[.02em] whitespace-nowrap text-white opacity-0"
        data-vol-tip
        aria-hidden="true"
        >70%</span
      >
    </div>
    <div
      v-if="!fullscreen"
      class="prow edge-prow absolute inset-x-0 top-0 z-9 flex h-[22px] -translate-y-1/2 items-center"
    >
      <input
        type="range"
        data-seek
        min="0"
        max="1000"
        value="0"
        aria-label="播放进度"
      />
      <span
        class="seek-tip pointer-events-none absolute bottom-[19px] left-1/2 rounded-lg px-[9px] py-1.5 font-mono text-[10.5px] leading-none font-bold tracking-[.02em] whitespace-nowrap text-white opacity-0"
        data-seek-tip
        aria-hidden="true"
        >00:00 / 00:00</span
      >
    </div>
    <canvas
      v-if="!fullscreen"
      v-show="settings.bottomSpectrum"
      class="player-spectrum pointer-events-none absolute inset-x-0 bottom-0 z-0 h-[14px] w-full"
      data-spectrum
      aria-hidden="true"
    />
  </div>
</template>
