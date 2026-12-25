<script setup lang="ts">
import {
  computed,
  onMounted,
  onUnmounted,
  provide,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener } from '@vueuse/core'
import { useRouter } from 'vue-router'
import { isTauri } from '@tauri-apps/api/core'
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import PlayerWindowFrame from '@/components/player/PlayerWindowFrame.vue'
import type { UiIconName } from '@/components/ui/icon-data'
import WindowControls from '@/components/ui/WindowControls.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SettingsPanel from '@/pages/settings/components/settings-panel.vue'
import { playerKey } from '@/composables/usePlayer'
import { useI18n } from 'vue-i18n'
import { useActiveMusicPlatform } from '@/composables/useActiveMusicPlatform'
import type { LinkedMusicPlatform } from '@/api'
import { useSlidingPill } from '@/composables/useSlidingPill'
import {
  createDefaultSettings,
  usePlayerStore,
  type PlayerSettings,
} from '@/stores/player'
import { notify } from '@/services/notification'
import { downloadAccess } from '@/services/player/download-access'
import { sleepDeadlineFor } from '@/services/player/sleep-timer'
import {
  audioOutputSupport,
  listAudioOutputs,
} from '@/services/player/audio-output'
import {
  canConfigureGlobalShortcuts,
  readGlobalShortcuts,
  registerGlobalShortcuts,
} from '@/services/player/global-shortcuts'
import {
  mergeAutostartStatus,
  readWindowsAutostart,
  setWindowsAutostart,
  type AutostartDraft,
} from '@/services/player/autostart'
import { isValidUpdateProxy } from '@/services/update-preferences'
import { useAppUpdaterStore } from '@/stores/app-updater'
import { setCloseToTray } from '@/services/desktop'
import { emptyTrack } from '@/constants/music'
import { updateStorageConfig } from '@/services/storage'
import type {
  SettingsAction,
  SettingsSection,
  SettingsSnapshot,
} from '@/types/settings'

const {
  state: playerState,
  tracks,
  saveIslandPreferences,
  savePreferences,
} = usePlayerStore()
const activeMusicPlatform = useActiveMusicPlatform()
const { t } = useI18n()
const updater = useAppUpdaterStore()
const router = useRouter()
const navigation = useTemplateRef<HTMLElement>('navigation')
const content = useTemplateRef<HTMLElement>('content')
// 左侧导航直接复用播放器的离线线性图标，选中位置由同一个滑块指示。
const sections: { key: SettingsSection; icon: UiIconName }[] = [
  { key: 'general', icon: 'settings-2' },
  { key: 'audio', icon: 'audio-lines' },
  { key: 'storage', icon: 'folder-open' },
  { key: 'appearance', icon: 'palette' },
  { key: 'desktop', icon: 'monitor' },
  { key: 'shortcuts', icon: 'keyboard' },
  { key: 'about', icon: 'info' },
]

