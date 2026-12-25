<script setup lang="ts">
import { isTauri } from '@tauri-apps/api/core'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import { openSettingsWindow } from '@/services/desktop'
const { t } = useI18n()
const router = useRouter()
// 顶栏齿轮打开桌面独立设置窗口，浏览器预览使用设置路由。
function openSettings(): void {
  if (isTauri()) void openSettingsWindow()
  else void router.push('/settings')
}
</script>
<template>
  <BaseButton
    :aria-label="t('nav.openSettings')"
    :title="t('nav.settings')"
    class="rounded-[10px] bg-transparent hover:bg-white/8 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/75"
    @click.stop="openSettings"
  >
    <svg
      class="size-[16px]"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="3"
      />
      <path
        d="m9.3 3-.6 2a7.8 7.8 0 0 0-1.8 1L4.8 5.5 2.7 9.2l1.5 1.5a8.2 8.2 0 0 0 0 2.6l-1.5 1.5 2.1 3.7 2.1-.5a7.8 7.8 0 0 0 1.8 1l.6 2h5.4l.6-2a7.8 7.8 0 0 0 1.8-1l2.1.5 2.1-3.7-1.5-1.5a8.2 8.2 0 0 0 0-2.6l1.5-1.5-2.1-3.7-2.1.5a7.8 7.8 0 0 0-1.8-1l-.6-2z"
      />
    </svg>
  </BaseButton>
</template>
