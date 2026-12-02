<script setup lang="ts">
import {
  computed,
  nextTick,
  onDeactivated,
  reactive,
  toRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener, useResizeObserver, useTimeoutFn } from '@vueuse/core'
import { getSearchSuggestions, type MusicPlatform } from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { platformNames } from '@/services/player/catalog'

const props = defineProps<{ variant: 'titlebar' | 'page'; label?: string }>()
const searchLabel = computed(() => props.label ?? (props.variant === 'titlebar' ? '搜索曲库' : '搜索歌曲、歌手'))
const { state, tracks, controller } = usePlayer()
const draft = toRef(state, 'queryDraft')
const anchor = useTemplateRef<HTMLFormElement>('anchor')
const input = useTemplateRef<HTMLInputElement>('input')
const bubble = useTemplateRef<HTMLElement>('bubble')
const clearButton = useTemplateRef<HTMLButtonElement>('clearButton')
const listId = useId()
const ui = reactive({
  /** 当前输入框是否展开联想或搜索历史。 */ open: false,
  /** 中文等输入法是否正在组词。 */ composing: false,
  /** 当前草稿与平台对应的在线联想词。 */ suggestions: [] as string[],
  /** 联想区的加载、空态与不可用状态。 */ phase: 'idle' as 'idle' | 'loading' | 'failed',
  /** 键盘当前选中的候选项。 */ active: -1,
  /** 相对于播放器的左边距。 */ left: 0,
  /** 气泡顶部与输入框对齐的纵向位置。 */ top: 0,
  /** 气泡宽度受可用窗口宽度限制。 */ width: 0,
  /** 气泡内容可占用的剩余高度。 */ maxHeight: 0,
})
const keyword = computed(() => draft.value.trim())
const platformLabel = computed(() =>
  state.searchPlatform === 'local' ? '本地曲库' : platformNames[state.searchPlatform]
)
const listLabel = computed(() => keyword.value ? '搜索联想' : '最近搜索')
const entries = computed(() => {
  if (ui.composing) return []
  if (!keyword.value) return state.searchHistory
  if (state.searchPlatform !== 'local') return ui.suggestions
  const localWords = tracks.flatMap(track =>
    track.catalog ? [] : [track.title, ...(track.artists ?? [track.artist]), track.album]
  )
  return collectSuggestions(localWords, keyword.value.toLowerCase())
})
const statusText = computed(() => {
  if (ui.composing || entries.value.length) return ''
  if (!keyword.value) return '暂无搜索记录'
  if (ui.phase === 'loading') return '正在查找联想词…'
  return ui.phase === 'failed' ? '暂时无法获取联想词' : '暂无联想词'
})

// 清理平台关键词与本地元数据，保持原顺序并限制下拉列表项数。
function collectSuggestions(words: unknown[], keyword = ''): string[] {
  const unique = new Map<string, string>()
  for (const value of words) {
    if (typeof value !== 'string') continue
    const word = value.trim()
    const key = word.toLowerCase()
    if (!word || word.length > 100 || !key.includes(keyword) || unique.has(key)) continue
    unique.set(key, word)
    if (unique.size === 8) break
  }
  return [...unique.values()]
}

// 防抖后读取当前平台联想，只有未取消的请求可以更新候选与状态。
async function loadSuggestions(platform: MusicPlatform, word: string, signal: AbortSignal) {
  try {
    const words = await getSearchSuggestions(platform, word, signal)
    if (!signal.aborted) {
      ui.suggestions = collectSuggestions(words)
      ui.phase = 'idle'
    }
  } catch {
    if (!signal.aborted) ui.phase = 'failed'
  }
}

const { start, stop } = useTimeoutFn(loadSuggestions, 220, { immediate: false })

// 输入、切换曲库、关闭气泡或开始组词时立即取消旧联想和键盘选择。
watch(
  [() => ui.open, keyword, () => state.searchPlatform, () => ui.composing],
  ([open, word, platform, composing], _, onCleanup) => {
    ui.active = -1
    ui.suggestions = []
    ui.phase = 'idle'
    if (!open || !word || composing || platform === 'local') return
    const request = new AbortController()
    ui.phase = 'loading'
    start(platform, word, request.signal)
    onCleanup(() => {
      stop()
      request.abort()
    })
  },
  { flush: 'sync' }
)

