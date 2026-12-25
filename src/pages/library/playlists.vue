<script setup lang="ts">
import {
  computed,
  nextTick,
  onActivated,
  onDeactivated,
  useTemplateRef,
  watch,
} from 'vue'
import { useElementSize } from '@vueuse/core'
import LibraryTabs from '@/components/player/LibraryTabs.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import { onlineCatalogPlatforms } from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import PlaylistGrid from '@/pages/library/components/playlist-grid.vue'
import { usePlatformPlaylists } from '@/pages/library/platform-playlists'
import { platformNames } from '@/services/player/catalog'

const { state, controller } = usePlayer()
const {
  platform,
  canSearch,
  setPlatform,
  query,
  searchMode,
  category,
  setCategory,
  categoryOptions,
  order,
  setOrder,
  orderOptions,
  categoryOrderLocked,
  filterPhase,
  hasActiveFilters,
  resetFilters,
  retryFilters,
  page,
  pageSize,
  rows,
  total,
  hasMore,
  loading,
  failed,
  retry,
} = usePlatformPlaylists()
const searchInput = useTemplateRef<HTMLInputElement>('searchInput')
const list = useTemplateRef<HTMLElement>('list')
const platformHeading = useTemplateRef<HTMLElement>('platformHeading')
const { width: toolbarWidth } = useElementSize(platformHeading)
const compactPlatforms = computed(
  () => toolbarWidth.value > 0 && toolbarWidth.value < 620
)
const filterContext = computed(() => [
  platform.value,
  query.value.trim(),
  category.value,
  order.value,
  page.value,
])
const resultView = computed(() =>
  [
    platform.value,
    searchMode.value ? 'search' : category.value,
    order.value,
    page.value,
  ].join(':')
)
const showPagination = computed(() =>
  total.value === null
    ? page.value > 1 || hasMore.value
    : total.value > pageSize
)
let cardToRestore:
  | {
      id: string
      context: typeof filterContext.value
      currentFocus?: Element | null
    }
  | undefined
const platformOptions = computed(() =>
  onlineCatalogPlatforms.value.map(value => ({
    value,
    label: platformNames[value],
  }))
)
const emptyMessage = computed(() =>
  !platform.value
    ? '当前服务暂无可浏览的歌单平台'
    : searchMode.value || category.value
      ? '没有匹配的歌单'
      : '此平台暂无歌单'
)

// 右栏展开或收起时，键盘焦点跟随平台选择器，搜索框和其他控件不受影响。
watch(compactPlatforms, async () => {
  const focused = document.activeElement
  const menuId = platformHeading.value
    ?.querySelector('.playlist-platform [aria-expanded="true"]')
    ?.getAttribute('aria-controls')
  if (
    !focused?.closest('.playlist-platform') &&
    !(menuId && document.getElementById(menuId)?.contains(focused))
  )
    return
  await nextTick()
  if (document.activeElement === document.body) {
    platformHeading.value
      ?.querySelector<HTMLElement>(
        '.playlist-platform [aria-pressed="true"], .playlist-platform .choice-trigger'
      )
      ?.focus({ preventScroll: true })
  }
})

// 平台下线或关键词搜索关闭时，把已聚焦的控件交给可用的平台或标题。
watch([onlineCatalogPlatforms, canSearch], async ([options, searchable]) => {
  const focused = document.activeElement
  const previous = focused instanceof HTMLElement && focused.dataset.slideValue
  const removedPlatform =
    previous &&
    platformHeading.value?.contains(focused) &&
    !options.some(source => source === previous)
  if (!removedPlatform && (searchable || focused !== searchInput.value)) return
  await nextTick()
  if (
    document.activeElement !== document.body &&
    document.activeElement !== focused
  )
    return
  const next =
    platformHeading.value?.querySelector<HTMLElement>(
      '.playlist-platform [aria-pressed="true"], .playlist-platform .choice-trigger'
    ) ?? platformHeading.value?.querySelector<HTMLElement>('h2')
  if (next?.getClientRects().length) next.focus({ preventScroll: true })
})

// 改变筛选或翻页后，从新结果的顶部开始阅读。
function resetScroll(): void {
  list.value?.scrollTo({ top: 0 })
}

watch(filterContext, resetScroll, { flush: 'post' })

// 清除关键词并把焦点交回筛选输入框。
function clearQuery(): void {
  query.value = ''
  searchInput.value?.focus({ preventScroll: true })
}

// 重置后将焦点交给关键词输入框，便于立即输入新条件。
function clearFilters(): void {
  resetFilters()
  searchInput.value?.focus({ preventScroll: true })
}

