<script setup lang="ts">
import { computed, nextTick, reactive, useTemplateRef } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import TrackList from '@/components/player/TrackList.vue'
import { useLocalPlaylistSelection } from '@/composables/useLocalPlaylistSelection'
import { usePlayer } from '@/composables/usePlayer'

const props = defineProps<{ indices: number[]; listKey: 'up' | 'lib' }>()
const { state } = usePlayer()
const { t } = useI18n()
const tools = useTemplateRef<HTMLElement>('tools')
const bar = useTemplateRef<HTMLElement>('bar')
const library = computed(() => props.listKey === 'lib')
const mode = reactive({
  /** 由使用者主动开启，翻页、排序与成功添加后仍可继续选择。 */
  selecting: false,
})
const toggleLabel = computed(() =>
  mode.selecting ? t('playlist.exitMultiselect') : t('playlist.multiselect')
)
const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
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

// 只在主动退出时清空本次选择；保存期间避免提前退出而丢失可重试的曲目。
function toggleSelection(): void {
  if (saving.value) return
  mode.selecting = !mode.selecting
  if (!mode.selecting) {
    selected.clear()
    tools.value?.querySelector<HTMLButtonElement>('.selection-toggle')?.focus()
  }
}

// 菜单会先消费自己的 Escape，列表只在多选中拦截返回首页的快捷键。
function exitSelection(event: KeyboardEvent): void {
  if (!mode.selecting || event.defaultPrevented || event.isComposing) return
  event.preventDefault()
  event.stopPropagation()
  toggleSelection()
}

// 退出淡出时立刻移出键盘顺序，防止连续 Tab 和空格重新选中整份列表。
function disableLeavingBar(element: Element): void {
  element.setAttribute('inert', '')
}

// 快速切回多选时，恢复可能被过渡复用的操作栏。
function enableEnteringBar(element: Element): void {
  element.removeAttribute('inert')
}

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
  <div
    class="flex min-w-0 flex-col"
    :class="{ 'mt-3': library, 'min-h-0 flex-1': library && !compact }"
    :tabindex="mode.selecting ? -1 : undefined"
    @keydown.esc="exitSelection"
  >
    <!-- 浏览时仅保留右侧入口；窄窗省略页头已有的曲目统计。 -->
    <div
      ref="tools"
      class="@container flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2"
      :class="{ 'mb-2': !library }"
    >
      <slot name="tools" />
      <div
        v-if="indices.length || mode.selecting"
        class="ml-auto flex items-center gap-3"
      >
        <span
          v-if="$slots.summary"
          class="hidden text-xs/5 text-white/70 tabular-nums @min-[460px]:block"
        >
          <slot name="summary" />
        </span>
        <BaseButton
          class="selection-toggle inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-xs/5 font-semibold whitespace-nowrap enabled:cursor-pointer disabled:opacity-55"
          :class="{
            'motion-safe:transition-colors motion-safe:duration-150':
              state.settings.motion,
          }"
          :icon="mode.selecting ? 'x' : 'list-checks'"
          :aria-pressed="mode.selecting"
          :aria-keyshortcuts="mode.selecting ? 'Escape' : undefined"
          :data-library-multiselect="library ? '' : undefined"
          :data-local-multiselect="library ? undefined : ''"
          :disabled="saving"
          @click="toggleSelection"
        >
          {{ toggleLabel }}
        </BaseButton>
      </div>
    </div>
    <!-- 勾选范围包含当前筛选结果的所有分页，复选框与行首选择列共用中心线。 -->
    <Transition
      name="selection"
      :css="state.settings.motion && !reducedMotion"
      @before-enter="enableEnteringBar"
      @before-leave="disableLeavingBar"
    >
      <div
        v-if="mode.selecting && indices.length"
        ref="bar"
        class="selection-bar flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-2.5 py-1 text-xs/5 font-semibold"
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
    </Transition>
    <!-- 本机曲库按列表播放，音乐库沿用自动计算每页行数的布局。 -->
    <TrackList
      v-if="indices.length"
      :indices="indices"
      :list-key="listKey"
      :fit-height="library && !compact"
      :play-as-queue="!library"
      :selectable="mode.selecting"
      :selected-indices="selected"
      @toggle-select="setTrackSelected"
    />
    <slot
      v-else
      name="empty"
    />
  </div>
</template>

<style scoped>
.selection-toggle {
  color: rgb(255 255 255 / 88%);
  border-color: rgb(255 255 255 / 16%);
  background: rgb(255 255 255 / 7%);
  backdrop-filter: blur(12px);
  box-shadow: 0 2px 6px rgb(0 0 0 / 8%);
}
.liquid-win .selection-toggle {
  border-color: rgb(255 255 255 / 30%);
  background: linear-gradient(
    165deg,
    rgb(255 255 255 / 16%),
    rgb(255 255 255 / 5%)
  );
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 40%);
  backdrop-filter: blur(10px) saturate(1.25);
}
.selection-toggle:enabled:is(:hover, [aria-pressed='true']) {
  color: white;
  border-color: rgb(255 255 255 / 38%);
  background-color: rgb(255 255 255 / 14%);
}
.selection-toggle:focus-visible {
  outline: 2px solid rgb(255 255 255 / 90%);
  outline-offset: 3px;
}
.selection-enter-active,
.selection-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}
.selection-enter-from,
.selection-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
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
