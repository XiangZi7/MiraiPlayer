<script setup lang="ts">
import { computed, onMounted, reactive, toRefs } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { usePlayer } from '@/composables/usePlayer'
import { neteaseDownloadQualities } from '@/constants/music'
import { notify } from '@/services/notification'
import { downloadAccess } from '@/services/player/download-access'
import {
  getStorageInfo,
  chooseStorageDirectory,
  openStorageDirectory,
  clearAudioCache,
  isNativeStorageSupported,
  type StorageInfo,
  type StorageDirectoryKind,
} from '@/services/storage'

const player = usePlayer()
const { settings } = toRefs(player.state)
const supported = isNativeStorageSupported()
const directories = [
  { kind: 'download', key: 'downloadDirectory', label: '下载保存目录' },
  { kind: 'cache', key: 'cacheDirectory', label: '音频缓存目录' },
] as const
// 只列出当前设备有权配置的目录，浏览器预览保留缓存目录说明。
const visibleDirectories = computed(() =>
  directories.filter(item => item.kind === 'cache' || downloadAccess.allowed)
)
// 响应式状态
const state = reactive({
  // 真实原生统计，浏览器预览不使用演示目录代替。
  info: null as StorageInfo | null,
  // 当前原生操作，仅在发起操作的按钮或首次读取的统计区内显示等待状态。
  pending: null as 'refresh' | 'clear' | StorageDirectoryKind | null,
  // 清理只删除本应用专有音频缓存，必须明确确认。
  confirmClear: false,
})
const { info, pending, confirmClear } = toRefs(state)
const busy = computed(() => state.pending !== null)
// 合计和环图只统计当前显示的条目，未解锁时不计入下载占用。
const totalBytes = computed(() =>
  state.info
    ? state.info.cacheBytes +
      (downloadAccess.allowed ? state.info.downloadBytes : 0)
    : null
)
// 用两类文件的实际字节占比绘制环图，空目录和未读取状态共用无分段底环。
const cacheShare = computed(() =>
  state.info && totalBytes.value
    ? `${(state.info.cacheBytes / totalBytes.value) * 100}%`
    : undefined
)
const cacheUsage = computed(() =>
  state.info ? bytes(state.info.cacheBytes) : '—'
)
const downloadUsage = computed(() =>
  state.info ? bytes(state.info.downloadBytes) : '—'
)

