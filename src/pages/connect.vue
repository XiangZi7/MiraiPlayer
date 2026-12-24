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
import { Icon } from '@iconify/vue/offline'
import type { MusicPlatform } from '@/api'
import type { QrLoginScopes } from '@/api/auth'
import { useRoute, useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { uiIcons } from '@/components/ui/icon-data'
import ContentImportHeader from '@/components/player/ContentImportHeader.vue'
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
  loadCatalogCapabilities,
  neteaseCommentActions,
  platformAccountPlatforms,
  recentHistoryPlatforms,
  refreshPlatformAccountPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { isLinkedMusicPlatform } from '@/constants/music'
import { defaultCover, platformNames } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import {
  catalogAccountPlatforms,
  type CatalogAccountPlatform,
} from '@/services/player/catalog-account-session'
import { tuneWeaveAccounts } from '@/services/player/tuneweave-session'
import { notify } from '@/services/notification'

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
const importer = usePlatformImport()
const { accounts, accountPlatforms } = useContentImportAccounts(
  importer.linkedProfiles
)
type ConnectionMode = 'profile' | 'login' | 'favorites' | 'catalog'
const neteaseQrFeatures = [
  'recentHistory',
  'accountLibrary',
  'accountCollections',
  'commentActions',
] as const
const {
  active,
  page,
  linkedPageProfile,
  kugouExpired,
  kugouExpirySummary,
  closeKugouSelection,
  selected,
  link,
  loading,
  loaded,
  importTotal,
  importDone,
  retryableTasks: retryTasks,
  togglePageSelection,
  cancelImport,
  profileError,
  imported,
  importedCount,
  latestSync,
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
  // 账号歌单只在独立选择弹窗展示，不占据平台页主体。
  selectionOpen: false,
  // 本账号授权下的网易云歌单管理弹窗。
  neteaseLibraryOpen: false,
  // 当前已授权账号的收藏目录是否打开。
  neteaseCollectionsOpen: false,
  // 发起授权的账号目录，扫码成功后返回所选入口。
  directoryIntent: null as 'library' | 'collections' | null,
  // 专属入口需要生成新二维码，并保留发起授权的目录用途。
  scopeIntent: null as 'library' | 'collections' | null,
  // 原生酷狗账号目录按已登录版型独立打开。
  accountPlaylistsOpen: false,
  // 公开歌单分享表单只在用户打开入口后展示。
  shareImportOpen: false,
})
const {
  dialogOpen,
  dialogPlatform,
  dialogMode,
  selectionOpen,
  shareImportOpen,
} = toRefs(state)
// 同一批次只含一种来源，重试入口跟随该来源。
const linkRetryCount = computed(() =>
  retryTasks.value[0]?.kind === 'link' ? retryTasks.value.length : 0
)
const selectionRetryCount = computed(() =>
  retryTasks.value[0]?.kind === 'selection' ? retryTasks.value.length : 0
)
// 勾选单张歌单时保留其他页的选择，批量写入期间锁定本次导入范围。
function setPlaylistSelected(id: string, checked: boolean): void {
  if (loading.value || selected.value.includes(id) === checked) return
  if (checked) selected.value.push(id)
  else selected.value = selected.value.filter(value => value !== id)
}
useCatalogCapabilities('platforms', 'trackCatalog', ...neteaseQrFeatures)
// 扫码一次申请网关已公布的权限，旧网关只申请其实际支持的功能。
const requestedScopes = computed<QrLoginScopes>(() => {
  if (state.dialogPlatform !== 'netease') return {}
  return {
    history: recentHistoryPlatforms.value.includes('netease'),
    library: !!accountLibraryCapability.value,
    collections: !!accountCollectionsCapability.value,
    comments: !!neteaseCommentActions.value,
  }
})
// 可用的权限状态只来自本机已验证的账号授权。
const grantedScopes = computed<QrLoginScopes>(() => {
  const account =
    state.dialogPlatform === 'netease' ? playbackAccount.value : null
  return {
    history: account?.history === true,
    library: account?.library === true,
    collections: account?.collections === true,
    comments: account?.comments === true,
  }
})
// 新授权或退出时收起旧目录，重新打开时读取当前身份的数据。
watch(
  playbackRevision,
  () => {
    state.neteaseLibraryOpen = false
    state.neteaseCollectionsOpen = false
  },
  { flush: 'sync' }
)
// 登录页签一打开就启动扫码，不再区分是否已有登录会话。
const loginEnabled = computed(
  () => state.dialogOpen && state.dialogMode === 'login'
)