// 输入法选词时保留原生 Escape，其他情况下先清除筛选。
function handleSearchEscape(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229 || !query.value) return
  event.preventDefault()
  event.stopPropagation()
  clearQuery()
}

// 使用所选平台和歌单 ID 打开详情，返回时恢复原卡片焦点。
function openPlaylist(id: string): void {
  const player = controller()
  if (!player || !platform.value) return
  cardToRestore = { id, context: filterContext.value }
  const path = `/discovery/${platform.value}/${encodeURIComponent(id)}`
  player.navigate('discovery', undefined, false, path)
}

// 从详情返回后等待原卡片就绪，筛选或当前焦点变化时放弃恢复。
function restoreCardFocus(): void {
  const previous = cardToRestore
  const scrollport = list.value
  if (previous?.currentFocus === undefined || !scrollport || loading.value)
    return
  if (
    previous.context !== filterContext.value ||
    previous.currentFocus !== document.activeElement ||
    !rows.value.some(row => row.id === previous.id)
  ) {
    cardToRestore = undefined
    return
  }
  const card = scrollport.querySelector<HTMLButtonElement>(
    `[data-library-playlist="${CSS.escape(previous.id)}"]`
  )
  if (!card?.getClientRects().length || card.closest('[inert]')) return
  cardToRestore = undefined
  card.focus({ preventScroll: true })
  const bounds = card.getBoundingClientRect()
  const region = scrollport.getBoundingClientRect()
  const above = bounds.top - region.top - 4
  const below = bounds.bottom - region.bottom + 4
  scrollport.scrollTop += above < 0 ? above : Math.max(0, below)
}

// 保留离开时选中的卡片，返回时记录用户当前的焦点以识别后续操作。
onActivated(() => {
  if (!cardToRestore) return
  cardToRestore.currentFocus = document.activeElement
  void nextTick(restoreCardFocus)
})
onDeactivated(() => {
  if (cardToRestore?.currentFocus !== undefined) cardToRestore = undefined
})
watch([rows, loading], restoreCardFocus, { flush: 'post' })

// 旧结果淡出期间退出导航与辅助技术焦点，阻止按键打开已经切换来源的卡片。
function disableLeavingResults(element: Element): void {
  element.setAttribute('inert', '')
}

// 同一组结果重新进入时恢复交互。
function enableEnteringResults(element: Element): void {
  element.removeAttribute('inert')
}
</script>

