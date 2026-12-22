import type { MusicPlatform } from '@/api'
import type {
  KugouQrSync,
  qrLoginApi,
  QrLoginProfile,
  QrLoginResult,
  QrLoginSession,
  QrScanPreview,
} from '@/api/auth'
import { publicAvatar } from '@/services/public-avatar'
import { HttpError } from '@/utils/http'

export type LoginViewStatus =
  | 'idle'
  | 'creating'
  | 'waiting'
  | 'scanned'
  | 'syncing'
  | 'authorized'
  | 'expired'
  | 'error'

export interface PlatformLoginState {
  status: LoginViewStatus
  qrCodeUrl: string
  expiresAt: string
  profile: QrLoginProfile | null
  scanPreview: QrScanPreview | null
  pollFailures: number
  syncProgress: string
  error: string
}

export interface PlatformLoginApi {
  readKugouLibrary?: typeof qrLoginApi.readKugouLibrary
  authorized?: (
    profile: QrLoginProfile,
    grant?: QrLoginResult['playback']
  ) => void | Promise<void>
  create: (
    platform: MusicPlatform,
    signal: AbortSignal
  ) => Promise<QrLoginSession>
  check: (
    platform: MusicPlatform,
    sessionId: string,
    signal: AbortSignal
  ) => Promise<QrLoginResult>
  cancel: (platform: MusicPlatform, sessionId: string) => Promise<void>
}

const sessionPattern = /^[A-Za-z0-9_-]{43}$/
const qrImagePattern = /^data:image\/(?:svg\+xml|png);base64,[A-Za-z0-9+/]+=*$/
const maximumQrLifetime = 5 * 60_000

// 初始化只包含界面状态；服务端流程凭证和 Cookie 不进入响应式或持久化数据。
export function createPlatformLoginState(): PlatformLoginState {
  return {
    // 当前弹窗阶段，授权只能来自上游确认与有效账号资料。
    status: 'idle',
    // 仅当前有效流程的本地二维码图片。
    qrCodeUrl: '',
    // 当前流程的服务端到期时间。
    expiresAt: '',
    // 上游已确认的公开用户资料，不含 Cookie。
    profile: null,
    // 当前二维码返回的昵称和头像预览，手机尚未确认登录。
    scanPreview: null,
    // 同一二维码连续查询失败的次数，用于重连提示和控制重试间隔。
    pollFailures: 0,
    // 当前读取的酷狗歌单序号及总数，不含账号和凭据。
    syncProgress: '',
    // 本次扫码流程的可读错误提示。
    error: '',
  }
}

// 只重查暂时中断的酷狗扫码状态，限流、失效和身份校验错误沿用原有处理。
function canRetryKugouPoll(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    (error.name === 'Error' || error.name === 'auth_poll_unavailable') &&
    [0, 408, 500, 502, 503, 504].includes(error.status)
  )
}

// 扫码预览只接受网关明确提供的公开字段，缺少昵称时继续等待确认。
function readScanPreview(
  value: QrScanPreview | null | undefined
): QrScanPreview | null {
  const name =
    typeof value?.displayName === 'string' ? value.displayName.trim() : ''
  if (!name || name.length > 200) return null
  return { displayName: name, avatarUrl: publicAvatar(value?.avatarUrl) }
}

// 上游确认授权后仍须具有有效账号 UID，不以扫码/HTTP 成功伪造已登录。
function verifiedProfile(value: unknown): QrLoginProfile {
  if (!value || typeof value !== 'object')
    throw new Error('音乐平台未返回有效账号资料，请重新扫码。')
  const profile = value as Partial<QrLoginProfile>
  if (
    typeof profile.userId !== 'string' ||
    !/^[1-9]\d{0,19}$/.test(profile.userId) ||
    typeof profile.displayName !== 'string' ||
    !profile.displayName.trim() ||
    profile.displayName.length > 200
  )
    throw new Error('音乐平台未返回有效账号资料，请重新扫码。')
  return {
    userId: profile.userId,
    displayName: profile.displayName.trim(),
    avatarUrl: publicAvatar(profile.avatarUrl),
  }
}

