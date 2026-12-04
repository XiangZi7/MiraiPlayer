<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onDeactivated,
  reactive,
  useId,
  watch,
} from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import PlatformLoginQr from '@/components/player/PlatformLoginQr.vue'
import {
  acceptCatalogAccount,
  advanceCatalogLogin,
  beginCatalogLogin,
  cancelCatalogLogin,
  catalogAccountDesktop,
  catalogAccounts,
  logoutCatalogAccount,
  refreshCatalogAccount,
  type CatalogAccountAction,
  type CatalogAccountMode,
  type CatalogAccountPlatform,
  type CatalogAccountProgress,
} from '@/services/player/catalog-account-session'
import { platformNames } from '@/services/player/catalog'
import { notify } from '@/services/notification'

const props = defineProps<{ platform: CatalogAccountPlatform }>()
const id = useId()
const modes = [
  { value: 'qq', label: 'QQ 扫码' },
  { value: 'wechat', label: '微信扫码' },
  { value: 'app', label: 'QQ 音乐 App' },
] as const
type LoginFlow = {
  platform: CatalogAccountPlatform
  id: string
  waitUntil: number
}
type ManualAction = Exclude<CatalogAccountAction, 'poll'>
const state = reactive({
  /** 用户本次选择的 QQ 音乐扫码方式。 */ mode: 'qq' as CatalogAccountMode,
  /** 咪咕发短信使用的本次手机号。 */ phone: '',
  /** 随提交或换流程清除的短信验证码。 */ code: '',
  /** 随提交或换挑战清除的图形验证码。 */ answer: '',
  /** 当前用于渲染验证码与后续验证的进度。 */ progress:
    null as CatalogAccountProgress | null,
  /** 平台返回或在本机生成的二维码图片。 */ qr: '',
  /** 扫码失败或到期后的可读状态，重开或切换扫码方式时清除。 */ qrFailure: '',
  /** 平台发码后才能向汽水提交收到的验证码。 */ smsSent: false,
  /** 当前向服务发送的明确操作，用于按钮反馈。 */ operation: '' as
    '' | 'read' | 'begin' | 'logout' | ManualAction,
  /** 平台声明的当前挑战失效时间，没返回时为空。 */ expiresAt: 0,
  /** 平台声明允许再次发码的绝对时间。 */ resendAt: 0,
  /** 使用绝对时间显示剩余秒数，休眠返回后不会多等待。 */ now: 0,
})
const account = computed(() => catalogAccounts[props.platform])
const name = computed(() => platformNames[props.platform])
const usesQr = computed(() => props.platform !== 'migu')
const scanApp = computed(() => {
  if (props.platform === 'qq')
    return { qq: 'QQ', wechat: '微信', app: 'QQ 音乐' }[state.mode]
  return props.platform === 'bilibili' ? '哔哩哔哩' : name.value
})
const phase = computed(() => state.progress?.status)
const qrPhase = computed(
  () => phase.value === 'waiting' || phase.value === 'scanned'
)
const qrVisible = computed(
  () => usesQr.value && (!phase.value || qrPhase.value)
)
const qrLoading = computed(
  () =>
    !state.qrFailure &&
    (state.operation === 'read' || state.operation === 'begin')
)
const qrMessage = computed(() => {
  if (state.qrFailure) return state.qrFailure
  if (phase.value === 'scanned')
    return `已扫码，请在${scanApp.value} App 内确认登录。`
  if (qrLoading.value) return '正在向音乐平台申请二维码…'
  return `请使用${scanApp.value} App 扫码，并在 App 内确认。`
})
const phoneValid = computed(() => /^1\d{10}$/.test(state.phone.trim()))
const codeValid = computed(() =>
  props.platform === 'migu'
    ? /^(?:\d{4}|\d{6})$/.test(state.code)
    : /^\d{6}$/.test(state.code)
)
const answerValid = computed(() => {
  const value = state.answer.trim()
  return state.progress?.imagePrompt === 'arithmetic'
    ? /^(?:\d|[1-9]\d)$/.test(value)
    : /^[\u4e00-\u9fff]{2,4}$/.test(value)
})
const remaining = computed(() =>
  Math.max(0, Math.ceil((state.expiresAt - state.now) / 1000))
)
const resendWait = computed(() =>
  Math.max(0, Math.ceil((state.resendAt - state.now) / 1000))
)
const canReceiveSms = computed(
  () => state.progress?.smsOptions.includes('sms') === true
)
const canSendSms = computed(
  () =>
    state.progress?.smsOptions.includes('up_sms') === true &&
    !!state.progress.upSmsPhone &&
    !!state.progress.upSmsText
)
const showActions = computed(
  () =>
    catalogAccountDesktop &&
    state.operation !== 'read' &&
    (!!account.value ||
      props.platform === 'migu' ||
      phase.value === 'sms_code' ||
      (phase.value === 'qr_sms' && canReceiveSms.value))
)
const actionClass =
  'account-action inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full border border-white/20 bg-white/5 px-3.5 text-xs font-semibold hover:bg-white/12 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-45'
