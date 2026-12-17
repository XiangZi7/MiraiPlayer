<script setup lang="ts">
defineProps<{ active: boolean }>()
</script>

<template>
  <!-- 每行预留相同宽度，切歌时右侧时长和操作按钮保持对齐。 -->
  <span
    class="bars flex size-[14px] flex-none items-end justify-center gap-[2px] justify-self-center"
    aria-hidden="true"
  >
    <template v-if="active"><i /><i /><i /></template>
  </span>
</template>
