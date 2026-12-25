<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import { computed, ref } from 'vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import { usePlayerStore } from '@/stores/player'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
const { state, tracks, controller } = usePlayer()
const library = usePlayerStore()
const source = ref('current')
const sources = [
  { label: '当前收藏', value: 'current' },
  { label: '旧版本机收藏', value: 'legacy' },
]
const likedIndices = computed(() =>
  tracks.map((_, index) => index).filter(index => state.liked[index])
)
const visibleIndices = computed(() => source.value === 'legacy' ? library.legacyFavoriteIndices : likedIndices.value)
</script>

<template>
  <!-- liked 页面：保留原稿内容区域与交互顺序。 -->
  <div
    class="page-panel hidden h-full"
    data-panel="liked"
  >
    <div class="flex h-full min-h-0 flex-col">
      <!-- 页头波普点缀：与详情页同一半调配方，只铺标签条与排序条一带。 -->
      <div class="lib-pop-head">
        <span
          class="lib-pop-dots pop-halftone"
          aria-hidden="true"
        />
        <!-- 页面分类与排序组件：复用公共标签条和原稿滑动胶囊。 -->
        <LibraryTabs flush />
        <!-- 收藏与最近播放共用紧凑排序布局，分类标签已说明当前页面。 -->
        <div
          v-if="visibleIndices.length || library.legacyFavoriteIndices.length"
          class="sortbar mt-3 mb-1 flex flex-none flex-wrap items-center gap-2"
        >
          <!-- 升级前保存在本机的在线曲目仍可点播，红心始终反映当前账号。 -->
          <SlidingTabs
            v-if="library.legacyFavoriteIndices.length"
            v-model="source"
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            aria-label="收藏来源"
            :options="sources"
          />
          <PlayerTabs
            v-if="visibleIndices.length"
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            aria-label="列表排序"
            hook="data-sort"
            :options="[
              { label: '默认', value: 'liked:def' },
              { label: '歌名', value: 'liked:title' },
              { label: '歌手', value: 'liked:artist' },
              { label: '时长', value: 'liked:dur' },
            ]"
          />
        </div>
      </div>
      <!-- 歌曲列表组件：统一曲目选择、排序、分页及播放状态。 -->
      <Transition
        name="favorite-source"
        mode="out-in"
        :css="state.settings.motion"
      >
        <TrackList
          :key="source"
          :indices="visibleIndices"
          list-key="liked"
          fit-height
          empty-icon="heart"
          empty="点击歌曲旁的爱心，就能在这里找到喜欢的音乐。"
        >
          <template #empty-art>
            <!-- 独立的方形波普图标，避免从横版海报裁掉主体。 -->
            <div class="favorite-art pop-sticker pop-sticker--framed" aria-hidden="true">
              <Icon :icon="uiIcons.heart" />
            </div>
          </template>
          <template #empty-action>
            <!-- 未收藏时可直接跳回首页发现歌曲。 -->
            <BaseButton class="empty-action" @click="controller()?.navigate('home')">去发现音乐</BaseButton>
          </template>
        </TrackList>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.favorite-art {
  --pop-sticker-angle: -6deg;
  display: grid;
  place-items: center;
  width: 124px;
  aspect-ratio: 1;
  border-radius: 20px;
  margin-bottom: 8px;
  background:
    radial-gradient(#14152a55 1px, transparent 1.5px) 0 0 / 7px 7px,
    linear-gradient(135deg,#ffe55a,#ffa832);
}
.favorite-art :deep(path) {
  fill: var(--pop-pink);
}
.favorite-art svg {
  width: 68%;
  height: 68%;
  fill: var(--pop-pink);
  color: var(--pop-ink);
  stroke-width: 1.6px;
  filter: drop-shadow(2px 4px 0 white) drop-shadow(2px 4px 0 var(--pop-ink));
}

@media (prefers-reduced-motion: no-preference) {
  .favorite-source-enter-active,
  .favorite-source-leave-active {
    transition: opacity 180ms ease;
  }
  .favorite-source-enter-from,
  .favorite-source-leave-to {
    opacity: 0;
  }
}
/* 页头半调点阵：与歌手详情页同一配方（点阵色 9%、同尺寸），只铺页头带。 */
.lib-pop-head {
  position: relative;
}
.lib-pop-dots {
  position: absolute;
  inset: -4px -8px;
  --pop-halftone-color: rgb(255 255 255 / 9%);
}
.lib-pop-head > :not(.lib-pop-dots) {
  position: relative;
}
</style>
