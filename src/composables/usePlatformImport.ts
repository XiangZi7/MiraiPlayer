import { computed, onBeforeUnmount, onDeactivated, reactive, toRefs } from 'vue'
import { useRouter } from 'vue-router'
import {
  getPublicUserPlaylists,
  type LinkedMusicPlatform,
  type PublicProfilePlatform,
  type PublicUserPlaylists,
} from '@/api'
import { notify } from '@/services/notification'
import type { KugouQrSync, QrLoginProfile } from '@/api/auth'
import { publicAvatar } from '@/services/public-avatar'
import {
  fetchLinkedPlaylist,
  fetchPublicPlaylist,
} from '@/services/player/catalog'
import { canLinkNeteaseProfile } from '@/services/player/playback-session'
import { tuneWeaveAccounts } from '@/services/player/tuneweave-session'
import { usePlayerStore } from '@/stores/player'

// 从指定平台的公开主页分享文本或用户直接提供的 UID 中提取数字标识。
function readUid(input: string, platform: PublicProfilePlatform): string {
  const value = input.trim()
  let uid = value
  if (!/^[1-9]\d{0,19}$/.test(uid)) {
    const link =
      value.match(/https?:\/\/[^\s<>「」【】]+/i)?.[0] || `https://${value}`
    try {
      const url = new URL(link.replace(/[，。；、！？!?,;)\]）】]+$/, ''))
      if (
        !['http:', 'https:'].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.port
      )
        return ''
      const path = url.hash.startsWith('#/')
        ? new URL(url.hash.slice(1), url.origin)
        : url
      const hosts =
        platform === 'netease'
          ? ['music.163.com', 'y.music.163.com', 'm.music.163.com']
          : ['kuwo.cn', 'www.kuwo.cn', 'm.kuwo.cn']
      const userPath = path.pathname.match(
        /^\/(?:m\/|newh5\/|h5app\/)?(?:user\/home|user|user_detail|profile)(?:\/([1-9]\d{0,19}))?\/?$/
      )
      if (
        path.origin !== url.origin ||
        !hosts.includes(url.hostname) ||
        !userPath
      )
        return ''
      uid =
        userPath[1] ||
        path.searchParams.get('uid') ||
        path.searchParams.get('id') ||
        ''
    } catch {
      return ''
    }
  }
  return /^[1-9]\d{0,19}$/.test(uid) ? uid : ''
}

type ImportTask =
  | { kind: 'link'; text: string; position: number }
  | {
      kind: 'selection'
      platform: LinkedMusicPlatform
      id: string
      title?: string
      userId?: string
    }

// 提取批量分享文本中的链接并去重；无协议的单行地址仍兼容原入口。
export function readPlaylistLinks(text: string): string[] {
  if (text.length > 32768) throw new Error('分享内容过长，请分批导入。')
  const links = text.match(/https?:\/\/[^\s<>"'\u3000-\u303f\uff00-\uff65]+/gi)
  const values = links || text.split(/\r?\n/)
  const result = [
    ...new Set(
      values
        .map(value => value.trim().replace(/[!?,;)\]}]+$/, ''))
        .filter(Boolean)
    ),
  ]
  if (result.length > 50)
    throw new Error('每批最多导入 50 个链接，请分批操作。')
  if (result.some(value => value.length > 2048))
    throw new Error('单个分享链接过长。')
  return result
}

