<script setup lang="ts">
import {
  computed,
  onActivated,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useRouter } from 'vue-router'
import { isTauri } from '@tauri-apps/api/core'
import { Icon } from '@iconify/vue/offline'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import ContentImportHeader from '@/components/player/ContentImportHeader.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { uiIcons } from '@/components/ui/icon-data'
import { usePlayer } from '@/composables/usePlayer'
import { playbackQualityLabel } from '@/constants/music'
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
// 当前歌曲保留来源，歌手和专辑缺失时不显示多余的分隔符。
const currentCredits = computed(() => {
  const track = current.value
  if (!track) return ''
  const source = track.catalog
    ? platformNames[track.catalog.platform]
    : '本地曲目'
  return [trackCredits(track), source].filter(Boolean).join(' · ')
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
})
const { records, loading, query } = toRefs(state)
const recordSearch = useTemplateRef<HTMLInputElement>('recordSearch')
const queue = downloadQueue
// 下载按钮与实际原生支持和已接通平台保持一致。
const canDownload = computed(() => canDownloadTrack(current.value))
// 只有相同曲目、相同档位的未结束请求会占用当前歌曲的下载按钮。
const currentQueued = computed(() =>
  queue.contains(current.value, requestedQuality.value)
)
// 网易云沿用播放接口取源，同时说明实际保存仍需平台允许。
const currentHint = computed(() => {
  if (!supported) return '请在桌面客户端保存音频到本机。'
  if (!current.value)
    return '播放网易云、酷狗或酷我的歌曲后，即可在这里发起下载。'
  if (currentQueued.value) return '可在下方队列查看进度。'
  if (canDownload.value && requestedQuality.value) {
    return `请求音质：${playbackQualityLabel('netease', requestedQuality.value)} · 播放接口取源 · 仅保存平台允许下载的音频`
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
  return `${(value / 1024 ** 2).toFixed(1)} MiB`
}

// 只在已授权的桌面端刷新完成记录。
async function refresh(): Promise<void> {
  if (!downloadAccess.allowed || state.loading) return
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
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '读取下载记录失败。',
      'error'
    )
  } finally {
    state.loading = false
  }
}

