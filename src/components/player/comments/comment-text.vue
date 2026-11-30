<script setup lang="ts">
import { computed, reactive } from 'vue'
import type { MusicPlatform } from '@/api'
import { splitNeteaseEmoji } from '@/components/player/comments/netease-emoji'

const props = defineProps<{ text: string; platform: MusicPlatform }>()
// 其他平台没有这套表情映射，正文与原始字符保持一致。
const parts = computed(() =>
  props.platform === 'netease'
    ? splitNeteaseEmoji(props.text)
    : [{ text: props.text, iconId: undefined }]
)
// 图片无法读取时保留原来的括号表情文字。
const unavailable = reactive(new Set<number>())

// 当前图标加载失败后，同一段评论里的重复图标也回退到原文。
function keepText(id: number): void {
  unavailable.add(id)
}
</script>

<template>
  <!-- 正文和引用使用同一个行内渲染器，前后文字与换行按原文排列。 -->
  <span data-comment-text
    ><template
      v-for="(part, index) in parts"
      :key="index"
      ><img
        v-if="part.iconId !== undefined && !unavailable.has(part.iconId)"
        :src="
          'https://s1.music.126.net/style/web2/emt/emoji_' +
          part.iconId +
          '.png'
        "
        :alt="part.text"
        class="comment-emoji"
        width="21"
        height="21"
        loading="lazy"
        decoding="async"
        referrerpolicy="no-referrer"
        data-comment-emoji
        @error="keepText(part.iconId)"
      /><template v-else>{{ part.text }}</template></template
    ></span
  >
</template>

<style scoped>
.comment-emoji {
  display: inline-block;
  width: 1.45em;
  height: 1.45em;
  object-fit: contain;
  vertical-align: -0.3em;
}
</style>
