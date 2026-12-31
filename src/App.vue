<script setup lang="ts">
import { watch } from 'vue'
import AppTooltip from '@/components/ui/AppTooltip.vue'
import { applyInterfaceLanguage } from '@/i18n'
import { useDownloadAccess } from '@/services/player/download-access'
import { windowAppearance } from '@/services/player/window-appearance'

useDownloadAccess()
// 响应当前窗口的语言，切换时保持路由和播放器组件实例。
watch(() => windowAppearance.language, applyInterfaceLanguage, {
  immediate: true,
  flush: 'sync',
})
</script>

<template>
  <RouterView />
  <!-- 每个播放器窗口只挂一份提示气泡，歌曲、按钮和弹窗共享。 -->
  <AppTooltip :motion="windowAppearance.motion" />
</template>
