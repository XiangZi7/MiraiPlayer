<script setup lang="ts">
import { toRefs } from 'vue'
import {
  KeepAlive,
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  provide,
  reactive,
  shallowRef,
  useTemplateRef,
  watch,
  watchPostEffect,
  type Component,
} from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { getCatalogTrack, type MusicPlatform } from '@/api'
import {
  getPlaylistCommentCapabilities,
  getTrackCommentCapabilities,
  type CommentCapabilities,
} from '@/api/comments'
import {
  useMutationObserver,
  usePreferredReducedMotion,
  useThrottleFn,
  useEventListener,
} from '@vueuse/core'
import { isTauri } from '@tauri-apps/api/core'
import { emit, emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import PlayerTitlebar from '@/components/player/PlayerTitlebar.vue'
import AppleMusicSession from '@/components/player/AppleMusicSession.vue'
import { appleSession } from '@/services/player/apple-music'
import PlayerSidebar from '@/components/player/PlayerSidebar.vue'
import PlayerNowPlaying from '@/components/player/PlayerNowPlaying.vue'
import PlayerBar from '@/components/player/PlayerBar.vue'
import DownloadQualityDialog from '@/components/player/DownloadQualityDialog.vue'
import TrackCommentsPanel from '@/components/player/comments/track-comments-panel.vue'
import {
  playlistCommentsKey,
  type PlaylistCommentTarget,
} from '@/components/player/comments/playlist-comments'
import { restorePanelFocus } from '@/composables/useAppTooltip'
import { playerKey, type PlayerController } from '@/composables/usePlayer'
import { useActiveMusicPlatform } from '@/composables/useActiveMusicPlatform'
import {
  usePlayerStore,
  type Playlist,
  type PlayerPage,
  type PlayerSettings,
} from '@/stores/player'
import PlayerWindowFrame from '@/components/player/PlayerWindowFrame.vue'
import { mountSourcePlayer } from '@/services/player/runtime'
import { createSystemMediaSession } from '@/services/player/system-media-session'
import {
  openDesktop,
  openSettingsWindow,
  setCloseToTray,
  setDesktopIsland,
  setTrayMini,
} from '@/services/desktop'
import { notify } from '@/services/notification'
import { downloadAccess } from '@/services/player/download-access'
import { downloadQueue } from '@/services/player/download-queue'
import {
  createSleepTimer,
  sleepDeadlineFor,
} from '@/services/player/sleep-timer'
import {
  audioOutputSupport,
  listAudioOutputs,
  requestAudioOutput,
} from '@/services/player/audio-output'
import {
  canConfigureGlobalShortcuts,
  readGlobalShortcuts,
  registerGlobalShortcuts,
} from '@/services/player/global-shortcuts'
import type { SourceAction, SourceSnapshot } from '@/types/prototype'
import { getStorageInfo } from '@/services/storage'
import {
  defaultCover,
  emptyTrack,
  isLinkedMusicPlatform,
  playbackQualityKeys,
} from '@/constants/music'
import { tuneWeaveAccounts } from '@/services/player/tuneweave-session'
import {
  clearPlaybackGrant,
  initializePlaybackGrant,
  onPlaybackWindowOpened,
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import type { SettingsAction, SettingsSnapshot } from '@/types/settings'
import { HttpError } from '@/utils/http'

const frame = useTemplateRef<InstanceType<typeof PlayerWindowFrame>>('frame')
const main = useTemplateRef<HTMLElement>('main')
const root = computed(() => frame.value?.element ?? null)
const route = useRoute()
const router = useRouter()
const { t } = useI18n()
const {
  state,
  tracks,
  saveIslandPreferences,
  savePreferences,
  savePlaybackProgress,
  refreshFavorites,
  toggleFavorite,
  registerCatalogTracks,
  removeImportedPlaylist,
  loadLocalAudioLibrary,
} = usePlayerStore()
const qualityPlatform = useActiveMusicPlatform()
const unlisteners: UnlistenFn[] = []
const player = shallowRef<PlayerController>()
const comments = reactive({
  // 歌单和歌曲操作共用当前播放器的一个评论面板。
  active: null as 'tracks' | PlaylistCommentTarget | null,
  // 当前音乐服务按平台返回的歌曲评论能力。
  trackCapabilities: null as Record<MusicPlatform, CommentCapabilities> | null,
  // 当前音乐服务按平台返回的歌单评论能力，旧版服务用空对象标记。
  playlistCapabilities: null as Partial<
    Record<MusicPlatform, CommentCapabilities>
  > | null,
})
const commentTrack = computed(() => tracks[state.idx])
const commentSource = computed(() => commentTrack.value?.catalog)
const commentCapability = computed(() => {
  const source = commentSource.value
  return source && comments.trackCapabilities?.[source.platform]
})
const trackCommentsOpen = computed(() => comments.active === 'tracks')
const playlistCommentTarget = computed(() =>
  comments.active === 'tracks' ? null : comments.active
)
const playlistCommentCapabilities = computed(
  () => comments.playlistCapabilities ?? {}
)
const commentPanel = computed(() => {
  const playlist = playlistCommentTarget.value
  if (playlist) {
    const capabilities = playlistCommentCapabilities.value[playlist.platform]
    if (capabilities?.comments)
      return { ...playlist, resource: 'playlists' as const, capabilities }
  }
  const track = commentTrack.value
  const source = commentSource.value
  const capabilities = commentCapability.value
  if (!trackCommentsOpen.value || !track || !source || !capabilities?.comments)
    return null
  return {
    resource: 'tracks' as const,
    platform: source.platform,
    id: source.id,
    title: track.title,
    artist: track.artist,
    cover: track.cover,
    capabilities,
  }
})
let commentTrigger: HTMLButtonElement | undefined

// 有平台歌曲后读取一次能力，旧套件没有此端点时暂不显示入口。
watch(
  [() => commentSource.value?.platform, () => commentSource.value?.id],
  async ([platform, id], _, onCleanup) => {
    if (!platform || !id || comments.trackCapabilities) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const capabilities = await getTrackCommentCapabilities(request.signal)
      if (!request.signal.aborted) comments.trackCapabilities = capabilities
    } catch {
      // 评论能力暂时不可用时正常保留播放和队列操作。
    }
  },
  { immediate: true }
)

// 浏览线上歌单时读取服务能力，旧版服务兼容隐藏该入口。
watch(
  () =>
    route.name === 'discovery'
      ? route.params.id
      : route.path === '/playlist'
        ? route.query.playlist
        : null,
  async (id, _, onCleanup) => {
    if (typeof id !== 'string' || !id || comments.playlistCapabilities) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const capabilities = await getPlaylistCommentCapabilities(request.signal)
      if (!request.signal.aborted) comments.playlistCapabilities = capabilities
    } catch (error) {
      if (
        !request.signal.aborted &&
        error instanceof HttpError &&
        error.status === 404
      )
        comments.playlistCapabilities = {}
    }
  },
  { immediate: true }
)

