<script setup lang="ts">
import {
  computed,
  nextTick,
  reactive,
  ref,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useResizeObserver } from '@vueuse/core'
import TrackRow from '@/components/player/TrackRow.vue'
import TrackTableHeader from '@/components/player/TrackTableHeader.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import { usePlayer } from '@/composables/usePlayer'
import { sortTrackIndices } from '@/services/player/library'
import { shuffledOrder } from '@/services/player/shuffle'
import { isPlayableTrack } from '@/services/player/local-audio'
import { catalogPlaybackKey } from '@/services/player/preferences'
import type { SourceTrack } from '@/types/prototype'

const props = defineProps<{
  indices: number[]
  listKey: string
  empty?: string
  emptyArt?: string
  emptyIcon?:
    | 'music'
    | 'search'
    | 'playlist'
    | 'download'
    | 'upload'
    | 'link'
    | 'heart'
    | 'history'
  playAsQueue?: boolean
  preserveOccurrences?: boolean
  numberByPosition?: boolean
  fitHeight?: boolean
  sourceTracks?: SourceTrack[]
  selectable?: boolean
  selectedIndices?: ReadonlySet<number>
  reorder?: (from: number, to: number) => Promise<number | undefined>
}>()
const emit = defineEmits<{
  playSource: [index: number, order: number[]]
  toggleSelect: [index: number, selected: boolean]
}>()
const { state, tracks, controller } = usePlayer()
const reorderable = computed(() => !!props.reorder)
const viewport = useTemplateRef<HTMLElement>('viewport')
const scrollArea = useTemplateRef<HTMLElement>('scrollArea')
const height = ref(0)
const trackRowHeight = 52
const paginationHeight = 70

useResizeObserver(
  () => (props.fitHeight ? viewport.value : null),
  ([entry]) => {
    if (entry && entry.contentRect.height > 0)
      height.value = entry.contentRect.height
  }
)

const pageSize = computed(() => {
  if (!props.fitHeight || !height.value) return 10
  const availableRows = Math.floor(height.value / trackRowHeight)
  if (props.indices.length <= availableRows) return Math.max(1, availableRows)
  return Math.max(
    1,
    Math.floor((height.value - paginationHeight) / trackRowHeight)
  )
})
const rows = computed(() => props.sourceTracks ?? tracks)
const sorted = computed(() =>
  sortTrackIndices(rows.value, props.indices, state.sorts[props.listKey])
)
const current = computed({
  get: () =>
    Math.min(
      state.pg[props.listKey] || 1,
      Math.max(1, Math.ceil(sorted.value.length / pageSize.value))
    ),
  set: page => {
    state.pg[props.listKey] = page
  },
})
const visible = computed(() =>
  sorted.value.slice(
    (current.value - 1) * pageSize.value,
    current.value * pageSize.value
  )
)
// 窗口缩放只在已有实测尺寸时调整页码，首次挂载沿用该列表的历史页。
watch([pageSize, height], ([size, measured], [oldSize, previous]) => {
  if (!previous || measured === previous || size === oldSize) return
  const page = state.pg[props.listKey] || 1
  if (page <= 1) return
  const first = Math.min(
    (page - 1) * oldSize,
    Math.max(0, sorted.value.length - 1)
  )
  current.value = Math.floor(first / size) + 1
})
// 只复位列表内部的滚动位置，不影响外层页面和键盘焦点。
watch([current, () => state.sorts[props.listKey]], () => {
  if (props.fitHeight && scrollArea.value) scrollArea.value.scrollTop = 0
})
const selectedPosition = computed(() => {
  if (!props.preserveOccurrences) return -1
  const queue = state.queue
  if (queue?.[state.queuePosition] === state.idx) {
    const playablePositions = sorted.value.flatMap((index, position) =>
      isPlayableTrack(rows.value[index]) ? [position] : []
    )
    if (
      queue.length === playablePositions.length &&
      queue.every((index, i) => index === sorted.value[playablePositions[i]!])
    )
      return playablePositions[state.queuePosition] ?? -1
  }
  return sorted.value.indexOf(state.idx)
})

// 选择曲目回到同一播放器，保留原稿自动播放与切歌动画的顺序。
function play(index: number, position = 0): void {
  if (props.sourceTracks) emit('playSource', index, sorted.value)
  else if (props.preserveOccurrences)
    controller()?.playOrderedTracks(sorted.value, position)
  else if (props.playAsQueue) controller()?.playTracks(sorted.value, index)
  else controller()?.selectTrack(index, true)
}

