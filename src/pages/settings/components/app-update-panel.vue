<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { Icon } from '@iconify/vue/offline'
import arrowUpRight from '@iconify-icons/lucide/arrow-up-right'
import badgeCheck from '@iconify-icons/lucide/badge-check'
import cloudDownload from '@iconify-icons/lucide/cloud-download'
import packageCheck from '@iconify-icons/lucide/package-check'
import { uiIcons, type UiIconName } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import { updateSources } from '@/services/update-preferences'
import { useAppUpdaterStore } from '@/stores/app-updater'

const { state: player, setSetting } = usePlayer()
const updater = useAppUpdaterStore()
const state = updater.state
const currentVersion = __APP_INFO__.version
const busy = computed(() =>
  ['checking', 'downloading', 'installing'].includes(state.phase)
)
const manualRelease = computed(
  () => state.phase === 'available' && state.reason === 'manual'
)
const downloading = computed(() => state.phase === 'downloading')
// 总量未知时只报告已接收的字节数，不估算百分比。
const downloadSize = computed(() => {
  const received = (state.downloaded / 1048576).toFixed(1)
  return state.total > 0
    ? `${received} / ${(state.total / 1048576).toFixed(1)} MiB`
    : `已下载 ${received} MiB`
})
const progress = computed(() =>
  state.total > 0
    ? Math.min(99, Math.round((100 * state.downloaded) / state.total))
    : undefined
)
// 状态图标只在阶段变化时切换，连续下载进度不重建控件。
const statusIcon = computed(() => {
  switch (state.phase) {
    case 'latest':
      return badgeCheck
    case 'ready':
      return packageCheck
    case 'error':
      return uiIcons['circle-alert']
    case 'checking':
      return uiIcons['refresh-cw']
    default:
      return cloudDownload
  }
})
const targetVersion = computed(() =>
  state.version && !['latest', 'checking', 'idle'].includes(state.phase)
    ? state.version
    : ''
)
const actionIcon = computed<UiIconName>(() =>
  state.phase === 'ready'
    ? 'arrow-up'
    : state.phase === 'available'
      ? 'download'
      : 'refresh-cw'
)
const status = computed(() => {
  switch (state.phase) {
    case 'checking':
      return '正在检查更新…'
    case 'latest':
      return '当前已是最新版本'
    case 'available':
      return '发现新版本'
    case 'downloading':
      return '正在下载更新'
    case 'ready':
      return state.deferred ? '已就绪，可稍后安装' : '更新已就绪'
    case 'installing':
      return '正在安装，即将重启…'
    case 'error':
      return state.errorStage === 'install'
        ? '更新安装失败'
        : state.errorStage === 'download'
          ? '下载或签名校验失败'
          : '检查更新失败'
    default:
      return '检查播放器更新'
  }
})
const actionLabel = computed(() => {
  if (state.phase === 'checking') return '检查中'
  if (state.phase === 'downloading') return '下载中'
  if (state.phase === 'installing') return '安装中'
  if (manualRelease.value) return '前往下载'
  switch (state.phase) {
    case 'available':
      return '下载更新'
    case 'ready':
      return '立即更新'
    case 'error':
      return '重试'
    default:
      return state.reason === 'manual' ? '检查更新' : '检查并下载更新'
  }
})

// 根据当前阶段检查版本、重新下载或安装，手动更新入口打开正式发行页。
function runAction(): void {
  if (busy.value) return
  if (manualRelease.value) {
    void updater.openRelease()
  } else if (
    state.phase === 'ready' ||
    (state.phase === 'error' && state.errorStage === 'install')
  ) {
    void updater.command('install')
  } else if (
    state.phase === 'available' ||
    (state.phase === 'error' && state.errorStage === 'download')
  ) {
    void updater.command('download')
  } else {
    void updater.command('check')
  }
}

// 自定义地址在提交草稿时统一校验，输入过程中允许暂不完整的地址。
function editProxy(event: Event): void {
  setSetting('updateDownloadProxy', (event.target as HTMLInputElement).value)
}