// 关闭面板时回到原触发按钮，播放区切换后则使用当前可见入口。
function closeComments(restoreFocus = true): void {
  const active = comments.active
  if (!active) return
  comments.active = null
  const trigger = commentTrigger
  commentTrigger = undefined
  if (!restoreFocus) return
  void nextTick(() => {
    if (comments.active) return
    const selector =
      active === 'tracks'
        ? state.stage
          ? '[data-fs]'
          : '.win-bottom'
        : '.playlist-layout'
    const hook =
      active === 'tracks'
        ? '[data-track-comments-trigger]'
        : '[data-playlist-comments-trigger]'
    const button =
      trigger?.isConnected && trigger.closest(selector)
        ? trigger
        : root.value?.querySelector<HTMLButtonElement>(selector + ' ' + hook)
    restorePanelFocus(button)
  })
}

// 共用评论面板与焦点入口，切换资源时直接替换正文。
function openComments(
  event: MouseEvent,
  target: 'tracks' | PlaylistCommentTarget
): void {
  commentTrigger =
    event.currentTarget instanceof HTMLButtonElement
      ? event.currentTarget
      : undefined
  comments.active = target
  void nextTick(() => {
    if (comments.active)
      root.value
        ?.querySelector<HTMLButtonElement>('[data-music-comments-close]')
        ?.focus({ preventScroll: true })
  })
}

// 底栏和舞台按当前歌曲的能力打开或关闭评论。
function toggleTrackComments(event: MouseEvent): void {
  if (trackCommentsOpen.value) closeComments()
  else if (commentCapability.value?.comments) openComments(event, 'tracks')
}

// 歌单页头始终使用当前歌单的来源编号，与正在播放的歌曲无关。
function togglePlaylistComments(
  event: MouseEvent,
  target: PlaylistCommentTarget
): void {
  const current = playlistCommentTarget.value
  if (current?.platform === target.platform && current.id === target.id)
    closeComments()
  else if (playlistCommentCapabilities.value[target.platform]?.comments)
    openComments(event, target)
}

provide(playlistCommentsKey, {
  capabilities: playlistCommentCapabilities,
  target: playlistCommentTarget,
  toggle: togglePlaylistComments,
})

watch(commentCapability, capability => {
  if (trackCommentsOpen.value && !capability?.comments) closeComments(false)
})
watch(
  () => route.fullPath,
  () => closeComments(false)
)
watch(
  () => state.stage,
  stage => {
    if (stage && playlistCommentTarget.value) closeComments(false)
  }
)
// 点击播放器的空白处关闭评论，同时保留面板内和其他明确控件的操作。
function dismissCommentsFromBackground(event: MouseEvent): void {
  if (
    !comments.active ||
    event.button !== 0 ||
    !(event.target instanceof Element)
  )
    return
  // 主动切到队列时先让出同一侧的面板位置，焦点交给新面板。
  if (event.target.closest('[data-bottom-queue-toggle], [data-fsq-toggle]')) {
    closeComments(false)
    return
  }
  const controls =
    'button, a[href], input, select, textarea, label, [role="button"], [role="slider"], [contenteditable="true"]'
  if (
    event.target.closest(
      `[data-track-comments-panel], [data-playlist-comments-panel], ${controls}`
    )
  )
    return
  event.stopPropagation()
  closeComments()
}
useEventListener(root, 'click', dismissCommentsFromBackground, {
  capture: true,
})
// 先关闭评论，再让下一次 Escape 关闭全屏舞台。
useEventListener(
  document,
  'keydown',
  event => {
    if (event.key !== 'Escape' || !comments.active) return
    if (event.target instanceof Element && event.target.closest('.choice-panel'))
      return
    event.preventDefault()
    event.stopImmediatePropagation()
    closeComments()
  },
  { capture: true }
)
const systemMedia =
  isTauri() && /\bWindows\b/.test(navigator.userAgent)
    ? createSystemMediaSession()
    : undefined
// 等本轮切歌和音频状态一起提交后，再同步 Windows 媒体卡片。
if (systemMedia)
  watchPostEffect(() => systemMedia.update(tracks[state.idx], state))