// 等待能力探测后再申请首个二维码，避免首次打开时生成缺少权限的二维码。
async function loadNeteaseScopes(): Promise<QrLoginScopes> {
  await loadCatalogCapabilities(...neteaseQrFeatures)
  return requestedScopes.value
}

const login = usePlatformQrLogin(
  dialogPlatform,
  loginEnabled,
  loadNeteaseScopes
)
const {
  status: loginStatus,
  qrCodeUrl: loginQrCodeUrl,
  error: loginError,
  profile: loginProfile,
  scanPreview: loginScanPreview,
  pollFailures: loginPollFailures,
  supported: loginSupported,
} = login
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
// 导入时显示当前主页的昵称，缺少昵称时用来源 UID 区分不同用户。
const playlistSourceName = computed(() => {
  if (!page.value) return '公开歌单'
  return (
    linkedPageProfile.value?.displayName ||
    page.value.displayName ||
    `UID ${page.value.userId}`
  )
})
const dialogInitialValue = computed(() => {
  const platform = state.dialogPlatform
  return platform === 'netease' || platform === 'kuwo'
    ? importer.linkedProfiles.value[platform]?.userId || ''
    : ''
})

// 按所选入口打开收藏授权、扫码或主页关联；切换到收藏时停止公开资料扫码。
function openConnectionDialog(
  platform: MusicPlatform,
  mode: ConnectionMode = platform === 'kuwo' ? 'profile' : 'login'
): void {
  state.selectionOpen = false
  state.accountPlaylistsOpen = false
  state.neteaseLibraryOpen = false
  state.neteaseCollectionsOpen = false
  state.directoryIntent = null
  state.scopeIntent = null
  state.dialogMode = mode
  state.dialogPlatform = platform
  clearProfileError()
  state.dialogOpen = true
}

// 从账号目录直接启动一次扫码授权，成功后返回该目录。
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
}

// 账号核验后进入对应的歌单选择窗口，独立授权则打开指定目录。
async function submitProfile(input: string): Promise<void> {
  const platform = state.dialogPlatform
  if (!platform || !isLinkedMusicPlatform(platform) || !state.dialogOpen) return
  const verifiedProfile =
    login.status.value === 'authorized' && login.profile.value?.userId === input
      ? login.profile.value
      : null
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
      notify(
        '本次未取得所选目录的权限，请重新扫码并在网易云 App 内确认。',
        'error'
      )
      refreshLogin()
    }
    return
  }
  const connected = verifiedProfile
    ? await importer.connectQrProfile(
        platform,
        verifiedProfile,
        login.takeKugouSession
      )
    : await connectProfile(platform, input)
  if (!connected || !state.dialogOpen || state.dialogPlatform !== platform)
    return
  if (platform === 'netease' && verifiedProfile) reportScopeResult()
  state.dialogOpen = false
  await nextTick()
  if (!state.dialogOpen && state.dialogPlatform === platform)
    state.selectionOpen = !!page.value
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

// 账号确认后继续原入口，直接读取目录或关联公开资料。
watch(loginProfile, profile => {
  if (!profile || !loginEnabled.value || loginStatus.value !== 'authorized')
    return
  if (importer.loading.value !== 'profile') void submitProfile(profile.userId)
})
watch(() => state.dialogPlatform, cancelProfileConnection)

