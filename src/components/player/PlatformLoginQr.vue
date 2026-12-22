<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import type { QrScanPreview } from '@/api/auth'
import BaseButton from '@/components/ui/BaseButton.vue'
import { uiIcons } from '@/components/ui/icon-data'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  src?: string
  alt: string
  message: string
  loading?: boolean
  scanned?: boolean
  scanPreview?: QrScanPreview | null
  failed?: boolean
  compact?: boolean
  retryAvailable?: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const previewCard = useTemplateRef<HTMLElement>('previewCard')
const statusLine = useTemplateRef<HTMLElement>('statusLine')

// 重试时按钮会移除，先把键盘焦点交给原位更新的扫码提示。
function retry(): void {
  if (!props.failed || !props.retryAvailable) return
  statusLine.value?.focus({ preventScroll: true })
  emit('retry')
}

// 二维码方框只用于生成、扫码和等待手机确认。
const phase = computed(() => {
  if (props.src) return props.scanned ? 'scanned' : 'waiting'
  return props.loading ? 'loading' : undefined
})
const identity = computed(() => (props.scanned ? props.scanPreview : null))
const accountName = computed(() => identity.value?.displayName || '音乐账号')

// 窄窗扫码后将预览带到滚动区内，保留当前键盘焦点。
watch(
  previewCard,
  element => {
    element?.scrollIntoView({
      block: 'nearest',
      inline: 'nearest',
      behavior: 'instant',
    })
  },
  { flush: 'post' }
)

// 头像读取失败时显示同一位置的昵称首字。
function hideAvatar(event: Event): void {
  if (event.currentTarget instanceof HTMLImageElement)
    event.currentTarget.hidden = true
}
</script>

<template>
  <div
    :class="
      compact
        ? [
            'grid items-center gap-3 text-center @min-[21rem]:text-left',
            { '@min-[21rem]:grid-cols-[144px_minmax(0,1fr)]': phase },
          ]
        : 'text-center'
    "
  >
    <div
      v-if="phase"
      class="platform-qr-stage relative isolate mx-auto aspect-square w-full overflow-hidden rounded-[14px]"
      :class="compact ? 'max-w-36' : 'max-w-[212px]'"
      :data-platform-qr-phase="phase"
    >
      <div
        v-if="src"
        class="absolute inset-0 bg-white p-3"
      >
        <img
          v-bind="$attrs"
          :src="src"
          :alt="scanned ? '' : alt"
          width="188"
          height="188"
          data-platform-qr-image
          decoding="async"
          class="platform-qr-image block size-full object-contain"
        />
      </div>
      <Transition name="platform-qr-reveal">
        <div
          v-if="(phase === 'scanned' && !identity) || phase === 'loading'"
          class="platform-qr-wait absolute inset-0 grid place-items-center text-white/85"
          aria-hidden="true"
        >
          <span
            class="grid size-11 place-items-center rounded-full border border-white/18 bg-black/40"
          >
            <Icon
              :icon="uiIcons['loader-circle']"
              class="platform-qr-spinner size-5 motion-safe:animate-spin"
            />
          </span>
        </div>
      </Transition>
      <Transition
        name="platform-qr-reveal"
        appear
      >
        <div
          v-if="identity"
          ref="previewCard"
          data-platform-qr-scan-preview
          class="platform-qr-preview absolute inset-0 flex flex-col items-center justify-center gap-1.5 px-2 text-center"
        >
          <span
            class="relative grid size-12 shrink-0 place-items-center overflow-hidden rounded-full border border-white/28 bg-white/12 text-base font-semibold"
            aria-hidden="true"
          >
            <span data-platform-qr-avatar-fallback>{{
              Array.from(accountName)[0]
            }}</span>
            <img
              v-if="identity.avatarUrl"
              :key="identity.avatarUrl"
              :src="identity.avatarUrl"
              alt=""
              data-platform-qr-scan-avatar
              referrerpolicy="no-referrer"
              decoding="async"
              class="absolute inset-0 size-full object-cover"
              @error="hideAvatar"
            />
          </span>
          <strong
            class="line-clamp-2 max-w-full text-sm leading-4 break-all text-white"
            :title="accountName"
          >
            {{ accountName }}
          </strong>
        </div>
      </Transition>
    </div>
    <div>
      <slot name="title" />
      <p
        ref="statusLine"
        class="text-xs leading-relaxed text-white/75"
        :class="compact ? 'm-0' : 'mt-3'"
        role="status"
        aria-live="polite"
        data-platform-qr-status
        tabindex="-1"
      >
        {{ message }}
        <span
          v-if="failed && !retryAvailable"
          class="mt-1 block text-white/60"
          >关闭后重新打开可重试。</span
        >
      </p>
      <Transition name="platform-qr-reveal">
        <BaseButton
          v-if="failed && retryAvailable"
          icon="refresh-cw"
          class="mt-2 inline-flex min-h-9 items-center gap-2 rounded-full bg-white px-4 text-xs leading-5 font-bold text-[#17171c] hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-white/70 focus-visible:ring-offset-2 focus-visible:ring-offset-[#17171c]"
          @click="retry"
          >重新获取二维码</BaseButton
        >
      </Transition>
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
.platform-qr-stage[data-platform-qr-phase='scanned'] .platform-qr-image {
  filter: blur(8px);
}
.platform-qr-stage[data-platform-qr-phase='scanned'] .platform-qr-wait {
  background: rgb(18 19 27 / 62%);
}
.platform-qr-preview {
  background: rgb(18 19 27 / 72%);
}
@media (prefers-reduced-motion: no-preference) {
  [data-platform-qr-phase='scanned'] .platform-qr-image {
    transition: filter 160ms ease;
  }
  .platform-qr-reveal-enter-active {
    transition:
      opacity 220ms ease,
      transform 220ms ease;
  }
  .platform-qr-reveal-enter-from {
    opacity: 0;
    transform: scale(0.97);
  }
  .calm .platform-qr-reveal-enter-active,
  .calm [data-platform-qr-phase='scanned'] .platform-qr-image {
    transition: none;
  }
}
:global(.calm .platform-qr-spinner) {
  animation: none;
}
</style>
