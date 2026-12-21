<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'

defineOptions({ inheritAttrs: false })

defineProps<{ indeterminate?: boolean }>()
const checked = defineModel<boolean>({ required: true })
</script>

<template>
  <!-- 原生复选框接收表单和无障碍属性，装饰层随勾选与焦点状态更新。 -->
  <span class="base-checkbox relative inline-grid size-5 shrink-0 align-middle">
    <input
      v-bind="$attrs"
      v-model="checked"
      :indeterminate="!!indeterminate"
      type="checkbox"
      class="base-checkbox-input absolute inset-0 z-10 m-0 size-full opacity-0 enabled:cursor-pointer"
    />
    <span
      class="base-checkbox-box pointer-events-none grid place-items-center rounded-md border"
      aria-hidden="true"
    >
      <Icon
        :icon="indeterminate ? uiIcons.minus : uiIcons.check"
        class="base-checkbox-mark size-3.5"
      />
    </span>
  </span>
</template>

<style scoped>
.base-checkbox {
  --checkbox-surface: rgb(255 255 255 / 7%);
  --checkbox-edge: rgb(255 255 255 / 43%);
  --checkbox-selected: rgb(255 255 255 / 94%);
  --checkbox-mark: #181820;
}
.liquid-win .base-checkbox {
  --checkbox-surface: linear-gradient(
    160deg,
    rgb(255 255 255 / 21%),
    rgb(255 255 255 / 5%)
  );
  --checkbox-edge: rgb(255 255 255 / 54%);
  --checkbox-selected: linear-gradient(160deg, #fff, #dbe7ea);
  --checkbox-mark: #132023;
  --checkbox-highlight: inset 0 1px 0 rgb(255 255 255 / 24%);
}
.base-checkbox-box {
  border-color: var(--checkbox-edge);
  background: var(--checkbox-surface);
  color: var(--checkbox-mark);
  box-shadow: var(--checkbox-highlight, none);
  transition:
    border-color 150ms ease,
    opacity 150ms ease;
}
.base-checkbox-mark {
  opacity: 0;
  transform: scale(0.85);
  transition:
    opacity 150ms ease,
    transform 150ms ease;
}
.base-checkbox-input:is(:checked, :indeterminate) + .base-checkbox-box {
  border-color: transparent;
  background: var(--checkbox-selected);
}
.base-checkbox-input:is(:checked, :indeterminate)
  + .base-checkbox-box
  .base-checkbox-mark {
  opacity: 1;
  transform: none;
}
.base-checkbox-input:enabled:hover + .base-checkbox-box {
  border-color: rgb(255 255 255 / 84%);
}
.base-checkbox-input:focus-visible + .base-checkbox-box {
  outline: 2px solid rgb(255 255 255 / 90%);
  outline-offset: 3px;
}
.base-checkbox-input:disabled + .base-checkbox-box {
  opacity: 0.54;
}
.calm :is(.base-checkbox-box, .base-checkbox-mark) {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .base-checkbox-box,
  .base-checkbox-mark {
    transition: none;
  }
}
@media (forced-colors: active) {
  .base-checkbox-box {
    forced-color-adjust: none;
    border-color: ButtonText;
    background: Canvas;
    color: ButtonText;
    box-shadow: none;
  }
  .base-checkbox-input:is(:checked, :indeterminate) + .base-checkbox-box {
    border-color: Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .base-checkbox-input:enabled:hover + .base-checkbox-box,
  .base-checkbox-input:focus-visible + .base-checkbox-box {
    border-color: Highlight;
    outline-color: Highlight;
  }
}
</style>
