import {
  computed,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  toRefs,
  watch,
  type Ref,
} from 'vue'
import type { MusicPlatform } from '@/api'
import { createQrLogin, qrLoginApi, type QrLoginScopes } from '@/api/auth'
import {
  createPlatformLoginFlow,
  createPlatformLoginState,
} from '@/services/platform-login'

// 资料与歌单共用短期扫码会话，切换方式、平台和缓存路由时立即释放。
export function usePlatformQrLogin(
  platform: Ref<MusicPlatform | null>,
  enabled: Ref<boolean>,
  loadNeteaseScopes: () => Promise<QrLoginScopes>
) {
  // 响应式状态：所有字段只用于当前弹窗，不保存账号凭证。
  const state = reactive(createPlatformLoginState())
  const flow = createPlatformLoginFlow(state, {
    ...qrLoginApi,
    // 酷狗资料与歌单使用同一码，网易云仍先确认网关提供的权限。
    async create(platform, signal) {
      const scopes =
        platform === 'netease'
          ? await loadNeteaseScopes()
          : { library: platform === 'kugou' }
      signal.throwIfAborted()
      return createQrLogin(platform, signal, scopes)
    },
  })
  const supported = computed(
    () => platform.value === 'netease' || platform.value === 'kugou'
  )
  // 每次重新生成二维码都会取消旧轮询，并按当前平台能力一次申请权限。
  function refresh(): void {
    if (enabled.value && platform.value && supported.value)
      void flow.start(platform.value)
  }
  // 登录方式和平台变化时立即替换或释放当前扫码流程。
  watch(
    [enabled, platform],
    ([visible]) => {
      if (visible && supported.value) refresh()
      else flow.cancel()
    },
    { immediate: true }
  )
  onBeforeUnmount(flow.cancel)
  onDeactivated(flow.cancel)
  return {
    ...toRefs(state),
    supported,
    refresh,
    cancel: flow.cancel,
    takeKugouSession: flow.takeKugouSession,
  }
}