const primaryClass =
  'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#181820] hover:bg-white/90 focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-45'
const inputClass =
  'min-h-9 min-w-0 rounded-[10px] border border-white/20 bg-black/20 px-3 text-sm text-white focus-visible:outline-2 focus-visible:outline-offset-1'

let flow: LoginFlow | undefined
let request: LoginFlow | undefined
let dialogRevision = 0
let pollTimer: ReturnType<typeof setTimeout> | undefined
let clockTimer: ReturnType<typeof setInterval> | undefined

// 切换 QQ 扫码方式时立即换码，旧事务即使正在取码也会被取消。
function selectMode(value: string): void {
  const mode = modes.find(option => option.value === value)
  if (
    !mode ||
    mode.value === state.mode ||
    state.operation === 'read' ||
    account.value
  )
    return
  state.mode = mode.value
  void start()
}

// 使用流程自己的平台与编号释放本次验证，忽略面板关闭后的释放回执。
function release(target: LoginFlow): void {
  void cancelCatalogLogin(target.platform, target.id).catch(() => {})
}

// 停止轮询并清除本次挑战，已经确认的账号不受影响。
function retire(cancel = true): void {
  const previous = flow
  flow = undefined
  request = undefined
  clearTimeout(pollTimer)
  if (cancel && previous) release(previous)
  state.code = ''
  state.answer = ''
  state.progress = null
  state.qr = ''
  state.smsSent = false
  state.operation = ''
  state.expiresAt = 0
}

// 原生命令只返回清洗过的提示。未识别的错误使用统一文案。
function readableError(error: unknown): string {
  const message = error instanceof Error ? error.message : error
  return typeof message === 'string' &&
    message.length <= 160 &&
    /^[\p{Script=Han}a-z\d .:，、。？！（）…·-]+$/iu.test(message)
    ? message
    : '账号操作未完成，请稍后重试。'
}

// 终止本次流程后，在共用扫码区域保留失败状态；手工验证继续使用全局通知。
function showUnavailable(message: string): void {
  retire()
  if (usesQr.value) state.qrFailure = message
  else notify(message, 'error')
}

// 原步骤的控件卸载后把焦点交给当前验证输入，等待扫码时保留其可读状态。
function focusStep(element: Element): void {
  if (!element.isConnected) return
  const dialog = element.closest('dialog')
  if (
    dialog?.contains(document.activeElement) &&
    document.activeElement !== dialog
  )
    return
  const target =
    element.querySelector<HTMLElement>(
      '[data-catalog-image-answer], [data-catalog-code], [data-catalog-phone], [data-platform-qr-status]'
    ) ??
    dialog?.querySelector<HTMLElement>(
      '[data-catalog-login-start]:not(:disabled), [data-catalog-login-logout]:not(:disabled)'
    )
  target?.focus({ preventScroll: true })
}

