<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { QrLoginProfile, QrScanPreview } from '@/api/auth'
import { uiIcons } from '@/components/ui/icon-data'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  src?: string
  alt: string
  message: string
  loading?: boolean
  scanned?: boolean
  scanPreview?: QrScanPreview | null
  account?: QrLoginProfile | null
  failed?: boolean
  compact?: boolean
  retryAvailable?: boolean
}>()
const emit = defineEmits<{ accountShown: [account: QrLoginProfile] }>()
const accountCard = useTemplateRef<HTMLElement>('accountCard')

// 扫码、等待确认与账号回执共用同一个方框，失败时移除本次图片。
const phase = computed(() => {
  if (props.account) return 'authorized'
  if (props.src) return props.scanned ? 'scanned' : 'waiting'
  return props.loading ? 'loading' : undefined
})
// 扫码预览使用同一张卡片，UID 和后续账号操作只来自已确认的资料。
const identity = computed(() => props.account ?? (props.scanned ? props.scanPreview : null))
const accountName = computed(() => identity.value?.displayName || '音乐账号')

// 窄窗授权完成时让整张账号卡进入滚动区的可见范围，保留当前键盘焦点。
watch(accountCard, element => {
  element?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}, { flush: 'post' })

// 头像读取失败时显示同一位置的昵称首字。
function hideAvatar(event: Event): void {
  if (event.currentTarget instanceof HTMLImageElement) event.currentTarget.hidden = true
}

// 仅当前账号卡完成入场后继续，重试或换号会取消旧卡的入场。
function showAccount(element: Element): void {
  if (element === accountCard.value && props.account) emit('accountShown', props.account)
}
</script>

<template>
  <div :class="compact ? ['grid items-center gap-3 text-center @min-[21rem]:text-left', { '@min-[21rem]:grid-cols-[144px_minmax(0,1fr)]': phase }] : 'text-center'">
    <div
      v-if="phase"
      class="platform-qr-stage relative isolate mx-auto aspect-square w-full overflow-hidden rounded-[14px]"
      :class="compact ? 'max-w-36' : 'max-w-[212px]'"
      :data-platform-qr-phase="phase"
    >
      <Transition name="platform-qr-picture">
        <div v-if="src && !account" class="absolute inset-0 bg-white p-3">
          <img v-bind="$attrs" :src="src" :alt="scanned ? '' : alt" width="188" height="188"
            data-platform-qr-image decoding="async" class="platform-qr-image block size-full object-contain" />
        </div>
      </Transition>
      <Transition name="platform-qr-reveal">
        <div v-if="(phase === 'scanned' && !identity) || phase === 'loading'"
          class="platform-qr-wait absolute inset-0 grid place-items-center text-white/85" aria-hidden="true">
          <span class="grid size-11 place-items-center rounded-full border border-white/18 bg-black/40">
            <Icon :icon="uiIcons['loader-circle']" class="platform-qr-spinner size-5 motion-safe:animate-spin" />
          </span>
        </div>
      </Transition>
      <Transition name="platform-qr-reveal" appear @after-enter="showAccount">
        <div v-if="identity" :key="account?.userId ?? 'scan-preview'" ref="accountCard"
          :data-platform-qr-account="account ? '' : undefined"
          :data-platform-qr-scan-preview="account ? undefined : ''"
          class="platform-qr-account absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-2 text-center">
          <span class="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-full border border-white/28 bg-white/12 text-base font-semibold" aria-hidden="true">
            <span data-platform-qr-avatar-fallback>{{ Array.from(accountName)[0] }}</span>
            <img v-if="identity.avatarUrl" :key="identity.avatarUrl" :src="identity.avatarUrl" alt=""
              :data-platform-qr-avatar="account ? '' : undefined"
              :data-platform-qr-scan-avatar="account ? undefined : ''"
              referrerpolicy="no-referrer" decoding="async"
              class="absolute inset-0 size-full object-cover" @error="hideAvatar" />
          </span>
          <strong class="line-clamp-2 max-w-full break-all text-sm leading-4 text-white" :title="accountName">
            {{ accountName }}
          </strong>
          <span v-if="account" class="max-w-full break-all text-[11px] leading-3.5 text-white/68">UID {{ account.userId }}</span>
        </div>
      </Transition>
    </div>
    <div>
      <slot name="title" />
      <p class="text-xs leading-relaxed text-white/75" :class="compact ? 'm-0' : 'mt-3'"
        role="status" aria-live="polite" data-platform-qr-status tabindex="-1">
        {{ message }}
        <span v-if="failed && !retryAvailable" class="mt-1 block text-white/60">关闭后重新打开可重试。</span>
      </p>
      <slot name="details" />
    </div>
  </div>
</template>

<style scoped>
.platform-qr-stage {
  background: rgb(255 255 255 / 5%);
  box-shadow: 0 4px 14px rgb(0 0 0 / 18%);
}
.platform-qr-stage[data-platform-qr-phase='loading'] {
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 10%);
}
.platform-qr-stage:is([data-platform-qr-phase='scanned'], [data-platform-qr-phase='authorized']) .platform-qr-image {
  filter: blur(8px);
}
.platform-qr-stage[data-platform-qr-phase='scanned'] .platform-qr-wait {
  background: rgb(18 19 27 / 62%);
}
.platform-qr-account {
  background: #252630;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 16%);
  border-radius: inherit;
}
.liquid-win .platform-qr-account {
  background: linear-gradient(155deg, #47505e, #262935 85%);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 25%), inset 0 2px 1px rgb(255 255 255 / 14%);
}
.platform-qr-stage[data-platform-qr-phase='scanned'] .platform-qr-account {
  background: rgb(18 19 27 / 72%);
  box-shadow: none;
}
@media (prefers-reduced-motion: no-preference) {
  [data-platform-qr-phase='scanned'] .platform-qr-image {
    transition: filter 160ms ease;
  }
  .platform-qr-reveal-enter-active {
    transition: opacity 220ms ease, transform 220ms ease;
  }
  .platform-qr-reveal-enter-from {
    opacity: 0;
    transform: scale(0.97);
  }
  [data-platform-qr-phase='authorized'] .platform-qr-picture-leave-active {
    transition: opacity 160ms ease;
  }
  .platform-qr-picture-leave-to {
    opacity: 0;
  }
  .calm .platform-qr-reveal-enter-active,
  .calm [data-platform-qr-phase='scanned'] .platform-qr-image,
  .calm [data-platform-qr-phase='authorized'] .platform-qr-picture-leave-active {
    transition: none;
  }
}
:global(.calm .platform-qr-spinner) { animation: none; }
</style>
