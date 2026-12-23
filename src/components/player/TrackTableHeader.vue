<script setup lang="ts">
import { useI18n } from 'vue-i18n'

defineProps<{ selectable?: boolean; reorderable?: boolean }>()
const { t } = useI18n()
</script>

<template>
  <div
    class="table-head track-table-columns mb-1 shrink-0 items-center pt-3 pb-2 text-[13px] leading-4 font-medium tracking-[.015em] text-white/65"
    :class="{
      'has-selection': selectable,
      'has-reorder': reorderable,
    }"
    aria-hidden="true"
  >
    <span v-if="reorderable" />
    <span v-if="selectable" />
    <span>#</span>
    <span class="track-table-title min-w-0">{{ t('table.title') }}</span>
    <span>{{ t('table.album') }}</span>
    <span class="text-right">{{ t('table.duration') }}</span>
  </div>
</template>
