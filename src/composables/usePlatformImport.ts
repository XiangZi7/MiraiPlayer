import { computed, onBeforeUnmount, onDeactivated, reactive, toRefs } from 'vue'
import { useRouter } from 'vue-router'
import {
  getPublicUserPlaylists,
  type LinkedMusicPlatform,
  type PublicProfilePlatform,
  type PublicPlaylistSummary,
  type PublicUserPlaylists,
} from '@/api'
import { notify } from '@/services/notification'
import {
  cancelQrLogin,
  readKugouDirectory,
  readKugouPlaylist,
  type QrLoginProfile,
} from '@/api/auth'
import { HttpError } from '@/utils/http'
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

type KugouSession = { id: string; deadline: number }
type PlaylistPage =
  | PublicUserPlaylists
  | (Omit<PublicUserPlaylists, 'platform'> & {
      platform: 'kugou'
      total: number
    })
const playlistPageSize = 20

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

// 维护公开主页与酷狗扫码目录的歌单选择，以及手动分享链接导入。
export function usePlatformImport() {
  const player = usePlayerStore()
  const router = useRouter()
  // 响应式状态
  const state = reactive({
    // 当前展示歌单的平台。
    active: null as LinkedMusicPlatform | null,
    // 当前公开主页或已核验的酷狗目录页，仅包含歌单摘要。
    page: null as PlaylistPage | null,
    // 酷狗临时授权失效时在选择窗口提供重新扫码入口。
    kugouExpired: false,
    // 扫码中途过期时保留本批实际保存结果，便于用户判断是否需要补选。
    kugouExpirySummary: '',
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
  // 扫码会话仅在本次选择期间有效，不放在响应式状态、重试队列或本地存储中。
  let kugou:
    | (KugouSession & {
        userId: string
        items: PublicPlaylistSummary[]
        ids: string[]
      })
    | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let linkKeys: string[] = []
  let linkInput = ''
  // 重试入口和执行共用当前账号仍勾选的项目，切换平台或取消选择后不会误导入。
  const retryableTasks = computed(() => {
    if (state.retryTasks[0]?.kind === 'link') return state.retryTasks
    const selected = new Set(state.selected)
    return state.retryTasks.filter(
      task =>
        task.kind === 'selection' &&
        task.platform === state.page?.platform &&
        task.userId === state.page.userId &&
        selected.has(task.id)
    )
  })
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
    if (!page) return
    if (page.platform === 'kugou') {
      const linked = player.state.linkedProfiles.kugou
      return linked?.userId === page.userId ? linked : undefined
    }
    if (!canLinkProfile(page.platform, page.userId)) return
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
        playlistPageSize,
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

  // 关闭、过期和切换账号都释放同一会话，终止尚未完成的导入，不保留跨会话重试任务。
  function closeKugouSelection(expired = false): void {
    const current = kugou
    state.kugouExpirySummary =
      expired && state.loading === 'selection'
        ? `已保存 ${state.importTotal - state.retryTasks.length} 份，剩余 ${state.retryTasks.length} 份需重新勾选。`
        : ''
    if (current) {
      kugou = undefined
      clearTimeout(expiryTimer)
      expiryTimer = undefined
      cancelPending()
      void cancelQrLogin('kugou', current.id).catch(() => undefined)
      state.page = null
      state.selected = []
      if (
        state.retryTasks.some(
          task => task.kind === 'selection' && task.platform === 'kugou'
        )
      )
        state.retryTasks = []
    }
    state.kugouExpired = expired
  }

  // 酷狗一次取回全部目录，翻页时不请求任何曲目，跨页保留选择。
  function showKugouPage(pageNum: number): void {
    if (!kugou || pageNum < 1) return
    const offset = (pageNum - 1) * playlistPageSize
    state.page = {
      platform: 'kugou',
      userId: kugou.userId,
      displayName: player.state.linkedProfiles.kugou?.displayName ?? null,
      pageNum,
      pageSize: playlistPageSize,
      total: kugou.items.length,
      hasMore: offset + playlistPageSize < kugou.items.length,
      playlists: kugou.items.slice(offset, offset + playlistPageSize),
    }
  }

  // 确认后只关联头像和昵称、加载目录。用户点击导入前不读取歌单曲目。
  async function connectQrProfile(
    platform: LinkedMusicPlatform,
    profile: QrLoginProfile,
    takeKugouSession: (userId: string) => KugouSession | undefined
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
    const session = takeKugouSession(profile.userId)
    if (!session) {
      notify(
        '酷狗资料已关联。当前音乐服务未提供歌单同步，请更新后端后重新扫码。'
      )
      return true
    }
    const request = new AbortController()
    const current = {
      ...session,
      userId: profile.userId,
      items: [] as PublicPlaylistSummary[],
      ids: [] as string[],
    }
    kugou = current
    pending = request
    state.loading = 'profile'
    state.kugouExpired = false
    try {
      // 目录是只读请求，临时断线时在原会话内再试一次，校验错误直接终止。
      const readDirectory = () =>
        readKugouDirectory(session.id, profile.userId, request.signal)
      const items = await readDirectory().catch(error => {
        if (
          request.signal.aborted ||
          Date.now() >= session.deadline ||
          !(error instanceof HttpError) ||
          ![0, 408, 502, 503, 504].includes(error.status)
        )
          throw error
        return readDirectory()
      })
      if (request.signal.aborted || pending !== request || kugou !== current)
        return false
      if (!items) {
        notify('酷狗资料已关联。请更新音乐服务并重新扫码，以选择要导入的歌单。')
        closeKugouSelection()
        return true
      }
      current.items = items
      current.ids = items.map(item => item.id)
      showKugouPage(1)
      expiryTimer = setTimeout(
        () => {
          if (kugou === current) closeKugouSelection(true)
        },
        Math.max(0, session.deadline - Date.now())
      )
      return true
    } catch {
      if (request.signal.aborted || pending !== request) return false
      closeKugouSelection()
      notify('酷狗资料已关联，歌单目录读取失败，请重新扫码。', 'error')
      return true
    } finally {
      if (pending === request) {
        pending = undefined
        state.loading = null
      }
    }
  }

  function clearProfileError(): void {
    state.profileError = ''
  }

  // 关闭弹窗立即取消读取，旧请求的 finally 不得清除新请求的 loading。
  function cancelProfileConnection(): void {
    if (state.loading === 'profile') {
      if (kugou) closeKugouSelection()
      pending?.abort()
      pending = undefined
      state.loading = null
    }
    state.profileError = ''
  }

  // 刷新和翻页始终沿用当前歌单来源，避免跳回自己的主页。
  function changePage(pageNum: number): void {
    const page = state.page
    if (!page || state.loading) return
    if (page.platform === 'kugou') showKugouPage(pageNum)
    else void loadProfile(page.platform, page.userId, pageNum, 'browse')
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

  // 每次仅请求勾选且属于当前授权目录的酷狗歌单，过期后禁止退回公开歌单接口。
  async function importKugouPlaylist(
    id: string,
    userId: string | undefined,
    signal: AbortSignal
  ) {
    const current = kugou
    const summary = current?.items.find(item => item.id === id)
    if (
      !current ||
      !summary ||
      current.userId !== userId ||
      player.state.linkedProfiles.kugou?.userId !== userId
    )
      throw new Error('酷狗账号或歌单目录已切换，请重新扫码。')
    if (Date.now() >= current.deadline) {
      closeKugouSelection(true)
      return
    }
    const item = await readKugouPlaylist(current.id, userId, summary, signal)
    signal.throwIfAborted()
    if (current !== kugou) return
    if (Date.now() >= current.deadline) {
      closeKugouSelection(true)
      return
    }
    if (player.state.linkedProfiles.kugou?.userId !== userId)
      throw new Error('酷狗账号已切换，请重新扫码。')
    player.saveKugouQrPlaylists(userId, [item], current.ids)
    return item
  }

  // 固定用户确认的任务，逐份完整保存，失败不中断后续项，取消保留未完成项。
  async function importPlaylists(
    mode: 'link' | 'selection' | 'retry'
  ): Promise<void> {
    if (state.loading) return
    let tasks: ImportTask[]
    try {
      tasks =
        mode === 'retry'
          ? [...retryableTasks.value]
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
                  title: (kugou?.items ?? state.page?.playlists)?.find(
                    item => item.id === id
                  )?.title,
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
              : task.platform === 'kugou'
                ? await importKugouPlaylist(
                    task.id,
                    task.userId,
                    request.signal
                  )
                : await fetchLinkedPlaylist(
                    task.platform,
                    task.id,
                    request.signal,
                    progress
                  )
          if (!playlist || request.signal.aborted || pending !== request) return
          const key = `${playlist.platform}:${playlist.id}`
          if (!identities.has(key)) {
            if (task.kind === 'link') {
              linkKeys[task.position] = key
              firstSavedId = player.saveImportedPlaylist(playlist, undefined, [
                ...new Set(linkKeys.filter(Boolean)),
              ]).id
            } else if (task.platform !== 'kugou')
              player.saveImportedPlaylist(playlist, task.userId)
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
          if (
            task.kind === 'selection' &&
            task.platform === 'kugou' &&
            error instanceof HttpError &&
            [401, 403].includes(error.status)
          ) {
            closeKugouSelection(true)
            return
          }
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
  // 路由切换与组件卸载时也释放尚未关闭的酷狗选择会话。
  function leaveImport(): void {
    closeKugouSelection()
    cancelPending()
  }
  onBeforeUnmount(leaveImport)
  onDeactivated(leaveImport)
  const { linkedProfiles, imported } = toRefs(player.state)
  return {
    ...toRefs(state),
    retryableTasks,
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
    closeKugouSelection,
    changePage,
    disconnect,
    importPlaylists,
    togglePageSelection,
    cancelImport,
    isImported,
  }
}
