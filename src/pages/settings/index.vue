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
import { defaultCover } from '@/constants/music'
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
const sections: {
  key: SettingsSection
  icon: string
  // 分类图标的平涂底色，七个分组沿用原有色板。
  chip: string
}[] = [
  {
    key: 'general',
    icon: 'M4 7h16M4 17h16M8 4v6m8 4v6',
    chip: 'var(--pop-blue)',
  },
  {
    key: 'audio',
    icon: 'M5 9H2v6h3l5 4V5L5 9zm9-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14',
    chip: 'var(--pop-pink)',
  },
  {
    key: 'storage',
    icon: 'M3 7h18v13H3zM3 7V4h7l2 3M12 10v7m-3-3 3 3 3-3',
    chip: 'var(--pop-yellow)',
  },
  {
    key: 'appearance',
    icon: 'M12 3a9 9 0 1 0 0 18h1a2 2 0 0 0 0-4h-1a1.5 1.5 0 0 1 0-3h3a6 6 0 0 0 0-12zM7 9h.01M10 6h.01M15 6h.01M7 13h.01',
    chip: 'var(--pop-violet)',
  },
  {
    key: 'desktop',
    icon: 'M3 4h18v12H3zM8 21h8m-4-5v5',
    chip: 'var(--pop-mint)',
  },
  {
    key: 'shortcuts',
    icon: 'M3 5h18v14H3zM6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 16h10',
    chip: 'var(--pop-coral)',
  },
  {
    key: 'about',
    icon: 'M12 8h.01M11 12h1v5m9-5a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
    chip: 'var(--pop-blue)',
  },
]

