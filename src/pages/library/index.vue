<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import SelectableTrackList from '@/components/player/SelectableTrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { formatTime } from '@/utils/format'

const { tracks, controller } = usePlayer()
const { t } = useI18n()
const indices = computed(() => tracks.map((_, index) => index))
const totalTime = computed(() =>
  formatTime(tracks.reduce((sum, track) => sum + track.dur, 0))
)
</script>

<template>
  <div
    class="page-panel hidden h-full"
    data-panel="library"
  >
    <div class="flex h-full min-h-0 flex-col">
      <!-- 音乐库分类：每个标签页独立展示对应内容。 -->
      <LibraryTabs flush />
      <!-- 空库状态：贴纸框插画作空态视觉，替代排序行与列表。 -->
      <div
        v-if="!indices.length"
        class="lib-pop-empty panel-scroll overflow-y-auto"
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
        <!-- 空曲库可直接进入内容导入。 -->
        <BaseButton
          class="empty-action"
          @click="controller()?.navigate('connect')"
          >导入音乐</BaseButton
        >
      </div>
      <!-- 排序、曲目统计和多选共用工具栏。 -->
      <SelectableTrackList
        v-else
        :indices="indices"
        list-key="lib"
      >
        <template #tools>
          <!-- 歌曲排序：复用播放器排序按钮。 -->
          <PlayerTabs
            kind="segment"
            class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
            role="group"
            :aria-label="t('playlist.sort')"
            hook="data-sort"
            :options="[
              { label: t('recent.default'), value: 'lib:def' },
              { label: t('recent.songTitle'), value: 'lib:title' },
              { label: t('nav.artist'), value: 'lib:artist' },
              { label: t('table.duration'), value: 'lib:dur' },
            ]"
          />
        </template>
        <template #summary>
          {{ t('charts.trackCount', { count: indices.length }) }} ·
          {{ totalTime }}
        </template>
      </SelectableTrackList>
    </div>
  </div>
</template>

<style scoped>
/* 空库视觉：贴纸框插画居中，文案跟随其后，占满列表剩余高度。 */
.lib-pop-empty {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: safe center;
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
