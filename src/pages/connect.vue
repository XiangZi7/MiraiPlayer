<script setup lang="ts">
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onDeactivated,
  reactive,
  toRefs,
  watch,
} from 'vue'
import type { LinkedMusicPlatform, MusicPlatform } from '@/api'
import type { QrLoginScopes } from '@/api/auth'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import PlatformIcon from '@/components/player/PlatformIcon.vue'
import PlatformConnectionDialog from '@/components/player/PlatformConnectionDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { usePlatformImport } from '@/composables/usePlatformImport'
import { usePlatformQrLogin } from '@/composables/usePlatformQrLogin'
import { useContentImportAccounts } from '@/composables/useContentImportAccounts'
import {
  accountCollectionsCapability,
  accountLibraryCapability,
  contentImportPlatforms,
  neteaseCommentActions,
  platformAccountPlatforms,
  recentHistoryPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { isLinkedMusicPlatform } from '@/constants/music'
import { defaultCover, platformNames } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import type { CatalogAccountPlatform } from '@/services/player/catalog-account-session'
import { tuneWeaveAccounts } from '@/services/player/tuneweave-session'
import { notify } from '@/services/notification'
import { usePlayerStore } from '@/stores/player'

const KugouAccountPlaylists = defineAsyncComponent(
  () => import('@/pages/connect-account-playlists.vue')
)
const NeteaseAccountPlaylists = defineAsyncComponent(
  () => import('@/pages/connect-netease-playlists.vue')
)
const NeteaseAccountCollections = defineAsyncComponent(
  () => import('@/components/player/NeteaseAccountCollections.vue')
)
const route = useRoute()
const router = useRouter()
const player = usePlayerStore()
const importer = usePlatformImport()
const { accounts, accountPlatforms } = useContentImportAccounts(
  importer.linkedProfiles
)
type ConnectionMode = 'profile' | 'login' | 'favorites' | 'catalog'
const {
  active,
  page,
  selected,
  link,
  loading,
  loaded,
  importTotal,
  importDone,
  retryTasks,
  togglePageSelection,
  cancelImport,
  profileError,
  imported,
  importedCount,
  latestSync,
  openPlatform,
  connectProfile,
  clearProfileError,
  cancelProfileConnection,
  changePage,
  disconnect,
  importPlaylists,
  isImported,
} = importer

// 响应式状态
const state = reactive({
  // 是否展示平台连接弹窗。
  dialogOpen: false,
  // 本次连接弹窗所对应的平台。
  dialogPlatform: null as MusicPlatform | null,
  // 当前连接方式，只有登录面板可启动短期扫码请求。
  dialogMode: 'profile' as ConnectionMode,
  // 打开弹窗时已有的网易云登录；主动切换账号或申请权限时启动新扫码。
  useExistingNeteaseSession: false,
  // 账号歌单只在独立选择弹窗展示，不占据平台页主体。
  selectionOpen: false,
  // 每次打开连接弹窗时单独选择，本次扫码才会申请平台最近播放权限。
  historyOptIn: false,
  // 当前网易云二维码是否额外申请账号歌单权限。
  libraryOptIn: false,
  // 当前二维码是否单独申请收藏专辑和关注艺人的权限。
  collectionsOptIn: false,
  // 当前二维码是否单独申请评论或回复的权限。
  commentsOptIn: false,
  // 本账号授权下的网易云歌单管理弹窗。
  neteaseLibraryOpen: false,
  // 当前已授权账号的收藏目录是否打开。
  neteaseCollectionsOpen: false,
  // 发起授权的账号目录，扫码成功后返回所选入口。
  directoryIntent: null as 'library' | 'collections' | null,
  // 从特定入口连接时，展开该用途的授权选项。
  scopeIntent: null as 'library' | 'collections' | 'comments' | null,
  // 原生酷狗账号目录按已登录版型独立打开。
  accountPlaylistsOpen: false,
  // 打开已有账号时直接展示同一弹窗内的歌单等操作。
  optionsOpen: false,
})
const { dialogOpen, dialogPlatform, dialogMode, selectionOpen } = toRefs(state)
useCatalogCapabilities(
  'platforms',
  'trackCatalog',
  'recentHistory',
  'accountLibrary',
  'accountCollections',
  'commentActions'
)
const historySupported = computed(
  () =>
    state.dialogPlatform === 'netease' &&
    recentHistoryPlatforms.value.includes('netease')
)
const librarySupported = computed(
  () => state.dialogPlatform === 'netease' && !!accountLibraryCapability.value
)
const collectionsSupported = computed(
  () =>
    state.dialogPlatform === 'netease' && !!accountCollectionsCapability.value
)
const commentsSupported = computed(
  () => state.dialogPlatform === 'netease' && !!neteaseCommentActions.value
)
// 可用的权限状态只来自本机已验证的账号授权。
const grantedScopes = computed<QrLoginScopes>(() => {
  const account =
    state.dialogPlatform === 'netease' ? playbackAccount.value : null
  return {
    history: historySupported.value && account?.history === true,
    library: librarySupported.value && account?.library === true,
    collections: collectionsSupported.value && account?.collections === true,
    comments: commentsSupported.value && account?.comments === true,
  }
})
const requestedScopes = computed<QrLoginScopes>(() => ({
  history: historySupported.value && state.historyOptIn,
  library: librarySupported.value && state.libraryOptIn,
  collections: collectionsSupported.value && state.collectionsOptIn,
  comments: commentsSupported.value && state.commentsOptIn,
}))
// 新授权或退出时收起旧目录，重新打开时读取当前身份的数据。
watch(
  playbackRevision,
  () => {
    state.neteaseLibraryOpen = false
    state.neteaseCollectionsOpen = false
  },
  { flush: 'sync' }
)
// 只沿用打开弹窗前验证的会话，避免新授权到达时提前取消正在确认的二维码流程。
const signedInAccount = computed(() =>
  state.dialogPlatform === 'netease' &&
  state.useExistingNeteaseSession &&
  !state.scopeIntent
    ? playbackAccount.value
    : null
)
const loginEnabled = computed(
  () =>
    state.dialogOpen && state.dialogMode === 'login' && !signedInAccount.value
)
const login = usePlatformQrLogin(dialogPlatform, loginEnabled, requestedScopes)
const {
  status: loginStatus,
  qrCodeUrl: loginQrCodeUrl,
  error: loginError,
  profile: loginProfile,
  scanPreview: loginScanPreview,
  supported: loginSupported,
} = login
// 评论入口只根据扫码确认的账号及其实际权限显示结果。
const commentsOutcome = computed(() => {
  if (state.scopeIntent !== 'comments' || loginStatus.value !== 'authorized')
    return undefined
  return grantedScopes.value.comments &&
    playbackAccount.value?.userId === loginProfile.value?.userId
    ? ('granted' as const)
    : ('missing' as const)
})
const accountHints = {
  netease: '扫码或主页关联',
  kugou: '扫码登录',
  kuwo: '主页关联',
} as const
const publicCatalog = {
  qq: { caption: '歌曲搜索 · 官方试听', action: '搜索歌曲' },
  bilibili: { caption: 'AU 编号或音频页链接', action: '打开音频' },
  migu: { caption: '搜索公开歌曲', action: '搜索歌曲' },
  soda: { caption: '歌曲编号或详情链接', action: '打开歌曲' },
}
const dialogAccountSupported = computed(
  () =>
    state.dialogPlatform !== null &&
    platformAccountPlatforms.value.includes(state.dialogPlatform)
)
const kugouAccountPlaylistsAvailable = computed(
  () =>
    platformAccountPlatforms.value.includes('kugou') &&
    !!tuneWeaveAccounts.kugou?.edition
)
const platformCards = computed(() =>
  contentImportPlatforms.value.map(id => {
    const linked = isLinkedMusicPlatform(id)
    const account = accounts.value.get(id)
    const opensDialog = linked || platformAccountPlatforms.value.includes(id)
    const caption =
      id === 'netease' && playbackAccount.value && account
        ? `已登录 · ${account}`
        : (account ??
          (linked
            ? accountHints[id]
            : opensDialog
              ? id === 'migu'
                ? '短信登录'
                : '扫码登录'
              : publicCatalog[id].caption))
    const action =
      !linked && !opensDialog
        ? `${platformNames[id]} · ${publicCatalog[id].action}`
        : `连接${platformNames[id]}`
    return { id, linked, account, opensDialog, caption, action }
  })
)
const activeProfile = computed(() =>
  importer.active.value
    ? importer.linkedProfiles.value[importer.active.value]
    : undefined
)
const publicPlaylistPlatform = computed(() => {
  const platform = state.dialogPlatform
  return (platform === 'netease' || platform === 'kuwo') &&
    importer.linkedProfiles.value[platform]
    ? platform
    : null
})
const hasAccountOptions = computed(
  () =>
    !!publicPlaylistPlatform.value ||
    (state.dialogPlatform === 'netease' &&
      (!!accountLibraryCapability.value ||
        !!accountCollectionsCapability.value)) ||
    (state.dialogPlatform === 'kugou' && kugouAccountPlaylistsAvailable.value)
)
const optionsButtonClass =
  'up-ghostbtn flex min-h-9 w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-[13px] font-semibold'
const dialogInitialValue = computed(() => {
  const platform = state.dialogPlatform
  return platform === 'netease' || platform === 'kuwo'
    ? importer.linkedProfiles.value[platform]?.userId || ''
    : ''
})

// 按所选入口打开收藏授权、扫码或主页关联；切换到收藏时停止公开资料扫码。
function openConnectionDialog(
  platform: MusicPlatform,
  mode: ConnectionMode = platform === 'kuwo' ? 'profile' : 'login',
  switchAccount = false
): void {
  const account =
    platform === 'netease' && !switchAccount ? playbackAccount.value : null
  state.optionsOpen = false
  state.selectionOpen = false
  state.accountPlaylistsOpen = false
  state.historyOptIn = account?.history === true
  state.libraryOptIn = account?.library === true
  state.collectionsOptIn = account?.collections === true
  state.commentsOptIn = account?.comments === true
  state.neteaseLibraryOpen = false
  state.neteaseCollectionsOpen = false
  state.directoryIntent = null
  state.scopeIntent = null
  state.useExistingNeteaseSession = !!account
  state.dialogMode = mode
  state.dialogPlatform = platform
  clearProfileError()
  state.dialogOpen = true
}

// 从账号目录启动独立授权，权限仍由用户在扫码弹窗中勾选。
function openDirectoryConnection(
  directory: NonNullable<typeof state.directoryIntent>
): void {
  openConnectionDialog('netease', 'login')
  state.directoryIntent = directory
  state.scopeIntent = directory
}

// 仅开放公开曲库时，平台卡直接进入对应的搜索。
function openPublicCatalog(platform: CatalogAccountPlatform): void {
  void router.push({ path: '/search', query: { platform, kind: 'tracks' } })
}

// 各平台卡只保留一个入口，按当前账号能力打开连接弹窗或公开曲库。
function openPlatformCard(platform: MusicPlatform): void {
  if (!isLinkedMusicPlatform(platform)) {
    if (platformAccountPlatforms.value.includes(platform))
      openConnectionDialog(platform, 'catalog')
    else openPublicCatalog(platform)
    return
  }
  const canViewPublic =
    platform !== 'kugou' && !!importer.linkedProfiles.value[platform]
  const neteaseSignedIn = platform === 'netease' && !!playbackAccount.value
  const nativeAccount =
    platform !== 'netease' &&
    platformAccountPlatforms.value.includes(platform) &&
    !!tuneWeaveAccounts[platform]
  openConnectionDialog(
    platform,
    neteaseSignedIn
      ? 'login'
      : nativeAccount
        ? 'favorites'
        : canViewPublic
          ? 'profile'
          : undefined
  )
  state.optionsOpen = canViewPublic || (platform === 'kugou' && nativeAccount)
}

// 已登录时只在明确切换账号或提交授权变更后启动新二维码。
function startNeteaseQr(switchAccount = false): void {
  if (!signedInAccount.value) return
  if (switchAccount) {
    state.historyOptIn = false
    state.libraryOptIn = false
    state.collectionsOptIn = false
    state.commentsOptIn = false
  }
  state.useExistingNeteaseSession = false
}

// 在共用连接弹窗中打开已关联的公开歌单选择。
async function openPublicPlaylists(
  platform: LinkedMusicPlatform
): Promise<void> {
  state.dialogOpen = false
  await nextTick()
  if (state.dialogOpen || state.dialogPlatform !== platform) return
  openPlatform(platform)
  state.selectionOpen = true
}

// 从平台操作面板进入单独的账号授权、管理或收藏目录。
function openNeteaseOptions(directory: 'library' | 'collections'): void {
  if (!playbackAccount.value?.[directory]) {
    openDirectoryConnection(directory)
    return
  }
  state.dialogOpen = false
  if (directory === 'library') state.neteaseLibraryOpen = true
  else state.neteaseCollectionsOpen = true
}

// 酷狗账号歌单使用已授权的桌面账号，关闭上一层操作面板。
function openKugouAccountPlaylists(): void {
  state.dialogOpen = false
  state.accountPlaylistsOpen = true
}

// 独立授权核对账号与权限后进入对应目录，公开关联则进入公开歌单选择。
async function submitProfile(input: string): Promise<void> {
  const platform = state.dialogPlatform
  if (!platform || !isLinkedMusicPlatform(platform) || !state.dialogOpen) return
  const verifiedProfile =
    login.status.value === 'authorized' && login.profile.value?.userId === input
      ? login.profile.value
      : null
  if (
    platform === 'netease' &&
    verifiedProfile &&
    state.scopeIntent === 'comments'
  )
    return
  const directory =
    platform === 'netease' && verifiedProfile ? state.directoryIntent : null
  if (directory) {
    const account = playbackAccount.value
    if (
      account?.userId === verifiedProfile?.userId &&
      account?.[directory] === true
    ) {
      state.dialogOpen = false
      if (directory === 'library') state.neteaseLibraryOpen = true
      else state.neteaseCollectionsOpen = true
    } else {
      notify('本次未取得所选目录的权限，请勾选对应选项后重新扫码。', 'error')
      refreshLogin()
    }
    return
  }
  const connected = verifiedProfile
    ? await importer.connectQrProfile(platform, verifiedProfile)
    : await connectProfile(platform, input)
  if (!connected || !state.dialogOpen || state.dialogPlatform !== platform)
    return
  if (platform === 'netease' && verifiedProfile) reportScopeResult()
  state.dialogOpen = false
  await nextTick()
  if (!state.dialogOpen && state.dialogPlatform === platform)
    state.selectionOpen = platform !== 'kugou'
}

// 评论扫码换号时同步已关联的公开身份，避免重启后旧 UID 清除新账号授权。
function syncCommentsAccount(
  profile: NonNullable<typeof loginProfile.value>
): void {
  const linked = importer.linkedProfiles.value.netease
  if (
    !linked ||
    linked.userId === profile.userId ||
    commentsOutcome.value !== 'granted'
  )
    return
  try {
    player.setLinkedProfile('netease', { ...profile, syncedAt: Date.now() })
  } catch {
    notify('当前评论权限已生效，本机未能保存新的账号关联。', 'error')
  }
}

// 普通扫码直接进入歌单选择时，用通知呈现本次申请的权限结果。
function reportScopeResult(): void {
  const labels = {
    history: '最近播放',
    library: '账号歌单',
    collections: '收藏与关注',
    comments: '评论互动',
  } as const
  const requested = (Object.keys(labels) as (keyof QrLoginScopes)[]).filter(
    scope => requestedScopes.value[scope]
  )
  if (!requested.length) return
  const missing = requested.filter(scope => !grantedScopes.value[scope])
  if (missing.length)
    notify(
      `${missing.map(scope => labels[scope]).join('、')}未授权，可重新扫码申请。`,
      'error'
    )
  else notify(`${requested.map(scope => labels[scope]).join('、')}权限已生效。`)
}

// 完成评论授权后回到发起入口，直接打开连接页时只关闭弹窗。
function finishCommentsAuthorization(): void {
  if (commentsOutcome.value !== 'granted') return
  state.dialogOpen = false
  const previous = router.options.history.state.back
  if (
    typeof previous === 'string' &&
    previous.startsWith('/') &&
    router.resolve(previous).path !== route.path
  )
    router.back()
}

// 账号确认后继续原入口；评论授权保留结果，其余流程直接读取目录。
watch(loginProfile, profile => {
  if (!profile || !loginEnabled.value || loginStatus.value !== 'authorized')
    return
  if (state.scopeIntent === 'comments') syncCommentsAccount(profile)
  else if (importer.loading.value !== 'profile')
    void submitProfile(profile.userId)
})
watch(() => state.dialogPlatform, cancelProfileConnection)

// 处理头像菜单及账号功能的连接入口，按用途展示对应授权选项。
watch(
  () => [route.path, route.query.platform, route.query.account] as const,
  ([path, platform, account]) => {
    if (
      path === '/connect' &&
      platform === 'netease' &&
      account === 'collections'
    ) {
      openDirectoryConnection('collections')
      return
    }
    if (
      path === '/connect' &&
      platform === 'netease' &&
      account === 'comments'
    ) {
      openConnectionDialog('netease', 'login')
      state.scopeIntent = 'comments'
      return
    }
    if (
      path === '/connect' &&
      (platform === 'netease' || platform === 'kugou' || platform === 'kuwo')
    )
      openConnectionDialog(
        platform,
        platformAccountPlatforms.value.includes(platform)
          ? 'favorites'
          : platform === 'kuwo'
            ? 'profile'
            : 'login'
      )
  },
  { immediate: true }
)

// 账号能力撤回时关闭纯登录弹窗，其余弹窗继续提供公开方式。
watch(dialogAccountSupported, supported => {
  if (!supported && state.dialogMode === 'catalog') state.dialogOpen = false
})
// 收起不可用的酷狗账号目录，避免再次启用时自动打开旧弹窗。
watch(kugouAccountPlaylistsAvailable, available => {
  if (!available) state.accountPlaylistsOpen = false
})

// 重试扫码前清除旧的主页错误，不改变已保存账号。
function refreshLogin(): void {
  clearProfileError()
  login.refresh()
}

watch(
  () => state.dialogOpen,
  visible => {
    if (!visible) cancelProfileConnection()
  }
)
// 选择弹窗关闭时停止本次加载或导入，已经完整保存的歌单不回滚。
watch(
  () => state.selectionOpen,
  visible => {
    if (!visible) {
      cancelProfileConnection()
      if (importer.loading.value === 'selection') cancelImport()
    }
  }
)
// 取消账号关联后收起选择弹窗，不删除已经导入的歌单。
function unlinkProfile(): void {
  disconnect()
  state.selectionOpen = false
}
// 离开内容导入时关闭当前页面的账号与歌单弹层。
onDeactivated(() => {
  state.optionsOpen = false
  state.dialogOpen = false
  state.selectionOpen = false
  state.neteaseLibraryOpen = false
  state.neteaseCollectionsOpen = false
  state.accountPlaylistsOpen = false
})
</script>

<template>
  <div
    class="page-panel hidden"
    data-panel="connect"
  >
    <div class="pg-head">
      <h3>平台对接</h3>
    </div>
    <!-- 内容来源导航。 -->
    <PlayerTabs
      class="pg-tabs mt-[16px] inline-flex max-w-full flex-wrap gap-[4px] rounded-full p-[4px]"
      role="tablist"
      aria-label="内容导入分类"
      hook="data-src-tab"
      :options="[
        { label: '平台对接', value: 'connect' },
        { label: '本地曲目', value: 'upload' },
        { label: '下载管理', value: 'downloads' },
      ]"
    />

    <!-- 统计压成一行，给平台入口留出空间。 -->
    <dl
      class="platform-stats mt-4 mb-0 flex flex-wrap items-baseline gap-x-5 gap-y-2 border-y border-white/10 py-3 text-xs"
    >
      <div>
        <dt>已关联账号</dt>
        <dd>{{ accounts.size }} / {{ accountPlatforms.length }}</dd>
      </div>
      <div>
        <dt>已导入歌单</dt>
        <dd>{{ imported.length }}</dd>
      </div>
      <div>
        <dt>已导入歌曲</dt>
        <dd>{{ importedCount }}</dd>
      </div>
      <div v-if="latestSync !== '—'">
        <dt>最近同步</dt>
        <dd>{{ latestSync }}</dd>
      </div>
    </dl>

    <!-- 彩色平台卡统一为一个可点击入口。 -->
    <section
      class="platform-grid mt-4 grid gap-2.5"
      aria-label="音乐平台"
    >
      <article
        v-for="card in platformCards"
        :key="card.id"
        :data-plat-card="card.id"
        class="platform-card"
      >
        <span
          class="platform-halftone pop-halftone"
          aria-hidden="true"
        />
        <!-- 支持账号的平台打开同一个连接弹窗，公开入口沿用相同的卡片布局。 -->
        <BaseButton
          class="plat-btn platform-card-button"
          icon="chevron-right"
          :disabled="card.linked && !!loading"
          :aria-label="card.action"
          :aria-haspopup="card.opensDialog ? 'dialog' : undefined"
          :aria-controls="
            card.opensDialog ? 'platform-connection-dialog' : undefined
          "
          :aria-expanded="
            card.opensDialog
              ? state.dialogOpen && state.dialogPlatform === card.id
              : undefined
          "
          :data-platform-options="card.linked ? card.id : undefined"
          :data-platform-account="
            !card.linked && card.opensDialog ? card.id : undefined
          "
          :data-platform-search="!card.opensDialog ? card.id : undefined"
          @click="openPlatformCard(card.id)"
        >
          <!-- Logo 和账号状态沿用原有平台资源。 -->
          <span class="shrink-0"><PlatformIcon :platform="card.id" /></span>
          <span class="min-w-0 flex-1">
            <strong class="block truncate text-[13px] leading-5">{{
              platformNames[card.id]
            }}</strong>
            <span
              class="platform-caption mt-0.5 block truncate text-[11px] leading-4"
              :title="card.caption"
              >{{ card.caption }}</span
            >
          </span>
        </BaseButton>
      </article>
    </section>

    <!-- 账号歌单选择区：原生弹窗提供全选、多选、分页和统一导入。 -->
    <BaseDialog
      id="platform-playlist-selection"
      v-model="selectionOpen"
      labelled-by="playlist-selection-title"
      described-by="playlist-selection-help"
      class="playlist-dialog"
    >
      <header
        class="flex shrink-0 items-start justify-between gap-[14px] border-b border-white/10 px-[20px] py-[16px]"
      >
        <div class="min-w-0">
          <h2
            id="playlist-selection-title"
            class="m-0 text-[16px] font-bold"
          >
            选择要导入的歌单
          </h2>
          <p
            id="playlist-selection-help"
            class="mt-[5px] mb-0 text-[12px] leading-[1.5] text-white/55"
          >
            {{ activeProfile?.displayName || '公开歌单' }} ·
            可全选本页或勾选部分，已导入的歌单可更新。
          </p>
        </div>
        <!-- 歌单选择弹窗：关闭按钮保留已导入结果并取消未完成请求。 -->
        <BaseButton
          icon="x"
          class="grid size-[32px] flex-none place-items-center rounded-[10px] bg-white/5 text-white/70 hover:bg-white/10"
          aria-label="关闭歌单选择"
          @click="selectionOpen = false"
        />
      </header>
      <div
        class="flex shrink-0 flex-wrap items-center gap-[8px] border-b border-white/7 px-[20px] py-[10px]"
      >
        <!-- 歌单选择工具栏：统一字号的刷新、账号切换与取消关联入口。 -->
        <BaseButton
          class="imp-pick rounded-full px-[11px] py-[6px] text-[12px]"
          :disabled="!!loading"
          @click="changePage(1)"
          >刷新歌单</BaseButton
        >
        <BaseButton
          class="imp-pick rounded-full px-[11px] py-[6px] text-[12px]"
          :disabled="!!loading"
          @click="active && openConnectionDialog(active, undefined, true)"
          >更换账号</BaseButton
        >
        <BaseButton
          class="imp-pick rounded-full px-[11px] py-[6px] text-[12px]"
          :disabled="!!loading"
          @click="unlinkProfile"
          >取消关联</BaseButton
        >
        <span class="ml-auto text-[12px] text-white/60"
          >已选 {{ selected.length }} 份</span
        >
      </div>
      <section
        class="panel-scroll relative max-h-[430px] min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[16px] py-[12px]"
        tabindex="0"
        aria-label="可选择的公开歌单"
        :aria-busy="loading === 'profile'"
      >
        <!-- 歌单选择内容：加载居中，原有数据不使用固定演示列表替代。 -->
        <div
          v-if="loading === 'profile'"
          class="grid min-h-[180px] place-items-center"
          role="status"
        >
          <span
            class="size-5 animate-spin rounded-full border-2 border-white/20 border-t-white/80"
            aria-label="正在读取公开歌单"
          />
        </div>
        <template v-else>
          <EmptyState
            v-if="!page?.playlists.length"
            class="min-h-[180px]"
            icon="playlist"
            label="没有可展示的公开歌单，可尝试刷新"
          />
          <!-- 歌单选择列表：整行可点击，清晰区分已导入状态与选择状态。 -->
          <label
            v-for="item in page?.playlists"
            :key="item.id"
            class="playlist-pick mb-[7px] flex min-h-[62px] cursor-pointer items-center gap-[12px] rounded-[13px] border border-white/8 bg-white/3 px-[12px] py-[9px] transition-colors hover:bg-white/6"
            :class="{ 'playlist-picked': selected.includes(item.id) }"
          >
            <img
              decoding="async"
              :src="item.coverUrl || defaultCover"
              alt=""
              loading="lazy"
              class="size-[38px] flex-none rounded-[9px] object-cover"
            />
            <span class="min-w-0 flex-1"
              ><b
                class="block truncate text-[13px] leading-[1.5] font-semibold"
                >{{ item.title }}</b
              ><span class="mt-[2px] block text-[11px] text-white/50">{{
                item.trackCount === null ? '公开歌单' : item.trackCount + ' 首'
              }}</span></span
            >
            <span
              v-if="isImported(item.id)"
              class="flex-none text-[11px] text-white/45"
              >已导入 · 可更新</span
            >
            <input
              v-model="selected"
              type="checkbox"
              :value="item.id"
              :aria-label="
                (isImported(item.id) ? '选择更新 ' : '选择导入 ') + item.title
              "
              :disabled="!!loading"
              class="size-4 flex-none cursor-pointer accent-white"
            />
          </label>
        </template>
      </section>
      <footer class="panel-actions flex flex-wrap items-center gap-[8px]">
        <!-- 歌单选择底栏：全选保持跨页选择，用户显式确认后才导入。 -->
        <BaseButton
          class="imp-pick rounded-full px-[12px] py-[7px]"
          :disabled="!!loading || !page?.playlists.length"
          @click="togglePageSelection"
          >全选 / 取消本页</BaseButton
        >
        <BaseButton
          v-if="page && page.pageNum > 1"
          class="imp-pick rounded-full px-[10px] py-[7px]"
          :disabled="!!loading"
          @click="changePage(page.pageNum - 1)"
          >上一页</BaseButton
        >
        <BaseButton
          v-if="page?.hasMore"
          class="imp-pick rounded-full px-[10px] py-[7px]"
          :disabled="!!loading"
          @click="changePage(page!.pageNum + 1)"
          >下一页</BaseButton
        >
        <BaseButton
          v-if="loading === 'selection'"
          class="imp-pick rounded-full px-[12px] py-[7px]"
          @click="cancelImport"
          >停止</BaseButton
        >
        <BaseButton
          class="banner-play ml-auto inline-flex h-9 min-w-32 shrink-0 items-center justify-center gap-1.5 rounded-full px-3.5 font-extrabold whitespace-nowrap"
          :disabled="!selected.length || !!loading"
          :loading="loading === 'selection'"
          @click="importPlaylists('selection')"
          ><span>{{
            loading === 'selection' ? '正在导入…' : '导入 / 更新所选'
          }}</span></BaseButton
        >
        <span
          v-if="loading === 'selection'"
          class="w-full text-[11px] text-white/55"
          role="status"
          >已处理 {{ importDone }} / {{ importTotal }} 项 · 当前歌单
          {{ loaded }} 首</span
        >
      </footer>
    </BaseDialog>

    <!-- 分享导入区：接受整段分享内容或多行链接，不需要先关联账号。 -->
    <form
      class="share-form mt-[22px] grid min-w-0 gap-2"
      @submit.prevent="importPlaylists('link')"
    >
      <label
        for="public-playlist-link"
        class="text-[13px] leading-5 font-extrabold"
        >粘贴分享内容 · 无需登录</label
      >
      <div class="share-form-fields grid min-w-0 items-start gap-2.5">
        <textarea
          id="public-playlist-link"
          v-model="link"
          rows="3"
          maxlength="32768"
          class="share-import-input block min-h-20 w-full min-w-0 resize-y rounded-[11px] px-3 py-2.5 text-white"
          placeholder="直接粘贴 App 复制的分享文字，或多行歌单链接（每批最多 50 个）"
          aria-describedby="playlist-share-help"
          :disabled="!!loading"
        />
        <!-- 分享导入区：公共按钮启动批量导入，过程中防止重复提交。 -->
        <BaseButton
          type="submit"
          class="share-action share-import inline-flex min-h-[38px] max-w-full items-center justify-center gap-1.5 justify-self-end rounded-[11px] px-4 text-center font-bold"
          :disabled="!!loading || !link.trim()"
          :loading="loading === 'link'"
          >{{
            loading === 'link' ? '正在导入…' : '导入 / 更新歌单'
          }}</BaseButton
        >
      </div>
      <p
        id="playlist-share-help"
        class="m-0 text-xs leading-5 text-white/65"
      >
        支持网易云、酷狗和酷我的公开歌单链接，自动去重并更新已导入歌单。
      </p>
    </form>
    <!-- 批次操作区：公共按钮停止任务或仅重试未完成项，不重复展示错误通知。 -->
    <div
      class="mt-3 flex min-w-0 flex-wrap items-center gap-2.5"
      :aria-busy="loading === 'link' || loading === 'selection'"
    >
      <span
        v-if="loading === 'link' || loading === 'selection'"
        class="min-w-0 text-xs leading-5 text-white/65"
        role="status"
      >
        已处理 {{ importDone }} / {{ importTotal }} 项 · 当前歌单
        {{ loaded }} 首
      </span>
      <BaseButton
        v-if="loading === 'link' || loading === 'selection'"
        class="share-action imp-pick inline-flex min-h-[38px] max-w-full items-center justify-center rounded-full px-3 text-center font-semibold"
        @click="cancelImport"
        >停止导入</BaseButton
      >
      <BaseButton
        v-if="retryTasks.length && !loading"
        class="share-action imp-pick inline-flex min-h-[38px] max-w-full items-center justify-center rounded-full px-3 text-center font-semibold"
        @click="importPlaylists('retry')"
        >重试未完成项（{{ retryTasks.length }}）</BaseButton
      >
    </div>
    <KugouAccountPlaylists
      v-if="kugouAccountPlaylistsAvailable"
      v-model="state.accountPlaylistsOpen"
    />
    <NeteaseAccountPlaylists
      v-if="accountLibraryCapability && playbackAccount?.library"
      v-model="state.neteaseLibraryOpen"
      :capability="accountLibraryCapability"
    />
    <!-- 收藏目录只供已授权账号查看，退出时随原目录一并卸载。 -->
    <NeteaseAccountCollections
      v-if="accountCollectionsCapability && playbackAccount?.collections"
      v-model="state.neteaseCollectionsOpen"
      :capability="accountCollectionsCapability"
      @authorize="openDirectoryConnection('collections')"
    />
    <!-- 七个平台共用同一个弹窗，保留各平台实际支持的登录与授权选项。 -->
    <PlatformConnectionDialog
      v-model="dialogOpen"
      :platform="dialogPlatform"
      :busy="loading === 'profile'"
      :error="profileError"
      :initial-value="dialogInitialValue"
      :initial-mode="dialogMode"
      :expanded-scope="state.scopeIntent ?? undefined"
      :options-open="state.optionsOpen"
      :account-supported="dialogAccountSupported"
      :login-supported="loginSupported"
      :login-status="loginStatus"
      :login-qr-code-url="loginQrCodeUrl"
      :login-error="loginError"
      :login-profile="loginProfile"
      :login-scan-preview="loginScanPreview"
      :signed-in-account="signedInAccount"
      :granted-scopes="grantedScopes"
      :comments-outcome="commentsOutcome"
      :history-supported="historySupported"
      :history-opt-in="state.historyOptIn"
      @update:history-opt-in="state.historyOptIn = $event"
      :library-supported="librarySupported"
      :library-opt-in="state.libraryOptIn"
      @update:library-opt-in="state.libraryOptIn = $event"
      :collections-supported="collectionsSupported"
      :collections-opt-in="state.collectionsOptIn"
      @update:collections-opt-in="state.collectionsOptIn = $event"
      :comments-supported="commentsSupported"
      :comments-opt-in="state.commentsOptIn"
      @update:comments-opt-in="state.commentsOptIn = $event"
      @mode-change="dialogMode = $event"
      @profile="submitProfile"
      @switch-account="startNeteaseQr(true)"
      @update-authorization="startNeteaseQr()"
      @clear-error="clearProfileError"
      @refresh-login="refreshLogin"
      @finish-authorization="finishCommentsAuthorization"
    >
      <!-- 账号的次要入口收在共用弹窗内，已关联时可直接查看歌单。 -->
      <template
        v-if="hasAccountOptions"
        #actions
      >
        <BaseButton
          v-if="publicPlaylistPlatform"
          :class="optionsButtonClass"
          @click="openPublicPlaylists(publicPlaylistPlatform)"
          >查看歌单</BaseButton
        >
        <template v-if="dialogPlatform === 'netease'">
          <BaseButton
            v-if="accountLibraryCapability"
            :class="optionsButtonClass"
            @click="openNeteaseOptions('library')"
          >
            {{
              playbackAccount?.library
                ? '管理网易云账号歌单'
                : '授权网易云账号歌单'
            }}
          </BaseButton>
          <BaseButton
            v-if="accountCollectionsCapability"
            :class="optionsButtonClass"
            @click="openNeteaseOptions('collections')"
          >
            {{
              playbackAccount?.collections
                ? '查看网易云收藏与关注'
                : '授权网易云收藏与关注'
            }}
          </BaseButton>
        </template>
        <BaseButton
          v-if="dialogPlatform === 'kugou' && kugouAccountPlaylistsAvailable"
          :class="optionsButtonClass"
          @click="openKugouAccountPlaylists"
          >打开酷狗账号歌单</BaseButton
        >
      </template>
    </PlatformConnectionDialog>
  </div>
