<script setup lang="ts">
import { computed } from 'vue'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { useLocalPlaylistSelection } from '@/composables/useLocalPlaylistSelection'
import { formatTime } from '@/utils/format'

const { state, tracks } = usePlayer()
const indices = computed(() => tracks.map((_, index) => index))
const totalTime = computed(() =>
  formatTime(tracks.reduce((sum, track) => sum + track.dur, 0))
)
const {
  selected,
  selectedCount,
  allSelected,
  playlistOptions,
  toggleAllSelected,
  setTrackSelected,
  addSelectedToPlaylist,
} = useLocalPlaylistSelection(indices)
</script>

<template>
  <div
    class="page-panel hidden h-full"
    data-panel="library"
  >
    <div class="flex h-full min-h-0 flex-col">
      <!-- 音乐库页头横幅：波普插画图右文左，标题与曲目数坐左侧薄荷留白区，深色字保证对比。 -->
      <div class="lib-pop-banner">
        <img
          class="lib-pop-art"
          src="/images/pop-library.webp"
          alt=""
          decoding="async"
        />
        <div class="lib-pop-text">
          <h3>音乐库</h3>
          <p>{{ indices.length }} 首歌曲 · 共 {{ totalTime }}</p>
        </div>
      </div>
      <!-- 音乐库分类：每个标签页独立展示对应内容。 -->
      <LibraryTabs flush />
      <!-- 空库状态：贴纸框插画作空态视觉，替代排序行与列表。 -->
      <div
        v-if="!indices.length"
        class="lib-pop-empty"
      >
        <img
          class="pop-sticker pop-sticker--framed lib-pop-empty-art"
          style="--pop-sticker-angle: -3deg"
          src="/images/pop-boombox.webp"
          alt=""
          decoding="async"
        />
        <b>曲库还是空的</b>
        <p>去「内容导入」关联平台歌单或登记本地曲目，歌曲会出现在这里。</p>
      </div>
      <template v-else>
        <div
          class="mt-3 flex flex-none flex-wrap items-center justify-between gap-2"
        >
          <!-- 歌曲排序：复用播放器排序按钮。 -->
          <PlayerTabs
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            aria-label="列表排序"
            hook="data-sort"
            :options="[
              { label: '默认', value: 'lib:def' },
              { label: '歌名', value: 'lib:title' },
              { label: '歌手', value: 'lib:artist' },
              { label: '时长', value: 'lib:dur' },
            ]"
          />
          <span class="text-xs opacity-70"
            >{{ indices.length }} 首 · {{ totalTime }}</span
          >
        </div>
        <div
          class="mt-2 flex flex-none flex-wrap items-center gap-2 rounded-[13px] border border-white/10 px-3 py-2"
          data-library-selection-bar
        >
          <label
            class="inline-flex cursor-pointer items-center gap-2 text-xs leading-5 font-semibold text-white/85"
          >
            <BaseCheckbox
              :model-value="allSelected"
              aria-label="全选当前列表"
              data-library-select-all
              @update:model-value="toggleAllSelected"
            />
            全选
          </label>
          <span
            class="text-xs leading-5 text-white/65"
            data-library-selected-count
            >已选 {{ selectedCount }} 首</span
          >
          <BaseChoiceMenu
            class="ml-auto"
            label="选择歌单"
            display-value="添加到歌单"
            value=""
            action-menu
            :options="playlistOptions"
            :enabled="selectedCount > 0"
            :motion="state.settings.motion"
            @select="addSelectedToPlaylist"
          />
        </div>
        <!-- 曲库列表：根据当前窗口可用高度分页。 -->
        <TrackList
          :indices="indices"
          list-key="lib"
          fit-height
          selectable
          :selected-indices="selected"
          @toggle-select="setTrackSelected"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
/* 页头波普横幅：插画铺满、人物在右，左侧薄荷留白承载深色标题，高度克制不挤压列表。 */
.lib-pop-banner {
  position: relative;
  flex: none;
  height: 136px;
  margin-bottom: 14px;
  overflow: hidden;
  border-radius: 20px;
}
.lib-pop-art {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 32%;
}
.lib-pop-text {
  position: relative;
  display: flex;
  height: 100%;
  flex-direction: column;
  justify-content: center;
  padding: 0 26px;
  color: var(--pop-ink);
}
.lib-pop-text h3 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.01em;
}
.lib-pop-text p {
  margin: 5px 0 0;
  font-size: 12.5px;
  font-weight: 600;
  opacity: 0.72;
}
/* 空库视觉：贴纸框插画居中，文案跟随其后，占满列表剩余高度。 */
.lib-pop-empty {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px 16px;
  text-align: center;
}
.lib-pop-empty-art {
  width: 156px;
  height: 156px;
  margin-bottom: 8px;
  border-radius: 20px;
  object-fit: cover;
}
.lib-pop-empty b {
  font-size: 15px;
  font-weight: 800;
}
.lib-pop-empty p {
  margin: 0;
  max-width: 340px;
  font-size: 12.5px;
  line-height: 1.65;
  opacity: 0.6;
}
</style>