// 首次授权和返回前台都刷新平台红心，保留已知数据以便暂时离线时继续浏览。
function syncFavorites(): void {
  void refreshFavorites()
}
watch(
  [
    () => playbackAccount.value?.userId,
    () => playbackAccount.value?.favorites,
    playbackRevision,
    () => state.linkedProfiles.netease?.userId,
  ],
  syncFavorites,
  { immediate: true }
)
useEventListener(window, 'focus', syncFavorites)
// 登录态、平台快照与本机曲库变化后，同步已挂载的底栏、全屏和桌面小窗。
watch(
  [
    () => state.liked,
    () => state.pendingFavorites,
    playbackAccount,
    () => tuneWeaveAccounts.kugou,
    () => tuneWeaveAccounts.kuwo,
  ],
  () => player.value?.render(),
  { flush: 'post' }
)
const checkedDetails = new Set<string>()
// 仅为当前曲目补查署名、作品、封面和音源档位，切歌或切换发行版本时取消旧请求。
watch(
  [
    () => tracks[state.idx],
    () => tracks[state.idx]?.catalog?.kugouAlbumAudioId,
  ],
  async ([track, kugouAlbumAudioId], _previous, onCleanup) => {
    const source = track?.catalog
    if (!source) return
    const { platform, id } = source
    const key = [platform, id, kugouAlbumAudioId].join(':')
    if (checkedDetails.has(key)) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const detail = await getCatalogTrack(
        platform,
        id,
        request.signal,
        kugouAlbumAudioId
      )
      if (kugouAlbumAudioId && detail.kugouAlbumAudioId !== kugouAlbumAudioId)
        return
      if (
        request.signal.aborted ||
        detail.platform !== platform ||
        detail.id !== id
      )
        return
      checkedDetails.add(key)
      if (detail.artistRefs?.length) source.artistRefs = detail.artistRefs
      if (detail.albumRef) source.albumRef = detail.albumRef
      if (detail.playbackQualities)
        source.playbackQualities = {
          ...source.playbackQualities,
          ...detail.playbackQualities,
        }
      if (detail.subtitle) track.subtitle = detail.subtitle
      if (detail.coverUrl && (!track.cover || track.cover === defaultCover))
        track.cover = detail.coverUrl
      if (detail.album && (!track.album || track.album === '—'))
        track.album = detail.album
      player.value?.render()
    } catch {
      // 作品信息不可用时继续播放已有音源。
    }
  },
  { immediate: true }
)
// 设置窗与底栏选音质共用重新取源流程，暂停时只让旧音源失效。
watch(
  () => {
    const platform = tracks[state.idx]?.catalog?.platform
    return [
      state.idx,
      platform,
      isLinkedMusicPlatform(platform)
        ? state.settings[playbackQualityKeys[platform]]
        : undefined,
    ] as const
  },
  (
    [index, platform, quality],
    [previousIndex, previousPlatform, previousQuality]
  ) => {
    if (
      platform &&
      index === previousIndex &&
      platform === previousPlatform &&
      quality !== previousQuality
    )
      player.value?.reloadPlayback()
  }
)
// 登录切换或撤销后，立即停止上一身份的私人 FM 并释放音源。
watch(
  playbackRevision,
  () => {
    if (state.radioOn) player.value?.stopPrivateFm()
    if (tracks[state.idx]?.catalog?.platform === 'netease')
      player.value?.reloadPlayback(false)
  },
  { flush: 'sync' }
)
for (const platform of ['kugou', 'kuwo'] as const) {
  // 退出或换号后丢弃旧身份的播放；首次连上时可按已保存的档位继续点播。
  watch(
    () => tuneWeaveAccounts[platform],
    (_account, previous) => {
      if (
        tracks[state.idx]?.catalog?.platform === platform &&
        state.settings[playbackQualityKeys[platform]] !== 'auto'
      )
        player.value?.reloadPlayback(!previous)
    },
    { flush: 'sync' }
  )
}
// 主动解除关联或改绑其他 UID 时丢弃本次扫码的会员凭证。
watch(
  () => state.linkedProfiles.netease?.userId,
  (userId, previous) => {
    if (
      (previous || playbackAccount.value) &&
      (!userId || userId !== playbackAccount.value?.userId)
    )
      clearPlaybackGrant()
  }
)
let disposed = false
const fullscreenView = shallowRef<Component>()

// 第一次打开时加载并挂载舞台；离开或取消后忽略迟到的模块。
async function prepareStage(signal: AbortSignal): Promise<void> {
  const { default: view } =
    await import('@/components/player/PlayerFullscreen.vue')
  if (disposed || signal.aborted) return
  fullscreenView.value = view
  await nextTick()
}

// 给原有 360ms 退场和快速折返留出时间，随后卸载封面、歌词和监听器；播放状态留在外层。
watch(
  [fullscreenView, () => state.stage, () => state.stageLoading],
  ([view, open, loading], _, onCleanup) => {
    if (!view || open || loading) return
    const timer = window.setTimeout(() => {
      if (!state.stage && !state.stageLoading) fullscreenView.value = undefined
    }, 600)
    onCleanup(() => window.clearTimeout(timer))
  },
  { flush: 'post' }
)

const removal = reactive({
  // 侧栏和详情共用一个原生确认弹窗，关闭动画期间仍保留歌单名称。
  open: false,
  // 打开确认时选中的歌单，后台同步或排序不会改变操作目标。
  target: null as Playlist | null,
  // 移除成功后聚焦相邻歌单，空字符串回到首页入口，取消时交给原生弹窗恢复焦点。
  focusId: null as string | null,
})

// 只为当前本机曲库内的导入歌单打开确认，不操作平台账号或自建歌单。
function requestPlaylistRemoval(id: string): void {
  const item = state.imported.find(list => list.id === id)
  if (!item || removal.open) return
  removal.target = item
  removal.focusId = null
  removal.open = true
}