// 查询当前账号，所有扫码平台在未登录时自动生成二维码。
async function loadAccount(
  platform: CatalogAccountPlatform,
  revision: number
): Promise<void> {
  state.operation = 'read'
  try {
    await refreshCatalogAccount(platform)
  } catch (error) {
    if (revision === dialogRevision) showUnavailable(readableError(error))
    return
  } finally {
    if (revision === dialogRevision) state.operation = ''
  }
  if (revision === dialogRevision && !account.value && usesQr.value)
    await start()
}

// 模式卸载或离开页面时撤销旧流程，包括正等待启动的原生事务。
function resetPanel(): void {
  dialogRevision++
  clearInterval(clockTimer)
  retire()
  state.qrFailure = ''
  state.phone = ''
  state.mode = 'qq'
  state.resendAt = 0
}
watch(
  () => props.platform,
  platform => {
    resetPanel()
    if (catalogAccountDesktop) {
      clockTimer = setInterval(updateClock, 1_000)
      void loadAccount(platform, dialogRevision)
    }
  },
  { immediate: true, flush: 'sync' }
)
onDeactivated(resetPanel)
onBeforeUnmount(resetPanel)

// 超时兜底防止平台长期未返回期限时继续等待；有平台期限时使用其准确时间。
function updateClock(): void {
  state.now = Date.now()
  if (
    !flow ||
    state.now < Math.min(flow.waitUntil, state.expiresAt || Infinity)
  )
    return
  const expired = state.expiresAt > 0 && state.now >= state.expiresAt
  showUnavailable(expired ? '本次验证已过期。' : '登录等待超时。')
}

// 只在当前事务空闲时继续扫码轮询，手工输入验证码时暂停。
function schedulePoll(target: LoginFlow): void {
  clearTimeout(pollTimer)
  if (flow === target && qrPhase.value)
    pollTimer = setTimeout(() => {
      void advance('poll')
    }, 1_750)
}

// 二维码最多本地编码一次，向下一个验证步骤时清除上一轮的敏感表单。
async function showProgress(
  target: LoginFlow,
  progress: CatalogAccountProgress,
  action: CatalogAccountAction | 'begin'
): Promise<void> {
  if (flow !== target) return
  if (progress.status === 'expired' || progress.status === 'failed') {
    showUnavailable(
      progress.status === 'expired' ? '本次验证已过期。' : '平台未确认登录。'
    )
    return
  }
  if (progress.status === 'confirmed') {
    acceptCatalogAccount(target.platform, progress)
    retire(false)
    state.phone = ''
    state.resendAt = 0
    notify('已连接' + platformNames[target.platform] + '账号。')
    return
  }

  if (progress.status === 'waiting' || progress.status === 'scanned') {
    let image = progress.qrImage
    if (!image && !state.qr && progress.qrUrl) {
      const { renderSVG } = await import('uqr')
      image =
        'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(renderSVG(progress.qrUrl, { border: 4 }))
    }
    if (flow !== target) return
    if (image) state.qr = image
    if (action === 'begin' && !state.qr)
      throw new Error('平台没有返回可用的二维码。')
  } else state.qr = ''

  if (progress.status === 'image' && (!progress.image || !progress.imagePrompt))
    throw new Error('平台没有返回可用的图形验证码。')
  if (progress.status === 'qr_sms' && !progress.smsOptions.length)
    throw new Error('平台没有返回可用的短信验证方式。')

  state.now = Date.now()
  if (progress.expiresAt !== undefined) state.expiresAt = progress.expiresAt
  if (progress.retryAfterSeconds !== undefined)
    state.resendAt = state.now + progress.retryAfterSeconds * 1000
  else if (progress.status !== phase.value) state.resendAt = 0
  if (action === 'send_sms') state.smsSent = true
  state.progress = progress
  state.code = ''
  state.answer = ''
  updateClock()
}

