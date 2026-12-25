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
import {
  getDefaultSearchKeyword,
  getTrendingSearches,
} from '@/api/search-discovery'
import { Icon } from '@iconify/vue/offline'
import clock from '@iconify-icons/lucide/clock-3'
import sparkles from '@iconify-icons/lucide/sparkles'
import trendingUp from '@iconify-icons/lucide/trending-up'
import cornerDownLeft from '@iconify-icons/lucide/corner-down-left'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import {
  catalogPlatformsReady,
  catalogSearchDiscovery,
  useCatalogCapabilities,
  useSearchCatalogPlatform,
} from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { platformNames } from '@/services/player/catalog'

const props = defineProps<{ label: string }>()
const { state, tracks, controller } = usePlayer()
const platform = useSearchCatalogPlatform(state)
// 进入搜索页后，唯一的顶栏输入框随可用平台和结果类型给出提示。
const searchLabel = computed(() => {
  if (state.page !== 'search') return props.label
  if (platform.value === 'bilibili') return '搜索 B 站音频编号或链接'
  if (platform.value === 'soda') return '搜索汽水音乐歌曲编号或链接'
  if (platform.value === 'local') return '搜索本地曲库'
  const labels = {
    tracks: '歌曲、歌手',
    albums: '专辑',
    artists: '歌手',
    playlists: '歌单',
    mvs: 'MV、歌手',
  }
  return '搜索' + labels[state.searchKind]
})
const identifierLabel = computed(() =>
  platform.value === 'bilibili'
    ? 'B 站音频编号或链接'
    : platform.value === 'soda'
      ? '汽水音乐歌曲编号或链接'
      : ''
)
useCatalogCapabilities('searchDiscovery')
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
  /** 平台提供的默认词与热搜，独立于当前输入的联想和本机历史。 */
  prompts: {} as Partial<
    Record<MusicPlatform, { defaultWord?: string | null; trending?: string[] }>
  >,
  /** 联想区的加载、空态与不可用状态。 */ phase: 'idle' as
    'idle' | 'loading' | 'failed',
  /** 键盘当前选中的候选项。 */ active: -1,
  /** 相对于播放器的左边距。 */ left: 0,
  /** 气泡顶部与输入框对齐的纵向位置。 */ top: 0,
  /** 气泡宽度受可用窗口宽度限制。 */ width: 0,
  /** 气泡内容可占用的剩余高度。 */ maxHeight: 0,
})
const keyword = computed(() => draft.value.trim())
const platformLabel = computed(() =>
  platform.value === 'local' ? '本地曲库' : platformNames[platform.value]
)
const prompt = computed(() =>
  platform.value === 'local' ? undefined : ui.prompts[platform.value]
)
type EntrySource = 'suggestion' | 'history' | 'default' | 'trending'
const optionIcons = {
  history: clock,
  default: sparkles,
  trending: trendingUp,
  suggestion: uiIcons.search,
}
// 本地候选词随曲库内容更新，每次输入只筛选已构建的词表。
const localWords = computed(() =>
  tracks.flatMap(track =>
    track.catalog
      ? []
      : [track.title, ...(track.artists ?? [track.artist]), track.album]
  )
)
const sourceLabels: Record<EntrySource, string> = {
  suggestion: '搜索联想',
  history: '最近搜索',
  default: '猜你想搜',
  trending: '热搜',
}
const entries = computed<{ word: string; source: EntrySource }[]>(() => {
  // 标题栏和搜索页共用草稿，仅为当前展开的输入框扫描本地曲库。
  if (!ui.open || ui.composing) return []
  if (!keyword.value) {
    const seen = new Set(state.searchHistory)
    const result: { word: string; source: EntrySource }[] =
      state.searchHistory.map(word => ({ word, source: 'history' }))
    const defaultWord = prompt.value?.defaultWord
    if (defaultWord && !seen.has(defaultWord)) {
      seen.add(defaultWord)
      result.push({ word: defaultWord, source: 'default' })
    }
    for (const word of prompt.value?.trending ?? []) {
      if (seen.has(word)) continue
      seen.add(word)
      result.push({ word, source: 'trending' })
    }
    return result
  }
  if (platform.value !== 'local')
    return ui.suggestions.map(word => ({ word, source: 'suggestion' }))
  return collectSuggestions(localWords.value, keyword.value.toLowerCase()).map(
    word => ({ word, source: 'suggestion' })
  )
})
const listLabel = computed(
  () =>
    sourceLabels[
      entries.value[0]?.source ?? (keyword.value ? 'suggestion' : 'history')
    ]
)
const promptCapability = computed(() =>
  platform.value === 'local'
    ? undefined
    : catalogSearchDiscovery.value?.[platform.value]
)

// 热搜与默认词可能先后到达，浏览中的候选按原词定位，键盘不会选中别的词。
watch(
  entries,
  (current, previous) => {
    if (ui.active < 0) return
    const word = previous[ui.active]?.word
    ui.active = current.findIndex(entry => entry.word === word)
  },
  { flush: 'sync' }
)