// 本地保存失败时保留歌单和弹窗；移除当前详情后返回首页，不打断播放。
function confirmPlaylistRemoval(): void {
  const id = removal.target?.id
  if (!id || !removal.open) return
  const index = state.imported.findIndex(list => list.id === id)
  const current = route.path === '/playlist' && route.query.playlist === id
  try {
    if (!removeImportedPlaylist(id)) throw new Error()
  } catch {
    notify(t('playlist.removalFailed'), 'error')
    return
  }
  removal.focusId = current
    ? ''
    : (state.imported[index]?.id ?? state.imported[index - 1]?.id ?? '')
  removal.open = false
  if (current) void router.replace({ name: 'home' })
  notify(t('playlist.removed'))
}

// 原生模态层关闭后再聚焦仍可见的入口，避免快速重开时夺走新弹窗焦点。
function finishPlaylistRemoval(): void {
  if (removal.open) return
  removal.target = null
  const id = removal.focusId
  if (id === null) return
  removal.focusId = null
  const row =
    id &&
    root.value?.querySelector<HTMLElement>(`[data-custom="${CSS.escape(id)}"]`)
  if (row && row.getClientRects().length) row.focus()
  else root.value?.querySelector<HTMLElement>('[data-nav="home"]')?.focus()
}

provide(playerKey, {
  state,
  tracks,
  qualityPlatform,
  controller: () => player.value,
  setSetting,
  setNowPlaying,
  requestPlaylistRemoval,
  requestOutputDevice: authorizeOutputDevice,
})

// 截止时间到达时取消等待中的音源与电台续播，保留队列与当前位置供手动继续。
function expireSleepTimer(deadline: number): void {
  if (state.sleepDeadline !== deadline) return
  state.sleepDeadline = null
  state.settings.sleep = '关闭'
  player.value?.dispatch({ type: 'pause' })
  notify('睡眠定时已结束。')
}

const sleepTimer = createSleepTimer(expireSleepTimer)
// 浏览器从设置返回后恢复本次会话的计时，系统休眠或恢复焦点后用绝对时间复核。
watch(() => state.sleepDeadline, sleepTimer.setDeadline, {
  immediate: true,
  flush: 'sync',
})
useEventListener(window, 'focus', sleepTimer.check)
useEventListener(document, 'visibilitychange', sleepTimer.check)

// 应用经过验证的定时选项，普通设置保存不会重置现有截止时间。
function applySleepSetting(value: string): void {
  const deadline = sleepDeadlineFor(value)
  if (deadline === undefined) return
  state.settings.sleep = value
  state.sleepDeadline = deadline
}

let outputScan = 0
let outputRequest = 0
let requestedOutput: string | undefined
let outputReceipt: string | undefined

// 设备移除后复核当前选择，旧枚举结果不能覆盖后续刷新。
async function refreshAudioOutputs(): Promise<void> {
  const scan = ++outputScan
  Object.assign(state.audioOutput, audioOutputSupport(window))
  if (!state.audioOutput.supported) return
  try {
    const devices = await listAudioOutputs(window)
    if (disposed || scan !== outputScan) return
    state.audioOutput.devices = devices
    const selected = requestedOutput ?? state.audioOutput.active
    if (selected && !devices.some(device => device.value === selected)) {
      const restored = await applyOutputDevice('')
      if (restored && !disposed) notify('音频输出设备已断开，已切回系统默认。')
    }
  } catch {
    // 暂时无法枚举时保留最近一次有效列表和现有输出。
  }
}

// 主窗口只路由浏览器已列出的设备，处理异步切换时以最后一次选择为准。
async function applyOutputDevice(device: string): Promise<boolean> {
  const currentPlayer = player.value
  if (!currentPlayer) return false
  const request = ++outputRequest
  requestedOutput = device
  state.audioOutput.busy = true
  try {
    const allowed =
      !device ||
      (state.audioOutput.supported &&
        state.audioOutput.devices.some(item => item.value === device))
    const applied =
      allowed &&
      (await currentPlayer.setOutputDevice(device).catch(() => false))
    if (disposed || request !== outputRequest) return false
    if (!applied) {
      state.settings.output = state.audioOutput.active
      notify('无法切换到所选输出设备。', 'error')
    }
    return applied
  } finally {
    if (!disposed && request === outputRequest) {
      requestedOutput = undefined
      state.audioOutput.busy = false
    }
  }
}

// 手势只在实际播放窗口触发系统授权，授权取消时保留正在使用的设备。
async function authorizeOutputDevice(): Promise<void> {
  if (!state.audioOutput.canRequest || state.audioOutput.busy) return
  const request = ++outputRequest
  state.audioOutput.busy = true
  try {
    const device = await requestAudioOutput(window)
    if (!device || disposed || request !== outputRequest) return
    if (
      device.value &&
      !state.audioOutput.devices.some(item => item.value === device.value)
    ) {
      outputScan++
      state.audioOutput.devices.push(device)
    }
    await applyOutputDevice(device.value)
  } catch (error) {
    if (
      !disposed &&
      request === outputRequest &&
      !(
        error instanceof DOMException &&
        ['NotAllowedError', 'AbortError'].includes(error.name)
      )
    )
      notify('无法打开系统音频设备选择器。', 'error')
  } finally {
    if (!disposed && request === outputRequest) state.audioOutput.busy = false
  }
}

useEventListener(navigator.mediaDevices, 'devicechange', refreshAudioOutputs)
useEventListener(window, 'focus', refreshAudioOutputs)

