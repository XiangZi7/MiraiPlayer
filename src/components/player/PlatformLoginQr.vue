<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'

defineOptions({ inheritAttrs: false })
defineProps<{ src?: string; alt: string; message: string; loading?: boolean; failed?: boolean }>()
</script>

<template>
  <!-- 平台扫码共用方形画布、留白和可播报状态，图片内容仍由各自登录流程提供。 -->
  <div class="text-center">
    <div v-if="src" class="mx-auto aspect-square w-full max-w-[212px] rounded-[14px] bg-white p-3 shadow-[0_4px_14px_rgba(0,0,0,.18)]">
      <img v-bind="$attrs" :src="src" :alt="alt" width="188" height="188"
        decoding="async" class="block size-full object-contain" />
    </div>
    <div v-else-if="loading" class="mx-auto grid aspect-square w-full max-w-[212px] place-items-center rounded-[14px] border border-white/10 bg-white/5 text-white/60" aria-hidden="true">
      <Icon :icon="uiIcons['loader-circle']" class="platform-qr-spinner size-6 motion-safe:animate-spin" />
    </div>
    <p class="mt-3 text-xs leading-relaxed text-white/75" role="status" aria-live="polite" data-platform-qr-status tabindex="-1">
      {{ message }}
      <span v-if="failed" class="mt-1 block text-white/60">关闭后重新打开可重试。</span>
    </p>
  </div>
</template>

<style scoped>
:global(.calm .platform-qr-spinner) { animation: none; }
</style>
