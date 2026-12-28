<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'

defineProps<{ author: string }>()
</script>

<template>
  <BaseButton
    icon="reply"
    class="comment-reply-button inline-flex min-h-7 items-center gap-1.5 rounded-full px-2 text-xs font-semibold text-white/75 transition-colors duration-150 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-white/75 motion-reduce:transition-none"
    :aria-label="`回复 ${author}`"
    title="回复"
    ><span>回复</span></BaseButton
  >
</template>

<style scoped>
.calm .comment-reply-button {
  transition: none;
}
</style>
