<script setup lang="ts">
import { computed, nextTick, reactive, useTemplateRef, watch } from 'vue'
import QueueList, { queueRowHeight } from '@/components/player/QueueList.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { createUniPlaylist, downloadUniPlaylist } from '@/services/player/uni-playlist'

const props = defineProps<{ compact?: boolean; showCurrent?: boolean }>()
const { state, tracks, controller } = usePlayer()
const search = reactive({
  // 筛选只属于当前队列入口，关闭后重开时回到完整队列。
  query: '',
})
const input = useTemplateRef<HTMLInputElement>('input')
const list = useTemplateRef<InstanceType<typeof QueueList>>('list')
const total = computed(() => state.queue?.length ?? 0)
const hasCurrent = computed(() => state.queue?.includes(state.idx) ?? false)
const resultCount = computed(() => list.value?.resultCount ?? 0)
const undoLabel = computed(() => {
  const removal = state.queueRemoval
  const title = removal && tracks[removal.index]?.title
  return title ? `撤销移出《${title}》` : '撤销上一次移出'
})

// 移除队列里最后一首时，列表即将卸载，先把焦点移到仍然可用的搜索框。
watch(
  total,
  count => {
    const viewport = list.value?.$el
    if (
      !count &&
      state.queueRemoval &&
      viewport instanceof HTMLElement &&
      viewport.contains(document.activeElement)
    )
      input.value?.focus({ preventScroll: true })
  },
  { flush: 'pre' }
)

// 全屏气泡为退场保留列表，下次打开前清除上次输入。
watch(
  () => props.showCurrent,
  visible => {
    if (visible) search.query = ''
  },
  { flush: 'sync' }
)

// 清除文本后保留输入焦点，便于继续查找另一首歌。
function clearSearch(): void {
  search.query = ''
  input.value?.focus({ preventScroll: true })
}

// 从任意筛选结果回到完整队列，为正在播放的歌曲恢复滚动和焦点。
async function locateCurrent(): Promise<void> {
  search.query = ''
  await nextTick()
  await list.value?.revealCurrent()
}

// 撤销保留现有筛选，能看到恢复的曲目时聚焦该行，否则回到搜索框。
async function undoRemoval(): Promise<void> {
  const restored = controller()?.undoQueueRemoval()
  if (restored === undefined) return
  await nextTick()
  if (!(await list.value?.revealPosition(restored)))
    input.value?.focus({ preventScroll: true })
}

// 导出完整队列，保留实际顺序和重复项，并告知不支持的曲目数量。
function exportQueue(): void {
  const songs = (state.queue ?? []).flatMap(index => tracks[index] ? [tracks[index]!] : [])
  try {
    const { document, omitted } = createUniPlaylist('播放队列', songs)
    if (!document.item_count) throw new Error('队列中没有可交换的歌曲。')
    downloadUniPlaylist(document)
    if (omitted) notify(`已导出 ${document.item_count} 首，跳过 ${omitted} 首不支持交换的曲目。`)
  } catch (error) {
    notify(error instanceof Error ? error.message : '无法导出播放队列。', 'error')
  }
}