// 只恢复显式启用并持久保存的组合键，遇到系统占用时保留原设置供重新编辑。
async function restoreGlobalShortcuts(): Promise<void> {
  const saved = state.settings.globalShortcuts
  if (!readGlobalShortcuts(saved).enabled) return
  try {
    if (
      !(await canConfigureGlobalShortcuts()) ||
      disposed ||
      state.settings.globalShortcuts !== saved
    )
      return
    await registerGlobalShortcuts(saved)
    if (!disposed && state.settings.globalShortcuts === saved)
      state.globalShortcutsActive = true
  } catch (error) {
    if (!disposed && state.settings.globalShortcuts === saved)
      notify(
        typeof error === 'string' ? error : '无法恢复全局快捷键。',
        'error'
      )
  }
}

// 设置由主窗口统一应用，保留原稿材质、天气和动画等即时更新行为。
function setSetting<K extends keyof PlayerSettings>(
  key: K,
  value: PlayerSettings[K]
): void {
  if (key === 'sleep') applySleepSetting(String(value))
  else if (key === 'output') void applyOutputDevice(String(value))
  else state.settings[key] = value
  if (key === 'lyricIsland' || key === 'lyricIslandSnap')
    saveIslandPreferences()
  player.value?.render()
}

// 正在播放面板与原生设置弹窗共用同一展开状态。
function setNowPlaying(open: boolean): void {
  state.npOpen = open
  player.value?.render()
}

// 独立弹窗打开或偏好改变时发布最新状态，不建立第二个播放时钟。
function publishSettings(): void {
  if (!isTauri()) return
  const snapshot: SettingsSnapshot = {
    settings: { ...state.settings },
    npOpen: state.npOpen,
    equalizerStatus: state.equalizerStatus,
    track: { ...(tracks[state.idx] || emptyTrack) },
    qualityPlatform: qualityPlatform.value,
    sleepDeadline: state.sleepDeadline,
    globalShortcutsActive: state.globalShortcutsActive,
  }
  const { devices, ...output } = state.audioOutput
  void emitTo('settings', 'settings-snapshot', {
    ...snapshot,
    audioOutput: { ...output, devices: devices.map(device => ({ ...device })) },
    outputReceipt,
  })
  void emitTo('tray', 'settings-snapshot', {
    ...snapshot,
    settings: { ...snapshot.settings, output: '' },
  })
}

// 窗口间仅接受已存在且类型相同的设置字段，防止无效值污染播放状态。
function applySettingsAction(action: SettingsAction): void {
  if (action.kind === 'apply') {
    const incoming = action.settings
    if (
      !incoming ||
      typeof action.npOpen !== 'boolean' ||
      (Object.keys(state.settings) as (keyof PlayerSettings)[]).some(
        key => typeof incoming[key] !== typeof state.settings[key]
      ) ||
      !Number.isFinite(incoming.localPcmFadeSeconds) ||
      incoming.localPcmFadeSeconds < 0 ||
      incoming.localPcmFadeSeconds > 12
    )
      return
    for (const key of Object.keys(state.settings) as (keyof PlayerSettings)[]) {
      if (key !== 'sleep' && key !== 'output')
        Object.assign(state.settings, { [key]: incoming[key] })
    }
    if (action.sleepChanged === true) applySleepSetting(incoming.sleep)
    if (action.shortcutsApplied === true)
      state.globalShortcutsActive = readGlobalShortcuts(
        incoming.globalShortcuts
      ).enabled
    const intent = action.outputRequest
    if (typeof intent === 'string' && intent.length <= 64)
      void applyOutputDevice(incoming.output).finally(() => {
        if (disposed) return
        outputReceipt = intent
        publishSettings()
      })
    saveIslandPreferences()
    state.npOpen = action.npOpen
    savePreferences()
    player.value?.render()
    publishSettings()
    return
  }
  if (action.kind === 'panel') {
    if (typeof action.value === 'boolean') setNowPlaying(action.value)
    return
  }
  if (
    action.kind !== 'setting' ||
    !Object.prototype.hasOwnProperty.call(state.settings, action.key) ||
    typeof action.value !== typeof state.settings[action.key]
  )
    return
  if (
    action.key === 'localPcmFadeSeconds' &&
    (typeof action.value !== 'number' ||
      !Number.isFinite(action.value) ||
      action.value < 0 ||
      action.value > 12)
  )
    return
  setSetting(action.key, action.value)
}

// 桌面端打开原生设置窗口，浏览器预览使用相同设置界面。
function openSettings(): void {
  if (isTauri()) void openSettingsWindow()
  else void router.push('/settings')
}

watch(
  () => [
    state.settings,
    state.npOpen,
    state.idx,
    state.equalizerStatus,
    state.sleepDeadline,
    state.audioOutput,
    state.globalShortcutsActive,
    qualityPlatform.value,
  ],
  publishSettings,
  {
    deep: true,
    flush: 'post',
  }
)

// 主播放器只缓存已应用状态，进度按五秒粒度观察并节流；关闭前立即保存。
const cachePreferences = useThrottleFn(
  () => {
    if (!disposed) savePreferences()
  },
  1500,
  true
)
watch(
  [
    () => state.vol,
    () => state.muted,
    () => state.idx,
    () => state.queuePosition,
    () => state.npOpen,
  ],
  cachePreferences
)
// 拖动进度时合并连续请求，独立节流以免覆盖已排队的完整保存。
watch(
  () => Math.floor(state.t / 5),
  useThrottleFn(
    () => {
      if (!disposed) savePlaybackProgress()
    },
    1500,
    true
  )
)
// 队列拖放和收藏仍需观察原地修改，播放时钟不参与这次深度遍历。
watch(
  [
    () => state.settings,
    () => state.queue,
    () => state.liked,
    () => state.recent,
    () => state.searchHistory,
  ],
  cachePreferences,
  { deep: true }
)
useEventListener(window, 'pagehide', () => {
  if (!disposed) savePreferences()
})

