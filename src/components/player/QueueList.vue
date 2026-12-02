<script lang="ts">
// 一行含底部间距，用于虚拟滚动及搜索面板的可见高度估算。
export const queueRowHeight = 53
const navigationKeys = new Set(['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

// 队列入口和已展开的列表使用相同的导航按键。
export function isQueueNavigationKey(key: string): boolean {
  return navigationKeys.has(key)
}
</script>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useVirtualList } from '@vueuse/core'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseContextMenu from '@/components/ui/BaseContextMenu.vue'
import TrackPlaybackBars from '@/components/player/TrackPlaybackBars.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { useTrackContext } from '@/components/player/track-context'
import { usePlayer } from '@/composables/usePlayer'
import { formatTime } from '@/utils/format'

const props = defineProps<{
  compact?: boolean
  showCurrent?: boolean
  search?: string
}>()
const { state, tracks, controller } = usePlayer()
const menu = useTemplateRef<InstanceType<typeof BaseContextMenu>>('menu')
const { sections } = useTrackContext()
const queueRows = computed(() =>
  (state.queue ?? []).map((index, position) => ({ index, position }))
)
const keyword = computed(() =>
  (props.search ?? '').normalize('NFKC').trim().toLowerCase()
)
// 第一次搜索时建立歌名与歌手索引，连续输入只筛选缓存好的文字。
const searchText = computed(() =>
  queueRows.value.map(({ index }) => {
    const track = tracks[index]!
    return (track.title + ' ' + track.artist).normalize('NFKC').toLowerCase()
  })
)
const results = computed(() => {
  if (!keyword.value) return queueRows.value
  const terms = keyword.value.split(/\s+/)
  const text = searchText.value
  return queueRows.value.filter(({ position }) =>
    terms.every(term => text[position]!.includes(term))
  )
})
const resultCount = computed(() => results.value.length)
const { list, wrapperProps, containerProps, scrollTo } = useVirtualList(
  results,
  {
    itemHeight: queueRowHeight,
    overscan: 4,
  }
)
// 滚动按结果中的行号计算，下一帧根据曲目身份聚焦，以免筛选或重排后指向另一首歌。
async function reveal(
  position: number,
  focus: boolean | 'more' = true
): Promise<boolean> {
  const row = results.value[position]
  const viewport = containerProps.ref.value
  if (!viewport || !row) return false
  const top = position * queueRowHeight
  if (
    top < viewport.scrollTop ||
    top + queueRowHeight > viewport.scrollTop + viewport.clientHeight
  )
    scrollTo(position, { block: 'nearest', behavior: 'instant' })
  await nextTick()
  const attribute = focus === 'more' ? 'data-queue-more' : 'data-ti'
  const element = viewport.querySelector<HTMLElement>(`[${attribute}="${row.index}"]`)
  if (!element?.getClientRects().length) return false
  if (focus) element.focus({ preventScroll: true })
  return !focus || document.activeElement === element
}
// 工具栏和撤销操作按真实曲目定位；被当前条件筛掉时交给调用方处理焦点。
function revealTrack(index: number, focus = true): Promise<boolean> {
  return reveal(results.value.findIndex(row => row.index === index), focus)
}
// 用户点击定位时聚焦当前行，首次打开弹层时只调整可见区域。
function revealCurrent(focus = true): Promise<boolean> {
  return revealTrack(state.idx, focus)
}
// 排序后继续操作原曲目；移除后接续原位置的相邻曲目，保留行或更多按钮的焦点。
watch(queueRows, async rows => {
  const viewport = containerProps.ref.value
  const focused = document.activeElement
  const row = focused?.closest<HTMLElement>('[data-view-pos]')
  if (!viewport || !row || !viewport.contains(row)) return
  const index = Number(row.dataset.ti)
  const oldPosition = Number(row.dataset.viewPos)
  const focus = focused?.hasAttribute('data-queue-more') ? 'more' : true
  await nextTick()
  const active = document.activeElement
  if (
    queueRows.value !== rows || !viewport.isConnected ||
    (active !== focused && active !== document.body && active !== viewport)
  ) return
  if (!resultCount.value) {
    viewport.focus({ preventScroll: true })
    return
  }
  const newPosition = results.value.findIndex(item => item.index === index)
  const position = newPosition >= 0
    ? newPosition
    : Math.min(oldPosition, resultCount.value - 1)
  await reveal(position, focus)
})
// 弹出队列直接显示当前曲目，侧栏保持自己的滚动位置。
onMounted(() => {
  if (props.compact) void revealCurrent(false)
})
// 键盘在匹配的曲目间移动；每次翻页使用当前窗口可完整显示的行数。
function browse(event: KeyboardEvent): void {
  if (!isQueueNavigationKey(event.key)) return
  event.stopPropagation()
  event.preventDefault()
  const length = resultCount.value
  const viewport = containerProps.ref.value
  if (!viewport || !length) return
  const position = Number(
    (event.target as HTMLElement)?.closest?.<HTMLElement>('[data-view-pos]')
      ?.dataset.viewPos ?? -1
  )
  let target: number
  switch (event.key) {
    case 'Home':
      target = 0
      break
    case 'End':
      target = length - 1
      break
    case 'ArrowUp':
      target = position <= 0 ? length - 1 : position - 1
      break
    case 'ArrowDown':
      target = (position + 1) % length
      break
    default: {
      const page = Math.max(1, Math.floor(viewport.clientHeight / queueRowHeight))
      const firstVisible = Math.floor(viewport.scrollTop / queueRowHeight)
      const anchor = position < 0 ? firstVisible : position
      const offset = event.key === 'PageUp' ? -page : page
      target = Math.max(0, Math.min(anchor + offset, length - 1))
      if (target !== anchor)
        scrollTo(Math.max(0, firstVisible + target - anchor), { behavior: 'instant' })
    }
  }
  void reveal(target)
}
// 修改搜索条件后从结果首行展示，输入框继续接收键盘输入。
watch(keyword, () => {
  menu.value?.close()
  end()
  scrollTo(0, { behavior: 'instant' })
}, { flush: 'post' })
// 全屏气泡的离场期间保留内容，下次展开时重新定位。
watch(
  () => props.showCurrent,
  visible => {
    if (visible) void revealCurrent(false)
    else {
      menu.value?.close()
      end()
    }
  },
  { flush: 'post' }
)
// 底栏队列识别移到玻璃根层的子菜单，点击操作时保持队列展开。
function containsMenu(target: EventTarget | null): boolean {
  return menu.value?.contains(target) ?? false
}
defineExpose({ browse, containsMenu, resultCount, revealCurrent, revealTrack })
const drag = reactive({
  /** 正在拖动的曲目索引。 */ source: null as number | null,
  /** 拖放指针所在的曲目索引。 */ over: null as number | null,
  /** 是否放到目标之后。 */ after: false,
})

// 记录拖动曲目的身份，放置时再读取它在真实队列中的位置。
function start(event: DragEvent, index: number, position: number): void {
  drag.source = index
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(position))
  }
}

