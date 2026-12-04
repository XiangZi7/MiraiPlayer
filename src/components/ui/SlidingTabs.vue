<script setup lang="ts">
import { useTemplateRef } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useSlidingPill } from '@/composables/useSlidingPill'
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()
const root = useTemplateRef<HTMLElement>('root')
const props = defineProps<{
  modelValue: string
  options: readonly { label: string; value: string }[]
  kind?: 'tabs' | 'segment'
  group?: string
  disabled?: boolean
  arrowNavigation?: boolean
}>()
useSlidingPill(root, () => props.modelValue, props.group)

const arrowOffsets = new Map([
  ['ArrowLeft', -1],
  ['ArrowUp', -1],
  ['ArrowRight', 1],
  ['ArrowDown', 1],
])

// 允许选择器沿用方向键切换选项，同时保留原生 Tab 与 Enter 行为。
function navigateWithArrows(event: KeyboardEvent): void {
  const offset = arrowOffsets.get(event.key)
  if (
    !props.arrowNavigation ||
    props.disabled ||
    offset === undefined ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    !root.value
  )
    return
  const buttons = [
    ...root.value.querySelectorAll<HTMLButtonElement>(
      'button[data-slide-value]:enabled'
    ),
  ]
  const current = buttons.findIndex(button => button === event.target)
  if (current < 0) return
  event.preventDefault()
  const next = buttons[(current + offset + buttons.length) % buttons.length]
  next?.focus()
  next?.click()
}
</script>
<template>
  <div
    ref="root"
    @keydown="navigateWithArrows"
  >
    <BaseButton
      v-for="option in options"
      :key="option.value"
      :data-slide-value="option.value"
      :disabled="disabled"
      class="disabled:cursor-not-allowed disabled:opacity-40"
      :class="{
        on: modelValue === option.value,
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/75':
          arrowNavigation,
      }"
      :role="kind === 'segment' ? undefined : 'tab'"
      :aria-selected="
        kind !== 'segment' ? modelValue === option.value : undefined
      "
      :aria-pressed="
        kind === 'segment' ? modelValue === option.value : undefined
      "
      @click="emit('update:modelValue', option.value)"
      >{{ option.label }}</BaseButton
    >
    <span
      class="tab-pill"
      :class="{ 'seg-pill': kind === 'segment' }"
      data-slide-pill
      aria-hidden="true"
    />
  </div>
</template>

<style scoped>
.calm .tab-pill {
  transition: none;
}
</style>