onMounted(() => void updater.start())
</script>

<template>
  <!-- 应用更新卡与标题栏共用当前版本检查、下载和安装进度。 -->
  <section
    :class="{ 'update-motion': player.settings.motion }"
    aria-labelledby="app-update-heading"
  >
    <h3
      id="app-update-heading"
      class="pg-secttl m-[0_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-60"
    >
      应用更新
    </h3>
    <div
      class="set-card update-card py-1"
      :data-phase="state.phase"
    >
      <!-- 版本状态与发行说明共用左栏，主操作保留独立的点击区域。 -->
      <div class="update-summary">
        <div class="update-identity">
          <span
            class="update-symbol"
            aria-hidden="true"
          >
            <Transition
              name="update-fade"
              mode="out-in"
            >
              <Icon
                :key="state.phase"
                :icon="statusIcon"
                class="size-6"
              />
            </Transition>
          </span>
          <div class="min-w-0">
            <div
              role="status"
              aria-live="polite"
              class="update-heading"
            >
              <Transition
                name="update-fade"
                mode="out-in"
              >
                <strong
                  :key="status"
                  class="update-title"
                  >{{ status }}</strong
                >
              </Transition>
              <span
                v-if="targetVersion"
                class="update-version"
                >v{{ targetVersion }}</span
              >
            </div>
            <div class="update-meta">
              <span>当前版本 v{{ currentVersion }}</span>
              <BaseButton
                v-if="!manualRelease"
                class="release-notes"
                aria-label="查看发行说明"
                title="查看 GitHub Releases 发行说明"
                @click="updater.openRelease()"
                >发行说明<Icon
                  :icon="arrowUpRight"
                  class="size-3.5"
                  aria-hidden="true"
              /></BaseButton>
            </div>
          </div>
        </div>
        <div
          class="update-actions"
          :role="downloading ? 'progressbar' : undefined"
          :aria-label="downloading ? '更新下载进度' : undefined"
          :aria-valuenow="downloading ? progress : undefined"
          :aria-valuetext="downloading ? downloadSize : undefined"
        >
          <BaseButton
            v-if="state.phase === 'ready'"
            class="update-action update-later"
            :disabled="state.deferred"
            @click="updater.command('defer')"
            >暂不更新</BaseButton
          >
          <BaseButton
            class="update-action update-primary"
            :icon="downloading ? undefined : actionIcon"
            :loading="busy && !downloading"
            :disabled="downloading"
            :aria-busy="busy || undefined"
            @click="runAction"
          >
            <!-- 下载时按钮底色表示进度，连续更新只改变填充比例和数字。 -->
            <template v-if="downloading">
              <span
                aria-hidden="true"
                class="update-track"
                :style="
                  progress === undefined
                    ? undefined
                    : { transform: 'scaleX(' + progress / 100 + ')' }
                "
              />
              <span class="update-progress">
                <span class="flex items-center justify-center gap-1.5">
                  {{ actionLabel
                  }}<b v-if="progress !== undefined">{{ progress }}%</b>
                </span>
                <small>{{ downloadSize }}</small>
              </span>
            </template>
            <template v-else>{{ actionLabel }}</template>
          </BaseButton>
        </div>
      </div>
      <Transition name="update-fade">
        <details
          v-if="state.phase === 'error' && state.error"
          class="update-error"
        >
          <summary
            class="w-fit cursor-pointer rounded-sm focus-visible:outline-2"
          >
            错误详情
          </summary>
          <p
            class="panel-scroll mt-2 max-h-24 overflow-auto break-all whitespace-pre-wrap"
          >
            {{ state.error }}
          </p>
        </details>
      </Transition>
      <!-- 自动发现使用已保存的开关，手动检查始终由上方按钮触发。 -->
      <div class="set-row flex items-center gap-[14px] py-3">
        <div class="set-txt min-w-0 flex-1">
          <b>自动检查更新</b
          ><span id="auto-update-help"
            >启动后及每 6 小时检查新版本，发现更新时在右上角提示。</span
          >
        </div>
        <BaseButton
          class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
          :class="{ on: player.settings.autoUpdate }"
          role="switch"
          aria-label="自动检查更新"
          aria-describedby="auto-update-help"
          :aria-checked="player.settings.autoUpdate"
          @click="setSetting('autoUpdate', !player.settings.autoUpdate)"
          ><i
        /></BaseButton>
      </div>
      <!-- 更新下载线路设置区。 -->
      <div
        class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 py-3"
      >
        <div class="set-txt min-w-0 flex-1 basis-[165px]">
          <b>更新下载线路</b
          ><span id="update-source-help"
            >自动模式优先尝试加速线路，失败后使用 GitHub 直连。</span
          >
        </div>
        <!-- 线路下拉框只更新设置草稿，随自定义地址一起提交。 -->
        <BaseChoiceMenu
          variant="field"
          label="更新下载线路"
          description-id="update-source-help"
          :value="player.settings.updateSource"
          :options="updateSources"
          :motion="player.settings.motion"
          @select="setSetting('updateSource', $event)"
        />
      </div>
      <Transition name="update-fade">
        <div
          v-if="player.settings.updateSource === 'custom'"
          class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 py-3"
        >
          <label
            for="update-proxy"
            class="set-txt min-w-0 flex-1 basis-[135px]"
            ><b>下载加速地址</b><span>填写 HTTPS 转发前缀地址。</span></label
          >
          <input
            id="update-proxy"
            class="update-field min-w-0 flex-1 basis-[185px]"
            type="url"
            spellcheck="false"
            placeholder="https://ghfast.top/"
            autocomplete="off"
            maxlength="2048"
            :value="player.settings.updateDownloadProxy"
            @input="editProxy"
          />
        </div>
      </Transition>
    </div>
  </section>