// 发起本次扫码或用户提交的短信验证，先分配事务编号供取消使用。
async function start(): Promise<void> {
  const platform = props.platform
  if (
    !catalogAccountDesktop ||
    account.value ||
    (state.operation && !(platform === 'qq' && state.operation === 'begin')) ||
    (platform === 'migu' && (!phoneValid.value || resendWait.value > 0))
  )
    return
  retire()
  state.qrFailure = ''
  state.now = Date.now()
  const target = {
    platform,
    id: crypto.randomUUID(),
    waitUntil: state.now + 5 * 60_000,
  }
  flow = target
  request = target
  state.operation = 'begin'
  try {
    const fields = { flowId: target.id }
    const progress = await beginCatalogLogin(
      platform === 'qq'
        ? { ...fields, platform, mode: state.mode }
        : platform === 'migu'
          ? { ...fields, platform, phone: state.phone.trim() }
          : { ...fields, platform }
    )
    if (flow !== target) {
      release(target)
      return
    }
    await showProgress(target, progress, 'begin')
  } catch (error) {
    if (flow === target) showUnavailable(readableError(error))
  } finally {
    if (request === target) {
      request = undefined
      state.operation = ''
      schedulePoll(target)
    }
  }
}

// 当前流程同一时刻只执行一个动作，短信与图形验证码尝试失败时保留可重试步骤。
async function advance(action: CatalogAccountAction): Promise<void> {
  const target = flow
  if (!target || request || state.operation) return
  if (
    (action === 'submit_sms' && !codeValid.value) ||
    (action === 'submit_image' && !answerValid.value)
  )
    return
  if (action === 'send_sms' && !canReceiveSms.value) return
  if (
    (action === 'send_sms' || action === 'refresh_image') &&
    resendWait.value > 0
  )
    return
  if (action === 'verify_up_sms' && !canSendSms.value) return
  request = target
  if (action !== 'poll') state.operation = action
  const fields =
    action === 'submit_sms'
      ? { code: state.code }
      : action === 'submit_image'
        ? { answer: state.answer.trim() }
        : undefined
  try {
    await showProgress(
      target,
      await advanceCatalogLogin(target.platform, target.id, action, fields),
      action
    )
  } catch (error) {
    if (flow !== target) return
    if (action === 'poll') showUnavailable(readableError(error))
    else {
      if (action === 'submit_sms') state.code = ''
      else if (action === 'submit_image') state.answer = ''
      notify(readableError(error), 'error')
    }
  } finally {
    if (request === target) {
      request = undefined
      state.operation = ''
      schedulePoll(target)
    }
  }
}

// 用户主动退出当前平台，只有原生确认后才从页面清除已连接状态。
async function logout(): Promise<void> {
  const platform = props.platform
  if (!account.value || state.operation) return
  const revision = dialogRevision
  state.operation = 'logout'
  try {
    await logoutCatalogAccount(platform)
  } catch (error) {
    if (revision === dialogRevision) notify(readableError(error), 'error')
    return
  } finally {
    if (revision === dialogRevision) state.operation = ''
  }
  if (revision === dialogRevision && usesQr.value) await start()
}
</script>

