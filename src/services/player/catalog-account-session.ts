import { invoke, isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { reactive, readonly } from 'vue'

export const catalogAccountPlatforms = [
  'qq',
  'bilibili',
  'migu',
  'soda',
] as const
export type CatalogAccountPlatform = (typeof catalogAccountPlatforms)[number]
export type CatalogAccountMode = 'qq' | 'wechat' | 'app'
export type CatalogAccountAction =
  | 'poll'
  | 'submit_sms'
  | 'submit_image'
  | 'refresh_image'
  | 'send_sms'
  | 'verify_up_sms'

type CatalogAccount = { uid: string; name: string }
type CatalogAccountStart = { flowId: string } & (
  | { platform: 'qq'; mode: CatalogAccountMode }
  | { platform: 'migu'; phone: string }
  | { platform: 'bilibili' | 'soda' }
)

const loginStatuses = [
  'waiting',
  'scanned',
  'sms_code',
  'image',
  'qr_sms',
  'confirmed',
  'expired',
  'failed',
] as const
type CatalogAccountStatus = (typeof loginStatuses)[number]
export type CatalogAccountProgress = {
  status: CatalogAccountStatus
  qrUrl?: string
  qrImage?: string
  expiresAt?: number
  image?: string
  imagePrompt?: 'arithmetic' | 'chinese'
  smsOptions: ('sms' | 'up_sms')[]
  maskedPhone?: string
  retryAfterSeconds?: number
  remainingAttempts?: number
  upSmsPhone?: string
  upSmsText?: string
  account: CatalogAccount | null
}

export const catalogAccountDesktop =
  isTauri() && getCurrentWindow().label === 'main'
const accounts = reactive<
  Record<CatalogAccountPlatform, CatalogAccount | null>
>({
  /** QQ 音乐主窗内存中的已验证公开资料。 */ qq: null,
  /** 哔哩哔哩主窗内存中的已验证公开资料。 */ bilibili: null,
  /** 咪咕音乐主窗内存中的已验证公开资料。 */ migu: null,
  /** 汽水音乐主窗内存中的已验证公开资料。 */ soda: null,
})
export const catalogAccounts = readonly(accounts)
const revisions = { qq: 0, bilibili: 0, migu: 0, soda: 0 }

// 只取对象中明确识别的字段，IPC 回执不进入本地存储。
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

// 原生公开身份只含稳定 UID 和短昵称。
function publicAccount(value: unknown): CatalogAccount | null {
  const { uid, name } = record(value)
  if (typeof uid !== 'string' || !/^[1-9]\d{0,19}$/.test(uid)) return null
  const label =
    typeof name === 'string'
      ? name
          .replace(/[\p{Cc}\p{Cf}]/gu, '')
          .trim()
          .slice(0, 120)
      : ''
  return { uid, name: label }
}

// 图形挑战只收位图，平台二维码还可使用仅通过 img 渲染的有界 SVG。
function inlineImage(value: unknown, qr = false): string | undefined {
  if (typeof value !== 'string' || value.length > 250_000) return
  const pattern = qr
    ? /^data:image\/(?:png|jpeg|svg\+xml);base64,[a-z\d+/]+={0,2}$/i
    : /^data:image\/(?:png|jpeg);base64,[a-z\d+/]+={0,2}$/i
  if (pattern.test(value)) return value
}

// 二维码文本仅用于本地编码，正文和短信资料分别限制长度。
function progressText(value: unknown, maximum: number): string | undefined {
  if (
    typeof value === 'string' &&
    value.length <= maximum &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  )
    return value.trim() || undefined
}

// 接受有界整数，避免不合理的验证码次数及计时。
function progressCount(value: unknown, maximum: number): number | undefined {
  if (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= maximum
  )
    return value
}

// IPC 进度只传界面必需的挑战和公开资料，拒绝无法解释的状态。
function parseProgress(value: unknown): CatalogAccountProgress {
  const row = record(value)
  const status = loginStatuses.find(status => status === row.status)
  if (!status) throw new Error('平台未返回有效的登录状态。')
  const expiry =
    typeof row.expiresAt === 'string' ? Date.parse(row.expiresAt) : NaN
  const url = progressText(row.qrUrl, 1_800)
  return {
    status,
    qrUrl: url?.startsWith('https://') ? url : undefined,
    qrImage: inlineImage(row.qrImage, true),
    expiresAt: Number.isFinite(expiry) ? expiry : undefined,
    image: inlineImage(row.image),
    imagePrompt:
      row.imagePrompt === 'arithmetic' || row.imagePrompt === 'chinese'
        ? row.imagePrompt
        : undefined,
    smsOptions: Array.isArray(row.smsOptions)
      ? row.smsOptions.filter(
          (method): method is 'sms' | 'up_sms' =>
            method === 'sms' || method === 'up_sms'
        )
      : [],
    maskedPhone: progressText(row.maskedPhone, 40),
    retryAfterSeconds: progressCount(row.retryAfterSeconds, 86_400),
    remainingAttempts: progressCount(row.remainingAttempts, 20),
    upSmsPhone: progressText(row.upSmsPhone, 40),
    upSmsText: progressText(row.upSmsText, 256),
    account: publicAccount(row.account),
  }
}

// 读取原生内存中已验证的最新账号，用序号防止旧读取覆盖后续连接或退出。
export async function refreshCatalogAccount(
  platform: CatalogAccountPlatform
): Promise<void> {
  if (!catalogAccountDesktop) return
  const revision = ++revisions[platform]
  const raw = await invoke<unknown>('tuneweave_catalog_account', { platform })
  if (revisions[platform] === revision) accounts[platform] = publicAccount(raw)
}

// 按用户此次选择创建一次原生登录事务，编号由渲染层预生成以支持立即取消。
export async function beginCatalogLogin(
  options: CatalogAccountStart
): Promise<CatalogAccountProgress> {
  return parseProgress(
    await invoke<unknown>('tuneweave_catalog_begin_login', options)
  )
}

// 使用同一事务依次轮询二维码、核对验证码或继续平台要求的二次验证。
export async function advanceCatalogLogin(
  platform: CatalogAccountPlatform,
  flowId: string,
  action: CatalogAccountAction,
  values?: { code?: string; answer?: string }
): Promise<CatalogAccountProgress> {
  return parseProgress(
    await invoke<unknown>('tuneweave_catalog_advance_login', {
      platform,
      flowId,
      action,
      ...values,
    })
  )
}

// 只有当前窗口还在等待且原生确认成功时才发布公开资料。
export function acceptCatalogAccount(
  platform: CatalogAccountPlatform,
  progress: CatalogAccountProgress
): void {
  if (progress.status !== 'confirmed' || !progress.account)
    throw new Error('平台未返回有效的账号资料。')
  revisions[platform]++
  accounts[platform] = progress.account
}

// 取消对应事务，不能碰触该平台上另一次登录。
export function cancelCatalogLogin(
  platform: CatalogAccountPlatform,
  flowId: string
): Promise<void> {
  return invoke('tuneweave_catalog_cancel_login', { platform, flowId })
}

// 清除原生进程的会话，并在完成后丢弃迟到的身份快照。
export async function logoutCatalogAccount(
  platform: CatalogAccountPlatform
): Promise<void> {
  revisions[platform]++
  await invoke('tuneweave_catalog_logout', { platform })
  revisions[platform]++
  accounts[platform] = null
}