// 响应式状态：分类导航、设置草稿和主窗口同步快照集中管理。
const state = reactive({
  /** 首次接收主窗口状态后开放表单。 */ ready: !isTauri(),
  /** 提交期间禁止重复点击。 */ saving: false,
  /** 区分保存和应用，等待反馈只显示在实际触发的按钮上。 */ saveAndClose: false,
  /** 当前曲目，窗口底图与灵动岛预览共用同一份封面和曲名。 */ track:
    tracks[playerState.idx] || emptyTrack,
  /** 主窗口当前账号对应的平台，供独立设置窗口使用。 */ qualityPlatform:
    undefined as LinkedMusicPlatform | undefined,
  /** 设置分类历史，供标题栏前进和后退使用。 */ history: [
    'general',
  ] as SettingsSection[],
  /** 当前分类在历史中的位置。 */ historyIndex: 0,
  /** 已应用设置，用于识别和撤销未提交的修改。 */ baseline: {
    ...playerState.settings,
  },
  /** 已应用的正在播放面板展开状态。 */ baselinePanel: playerState.npOpen,
  /** 已提交给桌面主窗口、等待对应回执的输出选择。 */ pendingOutput: null as {
    request: string
    device: string
  } | null,
  /** Windows 当前用户的登录启动状态和草稿，独立于播放器持久化偏好。 */
  autostart: {
    status: isTauri() ? 'loading' : 'unavailable',
    active: null,
    selected: null,
  } as AutostartDraft,
})
const { ready, saving, track } = toRefs(state)
const section = computed(() => state.history[state.historyIndex]!)
// 未解锁时保留分类和前进后退历史，导航与内容区只标注可用的缓存功能。
function groupName(key: SettingsSection): string {
  return key === 'storage' && !downloadAccess.allowed ? 'cache' : key
}
const sectionTitle = computed(() =>
  t(`settings.groups.${groupName(section.value)}.title`)
)
const canBack = computed(() => state.historyIndex > 0)
const canForward = computed(() => state.historyIndex < state.history.length - 1)
const glassStyle = computed(() => playerState.settings.glassStyle)
const qualityPlatform = computed(
  () => state.qualityPlatform ?? activeMusicPlatform.value
)
const autostartChanged = computed(
  () =>
    state.autostart.status === 'ready' &&
    state.autostart.selected !== state.autostart.active
)
const hasPlayerChanges = computed(
  () =>
    playerState.npOpen !== state.baselinePanel ||
    (Object.keys(state.baseline) as (keyof PlayerSettings)[]).some(
      key => playerState.settings[key] !== state.baseline[key]
    )
)
const hasChanges = computed(
  () => hasPlayerChanges.value || autostartChanged.value
)
let disposed = false
let stopSnapshot: UnlistenFn | undefined
let autostartRead = 0

provide(playerKey, {
  state: playerState,
  tracks,
  qualityPlatform,
  controller: () => undefined,
  setSetting,
  setNowPlaying,
})
useSlidingPill(navigation, () => section.value)

// 左侧分类加入本窗口历史，不改变主播放器所在页面。
function selectSection(key: SettingsSection): void {
  if (key === section.value) return
  state.history = state.history.slice(0, state.historyIndex + 1)
  state.history.push(key)
  state.historyIndex = state.history.length - 1
}

// 仅在分类栏内处理方向键，保留表单和快捷键录入的原生按键行为。
function navigateSections(event: KeyboardEvent): void {
  if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return
  const buttons = Array.from(
    navigation.value?.querySelectorAll<HTMLButtonElement>('button') ?? []
  )
  const index = buttons.findIndex(button => button === event.target)
  if (index < 0) return
  const last = buttons.length - 1
  const target: Record<string, number> = {
    ArrowDown: index === last ? 0 : index + 1,
    ArrowUp: index === 0 ? last : index - 1,
    Home: 0,
    End: last,
  }
  const next = buttons[target[event.key]]
  if (!next) return
  event.preventDefault()
  next.focus()
  next.click()
}

// 标题栏前进和后退只切换设置分类。
function moveHistory(direction: number): void {
  const next = state.historyIndex + direction
  if (next >= 0 && next < state.history.length) state.historyIndex = next
}

// 表单先更新本窗口草稿，点击应用或保存后统一交给主播放器。
function setSetting<K extends keyof PlayerSettings>(
  key: K,
  value: PlayerSettings[K]
): void {
  playerState.settings[key] = value
}

// 面板开关与其他偏好保持相同的草稿提交方式。
function setNowPlaying(open: boolean): void {
  playerState.npOpen = open
}

// 授权失效或主动锁定时丢弃隐藏的下载草稿，其他设置仍可正常提交。
function restoreDownloadSettings(): void {
  playerState.settings.downloadDirectory = state.baseline.downloadDirectory
  playerState.settings.downloadQuality = state.baseline.downloadQuality
}

// 锁定本设备不改变已保存的目录与音质。
watch(
  () => downloadAccess.allowed,
  allowed => {
    if (!allowed) restoreDownloadSettings()
  }
)

// 重置仅修改可见草稿，取消时不会覆盖主窗口当前设置。
function resetSettings(): void {
  Object.assign(playerState.settings, createDefaultSettings())
  if (!downloadAccess.allowed) restoreDownloadSettings()
  playerState.npOpen = false
  if (state.autostart.status === 'ready') state.autostart.selected = false
}