const { idx } = toRefs(state)
// 外部列表按平台及发行版本高亮当前行，酷狗同 hash 的其他专辑保持未选中。
function isCurrent(index: number, position: number): boolean {
  if (props.preserveOccurrences) return selectedPosition.value === position
  if (!props.sourceTracks) return index === idx.value
  const song = rows.value[index]?.catalog
  const current = tracks[idx.value]?.catalog
  return (
    !!song &&
    !!current &&
    catalogPlaybackKey(song) === catalogPlaybackKey(current)
  )
}
// 拖动排序使用完整列表位置，重复曲目也能单独移动。
const drag = reactive({
  /** 正在拖动的完整列表位置。 */
  source: null as number | null,
  /** 拖放指针所在的完整列表位置。 */
  over: null as number | null,
  /** 是否放到目标行之后。 */
  after: false,
})

// 记录拖动来源，供目标行根据指针位置决定插入前后。
function startReorder(event: DragEvent, position: number): void {
  if (!reorderable.value) return
  drag.source = position
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(position))
  }
}

// 目标行按中线标记前插或后插，并允许浏览器触发 drop。
function overReorder(event: DragEvent, position: number): void {
  if (!reorderable.value || drag.source === null || drag.source === position)
    return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  drag.over = position
  drag.after = event.clientY - rect.top > rect.height / 2
}

// 离开当前目标行时只清理同一位置的高亮。
function leaveReorder(position: number): void {
  if (drag.over === position) drag.over = null
}

// 完成一次拖放，按目标行前后发出插入位置并清除拖动状态。
function dropReorder(event: DragEvent, position: number): void {
  if (!reorderable.value) return
  event.preventDefault()
  if (
    drag.source !== null &&
    drag.source !== position &&
    drag.over === position
  ) {
    void moveRow(drag.source, position + Number(drag.after))
  }
  endReorder()
}

// 取消拖动或列表切换时清除所有拖放标记。
function endReorder(): void {
  drag.source = null
  drag.over = null
  drag.after = false
}

// 拖动手柄上的上下方向键移动相邻位置，边界位置保持不变。
function stepReorder(position: number, step: -1 | 1): void {
  if (!reorderable.value) return
  const target = position + step
  if (target < 0 || target >= sorted.value.length) return
  void moveRow(position, step > 0 ? position + 2 : position - 1)
}

let moveRevision = 0
// 仅在保存成功后跟随曲目翻页。用户已离开或开始新操作时不再抢占焦点。
async function moveRow(from: number, to: number): Promise<void> {
  if (!props.reorder) return
  const revision = ++moveRevision
  const previousPage = current.value
  const focus = document.activeElement
  const index = sorted.value[from]
  const position = await props.reorder(from, to)
  if (
    position === undefined ||
    revision !== moveRevision ||
    !reorderable.value ||
    !viewport.value?.isConnected ||
    previousPage !== current.value ||
    sorted.value[position] !== index ||
    (document.activeElement !== focus &&
      document.activeElement !== document.body)
  )
    return
  current.value = Math.floor(position / pageSize.value) + 1
  await nextTick()
  if (
    revision !== moveRevision ||
    visible.value[position % pageSize.value] !== index
  )
    return
  const handles =
    viewport.value?.querySelectorAll<HTMLButtonElement>('.row-drag')
  const handle = handles?.[position % pageSize.value]
  handle?.focus({ preventScroll: true })
  handle?.scrollIntoView({
    block: 'nearest',
    inline: 'nearest',
    behavior: 'instant',
  })
}

// 翻页、切换排序、过滤或外部同步后，取消基于旧位置的拖放。
watch([reorderable, current, sorted], endReorder)

// 按钮状态和实际起播位置使用同一份排序，避免本机与在线列表各自判断。
const firstPlayable = computed(() =>
  sorted.value.findIndex(index => isPlayableTrack(rows.value[index]))
)

