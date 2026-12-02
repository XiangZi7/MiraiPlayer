<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { useSlidingPill } from '@/composables/useSlidingPill'
const props = withDefaults(
  defineProps<{
    pageKey: string
    total?: number | null
    pageCount?: number
    slots?: (number | string)[]
    pageSize?: number
    unit?: '首' | '个歌单' | '位歌手' | '张专辑' | '个 MV' | '条评论' | '条回复' | '部播客' | '条节目'
    mode?: 'numbered' | 'cursor' | 'load-more'
    hasNext?: boolean
    continues?: boolean
    disabled?: boolean
    loading?: boolean
    compact?: boolean
  }>(),
  { pageSize: 10, unit: '首', mode: 'numbered' }
)
const current = defineModel<number>('current', { default: 1 })
const emit = defineEmits<{ more: [] }>()
const root = useTemplateRef<HTMLElement>('root')
// 优先使用实际可访问的页码数量，普通列表继续从条数和每页容量计算。
const pages = computed(
  () =>
    props.pageCount ??
    (props.mode === 'cursor'
      ? current.value + (props.hasNext ? 1 : 0)
      : Math.ceil((props.total ?? 0) / props.pageSize))
)
const pageLabel = computed(
  () =>
    ({
      首: '歌曲分页',
      个歌单: '歌单分页',
      位歌手: '歌手分页',
      张专辑: '专辑分页',
      '个 MV': 'MV 分页',
      条评论: '评论分页',
      条回复: '回复分页',
      部播客: '播客分页',
      条节目: '节目分页',
    })[props.unit]
)
const visible = computed(() =>
  props.mode === 'load-more' ? props.hasNext : pages.value > 1
)
const controlsDisabled = computed(() => props.disabled || props.loading)
// 末页未知时围绕当前位置显示已读页，避免把下一批的入口当作末页。
const slots = computed(() => {
  const count = pages.value,
    value = current.value
  if (props.continues) {
    const near = props.compact ? 1 : 2
    const first = Math.max(2, value - near)
    const last = Math.min(count, Math.max(near * 2 + 1, value + near))
    const shown = Array.from(
      { length: last - first + 1 },
      (_, index) => first + index
    )
    return first === 2 ? [1, ...shown] : [1, '…', ...shown]
  }
  if (props.compact && count > 5) {
    if (value < 4) return [1, 2, 3, '…', count]
    if (value > count - 3) return [1, '…', count - 2, count - 1, count]
    return [1, '…', value - 1, value, value + 1, '…', count]
  }
  if (count <= 7) return Array.from({ length: count }, (_, index) => index + 1)
  if (value <= 4) return [1, 2, 3, 4, 5, '…', count]
  if (value >= count - 3)
    return [1, '…', count - 4, count - 3, count - 2, count - 1, count]
  return [1, '…', value - 1, value, value + 1, '…', count]
})
useSlidingPill(root, () => String(current.value))

// 页码更新保留胶囊节点，供原稿 CSS 过渡从当前位置继续。
function go(page: number): void {
  if (controlsDisabled.value) return
  current.value = Math.max(1, Math.min(pages.value, page))
}
</script>
<template>
  <nav
    v-show="visible"
    ref="root"
    class="pager m-[18px_auto_6px] flex w-[fit-content] max-w-[100%] flex-wrap items-center justify-center gap-[3px] rounded-full p-[5px]"
    :class="{ 'pager-compact': compact }"
    :data-vue-pager="pageKey"
    :aria-label="pageLabel"
  >
    <BaseButton
      v-if="mode === 'load-more'"
      class="pg-btn pg-more min-h-8 place-items-center rounded-full px-3 text-xs font-semibold"
      aria-label="加载更多回复"
      :disabled="disabled"
      :loading="loading"
      @click="emit('more')"
    >
      加载更多回复
    </BaseButton>
    <template v-else>
      <BaseButton
        class="pg-btn h-[34px] min-w-[34px] place-items-center rounded-full border-none bg-transparent p-[0_7px] font-mono text-[12.5px] font-extrabold text-inherit"
        :disabled="controlsDisabled || current <= 1"
        aria-label="上一页"
        @click="go(current - 1)"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M14.5 5.5L8 12l6.5 6.5" /></svg
      ></BaseButton>
      <template
        v-for="(page, index) in slots"
        :key="index"
      >
        <span
          v-if="page === '…'"
          class="pg-ellipsis min-w-[20px] text-center text-[12px] font-extrabold opacity-[.45]"
          aria-hidden="true"
          >…</span
        >
        <BaseButton
          v-else
          class="pg-btn h-[34px] min-w-[34px] place-items-center rounded-full border-none bg-transparent p-[0_7px] font-mono text-[12.5px] font-extrabold text-inherit"
          :class="{ on: page === current }"
          :disabled="controlsDisabled && page !== current"
          :data-slide-value="String(page)"
          :aria-label="'第 ' + page + ' 页'"
          :aria-current="page === current ? 'page' : undefined"
          @click="go(Number(page))"
          >{{ page }}</BaseButton
        >
      </template>
      <template v-if="continues">
        <span
          class="pg-ellipsis min-w-[20px] text-center text-[12px] font-extrabold opacity-[.45]"
          aria-hidden="true"
          >…</span
        >
        <span class="sr-only">后面还有评论</span>
      </template>
      <BaseButton
        class="pg-btn h-[34px] min-w-[34px] place-items-center rounded-full border-none bg-transparent p-[0_7px] font-mono text-[12.5px] font-extrabold text-inherit"
        :disabled="controlsDisabled || current >= pages"
        aria-label="下一页"
        @click="go(current + 1)"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9.5 5.5L16 12l-6.5 6.5" /></svg
      ></BaseButton>
      <span
        v-if="total != null"
        class="pg-total m-[0_8px_0_6px] text-[11px] font-bold whitespace-nowrap opacity-[.6]"
        >共 {{ total }} {{ unit }}</span
      ><span
        class="pg-pill pointer-events-none absolute top-[0] left-[0] z-[0] rounded-full opacity-[0]"
        data-slide-pill
        aria-hidden="true"
      />
    </template>
  </nav>
</template>

<style scoped>
.pager-compact {
  margin-block: 0;
  gap: 2px;
  padding: 4px;
}
.pager-compact .pg-btn {
  min-width: 28px;
  min-height: 28px;
  height: 28px;
}
.pager-compact .pg-ellipsis {
  min-width: 12px;
}
.pager-compact .pg-total {
  display: none;
}
.pg-more {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}
.pg-more,
.pager-compact .pg-more {
  min-width: 7.5rem;
}
.pg-more:enabled:hover {
  background: rgb(255 255 255 / 10%);
}
.pg-btn:focus-visible {
  outline: 2px solid rgb(255 255 255 / 80%);
  outline-offset: 1px;
}
.calm .pg-pill {
  transition: none;
}
</style>