// 编辑本窗口草稿，等待应用或保存才改变系统登录项。
function toggleAutostart(): void {
  if (state.autostart.status === 'ready' && !state.saving)
    state.autostart.selected = !state.autostart.selected
}

// 窗口恢复焦点时读取 Windows 的现状，忽略已经开始提交的旧查询。
async function refreshAutostart(): Promise<void> {
  if (!isTauri() || state.saving) return
  const request = ++autostartRead
  try {
    const active = await readWindowsAutostart()
    if (!disposed && !state.saving && request === autostartRead)
      Object.assign(
        state.autostart,
        mergeAutostartStatus(state.autostart, active)
      )
  } catch {
    if (!disposed && !state.saving && request === autostartRead)
      state.autostart.status = 'error'
  }
}

// 主窗口持续更新背景和已应用快照，保留用户尚未提交的表单内容。
function applySnapshot(snapshot: SettingsSnapshot): void {
  const keepDraft = state.ready && hasPlayerChanges.value && !state.saving
  const keepSleepDraft =
    keepDraft && playerState.settings.sleep !== state.baseline.sleep
  const outputDraft = playerState.settings.output
  const keepOutputDraft =
    state.pendingOutput === null &&
    keepDraft &&
    outputDraft !== state.baseline.output
  Object.assign(state.baseline, snapshot.settings)
  state.baselinePanel = snapshot.npOpen
  state.track = snapshot.track
  state.qualityPlatform = snapshot.qualityPlatform
  playerState.sleepDeadline =
    typeof snapshot.sleepDeadline === 'number' &&
    Number.isFinite(snapshot.sleepDeadline)
      ? snapshot.sleepDeadline
      : null
  if (snapshot.equalizerStatus)
    playerState.equalizerStatus = snapshot.equalizerStatus
  if (snapshot.audioOutput)
    Object.assign(playerState.audioOutput, snapshot.audioOutput)
  playerState.globalShortcutsActive = snapshot.globalShortcutsActive === true
  if (!keepDraft) {
    Object.assign(playerState.settings, snapshot.settings)
    playerState.npOpen = snapshot.npOpen
  } else if (!keepSleepDraft)
    playerState.settings.sleep = snapshot.settings.sleep
  if (
    state.pendingOutput &&
    snapshot.outputReceipt !== state.pendingOutput.request
  ) {
    playerState.settings.output = state.pendingOutput.device
    playerState.audioOutput.busy = true
  } else {
    state.pendingOutput = null
    playerState.settings.output = keepOutputDraft
      ? outputDraft
      : snapshot.settings.output
  }
  state.ready = true
}

