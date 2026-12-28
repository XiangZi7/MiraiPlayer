<script setup lang="ts">
import { computed, nextTick, reactive, useTemplateRef, watch } from 'vue'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import QueueList, { queueRowHeight } from '@/components/player/QueueList.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'

const emit = defineEmits<{ browse: []; close: [] }>()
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
    <!-- 底栏与全屏共用标题和计数，右栏沿用正在播放区域自己的小标题。 -->
    <header
      v-if="compact"
      class="mx-1 mt-0.5 mb-2.5 flex shrink-0 items-center gap-2"
    >
      <h3 class="shrink-0 text-base/6 font-bold">播放队列</h3>
      <span class="flyout-count">{{ total }} 首</span>
      <span
        v-if="state.radioOn"
        class="truncate rounded-full bg-rose-300/12 px-2 text-[11px] text-rose-200"
        title="私人 FM 续播中"
        >私人 FM 续播中</span
      >
      <BaseButton
        class="flyout-close ml-auto"
        icon="x"
        aria-label="关闭播放队列"
        @click="emit('close')"
      />
    </header>
    <div
      v-if="total || state.queueRemoval"
      class="queue-tools relative mb-2 flex shrink-0 items-center gap-1.5"
      :class="{ 'queue-motion': state.settings.motion }"
    >
      <div
        class="queue-search flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl px-2.5"
        role="search"
        aria-label="队列内搜索"
      >
        <Icon
          :icon="uiIcons.search"
          class="size-4 shrink-0 text-white/60"
          aria-hidden="true"
        />
        <input
          ref="input"
          v-model="search.query"
          type="search"
          data-queue-search
          placeholder="搜索歌曲、歌手"
          aria-label="在队列中搜索歌名或歌手"
          autocomplete="off"
          class="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/55"
          @keydown.stop="searchKeydown"
        />
        <span
          v-if="search.query.trim()"
          data-queue-results
          role="status"
          aria-live="polite"
          class="shrink-0 text-[11px] text-white/65 tabular-nums"
          ><span class="sr-only">匹配</span>{{ resultCount }} 首</span
        >
        <Transition
          name="queue-clear"
          :css="state.settings.motion"
        >
          <BaseButton
            v-if="search.query"
            icon="x"
            data-queue-clear
            aria-label="清空队列搜索"
            title="清空搜索"
            class="queue-action -mr-1 grid size-6 shrink-0 place-items-center rounded-full"
            @click="clearSearch"
          />
        </Transition>
      </div>
      <BaseButton
        icon="locate-fixed"
        data-queue-current
        :disabled="!hasCurrent"
        aria-label="定位当前播放"
        title="定位当前播放"
        class="queue-action grid size-9 shrink-0 place-items-center rounded-xl"
        @click="locateCurrent"
      />
      <Transition
        name="queue-clear"
        :css="state.settings.motion"
      >
        <BaseButton
          v-if="state.queueRemoval"
          icon="rotate-ccw"
          data-queue-undo
          :aria-label="undoLabel"
          :title="undoLabel"
          class="queue-action flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl px-2"
          @click="undoRemoval"
        >
          撤销
        </BaseButton>
      </Transition>
    </div>
    <!-- 用完整队列确定面板高度，使输入、清空或出现零结果时搜索框都留在原位。 -->
    <div
      v-if="total"
      class="relative flex min-h-0 flex-col"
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
    <div
      v-if="!total"
      class="panel-scroll grid min-h-0 justify-items-center gap-3 overflow-y-auto py-7 text-[13px]"
      data-empty-state
      role="group"
      aria-label="播放队列为空"
    >
      <Icon
        :icon="uiIcons['list-music']"
        class="size-7 text-white/55"
        aria-hidden="true"
      />
      <p class="text-white/75">播放队列为空</p>
      <BaseButton
        class="rounded-full bg-white/10 px-4 py-1.5 font-medium hover:bg-white/15 focus-visible:ring-2"
        @click="emit('browse')"
        >去曲库选歌</BaseButton
      >
    </div>
  </div>
</template>

<style scoped>
.queue-tools {
  font-size: 13px;
  line-height: 18px;
}
.queue-search {
  background: var(--flyout-soft, rgb(255 255 255 / 8%));
}
.queue-search:focus-within {
  background: rgb(255 255 255 / 11%);
}
.queue-search input {
  font: inherit;
}
.queue-search input::-webkit-search-cancel-button {
  display: none;
}
.queue-search:focus-within,
.queue-action:focus-visible {
  outline: 2px solid var(--flyout-accent, white);
  outline-offset: -2px;
}
.queue-action {
  color: rgb(255 255 255 / 82%);
}
.queue-action:enabled:hover {
  background-color: rgb(255 255 255 / 12%);
  color: white;
}
.queue-action:disabled {
  opacity: 0.4;
}
@media (prefers-reduced-motion: no-preference) {
  .queue-motion :is(.queue-search, .queue-action) {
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