// 空输入按平台独立读取热搜和默认关键词。切换曲库或输入文字时取消旧提示。
watch(
  [() => ui.open, keyword, platform, promptCapability, () => ui.composing],
  ([open, word, source, capability, composing], _, onCleanup) => {
    if (!open || word || source === 'local' || composing || !capability) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    ui.prompts[source] ??= {}
    const prompts = ui.prompts[source]
    if (capability.trending === true && prompts.trending === undefined)
      void getTrendingSearches(source, request.signal)
        .then(result => {
          if (
            !request.signal.aborted &&
            result?.platform === source &&
            Array.isArray(result.keywords)
          )
            prompts.trending = collectSuggestions(result.keywords)
        })
        .catch(() => {})
    if (capability.defaultKeyword === true && prompts.defaultWord === undefined)
      void getDefaultSearchKeyword(source, request.signal)
        .then(result => {
          if (!request.signal.aborted && result?.platform === source)
            prompts.defaultWord =
              collectSuggestions([result.keyword])[0] ?? null
        })
        .catch(() => {})
  }
)
const statusText = computed(() => {
  if (ui.composing || entries.value.length) return ''
  if (!keyword.value) return '暂无搜索记录'
  if (identifierLabel.value) return '输入' + identifierLabel.value + '后按回车'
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
    if (!word || word.length > 100 || !key.includes(keyword) || unique.has(key))
      continue
    unique.set(key, word)
    if (unique.size === 8) break
  }
  return [...unique.values()]
}

// 防抖后读取当前平台联想，只有未取消的请求可以更新候选与状态。
async function loadSuggestions(
  platform: MusicPlatform,
  word: string,
  signal: AbortSignal
) {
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
  [
    () => ui.open,
    keyword,
    platform,
    () => ui.composing,
    catalogPlatformsReady,
    identifierLabel,
  ],
  ([open, word, platform, composing, ready, identifier], _, onCleanup) => {
    ui.active = -1
    ui.suggestions = []
    ui.phase = 'idle'
    if (!open || !word || composing || platform === 'local' || identifier)
      return
    ui.phase = 'loading'
    if (!ready) return
    const request = new AbortController()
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
  ui.maxHeight = Math.min(360, host.clientHeight - ui.top - 8)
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
    choose(entries.value[ui.active]?.word ?? draft.value)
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
// 从侧栏进入搜索时直接接受键盘输入，不让历史弹层挡住来源栏。
watch(
  () => state.page,
  page => {
    if (page === 'search' && !state.stage && !state.query) {
      input.value?.focus({ preventScroll: true })
    }
    close()
  },
  { flush: 'post' }
)
watch(() => state.stage, close)
onDeactivated(close)
</script>

<template>
  <!-- 所有页面共用顶栏搜索，提交后才更新查询。 -->
  <form
    ref="anchor"
    role="search"
    class="chrome-search ml-auto flex h-[30px] w-[196px] flex-none items-center gap-[7px] rounded-full px-[10px] text-inherit"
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
      data-top-search
      :data-search-input="state.page === 'search' ? '' : null"
      :aria-label="searchLabel"
      :placeholder="
        identifierLabel ||
        (prompt?.defaultWord
          ? `试试「${prompt.defaultWord}」`
          : searchLabel + '…')
      "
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
          class="search-history player-popover panel-scroll absolute z-[16] overflow-y-auto p-1.5"
          :class="{ 'popover-calm': !state.settings.motion }"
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
          <div
            class="search-heading flex min-h-8 items-center justify-between gap-2 px-2.5"
          >
            <strong class="shrink-0 font-semibold">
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
              class="rounded-full bg-white/6 px-2.5 py-0.5 text-[11px] font-medium text-white/80 hover:bg-white/12 focus-visible:outline-2"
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
            <template
              v-for="(entry, index) in entries"
              :key="entry.word"
            >
              <li
                v-if="index > 0 && entries[index - 1]?.source !== entry.source"
                role="presentation"
                class="search-heading search-group font-semibold"
              >
                {{ sourceLabels[entry.source] }}
              </li>
              <li
                :id="listId + '-' + index"
                role="option"
                :aria-selected="index === ui.active"
                :title="entry.word.length > 18 ? entry.word : undefined"
                class="popover-row"
                :data-source="entry.source"
                @pointerdown.prevent
                @click="choose(entry.word)"
              >
                <Icon
                  :icon="optionIcons[entry.source]"
                  class="source-icon"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate">{{ entry.word }}</span>
                <Icon
                  v-if="index === ui.active"
                  :icon="cornerDownLeft"
                  class="size-3.5 shrink-0 text-white/55"
                  aria-hidden="true"
                />
              </li>
            </template>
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
.search-heading {
  color: rgb(255 255 255 / 61%);
  font-size: 12px;
  line-height: 18px;
}
.search-group {
  margin: 6px 10px 2px;
  padding: 9px 0 3px;
  border-top: 1px solid var(--popover-rule);
}
.source-icon {
  width: 16px;
  height: 16px;
  flex: none;
  color: rgb(255 255 255 / 57%);
}
[data-source='default'] .source-icon {
  color: #f3c582;
}
[data-source='trending'] .source-icon {
  color: #fb96ad;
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