// 路由缓存和组件热更新出现新控件时，只补绑定新节点，不重启播放或动画。
useMutationObserver(
  root,
  mutations => {
    const controls =
      '[data-play],[data-nav],[data-stage-toggle],[data-top-search],[data-seek],[data-up-add],[data-banner],[data-banner-spectrum],[data-nav-back],[data-set-toggle],[data-search-input]'
    if (
      mutations.some(
        change =>
          !(
            change.target instanceof Element &&
            change.target.closest('[data-fs-lyrics]')
          ) &&
          [...change.addedNodes].some(
            node =>
              node instanceof HTMLElement &&
              !node.matches('[data-fs]') &&
              (node.matches(controls) || node.querySelector(controls))
          )
      )
    )
      player.value?.bind()
  },
  { childList: true, subtree: true }
)

// 由真实路由提交页面变化，歌单和专辑各自携带稳定的详情参数。
function navigate(page: PlayerPage, index: number, fullPath?: string): void {
  const path = page === 'home' ? '/' : `/${page}`
  const query = ['playlist', 'album', 'artist'].includes(page)
    ? { index: String(index) }
    : {}
  const target = fullPath ?? router.resolve({ path, query }).fullPath
  void router.push(target)
}

// 独立窗口只接收主播放器快照，避免出现第二套播放时钟。
function publishSnapshot(snapshot: SourceSnapshot): void {
  if (isTauri()) void emit('player-snapshot', snapshot)
}

// 保留原稿桌面入口，打开对应的 Tauri 独立窗口。
function openSourceDesktop(mode: 'mini' | 'lyr' | 'media'): void {
  void openDesktop(mode === 'lyr' ? 'lyrics' : mode)
}

// 桌面小窗动作回到同一播放器，聚焦动作交给原生窗口。
async function handleAction(action: SourceAction): Promise<void> {
  if (action.type === 'focus' && isTauri()) {
    const window = getCurrentWindow()
    await window.unminimize()
    await window.show()
    await window.setFocus()
  } else player.value?.dispatch(action)
}

// 在当前窗口记住最近 24 个地址的主栏位置，限制连续浏览不同详情的内存占用。
const scrollPositions = new Map<string, number>()
let scrollObserver: ResizeObserver | undefined
let displayedPath = route.fullPath
// 已到达目标、用户开始操作或离开路由时停止等待内容展开。
function stopScrollRestore(): void {
  scrollObserver?.disconnect()
  scrollObserver = undefined
}
useEventListener(
  main,
  ['wheel', 'touchstart', 'pointerdown', 'keydown'],
  stopScrollRestore,
  { passive: true }
)
watch(
  () => route.fullPath,
  (_path, previous) => {
    if (state.stage || state.stageLoading) player.value?.closeStage()
    // 页面尚未撑开就再次离开时，保留原目标，避免临时高度覆盖较深的浏览位置。
    const top = scrollObserver
      ? scrollPositions.get(previous)
      : main.value?.scrollTop
    stopScrollRestore()
    if (top === undefined || previous !== displayedPath) return
    scrollPositions.delete(previous)
    scrollPositions.set(previous, top)
    if (scrollPositions.size > 24)
      scrollPositions.delete(scrollPositions.keys().next().value!)
  },
  { flush: 'sync' }
)

// 在视图就绪后恢复共享滚动区；每日推荐的切换动画可能稍后才撑开首页。
function restoreMainScroll(path: string): void {
  const element = main.value
  if (!element || route.fullPath !== path) return
  displayedPath = path
  stopScrollRestore()
  const top = scrollPositions.get(path) ?? 0
  // 延迟加载或过渡改变内容高度后，再尝试到达上次的位置。
  function restore(): void {
    if (!element || route.fullPath !== path) return
    element.scrollTop = top
    if (Math.abs(element.scrollTop - top) < 1) stopScrollRestore()
  }
  restore()
  if (element.scrollTop + 1 < top && element.firstElementChild) {
    scrollObserver = new ResizeObserver(restore)
    scrollObserver.observe(element.firstElementChild)
  }
}

// 路由视图更新后重新绑定控件并恢复滚动，沿用当前音轨、歌词与队列。
async function syncRoute(): Promise<void> {
  const location = router.currentRoute.value
  const page = (route.meta.playerPage || 'home') as PlayerPage
  if (page === 'playlist') {
    const id = route.query.playlist
    state.customPl =
      typeof id === 'string'
        ? (state.imported.find(item => item.id === id) ??
          state.myLists.find(item => item.id === id) ??
          null)
        : null
  } else state.customPl = null
  const index =
    route.query.index === undefined
      ? state.playlistIdx
      : Math.max(0, Math.min(tracks.length - 1, Number(route.query.index) || 0))
  player.value?.navigate(page, index, true)
  await nextTick()
  if (disposed || router.currentRoute.value !== location) return
  player.value?.bind()
  restoreMainScroll(location.fullPath)
}

watch(router.currentRoute, syncRoute, { flush: 'post' })

// 设置窗锁定或服务端收回权限时，中止本次队列并让旧地址退回本地曲目。
watch(
  () => downloadAccess.allowed,
  allowed => {
    if (allowed) return
    downloadQueue.reset()
    if (route.path === '/downloads') void router.replace('/upload')
  },
  { flush: 'sync' }
)

// 从歌曲菜单提交的任务在后台失败时给出反馈，下载页已在任务行显示具体错误。
watch(downloadQueue.lastFailure, failure => {
  if (failure && route.path !== '/downloads')
    notify(failure.message || '下载失败，请在下载管理中重试。', 'error')
})

