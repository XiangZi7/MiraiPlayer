<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  useTemplateRef,
  watch,
} from 'vue'
import { useRoute } from 'vue-router'
import { Icon } from '@iconify/vue/offline'
import { getCatalogTrack } from '@/api'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { uiIcons } from '@/components/ui/icon-data'
import {
  defaultCover,
  neteaseDownloadQualities,
  playbackQualityLabel,
} from '@/constants/music'
import { platformNames } from '@/services/player/catalog'
import {
  canDownloadTrack,
  downloadQueue,
} from '@/services/player/download-queue'
import {
  downloadCatalogQualities,
  type DownloadQuality,
} from '@/services/storage'
import type { SourceTrack } from '@/types/prototype'

const route = useRoute()
const form = useTemplateRef<HTMLFormElement>('form')
const request = downloadQueue.choice
const state = reactive({
  // 退出动画期间保留本次曲目，避免内容被提前清空。
  track: undefined as SourceTrack | undefined,
  // 只列出当前曲目实际返回的候选项。
  options: [] as DownloadQuality[],
  // 暂选档位仅作用于这首歌。
  selected: '',
  // 查询未完成时禁止入队。
  loading: false,
  // 权限错误或查询失败直接在本面板显示。
  error: '',
  // 区分当前账号许可、旧服务曲库资料与平台单一默认档位。
  hint: '',
  // 重新查询时取消之前的回调。
  attempt: 0,
})

const credits = computed(() => {
  const track = state.track
  if (!track?.catalog) return ''
  return [track.artist, track.album, platformNames[track.catalog.platform]]
    .filter(value => value && value !== '—' && value !== '未知歌手')
    .join(' · ')
})

// 平台默认档位不向只支持默认请求的下载服务发送 quality 参数。
function requested(value: string): string | undefined {
  return value === 'auto' ? undefined : value
}

const choices = computed(() =>
  state.options.map(option => ({
    ...option,
    label:
      option.quality === 'auto'
        ? '平台默认'
        : playbackQualityLabel('netease', option.quality),
    detail: [
      option.bitrateKbps && option.bitrateKbps > 0
        ? option.bitrateKbps + ' kbps'
        : '',
      option.sizeBytes && option.sizeBytes > 0
        ? (option.sizeBytes / 1024 ** 2).toFixed(1) + ' MiB'
        : '',
    ]
      .filter(Boolean)
      .join(' · '),
    queued: downloadQueue.contains(state.track, requested(option.quality)),
  }))
)
const selected = computed(() =>
  choices.value.find(
    option => option.quality === state.selected && !option.queued
  )
)

// 老服务仅提供公开曲目资料，按明确存在的音质列出，保留平台下载权限校验。
async function lookup(track: SourceTrack, signal: AbortSignal) {
  const catalog = track.catalog!
  const netease = catalog.platform === 'netease'
  const permitted = netease ? await downloadCatalogQualities(track) : null
  if (signal.aborted) return
  if (
    (netease && permitted === null) ||
    !track.cover ||
    track.cover === defaultCover
  ) {
    const detail = await getCatalogTrack(
      catalog.platform,
      catalog.id,
      signal,
      catalog.kugouAlbumAudioId
    ).catch(() => undefined)
    if (signal.aborted) return
    if (
      detail &&
      detail.platform === catalog.platform &&
      detail.id === catalog.id &&
      (!catalog.kugouAlbumAudioId ||
        catalog.kugouAlbumAudioId === detail.kugouAlbumAudioId)
    ) {
      if (detail.coverUrl) track.cover = detail.coverUrl
      if (detail.album && (!track.album || track.album === '—'))
        track.album = detail.album
      if (detail.playbackQualities)
        catalog.playbackQualities = detail.playbackQualities
    }
  }
  if (!netease) {
    state.hint = '该平台仅支持默认下载音质，实际音质以保存结果为准。'
    state.options = [{ quality: 'auto' }]
    return
  }
  state.hint =
    permitted === null
      ? '以下为曲库提供的音质，下载时将核对账号权限。'
      : '已按当前账号的下载权限筛选，文件大小以保存结果为准。'
  state.options = neteaseDownloadQualities.flatMap(({ value }) => {
    if (permitted !== null)
      return permitted.filter(item => item.quality === value)
    const detail = catalog.playbackQualities?.[value]
    return detail?.available
      ? [
          {
            quality: value,
            sizeBytes: detail.sizeBytes,
            bitrateKbps: detail.bitrateKbps,
          },
        ]
      : []
  })
}