<template>
  <!-- 平台连接弹窗统一负责标题、关闭和滚动；此区只显示当前账号及验证步骤。 -->
  <section class="catalog-account-login min-w-0">
    <div
      class="min-h-24"
      :aria-busy="state.operation === 'read' || qrLoading"
      :data-catalog-phase="phase"
    >
      <Transition
        name="account-content"
        mode="out-in"
        @after-enter="focusStep"
      >
        <p
          v-if="!catalogAccountDesktop"
          key="desktop"
          class="text-sm text-white/75"
        >
          请在 MiraiPlayer 桌面版连接平台账号。
        </p>
        <div
          v-else-if="account"
          key="account"
          class="grid gap-1.5"
          data-catalog-account
        >
          <strong
            class="truncate text-sm"
            :title="account.name"
            >{{ account.name || name + '用户' }}</strong
          >
          <span class="text-xs break-all text-white/70"
            >UID {{ account.uid }}</span
          >
        </div>
        <div
          v-else-if="qrVisible"
          key="qr"
          class="grid gap-3"
        >
          <SlidingTabs
            v-if="platform === 'qq'"
            kind="segment"
            role="group"
            aria-label="扫码方式"
            data-catalog-methods
            arrow-navigation
            class="set-seg inline-flex w-fit max-w-full flex-wrap"
            :model-value="state.mode"
            :options="modes"
            :disabled="state.operation === 'read'"
            @update:model-value="selectMode"
          />
          <div data-catalog-login-status>
            <PlatformLoginQr
              :src="state.qr"
              alt="本次登录二维码"
              data-catalog-qr
              :message="qrMessage"
              :loading="qrLoading"
              :failed="!!state.qrFailure"
            />
            <p
              v-if="state.qr && state.expiresAt"
              class="mt-1 text-center text-xs text-white/65"
            >
              剩 {{ remaining }} 秒
            </p>
          </div>
        </div>
        <div
          v-else-if="state.operation === 'read'"
          key="read"
          class="grid min-h-28 place-items-center text-sm text-white/70"
          role="status"
        >
          正在读取账号…
        </div>
        <form
          v-else-if="phase === 'image'"
          key="image"
          :id="id + '-image'"
          class="grid gap-2.5"
          @submit.prevent="advance('submit_image')"
        >
          <img
            :src="state.progress?.image"
            alt="平台图形验证码"
            class="max-h-36 max-w-full justify-self-start rounded-lg bg-white object-contain"
            data-catalog-image
          />
          <label class="grid gap-1.5 text-sm text-white/80">
            {{
              state.progress?.imagePrompt === 'arithmetic'
                ? '请输入图中算式的结果'
                : '请输入图中的汉字'
            }}
            <input
              v-model="state.answer"
              data-catalog-image-answer
              :class="inputClass"
              :inputmode="
                state.progress?.imagePrompt === 'arithmetic'
                  ? 'numeric'
                  : 'text'
              "
              :disabled="!!state.operation"
              maxlength="12"
              autocomplete="off"
            />
          </label>
          <p
            v-if="state.progress?.remainingAttempts !== undefined"
            class="text-xs text-white/65"
          >
            剩余 {{ state.progress.remainingAttempts }} 次验证机会
          </p>
        </form>
        <section
          v-else-if="phase === 'sms_code' || phase === 'qr_sms'"
          key="sms"
          class="grid gap-4 text-sm text-white/80"
        >
          <p v-if="state.progress?.maskedPhone">
            验证号码 {{ state.progress.maskedPhone }}
          </p>
          <form
            v-if="phase === 'sms_code' || (canReceiveSms && state.smsSent)"
            :id="id + '-sms'"
            class="grid gap-1.5"
            @submit.prevent="advance('submit_sms')"
          >
            <label class="grid gap-1.5">
              短信验证码
              <input
                v-model.trim="state.code"
                data-catalog-code
                :class="inputClass"
                inputmode="numeric"
                maxlength="6"
                autocomplete="one-time-code"
                :disabled="!!state.operation"
              />
            </label>
            <p
              v-if="state.progress?.remainingAttempts !== undefined"
              class="text-xs text-white/65"
            >
              剩余 {{ state.progress.remainingAttempts }} 次验证机会
            </p>
          </form>
          <div
            v-if="phase === 'qr_sms' && canSendSms"
            class="grid gap-2 rounded-xl border border-white/15 bg-white/5 p-3"
          >
            <p>
              用已绑定的手机号向
              <strong class="break-all">{{
                state.progress?.upSmsPhone
              }}</strong>
              发送
              <strong class="break-all">{{
                state.progress?.upSmsText
              }}</strong>，然后确认。
            </p>
            <BaseButton
              :class="actionClass"
              class="justify-self-start"
              data-catalog-action="verify_up_sms"
              :loading="state.operation === 'verify_up_sms'"
              :disabled="!!state.operation"
              @click="advance('verify_up_sms')"
              >我已发送</BaseButton
            >
          </div>
        </section>
        <form
          v-else
          key="start"
          class="grid gap-3"
          @submit.prevent="start"
        >
          <label class="grid gap-1.5 text-sm text-white/80">
            中国大陆手机号
            <input
              v-model.trim="state.phone"
              data-catalog-phone
              type="tel"
              inputmode="numeric"
              maxlength="11"
              :class="inputClass"
              :disabled="!!state.operation"
              autocomplete="tel-national"
              placeholder="输入 11 位手机号"
            />
          </label>
        </form>
      </Transition>
    </div>
    <footer
      v-if="showActions"
      class="panel-actions flex flex-wrap items-center gap-2"
    >
      <span
        v-if="phase && state.expiresAt"
        class="mr-auto text-xs whitespace-nowrap text-white/65"
        >剩 {{ remaining }} 秒</span
      >
      <BaseButton
        v-if="account"
        :class="actionClass"
        data-catalog-login-logout
        :loading="state.operation === 'logout'"
        :disabled="!!state.operation"
        @click="logout"
        >退出桌面账号</BaseButton
      >
      <template v-else>
        <BaseButton
          v-if="platform === 'migu' && (phase || state.operation === 'begin')"
          :class="actionClass"
          data-catalog-login-stop
          @click="retire()"
          >停止验证</BaseButton
        >
        <BaseButton
          v-if="platform === 'migu' && !phase"
          :class="primaryClass"
          data-catalog-login-start
          :loading="state.operation === 'begin'"
          :disabled="!!state.operation || !phoneValid || resendWait > 0"
          @click="start"
        >
          {{ resendWait > 0 ? resendWait + ' 秒后可再发' : '发送验证码' }}
        </BaseButton>
        <template v-else-if="phase === 'image'">
          <BaseButton
            :class="actionClass"
            data-catalog-action="refresh_image"
            :disabled="!!state.operation || resendWait > 0"
            :loading="state.operation === 'refresh_image'"
            @click="advance('refresh_image')"
          >
            {{ resendWait > 0 ? resendWait + ' 秒后可换' : '换一张' }}
          </BaseButton>
          <BaseButton
            :class="primaryClass"
            type="submit"
            :form="id + '-image'"
            data-catalog-action="submit_image"
            :disabled="!answerValid || !!state.operation"
            :loading="state.operation === 'submit_image'"
            >提交图形验证码</BaseButton
          >
        </template>
        <template v-else>
          <BaseButton
            v-if="phase === 'qr_sms' && canReceiveSms"
            :class="actionClass"
            data-catalog-action="send_sms"
            :disabled="!!state.operation || resendWait > 0"
            :loading="state.operation === 'send_sms'"
            @click="advance('send_sms')"
          >
            {{
              resendWait > 0
                ? resendWait + ' 秒后可再发'
                : state.smsSent
                  ? '重新发送'
                  : '发送验证码'
            }}
          </BaseButton>
          <BaseButton
            v-if="phase === 'sms_code' || (canReceiveSms && state.smsSent)"
            :class="primaryClass"
            type="submit"
            :form="id + '-sms'"
            data-catalog-action="submit_sms"
            :disabled="!codeValid || !!state.operation"
            :loading="state.operation === 'submit_sms'"
            >验证短信</BaseButton
          >
        </template>
      </template>
    </footer>
  </section>
</template>

<style scoped>
.catalog-account-login .panel-actions {
  margin-top: 12px;
  padding-inline: 0;
}
:global(.liquid-win .catalog-account-login .account-action) {
  border-color: rgb(255 255 255 / 34%);
  background: linear-gradient(
    150deg,
    rgb(255 255 255 / 17%),
    rgb(255 255 255 / 4%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 25%);
}
.account-content-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .account-content-enter-active,
  .account-content-leave-active {
    transition: opacity 160ms ease;
  }
  .account-content-enter-from,
  .account-content-leave-to {
    opacity: 0;
  }
  :global(.calm .catalog-account-login .account-content-enter-active),
  :global(.calm .catalog-account-login .account-content-leave-active) {
    transition: none;
  }
}
</style>