// 处理头像菜单及账号功能的连接入口，保留授权成功后的去向。
watch(
  () => [route.path, route.query.platform, route.query.account] as const,
  ([path, platform, account]) => {
    if (path !== '/connect') return
    if (platform === 'netease' && account === 'collections') {
      openDirectoryConnection('collections')
      return
    }
    const catalog = catalogAccountPlatforms.find(item => item === platform)
    if (catalog && account && platformAccountPlatforms.value.includes(catalog))
      openConnectionDialog(catalog, 'catalog')
    else if (
      platform === 'netease' ||
      platform === 'kugou' ||
      platform === 'kuwo'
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

// 重试酷狗扫码时一并更新桌面账号入口，不改变已保存账号。
function refreshLogin(): void {
  if (state.dialogPlatform === 'kugou') {
    if (
      !loginEnabled.value ||
      !['error', 'expired'].includes(loginStatus.value)
    )
      return
    void refreshPlatformAccountPlatforms()
  }
  clearProfileError()
  login.refresh()
}

watch(
  () => state.dialogOpen,
  visible => {
    if (!visible) cancelProfileConnection()
  }
)
// 关闭选择弹窗释放临时扫码权限，已完成的导入保留，公开歌单仍可继续重试。
watch(
  () => state.selectionOpen,
  visible => {
    if (!visible) {
      if (active.value === 'kugou') closeKugouSelection()
      cancelProfileConnection()
      if (importer.loading.value === 'selection') cancelImport()
    }
  }
)

// 关闭分享弹窗只停止未完成的链接任务，保留草稿、已保存歌单和重试队列。
watch(shareImportOpen, visible => {
  if (!visible && loading.value === 'link') cancelImport()
})
// 取消账号关联后收起选择弹窗，不删除已经导入的歌单。
function unlinkProfile(): void {
  disconnect()
  state.selectionOpen = false
}
// 离开内容导入时关闭当前页面的账号与歌单弹层。
onDeactivated(() => {
  state.dialogOpen = false
  state.selectionOpen = false
  state.neteaseLibraryOpen = false
  state.neteaseCollectionsOpen = false
  state.accountPlaylistsOpen = false
  state.shareImportOpen = false
})
</script>

<template>
  <div
    class="page-panel hidden"
    data-panel="connect"
  >
    <ContentImportHeader title="平台对接" />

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
      aria-label="音乐平台与分享导入"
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
      <!-- 分享导入作为同组入口，表单在独立玻璃弹窗内展开。 -->
      <article class="platform-card share-entry">
        <BaseButton
          class="plat-btn platform-card-button"
          icon="chevron-right"
          aria-haspopup="dialog"
          aria-controls="public-playlist-import"
          :aria-expanded="shareImportOpen"
          data-share-import-trigger
          @click="shareImportOpen = true"
        >
          <span
            class="share-entry-icon grid size-[34px] shrink-0 place-items-center rounded-[10px]"
          >
            <Icon
              :icon="uiIcons.link"
              class="size-[17px]"
              aria-hidden="true"
            />
          </span>
          <span class="min-w-0 flex-1">
            <strong class="block text-[13px] leading-5">从链接导入</strong>
            <span class="mt-0.5 block text-[11px] leading-4 text-white/65">
              {{
                linkRetryCount
                  ? `${linkRetryCount} 项未完成 · 可重试`
                  : '公开歌单 · 无需登录'
              }}
            </span>
          </span>
        </BaseButton>
      </article>
    </section>

    <!-- 账号批次在关闭选择窗口后仍可从平台对接页恢复。 -->
    <Transition name="share-batch">
      <div
        v-if="
          !selectionOpen &&
          (loading === 'selection' || (!loading && selectionRetryCount))
        "
        class="mt-3 flex flex-wrap items-center gap-2.5 text-xs text-white/70"
      >
        <span
          v-if="loading === 'selection'"
          role="status"
          >已处理 {{ importDone }} / {{ importTotal }} 项 · 当前歌单
          {{ loaded }} 首</span
        >
        <BaseButton
          v-if="loading === 'selection'"
          class="imp-pick share-action"
          @click="cancelImport"
          >停止导入</BaseButton
        >
        <BaseButton
          v-else
          class="imp-pick share-action"
          @click="importPlaylists('retry')"
          >重试账号歌单（{{ selectionRetryCount }}）</BaseButton
        >
      </div>
    </Transition>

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
            class="mt-[5px] mb-0 text-[12px] leading-[1.5] wrap-anywhere text-white/55"
          >
            <template v-if="kugouExpired"
              >酷狗音乐 · 扫码授权已过期 {{ kugouExpirySummary }}</template
            >
            <template v-else>
              {{ playlistSourceName }} ·
              <template v-if="page?.platform === 'kugou'"
                >共
                {{ page.total }} 份，可跨页勾选，未选歌单保持不变。</template
              >
              <template v-else
                >可全选本页或勾选部分，已导入的歌单可更新。</template
              >
            </template>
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
        <!-- 歌单选择工具栏：刷新当前来源，跨页保留选择。 -->
        <BaseButton
          v-if="active !== 'kugou'"
          class="imp-pick rounded-full px-[11px] py-[6px] text-[12px]"
          :disabled="!!loading"
          @click="changePage(1)"
          >刷新歌单</BaseButton
        >
        <!-- 酷狗仅在本次扫码内可选，重新扫码可切换账号或恢复过期授权。 -->
        <BaseButton
          class="imp-pick rounded-full px-[11px] py-[6px] text-[12px]"
          :disabled="!!loading"
          @click="
            active &&
            openConnectionDialog(
              active,
              active === 'kugou' ? 'login' : 'profile'
            )
          "
          >{{ active === 'kugou' ? '重新扫码' : '更换主页' }}</BaseButton
        >
        <!-- 临时浏览他人歌单时隐藏本机账号的解绑操作。 -->
        <BaseButton
          v-if="linkedPageProfile"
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
        :key="page?.pageNum"
        class="playlist-page panel-scroll relative max-h-[430px] min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-[16px] py-[12px]"
        tabindex="0"
        :aria-label="
          active === 'kugou' ? '可选择的酷狗歌单' : '可选择的公开歌单'
        "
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
          <div
            v-if="!page?.playlists.length"
            class="flex min-h-[180px] flex-col items-center justify-center gap-3 text-[13px]/5 text-white/70"
            role="status"
          >
            <EmptyState
              class="h-auto"
              icon="playlist"
              aria-hidden="true"
            />
            <span>{{
              kugouExpired
                ? '请重新扫码后选择歌单'
                : active === 'kugou'
                  ? '没有可选择的酷狗歌单'
                  : '没有可展示的公开歌单，可尝试刷新'
            }}</span>
          </div>
          <!-- 歌单选择列表：整行可点击，清晰区分已导入状态与选择状态。 -->
          <label
            v-for="item in page?.playlists"
            :key="item.id"
            class="playlist-pick mb-[7px] flex min-h-[62px] cursor-pointer items-center gap-[12px] rounded-[13px] border border-white/8 bg-white/3 px-[12px] py-[9px] last:mb-0 hover:bg-white/6"
            :class="{ 'playlist-picked': selected.includes(item.id) }"
          >
            <img
              decoding="async"
              :src="item.coverUrl || defaultCover"
              referrerpolicy="no-referrer"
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
            <BaseCheckbox
              :model-value="selected.includes(item.id)"
              :value="item.id"
              :aria-label="
                (isImported(item.id) ? '选择更新 ' : '选择导入 ') + item.title
              "
              :disabled="!!loading"
              @update:model-value="setPlaylistSelected(item.id, $event)"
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
          v-else-if="selectionRetryCount && !loading"
          class="imp-pick rounded-full px-[12px] py-[7px]"
          @click="importPlaylists('retry')"
          >重试未完成项（{{ selectionRetryCount }}）</BaseButton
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
          >已处理 {{ importDone }} / {{ importTotal }} 项<template
            v-if="active !== 'kugou'"
          >
            · 当前歌单 {{ loaded }} 首</template
          ></span
        >
      </footer>
    </BaseDialog>

    <!-- 多行分享内容、批次进度和操作都在同一弹窗。 -->
    <BaseDialog
      id="public-playlist-import"
      v-model="shareImportOpen"
      labelled-by="public-playlist-import-title"
      class="share-import-dialog"
    >
      <form
        class="share-import-form flex min-h-0 flex-col"
        @submit.prevent="importPlaylists('link')"
      >
        <header
          class="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-5"
        >
          <h2
            id="public-playlist-import-title"
            class="text-base font-bold"
          >
            导入公开歌单
          </h2>
          <BaseButton
            icon="x"
            class="share-action grid size-9 shrink-0 place-items-center rounded-[10px] bg-white/5 text-white/80 hover:bg-white/10"
            aria-label="关闭分享导入"
            @click="shareImportOpen = false"
          />
        </header>
        <!-- 内容区负责滚动，底栏操作保持可达。 -->
        <div
          class="panel-scroll min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5"
        >
          <div class="grid min-w-0 gap-2">
            <label
              for="public-playlist-link"
              class="text-[13px] leading-5 font-semibold"
              >分享文字或歌单链接</label
            >
            <textarea
              id="public-playlist-link"
              v-model="link"
              rows="4"
              maxlength="32768"
              autofocus
              class="share-import-input block min-h-24 w-full min-w-0 resize-y rounded-[11px] px-3 py-2.5 text-white"
              placeholder="粘贴从音乐 App 复制的分享内容"
              aria-describedby="playlist-share-help"
              :readonly="!!loading"
            />
            <p
              id="playlist-share-help"
              class="text-xs leading-5 text-white/65"
            >
              支持网易云音乐、酷狗音乐和酷我音乐。每批最多 50
              个链接，已导入的歌单会更新。
            </p>
          </div>
        </div>
        <footer class="panel-actions flex flex-wrap items-center gap-2">
          <span
            v-if="loading === 'link'"
            class="w-full min-w-0 text-xs leading-5 text-white/70"
            role="status"
          >
            已处理 {{ importDone }} / {{ importTotal }} 项 · 当前歌单
            {{ loaded }} 首
          </span>
          <BaseButton
            v-if="loading === 'link'"
            class="share-action imp-pick"
            @click="cancelImport"
            >停止导入</BaseButton
          >
          <BaseButton
            v-else-if="linkRetryCount && !loading"
            class="share-action imp-pick"
            @click="importPlaylists('retry')"
          >
            重试未完成项（{{ linkRetryCount }}）
          </BaseButton>
          <BaseButton
            type="submit"
            class="share-action share-import ml-auto"
            :disabled="!!loading || !link.trim()"
            :loading="loading === 'link'"
            >{{
              loading === 'link' ? '正在导入…' : '导入 / 更新歌单'
            }}</BaseButton
          >
        </footer>
      </form>
    </BaseDialog>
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
    <!-- 平台连接弹窗：展示当前平台的登录方式，登录页签直接扫码。 -->
    <PlatformConnectionDialog
      v-model="dialogOpen"
      :platform="dialogPlatform"
      :busy="loading === 'profile'"
      :error="profileError"
      :initial-value="dialogInitialValue"
      :initial-mode="dialogMode"
      :account-supported="dialogAccountSupported"
      :login-supported="loginSupported"
      :login-status="loginStatus"
      :login-qr-code-url="loginQrCodeUrl"
      :login-error="loginError"
      :login-profile="loginProfile"
      :login-scan-preview="loginScanPreview"
      :login-reconnecting="loginPollFailures > 0"
      @mode-change="dialogMode = $event"
      @retry="refreshLogin"
      @profile="submitProfile"
      @clear-error="clearProfileError"
    />
  </div>
</template>

<style scoped>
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
.liquid-win .platform-card {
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
.platform-card.share-entry {
  border-color: rgb(178 189 235 / 24%);
  background:
    linear-gradient(115deg, rgb(129 146 211 / 12%), transparent 72%),
    rgb(255 255 255 / 3%);
}
.liquid-win .platform-card.share-entry {
  border-color: rgb(197 209 255 / 34%);
  background: linear-gradient(
    150deg,
    rgb(149 168 231 / 20%),
    rgb(255 255 255 / 5%) 82%
  );
  box-shadow: inset 0 1px 0 rgb(226 233 255 / 21%);
}
.share-entry-icon {
  border: 1px solid rgb(176 194 255 / 22%);
  background: rgb(143 160 223 / 14%);
  color: #d1dcff;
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
/* 弹窗和输入区取所属窗口材质，只有内容区滚动。 */
.share-import-dialog {
  width: min(540px, calc(100% - 32px));
  max-width: 540px;
}
.share-import-dialog,
.playlist-dialog {
  overflow: hidden;
  background: rgb(24 26 36 / 90%);
  backdrop-filter: blur(20px);
}
.liquid-win .share-import-dialog,
.liquid-win .playlist-dialog {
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
.share-import-form {
  max-height: calc(100dvh - 34px);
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
.liquid-win .share-import-input {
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
.share-import-input:read-only {
  opacity: 0.65;
}
.share-action.imp-pick,
.share-import {
  display: inline-flex;
  min-height: 38px;
  max-width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 6px 13px;
  border-radius: 10px;
  text-align: center;
  font-weight: 650;
}
.share-action.imp-pick:hover {
  border-color: rgb(255 255 255 / 56%);
}
.share-import {
  border: 1px solid rgb(255 255 255 / 68%);
  background: #f6f6f8;
  color: #171719;
}
.liquid-win .share-import:not(:disabled) {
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
  body:not(.calm) .playlist-page {
    animation: playlist-page-in 180ms ease-out;
  }
  body:not(.calm) .playlist-pick {
    transition:
      border-color 150ms ease,
      background-color 150ms ease;
  }
  body:not(.calm) .platform-card-button {
    transition: background-color 140ms ease;
  }
  body:not(.calm) .share-batch-enter-active,
  body:not(.calm) .share-batch-leave-active {
    transition:
      opacity 160ms ease,
      transform 180ms ease;
  }
  .share-batch-enter-from,
  .share-batch-leave-to {
    opacity: 0;
    transform: translateY(-3px);
  }
}
@keyframes playlist-page-in {
  from {
    opacity: 0;
    transform: translateY(3px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
.playlist-dialog {
  width: min(640px, calc(100vw - 32px));
  max-width: 640px;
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
  line-height: 18px;
}
.playlist-dialog :deep(button:disabled:not([aria-busy='true'])) {
  cursor: default;
  opacity: 0.48;
}
.playlist-dialog .playlist-pick:has(input:disabled) {
  cursor: default;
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