// 根据目标行的中线标记前插或后插，筛选结果仍按曲目身份高亮。
function hover(event: DragEvent, index: number): void {
  if (drag.source === null || drag.source === index) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  drag.over = index
  drag.after = event.clientY - rect.top > rect.height / 2
}

// 结束拖拽后清除拖放标记，防止残留高亮。
function end(): void {
  drag.source = null
  drag.over = null
  drag.after = false
}

// 整份队列替换时放弃旧队列上仍在进行的拖动与曲目菜单。
watch(() => state.queue, () => {
  end()
  menu.value?.close(true)
})

// 把筛选视图中的源曲目和目标曲目映射回完整队列，保留其他歌曲的相对顺序。
function drop(event: DragEvent, index: number): void {
  event.preventDefault()
  const queue = state.queue
  if (drag.source !== null && drag.source !== index && queue) {
    const from = queue.indexOf(drag.source)
    const to = queue.indexOf(index)
    if (from >= 0 && to >= 0) controller()?.moveQueue(from, to + (drag.after ? 1 : 0))
  }
  end()
}
const { idx } = toRefs(state)

// 每个队列共用一个浮层，打开时记录真实曲目索引，虚拟位置变化后仍操作原曲目。
function openMenu(event: MouseEvent | KeyboardEvent, index: number): void {
  if (!menu.value?.handles(event)) return
  const track = tracks[index]
  const entry = event.currentTarget
  if (!(entry instanceof HTMLElement) || !track) return
  const toggleTrigger =
    entry.closest<HTMLButtonElement>('[data-queue-more]') ??
    entry.querySelector<HTMLButtonElement>('[data-queue-more]')
  const trigger =
    event.target instanceof Node && toggleTrigger?.contains(event.target)
      ? toggleTrigger
      : entry
  menu.value.open(event, {
    label: `《${track.title}》的队列操作`,
    sections: sections(
      track,
      () => controller()?.selectTrack(index, true),
      index
    ),
    trigger,
    toggleTrigger,
    fallbackFocus: () => containerProps.ref.value,
  })
}
</script>