// 选择已设置的音质，缺档时优先推荐不高于偏好的可用档位，等待用户确认。
function preferredChoice(preference?: string): string {
  const available = choices.value.filter(item => !item.queued)
  const ranking: string[] = neteaseDownloadQualities.map(item => item.value)
  const limit = ranking.indexOf(preference ?? '')
  return (
    available.filter(item => ranking.indexOf(item.quality) <= limit).pop()
      ?.quality ??
    available[0]?.quality ??
    ''
  )
}

// 关闭、切换歌曲和重试时立即使旧请求失效，查询成功也必须显式确认。
watch(
  [request, () => state.attempt],
  async ([current], _, onCleanup) => {
    if (!current) return
    const controller = new AbortController()
    onCleanup(() => controller.abort())
    state.track = current.track
    state.options = []
    state.selected = ''
    state.error = ''
    state.hint = ''
    state.loading = true
    try {
      await lookup(state.track, controller.signal)
      if (controller.signal.aborted || request.value !== current) return
      state.selected = preferredChoice(current.preferred)
      if (!state.options.length) state.error = '暂未查到这首歌可下载的音质。'
    } catch (error) {
      if (!controller.signal.aborted)
        state.error =
          error instanceof Error ? error.message : '无法查询下载音质。'
    } finally {
      if (!controller.signal.aborted && request.value === current) {
        state.loading = false
        await nextTick()
        // 重查按钮随加载状态消失时恢复焦点，不打断已移到取消按钮的用户。
        const active = document.activeElement
        const dialog = form.value?.closest('dialog')
        if (
          !controller.signal.aborted &&
          request.value === current &&
          dialog?.open &&
          (active === document.body ||
            active === dialog ||
            active === form.value?.querySelector('[data-quality-close]'))
        )
          form.value
            ?.querySelector<HTMLElement>('input:checked, [data-quality-retry]')
            ?.focus()
      }
    }
  },
  { flush: 'sync' }
)

// 关闭时不启动下载，也不改动用户保存的偏好。
function close(): void {
  request.value = undefined
}

// 按歌曲快照和用户选中的档位入队，重复点击或权限变化不会产生多份任务。
function confirm(): void {
  const current = request.value
  const track = state.track
  if (
    !current ||
    !track ||
    !selected.value ||
    state.loading ||
    !canDownloadTrack(track)
  )
    return
  const quality = requested(selected.value.quality)
  const levels = quality ? state.options.map(item => item.quality) : undefined
  if (!downloadQueue.enqueue(track, quality, levels)) return
  close()
  current.onQueued?.()
}

watch(() => route.fullPath, close)
onBeforeUnmount(close)
</script>

