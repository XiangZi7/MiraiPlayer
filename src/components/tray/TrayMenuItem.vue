<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import TrayIcon from '@/components/tray/TrayIcon.vue'
import type { TrayMenuEntry, TrayMenuAction } from '@/types/tray'

const props = withDefaults(
  defineProps<{
    entry: TrayMenuEntry
    disabled?: boolean
    pending?: boolean
    loading?: boolean
  }>(),
  { disabled: false, pending: false, loading: false }
)
const emit = defineEmits<{ select: [action: TrayMenuAction] }>()
</script>

<template>
  <BaseButton
    role="menuitem"
    class="tray-menu-item"
    :class="{ 'tray-menu-exit': entry.id === 'exit' }"
    :data-tray-action="entry.id"
    :disabled="disabled || pending"
    :loading="loading"
    :aria-label="disabled ? `${entry.label}，已在设置中关闭` : entry.label"
    @click="emit('select', props.entry.id)"
  >
    <TrayIcon
      :name="entry.icon"
      class="size-3.5 shrink-0"
    />
    <span class="min-w-0 flex-1 truncate">{{ entry.label }}</span>
    <span
      v-if="disabled"
      class="shrink-0 text-[10px]"
      >已关闭</span
    >
  </BaseButton>
</template>

<style scoped>
.tray-menu-item {
  display: flex;
  width: 100%;
  min-height: 30px;
  align-items: center;
  gap: 8px;
  border-radius: 6px;
  padding: 4px 8px;
  color: rgb(255 255 255 / 0.88);
  background: transparent;
  font-size: 12px;
  font-weight: 550;
  line-height: 1.4;
  text-align: left;
  transition:
    background-color 160ms ease,
    color 160ms ease;
}
.tray-menu-item:not(:disabled):hover {
  background: rgb(255 255 255 / 0.08);
  color: #fff;
}
.tray-menu-item:not(:disabled):active {
  background: rgb(255 255 255 / 0.14);
}
.tray-menu-item:focus-visible {
  outline: 1px solid rgb(255 255 255 / 0.6);
  outline-offset: -1px;
  background: rgb(255 255 255 / 0.08);
}
.tray-menu-item:disabled {
  cursor: default;
  opacity: 0.45;
}
.tray-menu-item :deep(.base-button-spinner) {
  order: 1;
}
.tray-menu-exit {
  color: #f6abab;
}
.tray-menu-exit:not(:disabled):hover,
.tray-menu-exit:focus-visible {
  background: rgb(248 113 113 / 0.09);
  color: #ffc4c4;
}
:global([data-tray-motion='off'] .tray-menu-item) {
  transition: none;
}
</style>