// 在玻璃根层对齐搜索框，滚出可视区域时收起气泡。
function align(): void {
  const host = anchor.value?.closest<HTMLElement>('[data-player]')
  if (!ui.open || !anchor.value || !host) return
  const box = anchor.value.getBoundingClientRect()
  const frame = host.getBoundingClientRect()
  const clip = anchor.value.closest('main')?.getBoundingClientRect() ?? frame
  if (box.bottom <= clip.top || box.top >= clip.bottom) return close()
  ui.width = Math.min(Math.max(220, box.width), 420, host.clientWidth - 16)
  ui.left = Math.max(
    8,
    Math.min(
      box.left - frame.left - host.clientLeft,
      host.clientWidth - ui.width - 8
    )
  )
  ui.top = box.bottom - frame.top - host.clientTop + 6
  ui.maxHeight = Math.min(300, host.clientHeight - ui.top - 8)
  if (ui.maxHeight < 70) close()
}

// 聚焦、点击或编辑输入框时打开气泡，并按当前输入定位。
function show(): void {
  ui.open = true
  align()
}

// 收起当前搜索气泡，取消等待中的联想。
function close(): void {
  ui.open = false
}

// 回车或点击放大镜才提交当前关键词，并打开搜索页。
function submit(word = draft.value): void {
  if (ui.composing) return
  const player = controller()
  if (!player) return
  close()
  player.setQuery(word)
  if (state.page !== 'search') player.navigate('search')
}

// 选中联想词或历史词后在当前曲库搜索，并保持输入框焦点。
function choose(word: string): void {
  input.value?.focus({ preventScroll: true })
  submit(word)
}

// 只移除本机搜索历史，保留正在查看的搜索结果。
function clearHistory(): void {
  input.value?.focus({ preventScroll: true })
  state.searchHistory = []
  ui.active = -1
}

// 在输入框内浏览候选词，输入法选词时保留原生按键行为。
async function keydown(event: KeyboardEvent): Promise<void> {
  if (ui.composing || event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape' && ui.open) {
    event.preventDefault()
    event.stopPropagation()
    input.value?.focus()
    close()
  } else if (
    event.target === input.value &&
    ['ArrowDown', 'ArrowUp'].includes(event.key)
  ) {
    event.preventDefault()
    show()
    const count = entries.value.length
    if (!count) return
    ui.active =
      event.key === 'ArrowDown'
        ? (ui.active + 1) % count
        : ui.active <= 0
          ? count - 1
          : ui.active - 1
    await nextTick()
    document
      .getElementById(listId + '-' + ui.active)
      ?.scrollIntoView({ block: 'nearest' })
  } else if (
    event.target === input.value &&
    event.key === 'Enter' &&
    ui.open &&
    ui.active >= 0
  ) {
    event.preventDefault()
    choose(entries.value[ui.active] ?? draft.value)
  } else if (
    event.key === 'Tab' &&
    ui.open &&
    !event.shiftKey &&
    event.target === input.value &&
    clearButton.value
  ) {
    event.preventDefault()
    clearButton.value.focus()
  } else if (event.key === 'Tab' && event.target === clearButton.value) {
    input.value?.focus()
    if (event.shiftKey) event.preventDefault()
    else close()
  }
}

// 输入框与传送后的气泡共用焦点边界，切到其他控件时关闭。
function dismissOutside(target: EventTarget | null): void {
  if (
    ui.open &&
    !(
      target instanceof Node &&
      (anchor.value?.contains(target) || bubble.value?.contains(target))
    )
  )
    close()
}
useEventListener(
  document,
  'pointerdown',
  event => dismissOutside(event.target),
  { capture: true }
)
useEventListener(window, 'resize', align)
useEventListener(window, 'blur', close)
useEventListener(window, 'scroll', align, { capture: true, passive: true })
// 天气地名加载时标题栏会重新分配宽度，即使搜索框本身未变宽也需移动气泡。
useResizeObserver(() => {
  if (!ui.open || !anchor.value) return []
  const chrome = anchor.value.closest('.win-chrome')
  return chrome
    ? Array.from(chrome.querySelectorAll<HTMLElement>(':scope > *'))
    : [anchor.value]
}, align)
watch(() => [state.page, state.stage], close)
onDeactivated(close)
</script>

