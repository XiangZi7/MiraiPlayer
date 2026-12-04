<script setup lang="ts">
import { computed } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons, type UiIconName } from '@/components/ui/icon-data'

const props = withDefaults(
  defineProps<{
    type?: 'button' | 'submit' | 'reset'
    loading?: boolean
    disabled?: boolean
    icon?: UiIconName
  }>(),
  { type: 'button', loading: false, disabled: false }
)

// 等待时在图标原位显示加载状态，按钮文字和可访问名称继续由调用处提供。
const displayedIcon = computed(() =>
  props.loading ? uiIcons['loader-circle'] : props.icon && uiIcons[props.icon]
)
</script>

<template>
  <!-- 公共按钮统一图标、加载和禁用语义，保留调用处的视觉类名与数据钩子。 -->
  <button
    :type="type"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
  >
    <Icon
      v-if="displayedIcon"
      :icon="displayedIcon"
      class="inline-block shrink-0 align-middle"
      :class="[
        icon ? 'size-4' : 'size-3.5',
        { 'base-button-spinner motion-safe:animate-spin': loading },
      ]"
      aria-hidden="true"
    />
    <slot />
  </button>
</template>

<style scoped>
:global(.calm .base-button-spinner) {
  animation: none;
}
</style>