<template>
  <div
    class="page-panel hidden h-full"
    :class="{ 'playlist-calm': !state.settings.motion }"
    data-panel="playlists"
  >
    <div class="flex h-full min-h-0 flex-col">
      <!-- 音乐库分类：与其他曲库页共用选中胶囊和路由。 -->
      <LibraryTabs flush />

      <!-- 标题只供读屏和平台下线后的焦点恢复，页面分类已经标明当前位置。 -->
      <div
        ref="platformHeading"
        class="playlist-toolbar flex flex-none flex-wrap items-center gap-2"
        role="group"
        aria-label="歌单查询条件"
      >
        <h2
          class="sr-only"
          tabindex="-1"
        >
          {{ searchMode ? '歌单搜索' : '发现歌单' }}
        </h2>
        <!-- 平台选择沿用双材质分段控件。 -->
        <BaseChoiceMenu
          v-if="platform && compactPlatforms"
          class="playlist-platform"
          variant="field"
          align="start"
          label="歌单平台"
          :value="platform"
          :options="platformOptions"
          :motion="state.settings.motion"
          @select="setPlatform"
        />
        <SlidingTabs
          v-else-if="platform"
          arrow-navigation
          :model-value="platform"
          :options="platformOptions"
          kind="segment"
          class="playlist-platform set-seg mr-auto inline-flex max-w-full flex-wrap"
          role="group"
          aria-label="歌单平台"
          @update:model-value="setPlatform"
        />

        <template v-if="platform">
          <div class="playlist-query min-w-0">
            <!-- 歌单搜索和清除入口保持同一行。 -->
            <div
              class="playlist-search flex min-h-9 min-w-0 items-center gap-2 rounded-[9px] px-2.5"
              role="search"
            >
              <svg
                class="size-4 shrink-0 text-white/50"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                aria-hidden="true"
              >
                <circle
                  cx="11"
                  cy="11"
                  r="6.5"
                />
                <path
                  d="m16 16 4 4"
                  stroke-linecap="round"
                />
              </svg>
              <input
                id="playlist-query"
                ref="searchInput"
                v-model="query"
                class="min-w-0 flex-1 bg-transparent text-white outline-none placeholder:text-white/45"
                type="search"
                autocomplete="off"
                maxlength="100"
                :disabled="!canSearch"
                :placeholder="canSearch ? '搜索公开歌单' : '此平台不支持搜索'"
                aria-label="筛选歌单"
                @keydown.esc="handleSearchEscape"
              />
              <!-- 清除关键词后回到当前平台的热门歌单。 -->
              <BaseButton
                v-if="query && canSearch"
                class="playlist-clear grid size-6 shrink-0 place-items-center rounded-full"
                aria-label="清除歌单搜索"
                @click="clearQuery"
              >
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  aria-hidden="true"
                >
                  <path
                    d="m4 4 8 8M12 4l-8 8"
                    stroke-linecap="round"
                  />
                </svg>
              </BaseButton>
            </div>
          </div>

          <!-- 分类和排序使用服务端公布的真实可选值。 -->
          <div
            v-if="categoryOptions.length > 1"
            class="playlist-option min-w-0"
          >
            <BaseChoiceMenu
              variant="field"
              label="歌单分类"
              :value="category"
              :options="categoryOptions"
              :display-value="searchMode ? '全部分类' : undefined"
              :enabled="!searchMode"
              :motion="state.settings.motion"
              @select="setCategory"
            />
          </div>
          <div
            v-if="orderOptions.length > 1 || filterPhase === 'loading'"
            class="playlist-option min-w-0"
          >
            <BaseChoiceMenu
              variant="field"
              label="歌单排序"
              :value="order"
              :options="orderOptions"
              :display-value="
                searchMode
                  ? '平台搜索顺序'
                  : categoryOrderLocked
                    ? '分类默认顺序'
                    : undefined
              "
              :enabled="
                orderOptions.length > 1 && !searchMode && !categoryOrderLocked
              "
              :motion="state.settings.motion"
              @select="setOrder"
            />
          </div>
          <!-- 重置回当前平台的默认热门列表。 -->
          <BaseButton
            class="playlist-reset grid size-9 shrink-0 place-items-center rounded-full disabled:opacity-40"
            title="重置筛选"
            :disabled="!hasActiveFilters"
            aria-label="重置筛选"
            @click="clearFilters"
          >
            <svg
              class="size-3.5"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              stroke-width="1.4"
              aria-hidden="true"
            >
              <path
                d="M3 4v4h4M3.3 7.8a4.7 4.7 0 1 1 .9 3.2"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </BaseButton>
          <!-- 筛选项读取失败时可单独重试，当前结果仍可浏览。 -->
          <BaseButton
            v-if="filterPhase === 'failed'"
            class="playlist-action imp-pick min-h-9 rounded-[9px] px-3 text-xs"
            @click="retryFilters"
            >重试筛选项</BaseButton
          >
        </template>
      </div>

      <!-- 歌单结果占用剩余高度，筛选、状态与分页仍可操作。 -->
      <div
        ref="list"
        class="panel-scroll library-scroll min-h-0 flex-1 overflow-y-auto"
        role="region"
        aria-label="歌单列表"
        :aria-busy="loading"
      >
        <Transition
          name="playlist-filter"
          mode="out-in"
          :css="state.settings.motion"
          @before-enter="enableEnteringResults"
          @before-leave="disableLeavingResults"
          @leave-cancelled="enableEnteringResults"
        >
          <div
            :key="resultView"
            class="flex min-h-full flex-col"
          >
            <div
              v-if="loading"
              class="grid min-h-40 flex-1 place-content-center text-xs text-white/70"
              role="status"
            >
              <span class="flex items-center gap-2">
                <span
                  class="playlist-spinner size-4 rounded-full border-2 border-white/25 border-t-white/80"
                />
                正在读取歌单
              </span>
            </div>
            <template v-else>
              <div
                v-if="failed"
                class="grid min-h-40 flex-1 place-content-center"
              >
                <!-- 重试仅读取当前平台的当前页。 -->
                <BaseButton
                  class="playlist-action imp-pick rounded-full px-3 py-2 text-xs"
                  @click="retry"
                  >重试加载歌单</BaseButton
                >
              </div>

              <!-- 歌单画廊：大封面与两行标题，共用详情入口。 -->
              <PlaylistGrid
                v-else-if="rows.length"
                :rows="rows"
                :motion="state.settings.motion"
                @open="openPlaylist"
              />

              <div
                v-else
                class="grid min-h-40 flex-1 place-content-center justify-items-center gap-3 px-3 text-center text-xs text-white/75"
              >
                <!-- 空列表说明热门歌单或搜索的结果。 -->
                <EmptyState
                  icon="playlist"
                  aria-hidden="true"
                />
                <p
                  class="m-0"
                  role="status"
                >
                  {{ emptyMessage }}
                </p>
                <!-- 没有结果时可直接清除名称筛选。 -->
                <BaseButton
                  v-if="hasActiveFilters"
                  class="playlist-action imp-pick rounded-full px-3 py-1 text-xs"
                  @click="clearFilters"
                  >清除筛选</BaseButton
                >
              </div>
            </template>
          </div>
        </Transition>
      </div>

      <!-- 结果总数已知时复用完整页码，未知时按平台返回的下一页状态导航。 -->
      <div
        v-if="showPagination"
        class="playlist-pagination panel-actions flex items-center justify-center"
      >
        <PaginationBar
          v-if="total !== null"
          v-model:current="page"
          page-key="library-playlists"
          :page-size="pageSize"
          :total="total"
          unit="个歌单"
        />
        <nav
          v-else
          class="flex flex-none flex-wrap items-center justify-center gap-2"
          aria-label="歌单分页"
        >
          <!-- 总数未知仍允许返回上一页。 -->
          <BaseButton
            class="playlist-action imp-pick rounded-full px-3 py-1 text-xs"
            :disabled="page <= 1 || loading"
            @click="page--"
            >上一页</BaseButton
          >
          <span
            class="text-xs text-white/70"
            aria-current="page"
            >第 {{ page }} 页</span
          >
          <!-- 仅在上游报告还有结果时进入下一页。 -->
          <BaseButton
            class="playlist-action imp-pick rounded-full px-3 py-1 text-xs"
            :disabled="!hasMore || loading"
            @click="page++"
            >下一页</BaseButton
          >
        </nav>
      </div>
    </div>
  </div>