// 在任务创建时固定当前歌曲和下载音质。
function downloadCurrent(): void {
  const track = current.value
  if (track && canDownload.value && !currentQueued.value)
    queue.enqueue(track, requestedQuality.value)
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
    <ContentImportHeader title="下载管理" />

    <div class="mt-4 space-y-3">
      <section
        class="download-glass p-4"
        data-download-current
        aria-labelledby="download-current-title"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h4
            id="download-current-title"
            class="text-sm font-bold"
          >
            当前歌曲
          </h4>
          <div class="flex flex-wrap items-center gap-1.5">
            <BaseButton
              v-if="supported"
              class="download-button download-secondary"
              icon="folder-open"
              @click="openFolder"
              >打开下载目录</BaseButton
            >
            <BaseButton
              class="download-button download-secondary"
              icon="settings-2"
              @click="openSettings"
              >存储设置</BaseButton
            >
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center gap-3">
          <!-- 当前曲目与队列共用封面加载和缺图回退。 -->
          <CoverThumbnail
            v-if="current"
            class="download-cover object-cover"
            :src="current.cover"
            :size="52"
            alt=""
          />
          <span
            v-else
            class="download-cover download-placeholder"
            aria-hidden="true"
          >
            <Icon
              :icon="uiIcons.music"
              class="size-5"
            />
          </span>
          <div class="download-current-info min-w-0 flex-1 basis-40">
            <p
              class="line-clamp-2 text-sm font-semibold wrap-anywhere"
              :title="current?.title"
            >
              {{ current?.title || '尚未选择歌曲' }}
            </p>
            <p
              v-if="current"
              class="truncate text-xs leading-5 text-white/72"
              :title="currentCredits"
            >
              {{ currentCredits }}
            </p>
            <p
              id="download-current-hint"
              class="text-xs leading-5 text-white/72"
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
        </div>
      </section>

      <Transition
        name="download-task"
        :css="player.state.settings.motion"
      >
        <section
          v-if="queue.state.tasks.length || queue.state.paused"
          class="download-glass p-4"
          aria-labelledby="download-queue-title"
        >
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <h4
                id="download-queue-title"
                tabindex="-1"
                class="scroll-mt-5 rounded-sm text-sm font-bold"
              >
                下载队列
              </h4>
              <span class="text-xs text-white/70"
                >{{ queue.waiting.value }} 首等待</span
              >
            </div>
            <BaseButton
              class="download-button download-secondary"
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
            class="mt-2 divide-y divide-white/10"
          >
            <article
              v-for="task in queue.state.tasks"
              :key="task.id"
              class="download-entry grid items-center gap-x-3 gap-y-2 py-2.5 last:pb-0"
              data-download-task
              :data-download-phase="task.phase"
            >
              <!-- 排队、失败和重试时始终显示同一首歌的封面。 -->
              <CoverThumbnail
                class="download-item-cover self-start object-cover"
                :src="task.track.cover"
                :size="44"
                loading="lazy"
                alt=""
              />
              <div class="min-w-0">
                <strong
                  class="line-clamp-2 text-[13px] font-semibold wrap-anywhere"
                  :title="task.track.title"
                  >{{ task.track.title }}</strong
                >
                <p
                  class="mt-0.5 truncate text-xs leading-5 text-white/72 empty:hidden"
                  :title="trackCredits(task.track)"
                >
                  {{ trackCredits(task.track) }}
                </p>
                <div
                  class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5"
                >
                  <span
                    class="download-badge"
                    role="status"
                    :data-phase="task.phase"
                    >{{
                      task.phase === 'running' && task.retryAttempt
                        ? `超时重试 ${task.retryAttempt}/2`
                        : phaseName[task.phase]
                    }}</span
                  >
                  <span
                    v-if="task.phase === 'failed' && task.track.catalog"
                    class="text-white/72"
                  >
                    {{ platformNames[task.track.catalog.platform] }}
                    <template v-if="task.quality">
                      · 请求音质
                      {{
                        playbackQualityLabel(
                          task.track.catalog.platform,
                          task.quality
                        )
                      }}</template
                    >
                  </span>
                  <span
                    v-if="
                      task.phase === 'running' || task.phase === 'cancelling'
                    "
                    class="text-white/72 tabular-nums"
                  >
                    {{ formatBytes(task.received)
                    }}{{
                      task.total !== null ? ' / ' + formatBytes(task.total) : ''
                    }}
                    <template v-if="task.total !== null">
                      ·
                      {{
                        Math.floor((task.received / task.total) * 100)
                      }}%</template
                    >
                  </span>
                </div>
                <p
                  v-if="task.error"
                  role="status"
                  class="mt-1 text-xs leading-5 wrap-anywhere text-[#ffc3ba]"
                >
                  {{ task.error }}
                </p>
                <progress
                  v-if="task.phase === 'running' || task.phase === 'cancelling'"
                  class="download-progress mt-2 block h-1.5 w-full max-w-72 rounded-full"
                  :aria-label="'下载《' + task.track.title + '》的进度'"
                  :value="task.total !== null ? task.received : undefined"
                  :max="task.total ?? 1"
                />
              </div>
              <div
                class="download-entry-actions flex flex-wrap items-center gap-1.5"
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
                  <BaseButton
                    class="download-button download-secondary"
                    :aria-label="'重新下载《' + task.track.title + '》'"
                    @click="queue.retry(task)"
                    >重新下载</BaseButton
                  >
                  <BaseButton
                    class="download-button download-quiet"
                    :aria-label="'移除任务《' + task.track.title + '》'"
                    @click="queue.dismiss(task)"
                    >移除任务</BaseButton
                  >
                </template>
              </div>
            </article>
          </TransitionGroup>
        </section>
      </Transition>

      <section
        class="download-glass p-4"
        data-download-records
        aria-labelledby="download-records-title"
        :aria-busy="loading"
      >
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h4
              id="download-records-title"
              tabindex="-1"
              class="scroll-mt-5 rounded-sm text-sm font-bold"
            >
              下载记录
            </h4>
            <span
              v-if="supported && (!loading || records.length)"
              class="text-xs text-white/70"
              >{{ records.length }} 个文件</span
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
              class="download-button download-secondary"
              icon="refresh-cw"
              :loading="loading"
              @click="refresh"
              >刷新记录</BaseButton
            >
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
                  ? '从上方下载歌曲。保存后，可在这里播放音频或打开下载目录。'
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
        <ul
          v-else
          class="mt-2 divide-y divide-white/10"
        >
          <li
            v-for="item in visibleRecords"
            :key="item.key"
            class="download-entry grid items-center gap-x-3 gap-y-2 py-2.5"
          >
            <!-- 旧下载没有封面时由缩略图组件显示默认封面。 -->
            <CoverThumbnail
              class="download-item-cover object-cover"
              :src="item.coverUrl || ''"
              :size="44"
              loading="lazy"
              alt=""
            />
            <div class="min-w-0">
              <b
                class="line-clamp-2 text-[13px] font-semibold wrap-anywhere"
                :title="item.title"
                >{{ item.title }}</b
              >
              <p
                class="mt-0.5 truncate text-xs leading-5 text-white/72 empty:hidden"
                :title="trackCredits(item)"
              >
                {{ trackCredits(item) }}
              </p>
              <p
                class="flex flex-wrap items-center gap-x-1.5 text-xs leading-5 text-white/70"
              >
                <span>{{ formatBytes(item.bytes) }}</span>
                <span aria-hidden="true">·</span>
                <span>{{
                  item.quality
                    ? playbackQualityLabel(item.platform, item.quality)
                    : '音质未报告'
                }}</span>
              </p>
            </div>
            <div
              class="download-entry-actions flex flex-wrap items-center gap-2"
            >
              <span
                class="download-badge"
                :data-phase="item.status"
              >
                {{
                  item.status === 'preview'
                    ? '试听已保存'
                    : item.status === 'full'
                      ? '音频已保存'
                      : '范围待确认'
                }}
              </span>
              <BaseButton
                class="download-button download-secondary"
                :loading="state.opening === item.key"
                :disabled="!!state.opening"
                :aria-label="
                  (item.status === 'preview' ? '播放试听《' : '播放下载《') +
                  item.title +
                  '》'
                "
                @click="playDownloaded(item)"
                >{{
                  item.status === 'preview' ? '播放试听' : '播放'
                }}</BaseButton
              >
            </div>
          </li>
        </ul>
        <p
          v-if="records.length"
          class="mt-1 text-xs leading-5 text-white/65"
        >
          试听文件只包含已保存的片段。更改下载目录后，原文件仍留在原处。
        </p>
      </section>
    </div>
  </div>
</template>

<style scoped>
.download-glass {
  min-width: 0;
  border: 1px solid rgb(255 255 255 / 13%);
  border-radius: 16px;
  background:
    linear-gradient(120deg, rgb(114 125 202 / 13%), transparent 48%),
    rgb(26 27 38 / 78%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 5%),
    0 8px 24px rgb(5 5 10 / 12%);
  backdrop-filter: blur(16px);
}

.liquid-win .download-glass {
  border-color: rgb(255 255 255 / 26%);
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
  width: 52px;
  height: 52px;
  border-radius: 12px;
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

.download-glass h4[tabindex]:focus-visible,
.download-button:focus-visible,
.download-search:has(input:focus-visible) {
  outline: 2px solid #c6d1ff;
  outline-offset: 2px;
}

.download-button:disabled {
  opacity: 0.62;
  cursor: default;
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

.download-badge[data-phase='failed'],
.download-badge[data-phase='preview'] {
  background: rgb(255 187 128 / 12%);
  color: #ffdcbe;
}

.download-badge[data-phase='full'] {
  background: rgb(128 220 190 / 11%);
  color: #bdeedf;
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
  min-height: 86px;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 8px;
  border-top: 1px solid rgb(255 255 255 / 10%);
  padding-top: 8px;
}

@container (max-width: 440px) {
  .download-entry {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .download-entry-actions {
    grid-column: 2;
  }
}

@container (max-width: 405px) {
  .download-current-info {
    flex-basis: 0;
  }

  .download-current-action {
    width: 100%;
    padding-inline-start: 64px;
  }

  .download-record-tools {
    width: 100%;
  }

  .download-search {
    flex: 1 1 115px;
  }
}

@media (prefers-reduced-motion: no-preference) {
  .downloads-motion .download-button {
    transition: transform 150ms ease;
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