// 一次提交整份草稿；成功后更新基线，让取消只撤销之后的修改。
async function applySettings(saveAndClose = false): Promise<boolean> {
  if (!state.ready || state.saving) return false
  const proxy = playerState.settings.updateDownloadProxy.trim()
  if (
    playerState.settings.updateSource === 'custom' &&
    !isValidUpdateProxy(proxy)
  ) {
    selectSection('about')
    notify(
      '请填写有效的 HTTPS 转发地址，地址中不能包含账号、查询参数或片段。',
      'error'
    )
    return false
  }
  playerState.settings.updateDownloadProxy = isValidUpdateProxy(proxy)
    ? proxy
    : ''
  state.saveAndClose = saveAndClose
  state.saving = true
  autostartRead++
  const outputChanged = playerState.settings.output !== state.baseline.output
  const previousShortcuts = state.baseline.globalShortcuts
  const shortcutsChanged =
    playerState.settings.globalShortcuts !== previousShortcuts
  const action: SettingsAction = {
    kind: 'apply',
    settings: { ...playerState.settings },
    npOpen: playerState.npOpen,
    sleepChanged: playerState.settings.sleep !== state.baseline.sleep,
    outputRequest:
      isTauri() && outputChanged && !state.pendingOutput
        ? crypto.randomUUID()
        : undefined,
  }
  try {
    if (isTauri()) {
      // 仅在真正改了目录时写磁盘，下载中也能应用横幅等外观设置。
      const directories: Partial<
        Pick<PlayerSettings, 'cacheDirectory' | 'downloadDirectory'>
      > = {}
      for (const key of ['cacheDirectory', 'downloadDirectory'] as const) {
        if (
          action.settings[key] &&
          action.settings[key] !== state.baseline[key]
        )
          directories[key] = action.settings[key]
        else action.settings[key] = state.baseline[key]
      }
      if (Object.keys(directories).length) {
        const stored = await updateStorageConfig(directories)
        action.settings.cacheDirectory = stored.cacheDirectory
        action.settings.downloadDirectory = stored.downloadDirectory
      }
      if (action.settings.closeToTray !== state.baseline.closeToTray) {
        await setCloseToTray(action.settings.closeToTray)
      }
      if (autostartChanged.value && state.autostart.selected !== null) {
        try {
          const active = await setWindowsAutostart(state.autostart.selected)
          Object.assign(state.autostart, { active, selected: active })
        } catch (error) {
          selectSection('desktop')
          notify(
            typeof error === 'string' ? error : '无法应用 Windows 开机启动。',
            'error'
          )
          queueMicrotask(() => void refreshAutostart())
          return false
        }
      }
      if (shortcutsChanged) {
        try {
          const desired = readGlobalShortcuts(action.settings.globalShortcuts)
          if (await canConfigureGlobalShortcuts()) {
            await registerGlobalShortcuts(action.settings.globalShortcuts)
            action.shortcutsApplied = true
            playerState.globalShortcutsActive = desired.enabled
          } else if (desired.enabled) {
            throw new Error('当前环境无法注册全局快捷键。')
          }
        } catch (error) {
          selectSection('shortcuts')
          notify(
            typeof error === 'string'
              ? error
              : error instanceof Error
                ? error.message
                : '无法注册全局快捷键。',
            'error'
          )
          return false
        }
      }
      Object.assign(playerState.settings, action.settings)
      if (action.outputRequest)
        state.pendingOutput = {
          request: action.outputRequest,
          device: action.settings.output,
        }
      await emitTo('main', 'settings-change', action)
    } else {
      if (action.sleepChanged)
        playerState.sleepDeadline =
          sleepDeadlineFor(action.settings.sleep) ?? null
      saveIslandPreferences()
      if (!savePreferences()) return false
      updater.applyPreferences(action.settings)
    }
    const appliedOutput = state.baseline.output
    Object.assign(state.baseline, action.settings)
    if (isTauri() && outputChanged) state.baseline.output = appliedOutput
    state.baselinePanel = action.npOpen
    if (!isTauri() || !outputChanged) notify('设置已应用')
    return true
  } catch {
    if (action.shortcutsApplied) {
      await registerGlobalShortcuts(previousShortcuts).then(
        () => {
          playerState.globalShortcutsActive =
            readGlobalShortcuts(previousShortcuts).enabled
        },
        () => undefined
      )
    }
    state.pendingOutput = null
    notify('设置同步失败，请重试', 'error')
    return false
  } finally {
    state.saving = false
  }
}

// 保存先应用草稿，再关闭当前设置窗；主播放器继续运行。
async function saveSettings(): Promise<void> {
  if (await applySettings(true)) await closeSettings()
}

// 取消或 Escape 丢弃未应用草稿，浏览器预览返回播放器首页。
async function closeSettings(): Promise<void> {
  if (state.saving) return
  if (isTauri()) {
    await getCurrentWindow().close()
  } else {
    Object.assign(playerState.settings, state.baseline)
    playerState.npOpen = state.baselinePanel
    await router.push('/')
  }
}

// 新分类淡入前恢复顶部位置，旧内容淡出时保持原阅读位置。
function resetSectionScroll(): void {
  content.value?.scrollTo({ top: 0 })
}
// 在设置窗预览动效偏好，主窗口在应用后才更新。
watch(
  () => playerState.settings.motion,
  value => document.body.classList.toggle('calm', !value),
  { immediate: true }
)
// 弹窗提交时按钮可能暂时失焦，Escape 仍交给对话框，避免连设置窗一起关闭。
useEventListener('keydown', event => {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !document.querySelector('dialog[open]')
  )
    void closeSettings()
})

let outputScan = 0

