<script setup lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { useIntersectionObserver } from '@vueuse/core'
import { getCatalogTrack } from '@/api'
import { isTauri } from '@tauri-apps/api/core'
import { Icon } from '@iconify/vue/offline'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import ContentImportHeader from '@/components/player/ContentImportHeader.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { uiIcons } from '@/components/ui/icon-data'
import { usePlayer } from '@/composables/usePlayer'
import {
  neteaseDownloadQualities,
  playbackQualityLabel,
} from '@/constants/music'
import { notify } from '@/services/notification'
import { platformNames } from '@/services/player/catalog'
import { registerDownloadedLocalAudio } from '@/services/player/local-audio'
import { downloadAccess } from '@/services/player/download-access'
import {
  canDownloadTrack,
  downloadQueue,
  requestedDownloadQuality,
} from '@/services/player/download-queue'
import { usePlayerStore } from '@/stores/player'
import type { SourceTrack } from '@/types/prototype'
import { openSettingsWindow } from '@/services/desktop'
import {
  cacheDownloadCover,
  listDownloads,
  openStorageDirectory,
  isNativeStorageSupported,
  type DownloadedTrack,
} from '@/services/storage'

const player = usePlayer()
const { registerLocalTracks } = usePlayerStore()
const router = useRouter()
const supported = isNativeStorageSupported()
// 只展示当前真正来自平台或本机的歌曲。
const current = computed(() => {
  const track = player.tracks[player.state.idx]
  return track?.catalog || track?.localAudio ? track : undefined
})
// 下载管理和曲目菜单按同一档位识别当前请求。
const requestedQuality = computed(() =>
  requestedDownloadQuality(current.value, player.state.settings.downloadQuality)
)
// 响应式状态
const state = reactive({
  // 只展示原生文件和元数据验证过的真实下载。
  records: [] as DownloadedTrack[],
  // 当前是否在读取真实记录。
  loading: false,
  // 只显示正在准备播放的真实下载记录。
  opening: '',
  // 只在当前已保存的文件内筛选。
  query: '',
  // 同一平台和歌曲编号共用补图结果，远程地址只在当前页面内使用。
  covers: new Map<string, string>(),
})
const { records, loading, query } = toRefs(state)
const recordSearch = useTemplateRef<HTMLInputElement>('recordSearch')
const queue = downloadQueue
// 已确认音质的任务沿用上次请求；旧任务才使用全局偏好。
const taskRows = computed(() =>
  queue.state.tasks.map(task => {
    const retryOptions = task.choices
      ? neteaseDownloadQualities.filter(item =>
          task.choices?.includes(item.value)
        )
      : neteaseDownloadQualities
    const initialQuality = task.choices
      ? task.quality
      : requestedDownloadQuality(
          task.track,
          player.state.settings.downloadQuality
        )
    const preferred =
      task.phase === 'failed'
        ? (task.retryQuality ?? initialQuality)
        : task.quality
    const retryQuality = retryOptions.some(option => option.value === preferred)
      ? preferred
      : task.quality
    const retryQueued =
      (task.phase === 'failed' || task.phase === 'cancelled') &&
      queue.contains(task.track, retryQuality)
    // 诊断码单独排版，窄窗换到提示的下一行，不截断错误原因。
    const detail = task.error.match(/（(HTTP [^（）]+)）$/)
    const message = detail ? task.error.slice(0, detail.index) : task.error
    const credits = [trackCredits(task.track)]
    if (task.track.catalog) {
      const platform = task.track.catalog.platform
      credits.push(platformNames[platform])
      if (
        task.quality &&
        (task.phase !== 'failed' || retryQuality !== task.quality)
      ) {
        const label = playbackQualityLabel(platform, task.quality)
        credits.push(task.phase === 'failed' ? '原请求 ' + label : label)
      }
    }
    return {
      task,
      retryQuality,
      retryOptions,
      retryQueued,
      message,
      diagnostic: detail?.[1],
      credits: credits.filter(Boolean).join(' · '),
    }
  })
)
// 下载按钮与实际原生支持和已接通平台保持一致。
const canDownload = computed(() => canDownloadTrack(current.value))
// 仍有其他音质可选时允许打开弹窗，已排队的档位在弹窗内禁用。
const currentQueued = computed(() =>
  queue.allQueued(current.value, requestedQuality.value)
)
// 设置仅作为选档偏好，实际请求档位在确认时确定。
const currentHint = computed(() => {
  if (!supported) return '请在桌面客户端保存音频到本机。'
  if (!current.value) return '选一首在线歌曲，即可在这里下载。'
  if (currentQueued.value) return '可在下方队列查看进度。'
  if (canDownload.value && requestedQuality.value) {
    return `下载前可选择音质，默认优先选${playbackQualityLabel('netease', requestedQuality.value)}。`
  }
  if (canDownload.value) return '文件以平台实际提供为准。'
  if (current.value.localAudio) return '这首歌已在本机，可在本地曲目中管理。'
  return current.value.catalog?.platform === 'qq'
    ? 'QQ 音乐当前仅提供在线播放试听。'
    : '该来源目前仅支持在线播放。'
})
// 在歌名、歌手、专辑和本机文件名中匹配搜索词。
const visibleRecords = computed(() => {
  const value = state.query.trim().toLocaleLowerCase()
  if (!value) return state.records
  return state.records.filter(item =>
    [item.title, trackCredits(item), item.fileName].some(field =>
      field.toLocaleLowerCase().includes(value)
    )
  )
})
// 数量与容量始终对应当前筛选出的真实文件，重复下载也按各自的文件计数。
const visibleSize = computed(() =>
  formatBytes(visibleRecords.value.reduce((sum, item) => sum + item.bytes, 0))
)
const phaseName = {
  queued: '等待下载',
  running: '下载中',
  cancelling: '正在取消',
  failed: '下载失败',
  cancelled: '已取消',
} as const

