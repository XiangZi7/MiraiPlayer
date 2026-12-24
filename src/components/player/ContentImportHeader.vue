<script setup lang="ts">
import { computed } from 'vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import { downloadAccess } from '@/services/player/download-access'

const options = computed(() => [
  { label: '平台对接', value: 'connect' },
  { label: '本地曲目', value: 'upload' },
  ...(downloadAccess.allowed
    ? [{ label: '下载管理', value: 'downloads' }]
    : []),
])

// 用方向键定位分类，按 Enter 或空格确认后再加载对应页面。
function focusTab(event: KeyboardEvent): void {
  const bar = event.currentTarget
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
  if (
    !(bar instanceof HTMLElement) ||
    !keys.includes(event.key) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return

  const tabs = [
    ...bar.querySelectorAll<HTMLButtonElement>(
      'button[data-slide-value]:enabled'
    ),
  ]
  const current = tabs.findIndex(tab => tab === event.target)
  if (current < 0) return

  event.preventDefault()
  if (event.key === 'Home') tabs[0]?.focus()
  else if (event.key === 'End') tabs[tabs.length - 1]?.focus()
  else {
    const offset = event.key === 'ArrowLeft' ? -1 : 1
    tabs[(current + offset + tabs.length) % tabs.length]?.focus()
  }
}
</script>

<template>
  <header
    class="content-import-header flex flex-wrap items-center justify-between gap-2"
  >
    <PlayerTabs
      class="pg-tabs content-import-tabs inline-flex max-w-full flex-wrap gap-1 rounded-full p-1"
      role="tablist"
      aria-label="内容导入分类"
      data-content-import-tabs
      hook="data-src-tab"
      :options="options"
      @keydown="focusTab"
    />
    <slot />
  </header>
</template>

<style scoped>
.content-import-tabs :deep(button) {
  padding-inline: clamp(9px, 1.5vw, 14px);
}

.content-import-tabs :deep(button:focus-visible) {
  outline: 2px solid rgba(225, 233, 255, 0.85);
  outline-offset: 1px;
}
</style>
