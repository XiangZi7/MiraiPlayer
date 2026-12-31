import { reactive } from 'vue'
import { apiBaseUrl } from '@/utils/http'
import type { ListeningItem } from '@/services/player/podcast'

export const appleSession = reactive({
  /** 只有显式登录才挂载第三方播放器。 */
  mounted: false,
  /** 用户在独立页面确认了本次会话的授权。 */
  authorized: false,
  /** 是否显示授权窗口。 */
  visible: false,
})
export const appleFrameUrl = apiBaseUrl + '/listen/apple/player'
const origin = new URL(appleFrameUrl, location.href).origin
let frame: Window | null = null
let serial = 0
interface Message {
  event: string
  time: number
  duration: number
}
type Page = { items: ListeningItem[]; next: number | null }
let current: { session: number; update: (message: Message) => void } | undefined
const pending = new Map<
  number,
  { finish: (page: Page) => void; fail: () => void }
>()

// 仅向隔离的 SDK 页面发送有限控制指令。
function send(data: Record<string, unknown>): void {
  frame?.postMessage({ channel: 'mirai-apple', ...data }, origin)
}

// 每次请求独立超时，迟到的旧事件没有机会替换当前曲目。
function request(data: Record<string, unknown>): Promise<Page> {
  return new Promise((resolve, reject) => {
    const request = ++serial
    const timer = window.setTimeout(() => pending.get(request)?.fail(), 22000)
    pending.set(request, {
      // 只处理仍在等待的对应查询。
      finish: result => {
        clearTimeout(timer)
        pending.delete(request)
        resolve(result)
      },
      // 失败和超时都释放回调，禁止迟到响应重新生效。
      fail: () => {
        clearTimeout(timer)
        pending.delete(request)
        reject(new Error('Apple Music 请求失败，请检查授权、订阅及所在地区。'))
      },
    })
    send({ ...data, request })
  })
}

// 核对来源和发送窗口，仅接收本次会话的进度与接口结果。
function receive({ source, origin: sender, data }: MessageEvent): void {
  if (
    !frame ||
    source !== frame ||
    sender !== origin ||
    data?.channel !== 'mirai-apple'
  )
    return
  if (data.event === 'authorized') {
    if (!appleSession.visible) return
    appleSession.authorized = true
    appleSession.visible = false
  } else if (data.request) {
    const task = pending.get(data.request)
    if (data.failed) task?.fail()
    else task?.finish(data.result)
  } else if (current && data.session === current.session) current.update(data)
}

// iframe 加载后建立仅允许当前 API 来源的通道。
export function connectApple(event: Event): void {
  frame = (event.target as HTMLIFrameElement).contentWindow
  window.addEventListener('message', receive)
  send({ action: 'init' })
}

// 关闭未完成的登录或卸载主窗口时释放连接与未完成请求。
export function disconnectApple(): void {
  current = undefined
  frame = null
  window.removeEventListener('message', receive)
  pending.forEach(task => task.fail())
  appleSession.visible = appleSession.mounted = appleSession.authorized = false
}

// 仅经 SDK 读取用户明确授权的曲库，不向后端传递用户令牌。
export function appleLibrary(id: string, offset: number): Promise<Page> {
  return request({ action: 'library', id, offset })
}

// 清除 SDK 的用户授权后卸载独立播放器。
export async function logoutApple(): Promise<void> {
  await request({ action: 'logout' })
  disconnectApple()
}

// 给每次播放独立编号，系统暂停、定位、音量和切歌都只影响本次请求。
export function startApple(
  id: string,
  resume: boolean,
  volume: number,
  update: (message: Message) => void
) {
  if (!appleSession.authorized || !frame)
    throw new Error('请先在「播客与音乐」中登录 Apple Music。')
  const session = ++serial
  current = { session, update }
  const ready = request({ action: 'play', id, volume, resume, session })
  return {
    ready,
    // 限定控制对象，防止旧操作修改下一曲。
    control(action: 'stop' | 'pause' | 'volume' | 'seek', value?: number) {
      if (current?.session !== session) return
      if (action === 'stop' || action === 'pause') current = undefined
      send({ action, session, volume: value, time: value })
    },
  }
}