// 进入视频页时先暂停主音轨，保留曲目、进度和队列供用户返回。
watch(
  () => route.name,
  name => {
    if (name === 'mv') player.value?.dispatch({ type: 'pause' })
  }
)

const desktopIslandVisible = computed(() => state.settings.lyricIsland)
watch(desktopIslandVisible, visible => {
  if (isTauri()) void setDesktopIsland(visible)
})

watch(
  () => state.settings.trayMini,
  enabled => {
    if (isTauri()) void setTrayMini(enabled)
  }
)

// 初始化播放器、恢复原生关闭偏好并订阅独立窗口事件。
onMounted(async () => {
  if (!root.value) return
  initializePlaybackGrant(() => state.linkedProfiles.netease?.userId)
  player.value = mountSourcePlayer(root.value, {
    state,
    tracks,
    registerCatalogTracks,
    toggleFavorite,
    onNavigate: navigate,
    onStateChange: isTauri() ? publishSnapshot : undefined,
    prepareStage,
    onDesktop: openSourceDesktop,
    onSettings: openSettings,
  })
  const desiredOutput = state.settings.output
  state.audioOutput.active = ''
  void refreshAudioOutputs().then(() => {
    if (!disposed && state.settings.output === desiredOutput && desiredOutput)
      void applyOutputDevice(desiredOutput)
  })
  await syncRoute()
  if (!isTauri()) return
  const shortcutRestore = restoreGlobalShortcuts()
  void loadLocalAudioLibrary()
    .then(() => player.value?.refresh())
    .catch(() => {})
  void setTrayMini(state.settings.trayMini)
  await setCloseToTray(state.settings.closeToTray).catch(() => {
    notify('无法恢复窗口关闭设置，请重试', 'error')
  })
  await shortcutRestore
  const callbacks = await Promise.all([
    getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) onPlaybackWindowOpened()
    }),
    listen<SourceAction>('player-action', event => {
      void handleAction(event.payload)
    }),
    listen('player-ready', () => {
      if (player.value) publishSnapshot(player.value.getSnapshot())
    }),
    listen('desktop-unlocked', () => setSetting('deskLock', false)),
    listen<boolean>('desktop-lock', event => {
      if (typeof event.payload === 'boolean')
        setSetting('deskLock', event.payload)
    }),
    listen('settings-ready', publishSettings),
    listen<SettingsAction>('settings-change', event =>
      applySettingsAction(event.payload)
    ),
  ])
  if (disposed) {
    callbacks.forEach(stop => stop())
    return
  }
  unlisteners.push(...callbacks)
  if (isTauri())
    void getStorageInfo()
      .then(info => {
        if (disposed) return
        state.settings.cacheDirectory = info.cacheDirectory
        state.settings.downloadDirectory = info.downloadDirectory
        savePreferences()
        publishSettings()
      })
      .catch(() => undefined)
  publishSettings()
  if (player.value) publishSnapshot(player.value.getSnapshot())
  if (desktopIslandVisible.value) void setDesktopIsland(true)
})

onUnmounted(() => {
  stopScrollRestore()
  sleepTimer.setDeadline(null)
  state.audioOutput.busy = false
  savePreferences()
  disposed = true
  systemMedia?.clear()
  unlisteners.forEach(stop => stop())
  player.value?.destroy()
})
const { page, idx, settings } = toRefs(state)
const reducedMotion = usePreferredReducedMotion()
// 在原窗口内切换主题，不重建播放器或路由。连续应用时只保留最后一次淡入。
watch(
  [
    () => settings.value.interfaceTheme,
    () => settings.value.motion,
    reducedMotion,
  ],
  ([theme, motion, reduced], [previous], onCleanup) => {
    if (theme === previous || !motion || reduced === 'reduce' || !root.value)
      return
    const fades = Array.from(
      root.value.querySelectorAll(
        '.windows-titlebar, .win-body > .sidebar, .win-body > .main'
      ),
      element =>
        element.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 200,
          easing: 'ease-out',
        })
    )
    onCleanup(() => fades.forEach(fade => fade.cancel()))
  },
  { flush: 'post' }
)
// 这些页面持有未提交的勾选、导入重试队列或手填曲目信息，不能被普通浏览挤出缓存。
const draftPage = computed(() =>
  ['library', 'connect', 'upload'].includes(String(route.meta.playerPage))
)
const compactLibrary = computed(() =>
  [
    'library',
    'playlists',
    'albums',
    'album',
    'artists',
    'artist',
    'liked',
    'recent',
    'smart',
  ].includes(page.value)
)
</script>

