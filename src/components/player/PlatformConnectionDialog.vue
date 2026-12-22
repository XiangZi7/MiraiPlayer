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
import type { QrLoginProfile, QrScanPreview } from '@/api/auth'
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
    accountSupported?: boolean
    loginSupported?: boolean
    loginStatus?: LoginViewStatus
    loginSyncProgress?: string
    loginQrCodeUrl?: string
    loginError?: string
    loginProfile?: QrLoginProfile | null
    loginScanPreview?: QrScanPreview | null
    loginReconnecting?: boolean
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
  modeChange: [mode: Mode]
  clearError: []
  retry: []
}>()
const id = useId()
const titleId = `${id}-title`
const descriptionId = `${id}-description`
const errorId = `${id}-error`
const inputId = `${id}-profile`
const closeId = `${id}-close`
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
        label: props.platform === 'kugou' ? '资料与歌单' : '登录平台',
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
const preferredMode = computed<Mode>(() => {
  if (catalogPlatform.value) return 'catalog'
  return (
    availableModes.value.find(item => item.value === props.initialMode)
      ?.value ??
    availableModes.value[0]?.value ??
    'login'
  )
})
// 根据当前连接方式分别说明歌单的本地保存和桌面收藏授权。
const methodDescription = computed(() => {
  if (catalogPlatform.value) return '连接后的账号仅用于本次桌面会话。'
  if (props.platform === 'kugou')
    return favoritePlatform.value && state.mode === 'favorites'
      ? '在「播放与收藏」中选择酷狗标准版或概念版。'
      : '扫码会把头像和歌单保存到本机，不会修改云端歌单。'
  if (favoritePlatform.value) return '选择收藏同步，或关联平台公开资料。'
  if (!props.loginSupported) return '通过个人主页关联公开资料与歌单。'
  return profileSupported.value
    ? '选择连接方式，关联公开资料与歌单。'
    : '扫码关联你的音乐账号。'
})

// 响应式状态
const state = reactive({
  // 当前选中的连接方式。
  mode: 'profile' as Mode,
  // 用户填写的个人主页链接或 UID，不保存账号密码。
  draft: '',
})
const { mode, draft } = toRefs(state)

watch(
  () => state.mode,
  value => emit('modeChange', value)
)
// 打开连接弹窗时恢复初始方式。
watch(
  [open, () => props.platform],
  ([visible]) => {
    if (!visible) return
    state.mode = preferredMode.value
    state.draft = props.initialValue
    emit('clearError')
  },
  { immediate: true }
)
// 已展开时从头像菜单指定连接方式，不丢弃用户已填写的主页草稿。
watch(preferredMode, value => {
  if (open.value) state.mode = value
})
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
            {{ `连接${platformLabel}` }}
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
          v-else-if="open && mode === 'login' && loginSupported"
          key="login"
        >
          <PlatformQrLogin
            :platform="platform"
            :status="loginStatus"
            :sync-progress="loginSyncProgress"
            :qr-code-url="loginQrCodeUrl"
            :error="loginError || error"
            :profile="loginProfile"
            :scan-preview="loginScanPreview"
            :reconnecting="loginReconnecting"
            :busy="busy"
            @retry="emit('retry')"
            @profile="emit('profile', $event)"
          />
        </div>
      </Transition>
    </div>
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

@media (prefers-reduced-motion: no-preference) {
  .connection-method-enter-active,
  .connection-method-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }

  .connection-method-enter-from,
  .connection-method-leave-to {
    opacity: 0;
    transform: translateY(-3px);
  }
  .connection-method-leave-active {
    pointer-events: none;
  }

  .calm .connection-method-enter-active,
  .calm .connection-method-leave-active {
    transition: none;
  }
}
</style>