// 浏览器预览进入此路由时主播放器会卸载，由当前页面读取宿主已授权设备。
async function refreshLocalOutputs(): Promise<void> {
  if (isTauri()) return
  const scan = ++outputScan
  Object.assign(playerState.audioOutput, audioOutputSupport(window))
  try {
    const devices = await listAudioOutputs(window)
    if (!disposed && scan === outputScan)
      playerState.audioOutput.devices = devices
  } catch {
    // 暂时无法获取列表时保留最近一次成功枚举。
  }
}

useEventListener(navigator.mediaDevices, 'devicechange', refreshLocalOutputs)
useEventListener(window, 'focus', refreshAutostart)

// 先建立快照订阅再通知主窗口，避免新窗口错过首帧设置。
onMounted(async () => {
  if (!isTauri()) {
    void refreshLocalOutputs()
    return
  }
  void refreshAutostart()
  try {
    const stop = await listen<SettingsSnapshot>('settings-snapshot', event =>
      applySnapshot(event.payload)
    )
    if (disposed) {
      stop()
      return
    }
    stopSnapshot = stop
    await emitTo('main', 'settings-ready')
  } catch {
    notify('读取设置失败，请重新打开设置窗口', 'error')
  }
})

// 关闭设置窗口时释放事件订阅，重新打开只保留一个接收入口。
onUnmounted(() => {
  disposed = true
  stopSnapshot?.()
  if (!isTauri()) {
    playerState.settings.sleep = state.baseline.sleep
    playerState.settings.output = state.baseline.output
  }
})
</script>

