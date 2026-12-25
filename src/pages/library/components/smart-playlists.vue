<script setup lang="ts">
import { computed, toRefs, useId } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'

const { state, controller } = usePlayer()
const { smartOpen } = toRefs(state)
const indices = computed(() => controller()?.smartList() || [])
const previewId = useId()
const expanded = computed(() => smartOpen.value === 'rewind')
const preview = computed(() => expanded.value ? indices.value : indices.value.slice(0, 4))
</script>

<template>
  <!-- 音乐库智能歌单区：从实际曲库抽取每日曲目，支持展开预览。 -->
  <div
    class="smart-card rounded-[16px] border border-transparent p-5"
    :class="{ open: smartOpen === 'rewind' }"
  >
    <div class="smart-head flex items-start justify-between gap-[10px]">
      <!-- 智能歌单图标底衬：与设置页分组图标同一 24px 平涂色块配方。 -->
      <span
        class="smart-chip"
        aria-hidden="true"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M16 3h5v5" />
          <path d="M4 20 21 3" />
          <path d="M21 16v5h-5" />
          <path d="m15 15 6 6" />
          <path d="m4 4 5 5" />
        </svg>
      </span>
      <div class="smart-txt">
        <b>随机重温</b><span>每天从曲库抽取一组歌曲</span>
      </div>
      <span
        class="smart-meta pt-[3px] text-xs whitespace-nowrap opacity-[.65]"
        >{{ indices.length }} 首</span
      >
    </div>
    <div class="smart-acts mt-4 flex flex-wrap gap-2">
      <!-- 智能歌单按钮：从当天曲库推荐建立播放队列。 -->
      <BaseButton
        class="smart-play min-h-[32px] rounded-full border-none p-[7px_15px] text-[12px] font-extrabold"
        :disabled="!indices.length"
        @click="controller()?.playSmart()"
        >播放全部</BaseButton
      >
      <!-- 曲目预览按钮：展开当前的推荐结果。 -->
      <BaseButton
        v-if="indices.length > 4"
        class="smart-tog min-h-[32px] rounded-full bg-transparent p-[7px_13px] text-[12px] font-extrabold text-inherit"
        :aria-expanded="expanded"
        :aria-controls="previewId"
        @click="smartOpen = expanded ? null : 'rewind'"
        >{{ expanded ? '收起' : '查看全部 ' + indices.length + ' 首' }}</BaseButton
      >
    </div>
    <div :id="previewId" class="mt-4">
      <Transition name="smart-preview" mode="out-in" :css="state.settings.motion">
        <!-- 默认预览前四首，展开后展示同一批真实曲目。 -->
        <TrackList
          :key="String(expanded)"
          :indices="preview"
          list-key="rewind"
          number-by-position
          empty="暂无可推荐的曲目"
          empty-art="/images/pop-boombox.webp"
        >
          <template #empty-action>
            <!-- 没有可播放曲目时提供导入入口。 -->
            <BaseButton class="empty-action" @click="controller()?.navigate('connect')">导入音乐</BaseButton>
          </template>
        </TrackList>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
/* 图标与两行歌单信息对齐。 */
.smart-chip {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  flex: none;
  border-radius: 8px;
  background: var(--pop-violet);
  color: #fff;
}
.smart-chip svg {
  width: 18px;
  height: 18px;
}
/* 图标底衬加入后标题区占满中间，右侧计数保持贴边。 */
.smart-txt {
  flex: 1;
  min-width: 0;
}
@media (prefers-reduced-motion: no-preference) {
  .smart-preview-enter-active,
  .smart-preview-leave-active {
    transition: opacity 180ms ease;
  }
  .smart-preview-enter-from,
  .smart-preview-leave-to {
    opacity: 0;
  }
}
</style>