</template>

<style scoped>
/* 页头标题与首页版块标题同规格。 */
.pg-head h3 {
  font-size: 17px;
}
/* 平台卡随内容宽度换列，侧栏和小窗口下始终保留可点按的控件。 */
.platform-grid {
  grid-template-columns: repeat(
    auto-fit,
    minmax(min(100%, max(198px, calc((100% - 30px) / 4))), 1fr)
  );
}
.platform-stats div {
  display: flex;
  align-items: baseline;
  gap: 6px;
}
.platform-stats dt {
  color: rgb(255 255 255 / 65%);
}
.platform-stats dd {
  margin: 0;
  font-weight: 750;
}
.platform-card {
  position: relative;
  min-width: 0;
  isolation: isolate;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 14px;
  background:
    linear-gradient(110deg, rgb(13 10 27 / 25%), transparent 80%),
    var(--platform-color);
}
:global(.liquid-win) .platform-card {
  border-color: rgb(255 255 255 / 37%);
  background:
    linear-gradient(
      150deg,
      rgb(15 11 27 / 21%),
      rgb(255 255 255 / 10%) 55%,
      rgb(16 14 32 / 8%)
    ),
    color-mix(in srgb, var(--platform-color) 91%, transparent);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 24%);
}
[data-plat-card='netease'] {
  --platform-color: var(--pop-pink);
}
[data-plat-card='kugou'] {
  --platform-color: var(--pop-blue);
}
[data-plat-card='kuwo'] {
  --platform-color: var(--pop-violet);
}
[data-plat-card='qq'] {
  --platform-color: #167f5a;
}
[data-plat-card='bilibili'] {
  --platform-color: #b2336b;
}
[data-plat-card='migu'] {
  --platform-color: #a82d84;
}
[data-plat-card='soda'] {
  --platform-color: #434d82;
}
.platform-halftone {
  position: absolute;
  z-index: -1;
  inset: 0 0 0 32%;
  border-radius: 0 13px 13px 0;
  --pop-halftone-size: 13px;
  --pop-halftone-color: rgb(255 255 255 / 16%);
}
.platform-card :deep(.plat-logo) {
  display: block;
  width: 34px;
  height: 34px;
}
.platform-caption {
  color: rgb(255 255 255 / 88%);
  font-weight: 500;
}
.platform-card .platform-card-button {
  display: flex;
  width: 100%;
  min-width: 0;
  min-height: 68px;
  align-items: center;
  gap: 10px;
  padding: 9px 11px;
  border: 0;
  border-radius: 13px;
  background: transparent;
  color: #fff;
  text-align: left;
  text-shadow: 0 1px 2px rgb(10 8 19 / 40%);
}
.platform-card-button :deep(> svg) {
  order: 1;
  opacity: 0.85;
}
.platform-card .platform-card-button:hover:not(:disabled) {
  background: rgb(255 255 255 / 12%);
}
.platform-card .platform-card-button:active:not(:disabled) {
  background: rgb(0 0 0 / 12%);
}
.platform-card .platform-card-button:disabled {
  opacity: 0.6;
}
.platform-card-button:focus-visible,
.share-action:focus-visible,
.share-import-input:focus-visible {
  outline: 2px solid rgb(255 255 255 / 86%);
  outline-offset: 2px;
}
/* 分享导入跟随主区的实际宽度，窄窗优先留足输入空间。 */
.share-form {
  container: share-import / inline-size;
}
@container share-import (min-width: 27rem) {
  .share-form-fields {
    grid-template-columns: minmax(0, 1fr) auto;
  }
}
.share-import-input,
.share-action {
  font-size: 13px;
  line-height: 20px;
}
.share-import-input {
  background: rgb(255 255 255 / 7%);
  border: 1px solid rgb(255 255 255 / 18%);
  color-scheme: dark;
  overflow-wrap: anywhere;
}
:global(.liquid-win) .share-import-input {
  background: linear-gradient(
    160deg,
    rgb(255 255 255 / 13%),
    rgb(255 255 255 / 5%)
  );
  border-color: rgb(255 255 255 / 30%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 13%);
}
.share-import-input::placeholder {
  color: rgb(255 255 255 / 55%);
}
.share-import-input:disabled {
  opacity: 0.65;
}
.share-action.imp-pick:hover {
  border-color: rgb(255 255 255 / 56%);
}
.share-import {
  border: 1px solid rgb(255 255 255 / 68%);
  background: #f6f6f8;
  color: #171719;
}
:global(.liquid-win) .share-import:not(:disabled) {
  background: linear-gradient(165deg, #fff, #d9d9e3);
  box-shadow: inset 0 1px 0 #fff;
}
.share-import:not(:disabled):hover {
  filter: brightness(0.93);
}
.share-import:disabled {
  border-color: rgb(255 255 255 / 13%);
  background: rgb(255 255 255 / 5%);
  color: rgb(255 255 255 / 55%);
}
@media (prefers-reduced-motion: no-preference) {
  :global(body:not(.calm)) .platform-card-button {
    transition: background-color 140ms ease;
  }
}
.playlist-dialog {
  width: min(640px, calc(100vw - 32px));
  max-width: 640px;
  overflow: hidden;
  font-family: var(--font-sans);
  color-scheme: dark;
}
.playlist-dialog[open] {
  display: flex;
  flex-direction: column;
}
.playlist-dialog :deep(button) {
  font-family: inherit;
  font-size: 12px;
  line-height: 1.4;
}
.playlist-dialog :deep(:focus-visible:not(.panel-scroll)) {
  outline: 2px solid rgb(255 255 255 / 0.75);
  outline-offset: 3px;
}
.playlist-pick.playlist-picked {
  border-color: rgb(255 255 255 / 0.3);
  background: rgb(255 255 255 / 0.075);
}
</style>