<template>
  <!-- 设置原生窗口：复用主播放器的玻璃外框、圆角、阴影和缩放行为。 -->
  <PlayerWindowFrame
    class="settings-window"
    :motion="playerState.settings.motion"
    :class="{
      'settings-calm': !playerState.settings.motion,
      'settings-liquid': glassStyle === 'liquid',
    }"
    :cover="track.cover"
    :glass-style="glassStyle"
  >
    <!-- 沿用原设置窗的应用图标、标题栏和拖动区域。 -->
    <header
      class="settings-chrome relative z-[5] flex h-[48px] shrink-0 items-center gap-[16px] border-b border-white/10 bg-white/[.025] pl-[18px]"
      data-tauri-drag-region
    >
      <span
        class="flex items-center gap-2 text-[13px] font-extrabold"
        data-tauri-drag-region
        ><img
          src="@/assets/miraiplayer.png"
          width="22"
          height="22"
          class="pointer-events-none"
          alt=""
        />{{ t('nav.settings') }}</span
      >
      <div class="chrome-nav flex items-center gap-1">
        <BaseButton
          icon="chevron-left"
          :disabled="!canBack"
          :aria-label="t('settings.back')"
          @click="moveHistory(-1)"
        />
        <BaseButton
          icon="chevron-right"
          :disabled="!canForward"
          :aria-label="t('settings.forward')"
          @click="moveHistory(1)"
        />
      </div>
      <div
        class="h-full flex-1"
        data-tauri-drag-region
      />
      <!-- 仅在有草稿时显示状态，不改变侧栏或操作区的位置。 -->
      <Transition name="draft">
        <span
          v-if="ready && hasChanges"
          class="draft-status"
          role="status"
          >{{ t('settings.pending') }}</span
        >
      </Transition>
      <!-- 关闭窗口组件：复用 Windows 标题栏控件，只关闭设置窗。 -->
      <WindowControls close-only />
    </header>
    <!-- 设置主体：左侧固定分类，右侧分组内容和独立滚动区域。 -->
    <div class="relative z-[3] flex min-h-0 flex-1">
      <aside
        class="sidebar settings-sidebar panel-scroll settings-scroll shrink-0 overflow-y-auto p-[14px_12px]"
        :aria-label="t('settings.categories')"
      >
        <nav
          ref="navigation"
          @keydown="navigateSections"
          class="relative flex flex-col gap-[4px]"
          :aria-label="t('settings.categoryNav')"
        >
          <!-- 分类导航按钮：复用主侧栏样式与原稿滑动胶囊。 -->
          <BaseButton
            v-for="item in sections"
            :key="item.key"
            :icon="item.icon"
            :aria-label="t(`settings.groups.${groupName(item.key)}.label`)"
            class="navitem flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
            :class="{ on: section === item.key }"
            :data-slide-value="item.key"
            :title="t(`settings.groups.${groupName(item.key)}.label`)"
            :aria-current="section === item.key ? 'page' : undefined"
            @click="selectSection(item.key)"
          >
            {{ t(`settings.groups.${groupName(item.key)}.label`) }}
          </BaseButton>
          <span
            class="side-pill pointer-events-none absolute top-0 left-0 z-[1] opacity-0"
            data-slide-pill
            aria-hidden="true"
          />
        </nav>
      </aside>
      <main
        class="main settings-main flex min-h-0 min-w-0 flex-1 flex-col p-0"
        :aria-busy="!ready"
      >
        <!-- 分类由侧栏标识，滚动区保留当前分类的无障碍名称。 -->
        <div
          ref="content"
          class="panel-scroll settings-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
          role="region"
          tabindex="0"
          :aria-label="sectionTitle"
        >
          <!-- 设置加载区域：等待主窗口快照时在表单容器中央显示。 -->
          <div
            v-if="!ready"
            class="absolute inset-0 grid place-items-center"
            role="status"
            :aria-label="t('settings.loading')"
          >
            <span
              class="size-5 animate-spin rounded-full border-2 border-white/20 border-t-white/80"
            />
          </div>
          <!-- 当前分类的设置表单与播放窗口共享同一份设置草稿。 -->
          <div
            v-if="ready"
            class="settings-body"
            :inert="saving"
          >
            <Transition
              name="settings-section"
              mode="out-in"
              @before-enter="resetSectionScroll"
            >
              <SettingsPanel
                :key="section"
                :section="section"
                :track="track"
                :autostart="state.autostart"
                :autostart-saving="saving && autostartChanged"
                @toggle-autostart="toggleAutostart"
              />
            </Transition>
          </div>
        </div>
        <!-- 固定底部操作栏：左侧重置，右侧取消、应用和保存。 -->
        <footer
          class="panel-actions flex flex-wrap items-center justify-between gap-[12px]"
        >
          <!-- 重置操作：只改当前草稿，点击应用或保存后才写回主播放器。 -->
          <BaseButton
            class="reset-settings"
            icon="rotate-ccw"
            :disabled="!ready || saving"
            @click="resetSettings"
            >{{ t('settings.reset') }}</BaseButton
          >
          <div class="main-chips flex items-center gap-[7px]">
            <!-- 取消操作：放弃未应用的修改并关闭设置窗口。 -->
            <BaseButton
              class="disabled:opacity-40"
              :disabled="saving"
              @click="closeSettings"
              >{{ t('settings.cancel') }}</BaseButton
            >
            <!-- 应用操作：写回主播放器并继续停留在设置窗口。 -->
            <BaseButton
              class="apply-settings disabled:opacity-40"
              :disabled="!ready || !hasChanges || saving"
              :loading="saving && !state.saveAndClose"
              @click="applySettings()"
              >{{ t('settings.apply') }}</BaseButton
            >
            <!-- 保存操作：应用全部修改后关闭当前设置窗口。 -->
            <BaseButton
              class="on disabled:opacity-40"
              :loading="saving && state.saveAndClose"
              :disabled="!ready || saving"
              @click="saveSettings"
              >{{ t('settings.save') }}</BaseButton
            >
          </div>
        </footer>
      </main>
    </div>
  </PlayerWindowFrame>
</template>