// 响应式状态：分类导航、设置草稿和主窗口同步快照集中管理。
const state = reactive({
  /** 首次接收主窗口状态后开放表单。 */ ready: !isTauri(),
  /** 提交期间禁止重复点击。 */ saving: false,
  /** 当前曲目封面，曲库为空时使用默认封面。 */ cover:
    tracks[0]?.cover || defaultCover,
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
const { ready, saving, cover } = toRefs(state)
const section = computed(() => state.history[state.historyIndex]!)
const sectionTitle = computed(() => t(`settings.groups.${section.value}.title`))
const sectionDescription = computed(() =>
  t(`settings.groups.${section.value}.description`)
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

// 重置仅修改草稿，取消时不会覆盖主窗口当前设置。
function resetSettings(): void {
  Object.assign(playerState.settings, createDefaultSettings())
  playerState.npOpen = true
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
  state.cover = snapshot.track.cover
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
async function applySettings(): Promise<boolean> {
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
  if (await applySettings()) await closeSettings()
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
// Escape 与底栏取消执行相同的关闭逻辑。
useEventListener('keydown', event => {
  if (event.key === 'Escape') void closeSettings()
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
    :class="{ 'settings-calm': !playerState.settings.motion }"
    :cover="cover"
    :glass-style="glassStyle"
  >
    <!-- 设置标题栏：按参考布局放置标题、分类前后导航和关闭入口。 -->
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
      <div class="chrome-nav flex items-center gap-[4px]">
        <!-- 分类历史按钮：沿用主界面前进、后退图标与按钮样式。 -->
        <BaseButton
          :disabled="!canBack"
          :aria-label="t('settings.back')"
          @click="moveHistory(-1)"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg
        ></BaseButton>
        <!-- 分类历史按钮：可返回刚才浏览的设置分组。 -->
        <BaseButton
          :disabled="!canForward"
          :aria-label="t('settings.forward')"
          @click="moveHistory(1)"
          ><svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path d="m9.5 5.5 6.5 6.5-6.5 6.5" /></svg
        ></BaseButton>
      </div>
      <div
        class="h-full flex-1"
        data-tauri-drag-region
      />
      <!-- 关闭窗口组件：复用 Windows 标题栏控件，只关闭设置窗。 -->
      <WindowControls close-only />
    </header>
    <!-- 设置主体：左侧固定分类，右侧分组内容和独立滚动区域。 -->
    <div class="relative z-[3] flex min-h-0 flex-1">
      <aside
        class="sidebar panel-scroll w-[190px] shrink-0 overflow-y-auto p-[14px_12px] max-[760px]:w-[160px]"
        :aria-label="t('settings.categories')"
      >
        <nav
          ref="navigation"
          class="relative flex flex-col gap-[4px]"
          :aria-label="t('settings.categoryNav')"
        >
          <!-- 分类导航按钮：复用主侧栏样式与原稿滑动胶囊。 -->
          <BaseButton
            v-for="item in sections"
            :key="item.key"
            class="navitem flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
            :class="{ on: section === item.key }"
            :data-slide-value="item.key"
            :aria-current="section === item.key ? 'page' : undefined"
            @click="selectSection(item.key)"
          >
            <!-- 分类图标用原有平涂色块与白色字形区分分组。 -->
            <span
              class="nav-chip"
              :style="{ backgroundColor: item.chip }"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path :d="item.icon" />
              </svg>
            </span>
            {{ t(`settings.groups.${item.key}.label`) }}
          </BaseButton>
          <span
            class="side-pill pointer-events-none absolute top-0 left-0 z-[1] opacity-0"
            data-slide-pill
            aria-hidden="true"
          />
        </nav>
      </aside>
      <main
        class="main flex min-h-0 min-w-0 flex-1 flex-col p-0"
        :aria-busy="!ready"
      >
        <!-- 当前分类标题区：与可滚动设置表单分开，切换分类时始终可见。 -->
        <div
          class="settings-head relative shrink-0 overflow-hidden border-b border-white/[.07] px-[20px] py-[15px]"
        >
          <!-- 页头波普半调带：只从中部向右渐显，左侧标题与说明保持干净。 -->
          <span
            class="settings-head-dots pop-halftone"
            aria-hidden="true"
          />
          <!-- 页头波普原画贴纸：横幅同源的耳机少女小幅贴纸，压在半调带上，窄窗隐藏不挤标题。 -->
          <span
            class="settings-head-artwrap"
            aria-hidden="true"
          >
            <img
              class="settings-head-art pop-sticker pop-sticker--framed"
              style="--pop-sticker-angle: -2deg"
              src="/images/pop-hero.webp"
              width="1200"
              height="440"
              alt=""
              decoding="async"
            />
          </span>
          <h2
            class="m-0 flex items-center gap-[8px] text-[15px] font-extrabold"
          >
            {{ sectionTitle }}
            <!-- 页头波普点缀：与队列面板同一星形贴纸配方，只作标题识别点缀。 -->
            <span
              class="settings-head-star pop-sticker"
              aria-hidden="true"
            >
              <svg viewBox="0 0 24 24">
                <path
                  class="sticker-halo"
                  d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
                />
                <path
                  class="sticker-star"
                  d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
                />
              </svg>
            </span>
          </h2>
          <p class="mt-[4px] mb-0 text-[11.5px] leading-[1.5] text-white/[.58]">
            {{ sectionDescription }}
          </p>
        </div>
        <div
          ref="content"
          class="panel-scroll relative min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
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
          <!-- 当前分类的设置表单：原有卡片、开关和标签控件保持原样。 -->
          <div
            v-if="ready"
            class="p-[18px_20px_24px]"
          >
            <Transition
              name="settings-section"
              mode="out-in"
              @before-enter="resetSectionScroll"
            >
              <SettingsPanel
                :key="section"
                :section="section"
                :autostart="state.autostart"
                :autostart-saving="saving && autostartChanged"
                @toggle-autostart="toggleAutostart"
              />
            </Transition>
          </div>
        </div>
        <!-- 固定底部操作栏：左侧重置，右侧取消、应用和保存。 -->
        <footer
          class="panel-actions flex items-center justify-between gap-[12px]"
        >
          <!-- 重置操作：只改当前草稿，点击应用或保存后才写回主播放器。 -->
          <BaseButton
            class="newpl-btn min-h-[30px] shrink-0 rounded-full px-[12px] text-[11.5px] font-bold disabled:opacity-40"
            :disabled="!ready || saving"
            @click="resetSettings"
            >{{ t('settings.reset') }}</BaseButton
          >
          <div class="main-chips flex items-center gap-[7px]">
            <!-- 取消操作：放弃未应用的修改并关闭设置窗口。 -->
            <BaseButton
              class="min-h-[30px] rounded-full px-[13px] py-[6px] text-[11.5px] font-bold disabled:opacity-40"
              :disabled="saving"
              @click="closeSettings"
              >{{ t('settings.cancel') }}</BaseButton
            >
            <!-- 应用操作：写回主播放器并继续停留在设置窗口。 -->
            <BaseButton
              class="min-h-[30px] rounded-full px-[13px] py-[6px] text-[11.5px] font-bold disabled:opacity-40"
              :disabled="!ready || !hasChanges || saving"
              @click="applySettings"
              >{{ t('settings.apply') }}</BaseButton
            >
            <!-- 保存操作：应用全部修改后关闭当前设置窗口。 -->
            <BaseButton
              class="on flex min-h-[30px] items-center gap-[6px] rounded-full px-[13px] py-[6px] text-[11.5px] font-bold disabled:opacity-40"
              :loading="saving"
              :disabled="!ready"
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
/* 分类沿用 24px 圆角平涂底衬及 14px 白色图标。 */
.nav-chip {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  flex: none;
  border-radius: 8px;
  color: #fff;
}
/* 页头波普半调带：点色压低、遮罩从 52% 起渐显，只做右侧氛围不进标题区。 */
.settings-head-dots {
  position: absolute;
  inset: 0;
  --pop-halftone-color: rgb(255 255 255 / 13%);
  mask-image: linear-gradient(90deg, transparent 52%, #000 88%);
  -webkit-mask-image: linear-gradient(90deg, transparent 52%, #000 88%);
}
/* 页头原画贴纸定位层：垂直居中贴在标题区右侧，贴纸本身的倾斜与白框走共享配方。 */
.settings-head-artwrap {
  position: absolute;
  top: 50%;
  right: 20px;
  translate: 0 -50%;
}
.settings-head-art {
  display: block;
  width: 132px;
  height: 46px;
  border-radius: 9px;
  object-fit: cover;
  object-position: 62% 36%;
}
/* 标题与说明层级压在半调带之上，右侧留出贴纸宽度避免文字钻到贴纸下。 */
.settings-head > h2,
.settings-head > p {
  position: relative;
  z-index: 1;
}
.settings-head > h2 {
  padding-right: 148px;
}
.settings-head > p {
  padding-right: 148px;
}
/* 窄窗先撤贴纸与标题留白，半调带保留，标题恢复整行宽度。 */
@media (max-width: 900px) {
  .settings-head-artwrap {
    display: none;
  }
  .settings-head > h2,
  .settings-head > p {
    padding-right: 0;
  }
}
/* 页头星星贴纸：与队列面板同一星形配方（白晕 + 黄星墨描边），22px 压在分类标题右侧。 */
.settings-head-star {
  width: 22px;
  height: 22px;
  flex: none;
}
.settings-head-star svg {
  display: block;
  width: 100%;
  height: 100%;
}
.settings-head-star .sticker-halo {
  fill: #fff;
}
.settings-head-star .sticker-star {
  fill: var(--pop-yellow);
  stroke: var(--pop-ink);
  stroke-width: 1.4;
  transform: scale(0.76);
  transform-origin: center;
}
.nav-chip svg {
  width: 14px;
  height: 14px;
  opacity: 1;
}
/* 设置开关使用原有绿色轨道，滑块位置与焦点样式沿用公共控件。 */
.main :deep(.switch.on) {
  border-color: transparent;
  background: #34c759;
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
