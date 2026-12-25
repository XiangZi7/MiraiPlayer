<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  toRefs,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { Icon } from '@iconify/vue/offline'
import { useI18n } from 'vue-i18n'
import { linkedMusicPlatforms, type MusicPlatform } from '@/api'
import { platformAccountPlatforms } from '@/composables/useCatalogCapabilities'
import { isLinkedMusicPlatform } from '@/constants/music'
import {
  usePlayerStore,
  type LinkedProfile,
  type LinkedProfiles,
} from '@/stores/player'
import { notify } from '@/services/notification'
import { platformNames } from '@/services/player/catalog'
import {
  catalogAccountPlatforms,
  catalogAccounts,
  logoutCatalogAccount,
} from '@/services/player/catalog-account-session'
import { publicAvatar } from '@/services/public-avatar'
import {
  clearPlaybackGrant,
  playbackAccount,
} from '@/services/player/playback-session'
import {
  logoutTuneWeave,
  refreshTuneWeaveAccount,
  tuneWeaveAccounts,
} from '@/services/player/tuneweave-session'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlatformIcon from '@/components/player/PlatformIcon.vue'

const props = defineProps<{ profiles: LinkedProfiles; motion: boolean }>()
const emit = defineEmits<{ platform: [value: MusicPlatform] }>()
const { setLinkedProfile } = usePlayerStore()
const { t } = useI18n()
const root = useTemplateRef<HTMLElement>('root')
const trigger = useTemplateRef<HTMLButtonElement>('trigger')
const panel = useTemplateRef<HTMLElement>('panel')
const menuId = useId()
const menuWidth = 296
const latest = computed(
  () =>
    Object.values(props.profiles)
      .filter((item): item is LinkedProfile => !!item)
      .sort((a, b) => b.syncedAt - a.syncedAt)[0]
)
const avatar = computed(() =>
  publicAvatar((playbackAccount.value ?? latest.value)?.avatarUrl)
)

type AccountRow = {
  platform: MusicPlatform
  status: 'signedIn' | 'linked' | 'favorites' | 'scan' | 'publicProfile'
  userId?: string
  displayName?: string
}

// 同一行的状态、昵称和退出操作使用同一身份，其他曲库只在已登录时追加。
const rows = computed(() => {
  const entries: AccountRow[] = []
  for (const platform of linkedMusicPlatforms) {
    const session =
      platform === 'netease'
        ? playbackAccount.value
        : tuneWeaveAccounts[platform]
    const account = session ?? props.profiles[platform]
    entries.push({
      platform,
      status: session
        ? platform === 'netease'
          ? 'signedIn'
          : 'favorites'
        : account
          ? 'linked'
          : platform === 'kuwo'
            ? 'publicProfile'
            : 'scan',
      userId: account?.userId,
      displayName: account && (account.displayName || `UID ${account.userId}`),
    })
  }
  for (const platform of catalogAccountPlatforms) {
    const account = catalogAccounts[platform]
    if (account)
      entries.push({
        platform,
        status: 'signedIn',
        userId: account.uid,
        displayName: account.name || `UID ${account.uid}`,
      })
  }
  return entries
})
// 多平台同时连接时在每一行展示昵称，便于确认将要退出的账号。
const multipleAccounts = computed(
  () => rows.value.filter(row => row.userId).length > 1
)
// 仅登录其他曲库时也展示真实昵称，退出后回退到下一位已连接的账号。
const identity = computed(() => {
  const current = playbackAccount.value ?? latest.value
  if (current)
    return {
      name: current.displayName || '音乐账号',
      detail: playbackAccount.value ? '网易云播放账号' : '已关联的公开账号',
    }
  const account = rows.value.find(row => row.userId)
  if (!account) return { name: '访客', detail: '音乐平台账号' }
  return {
    name: account.displayName,
    detail:
      account.platform === 'kugou'
        ? '酷狗收藏账号'
        : account.platform === 'kuwo'
          ? '酷我收藏账号'
          : platformNames[account.platform],
  }
})

// 网关确认或窗口重新聚焦后，只同步已开启的原生账号摘要。
function refreshFavoriteAccounts(): void {
  for (const platform of platformAccountPlatforms.value) {
    if (platform === 'kugou' || platform === 'kuwo')
      void refreshTuneWeaveAccount(platform).catch(() => {})
  }
}
watch(platformAccountPlatforms, refreshFavoriteAccounts, { immediate: true })
useEventListener(window, 'focus', refreshFavoriteAccounts)