</template>

<style scoped>
.update-card {
  --tone: 167 200 255;
  position: relative;
  container-type: inline-size;
}
.update-card:is([data-phase='latest'], [data-phase='ready']) {
  --tone: 100 233 206;
}
.update-card[data-phase='error'] {
  --tone: 255 156 162;
}
.update-card::before {
  position: absolute;
  inset: 0;
  content: '';
  border-radius: inherit;
  background: radial-gradient(
    ellipse 240px 125px at 5% 0%,
    rgb(var(--tone) / 10%),
    transparent
  );
  pointer-events: none;
}
.update-summary,
.update-identity,
.update-actions,
.update-heading,
.update-meta,
.update-action,
.release-notes {
  display: flex;
  align-items: center;
}
.update-summary {
  position: relative;
  justify-content: space-between;
  gap: 14px;
  padding-block: 14px;
}
.update-identity {
  gap: 13px;
  min-width: 0;
}
.update-symbol {
  flex: none;
  display: grid;
  place-items: center;
  width: 46px;
  height: 46px;
  border-radius: 15px;
  color: rgb(var(--tone));
  border: 1px solid rgb(var(--tone) / 16%);
  background: linear-gradient(
    145deg,
    rgb(var(--tone) / 19%),
    rgb(var(--tone) / 6%)
  );
  box-shadow: inset 0 1px #ffffff12;
}
.update-heading {
  flex-wrap: wrap;
  min-height: 23px;
  gap: 4px 8px;
  font-size: 16px;
  line-height: 23px;
  overflow-wrap: anywhere;
}
.update-version {
  padding: 2px 8px;
  border-radius: 99px;
  font-size: 11px;
  line-height: 16px;
  font-weight: 650;
  color: rgb(var(--tone));
  background: rgb(var(--tone) / 12%);
}
.update-meta {
  margin-top: 2px;
  flex-wrap: wrap;
  column-gap: 12px;
  color: #ffffffbd;
  font-size: 12px;
  line-height: 22px;
}
.release-notes {
  gap: 2px;
  color: rgb(var(--tone));
  font-weight: 600;
  border-radius: 5px;
}
.release-notes:hover {
  color: white;
}
.update-actions {
  min-height: 42px;
  flex: none;
  flex-wrap: wrap;
  gap: 8px;
}
.update-action,
.update-field {
  min-height: 36px;
  border: 1px solid #ffffff29;
  border-radius: 11px;
  background: #ffffff12;
  color: white;
  padding: 7px 13px;
  font-size: 13px;
  line-height: 20px;
}
.update-field {
  color-scheme: dark;
}
.update-action {
  gap: 7px;
  justify-content: center;
  font-weight: 650;
}
.update-primary {
  min-width: 142px;
  border-color: #fffa;
  background: #f4f5fa;
  color: #181923;
  box-shadow: 0 3px 10px #0002;
}
.liquid-win .update-symbol {
  border-color: rgb(var(--tone) / 33%);
  box-shadow:
    inset 0 1px #ffffff57,
    inset 0 -4px 10px rgb(var(--tone) / 8%);
}
.liquid-win .update-primary {
  background: linear-gradient(160deg, white 8%, rgb(var(--tone) / 80%) 165%);
  box-shadow:
    inset 0 1px white,
    0 3px 12px #0002;
}
.liquid-win :is(.update-later, .update-field) {
  background: linear-gradient(160deg, #ffffff33, #ffffff0f);
  border-color: #ffffff49;
  box-shadow: inset 0 1px #ffffff52;
}
.update-primary:enabled:hover {
  background: white;
}
.update-later:enabled:hover,
.update-field:hover {
  background-color: #ffffff29;
}
.update-action:disabled {
  cursor: default;
  opacity: 0.65;
}
.update-primary[aria-busy='true'] {
  opacity: 0.86;
}
:is(.update-action, .release-notes, .update-field):focus-visible {
  outline: 2px solid white;
  outline-offset: 3px;
}
.update-error {
  padding-bottom: 14px;
  color: #ffffffc9;
  font-size: 12px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}
.update-error summary {
  color: rgb(var(--tone));
}
.update-card[data-phase='downloading'] .update-primary {
  position: relative;
  overflow: hidden;
  isolation: isolate;
  padding: 4px 9px;
  opacity: 1;
  cursor: progress;
}
.update-progress {
  display: grid;
  gap: 1px;
  line-height: 17px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
.update-progress small {
  color: #263851;
  font-size: 11.5px;
  line-height: 14px;
  font-weight: 550;
}
.update-track {
  position: absolute;
  inset: 0;
  z-index: -1;
  background: linear-gradient(115deg, #70baff80, #4a9bff94);
  transform-origin: left;
}
.update-actions:not([aria-valuenow]) .update-track {
  width: 36%;
  background: linear-gradient(90deg, transparent, #70baff80, transparent);
  opacity: 0;
}
@container (max-width: 455px) {
  .update-summary {
    align-items: stretch;
    flex-direction: column;
    gap: 12px;
  }
  .update-action {
    flex: 1;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .update-motion .update-fade-enter-active,
  .update-motion .update-fade-leave-active {
    transition: opacity 160ms ease;
  }
  .update-motion .update-fade-enter-from,
  .update-motion .update-fade-leave-to {
    opacity: 0;
  }
  .update-motion :is(.update-action, .release-notes, .update-symbol) {
    transition:
      color 150ms ease,
      background-color 150ms ease,
      transform 150ms ease;
  }
  .update-motion .update-action:active:enabled {
    transform: scale(0.97);
  }
  .update-motion .update-actions[aria-valuenow] .update-track {
    transition: transform 120ms linear;
  }
  .update-motion .update-actions:not([aria-valuenow]) .update-track {
    opacity: 1;
    animation: update-slide 1.3s ease-in-out infinite;
  }
}
@keyframes update-slide {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(285%);
  }
}
</style>
