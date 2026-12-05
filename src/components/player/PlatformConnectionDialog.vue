<script setup lang="ts">
import {
  computed,
  nextTick,
  reactive,
  toRefs,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import type { MusicPlatform } from '@/api'
import type { QrLoginProfile, QrLoginScopes, QrScanPreview } from '@/api/auth'
import type { LoginViewStatus } from '@/services/platform-login'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import PlatformIcon from '@/components/player/PlatformIcon.vue'
import PlatformQrLogin from '@/components/player/PlatformQrLogin.vue'
import PlatformFavoriteLogin from '@/components/player/PlatformFavoriteLogin.vue'
import CatalogAccountLogin from '@/components/player/CatalogAccountLogin.vue'
import { platformNames } from '@/services/player/catalog'
import {
  catalogAccountPlatforms,
  type CatalogAccountPlatform,
} from '@/services/player/catalog-account-session'

type Mode = 'profile' | 'login' | 'favorites' | 'catalog'
const props = withDefaults(
  defineProps<{
    platform: MusicPlatform | null
    busy?: boolean
    error?: string
    initialValue?: string
    initialMode?: Mode
    authorizationPurpose?: 'library' | 'collections' | 'comments'
    optionsOpen?: boolean
    accountSupported?: boolean
    loginSupported?: boolean
    loginStatus?: LoginViewStatus
    loginQrCodeUrl?: string
    loginError?: string
    loginProfile?: QrLoginProfile | null
    loginScanPreview?: QrScanPreview | null
    signedInAccount?: QrLoginProfile | null
    requestedScopes?: QrLoginScopes
    grantedScopes?: QrLoginScopes
    commentsOutcome?: 'granted' | 'missing'
  }>(),
  {
    busy: false,
    error: '',
    initialValue: '',
    initialMode: 'profile',
    loginSupported: false,
    loginStatus: 'idle',
    loginQrCodeUrl: '',
    loginError: '',
    loginProfile: null,
  }
)
const open = defineModel<boolean>({ default: false })
const emit = defineEmits<{
  profile: [input: string]
  startLogin: []
  modeChange: [mode: Mode]
  clearError: []
  refreshLogin: []
  finishAuthorization: []
}>()
const id = useId()
const titleId = `${id}-title`
const descriptionId = `${id}-description`
const errorId = `${id}-error`
const inputId = `${id}-profile`
const closeId = `${id}-close`
const scopeId = `${id}-scopes`
const actionsId = `${id}-actions`
const profileField = useTemplateRef<HTMLInputElement>('profileField')
const platformLabel = computed(() =>
  props.platform ? platformNames[props.platform] : '音乐平台'
)
const profileSupported = computed(
  () => props.platform === 'netease' || props.platform === 'kuwo'
)
const favoritePlatform = computed(() =>
  props.accountSupported &&
  (props.platform === 'kuwo' || props.platform === 'kugou')
    ? props.platform
    : null
)
const catalogPlatform = computed<CatalogAccountPlatform | null>(() =>
  props.accountSupported
    ? (catalogAccountPlatforms.find(platform => props.platform === platform) ??
      null)
    : null
)

// 连接方式按实际平台能力显示，只有一种时省略选择器。
const availableModes = computed(() =>
  (
    [
      {
        value: 'login',
        label: props.signedInAccount ? '登录状态' : '登录平台',
        available: props.loginSupported,
      },
      {
        value: 'profile',
        label: '主页链接',
        available: profileSupported.value,
      },
      {
        value: 'favorites',
        label: '播放与收藏',
        available: !!favoritePlatform.value,
      },
    ] as const
  ).filter(item => item.available)
)
const disclosureClass =
  'connection-disclosure-toggle flex min-h-11 flex-[1_1_9rem] flex-row-reverse items-center justify-between gap-2 rounded-[12px] border px-3 py-2 text-left text-xs font-semibold text-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80'
const preferredMode = computed<Mode>(() => {
  if (catalogPlatform.value) return 'catalog'
  return (
    availableModes.value.find(item => item.value === props.initialMode)
      ?.value ??
    availableModes.value[0]?.value ??
    'login'
  )
})
// 根据登录用途和当前账号状态说明弹窗能完成的操作。
const methodDescription = computed(() => {
  if (props.authorizationPurpose === 'comments' && state.mode === 'login')
    return '扫码开通评论权限，用网易云账号发表评论、回复和点赞。'
  if (props.signedInAccount && state.mode === 'login')
    return '查看账号权限或更换账号。'
  if (catalogPlatform.value) return '连接后的账号仅用于本次桌面会话。'
  if (favoritePlatform.value) return '选择收藏同步，或关联平台公开资料。'
  if (!props.loginSupported) return '通过个人主页关联公开资料与歌单。'
  return profileSupported.value
    ? '选择连接方式，关联公开资料与歌单。'
    : '扫码关联你的音乐账号。'
})

const scopeStatus = {
  granted: { label: '已授权', tone: 'bg-emerald-300/12 text-emerald-200' },
  pending: { label: '待确认', tone: 'bg-amber-200/12 text-amber-100' },
  ungranted: { label: '未授权', tone: 'bg-white/7 text-white/65' },
} as const

const scopeDetails = [
  {
    key: 'history',
    label: '最近播放',
    description: '在音乐库读取网易云最近播放',
  },
  {
    key: 'library',
    label: '账号歌单',
    description: '查看账号歌单和修改自己创建的歌单',
  },
  {
    key: 'collections',
    label: '收藏与关注',
    description: '管理网易云专辑收藏和艺人关注',
  },
  {
    key: 'comments',
    label: '评论互动',
    description: '使用网易云账号发表评论、回复和点赞',
  },
] as const

// 扫码期间只显示本次申请的进度，授权状态以已确认的账号为准。
const scopes = computed(() => {
  const confirmed =
    !!props.signedInAccount || props.loginStatus === 'authorized'
  const awaitingConfirmation =
    props.loginStatus === 'waiting' || props.loginStatus === 'scanned'
  return scopeDetails
    .filter(option => props.requestedScopes?.[option.key])
    .map(option => {
      const granted = confirmed && props.grantedScopes?.[option.key] === true
      const pending = !confirmed && awaitingConfirmation
      return {
        ...option,
        granted,
        pending,
        badge: granted
          ? scopeStatus.granted
          : pending
            ? scopeStatus.pending
            : scopeStatus.ungranted,
      }
    })
})
// 折叠时展示授权进度，方便已登录用户找到缺少的权限。
const scopesSummary = computed(() => {
  const granted = scopes.value.filter(option => option.granted).length
  const pending = scopes.value.filter(option => option.pending).length
  return [
    granted ? `已授权 ${granted} 项` : '尚未授权',
    pending ? `${pending} 项待确认` : '',
  ]
    .filter(Boolean)
    .join(' · ')
})
const retryLogin = computed(
  () =>
    props.platform === 'netease' &&
    (props.commentsOutcome === 'missing' ||
      props.loginStatus === 'error' ||
      props.loginStatus === 'expired')
)

// 响应式状态
const state = reactive({
  // 当前选中的连接方式。
  mode: 'profile' as Mode,
  // 用户填写的个人主页链接或 UID，不保存账号密码。
  draft: '',
  // 控制只读的网易云授权详情，默认折叠以保留扫码空间。
  scopeOpen: false,
  // 次级操作只在用户展开或走专门入口时显示。
  actionsOpen: false,
})
const { mode, draft } = toRefs(state)

watch(
  () => state.mode,
  value => emit('modeChange', value)
)
// 打开连接弹窗时恢复初始方式，并折叠授权详情。
watch(
  [open, () => props.platform],
  ([visible]) => {
    if (!visible) return
    state.mode = preferredMode.value
    state.draft = props.initialValue
    state.scopeOpen = false
    state.actionsOpen = !!props.optionsOpen && !props.authorizationPurpose
    emit('clearError')
  },
  { immediate: true }
)
// 已展开时从头像菜单指定连接方式，不丢弃用户已填写的主页草稿。
watch(preferredMode, value => {
  if (open.value) state.mode = value
})
watch(() => props.authorizationPurpose, closeActionsForAuthorization)
// 在弹窗内进入指定账号选项时，只打开对应分组。
watch(
  () => props.optionsOpen,
  expanded => {
    if (open.value && expanded && !props.authorizationPurpose) {
      state.scopeOpen = false
      state.actionsOpen = true
    }
  }
)
watch(
  [open, () => state.mode],
  async ([visible]) => {
    if (!visible) return
    emit('clearError')
    await nextTick()
    const active = document.activeElement
    if (
      open.value &&
      state.mode === 'profile' &&
      profileSupported.value &&
      !active?.closest('[data-platform-connection-mode]')
    )
      profileField.value?.focus()
  },
  { flush: 'post' }
)

// 只切换当前平台有接入能力的登录方式。
function selectMode(value: string): void {
  const option = availableModes.value.find(item => item.value === value)
  if (option && !props.busy) state.mode = option.value
}

// 账号操作和扫码授权共用展开区域，第二次点同一项可以收起。
function toggleDisclosure(section: 'actions' | 'scopes'): void {
  const next = section === 'actions' ? !state.actionsOpen : !state.scopeOpen
  state.actionsOpen = next && section === 'actions'
  state.scopeOpen = next && section === 'scopes'
}

// 从账号选项进入扫码时收起操作区，焦点回到仍然可用的开关。
function closeActionsForAuthorization(): void {
  if (!open.value || !props.authorizationPurpose) return
  if (document.getElementById(actionsId)?.contains(document.activeElement)) {
    document.getElementById(actionsId + '-toggle')?.focus()
  }
  state.actionsOpen = false
}

// 重新选择同一项定向授权时，父级的授权类型可以保持原值。
async function finishAccountAction(event: MouseEvent): Promise<void> {
  if (
    !(event.target instanceof Element) ||
    !event.target.closest('button, a[href]')
  )
    return
  await nextTick()
  closeActionsForAuthorization()
}

// 启动新扫码前把焦点移到稳定控件，避免账号卡片切换时丢失焦点。
function startLogin(): void {
  const target =
    document.getElementById(`${scopeId}-toggle`) ??
    document.getElementById(closeId)
  target?.focus()
  emit('startLogin')
}

// 提交当前平台支持的公开主页或 UID。
function submitProfile(): void {
  if (props.busy || !profileSupported.value || !state.draft.trim()) return
  emit('profile', state.draft.trim())
}

// 资料表单在过渡后仍保持原来的输入焦点，其他模式保留所选连接方式的键盘焦点。
function focusProfile(element: Element): void {
  if (
    open.value &&
    state.mode === 'profile' &&
    !element.closest('dialog')?.contains(document.activeElement)
  ) {
    profileField.value?.focus()
  }
}
</script>

<template>
  <BaseDialog
    id="platform-connection-dialog"
    v-model="open"
    class="connection-dialog"
    :labelled-by="titleId"
    :described-by="descriptionId"
  >
    <header
      class="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-5 py-4"
    >
      <div class="flex min-w-0 items-center gap-3">
        <PlatformIcon
          v-if="platform"
          :platform="platform"
        />
        <div class="min-w-0">
          <h2
            :id="titleId"
            class="m-0 text-[17px] font-extrabold break-words"
          >
            {{
              authorizationPurpose === 'comments' && mode === 'login'
                ? '网易云评论授权'
                : signedInAccount && mode === 'login'
                  ? `${platformLabel}账号`
                  : `连接${platformLabel}`
            }}
          </h2>
          <p
            :id="descriptionId"
            class="m-0 mt-1 text-[12px] leading-relaxed text-white/60"
          >
            {{ methodDescription }}
          </p>
        </div>
      </div>
      <BaseButton
        :id="closeId"
        icon="x"
        class="grid size-8 shrink-0 place-items-center rounded-full bg-white/5 text-white/70 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-white/60"
        aria-label="关闭连接弹窗"
        @click="open = false"
      />
    </header>

    <!-- 所有平台共用一个滚动区，窄窗内可以继续滚到当前方式的最后一步。 -->
    <div
      class="panel-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4"
    >
      <SlidingTabs
        v-if="!catalogPlatform && availableModes.length > 1"
        :model-value="mode"
        :options="availableModes"
        :disabled="busy"
        arrow-navigation
        kind="segment"
        class="set-seg inline-flex w-fit max-w-full shrink-0 flex-wrap"
        role="group"
        aria-label="连接方式"
        data-platform-connection-mode
        @update:model-value="selectMode"
      />

      <!-- 账号操作与授权详情按需展开，留出扫码区域。 -->
      <div
        v-if="$slots.actions || (mode === 'login' && scopes.length)"
        class="grid shrink-0"
      >
        <div class="flex flex-wrap gap-2">
          <BaseButton
            v-if="$slots.actions"
            :id="actionsId + '-toggle'"
            icon="chevron-right"
            :class="disclosureClass"
            data-platform-options-toggle
            :aria-controls="actionsId"
            :aria-expanded="state.actionsOpen"
            @click="toggleDisclosure('actions')"
            >账号选项</BaseButton
          >
          <BaseButton
            v-if="mode === 'login' && scopes.length"
            :id="scopeId + '-toggle'"
            icon="chevron-right"
            :class="disclosureClass"
            data-platform-scope-toggle
            :aria-controls="scopeId"
            :aria-expanded="state.scopeOpen"
            @click="toggleDisclosure('scopes')"
          >
            <span class="flex min-w-0 flex-col gap-0.5">
              <span>授权详情</span>
              <span
                class="text-[11px] leading-snug font-normal text-white/65"
                >{{ scopesSummary }}</span
              >
            </span>
          </BaseButton>
        </div>

        <div class="grid">
          <Transition name="connection-section">
            <div
              v-if="$slots.actions"
              v-show="state.actionsOpen"
              :id="actionsId"
              role="group"
              :aria-labelledby="actionsId + '-toggle'"
              :inert="!state.actionsOpen"
              class="col-start-1 row-start-1 mt-2 flex flex-wrap items-center gap-2 self-start rounded-[12px] border border-white/10 p-2.5"
              @click="finishAccountAction"
            >
              <slot name="actions" />
            </div>
          </Transition>

          <!-- 只读展示本次申请的权限和平台确认的结果。 -->
          <Transition name="connection-section">
            <ul
              v-if="scopes.length"
              v-show="mode === 'login' && state.scopeOpen"
              :id="scopeId"
              :aria-labelledby="scopeId + '-toggle'"
              :inert="mode !== 'login' || !state.scopeOpen"
              class="connection-scope-list col-start-1 row-start-1 m-0 mt-2 list-none self-start rounded-[14px] border px-3"
            >
              <li
                v-for="option in scopes"
                :key="option.key"
                class="flex min-h-12 flex-col justify-center border-b border-white/10 py-2 last:border-b-0"
              >
                <span
                  class="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
                >
                  <span class="text-xs font-semibold text-white/95">{{
                    option.label
                  }}</span>
                  <span
                    :data-platform-scope-status="option.key"
                    class="rounded-full px-2 py-0.5 text-[11px] leading-tight font-medium"
                    :class="option.badge.tone"
                  >
                    {{ option.badge.label }}
                  </span>
                </span>
                <span class="mt-0.5 text-xs leading-relaxed text-white/65">{{
                  option.description
                }}</span>
              </li>
            </ul>
          </Transition>
        </div>
      </div>

      <Transition
        name="connection-method"
        mode="out-in"
        @after-enter="focusProfile"
      >
        <form
          v-if="mode === 'profile' && profileSupported"
          key="profile"
          @submit.prevent="submitProfile"
        >
          <label
            :for="inputId"
            class="mb-2 block text-[12px] font-bold text-white/75"
            >个人主页链接或 UID</label
          >
          <input
            :id="inputId"
            ref="profileField"
            v-model="draft"
            class="w-full rounded-[12px] border border-white/15 bg-black/15 px-3.5 py-3 text-[13px] text-white outline-none placeholder:text-white/35 focus:border-white/45"
            type="text"
            placeholder="粘贴个人主页链接，或输入数字 UID"
            autocomplete="off"
            :disabled="busy"
            :aria-invalid="!!error"
            :aria-describedby="error ? errorId : undefined"
            @input="emit('clearError')"
          />
          <p class="mt-2 mb-0 text-[11.5px] leading-relaxed text-white/55">
            只读取公开资料与歌单，不需要填写账号密码。
          </p>
          <p
            v-if="error"
            :id="errorId"
            role="alert"
            class="mt-3 mb-0 text-[12px] leading-relaxed text-red-300"
          >
            {{ error }}
          </p>
          <div class="mt-4 flex flex-wrap justify-end gap-2">
            <BaseButton
              class="min-h-9 rounded-full border border-white/15 px-4 text-[12px] font-bold text-white/75"
              @click="open = false"
              >取消</BaseButton
            >
            <BaseButton
              type="submit"
              class="flex min-h-9 items-center justify-center gap-2 rounded-full border-0 bg-white px-5 text-[12px] font-extrabold text-[#121218] disabled:opacity-40"
              :disabled="!draft.trim()"
              :loading="busy"
              >{{ busy ? '正在读取…' : '读取资料与歌单' }}</BaseButton
            >
          </div>
        </form>

        <PlatformFavoriteLogin
          v-else-if="open && mode === 'favorites' && favoritePlatform"
          :key="favoritePlatform"
          :platform="favoritePlatform"
        />

        <CatalogAccountLogin
          v-else-if="open && mode === 'catalog' && catalogPlatform"
          :key="catalogPlatform"
          :platform="catalogPlatform"
        />

        <div
          v-else-if="open && mode === 'login' && signedInAccount"
          key="signed-in"
          data-platform-signed-in
          class="connection-scope-list flex flex-wrap items-center justify-between gap-2.5 rounded-[14px] border p-3"
        >
          <div class="min-w-0">
            <p
              class="m-0 flex items-center gap-1.5 text-xs font-semibold text-emerald-200"
            >
              <span
                class="size-1.5 shrink-0 rounded-full bg-current"
                aria-hidden="true"
              />已登录
            </p>
            <p class="mt-1 mb-0 text-sm break-words text-white/95">
              {{ signedInAccount.displayName }}
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <BaseButton
              v-if="scopes.some(option => !option.granted)"
              class="min-h-9 rounded-full border border-white/15 px-4 text-xs font-semibold hover:bg-white/10"
              @click="startLogin"
              >扫码更新授权</BaseButton
            >
            <BaseButton
              class="min-h-9 rounded-full border border-white/15 px-4 text-xs font-semibold hover:bg-white/10"
              @click="startLogin"
              >更换账号</BaseButton
            >
          </div>
        </div>

        <div
          v-else-if="open && mode === 'login' && loginSupported"
          key="login"
        >
          <PlatformQrLogin
            :platform="platform"
            :status="loginStatus"
            :qr-code-url="loginQrCodeUrl"
            :error="loginError || error"
            :profile="loginProfile"
            :scan-preview="loginScanPreview"
            :busy="busy"
            :comments-outcome="commentsOutcome"
            :retry-available="retryLogin"
            @profile="emit('profile', $event)"
          />
        </div>
      </Transition>
    </div>
    <Transition name="connection-section">
      <div
        v-if="mode === 'login' && (commentsOutcome === 'granted' || retryLogin)"
        class="panel-actions flex flex-wrap items-center justify-end gap-2"
      >
        <BaseButton
          v-if="commentsOutcome === 'granted'"
          data-platform-authorization-done
          class="min-h-9 rounded-full bg-white px-5 text-xs font-bold text-[#121218] hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
          @click="emit('finishAuthorization')"
          >完成</BaseButton
        >
        <BaseButton
          v-else
          class="min-h-9 rounded-full bg-white px-5 text-xs font-bold text-[#121218] hover:bg-white/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
          @click="emit('refreshLogin')"
          >重新扫码</BaseButton
        >
      </div>
    </Transition>
  </BaseDialog>
</template>

<style scoped>
.connection-dialog[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.glass-win .connection-dialog {
  border-color: rgb(255 255 255 / 18%);
  background: rgb(25 25 33 / 91%);
  backdrop-filter: blur(18px);
}

.liquid-win .connection-dialog {
  border-color: rgb(255 255 255 / 36%);
  background: linear-gradient(145deg, rgb(58 57 73 / 90%), rgb(21 22 31 / 89%));
  backdrop-filter: blur(16px) saturate(1.4);
  box-shadow:
    inset 0 1px 1px #ffffff55,
    0 20px 72px #0007;
}

.connection-disclosure-toggle,
.connection-scope-list {
  border-color: rgb(255 255 255 / 12%);
  background: rgb(255 255 255 / 4%);
}

.liquid-win .connection-disclosure-toggle,
.liquid-win .connection-scope-list {
  border-color: rgb(255 255 255 / 22%);
  background: linear-gradient(
    165deg,
    rgb(255 255 255 / 12%),
    rgb(255 255 255 / 3%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 14%);
}

.connection-disclosure-toggle:hover,
.connection-disclosure-toggle[aria-expanded='true'] {
  border-color: rgb(255 255 255 / 30%);
}

.connection-disclosure-toggle[aria-expanded='true'] :deep(svg) {
  transform: rotate(90deg);
}

@media (prefers-reduced-motion: no-preference) {
  .connection-disclosure-toggle :deep(svg) {
    transition: transform 150ms ease;
  }
  .connection-method-enter-active,
  .connection-method-leave-active,
  .connection-section-enter-active,
  .connection-section-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }

  .connection-method-enter-from,
  .connection-method-leave-to,
  .connection-section-enter-from,
  .connection-section-leave-to {
    opacity: 0;
    transform: translateY(-3px);
  }
  .connection-method-leave-active,
  .connection-section-leave-active {
    pointer-events: none;
  }

  .calm .connection-disclosure-toggle :deep(svg),
  .calm .connection-method-enter-active,
  .calm .connection-method-leave-active,
  .calm .connection-section-enter-active,
  .calm .connection-section-leave-active {
    transition: none;
  }
}
</style>