// 下载队列和本机记录统一忽略平台或旧版本填入的歌手、专辑占位符。
function trackCredits(
  track: Pick<SourceTrack, 'artist' | 'album' | 'catalog'>
): string {
  const artist = track.artist?.trim()
  const album = [
    track.album?.trim(),
    track.catalog?.albumRef?.name?.trim(),
  ].find(name => name && name !== '—' && name !== '未知专辑')
  return [artist !== '—' && artist !== '未知歌手' ? artist : '', album]
    .filter(Boolean)
    .join(' · ')
}

// 显示实际字节数，不沿用演示任务的固定容量。
function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`
  if (value < 1024 ** 3) return `${(value / 1024 ** 2).toFixed(1)} MiB`
  return `${(value / 1024 ** 3).toFixed(1)} GiB`
}

const recordRows = useTemplateRef<HTMLElement[]>('recordRows')
// 搜索、滚动和刷新时按下载记录键定位缺图项，已有离线封面的行无需监听。
const missingCovers = computed(
  () =>
    new Map(
      state.records.filter(item => !item.coverUrl).map(item => [item.key, item])
    )
)
let coverRequest = new AbortController()
const checkedCovers = new Set<string>()

// 优先复用曲库里已有的同源图片，缺图时仅查公开曲目资料，不请求音频。
async function recoverCover(
  item: DownloadedTrack,
  signal: AbortSignal
): Promise<void> {
  const key = item.platform + ':' + item.id
  if (
    item.coverUrl ||
    checkedCovers.has(key) ||
    !downloadAccess.allowed ||
    signal.aborted
  )
    return
  checkedCovers.add(key)
  const local = player.tracks.find(
    track =>
      track.catalog?.platform === item.platform &&
      track.catalog.id === item.id &&
      /^https?:\/\//i.test(track.cover)
  )
  let cover = local?.cover
  if (!cover) {
    const detail = await getCatalogTrack(item.platform, item.id, signal).catch(
      () => undefined
    )
    if (detail?.platform !== item.platform || detail.id !== item.id) return
    cover = detail.coverUrl ?? undefined
  }
  if (
    !cover ||
    !/^https?:\/\//i.test(cover) ||
    signal.aborted ||
    !downloadAccess.allowed
  )
    return
  state.covers.set(key, cover)
  const thumbnail = await cacheDownloadCover(item.key, cover).catch(() => null)
  if (thumbnail && !signal.aborted && downloadAccess.allowed)
    state.covers.set(key, thumbnail)
}

// 刷新期间断开监听，同一批列表节点复用时也能再次尝试补图。
useIntersectionObserver(
  () => {
    if (
      state.loading ||
      !downloadAccess.allowed ||
      router.currentRoute.value.path !== '/downloads'
    )
      return []
    const missing = missingCovers.value
    return missing.size
      ? (recordRows.value?.filter(row =>
          missing.has(row.dataset.downloadKey ?? '')
        ) ?? [])
      : []
  },
  entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue
      const item = missingCovers.value.get(
        entry.target.getAttribute('data-download-key') ?? ''
      )
      if (item) void recoverCover(item, coverRequest.signal)
    }
  },
  { rootMargin: '100px' }
)

// 取消未完成的目录查询，下一次打开或手动刷新时允许重新补图。
function resetCoverRequests(): void {
  coverRequest.abort()
  coverRequest = new AbortController()
  checkedCovers.clear()
}
onDeactivated(resetCoverRequests)

// 只在已授权的桌面端刷新完成记录。
async function refresh(): Promise<void> {
  if (!downloadAccess.allowed || state.loading) return
  resetCoverRequests()
  state.loading = true
  const prior = queue.lastSaved.value
  try {
    const records = await listDownloads()
    if (!downloadAccess.allowed) return
    const latest = queue.lastSaved.value
    state.records =
      latest && latest !== prior
        ? [latest, ...records.filter(item => item.key !== latest.key)]
        : records
    state.covers.clear()
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '读取下载记录失败。',
      'error'
    )
  } finally {
    state.loading = false
  }
}

// 先查询当前曲目的下载档位，确认前不占用下载队列。
function downloadCurrent(): void {
  const track = current.value
  if (track && canDownload.value && !currentQueued.value)
    queue.choose(track, requestedQuality.value)
}

// 清除筛选并将焦点留在搜索框内，方便键盘继续输入。
function clearSearch(): void {
  state.query = ''
  recordSearch.value?.focus()
}

// 原生端提交完成后将真实记录交给完成列表。
watch(queue.lastSaved, item => {
  if (item)
    state.records = [
      item,
      ...state.records.filter(record => record.key !== item.key),
    ]
})

// 已完成文件通过原生目录按下载记录标识取回，沿用当前播放器和真实试听范围。
async function playDownloaded(item: DownloadedTrack): Promise<void> {
  if (state.opening) return
  state.opening = item.key
  const previous = player.state.idx
  try {
    const record = await registerDownloadedLocalAudio(item.key)
    if (state.opening !== item.key || player.state.idx !== previous) return
    const [index] = registerLocalTracks([record])
    if (index === undefined || !record.available)
      throw new Error('下载文件目前无法播放。')
    player.controller()?.playTracks([index], index)
  } catch (error) {
    if (state.opening === item.key)
      notify(
        error instanceof Error ? error.message : '无法播放下载文件。',
        'error'
      )
  } finally {
    if (state.opening === item.key) state.opening = ''
  }
}

// 离开下载页后，旧文件准备结果不会替换新页面的播放队列。
watch(
  () => router.currentRoute.value.path,
  path => {
    if (path !== '/downloads') state.opening = ''
  },
  { flush: 'sync' }
)

// 使用系统文件管理器打开已应用的下载目录。
async function openFolder(): Promise<void> {
  try {
    await openStorageDirectory('download')
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '无法打开下载目录。',
      'error'
    )
  }
}

// 存储设置使用已有独立设置窗，浏览器走设置路由，不打开全屏。
function openSettings(): void {
  if (isTauri()) void openSettingsWindow()
  else void router.push('/settings')
}
onActivated(refresh)
</script>

<template>
  <div
    v-if="downloadAccess.allowed"
    class="page-panel import-files hidden"
    :class="{ 'downloads-motion': player.state.settings.motion }"
    data-panel="downloads"
  >
    <ContentImportHeader>
      <div class="flex items-center gap-1.5">
        <BaseButton
          v-if="supported"
          class="download-button download-secondary download-folder"
          icon="folder-open"
          aria-label="打开下载目录"
          data-tooltip="打开下载目录"
          @click="openFolder"
          ><span>打开下载目录</span></BaseButton
        >
        <BaseButton
          class="download-button download-secondary download-icon"
          icon="settings-2"
          aria-label="存储设置"
          data-tooltip="存储设置"
          @click="openSettings"
        />
      </div>
    </ContentImportHeader>

    <div class="mt-4 space-y-4">
      <section
        class="download-current download-glass relative isolate grid items-center gap-3 overflow-hidden"
        data-download-current
        aria-labelledby="download-current-title"
      >
        <template v-if="current">
          <!-- 使用同一小图为横条左侧着色，右侧操作区保持暗底。 -->
          <CoverThumbnail
            class="download-halo"
            :src="current.cover"
            :size="60"
            alt=""
            aria-hidden="true"
          />
          <CoverThumbnail
            class="download-cover object-cover"
            :src="current.cover"
            :size="60"
            alt=""
          />
        </template>
        <span
          v-else
          class="download-cover download-placeholder"
          aria-hidden="true"
        >
          <Icon
            :icon="uiIcons.music"
            class="size-6"
          />
        </span>
        <div class="min-w-0">
          <div
            v-if="current"
            class="mb-0.5 flex items-center gap-1.5 text-[11px]/4 font-medium text-white/75"
          >
            <Icon
              :icon="uiIcons['audio-lines']"
              class="size-3.5"
              aria-hidden="true"
            />
            当前歌曲
            <span aria-hidden="true">·</span>
            {{
              current.catalog
                ? platformNames[current.catalog.platform]
                : '本地曲目'
            }}
          </div>
          <h3
            id="download-current-title"
            class="truncate text-[15px]/6 font-bold"
            :data-tooltip="current?.title"
            data-tooltip-overflow
          >
            {{ current?.title || '尚未选择歌曲' }}
          </h3>
          <p
            v-if="current && trackCredits(current)"
            class="truncate text-xs/5 text-white/70"
            :data-tooltip="trackCredits(current)"
            data-tooltip-overflow
          >
            {{ trackCredits(current) }}
          </p>
          <p
            id="download-current-hint"
            :class="canDownload ? 'sr-only' : 'text-xs/5 text-white/70'"
          >
            {{ currentHint }}
          </p>
        </div>
        <div
          v-if="supported"
          class="download-current-action"
        >
          <BaseButton
            v-if="canDownload"
            class="download-button download-primary"
            icon="download"
            :disabled="currentQueued"
            :data-tooltip="currentHint"
            aria-describedby="download-current-hint"
            @click="downloadCurrent"
            >{{ currentQueued ? '已加入队列' : '下载当前歌曲' }}</BaseButton
          >
          <BaseButton
            v-else-if="current?.localAudio"
            class="download-button download-secondary"
            icon="music"
            @click="router.push('/upload')"
            >查看本地曲目</BaseButton
          >
          <BaseButton
            v-else
            class="download-button download-secondary"
            icon="search"
            @click="router.push('/search')"
            >搜索歌曲</BaseButton
          >
        </div>
      </section>

      <Transition
        name="download-task"
        :css="player.state.settings.motion"
      >
        <section
          v-if="queue.state.tasks.length || queue.state.paused"
          class="download-glass download-queue"
          aria-labelledby="download-queue-title"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h3
                id="download-queue-title"
                tabindex="-1"
                class="scroll-mt-5 rounded-sm text-[15px] font-bold"
              >
                下载队列
              </h3>
              <span class="text-xs text-white/65">
                {{
                  queue.waiting.value
                    ? queue.waiting.value + ' 首等待'
                    : taskRows.length + ' 首'
                }}
              </span>
            </div>
            <BaseButton
              class="download-button download-quiet"
              :icon="queue.state.paused ? 'play' : 'pause'"
              @click="queue.togglePause"
              >{{ queue.state.paused ? '继续队列' : '暂停队列' }}</BaseButton
            >
          </div>
          <p
            v-if="queue.state.paused"
            role="status"
            class="mt-2 text-xs leading-5 text-white/72"
          >
            队列已暂停，已开始的下载会继续。
          </p>
          <TransitionGroup
            tag="div"
            name="download-task"
            :css="player.state.settings.motion"
            class="mt-1 divide-y divide-white/10"
          >
            <article
              v-for="{
                task,
                retryQuality,
                retryOptions,
                retryQueued,
                credits,
                message,
                diagnostic,
              } in taskRows"
              :key="task.id"
              class="download-entry grid items-center gap-x-3 gap-y-2.5 py-3 last:pb-0"
              data-download-task
              :data-download-phase="task.phase"
            >
              <!-- 排队、失败和重试时始终显示同一首歌的封面。 -->
              <CoverThumbnail
                class="download-item-cover object-cover"
                :src="task.track.cover"
                :size="44"
                loading="lazy"
                alt=""
              />
              <div class="min-w-0">
                <div class="flex min-w-0 items-center gap-2">
                  <strong
                    class="min-w-0 truncate text-sm leading-5 font-semibold"
                    :data-tooltip="task.track.title"
                    data-tooltip-overflow
                    >{{ task.track.title }}</strong
                  >
                  <span
                    class="download-badge shrink-0"
                    role="status"
                    :data-phase="task.phase"
                    >{{
                      task.phase === 'running' && task.retryAttempt
                        ? `超时重试 ${task.retryAttempt}/2`
                        : phaseName[task.phase]
                    }}</span
                  >
                </div>
                <p
                  class="mt-1 truncate text-xs leading-5 text-white/65 empty:hidden"
                  :data-tooltip="credits"
                  data-tooltip-overflow
                >
                  {{ credits }}
                </p>
              </div>
              <div
                class="download-entry-actions flex min-w-0 flex-wrap items-center gap-2"
              >
                <BaseButton
                  v-if="
                    task.phase === 'queued' ||
                    task.phase === 'running' ||
                    task.phase === 'cancelling'
                  "
                  class="download-button download-secondary"
                  :disabled="task.phase === 'running' && !task.ready"
                  :loading="task.phase === 'cancelling'"
                  :aria-label="'取消下载《' + task.track.title + '》'"
                  @click="queue.cancelTask(task)"
                  >取消</BaseButton
                >
                <template v-else>
                  <!-- 选择音质只更新当前失败行，确认重新下载后再由平台核验。 -->
                  <div
                    v-if="
                      task.phase === 'failed' &&
                      task.track.catalog?.platform === 'netease'
                    "
                    :id="'retry-quality-' + task.id"
                    class="max-w-full"
                    data-download-retry-quality
                  >
                    <BaseChoiceMenu
                      :label="'重试音质《' + task.track.title + '》'"
                      hint="选择本次重试的音质"
                      :value="retryQuality ?? ''"
                      :options="retryOptions"
                      :motion="player.state.settings.motion"
                      @select="task.retryQuality = $event"
                    />
                  </div>
                  <BaseButton
                    class="download-button download-secondary"
                    icon="refresh-cw"
                    :disabled="retryQueued"
                    :aria-label="'重新下载《' + task.track.title + '》'"
                    :aria-describedby="
                      task.phase === 'failed' && retryQuality
                        ? 'retry-quality-' + task.id
                        : undefined
                    "
                    @click="queue.retry(task, retryQuality)"
                    >{{ retryQueued ? '已加入队列' : '重新下载' }}</BaseButton
                  >
                  <BaseButton
                    class="download-button download-quiet download-remove"
                    icon="trash-2"
                    title="移除任务"
                    :aria-label="'移除任务《' + task.track.title + '》'"
                    @click="queue.dismiss(task)"
                  />
                </template>
              </div>
              <div
                v-if="task.error"
                class="download-error col-span-full flex items-start gap-2 rounded-[10px] px-3 py-2 text-xs leading-5"
                role="status"
              >
                <Icon
                  :icon="uiIcons['circle-alert']"
                  class="mt-0.5 size-4 shrink-0"
                  aria-hidden="true"
                />
                <div
                  class="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5"
                >
                  <span class="min-w-0 wrap-anywhere">{{ message }}</span>
                  <span
                    v-if="diagnostic"
                    class="text-[11px] wrap-anywhere text-white/60 tabular-nums"
                    >{{ diagnostic }}</span
                  >
                </div>
              </div>
              <div
                v-if="task.phase === 'running' || task.phase === 'cancelling'"
                class="col-span-full flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-white/70 tabular-nums"
              >
                <progress
                  class="download-progress block h-1.5 min-w-0 flex-1 basis-28 rounded-full"
                  :aria-label="'下载《' + task.track.title + '》的进度'"
                  :value="task.total !== null ? task.received : undefined"
                  :max="task.total ?? 1"
                />
                <span
                  >{{ formatBytes(task.received)
                  }}<template v-if="task.total !== null">
                    / {{ formatBytes(task.total) }} ·
                    {{
                      Math.floor((task.received / task.total) * 100)
                    }}%</template
                  ></span
                >
              </div>
            </article>
          </TransitionGroup>
        </section>
      </Transition>

      <section
        class="download-records"
        data-download-records
        aria-labelledby="download-records-title"
        :aria-busy="loading"
      >
        <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h3
              id="download-records-title"
              tabindex="-1"
              class="scroll-mt-5 rounded-sm text-[15px] font-bold"
            >
              下载记录
            </h3>
            <span
              v-if="supported && (!loading || records.length)"
              class="text-xs text-white/60 tabular-nums"
              >{{ visibleRecords.length }} 个文件<template
                v-if="visibleRecords.length"
              >
                · {{ visibleSize }}</template
              ></span
            >
          </div>
          <div
            v-if="supported"
            class="download-record-tools flex max-w-full flex-wrap items-center gap-2"
          >
            <div
              v-if="records.length"
              class="download-search"
            >
              <Icon
                :icon="uiIcons.search"
                class="size-4 shrink-0 text-white/65"
                aria-hidden="true"
              />
              <input
                ref="recordSearch"
                v-model="query"
                type="text"
                class="min-w-0 flex-1 bg-transparent text-xs text-white outline-none placeholder:text-white/60"
                aria-label="搜索下载记录"
                placeholder="搜索歌曲、歌手或专辑"
                @keydown.esc.stop="clearSearch"
              />
              <BaseButton
                v-if="query"
                class="download-button download-quiet h-full w-8 shrink-0"
                icon="x"
                aria-label="清空下载搜索"
                @click="clearSearch"
              />
            </div>
            <BaseButton
              class="download-button download-icon download-secondary"
              icon="refresh-cw"
              aria-label="刷新记录"
              data-tooltip="刷新记录"
              :loading="loading"
              @click="refresh"
            />
          </div>
        </div>

        <div
          v-if="loading && !records.length"
          class="mt-2 grid min-h-24 place-items-center"
        >
          <div
            role="status"
            class="flex items-center gap-2 text-xs text-white/72"
          >
            <span
              class="download-spinner size-4 rounded-full border-2 border-white/25 border-t-white"
              aria-hidden="true"
            />
            正在读取下载记录
          </div>
        </div>
        <div
          v-else-if="!records.length"
          class="download-empty"
          data-empty-state
        >
          <img
            class="size-12 shrink-0 rounded-[12px] object-cover"
            src="/images/pop-boombox.webp"
            alt=""
            loading="lazy"
            decoding="async"
          />
          <div class="min-w-0 flex-1 basis-40">
            <p class="text-[13px] font-semibold">
              {{ supported ? '还没有下载记录' : '仅桌面端支持下载' }}
            </p>
            <p class="mt-1 text-xs leading-5 text-white/72">
              {{
                supported
                  ? '在歌曲菜单里选择下载，保存后就能在这里离线播放。'
                  : '网页版可以直接播放你已拥有的音频文件。'
              }}
            </p>
          </div>
          <BaseButton
            v-if="!supported"
            class="download-button download-secondary"
            icon="music"
            @click="router.push('/upload')"
            >查看本地曲目</BaseButton
          >
        </div>
        <div
          v-else-if="!visibleRecords.length"
          class="download-empty justify-between"
          data-download-no-results
        >
          <p
            role="status"
            class="text-[13px] leading-5 text-white/72"
          >
            没有找到匹配的文件。
          </p>
          <BaseButton
            class="download-button download-secondary"
            @click="clearSearch"
            >清空搜索</BaseButton
          >
        </div>
        <template v-else>
          <div
            class="download-record-grid download-columns"
            aria-hidden="true"
          >
            <span>歌曲</span>
            <span class="download-album">专辑</span>
            <span class="download-source">来源</span>
            <span>音质</span>
            <span class="text-right">大小</span>
          </div>
          <ul>
            <li
              v-for="item in visibleRecords"
              :key="item.key"
              ref="recordRows"
              :data-download-key="item.key"
              class="download-record-grid download-record text-xs/5 text-white/65"
            >
              <div class="download-song flex min-w-0 items-center gap-3">
                <CoverThumbnail
                  class="download-item-cover object-cover"
                  :src="
                    item.coverUrl ||
                    state.covers.get(item.platform + ':' + item.id) ||
                    ''
                  "
                  :size="44"
                  loading="lazy"
                  alt=""
                />
                <div class="min-w-0">
                  <div class="flex items-center gap-2">
                    <b
                      class="truncate text-[13px]/5 font-semibold text-white"
                      :data-tooltip="item.title"
                      data-tooltip-overflow
                      >{{ item.title }}</b
                    >
                    <span
                      v-if="item.status !== 'full'"
                      class="download-badge shrink-0"
                      :data-phase="item.status"
                      :data-tooltip="
                        item.status === 'preview'
                          ? '只保存了试听片段'
                          : '平台未说明文件是否完整'
                      "
                      >{{
                        item.status === 'preview' ? '试听' : '范围待确认'
                      }}</span
                    >
                  </div>
                  <p
                    class="download-credits truncate"
                    :data-tooltip="trackCredits(item)"
                    data-tooltip-overflow
                  >
                    {{ trackCredits(item) }}
                  </p>
                  <p
                    class="download-artist truncate"
                    :data-tooltip="item.artist"
                    data-tooltip-overflow
                  >
                    {{ item.artist }}
                  </p>
                </div>
              </div>
              <span
                class="download-album truncate"
                :data-tooltip="item.album"
                data-tooltip-overflow
                >{{ item.album || '—' }}</span
              >
              <span class="download-source truncate">{{
                platformNames[item.platform]
              }}</span>
              <span
                class="download-quality truncate"
                :data-known="item.quality ? '' : undefined"
              >
                {{
                  item.quality
                    ? playbackQualityLabel(item.platform, item.quality)
                    : '未报告'
                }}
              </span>
              <span class="download-size text-right tabular-nums">{{
                formatBytes(item.bytes)
              }}</span>
              <BaseButton
                class="download-button download-icon download-play"
                icon="play"
                :loading="state.opening === item.key"
                :disabled="!!state.opening"
                :aria-label="
                  (item.status === 'preview' ? '播放试听《' : '播放下载《') +
                  item.title +
                  '》'
                "
                :data-tooltip="item.status === 'preview' ? '播放试听' : '播放'"
                @click="playDownloaded(item)"
              />
            </li>
          </ul>
        </template>
      </section>
    </div>
  </div>
</template>

<style scoped>
.download-glass {
  min-width: 0;
  border: 1px solid rgb(255 255 255 / 11%);
  border-radius: 16px;
  background: rgb(34 35 46 / 65%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 5%),
    0 8px 24px rgb(5 5 10 / 12%);
  backdrop-filter: blur(16px);
}

.liquid-win .download-glass {
  border-color: rgb(255 255 255 / 20%);
  background:
    linear-gradient(
      145deg,
      rgb(156 165 239 / 20%),
      rgb(255 255 255 / 5%) 50%,
      rgb(24 26 39 / 30%)
    ),
    rgb(23 25 36 / 63%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 20%),
    0 10px 26px rgb(5 5 10 / 20%);
  backdrop-filter: blur(20px) saturate(145%);
}

.download-current {
  grid-template-columns: auto minmax(0, 1fr) auto;
  padding: 14px 18px 14px 14px;
}

.download-halo {
  position: absolute;
  z-index: -1;
  inset: -50% auto auto -10%;
  width: min(92%, 520px);
  height: 200%;
  pointer-events: none;
  opacity: 0.24;
  filter: blur(30px) saturate(1.45);
  mask-image: linear-gradient(90deg, black 10%, transparent);
}

.download-queue {
  padding: 12px 16px 16px;
}

.download-records {
  min-width: 0;
  padding-top: 4px;
  backdrop-filter: blur(12px);
}

.liquid-win .download-records {
  backdrop-filter: blur(16px) saturate(1.35);
}

.download-record-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.6fr) minmax(0, 1fr) 88px 72px 76px 34px;
  align-items: center;
  column-gap: 16px;
  padding-inline: 10px;
}

.download-columns {
  padding-block: 6px;
  border-bottom: 1px solid rgb(255 255 255 / 10%);
  color: rgb(255 255 255 / 56%);
  font-size: 12px;
  line-height: 20px;
}

.download-record {
  position: relative;
  padding-block: 10px;
  border-radius: 12px;
}

.download-record + .download-record::before {
  content: '';
  position: absolute;
  inset: 0 10px auto 66px;
  height: 1px;
  background: rgb(255 255 255 / 6%);
}

.download-record:hover,
.download-record:focus-within {
  background: rgb(255 255 255 / 6%);
}

.download-credits {
  display: none;
}

.download-quality[data-known] {
  color: #c7d3ff;
  font-weight: 600;
}

.download-entry {
  grid-template-columns: auto minmax(0, 1fr) auto;
}

.download-cover,
.download-item-cover {
  flex: none;
  border: 1px solid rgb(255 255 255 / 14%);
  background: rgb(185 194 255 / 9%);
  color: #d9defb;
}

.download-cover {
  width: 60px;
  height: 60px;
  border-radius: 12px;
  box-shadow: 0 4px 12px rgb(0 0 0 / 18%);
}

.download-placeholder {
  display: grid;
  place-items: center;
}

.download-item-cover {
  width: 44px;
  height: 44px;
  border-radius: 10px;
}

[data-download-retry-quality] :deep(.choice-trigger) {
  height: 34px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 18px;
}

.download-button {
  display: inline-flex;
  min-height: 34px;
  max-width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border: 1px solid transparent;
  border-radius: 999px;
  padding: 0 10px;
  color: rgb(255 255 255 / 90%);
  font-size: 12px;
  font-weight: 650;
  line-height: 18px;
  cursor: pointer;
}

.import-files h3[tabindex]:focus-visible,
.download-button:focus-visible,
.download-search:has(input:focus-visible) {
  outline: 2px solid #c6d1ff;
  outline-offset: 2px;
}

.download-button:disabled {
  opacity: 0.62;
  cursor: default;
}

.download-remove,
.download-icon {
  width: 34px;
  padding: 0;
  color: rgb(255 255 255 / 80%);
}

.download-play {
  background: rgb(255 255 255 / 6%);
}

.download-play:hover:enabled,
.download-play:focus-visible {
  background: #f2f3ff;
  color: #191a29;
}

.download-error {
  background: rgb(255 139 123 / 8%);
  color: #ffc4ba;
}

.download-primary {
  min-height: 38px;
  padding-inline: 14px;
  background: #f2f3ff;
  color: #191a29;
}

.download-primary:hover:enabled {
  background: #fff;
}

.download-secondary {
  border-color: rgb(255 255 255 / 16%);
  background: rgb(255 255 255 / 7%);
}

.liquid-win .download-secondary {
  border-color: rgb(255 255 255 / 25%);
  background: linear-gradient(
    165deg,
    rgb(255 255 255 / 13%),
    rgb(255 255 255 / 5%)
  );
}

.download-secondary:hover:enabled,
.download-quiet:hover:enabled {
  border-color: rgb(255 255 255 / 24%);
  background: rgb(255 255 255 / 15%);
}

.download-progress {
  appearance: none;
  overflow: hidden;
  border: 0;
  background: rgb(255 255 255 / 12%);
}

.download-progress::-webkit-progress-bar {
  background: transparent;
}

.download-progress:not(:indeterminate)::-webkit-progress-value {
  border-radius: 999px;
  background: linear-gradient(90deg, #8b9bef, #c9d3ff);
}

.download-progress:not(:indeterminate)::-moz-progress-bar {
  border-radius: 999px;
  background: linear-gradient(90deg, #8b9bef, #c9d3ff);
}

.page-panel:not(.downloads-motion) :deep(.base-button-spinner) {
  animation: none;
}

.download-badge {
  border-radius: 999px;
  padding: 1px 8px;
  background: rgb(255 255 255 / 8%);
  color: rgb(255 255 255 / 82%);
  font-size: 11px;
  line-height: 18px;
}

.download-badge[data-phase='running'] {
  background: rgb(160 180 255 / 16%);
  color: #dce4ff;
}

.download-badge[data-phase='failed'] {
  background: rgb(255 139 123 / 13%);
  color: #ffc4ba;
}

.download-badge[data-phase='preview'] {
  background: rgb(255 187 128 / 12%);
  color: #ffdcbe;
}

.download-search {
  display: flex;
  min-width: 0;
  width: 196px;
  max-width: 100%;
  min-height: 34px;
  align-items: center;
  gap: 7px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 999px;
  padding-inline: 10px 3px;
  background: rgb(5 7 14 / 18%);
}

.download-search .download-button {
  min-height: 26px;
  padding-inline: 0;
}

.download-empty {
  display: flex;
  min-height: 122px;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  border-top: 1px solid rgb(255 255 255 / 10%);
  padding: 16px 10px;
}

@container (max-width: 810px) {
  .download-record-grid {
    grid-template-columns: minmax(0, 1fr) 82px 68px 72px 34px;
    column-gap: 12px;
  }

  .download-album,
  .download-artist {
    display: none;
  }

  .download-credits {
    display: block;
  }
}

@container (max-width: 620px) {
  .download-record-grid {
    grid-template-columns: minmax(0, 1fr) 64px 72px 34px;
    padding-inline: 4px;
  }

  .download-source {
    display: none;
  }
}

@container (max-width: 560px) {
  .download-entry[data-download-phase='failed'] {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .download-entry[data-download-phase='failed'] .download-entry-actions {
    grid-column: 2;
  }
}

@container (max-width: 490px) {
  .download-button.download-folder {
    width: 34px;
    padding: 0;
  }

  .download-folder span,
  .download-columns {
    display: none;
  }

  .download-record {
    grid-template-columns: minmax(0, 1fr) 70px 34px;
    column-gap: 8px;
    border-radius: 8px;
  }

  .download-song,
  .download-play {
    grid-row: 1 / 3;
  }

  .download-play {
    grid-column: 3;
  }

  .download-size,
  .download-quality {
    grid-column: 2;
    text-align: right;
  }

  .download-record-tools:has(.download-search) {
    flex: 1 1 190px;
    justify-content: flex-end;
  }

  .download-search {
    flex: 1 1 120px;
  }
}

@container (max-width: 440px) {
  .download-entry {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .download-entry-actions {
    grid-column: 2;
  }
}

@container (max-width: 385px) {
  .download-current {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .download-current-action {
    grid-column: 2;
  }
}

@media (prefers-reduced-motion: no-preference) {
  .downloads-motion .download-record {
    transition: background-color 150ms ease;
  }

  .downloads-motion .download-button {
    transition:
      transform 150ms ease,
      background-color 150ms ease,
      color 150ms ease;
  }

  .downloads-motion .download-button:active:enabled {
    transform: scale(0.97);
  }

  .downloads-motion .download-task-enter-active,
  .downloads-motion .download-task-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }

  .downloads-motion .download-task-enter-from,
  .downloads-motion .download-task-leave-to {
    opacity: 0;
    transform: translateY(3px);
  }

  .downloads-motion .download-spinner {
    animation: download-spin 0.8s linear infinite;
  }
}

@keyframes download-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