// 键盘从搜索框进入首末匹配项，编辑键与输入法选词交由浏览器处理。
function searchKeydown(event: KeyboardEvent): void {
  if (
    event.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    list.value?.browse(event)
}

// 面板标题和触发按钮也能把方向键、翻页键交给同一个虚拟列表。
function browse(event: KeyboardEvent): void {
  list.value?.browse(event)
}

// 外侧关闭检测需要识别经 Teleport 挂在玻璃根层的曲目菜单。
function containsMenu(target: EventTarget | null): boolean {
  return list.value?.containsMenu(target) ?? false
}

// 移出最后一条匹配结果后，原行菜单的回退焦点可继续用于搜索。
function recoverSearchFocus(event: FocusEvent): void {
  if (
    !resultCount.value &&
    event.target instanceof HTMLElement &&
    event.target.matches('.queue-viewport')
  )
    input.value?.focus({ preventScroll: true })
}

defineExpose({ browse, containsMenu })
</script>

<template>
  <div
    class="flex min-h-0 min-w-0 flex-col"
    @focusin="recoverSearchFocus"
  >
    <div
      v-if="total || state.queueRemoval"
      class="queue-tools mb-2 flex shrink-0 items-center gap-1"
      :class="{ 'queue-motion': state.settings.motion }"
    >
      <div
        class="search-box queue-search flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[10px] px-2"
        role="search"
        aria-label="队列内搜索"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          aria-hidden="true"
        >
          <circle
            cx="10.5"
            cy="10.5"
            r="6.5"
          />
          <path d="m16 16 5 5" />
        </svg>
        <input
          ref="input"
          v-model="search.query"
          type="search"
          data-queue-search
          placeholder="歌名或歌手"
          aria-label="在队列中搜索歌名或歌手"
          autocomplete="off"
          class="min-w-0 flex-1 bg-transparent"
          @keydown.stop="searchKeydown"
        />
        <span
          v-if="search.query.trim()"
          data-queue-results
          role="status"
          aria-live="polite"
          class="shrink-0 text-[10px] text-white/65 tabular-nums"
          ><span class="sr-only">匹配</span>{{ resultCount }} 首</span
        >
        <Transition
          name="queue-clear"
          :css="state.settings.motion"
        >
          <BaseButton
            v-if="search.query"
            data-queue-clear
            aria-label="清空队列搜索"
            title="清空搜索"
            class="queue-action grid size-6 shrink-0 place-items-center rounded-md"
            @click="clearSearch"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              aria-hidden="true"
            >
              <path d="m6 6 12 12M18 6 6 18" />
            </svg>
          </BaseButton>
        </Transition>
      </div>
      <BaseButton
        data-queue-current
        :disabled="!hasCurrent"
        aria-label="定位当前播放"
        title="定位当前播放"
        class="queue-action grid size-8 shrink-0 place-items-center rounded-lg"
        @click="locateCurrent"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          aria-hidden="true"
        >
          <circle
            cx="12"
            cy="12"
            r="7"
          />
          <circle
            cx="12"
            cy="12"
            r="2"
          />
          <path d="M12 2v3m0 14v3M2 12h3m14 0h3" />
        </svg>
      </BaseButton>
      <BaseButton
        data-queue-undo
        :disabled="!state.queueRemoval"
        :aria-label="undoLabel"
        :title="undoLabel"
        class="queue-action flex h-8 shrink-0 items-center gap-1 rounded-lg px-1.5"
        @click="undoRemoval"
      >
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.8"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path
            d="m9 5-5 5 5 5m-5-5h10a6 6 0 0 1 0 12"
            transform="translate(0 -1)"
          /></svg
        >撤销
      </BaseButton>
      <BaseButton
        v-if="total"
        data-uni-export-queue
        icon="file-down"
        aria-label="将播放队列导出为 Uni Playlist"
        title="导出 Uni Playlist"
        class="queue-action inline-flex h-8 shrink-0 items-center gap-1 rounded-lg px-1.5"
        @click="exportQueue"
      >导出</BaseButton>
    </div>
    <!-- 用完整队列确定面板高度，使输入、清空或出现零结果时搜索框都留在原位。 -->
    <div
      v-if="total"
      class="relative flex min-h-0 flex-col"
      :class="{ 'max-h-[max(240px,55vh)]': !compact }"
      :style="{ height: total * queueRowHeight + 'px' }"
    >
      <QueueList
        ref="list"
        class="flex-1"
        :search="search.query"
        :show-current="showCurrent"
        :compact="compact"
      />
      <p
        v-if="search.query.trim() && !resultCount"
        data-queue-no-match
        class="pointer-events-none absolute inset-0 m-0 grid place-content-center text-center text-xs text-white/70"
      >
        没有匹配的歌曲
      </p>
    </div>
    <EmptyState
      v-if="!total && compact"
      class="min-h-[120px]"
      icon="playlist"
      label="播放队列为空"
    />
  </div>
</template>

<style scoped>
.queue-tools {
  font-size: 12px;
  line-height: 16px;
}
.queue-search input {
  font: inherit;
}
.queue-search input::-webkit-search-cancel-button {
  display: none;
}
.queue-search:focus-within,
.queue-action:focus-visible {
  outline: 2px solid rgb(255 255 255 / 74%);
  outline-offset: -2px;
}
.queue-action {
  color: rgb(255 255 255 / 82%);
}
.queue-tools svg {
  width: 15px;
  height: 15px;
}
.queue-action:enabled:hover {
  background-color: rgb(255 255 255 / 12%);
  color: white;
}
.queue-action:disabled {
  opacity: 0.4;
}
@media (prefers-reduced-motion: no-preference) {
  .queue-motion .queue-action {
    transition:
      opacity 140ms ease,
      background-color 140ms ease,
      color 140ms ease;
  }
  .queue-clear-enter-active,
  .queue-clear-leave-active {
    transition: opacity 160ms ease;
  }
  .queue-clear-enter-from,
  .queue-clear-leave-to {
    opacity: 0;
  }
}
</style>