// 维护公开资料关联、歌单选择和手动分享链接导入的状态。
export function usePlatformImport() {
  const player = usePlayerStore()
  const router = useRouter()
  // 响应式状态
  const state = reactive({
    // 当前展示歌单的平台。
    active: null as LinkedMusicPlatform | null,
    // 当前浏览的公开主页，可能来自其他用户，独立于登录账号。
    page: null as PublicUserPlaylists | null,
    // 已勾选的歌单 ID，跨分页保留选择。
    selected: [] as string[],
    // 独立的公开歌单分享链接。
    link: '',
    // 当前正在执行的读取或导入操作。
    loading: null as 'profile' | 'link' | 'selection' | null,
    // 导入过程已经读取的曲目数量。
    loaded: 0,
    // 连接弹窗中的校验或接口错误。
    profileError: '',
    // 本次批次的任务总数。
    importTotal: 0,
    // 本次批次已处理的任务数量，包含失败项。
    importDone: 0,
    // 失败或取消后尚未完成的任务，重试时仅处理这些项。
    retryTasks: [] as ImportTask[],
  })
  let pending: AbortController | undefined
  let linkKeys: string[] = []
  let linkInput = ''
  const importedCount = computed(() =>
    player.state.imported.reduce((sum, item) => sum + item.count, 0)
  )
  const latestSync = computed(() => {
    const latest = Math.max(
      0,
      ...Object.values(player.state.linkedProfiles).map(
        item => item?.syncedAt || 0
      )
    )
    return latest
      ? new Date(latest).toLocaleString('zh-CN', {
          month: 'numeric',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—'
  })

  // 判断当前平台的歌单是否已保存，界面仍允许勾选以完整更新。
  function isImported(id: string): boolean {
    return player.state.imported.some(
      item => item.id === `${state.active}:${id}`
    )
  }

  // 手动输入主页只允许首次关联或更新本人资料，其他 UID 仅供本次选歌。
  function canLinkProfile(
    platform: PublicProfilePlatform,
    uid: string
  ): boolean {
    const saved = player.state.linkedProfiles[platform]
    if (saved && saved.userId !== uid) return false
    if (platform === 'netease') return canLinkNeteaseProfile(uid)
    return !tuneWeaveAccounts.kuwo || tuneWeaveAccounts.kuwo.userId === uid
  }

  // 只有正在查看已关联的主页时，选择弹窗才能提供解除关联操作。
  const linkedPageProfile = computed(() => {
    const page = state.page
    if (!page || !canLinkProfile(page.platform, page.userId)) return
    return player.state.linkedProfiles[page.platform]
  })

  // 读取公开歌单，分页只更新浏览内容。仅扫码确认的身份可替换已有公开关联。
  async function loadProfile(
    platform: PublicProfilePlatform,
    uid: string,
    pageNum: number,
    mode: 'connect' | 'browse',
    verified?: QrLoginProfile
  ): Promise<boolean> {
    if (state.loading) return false
    const linkRequested = mode === 'connect' && canLinkProfile(platform, uid)
    const request = new AbortController()
    pending = request
    state.loading = 'profile'
    state.profileError = ''
    try {
      const result = await getPublicUserPlaylists(
        platform,
        uid,
        pageNum,
        20,
        request.signal
      )
      if (request.signal.aborted || pending !== request) return false
      if (
        result.platform !== platform ||
        result.userId !== uid ||
        !Array.isArray(result.playlists)
      )
        throw new Error('平台返回的资料不匹配，请重试。')
      // 请求期间可能恢复登录或退出，临时浏览的主页不能因身份变化被写入。
      if (verified || (linkRequested && canLinkProfile(platform, uid))) {
        const saved = player.state.linkedProfiles[platform]
        player.setLinkedProfile(platform, {
          userId: result.userId,
          displayName: verified?.displayName || result.displayName,
          avatarUrl:
            publicAvatar(verified?.avatarUrl) ??
            publicAvatar(result.avatarUrl) ??
            (saved?.userId === uid ? publicAvatar(saved.avatarUrl) : null),
          syncedAt: Date.now(),
        })
      }
      try {
        player.syncPublicPlaylistPage(result)
      } catch {
        notify('公开歌单已读取，本地排序保存失败，请刷新重试。', 'error')
      }
      state.active = platform
      state.page = result
      if (mode === 'connect') state.selected = []
      return true
    } catch (error) {
      if (!request.signal.aborted && pending === request) {
        state.profileError =
          error instanceof Error ? error.message : '读取公开歌单失败。'
        if (mode === 'browse') notify(state.profileError, 'error')
      }
      return false
    } finally {
      if (pending === request) {
        pending = undefined
        state.loading = null
      }
    }
  }

  // 已关联的平台直接读取歌单；重复点击不会把当前平台关闭。
  function openPlatform(platform: LinkedMusicPlatform): void {
    if (state.loading) return
    state.active = platform
    state.page = null
    state.selected = []
    state.profileError = ''
    if (platform !== 'kugou') {
      const saved = player.state.linkedProfiles[platform]
      if (saved) void loadProfile(platform, saved.userId, 1, 'browse')
    }
  }

  // 弹窗提交指定平台的个人主页，错误保留在弹窗内供用户纠正。
  async function connectProfile(
    platform: LinkedMusicPlatform,
    input: string
  ): Promise<boolean> {
    if (state.loading) return false
    state.profileError = ''
    if (platform === 'kugou') {
      state.profileError = '酷狗主页歌单暂未接通，请使用公开歌单分享链接导入。'
      return false
    }
    const uid = readUid(input, platform)
    if (!uid) {
      state.profileError =
        '请输入该平台的个人主页链接或数字 UID，不能使用歌手或歌单链接。'
      return false
    }
    return loadProfile(platform, uid, 1, 'connect')
  }

  // 只提交同次扫码完整读取的歌单。资料关联成功后，目录或存储失败可单独重试。
  async function connectQrProfile(
    platform: LinkedMusicPlatform,
    profile: QrLoginProfile,
    sync?: KugouQrSync | null
  ): Promise<boolean> {
    if (
      state.loading ||
      (platform !== 'netease' && platform !== 'kugou') ||
      typeof profile.userId !== 'string' ||
      !/^[1-9]\d{0,19}$/.test(profile.userId)
    )
      return false
    if (platform === 'netease')
      // 资料与头像在公开歌单读取成功后一次提交，存储失败时不产生部分关联。
      return loadProfile(platform, profile.userId, 1, 'connect', profile)
    try {
      player.setLinkedProfile(platform, {
        userId: profile.userId,
        displayName: profile.displayName,
        avatarUrl: publicAvatar(profile.avatarUrl),
        syncedAt: Date.now(),
      })
      state.active = platform
      state.page = null
      state.selected = []
    } catch {
      state.profileError = '无法保存公开关联资料，请重试。'
      return false
    }
    if (sync === undefined) {
      notify(
        '酷狗资料已关联。当前音乐服务未提供歌单同步，请更新后端后重新扫码。'
      )
    } else if (!sync) {
      notify('酷狗资料已关联，歌单目录读取失败，请重新扫码同步。', 'error')
    } else if (!sync.total) {
      notify('酷狗资料已关联，账号中没有可同步的歌单。')
    } else {
      const count = sync.playlists.length
      try {
        if (count) player.saveKugouQrPlaylists(profile.userId, sync.playlists)
        if (count === sync.total) {
          const unavailable = sync.playlists.reduce(
            (sum, item) =>
              sum +
              item.tracks.filter(track => track.metadataUnavailable).length,
            0
          )
          notify(
            `已同步 ${count} 张酷狗歌单到「我的歌单」。` +
              (unavailable ? `其中 ${unavailable} 首暂不可用。` : '')
          )
        } else
          notify(
            `已同步 ${count} 张酷狗歌单，${sync.total - count} 张未完成，可重新扫码重试。`,
            'error'
          )
      } catch (error) {
        const reason =
          error instanceof Error && error.message.includes('酷狗')
            ? error.message
            : '歌单未能保存，请重试。'
        notify(`酷狗资料已关联。${reason}`, 'error')
      }
    }
    return true
  }

  function clearProfileError(): void {
    state.profileError = ''
  }

  // 关闭弹窗立即取消读取，旧请求的 finally 不得清除新请求的 loading。
  function cancelProfileConnection(): void {
    if (state.loading === 'profile') {
      pending?.abort()
      pending = undefined
      state.loading = null
    }
    state.profileError = ''
  }

  // 刷新和翻页始终沿用当前歌单来源，避免跳回自己的主页。
  function changePage(pageNum: number): void {
    const page = state.page
    if (page) void loadProfile(page.platform, page.userId, pageNum, 'browse')
  }

  // 仅解除当前主页对应的公开关联，浏览他人的歌单时保留自己的账号。
  function disconnect(): void {
    if (!state.page || !linkedPageProfile.value || state.loading) return
    try {
      player.setLinkedProfile(state.page.platform, null)
      state.page = null
      state.selected = []
    } catch {
      notify('无法保存关联设置，请重试。', 'error')
    }
  }

  // 全选或取消选择当前页，保留其他分页已选的歌单；已保存项也可更新。
  function togglePageSelection(): void {
    if (state.loading || !state.page) return
    const ids = state.page.playlists.map(item => item.id)
    const allSelected = ids.every(id => state.selected.includes(id))
    state.selected = allSelected
      ? state.selected.filter(id => !ids.includes(id))
      : [...new Set([...state.selected, ...ids])]
  }

  // 固定本次任务快照，逐份完整保存；失败不中断后续项，取消保留未完成项。
  async function importPlaylists(
    mode: 'link' | 'selection' | 'retry'
  ): Promise<void> {
    if (state.loading) return
    let tasks: ImportTask[]
    try {
      tasks =
        mode === 'retry'
          ? [...state.retryTasks]
          : mode === 'link'
            ? readPlaylistLinks(state.link).map((text, position) => ({
                kind: 'link' as const,
                text,
                position,
              }))
            : state.active
              ? state.selected.map(id => ({
                  kind: 'selection' as const,
                  platform: state.active!,
                  id,
                  title: state.page?.playlists.find(item => item.id === id)
                    ?.title,
                  userId: state.page?.userId,
                }))
              : []
    } catch (error) {
      notify(
        error instanceof Error ? error.message : '无法读取分享内容。',
        'error'
      )
      return
    }
    if (!tasks.length) return
    const kind = tasks[0]!.kind
    if (mode === 'link') {
      linkKeys = []
      linkInput = state.link
    }
    const request = new AbortController()
    pending = request
    state.loading = kind
    state.loaded = 0
    state.importDone = 0
    state.importTotal = tasks.length
    state.retryTasks = [...tasks]
    let saved = 0
    let unavailable = 0
    let firstSavedId: string | undefined
    let failureMessage = ''
    const completed = new Set<ImportTask>()
    const identities = new Set<string>()
    // 分页回调只更新当前有效批次的曲目数。
    const progress = (count: number) => {
      if (pending === request && !request.signal.aborted) state.loaded = count
    }
    try {
      for (const task of tasks) {
        if (request.signal.aborted || pending !== request) return
        state.loaded = 0
        try {
          const playlist =
            task.kind === 'link'
              ? await fetchPublicPlaylist(task.text, request.signal, progress)
              : await fetchLinkedPlaylist(
                  task.platform,
                  task.id,
                  request.signal,
                  progress
                )
          if (request.signal.aborted || pending !== request) return
          const key = `${playlist.platform}:${playlist.id}`
          if (!identities.has(key)) {
            if (task.kind === 'link') linkKeys[task.position] = key
            const item =
              task.kind === 'link'
                ? player.saveImportedPlaylist(playlist, undefined, [
                    ...new Set(linkKeys.filter(Boolean)),
                  ])
                : player.saveImportedPlaylist(playlist, task.userId)
            firstSavedId = item.id
            identities.add(key)
            saved++
            unavailable += playlist.tracks.filter(
              track => track.metadataUnavailable === true
            ).length
          }
          completed.add(task)
          if (task.kind === 'selection' && state.active === task.platform)
            state.selected = state.selected.filter(id => id !== task.id)
        } catch (error) {
          if (request.signal.aborted || pending !== request) return
          if (!failureMessage) {
            const label =
              task.kind === 'link'
                ? `第 ${task.position + 1} 个链接`
                : `《${task.title || `歌单 ${task.id}`}》`
            const reason =
              error instanceof Error ? error.message : '读取或保存歌单失败。'
            failureMessage = `${label}未完成。${reason}`
          }
          // 单项失败保留在重试列表，不让它阻断剩余歌单。
        }
        state.importDone++
        state.retryTasks = tasks.filter(item => !completed.has(item))
      }
      if (
        kind === 'link' &&
        !state.retryTasks.length &&
        state.link === linkInput
      )
        state.link = ''
      const summary = state.retryTasks.length
        ? `已保存 ${saved} 份歌单，${state.retryTasks.length} 项未完成，可仅重试未完成项。${failureMessage}`
        : `已导入或更新 ${saved} 份歌单，可在左侧「我的歌单」查看。`
      const missing = unavailable
        ? `平台未返回 ${unavailable} 个位置的曲目信息，已保留原位置。`
        : ''
      notify(summary + missing, state.retryTasks.length ? 'error' : 'info')
      // 仅单链接全部成功时沿用自动打开歌单，批量导入留在当前页。
      if (
        mode === 'link' &&
        tasks.length === 1 &&
        !state.retryTasks.length &&
        firstSavedId
      )
        await router.push({
          path: '/playlist',
          query: { playlist: firstSavedId },
        })
    } finally {
      if (pending === request) {
        pending = undefined
        state.loading = null
      }
    }
  }

  // 用户主动停止批量导入，完整保存过的歌单保留，其余项可直接重试。
  function cancelImport(): void {
    if (!state.loading || state.loading === 'profile') return
    pending?.abort()
    pending = undefined
    state.loading = null
    notify('已停止导入，已保存的歌单保留，可重试未完成项。')
  }

  // 路由缓存离开页面时取消请求；重新进入可以立即发起新操作。
  function cancelPending(): void {
    const request = pending
    pending = undefined
    state.loading = null
    request?.abort()
  }
  onBeforeUnmount(cancelPending)
  onDeactivated(cancelPending)
  const { linkedProfiles, imported } = toRefs(player.state)
  return {
    ...toRefs(state),
    linkedProfiles,
    linkedPageProfile,
    imported,
    importedCount,
    latestSync,
    openPlatform,
    connectProfile,
    connectQrProfile,
    clearProfileError,
    cancelProfileConnection,
    changePage,
    disconnect,
    importPlaylists,
    togglePageSelection,
    cancelImport,
    isImported,
  }
}
