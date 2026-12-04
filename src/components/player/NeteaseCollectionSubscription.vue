<script setup lang="ts">
import { computed, reactive, toRefs, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  getAccountCollectionSubscription,
  setAccountCollectionSubscription,
  type AccountCollectionKind,
} from '@/api/account-collections'
import BaseButton from '@/components/ui/BaseButton.vue'
import {
  accountCollectionsCapability,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { notify } from '@/services/notification'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { HttpError } from '@/utils/http'

const props = defineProps<{ kind: AccountCollectionKind; resourceId: string }>()
const router = useRouter()
const route = useRoute()
useCatalogCapabilities('accountCollections')

const state = reactive({
  // 仅保存对本资源及账号最后一次回读确认的状态。
  subscribed: null as boolean | null,
  // 当前账户的读取、平台写入或重试入口状态。
  phase: 'permission' as
    'permission' | 'loading' | 'ready' | 'saving' | 'failed',
})
const { phase, subscribed } = toRefs(state)
const artist = computed(() => props.kind === 'artists')
const reading = computed(
  () =>
    (artist.value
      ? accountCollectionsCapability.value?.artistRead
      : accountCollectionsCapability.value?.albumRead) === true
)
const writing = computed(
  () =>
    (artist.value
      ? accountCollectionsCapability.value?.artistWrite
      : accountCollectionsCapability.value?.albumWrite) === true
)
const enabled = computed(
  () => reading.value && /^[1-9][0-9]{0,19}$/.test(props.resourceId)
)
const uid = computed(() =>
  playbackAccount.value?.collections ? playbackAccount.value.userId : undefined
)
const visible = computed(
  () => route.meta.playerPage === (artist.value ? 'artist' : 'album')
)
const action = computed(() => (artist.value ? '关注艺人' : '收藏专辑'))
const actionText = computed(() =>
  state.subscribed ? (artist.value ? '已关注' : '已收藏') : action.value
)
type AccountRequest = {
  uid: string
  id: string
  kind: AccountCollectionKind
  controller: AbortController
}
let active: AccountRequest | undefined
let scope = ''
let freshUntil = 0

// 只有当前账号、资源及授予版本仍有效时，异步结果才可更新按钮。
function isCurrent(request: AccountRequest): boolean {
  return (
    active === request &&
    !request.controller.signal.aborted &&
    uid.value === request.uid
  )
}

// 账号失效或授权缺失时恢复扫码入口，其他读取错误可就地重试。
function needsConsent(error: unknown): boolean {
  return (
    error instanceof HttpError && (error.status === 401 || error.status === 403)
  )
}

// 读取指定资源的真实订阅状态。写入结果不确定时也由此重新核对。
async function read(request: AccountRequest): Promise<void> {
  if (!isCurrent(request)) return
  state.phase = 'loading'
  try {
    const result = await getAccountCollectionSubscription(
      request.uid,
      request.kind,
      request.id,
      request.controller.signal
    )
    if (!isCurrent(request)) return
    if (result?.id !== request.id || typeof result.subscribed !== 'boolean')
      throw new Error('收藏状态响应无效')
    state.subscribed = result.subscribed
    freshUntil = Date.now() + 60_000
    state.phase = 'ready'
  } catch (error) {
    if (!isCurrent(request)) return
    state.subscribed = null
    state.phase = needsConsent(error) ? 'permission' : 'failed'
  }
}

// 同一详情只读取当前授权，快速导航合并未发出的请求，换号或离开时中止旧请求。
watch(
  [
    enabled,
    uid,
    playbackRevision,
    () => props.kind,
    () => props.resourceId,
    visible,
  ],
  ([supported, userId, revision, kind, id, opened], _, onCleanup) => {
    const key = JSON.stringify([userId, revision, kind, id])
    if (!supported || !userId || scope !== key) {
      scope = key
      freshUntil = 0
      state.subscribed = null
      state.phase = 'permission'
    }
    if (!supported || !userId || !opened) return
    const request: AccountRequest = {
      uid: userId,
      kind,
      id,
      controller: new AbortController(),
    }
    active = request
    let timer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      clearTimeout(timer)
      request.controller.abort()
      if (active === request) active = undefined
    })
    if (state.phase === 'ready' && Date.now() < freshUntil) return
    state.phase = 'loading'
    timer = setTimeout(() => {
      void read(request)
    }, 120)
  },
  { immediate: true, flush: 'sync' }
)

// 用户显式点按后只提交一次，状态未确认时先回读，始终不预先改成成功。
async function toggleSubscription(): Promise<void> {
  const request = active
  if (
    !request ||
    !isCurrent(request) ||
    !writing.value ||
    state.phase !== 'ready' ||
    state.subscribed === null
  )
    return
  const desired = !state.subscribed
  freshUntil = 0
  state.phase = 'saving'
  try {
    const result = await setAccountCollectionSubscription(
      request.uid,
      request.kind,
      request.id,
      desired,
      request.controller.signal
    )
    if (!isCurrent(request)) return
    if (
      result?.id !== request.id ||
      result.subscribed !== desired ||
      typeof result.changed !== 'boolean'
    )
      throw new Error('收藏状态响应无效')
    state.subscribed = result.subscribed
    freshUntil = Date.now() + 60_000
    state.phase = 'ready'
  } catch (error) {
    if (!isCurrent(request)) return
    state.subscribed = null
    if (needsConsent(error)) {
      state.phase = 'permission'
      return
    }
    await read(request)
    if (isCurrent(request) && state.subscribed !== desired)
      notify('网易云暂未确认这次操作，请查看当前状态后再试。', 'error')
  }
}

// 请求签发当前账号的新授权，扫码选项仍需用户单独勾选。
function authorize(): void {
  void router.push({
    path: '/connect',
    query: { platform: 'netease', account: 'collections' },
  })
}

// 同一按钮按当前阶段进入扫码、读取重试或已授权的写入操作。
function activate(): void {
  if (state.phase === 'permission') authorize()
  else if (state.phase === 'failed' && active) void read(active)
  else void toggleSubscription()
}
</script>

<template>
  <!-- 详情操作区显示账号在线状态，加载期间保持按钮和位置稳定。 -->
  <BaseButton
    v-if="enabled"
    class="account-subscription clear-btn inline-flex min-h-[38px] min-w-[7rem] items-center justify-center gap-1.5 rounded-full px-3 text-xs font-bold focus-visible:outline-2 focus-visible:outline-offset-2"
    data-netease-collection-subscription
    :data-subscription-state="phase"
    :loading="phase === 'loading' || phase === 'saving'"
    :disabled="phase === 'ready' && !writing"
    :aria-label="phase === 'ready' || phase === 'saving' ? action : undefined"
    :aria-pressed="subscribed === null ? undefined : subscribed"
    :title="
      subscribed && writing ? (artist ? '取消关注' : '取消收藏') : undefined
    "
    @click="activate"
  >
    {{
      phase === 'permission'
        ? '授权' + action
        : phase === 'failed'
          ? '重试读取'
          : actionText
    }}
  </BaseButton>
</template>

<style scoped>
.account-subscription {
  margin: 0;
}
</style>
