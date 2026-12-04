<script lang="ts">
// 一行含底部间距，用于虚拟滚动及搜索面板的可见高度估算。
export const queueRowHeight = 53
const navigationKeys = new Set([
  'ArrowUp',
  'ArrowDown',
  'Home',
  'End',
  'PageUp',
  'PageDown',
])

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
const queueRows = computed(() => {
  const seen = new Map<number, number>()
  return (state.queue ?? []).map((index, position) => {
    const occurrence = seen.get(index) ?? 0
    seen.set(index, occurrence + 1)
    return { index, position, key: `${index}:${occurrence}` }
  })
})
const currentPosition = computed(() =>
  state.queue?.[state.queuePosition] === state.idx
    ? state.queuePosition
    : (state.queue?.indexOf(state.idx) ?? -1)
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
// 按筛选结果滚动，下一帧为实际队列项恢复焦点。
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
  const selector =
    `[data-qpos="${row.position}"]` +
    (focus === 'more' ? ' [data-queue-more]' : '')
  const element = viewport.querySelector<HTMLElement>(selector)
  if (!element?.getClientRects().length) return false
  if (focus) element.focus({ preventScroll: true })
  return !focus || document.activeElement === element
}
// 队列工具按实际位置定位，被当前条件筛掉时交给调用方处理焦点。
function revealPosition(position: number, focus = true): Promise<boolean> {
  return reveal(
    results.value.findIndex(row => row.position === position),
    focus
  )
}
// 用户点击定位时聚焦当前行，首次打开弹层时只调整可见区域。
function revealCurrent(focus = true): Promise<boolean> {
  return revealPosition(currentPosition.value, focus)
}
// 排序后继续操作原曲目；移除后接续原位置的相邻曲目，保留行或更多按钮的焦点。
watch(queueRows, async (rows, previous) => {
  const viewport = containerProps.ref.value
  const focused = document.activeElement
  const row = focused?.closest<HTMLElement>('[data-view-pos]')
  if (!viewport || !row || !viewport.contains(row)) return
  const oldRow = previous[Number(row.dataset.qpos)]
  const oldPosition = Number(row.dataset.viewPos)
  const focus = focused?.hasAttribute('data-queue-more') ? 'more' : true
  await nextTick()
  const active = document.activeElement
  if (
    queueRows.value !== rows ||
    !viewport.isConnected ||
    (active !== focused && active !== document.body && active !== viewport)
  )
    return
  if (!resultCount.value) {
    viewport.focus({ preventScroll: true })
    return
  }
  const removed = state.queueRemoval
  const newPosition =
    removed?.position === oldRow?.position && removed?.index === oldRow?.index
      ? -1
      : results.value.findIndex(item => item.key === oldRow?.key)
  const position =
    newPosition >= 0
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
      const page = Math.max(
        1,
        Math.floor(viewport.clientHeight / queueRowHeight)
      )
      const firstVisible = Math.floor(viewport.scrollTop / queueRowHeight)
      const anchor = position < 0 ? firstVisible : position
      const offset = event.key === 'PageUp' ? -page : page
      target = Math.max(0, Math.min(anchor + offset, length - 1))
      if (target !== anchor)
        scrollTo(Math.max(0, firstVisible + target - anchor), {
          behavior: 'instant',
        })
    }
  }
  void reveal(target)
}
// 修改搜索条件后从结果首行展示，输入框继续接收键盘输入。
watch(
  keyword,
  () => {
    menu.value?.close()
    end()
    scrollTo(0, { behavior: 'instant' })
  },
  { flush: 'post' }
)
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
defineExpose({
  browse,
  containsMenu,
  resultCount,
  revealCurrent,
  revealPosition,
})
const drag = reactive({
  /** 正在拖动的真实队列位置。 */ source: null as number | null,
  /** 拖放指针所在的真实队列位置。 */ over: null as number | null,
  /** 是否放到目标之后。 */ after: false,
})

// 记录真实队列位置，使重复曲目也能单独拖动。
function start(event: DragEvent, position: number): void {
  drag.source = position
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(position))
  }
}

// 根据目标行的中线标记前插或后插，筛选后仍使用原队列位置。
function hover(event: DragEvent, position: number): void {
  if (drag.source === null || drag.source === position) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  drag.over = position
  drag.after = event.clientY - rect.top > rect.height / 2
}

// 结束拖拽后清除拖放标记，防止残留高亮。
function end(): void {
  drag.source = null
  drag.over = null
  drag.after = false
}

// 整份队列替换时放弃旧队列上仍在进行的拖动与曲目菜单。
watch(
  () => state.queue,
  () => {
    end()
    menu.value?.close(true)
  }
)

// 在原队列内移动一个位置上的曲目，保留其他歌曲的相对顺序。
function drop(event: DragEvent, position: number): void {
  event.preventDefault()
  if (
    drag.source !== null &&
    drag.source !== position &&
    drag.over === position
  )
    controller()?.moveQueue(drag.source, position + Number(drag.after))
  end()
}

// 菜单接收当前项在完整队列的位置，让重复歌曲各自保留一套操作。
function openMenu(
  event: MouseEvent | KeyboardEvent,
  index: number,
  position: number
): void {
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
      () => {
        if (state.queue?.[position] === index)
          controller()?.selectQueuePosition(position)
      },
      index,
      position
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
        v-for="{ data: { index, position, key }, index: viewPosition } in list"
        :key="key"
        class="qrow cursor-pointer"
        :class="[
          compact ? 'fsq-item' : 'qitem',
          {
            on: position === currentPosition,
            dragging: drag.source === position,
            'drop-before': drag.over === position && !drag.after,
            'drop-after': drag.over === position && drag.after,
          },
        ]"
        :data-ti="index"
        :data-qpos="position"
        :data-view-pos="viewPosition"
        draggable="true"
        role="button"
        tabindex="0"
        @click="controller()?.selectQueuePosition(position)"
        @contextmenu="openMenu($event, index, position)"
        @keydown="openMenu($event, index, position)"
        :aria-current="position === currentPosition ? 'true' : undefined"
        @keydown.enter.self.stop.prevent="
          controller()?.selectQueuePosition(position)
        "
        @keydown.space.self.stop.prevent="
          controller()?.selectQueuePosition(position)
        "
        @dragstart="start($event, position)"
        @dragover="hover($event, position)"
        @dragleave="drag.over = null"
        @dragend="end"
        @drop="drop($event, position)"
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
          :aria-expanded="
            menu?.activeToggleTrigger
              ?.closest('[data-qpos]')
              ?.getAttribute('data-qpos') === String(position)
          "
          @click.stop="openMenu($event, index, position)"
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
        <TrackPlaybackBars :active="position === currentPosition" />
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