<template>
  <!-- 公共原生窗口外框：复用圆角、阴影、背景和缩放入口。 -->
  <PlayerWindowFrame
    ref="frame"
    :class="
      settings.interfaceTheme === 'magazine' ? 'player-shell' : 'player-classic'
    "
    :data-theme="settings.interfaceTheme"
    :motion="settings.motion"
    :cover="tracks[idx]?.cover"
    :glass-style="settings.glassStyle"
  >
    <PlayerTitlebar />
    <AppleMusicSession v-if="appleSession.mounted" />
    <div
      class="win-body relative z-[3] grid min-h-[0] flex-1 grid-cols-[228px_minmax(0,1fr)_296px]"
      :class="{
        'library-layout': compactLibrary,
        'downloads-layout': page === 'downloads',
        'mv-layout': page === 'mv',
      }"
    >
      <PlayerSidebar />
      <main
        ref="main"
        class="main min-w-[0] overflow-y-auto p-[18px_22px_20px]"
        :class="{ 'show-page': page !== 'home' }"
      >
        <RouterView v-slot="{ Component }">
          <!-- 两组按需挂载，各自最多三个页面。MV 离开即释放，首页和每日推荐仍共享实例。 -->
          <KeepAlive :max="3">
            <component :is="draftPage ? Component : null" />
          </KeepAlive>
          <KeepAlive exclude="MvView" :max="3">
            <component :is="draftPage ? null : Component" />
          </KeepAlive>
        </RouterView>
      </main>
      <BaseButton
        v-show="page !== 'mv'"
        class="np-toggle absolute top-[14px] right-[282px] z-[9] grid h-[28px] w-[28px] place-items-center rounded-full p-0 text-white"
        data-np-toggle
        aria-expanded="true"
        aria-label="收起正在播放面板"
        title="收起正在播放面板"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9.5 5.5L16 12l-6.5 6.5" />
        </svg>
      </BaseButton>
      <PlayerNowPlaying v-show="page !== 'mv'" />
    </div>
    <component
      :is="fullscreenView"
      v-if="fullscreenView"
      :track-comments-available="state.stage && !!commentCapability?.comments"
      :track-comments-open="trackCommentsOpen"
      @track-comments="toggleTrackComments"
    />
    <PlayerBar
      :track-comments-available="!state.stage && !!commentCapability?.comments"
      :track-comments-open="trackCommentsOpen"
      @track-comments="toggleTrackComments"
    />
    <DownloadQualityDialog />
    <!-- 移除确认位于窗口玻璃根层，只清除本机选中的歌单。 -->
    <BaseDialog
      v-model="removal.open"
      class="playlist-removal"
      labelled-by="playlist-removal-title"
      described-by="playlist-removal-name playlist-removal-hint"
      @close="finishPlaylistRemoval"
    >
      <div class="panel-scroll min-h-0 overflow-y-auto px-5 py-5">
        <h2
          id="playlist-removal-title"
          class="m-0 text-base font-bold"
        >
          {{ t('playlist.removeTitle') }}
        </h2>
        <div
          id="playlist-removal-name"
          class="mt-3 flex items-center gap-3"
        >
          <img
            v-if="removal.target?.cover"
            :src="removal.target.cover"
            alt=""
            decoding="async"
            class="size-11 shrink-0 rounded-lg object-cover"
          />
          <div class="min-w-0">
            <p class="m-0 text-sm font-semibold wrap-anywhere">
              {{ removal.target?.name }}
            </p>
            <p
              v-if="removal.target"
              class="mt-1 mb-0 text-xs leading-4 text-white/60"
            >
              {{ removal.target.source }} ·
              {{ t('pagination.totals.songs', removal.target.count) }}
            </p>
          </div>
        </div>
        <p
          id="playlist-removal-hint"
          class="mt-3 mb-0 text-[13px] leading-5 text-white/75"
        >
          {{
            t(
              removal.target?.localCopy
                ? 'playlist.removeCopyHint'
                : 'playlist.removeHint'
            )
          }}
        </p>
      </div>
      <div class="panel-actions flex flex-wrap items-center justify-end gap-2">
        <BaseButton
          class="imp-pick min-h-9 rounded-full px-4 text-[13px] leading-5 font-semibold"
          autofocus
          @click="removal.open = false"
          >{{ t('playlist.cancel') }}</BaseButton
        >
        <BaseButton
          class="min-h-9 rounded-full border border-rose-200/30 bg-rose-500/25 px-4 text-[13px] leading-5 font-semibold text-rose-50 hover:bg-rose-500/40"
          @click="confirmPlaylistRemoval"
          >{{ t('playlist.confirmRemoval') }}</BaseButton
        >
      </div>
    </BaseDialog>
    <!-- 歌单页头、底栏与舞台共用根层浮窗，滚动区和底栏不会裁切评论。 -->
    <Transition
      name="track-comments-transition"
      :css="settings.motion"
    >
      <TrackCommentsPanel
        v-if="commentPanel"
        v-bind="commentPanel"
        :stage="state.stage"
        :motion="settings.motion"
        @close="closeComments()"
      />
    </Transition>
  </PlayerWindowFrame>
</template>

<style src="@/styles/player-shell.css"></style>
<style scoped>
.playlist-removal[open] {
  display: flex;
  flex-direction: column;
  max-width: 420px;
  overflow: hidden;
  background: rgb(24 26 36 / 91%);
  backdrop-filter: blur(20px);
}
.liquid-win .playlist-removal[open] {
  border-color: rgb(206 215 247 / 34%);
  background: linear-gradient(
    155deg,
    rgb(66 75 105 / 87%),
    rgb(24 28 43 / 93%) 70%
  );
  backdrop-filter: blur(18px) saturate(1.65);
  box-shadow:
    inset 0 1px 0 rgb(229 235 255 / 33%),
    0 24px 80px rgb(0 0 0 / 48%);
}
.playlist-removal button:focus-visible {
  outline: 2px solid rgb(255 255 255 / 85%);
  outline-offset: 2px;
}
/* 舞台完全覆盖侧栏和主栏；保留布局和滚动位置，退出时原位恢复。 */
.win-body[inert] {
  visibility: hidden;
}
.track-comments-transition-enter-active,
.track-comments-transition-leave-active {
  transition:
    opacity 175ms ease,
    transform 175ms ease;
}
.track-comments-transition-enter-from,
.track-comments-transition-leave-to {
  opacity: 0;
  transform: translateY(5px);
}
.track-comments-transition-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .track-comments-transition-enter-active,
  .track-comments-transition-leave-active {
    transition: none;
  }
}
@media (min-width: 1021px) {
  .win-body.mv-layout {
    grid-template-columns: 228px minmax(0, 1fr) 0;
  }
}
</style>
