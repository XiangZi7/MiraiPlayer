<script setup lang="ts">
import { computed, onActivated, reactive, toRefs, watch } from 'vue'
import { useRouter } from 'vue-router'
import { isTauri } from '@tauri-apps/api/core'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  isLinkedMusicPlatform,
  normalizeDownloadQuality,
  playbackQualityLabel,
} from '@/constants/music'
import { notify } from '@/services/notification'
import { registerDownloadedLocalAudio } from '@/services/player/local-audio'
import { downloadQueue } from '@/services/player/download-queue'
import { usePlayerStore } from '@/stores/player'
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
const current = computed(() => player.tracks[player.state.idx])
// 为下载请求读取已经应用的网易云音质偏好。
const downloadQuality = computed(() =>
  normalizeDownloadQuality(player.state.settings.downloadQuality)
)
// 下载统计用网易云音质名称显示同一偏好。
const quality = computed(() =>
  playbackQualityLabel('netease', downloadQuality.value)
)
// 响应式状态
const state = reactive({
  // 只展示原生文件和元数据验证过的真实下载。
  records: [] as DownloadedTrack[],
  // 当前是否在读取真实记录。
  loading: false,
  // 只显示正在准备播放的真实下载记录。
  opening: '',
})
const { records, loading } = toRefs(state)
const queue = downloadQueue
const activeDownloads = computed(
  () =>
    queue.state.tasks.filter(
      task => task.phase === 'running' || task.phase === 'cancelling'
    ).length
)
const phaseName = {
  queued: '等待下载',
  running: '下载中',
  cancelling: '正在取消',
  failed: '下载失败',
  cancelled: '已取消',
} as const