<template>
  <div
    v-bind="containerProps"
    class="queue-viewport panel-scroll min-h-0"
    :class="{ 'sidebar-queue': !compact }"
    tabindex="-1"
    @keydown="browse"
  >
    <div
      v-bind="wrapperProps"
      :class="compact ? 'fsq-list' : 'queue'"
    >
      <div
        v-for="{ data: { index, position }, index: viewPosition } in list"
        :key="index"
        class="qrow cursor-pointer"
        :class="[
          compact ? 'fsq-item' : 'qitem',
          {
            on: index === idx,
            dragging: drag.source === index,
            'drop-before': drag.over === index && !drag.after,
            'drop-after': drag.over === index && drag.after,
          },
        ]"
        :data-ti="index"
        :data-qpos="position"
        :data-view-pos="viewPosition"
        draggable="true"
        role="button"
        tabindex="0"
        @click="controller()?.selectTrack(index, true)"
        @contextmenu="openMenu($event, index)"
        @keydown="openMenu($event, index)"
        :aria-current="index === idx ? 'true' : undefined"
        @keydown.enter.self.stop.prevent="
          controller()?.selectTrack(index, true)
        "
        @keydown.space.self.stop.prevent="
          controller()?.selectTrack(index, true)
        "
        @dragstart="start($event, index, position)"
        @dragover="hover($event, index)"
        @dragleave="drag.over = null"
        @dragend="end"
        @drop="drop($event, index)"
      >
        <span
          class="qdrag grid w-[13px] flex-none cursor-grab place-items-center opacity-[.35]"
          aria-hidden="true"
          ><svg
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <circle
              cx="9"
              cy="6"
              r="1.6"
            />
            <circle
              cx="15"
              cy="6"
              r="1.6"
            />
            <circle
              cx="9"
              cy="12"
              r="1.6"
            />
            <circle
              cx="15"
              cy="12"
              r="1.6"
            />
            <circle
              cx="9"
              cy="18"
              r="1.6"
            />
            <circle
              cx="15"
              cy="18"
              r="1.6"
            /></svg
        ></span>
        <CoverThumbnail
          :size="40"
          loading="lazy"
          :src="tracks[index]!.cover"
          alt=""
        /><span class="qt"
          ><b>{{ tracks[index]!.title }}</b
          ><span>{{ tracks[index]!.artist }}</span></span
        >
        <BaseButton
          class="qnext grid h-[26px] w-[26px] flex-none cursor-pointer place-items-center rounded-[8px] border-none bg-transparent p-0 text-inherit opacity-[.6] focus-visible:outline focus-visible:outline-white/70"
          :data-queue-more="index"
          title="更多操作"
          :aria-label="`《${tracks[index]!.title}》的更多操作`"
          aria-haspopup="menu"
          :aria-expanded="menu?.activeToggleTrigger?.dataset.queueMore === String(index)"
          @click.stop="openMenu($event, index)"
          ><svg
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <circle
              cx="5"
              cy="12"
              r="1.6"
            />
            <circle
              cx="12"
              cy="12"
              r="1.6"
            />
            <circle
              cx="19"
              cy="12"
              r="1.6"
            /></svg
        ></BaseButton>
        <span class="qd">{{ formatTime(tracks[index]!.dur) }}</span>
        <TrackPlaybackBars :active="index === idx" />
      </div>
    </div>
    <BaseContextMenu
      ref="menu"
      :motion="state.settings.motion"
    />
  </div>
</template>
<style scoped>
.queue-viewport {
  overflow-anchor: none;
  overscroll-behavior: contain;
}
.sidebar-queue {
  max-height: max(240px, 55vh);
}
.queue,
.fsq-list {
  display: block;
}
.queue-viewport .qrow {
  box-sizing: border-box;
  height: 49px;
  margin-bottom: 4px;
}
.qt span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