// 串行轮询和世代隔离：取消、刷新、过期和离开页面后，旧请求均不得恢复登录状态。
export function createPlatformLoginFlow(
  state: PlatformLoginState,
  api: PlatformLoginApi,
  now: () => number = Date.now
) {
  let generation = 0
  // 完整歌单暂存于当前流程，避免将数千首曲目变成弹窗的响应式状态。
  let kugouSync: KugouQrSync | null | undefined
  let controller: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let expiryTimer: ReturnType<typeof setTimeout> | undefined
  let session:
    { platform: MusicPlatform; id: string; deadline: number } | undefined

  function release(platform: MusicPlatform, id: string): void {
    void api.cancel(platform, id).catch(() => undefined)
  }

  // 关闭、失效或重新取码时一并终止等待中的重连。
  function stop(): void {
    generation++
    kugouSync = undefined
    state.pollFailures = 0
    controller?.abort()
    controller = undefined
    if (timer !== undefined) clearTimeout(timer)
    if (expiryTimer !== undefined) clearTimeout(expiryTimer)
    timer = undefined
    expiryTimer = undefined
    const old = session
    session = undefined
    if (old) release(old.platform, old.id)
  }

  function cancel(): void {
    stop()
    Object.assign(state, createPlatformLoginState())
  }

  // 二维码过期时立即移除图片和本次账号预览。
  function expire(): void {
    stop()
    state.status = 'expired'
    state.qrCodeUrl = ''
    state.profile = null
    state.scanPreview = null
    state.error = ''
  }

  // 登录检查失败后清理本次账号预览，保留可重试的错误提示。
  function fail(error: unknown): void {
    stop()
    state.status = 'error'
    state.qrCodeUrl = ''
    state.profile = null
    state.scanPreview = null
    state.error =
      error instanceof Error ? error.message : '扫码登录失败，请重试。'
  }

  // 断线时逐步延长查询间隔，任何重试都不能延长原码的有效期。
  function schedule(current: number): void {
    if (current !== generation || !session) return
    const remaining = session.deadline - now()
    if (remaining <= 0) {
      expire()
      return
    }
    const delay = state.pollFailures
      ? Math.min(1_500 * 2 ** (state.pollFailures - 1), 8_000)
      : 1_500
    timer = setTimeout(
      () => {
        timer = undefined
        void poll(current)
      },
      Math.min(delay, remaining)
    )
  }

  // 从同一流程轮询扫码预览和确认结果，只有确认结果能提交账号授权。
  async function poll(current: number): Promise<void> {
    const active = session
    const request = controller
    if (current !== generation || !active || !request) return
    if (now() >= active.deadline) {
      expire()
      return
    }
    try {
      const result = await api.check(active.platform, active.id, request.signal)
      if (current !== generation || request.signal.aborted) return
      state.pollFailures = 0
      if (now() >= active.deadline) {
        expire()
        return
      }
      if (result.platform !== active.platform)
        throw new Error('扫码流程返回的平台不匹配，请重新扫码。')
      if (result.status === 'authorized') {
        const profile = verifiedProfile(result.profile)
        if (active.platform === 'netease' && api.authorized) {
          await api.authorized(profile, result.playback)
          if (current !== generation || request.signal.aborted) return
        }
        if (
          active.platform === 'kugou' &&
          result.kugouLibrary &&
          api.readKugouLibrary
        ) {
          state.status = 'syncing'
          state.qrCodeUrl = ''
          state.scanPreview = null
          // 手机已确认，目录到期只影响本次同步，仍可关联核验通过的头像和昵称。
          if (expiryTimer !== undefined) clearTimeout(expiryTimer)
          const synced = await api
            .readKugouLibrary(
              active.id,
              profile.userId,
              request.signal,
              (index, total) => {
                if (current === generation)
                  state.syncProgress = `${index} / ${total}`
              }
            )
            .catch(() => null)
          if (current !== generation || request.signal.aborted) return
          kugouSync = synced
        }
        // 本次资料和歌单读取完毕立即回收服务端槽位。
        release(active.platform, active.id)
        session = undefined
        controller = undefined
        if (expiryTimer !== undefined) clearTimeout(expiryTimer)
        expiryTimer = undefined
        state.profile = profile
        state.scanPreview = null
        state.qrCodeUrl = ''
        state.status = 'authorized'
        return
      }
      if (result.status === 'expired') {
        expire()
        return
      }
      if (result.status !== 'waiting' && result.status !== 'scanned')
        throw new Error('音乐平台返回了未知登录状态，请重新扫码。')
      if (result.status === 'scanned')
        state.scanPreview = readScanPreview(result.scanPreview)
      if (state.status !== 'scanned' || result.status !== 'waiting')
        state.status = result.status
      schedule(current)
    } catch (error) {
      if (current !== generation || request.signal.aborted) return
      if (active.platform === 'kugou' && canRetryKugouPoll(error)) {
        state.pollFailures++
        schedule(current)
        return
      }
      fail(error)
    }
  }

  async function start(platform: MusicPlatform): Promise<void> {
    stop()
    Object.assign(state, createPlatformLoginState())
    if (platform !== 'netease' && platform !== 'kugou') {
      fail(new Error('该平台暂未接通账号登录，请使用公开主页或歌单分享链接。'))
      return
    }
    state.status = 'creating'
    const current = generation
    const request = new AbortController()
    controller = request
    try {
      const result = await api.create(platform, request.signal)
      if (current !== generation || request.signal.aborted) {
        if (
          result.platform === platform &&
          typeof result.sessionId === 'string' &&
          sessionPattern.test(result.sessionId)
        )
          release(platform, result.sessionId)
        return
      }
      const deadline = Date.parse(result.expiresAt)
      if (
        result.platform !== platform ||
        result.status !== 'waiting' ||
        typeof result.sessionId !== 'string' ||
        !sessionPattern.test(result.sessionId)
      )
        throw new Error('音乐服务返回了无效扫码流程，请重试。')
      session = { platform, id: result.sessionId, deadline }
      if (
        typeof result.qrCodeUrl !== 'string' ||
        result.qrCodeUrl.length > 400_000 ||
        !qrImagePattern.test(result.qrCodeUrl) ||
        !Number.isFinite(deadline) ||
        deadline - now() > maximumQrLifetime
      )
        throw new Error('音乐服务返回了无效二维码，请重试。')
      if (deadline <= now()) {
        expire()
        return
      }
      state.qrCodeUrl = result.qrCodeUrl
      state.expiresAt = result.expiresAt
      state.status = 'waiting'
      // 轮询网络延迟也不能延长二维码在界面上的有效期。
      expiryTimer = setTimeout(() => {
        if (current === generation) expire()
      }, deadline - now())
      schedule(current)
    } catch (error) {
      if (current === generation && !request.signal.aborted) fail(error)
    }
  }

  // 仅将当前批次交给同一次登录的资料保存步骤，取消时一并释放。
  function currentKugouSync(): KugouQrSync | null | undefined {
    return kugouSync
  }

  return { start, cancel, kugouSync: currentKugouSync }
}
