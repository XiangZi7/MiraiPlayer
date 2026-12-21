<script setup lang="ts">
import { computed, nextTick, useTemplateRef } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import TrackList from '@/components/player/TrackList.vue'
import { useLocalPlaylistSelection } from '@/composables/useLocalPlaylistSelection'
import { usePlayer } from '@/composables/usePlayer'

const props = defineProps<{ indices: number[]; listKey: 'up' | 'lib' }>()
const { state } = usePlayer()
const { t } = useI18n()
const bar = useTemplateRef<HTMLElement>('bar')
const library = computed(() => props.listKey === 'lib')
// 矮窗和窄窗留给整页滚动，避免页签、操作栏与分页挤掉全部歌曲行。
const compact = useMediaQuery('(max-width: 640px), (max-height: 720px)')
const {
  selected,
  selectedCount,
  allSelected,
  playlistOptions,
  saving,
  toggleAllSelected,
  setTrackSelected,
  addSelectedToPlaylist,
} = useLocalPlaylistSelection(computed(() => props.indices))

// 保存成功后按钮会禁用；失败则将焦点留在可重试的按钮上。
async function submit(value: string): Promise<void> {
  const root = bar.value
  const ownedFocus = root?.contains(document.activeElement)
  await addSelectedToPlaylist(value)
  await nextTick()
  if (
    !ownedFocus ||
    !root?.isConnected ||
    document.activeElement !== document.body
  )
    return
  root
    .querySelector<HTMLElement>('.choice-trigger:enabled')
    ?.focus({ preventScroll: true })
  if (document.activeElement === document.body)
    root.querySelector('input')?.focus({ preventScroll: true })
}
</script>

<template>
  <!-- 两个曲库共用操作栏，勾选范围包含当前筛选结果的所有分页。 -->
  <div
    ref="bar"
    class="selection-bar flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-2.5 py-1.5 text-xs/5 font-semibold"
    :class="library ? 'mt-2' : 'mb-2'"
    :data-library-selection-bar="library ? '' : undefined"
    :data-local-selection-bar="library ? undefined : ''"
  >
    <label
      class="inline-flex min-h-8 cursor-pointer items-center gap-2 text-white/90"
    >
      <BaseCheckbox
        :model-value="allSelected"
        :indeterminate="selectedCount > 0 && !allSelected"
        :aria-label="t('playlist.selectList')"
        :data-library-select-all="library ? '' : undefined"
        :data-local-select-all="library ? undefined : ''"
        @update:model-value="toggleAllSelected"
      />
      {{ t('playlist.selectAll') }}
    </label>
    <span
      role="status"
      class="font-medium text-white/75 tabular-nums"
      :data-library-selected-count="library ? '' : undefined"
      :data-local-selected-count="library ? undefined : ''"
      >{{ t('playlist.selected', { count: selectedCount }) }}</span
    >
    <BaseChoiceMenu
      class="ml-auto"
      :label="t('playlist.choose')"
      :display-value="t('playlist.add')"
      trigger-icon="list-plus"
      value=""
      action-menu
      :options="playlistOptions"
      :enabled="selectedCount > 0 && !saving"
      :busy="saving"
      :motion="state.settings.motion"
      @select="submit"
    />
  </div>
  <!-- 本机曲库按列表播放，音乐库沿用自动计算每页行数的布局。 -->
  <TrackList
    :indices="indices"
    :list-key="listKey"
    :fit-height="library && !compact"
    :play-as-queue="!library"
    selectable
    :selected-indices="selected"
    @toggle-select="setTrackSelected"
  />
</template>

<style scoped>
.selection-bar {
  border-color: rgb(255 255 255 / 15%);
  background: rgb(17 19 29 / 32%);
  box-shadow: 0 3px 12px rgb(0 0 0 / 8%);
  backdrop-filter: blur(12px);
}
.liquid-win .selection-bar {
  border-color: rgb(255 255 255 / 28%);
  background:
    linear-gradient(160deg, rgb(255 255 255 / 12%), rgb(255 255 255 / 3%)),
    rgb(14 20 24 / 24%);
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 32%),
    0 4px 14px rgb(0 0 0 / 10%);
  backdrop-filter: blur(10px) saturate(1.25);
}
.selection-bar :deep(.choice-trigger) {
  height: 32px;
  font-size: 12px;
  line-height: 20px;
}
</style>