<style scoped>
/* 沿用窗口的封面渐变；主区保留深色衬底，亮封面下文字也有足够对比。 */
.settings-window {
  --rail: clamp(152px, 21vw, 188px);
  --gutter: clamp(16px, 2.5vw, 28px);
  --serif: Georgia, 'Times New Roman', serif;
  --settings-line: rgb(255 255 255 / 10%);
  --settings-card: rgb(255 255 255 / 5%);
}
.settings-window.settings-liquid {
  --settings-line: rgb(255 255 255 / 16%);
  --settings-card: linear-gradient(155deg, #ffffff1f, #ffffff0b);
}
.settings-window .settings-chrome {
  background: rgb(12 13 21 / 57%);
  border-color: var(--settings-line);
}
.draft-status {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  color: #fffc;
  white-space: nowrap;
}
.draft-status::before {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #f8c478;
  content: '';
}
.draft-enter-active,
.draft-leave-active {
  transition: opacity 160ms ease;
}
.draft-enter-from,
.draft-leave-to {
  opacity: 0;
}
.settings-window .settings-sidebar {
  width: var(--rail);
  padding: 16px 6px 16px 12px;
  border-right: 1px solid var(--settings-line);
  background: rgb(12 14 22 / 53%);
}
.settings-window.settings-liquid .settings-sidebar {
  background:
    linear-gradient(150deg, #ffffff10, transparent 58%), rgb(13 15 23 / 54%);
  backdrop-filter: blur(10px) saturate(1.12);
}
/* 使用整栏渐变，避免鼠标高光在滚动槽边缘形成亮色截线。 */
.settings-window.settings-liquid .settings-sidebar::after {
  content: none;
}
.settings-sidebar .navitem {
  min-height: 39px;
  font-size: 13px;
  font-weight: 520;
  line-height: 19px;
  padding: 9px 12px;
  gap: 11px;
  color: #fffc;
}
.settings-sidebar .navitem :deep(svg) {
  width: 17px;
  height: 17px;
  opacity: 0.87;
}
.settings-window .settings-sidebar .navitem.on {
  font-weight: 680;
  color: white;
}
.settings-window .settings-sidebar .side-pill {
  border: 1px solid var(--settings-line);
  border-radius: 11px;
  background: #ffffff1c;
  box-shadow: inset 0 1px 0 #ffffff0e;
  transition:
    transform 200ms ease,
    opacity 160ms ease;
}
.settings-liquid .settings-sidebar .side-pill {
  background: linear-gradient(160deg, #ffffff3b, #ffffff18);
  box-shadow:
    inset 0 1px 0 #ffffff45,
    0 4px 12px #0001;
}
.settings-window .settings-main {
  background: rgb(13 14 21 / 82%);
  overflow: hidden;
}
.settings-liquid .settings-main {
  background: rgb(12 13 20 / 74%);
}
.settings-body {
  padding: 16px calc(var(--gutter) - 6px) 20px var(--gutter);
  max-width: 920px;
  margin-inline: auto;
}
.settings-body :deep(.set-card) {
  border: 1px solid var(--settings-line);
  border-radius: 15px;
  background: var(--settings-card);
  box-shadow:
    inset 0 1px 0 #ffffff06,
    0 4px 16px #0000000b;
  padding-inline: 16px;
}
.settings-liquid .settings-body :deep(.set-card) {
  box-shadow:
    inset 0 1px 0 #ffffff3b,
    0 5px 18px #0000000f;
}
/* 各分类共享分隔线和行距，内嵌表单及弹窗保留原有尺寸。 */
.settings-body :deep([data-panel='settings']) {
  display: grid;
  gap: 16px;
  grid-template-columns: minmax(0, 1fr);
}
.settings-body :deep(.pg-secttl) {
  margin: 0 0 8px 3px;
  font-size: 12px;
  font-weight: 600;
  line-height: 18px;
  color: #ffffffbd;
  opacity: 1;
  letter-spacing: 0.025em;
}
/* 设置栏的选择器遵循菜单字号，窄窗长设备名截断但保留完整标题。 */
.settings-body :deep(.choice-trigger) {
  min-height: 36px;
  max-width: min(100%, 260px);
  line-height: 20px;
  font-size: 13px;
  border-radius: 11px;
}
.settings-body :deep(.set-row) {
  padding-block: 10px;
}
.settings-body :deep(.key-row) {
  padding-block: 9px;
}
/* 通用页面板保留完整行间距，小窗为操作控件留出空间。 */
.settings-body :deep([data-section='general'] .set-row) {
  padding-block: clamp(9px, 1.65vh, 13px);
}
.settings-body :deep(.set-txt b) {
  font-size: 13px;
  font-weight: 650;
  line-height: 1.45;
}
.settings-body :deep(.set-txt > span) {
  display: block;
  font-size: 12px;
  line-height: 1.55;
  opacity: 1;
  color: rgb(255 255 255 / 74%);
  margin-top: 2px;
}
/* 开关通过位置和颜色反馈状态，禁用时仍可读出当前值。 */
.settings-body :deep(.switch) {
  width: 38px;
  height: 22px;
  border: 1px solid #ffffff24;
  background: #ffffff26;
  box-shadow: inset 0 1px 2px #0002;
}
.settings-body :deep(.switch i) {
  height: 16px;
  width: 16px;
}
.settings-body :deep(.switch.on) {
  background: var(--pop-mint);
  border-color: #ffffff26;
}
.settings-body :deep(.switch.on i) {
  transform: translateX(16px);
}
.settings-body :deep(.switch[aria-busy='true']) {
  display: grid;
  place-items: center;
}
.settings-body :deep(.switch[aria-busy='true'] i) {
  visibility: hidden;
}
.settings-body :deep(.switch:disabled) {
  opacity: 0.5;
  cursor: not-allowed;
}
.settings-body :deep(.set-row:has(.switch:disabled) .set-txt) {
  color: #fffd;
}
/* 按键沿用播放器的双材质样式，同列只统一宽度和文字对齐。 */
.settings-body :deep(.key-row kbd) {
  min-width: 46px;
  text-align: center;
}
/* 底栏独立于滚动内容，菜单和确认弹窗不继承页面按钮外观。 */
.settings-main > .panel-actions {
  padding: 11px var(--gutter);
  border-color: var(--settings-line);
  background: #0c0d1438;
}
.settings-main > .panel-actions button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 6px 15px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 20px;
  color: white;
  box-shadow: none;
  border: 1px solid transparent;
  border-radius: 10px;
  background: transparent;
  transition:
    background-color 150ms ease,
    transform 150ms ease,
    opacity 150ms ease;
}
.settings-main > .panel-actions .reset-settings {
  padding-inline: 8px;
  margin-left: -8px;
  color: #fffc;
}
.settings-main > .panel-actions .apply-settings {
  border-color: var(--settings-line);
  background: #ffffff12;
}
.settings-main > .panel-actions button:enabled:hover {
  background: #ffffff1c;
}
.settings-main > .panel-actions .main-chips button.on {
  background: #fafafa;
  color: #17171d;
  border-color: #fff8;
  box-shadow: 0 3px 9px #0002;
}
.settings-main > .panel-actions button:enabled:active {
  transform: scale(0.97);
}
.settings-window :deep(:is(button, input, a):focus-visible) {
  outline: 2px solid white;
  outline-offset: 2px;
}
/* 低高度窗口保留两组完整选项，长说明换行时仍可在内容区滚动。 */
@media (max-height: 590px) {
  .settings-body :deep([data-section='general']) {
    gap: 12px;
  }
  .settings-body :deep([data-section='general'] .pg-secttl) {
    margin-bottom: 5px;
  }
  .settings-body :deep([data-section='general'] .set-card) {
    padding-block: 0;
  }
  .settings-body :deep([data-section='general'] .set-row) {
    padding-block: 6px;
  }
}
@media (max-width: 760px) {
  .settings-window {
    --rail: 160px;
  }
}
@media (max-width: 640px) {
  .settings-window {
    --rail: 62px;
    --gutter: 14px;
  }
  .settings-window .settings-sidebar {
    overflow-y: auto;
    padding-inline: 8px 2px;
  }
  .settings-sidebar .navitem {
    font-size: 0;
    gap: 0;
    justify-content: center;
  }
  .settings-main > .panel-actions button {
    min-width: unset;
    padding-inline: 10px;
  }
}
.settings-calm :deep(.win *) {
  transition-duration: 0s !important;
}
@media (prefers-reduced-motion: reduce) {
  .settings-window :deep(.win *) {
    transition-duration: 0s !important;
  }
}
.settings-section-enter-active,
.settings-section-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}
.settings-section-enter-from,
.settings-section-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
.settings-calm .settings-section-enter-active,
.settings-calm .settings-section-leave-active {
  transition: none;
}
.settings-calm .settings-section-enter-from,
.settings-calm .settings-section-leave-to {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .settings-section-enter-active,
  .settings-section-leave-active {
    transition: none;
  }
  .settings-section-enter-from,
  .settings-section-leave-to {
    transform: none;
  }
}
</style>