// 响应式状态
const state = reactive({
  // 头像气泡是否展开，鼠标悬停与键盘点击共享同一个状态。
  open: false,
  // 原生退出完成前锁定重复操作，只在对应平台的按钮显示等待状态。
  signingOut: null as MusicPlatform | null,
  // 图片失败时只显示中性用户图标，不伪造登录头像。
  avatarFailed: false,
  // 气泡在所属播放器根层中的位置，随窗口大小更新。
  top: 0,
  right: 8,
})
const { open, avatarFailed } = toRefs(state)
watch(avatar, () => {
  state.avatarFailed = false
})
let leaveTimer: ReturnType<typeof setTimeout> | undefined
// 把气泡对齐头像右侧，在窄窗口两边各保留八像素。
function align(): void {
  const host = root.value?.closest<HTMLElement>('[data-player]')
  if (!state.open || !root.value || !host) return
  const button = root.value.getBoundingClientRect()
  const frame = host.getBoundingClientRect()
  const width = Math.min(menuWidth, host.clientWidth - 16)
  state.top = button.bottom - frame.top - host.clientTop + 7
  state.right = Math.max(
    8,
    Math.min(
      host.clientWidth - width - 8,
      frame.right - host.clientLeft - button.right
    )
  )
}
useResizeObserver(root, align)
useEventListener(window, 'resize', align)
// 头像和传送到玻璃根层的气泡共同构成悬停与焦点区域。
function inside(target: Node | null): boolean {
  return !!(root.value?.contains(target) || panel.value?.contains(target))
}
// 打开或保持气泡展开，并取消先前的延迟关闭。
function show(): void {
  if (leaveTimer !== undefined) clearTimeout(leaveTimer)
  leaveTimer = undefined
  state.open = true
  align()
}
// 关闭时同时释放尚未结束的悬停计时。
function hide(): void {
  if (leaveTimer !== undefined) clearTimeout(leaveTimer)
  leaveTimer = undefined
  state.open = false
}
// 给指针跨过头像与气泡间隙留出时间，键盘焦点在内部时保持展开。
function leave(): void {
  if (leaveTimer !== undefined) clearTimeout(leaveTimer)
  leaveTimer = setTimeout(() => {
    if (!inside(document.activeElement)) hide()
  }, 140)
}
// 关闭气泡并打开选中平台的关联方式。
function select(platform: MusicPlatform): void {
  hide()
  emit('platform', platform)
}
// 按平台结束会话，只解除同一 UID 的公开关联，保留其他人的主页和已导入歌单。
async function signOut({ platform, userId }: AccountRow): Promise<void> {
  if (!state.open || state.signingOut || !userId) return
  const menu = panel.value
  state.signingOut = platform
  trigger.value?.focus({ preventScroll: true })
  try {
    if (!isLinkedMusicPlatform(platform)) {
      await logoutCatalogAccount(platform)
    } else {
      if (platform !== 'netease' && tuneWeaveAccounts[platform])
        await logoutTuneWeave(platform)
      // 布局会在网易云解除关联时撤销播放授权，单独登录时在这里直接撤销。
      if (props.profiles[platform]?.userId === userId)
        setLinkedProfile(platform, null)
      else if (platform === 'netease') clearPlaybackGrant()
    }
    // 等待期间用户可能已关闭并重新打开菜单，或用键盘移到了其他入口。
    if (menu === panel.value && document.activeElement === trigger.value) hide()
  } catch {
    notify(
      t('accountMenu.signOutFailed', { platform: platformNames[platform] }),
      'error'
    )
  } finally {
    state.signingOut = null
  }
}
// 在菜单里移动焦点，Escape 返回头像入口。
async function keydown(event: KeyboardEvent): Promise<void> {
  if (event.key === 'Escape' && state.open) {
    event.preventDefault()
    event.stopPropagation()
    hide()
    trigger.value?.focus()
    return
  }
  const activate =
    event.target === trigger.value && ['Enter', ' '].includes(event.key)
  if (!activate && !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
    return
  event.preventDefault()
  event.stopPropagation()
  show()
  await nextTick()
  const items = Array.from(
    panel.value?.querySelectorAll<HTMLButtonElement>(
      '[role="menuitem"]:not(:disabled)'
    ) || []
  )
  if (!items.length) return
  const index = items.indexOf(document.activeElement as HTMLButtonElement)
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : event.key === 'ArrowUp'
          ? index <= 0
            ? items.length - 1
            : index - 1
          : (index + 1) % items.length
  items[next]?.focus()
}
useEventListener(document, 'pointerdown', event => {
  if (!inside(event.target as Node)) hide()
})
// 两个区域之间切换焦点时不关闭菜单。
function focusout(event: FocusEvent): void {
  if (!inside(event.relatedTarget as Node)) hide()
}
useEventListener(root, 'focusout', focusout)
useEventListener(panel, 'focusout', focusout)
useEventListener(window, 'blur', hide)
onBeforeUnmount(hide)
</script>

<template>
  <div
    ref="root"
    class="account-control relative flex-none"
    :class="{ 'account-calm': !motion }"
    data-account-menu
    @pointerenter="show"
    @pointerleave="leave"
    @keydown="keydown"
  >
    <button
      ref="trigger"
      type="button"
      class="account-avatar group grid size-9 cursor-pointer place-items-center rounded-full text-white/75 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/75"
      aria-label="账号与音乐平台"
      aria-haspopup="menu"
      :aria-expanded="open"
      :aria-controls="open ? menuId : undefined"
      :aria-description="identity.name"
      @click.stop="show"
    >
      <span
        class="grid size-7 place-items-center rounded-full border border-white/15 bg-white/5 group-hover:border-white/40 group-aria-expanded:border-white/65 group-aria-expanded:ring-2 group-aria-expanded:ring-white/15"
      >
        <img
          decoding="async"
          loading="lazy"
          v-if="avatar && !avatarFailed"
          :src="avatar"
          alt=""
          class="size-[26px] rounded-full object-cover"
          referrerpolicy="no-referrer"
          @error="avatarFailed = true"
        />
        <svg
          v-else
          class="size-4"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.6"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="8"
            r="3.5"
          />
          <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
        </svg>
      </span>
    </button>
    <Teleport
      defer
      to="[data-player]"
    >
      <Transition
        name="account-bubble"
        :css="motion"
      >
        <div
          v-if="open"
          :id="menuId"
          ref="panel"
          :style="{
            width: menuWidth + 'px',
            top: state.top + 'px',
            right: state.right + 'px',
            maxHeight: 'calc(100% - ' + (state.top + 8) + 'px)',
          }"
          role="menu"
          aria-label="音乐平台账号"
          class="account-bubble player-popover panel-scroll absolute z-[90] max-w-[calc(100%-16px)] overflow-y-auto p-1.5"
          :class="{ 'popover-calm': !motion }"
          @pointerenter="show"
          @pointerleave="leave"
          @keydown="keydown"
        >
          <div
            class="account-identity mx-2.5 mb-1.5 flex items-center gap-3 border-b border-[var(--popover-rule)] px-1 py-3"
          >
            <span
              class="identity-icon grid size-10 shrink-0 place-items-center overflow-hidden rounded-full bg-white/8 ring-1 ring-white/15"
              aria-hidden="true"
            >
              <img
                v-if="avatar && !avatarFailed"
                :src="avatar"
                class="size-full object-cover"
                decoding="async"
                alt=""
                referrerpolicy="no-referrer"
                @error="avatarFailed = true"
              />
              <svg
                v-else
                class="size-5 text-white/75"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
              >
                <circle
                  cx="12"
                  cy="8"
                  r="3.5"
                />
                <path d="M5 21v-2a7 7 0 0 1 14 0v2" />
              </svg>
            </span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2">
                <b
                  class="truncate text-[15px] leading-5 font-semibold text-white"
                  :data-tooltip="identity.name"
                  data-tooltip-overflow
                  >{{ identity.name }}</b
                >
                <span
                  v-if="playbackAccount?.badge"
                  class="account-level inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-300/13 px-2 py-0.5 text-[11px] leading-4 font-semibold text-amber-200"
                  :aria-label="'网易云会员 ' + playbackAccount.badge"
                >
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    class="size-3.5"
                    stroke-width="1.7"
                    stroke-linejoin="round"
                    aria-hidden="true"
                  >
                    <path d="m3 7 4.6 3L12 4l4.4 6L21 7l-2 9H5zM6 19h12" />
                  </svg>
                  {{ playbackAccount.badge }}
                </span>
              </div>
              <span
                class="mt-0.5 block truncate text-xs leading-4 text-white/65"
                >{{ identity.detail }}</span
              >
            </div>
          </div>
          <div
            v-for="row in rows"
            :key="row.platform"
            :data-account-platform="row.platform"
            role="none"
            class="account-row flex items-center gap-1 pr-1"
          >
            <BaseButton
              role="menuitem"
              :disabled="
                state.signingOut === row.platform ||
                (!isLinkedMusicPlatform(row.platform) &&
                  !platformAccountPlatforms.includes(row.platform))
              "
              class="popover-row group min-w-0 flex-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-white/75 disabled:cursor-default disabled:opacity-60"
              @click="select(row.platform)"
            >
              <PlatformIcon :platform="row.platform" />
              <span class="min-w-0 flex-1">
                <span class="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span class="font-medium">{{
                    platformNames[row.platform]
                  }}</span>
                  <span
                    v-if="row.userId"
                    class="account-status inline-flex items-center gap-1.5 rounded-full bg-emerald-300/10 px-2 text-[11px] leading-5 font-medium text-emerald-200"
                  >
                    <span
                      aria-hidden="true"
                      class="size-1.5 rounded-full bg-emerald-300"
                    ></span>
                    {{ t('accountMenu.' + row.status) }}
                  </span>
                </span>
                <span
                  v-if="
                    row.displayName &&
                    (multipleAccounts || row.displayName !== identity.name)
                  "
                  class="mt-0.5 block truncate text-xs leading-4 text-white/65"
                  :data-tooltip="row.displayName"
                  data-tooltip-overflow
                  >{{ row.displayName }}</span
                >
              </span>
              <span
                v-if="!row.userId"
                class="account-status flex shrink-0 items-center gap-1.5 text-xs font-normal text-white/70"
              >
                {{ t('accountMenu.' + row.status) }}
                <Icon
                  :icon="uiIcons['chevron-right']"
                  class="size-3.5 opacity-75 group-disabled:hidden"
                  aria-hidden="true"
                />
              </span>
            </BaseButton>
            <BaseButton
              v-if="row.userId"
              role="menuitem"
              :data-account-logout="row.platform"
              :aria-label="
                t('accountMenu.signOutNamed', {
                  platform: platformNames[row.platform],
                  name: row.displayName,
                })
              "
              :loading="state.signingOut === row.platform"
              :disabled="!!state.signingOut"
              icon="log-out"
              class="account-logout flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-white/75 focus-visible:outline-2 focus-visible:outline-white/75 enabled:hover:bg-rose-400/14 enabled:hover:text-rose-200 enabled:active:bg-rose-400/20 disabled:opacity-60"
              @click="signOut(row)"
            >
              {{ t('accountMenu.signOut') }}
            </BaseButton>
          </div>
        </div>
      </Transition>
    </Teleport>
  </div>
</template>

<style scoped>
.account-bubble {
  transform-origin: top right;
}
.account-row .popover-row {
  min-height: 44px;
  gap: 12px;
  padding-inline: 12px 6px;
}
.account-row :deep(.plat-logo) {
  width: 26px;
  height: 26px;
  border-radius: 8px;
}
@media (prefers-reduced-motion: no-preference) {
  .account-control:not(.account-calm) .account-avatar > span {
    transition:
      border-color 150ms ease,
      box-shadow 150ms ease;
  }
  .account-bubble:not(.popover-calm) .account-logout {
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }
}
.account-bubble-leave-active {
  pointer-events: none;
}
.account-bubble-enter-active,
.account-bubble-leave-active {
  transition:
    opacity 160ms ease,
    transform 160ms ease;
}
.account-bubble-enter-from,
.account-bubble-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.985);
}
@media (prefers-reduced-motion: reduce) {
  .account-bubble-enter-active,
  .account-bubble-leave-active {
    transition: none;
  }
  .account-bubble-enter-from,
  .account-bubble-leave-to {
    transform: none;
  }
}
</style>