// 从第一首可播放曲目开始，保留列表中的真实位置。
function playFirst(): void {
  const position = firstPlayable.value
  if (position >= 0) play(sorted.value[position]!, position)
}
// 随机播放只打乱能播放的曲目，资料暂缺的行继续留在原歌单中。
function playShuffled(): void {
  const order = shuffledOrder(
    sorted.value.filter(index => isPlayableTrack(rows.value[index])),
    state.shuffle
  )
  const first = order[0]
  if (first === undefined) return
  if (props.sourceTracks) emit('playSource', first, order)
  else if (props.preserveOccurrences) controller()?.playOrderedTracks(order, 0)
  else if (props.playAsQueue) controller()?.playTracks(order, first)
  else controller()?.selectTrack(first, true)
}
defineExpose({ playFirst, playShuffled, firstPlayable })
</script>

<template>
  <div :class="{ 'flex min-h-0 flex-1 flex-col': fitHeight }">
    <TrackTableHeader
      v-if="indices.length"
      :class="{ 'panel-scroll library-scroll overflow-y-hidden': fitHeight }"
      :selectable="selectable"
      :reorderable="reorderable"
    />
    <div
      ref="viewport"
      :class="{ 'flex flex-1 flex-col': fitHeight }"
      :style="
        fitHeight
          ? { minHeight: trackRowHeight + paginationHeight + 'px' }
          : undefined
      "
    >
      <div
        ref="scrollArea"
        data-vue-tracklist
        tabindex="-1"
        :class="{
          'panel-scroll library-scroll flex min-h-0 flex-1 flex-col overflow-y-auto':
            fitHeight,
        }"
      >
        <!-- 满页平分剩余高度，短页保持原始行高，不把空白留在满页末尾。 -->
        <TrackRow
          v-for="(index, position) in visible"
          :key="reorderable ? index : `${index}:${position}`"
          :class="{ 'flex-1': fitHeight && visible.length === pageSize }"
          :track="rows[index]!"
          :number="
            playAsQueue || numberByPosition
              ? (current - 1) * pageSize + position + 1
              : index + 1
          "
          :active="isCurrent(index, (current - 1) * pageSize + position)"
          :selectable="selectable"
          :selected="selectedIndices?.has(index) ?? false"
          :reorderable="reorderable"
          :dragging="drag.source === (current - 1) * pageSize + position"
          :drop-before="
            drag.over === (current - 1) * pageSize + position && !drag.after
          "
          :drop-after="
            drag.over === (current - 1) * pageSize + position && drag.after
          "
          @play="play(index, (current - 1) * pageSize + position)"
          @select="emit('toggleSelect', index, $event)"
          @reorder-start="
            startReorder($event, (current - 1) * pageSize + position)
          "
          @reorder-over="
            overReorder($event, (current - 1) * pageSize + position)
          "
          @reorder-leave="leaveReorder((current - 1) * pageSize + position)"
          @reorder-drop="
            dropReorder($event, (current - 1) * pageSize + position)
          "
          @reorder-end="endReorder"
          @reorder-step="
            step => stepReorder((current - 1) * pageSize + position, step)
          "
        />
        <!-- 空态波普贴纸：页面传入插画时以 framed 贴纸图加文案呈现，未传时沿用原图标空态。 -->
        <div
          v-if="!indices.length && (emptyArt || $slots['empty-art'])"
          class="tl-empty"
          data-empty-state
          role="group"
          :aria-label="empty || '暂无歌曲'"
        >
          <slot name="empty-art">
            <img
              class="pop-sticker pop-sticker--framed tl-empty-art"
              style="--pop-sticker-angle: -3deg"
              :src="emptyArt"
              alt=""
              loading="lazy"
              decoding="async"
            />
          </slot>
          <p>{{ empty || '暂无歌曲' }}</p>
          <slot name="empty-action" />
        </div>
        <EmptyState
          v-else-if="!indices.length"
          :class="{ 'min-h-[140px]': !fitHeight }"
          :icon="emptyIcon || 'music'"
          :label="empty || '暂无歌曲'"
        />
      </div>
      <PaginationBar
        :class="{ 'shrink-0': fitHeight }"
        v-model:current="current"
        :page-key="listKey"
        :total="indices.length"
        :page-size="pageSize"
      />
    </div>
  </div>
</template>

<style scoped>
/* 空态贴纸块：与搜索页波普空态同一规格，贴纸图在上、说明文案在下。 */
.tl-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin-block: auto;
  padding: 28px 16px;
}
.tl-empty-art {
  width: 132px;
  height: 132px;
  border-radius: 16px;
  object-fit: cover;
}
.tl-empty p {
  max-width: 420px;
  font-size: 12.5px;
  line-height: 1.6;
  text-align: center;
  opacity: 0.76;
}
</style>