// 以二进制容量显示真实文件字节，不使用固定的演示占用数字。
function bytes(value: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB']
  const index =
    value > 0
      ? Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)))
      : 0
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`
}

// 读取目录和实际占用，只填充缺失的目录草稿，不覆盖用户刚选择的路径。
async function refresh(): Promise<void> {
  if (!supported || busy.value) return
  state.pending = 'refresh'
  try {
    state.info = await getStorageInfo()
    if (!player.state.settings.cacheDirectory)
      player.setSetting('cacheDirectory', state.info.cacheDirectory)
    if (downloadAccess.allowed && !player.state.settings.downloadDirectory)
      player.setSetting('downloadDirectory', state.info.downloadDirectory)
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '无法读取存储信息。',
      'error'
    )
  } finally {
    state.pending = null
  }
}

// 文件选择结束后再核验授权，防止锁定期间返回的旧结果写入草稿。
async function choose(kind: StorageDirectoryKind): Promise<void> {
  if (!supported || busy.value) return
  state.pending = kind
  try {
    const directory = await chooseStorageDirectory(kind)
    if (directory && (kind === 'cache' || downloadAccess.allowed))
      player.setSetting(
        kind === 'cache' ? 'cacheDirectory' : 'downloadDirectory',
        directory
      )
  } catch (error) {
    notify(error instanceof Error ? error.message : '目录选择失败。', 'error')
  } finally {
    state.pending = null
  }
}

// 打开当前已经应用的目录，不用未提交路径启动系统程序。
async function openDirectory(kind: StorageDirectoryKind): Promise<void> {
  try {
    await openStorageDirectory(kind)
  } catch (error) {
    notify(error instanceof Error ? error.message : '无法打开目录。', 'error')
  }
}

// 用户确认后仅清除固定自有音频缓存，不清理下载文件、歌单、账号与偏好。
async function clearCache(): Promise<void> {
  if (!supported || busy.value) return
  state.confirmClear = false
  state.pending = 'clear'
  try {
    const result = await clearAudioCache()
    state.info = await getStorageInfo()
    notify(
      result.removedFiles
        ? `已清理 ${result.removedFiles} 个音频缓存，释放 ${bytes(result.removedBytes)}。`
        : '没有可清理的音频缓存。'
    )
  } catch (error) {
    notify(error instanceof Error ? error.message : '清理缓存失败。', 'error')
  } finally {
    state.pending = null
  }
}
onMounted(refresh)
</script>

<template>
  <!-- 环图与图例只反映桌面端统计到的文件，目录草稿不会改变已应用的统计。 -->
  <section class="storage-panel min-w-0 space-y-3">
    <div class="set-card rounded-2xl border border-transparent px-4 py-1">
      <div
        class="storage-usage relative grid items-center py-3"
        :class="{ 'has-usage': totalBytes }"
        aria-label="本机存储占用"
        role="group"
        :aria-busy="pending === 'refresh' || pending === 'clear'"
      >
        <div
          class="storage-ring relative grid aspect-square w-full place-items-center justify-self-center text-center"
          :style="{ '--cache-share': cacheShare }"
        >
          <div class="grid justify-items-center gap-1">
            <b class="font-bold text-white tabular-nums">
              {{ totalBytes === null ? '—' : bytes(totalBytes) }}
            </b>
            <span class="text-xs leading-5 text-white/60">{{
              info ? '合计占用' : supported ? '暂无统计' : '桌面版可用'
            }}</span>
          </div>
        </div>
        <div class="min-w-0">
          <!-- 数量与对应的容量同组展示，未取得统计时区分未知和真实的零。 -->
          <dl class="m-0 divide-y divide-white/10">
            <div class="storage-stat">
              <dt>
                音频缓存
                <small v-if="info">{{ info.cacheFiles }} 个文件</small>
              </dt>
              <dd>{{ cacheUsage }}</dd>
            </div>
            <div
              v-if="downloadAccess.allowed"
              class="storage-stat"
            >
              <dt>
                已登记下载
                <small v-if="info">{{ info.downloadCount }} 份</small>
              </dt>
              <dd>{{ downloadUsage }}</dd>
            </div>
          </dl>
          <div class="mt-3 flex flex-wrap gap-2">
            <BaseButton
              class="imp-pick storage-action inline-flex min-h-8 items-center justify-center gap-1.5 rounded-full px-3 text-xs leading-5 font-semibold"
              icon="trash-2"
              :loading="pending === 'clear'"
              :disabled="!supported || busy || !info?.cacheFiles"
              @click="confirmClear = true"
              >清理音频缓存</BaseButton
            >
            <BaseButton
              class="imp-pick storage-action inline-flex min-h-8 items-center justify-center gap-1.5 rounded-full px-3 text-xs leading-5 font-semibold"
              icon="refresh-cw"
              :loading="pending === 'refresh' && !!info"
              :disabled="!supported || busy"
              @click="refresh"
              >刷新占用</BaseButton
            >
          </div>
        </div>
        <div
          v-if="pending === 'refresh' && !info"
          class="absolute inset-0 grid place-items-center rounded-xl bg-black/75 text-xs"
          role="status"
        >
          正在读取存储信息…
        </div>
      </div>

      <!-- 文件夹图标打开已应用的路径，右侧选择按钮仅修改当前草稿。 -->
      <div
        v-for="directory in visibleDirectories"
        :key="directory.kind"
        class="storage-directory grid items-center gap-x-2 gap-y-1 border-t border-white/10 py-2"
      >
        <label
          class="text-sm font-semibold text-white"
          :for="directory.kind + '-directory'"
          >{{ directory.label }}</label
        >
        <BaseButton
          class="imp-pick storage-action grid size-8 place-items-center rounded-full"
          icon="folder-open"
          :disabled="!supported || busy"
          :aria-label="'打开已应用的' + directory.label"
          :title="'打开已应用的' + directory.label"
          @click="openDirectory(directory.kind)"
        />
        <input
          :id="directory.kind + '-directory'"
          :value="settings[directory.key]"
          :title="settings[directory.key]"
          aria-describedby="storage-directory-help"
          readonly
          :placeholder="
            !supported
              ? '桌面版可用'
              : pending === 'refresh'
                ? '正在读取…'
                : '暂无目录'
          "
          class="h-8 min-w-0 truncate rounded-lg border border-white/10 bg-white/5 px-2 text-xs leading-5 text-white placeholder:text-white/55 focus:text-clip"
        />
        <BaseButton
          class="imp-pick storage-action inline-flex min-h-8 items-center gap-1 rounded-full px-3 text-xs leading-5 font-semibold"
          :loading="pending === directory.kind"
          :disabled="!supported || busy"
          :aria-label="'选择' + directory.label"
          @click="choose(directory.kind)"
          >选择目录<Icon
            v-if="pending !== directory.kind"
            :icon="uiIcons['chevron-right']"
            class="size-4"
            aria-hidden="true"
        /></BaseButton>
      </div>
      <p
        id="storage-directory-help"
        class="m-0 border-t border-white/10 py-2 text-xs leading-5 text-white/60"
      >
        {{
          supported
            ? '选择的目录在应用或保存后生效，更换目录不会迁移或删除旧文件。'
            : '请在桌面版设置本机目录。'
        }}
      </p>
    </div>

    <!-- 下载音质与播放进度仍由设置底部的应用或保存操作统一提交。 -->
    <div class="set-card rounded-2xl border border-transparent px-4 py-1">
      <div
        v-if="downloadAccess.allowed"
        class="set-row flex flex-wrap items-center gap-3 py-3"
      >
        <div class="set-txt min-w-0 flex-1 basis-44">
          <b>网易云音乐下载音质</b>
          <span id="download-quality-help"
            >下载网易云音乐时优先请求此档位，实际音质及可下载内容由平台返回。</span
          >
        </div>
        <BaseChoiceMenu
          variant="field"
          label="网易云音乐下载音质"
          description-id="download-quality-help"
          :value="settings.downloadQuality"
          :options="neteaseDownloadQualities"
          :motion="settings.motion"
          @select="player.setSetting('downloadQuality', $event)"
        />
      </div>
      <div class="set-row flex items-center gap-3 py-3">
        <div class="set-txt min-w-0 flex-1">
          <b>记住当前歌曲与进度</b>
          <span id="remember-playback-help"
            >缓存队列、收藏、公开曲目和已应用偏好，重启后恢复位置但不自动播放。Cookie、token
            和临时音频地址不会保存。</span
          >
        </div>
        <BaseButton
          class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
          :class="{ on: settings.rememberPlayback }"
          role="switch"
          :aria-checked="settings.rememberPlayback"
          aria-label="记住当前歌曲与进度"
          aria-describedby="remember-playback-help"
          @click="
            player.setSetting('rememberPlayback', !settings.rememberPlayback)
          "
          ><i
        /></BaseButton>
      </div>
    </div>
    <p class="mx-1 mb-0 text-xs leading-5 text-white/60">
      桌面版会在后台保存符合条件的完整音频。再次播放时，确认当前来源仍允许整曲播放后才使用缓存。清理仅针对音频缓存，不影响其他本机文件。
    </p>

    <!-- 清理前明确区分两类文件，操作区始终在可滚动的说明下方。 -->
    <BaseDialog
      v-model="confirmClear"
      labelled-by="cache-clear-title"
      described-by="cache-clear-help"
      class="storage-confirm"
    >
      <div class="panel-scroll min-h-0 overflow-y-auto p-5">
        <h3
          id="cache-clear-title"
          class="m-0 text-[15px] font-bold"
        >
          清理音频缓存？
        </h3>
        <p
          id="cache-clear-help"
          class="mt-2.5 mb-0 text-xs leading-relaxed text-white/75"
        >
          只删除本应用专有目录中已识别的音频缓存。本机歌曲、账号关联、导入歌单、EQ
          预设和播放偏好均保留。
        </p>
      </div>
      <div class="panel-actions flex flex-wrap justify-end gap-2 px-5 py-3">
        <BaseButton
          class="imp-pick storage-action rounded-full px-[13px] py-[7px] text-xs leading-5"
          @click="confirmClear = false"
          >取消</BaseButton
        >
        <BaseButton
          class="storage-action rounded-full border border-rose-200/30 bg-rose-500/25 px-3 py-1.5 text-xs leading-5 font-semibold text-rose-50 hover:bg-rose-500/40"
          @click="clearCache"
          >确认清理</BaseButton
        >
      </div>
    </BaseDialog>
  </section>
</template>

<style scoped>
.storage-panel {
  container-type: inline-size;
}
.storage-usage {
  --storage-cache: var(--pop-mint);
  --storage-download: var(--pop-violet);
  grid-template-columns: minmax(112px, 1fr) minmax(228px, 1.35fr);
  gap: clamp(14px, 5cqi, 36px);
  max-width: 560px;
  margin-inline: auto;
}
.storage-ring {
  container-type: inline-size;
  max-width: clamp(140px, 21vh, 172px);
}
.storage-ring::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: rgb(255 255 255 / 12%);
  mask-image: radial-gradient(circle, transparent 51%, black 52%);
}
.has-usage .storage-ring::before {
  background: conic-gradient(
    var(--storage-cache) 0 var(--cache-share),
    var(--storage-download) var(--cache-share) 100%
  );
}
.storage-ring b {
  font-size: clamp(12px, 11cqi, 20px);
}
.storage-stat {
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 10px;
  padding-block: 8px;
  font-size: 14px;
  font-weight: 600;
}
.storage-stat::before {
  content: '';
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: rgb(255 255 255 / 24%);
}
.has-usage .storage-stat::before {
  background: var(--storage-cache);
}
.has-usage .storage-stat + .storage-stat::before {
  background: var(--storage-download);
}
.storage-stat small {
  margin-inline-start: 6px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
  color: rgb(255 255 255 / 60%);
}
.storage-stat dd {
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.storage-directory {
  grid-template-columns: 6.5em 32px minmax(0, 1fr) auto;
}
.storage-action:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.storage-action.imp-pick:enabled:hover {
  background-color: rgb(255 255 255 / 16%);
}
.storage-panel .storage-confirm[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
@media (prefers-reduced-motion: no-preference) {
  .storage-action {
    transition:
      background-color 150ms ease,
      opacity 150ms ease;
  }
  .settings-calm .storage-action {
    transition: none;
  }
}
@container (max-width: 400px) {
  .storage-usage {
    grid-template-columns: 1fr;
  }
  .storage-ring {
    max-width: 124px;
  }
  .storage-directory {
    grid-template-columns: 32px minmax(0, 1fr) auto;
  }
  .storage-directory label {
    grid-column: 1 / -1;
  }
}
</style>
