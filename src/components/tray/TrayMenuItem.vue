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
      v-if="!loading"
      :name="entry.icon"
      class="size-4 shrink-0"
    />
    <span class="min-w-0 flex-1 truncate">{{ entry.label }}</span>
    <span
      v-if="disabled"
      class="shrink-0 rounded-full bg-white/10 px-2 text-[11px]"
      >已关闭</span
    >
    <TrayIcon
      v-else-if="entry.id === 'main'"
      name="arrow"
      class="size-3.5 shrink-0 opacity-60"
    />
  </BaseButton>
</template>

<style scoped>
.tray-menu-item {
  display: flex;
  width: 100%;
  min-height: 36px;
  align-items: center;
  gap: 11px;
  border-radius: 11px;
  padding: 6px 10px;
  color: rgb(255 255 255 / 0.88);
  background: transparent;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  text-align: left;
  transition:
    background-color 160ms ease,
    color 160ms ease;
}
.tray-menu-item[data-tray-action='main'] {
  color: white;
  font-weight: 650;
}
.tray-menu-item:not(.tray-menu-exit) :deep(svg:first-child) {
  color: var(--tray-accent);
}
.tray-menu-item:not(:disabled):hover {
  background: var(--tray-hover);
  color: #fff;
}
.tray-menu-item:not(:disabled):active {
  background: rgb(255 255 255 / 0.14);
}
.tray-menu-item:focus-visible {
  outline: 1px solid var(--tray-accent);
  outline-offset: -2px;
  background: var(--tray-hover);
}
.tray-menu-item:disabled {
  cursor: default;
  opacity: 0.45;
}
.tray-menu-item :deep(.base-button-spinner) {
  width: 16px;
  height: 16px;
}
.tray-menu-exit {
  color: #ffacb7;
}
.tray-menu-exit:not(:disabled):hover,
.tray-menu-exit:focus-visible {
  background: rgb(248 99 123 / 15%);
  outline-color: #ffacb7;
  color: #ffc4c4;
}
:global([data-tray-motion='off'] .tray-menu-item) {
  transition: none;
}
</style>