<template>
  <BaseDialog
    class="download-quality-dialog"
    :model-value="!!request"
    labelled-by="download-quality-title"
    data-download-quality-dialog
    @update:model-value="close"
  >
    <form
      ref="form"
      class="flex max-h-[calc(100dvh-36px)] flex-col"
      @submit.prevent="confirm"
    >
      <header
        class="flex shrink-0 items-center justify-between gap-3 px-5 pt-4 pb-2"
      >
        <h3
          id="download-quality-title"
          class="text-base font-bold"
        >
          选择下载音质
        </h3>
        <BaseButton
          icon="x"
          class="quality-close"
          data-quality-close
          aria-label="取消选择下载音质"
          @click="close"
        />
      </header>
      <div class="panel-scroll min-h-0 overflow-y-auto px-5 pb-4">
        <div
          v-if="state.track"
          class="mb-4 flex min-w-0 items-center gap-3"
        >
          <CoverThumbnail
            :src="state.track.cover"
            :size="52"
            class="size-[52px] shrink-0 rounded-[10px] border border-white/10 object-cover"
            alt=""
          />
          <div class="min-w-0">
            <strong
              class="block truncate text-sm leading-5"
              :data-tooltip="state.track.title"
              data-tooltip-overflow
              >{{ state.track.title }}</strong
            >
            <p
              class="mt-1 truncate text-xs/5 text-white/65"
              :data-tooltip="credits"
              data-tooltip-overflow
            >
              {{ credits }}
            </p>
          </div>
        </div>
        <div
          v-if="state.loading"
          role="status"
          class="flex min-h-32 items-center justify-center gap-2 text-sm text-white/75"
        >
          <Icon
            :icon="uiIcons['loader-circle']"
            class="quality-spinner size-4 motion-safe:animate-spin"
            aria-hidden="true"
          />
          正在查询可下载音质…
        </div>
        <div
          v-else-if="state.error"
          class="flex min-h-32 flex-col items-center justify-center gap-3"
        >
          <p
            role="status"
            class="text-center text-[13px]/5 wrap-anywhere text-white/80"
          >
            {{ state.error }}
          </p>
          <BaseButton
            icon="refresh-cw"
            class="quality-button"
            data-quality-retry
            @click="state.attempt++"
            >重新查询</BaseButton
          >
        </div>
        <fieldset
          v-else
          class="min-w-0 space-y-1.5"
        >
          <legend class="sr-only">本次下载音质</legend>
          <label
            v-for="option in choices"
            :key="option.quality"
            class="quality-option flex min-h-[46px] cursor-pointer items-center gap-3 rounded-xl border px-3 py-2"
          >
            <input
              v-model="state.selected"
              name="download-quality"
              type="radio"
              :value="option.quality"
              :disabled="option.queued"
              class="size-4 shrink-0 accent-[#c6d5ff]"
            />
            <span class="text-[13px]/5 font-semibold">{{ option.label }}</span>
            <span
              class="ml-auto text-right text-xs/5 text-white/70 tabular-nums"
              >{{ option.queued ? '已加入队列' : option.detail }}</span
            >
          </label>
          <p class="pt-1 text-xs/5 text-white/60">{{ state.hint }}</p>
        </fieldset>
      </div>
      <div class="panel-actions flex items-center justify-end gap-2">
        <BaseButton
          class="quality-button"
          @click="close"
          >取消</BaseButton
        >
        <BaseButton
          type="submit"
          icon="download"
          class="quality-button quality-confirm"
          data-confirm-download
          :disabled="state.loading || !selected"
          >加入下载队列</BaseButton
        >
      </div>
    </form>
  </BaseDialog>
</template>

<style scoped>
.download-quality-dialog {
  max-width: 440px;
  overflow: hidden;
  background: rgb(25 26 36 / 94%);
  backdrop-filter: blur(20px);
}
.liquid-win .download-quality-dialog {
  border-color: rgb(255 255 255 / 28%);
  background:
    linear-gradient(150deg, rgb(146 158 207 / 15%), transparent 56%),
    rgb(23 25 36 / 87%);
  backdrop-filter: blur(24px) saturate(1.4);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 26%),
    0 18px 70px rgb(0 0 0 / 44%);
}
.quality-option,
.quality-button {
  background: rgb(255 255 255 / 5%);
  border-color: rgb(255 255 255 / 10%);
}
.quality-close,
.quality-button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  border-radius: 999px;
  height: 34px;
  cursor: pointer;
}
.quality-close {
  width: 34px;
  color: rgb(255 255 255 / 72%);
}
.quality-button {
  gap: 6px;
  padding: 0 14px;
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
  border-width: 1px;
}
.quality-option:hover,
.quality-button:hover:enabled,
.quality-close:hover {
  background: rgb(255 255 255 / 11%);
}
.quality-option:has(:checked) {
  background: rgb(150 177 255 / 14%);
  border-color: rgb(178 198 255 / 52%);
}
.quality-confirm {
  background: #edf0ff;
  color: #171925;
}
.quality-confirm:hover:enabled {
  background: white;
}
.quality-option:has(:disabled),
.quality-button:disabled {
  opacity: 0.48;
  cursor: default;
}
.quality-option:has(:focus-visible),
.quality-button:focus-visible,
.quality-close:focus-visible {
  outline: 2px solid #d7e0ff;
  outline-offset: 2px;
}
.quality-option:has(:focus-visible) input {
  outline: none;
}
.calm .quality-spinner {
  animation: none;
}
@media (prefers-reduced-motion: no-preference) {
  .quality-option,
  .quality-button,
  .quality-close {
    transition:
      background-color 150ms ease,
      border-color 150ms ease,
      opacity 150ms ease;
  }
  .calm .quality-option,
  .calm .quality-button,
  .calm .quality-close {
    transition: none;
  }
}
</style>