// 显示实际字节数，不沿用演示任务的固定容量。
function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(1)} KiB`
  return `${(value / 1024 ** 2).toFixed(1)} MiB`
}

// 刷新真实完成记录；浏览器不调用原生存储接口。
async function refresh(): Promise<void> {
  if (!supported || state.loading) return
  state.loading = true
  const prior = queue.lastSaved.value
  try {
    const records = await listDownloads()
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
  if (
    supported &&
    track?.catalog &&
    isLinkedMusicPlatform(track.catalog.platform)
  )
    queue.enqueue(
      track,
      track.catalog.platform === 'netease' ? downloadQuality.value : undefined
    )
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
  <!-- 下载页面：真实本机任务和文件记录，不使用原稿演示下载数据。 -->
  <div
    class="page-panel import-files hidden"
    data-panel="downloads"
  >
    <!-- 页头波普点缀：与详情页同一半调配方，只铺页头带。 -->
    <div class="pg-head dl-pop-head">
      <span
        class="dl-pop-dots pop-halftone"
        aria-hidden="true"
      />
      <h3>下载管理</h3>
      <p>
        {{
          supported
            ? '将平台允许下载的音频保存到本机目录。'
            : '在桌面客户端中可将音频保存到本机目录。'
        }}
      </p>
    </div>
    <!-- 内容导航：沿用平台对接、上传与下载的公共标签条。 -->
    <PlayerTabs
      class="pg-tabs mt-4 inline-flex max-w-full flex-wrap gap-1 rounded-full p-1"
      role="tablist"
      aria-label="内容导入分类"
      hook="data-src-tab"
      :options="[
        { label: '平台对接', value: 'connect' },
        { label: '本地曲目', value: 'upload' },
        { label: '下载管理', value: 'downloads' },
      ]"
    />
    <!-- 下载统计：只从原生完成记录和实际进行中的请求推导。 -->
    <div class="lib-stats mt-4 grid grid-cols-3 gap-2.5">
      <div>
        <b>{{ supported ? records.length : '—' }}</b><span>文件已保存</span>
      </div>
      <div>
        <b>{{ activeDownloads }}</b><span>正在下载</span>
      </div>
      <div>
        <b class="stat-text">{{ quality }}</b><span>网易云下载偏好</span>
      </div>
    </div>
    <!-- 下载工具栏：当前歌曲的真实下载、目录与存储设置入口。 -->
    <div
      class="pl-actions import-actions mt-[18px] flex flex-wrap items-center gap-2"
    >
      <BaseButton
        class="banner-play rounded-full px-[16px] py-[9px] text-[12px]"
        :disabled="
          !supported || !isLinkedMusicPlatform(current?.catalog?.platform)
        "
        @click="downloadCurrent"
        >下载当前歌曲</BaseButton
      >
      <BaseButton
        class="imp-pick rounded-full px-[12px] py-[7px] text-[12px]"
        :disabled="!supported"
        @click="openFolder"
        >打开下载目录</BaseButton
      >
      <BaseButton
        class="imp-pick rounded-full px-[12px] py-[7px] text-[12px]"
        v-if="supported"
        :disabled="loading"
        :loading="loading"
        @click="refresh"
        >刷新记录</BaseButton
      >
      <BaseButton
        class="imp-pick rounded-full px-[12px] py-[7px] text-[12px]"
        @click="openSettings"
        >存储设置</BaseButton
      >
    </div>
    <p class="src-note mt-2 break-words">
      {{
        current?.catalog?.platform === 'qq'
          ? 'QQ 音乐当前仅提供在线播放试听。'
          : current?.catalog && !isLinkedMusicPlatform(current.catalog.platform)
            ? '当前曲目通过公开来源在线播放。'
            : current?.catalog
              ? `当前歌曲：${current.title}`
              : '请选择已导入或搜索到的在线歌曲。'
      }}
    </p>
    <section
      v-if="queue.state.tasks.length"
      aria-labelledby="download-queue-title"
    >
      <div class="mt-5 flex flex-wrap items-center justify-between gap-2">
        <h4
          id="download-queue-title"
          class="import-section-title"
        >
          下载队列 · {{ queue.waiting.value }} 首等待
        </h4>
        <BaseButton
          class="imp-pick min-h-8 rounded-full px-3 text-xs font-semibold"
          :aria-pressed="queue.state.paused"
          @click="queue.togglePause"
        >
          {{ queue.state.paused ? '继续队列' : '暂停队列' }}
        </BaseButton>
      </div>
      <p
        v-if="queue.state.paused"
        role="status"
        class="mb-3 text-xs text-white/65"
      >
        队列已暂停，已开始的下载会继续。
      </p>
      <TransitionGroup
        tag="div"
        name="download-task"
        :css="player.state.settings.motion"
        class="grid gap-2"
      >
        <article
          v-for="task in queue.state.tasks"
          :key="task.id"
          class="file-row flex flex-wrap items-center gap-3 rounded-[13px] border border-transparent px-3 py-2.5"
          data-download-task
        >
          <div class="min-w-0 flex-1 basis-36">
            <strong
              class="block truncate text-[13px]"
              :title="task.track.title"
              >{{ task.track.title }}</strong
            >
            <p class="mt-1 mb-0 text-xs text-white/65">
              {{ phaseName[task.phase] }}
              <template
                v-if="task.phase === 'running' || task.phase === 'cancelling'"
              >
                · {{ formatBytes(task.received)
                }}{{
                  task.total != null ? ' / ' + formatBytes(task.total) : ''
                }}
              </template>
            </p>
            <p
              v-if="task.error"
              role="status"
              class="mt-1 mb-0 text-xs break-words text-white/65"
            >
              {{ task.error }}
            </p>
            <progress
              v-if="task.phase === 'running' || task.phase === 'cancelling'"
              class="mt-1 block h-1 w-full max-w-64 accent-white"
              :aria-label="'下载《' + task.track.title + '》的进度'"
              :value="task.total ? task.received : undefined"
              :max="task.total || 1"
            />
          </div>
          <BaseButton
            v-if="
              task.phase === 'queued' ||
              task.phase === 'running' ||
              task.phase === 'cancelling'
            "
            class="imp-pick min-h-8 shrink-0 rounded-full px-3 text-xs font-semibold"
            :disabled="task.phase === 'running' && !task.ready"
            :loading="task.phase === 'cancelling'"
            :aria-label="'取消下载《' + task.track.title + '》'"
            @click="queue.cancelTask(task)"
            >取消</BaseButton
          >
          <template v-else>
            <BaseButton
              class="imp-pick min-h-8 shrink-0 rounded-full px-3 text-xs font-semibold"
              :aria-label="'重新下载《' + task.track.title + '》'"
              @click="queue.retry(task)"
              >重新下载</BaseButton
            >
            <BaseButton
              class="imp-pick min-h-8 shrink-0 rounded-full px-3 text-xs font-semibold"
              :aria-label="'移除任务《' + task.track.title + '》'"
              @click="queue.dismiss(task)"
              >移除任务</BaseButton
            >
          </template>
        </article>
      </TransitionGroup>
    </section>
    <!-- 下载记录内容：加载在区域中央，空态不展示固定测试文件。 -->
    <h4 class="import-section-title">下载记录</h4>
    <section
      class="relative min-h-[120px]"
      aria-label="已保存的下载文件"
      :aria-busy="loading"
    >
      <div
        v-if="loading && !records.length"
        class="absolute inset-0 grid place-items-center"
        role="status"
        aria-label="正在读取下载记录"
      >
        <span
          class="size-5 animate-spin rounded-full border-2 border-white/20 border-t-white/80"
        />
      </div>
      <!-- 空态波普贴纸：与搜索页空态同一 framed 贴纸规格，下方保留原空态文案。 -->
      <div
        v-else-if="!records.length"
        class="dl-empty"
        data-empty-state
        role="img"
        aria-label="没有真实下载记录"
      >
        <img
          class="pop-sticker pop-sticker--framed dl-empty-art"
          style="--pop-sticker-angle: -3deg"
          src="/images/pop-boombox.webp"
          alt=""
          loading="lazy"
          decoding="async"
        />
        <p>没有真实下载记录</p>
      </div>
      <div
        v-else
        class="space-y-[7px]"
      >
        <article
          v-for="item in records"
          :key="item.key"
          class="file-row flex min-h-[62px] flex-wrap items-center gap-[12px] rounded-[13px] border border-transparent px-[12px] py-[10px]"
        >
          <svg
            class="size-5 flex-none text-white/50"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.7"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5" />
          </svg>
          <div class="min-w-0 flex-1">
            <b
              class="block truncate text-[13px] font-semibold"
              :title="item.fileName"
              >{{ item.title }}</b
            >
            <p
              class="mt-1 mb-0 truncate text-[12px] leading-[18px] text-white/65"
            >
              {{ item.artist }} · {{ formatBytes(item.bytes) }} ·
              {{
                item.quality
                  ? playbackQualityLabel(item.platform, item.quality)
                  : '平台未报告实际音质'
              }}
            </p>
          </div>
          <span
            class="max-w-[45%] rounded-full bg-white/5 px-2.5 py-1 text-[12px] leading-[18px] text-white/70"
            >{{
              item.status === 'preview'
                ? '试听已保存'
                : item.status === 'full'
                  ? '音频已保存'
                  : '已保存 · 权限状态待确认'
            }}</span
          >
          <BaseButton
            class="imp-pick min-h-8 shrink-0 rounded-full px-3 text-xs font-semibold"
            :loading="state.opening === item.key"
            :disabled="!!state.opening"
            :aria-label="
              (item.status === 'preview' ? '播放试听《' : '播放下载《') +
              item.title +
              '》'
            "
            @click="playDownloaded(item)"
            >{{ item.status === 'preview' ? '播放试听' : '播放' }}</BaseButton
          >
        </article>
      </div>
    </section>
    <p class="src-note mt-3">
      下载文件可在此播放，试听文件只播放已保存的片段。切换保存目录后，原文件仍留在原处。
    </p>
  </div>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .download-task-enter-active,
  .download-task-leave-active {
    transition: opacity 160ms ease;
  }
  .download-task-enter-from,
  .download-task-leave-to {
    opacity: 0;
  }
}
/* 页头半调点阵：与歌手详情页同一配方（点阵色 9%、同尺寸），只铺页头带。 */
.dl-pop-head {
  position: relative;
}
.dl-pop-dots {
  position: absolute;
  inset: -6px -10px;
  --pop-halftone-color: rgb(255 255 255 / 9%);
}
.dl-pop-head > :not(.dl-pop-dots) {
  position: relative;
}
/* 空态贴纸块：贴纸图在上、文案在下，高度与原空态占位一致。 */
.dl-empty {
  display: flex;
  min-height: 120px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 18px 16px;
}
.dl-empty-art {
  width: 120px;
  height: 120px;
  border-radius: 16px;
  object-fit: cover;
}
.dl-empty p {
  font-size: 12.5px;
  opacity: 0.62;
}
</style>