<template>
  <!-- 搜索表单只在提交时更新搜索词，继续使用原有的页内与标题栏样式。 -->
  <form
    ref="anchor"
    role="search"
    :class="
      variant === 'titlebar'
        ? 'chrome-search ml-auto flex h-[30px] w-[196px] flex-none items-center gap-[7px] rounded-full px-[10px] text-inherit'
        : 'search-box mt-[16px] flex min-h-[46px] items-center gap-[10px] rounded-[14px] px-[14px]'
    "
    @submit.prevent="submit()"
    @keydown="keydown"
    @focusout="dismissOutside($event.relatedTarget)"
  >
    <BaseButton
      type="submit"
      aria-label="搜索"
      class="grid size-[26px] flex-none place-items-center rounded-full p-0 text-inherit"
    >
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2.3"
        aria-hidden="true"
      >
        <circle
          cx="11"
          cy="11"
          r="7"
        />
        <path d="M20 20l-3.5-3.5" />
      </svg>
    </BaseButton>
    <input
      ref="input"
      v-model="draft"
      maxlength="100"
      type="text"
      :data-top-search="variant === 'titlebar' ? '' : null"
      :data-search-input="variant === 'page' ? '' : null"
      :aria-label="searchLabel"
      :placeholder="searchLabel + '…'"
      autocomplete="off"
      role="combobox"
      aria-autocomplete="list"
      :aria-expanded="ui.open"
      :aria-controls="ui.open ? listId : undefined"
      :aria-activedescendant="
        ui.open && ui.active >= 0 ? listId + '-' + ui.active : undefined
      "
      @focus="show"
      @click="show"
      @input="show"
      @compositionstart="ui.composing = true"
      @compositionend="ui.composing = false"
    />
    <Teleport
      defer
      to="[data-player]"
    >
      <Transition
        name="search-history"
        :css="state.settings.motion"
      >
        <section
          v-if="ui.open"
          ref="bubble"
          class="search-history panel-scroll absolute z-[16] overflow-y-auto rounded-[14px] border p-2 text-[13px] text-white"
          :aria-label="listLabel"
          :style="{
            top: ui.top + 'px',
            left: ui.left + 'px',
            width: ui.width + 'px',
            maxHeight: ui.maxHeight + 'px',
          }"
          @focusout="dismissOutside($event.relatedTarget)"
          @keydown="keydown"
        >
          <div class="flex min-h-8 items-center justify-between gap-2 px-2">
            <strong class="shrink-0 text-[12px] font-bold text-white/75">
              {{ listLabel }}
            </strong>
            <span
              v-if="keyword"
              class="truncate text-[12px] text-white/65"
            >
              {{ platformLabel }}
            </span>
            <button
              v-else-if="state.searchHistory.length"
              ref="clearButton"
              type="button"
              aria-label="清空搜索历史"
              class="rounded-md px-2 py-1 text-[12px] text-white/70 hover:bg-white/10 focus-visible:outline-2"
              @click="clearHistory"
            >
              清空
            </button>
          </div>
          <TransitionGroup
            :id="listId"
            tag="ul"
            name="search-option"
            :css="state.settings.motion && Boolean(keyword)"
            role="listbox"
            :aria-label="listLabel"
            :aria-busy="ui.phase === 'loading'"
            class="m-0 list-none p-0"
          >
            <li
              v-for="(word, index) in entries"
              :id="listId + '-' + index"
              :key="word"
              role="option"
              :aria-selected="index === ui.active"
              :title="word"
              class="flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-2 hover:bg-white/10 aria-selected:bg-white/15"
              @pointerdown.prevent
              @click="choose(word)"
            >
              <svg
                class="size-3.5 shrink-0 text-white/55"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                aria-hidden="true"
              >
                <template v-if="keyword">
                  <circle cx="10.5" cy="10.5" r="6.5" />
                  <path d="m15.5 15.5 4 4" />
                </template>
                <template v-else>
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M12 7v5l3 2" />
                </template>
              </svg>
              <span class="truncate">{{ word }}</span>
            </li>
          </TransitionGroup>
          <p
            v-if="statusText"
            role="status"
            class="m-0 grid min-h-12 place-items-center px-2 py-3 text-center text-white/65"
          >
            {{ statusText }}
          </p>
        </section>
      </Transition>
    </Teleport>
  </form>
</template>

<style scoped>
.search-history {
  background: rgb(25 25 34 / 90%);
  border-color: #ffffff35;
  backdrop-filter: blur(18px);
  box-shadow: 0 12px 32px #0006;
}
:global(.liquid-win .search-history) {
  background: linear-gradient(150deg, rgb(60 60 70 / 82%), rgb(20 22 31 / 84%));
  border-color: #ffffff65;
  backdrop-filter: blur(16px) saturate(1.45);
  box-shadow:
    inset 0 1px 1px #ffffff78,
    0 12px 32px #0006;
}
.search-history-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .search-option-enter-active {
    transition: opacity 160ms ease;
  }
  .search-option-enter-from {
    opacity: 0;
  }
  .search-history-enter-active,
  .search-history-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .search-history-enter-from,
  .search-history-leave-to {
    opacity: 0;
    transform: translateY(-4px);
  }
}
</style>
