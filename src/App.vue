<script setup lang="ts">
import { watch } from 'vue'
import { applyInterfaceLanguage } from '@/i18n'
import { usePlayerStore } from '@/stores/player'

const { state } = usePlayerStore()
// 响应当前窗口的语言，切换时保持路由和播放器组件实例。
watch(() => state.settings.language, applyInterfaceLanguage, {
  immediate: true,
  flush: 'sync',
})
</script>

<template>
  <RouterView />
</template>