</template>

<style scoped>
[data-panel='playlists'] {
  container-type: inline-size;
}
.playlist-toolbar {
  margin-block: 12px 14px;
}
.playlist-query {
  flex: 0 1 clamp(168px, 24cqi, 300px);
}
.playlist-option {
  max-width: min(140px, 24cqi);
}
.playlist-option :deep(.choice-trigger) {
  width: 100%;
  min-width: min(96px, 100%);
}
@container (max-width: 760px) {
  .playlist-toolbar {
    column-gap: 6px;
  }
  .playlist-query {
    flex: 1 1 120px;
  }
}
@container (max-width: 619px) {
  .playlist-toolbar {
    column-gap: 5px;
  }
  .playlist-platform :deep(.choice-trigger),
  .playlist-option :deep(.choice-trigger) {
    min-width: 0;
    gap: 4px;
    padding-inline: 8px;
  }
  .playlist-option {
    max-width: 20cqi;
  }
  .playlist-query {
    flex-basis: 112px;
  }
  .playlist-reset {
    width: 30px;
  }
}
.playlist-search {
  border: 1px solid rgb(255 255 255 / 14%);
  background: rgb(0 0 0 / 15%);
}
.liquid-win .playlist-search {
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 10%),
    rgb(255 255 255 / 4%)
  );
  border-color: rgb(255 255 255 / 22%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 18%);
}
.playlist-search input {
  font-size: 12px;
  line-height: 18px;
}
.playlist-search input::-webkit-search-cancel-button {
  appearance: none;
}
.playlist-search:has(input:focus-visible),
.set-seg :deep(button:focus-visible),
.playlist-clear:focus-visible,
.playlist-reset:focus-visible,
.playlist-action:focus-visible {
  outline: 2px solid rgb(255 255 255 / 75%);
  outline-offset: 2px;
}
.playlist-clear svg {
  width: 14px;
  height: 14px;
}
.playlist-clear:hover,
.playlist-reset:enabled:hover {
  background: rgb(255 255 255 / 12%);
}
/* 显示分页时由操作栏提供上下留白，避免主内容区再叠加底部间距。 */
:global(.main:has(> [data-panel='playlists'] .playlist-pagination)) {
  padding-bottom: 0;
}
.playlist-pagination {
  padding-inline: 4px;
}
.playlist-pagination :deep(.pager) {
  margin: 0;
}
.playlist-filter-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .playlist-filter-enter-active,
  .playlist-filter-leave-active {
    transition: opacity 160ms ease;
  }
  .playlist-filter-enter-from,
  .playlist-filter-leave-to {
    opacity: 0;
  }
  .playlist-clear,
  .playlist-reset {
    transition:
      border-color 150ms ease,
      background-color 150ms ease;
  }
  .playlist-spinner {
    animation: playlist-spin 850ms linear infinite;
  }
  .playlist-calm .playlist-clear,
  .playlist-calm .playlist-reset {
    transition: none;
  }
  .playlist-calm .playlist-spinner {
    animation: none;
  }
}
@keyframes playlist-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
