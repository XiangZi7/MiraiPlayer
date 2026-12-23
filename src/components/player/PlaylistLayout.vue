<script setup lang="ts">
import { computed, inject, reactive, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Icon } from '@iconify/vue/offline'
import { uiIcons } from '@/components/ui/icon-data'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { usePlayer } from '@/composables/usePlayer'
import { defaultCover } from '@/constants/music'
import type { SourceTrack } from '@/types/prototype'
import { artworkColor } from '@/services/player/artwork-color'
import { isPlayableTrack } from '@/services/player/local-audio'
import {
  playlistCommentsKey,
  type PlaylistCommentSource,
} from '@/components/player/comments/playlist-comments'

const props = defineProps<{
  title: string
  description: string
  cover?: string
  meta: string
  listKey: string
  playable: boolean
  showListTools: boolean
  tracks: SourceTrack[]
  indices: number[]
  commentSource?: PlaylistCommentSource
}>()
const emit = defineEmits<{
  play: [indices: number[], searching: boolean]
  shuffle: []
}>()
const { state } = usePlayer()
const { t } = useI18n()
const comments = inject(playlistCommentsKey)
const canOpenComments = computed(() => {
  const source = props.commentSource
  return !!source && !!comments?.capabilities.value[source.platform]?.comments
})
const commentsOpen = computed(() => {
  const target = comments?.target.value
  return (
    !!target &&
    target.platform === props.commentSource?.platform &&
    target.id === props.commentSource.id
  )
})

// 按页头正在显示的来源打开真实歌单评论，播放队列保持当前状态。
function toggleComments(event: MouseEvent): void {
  if (!canOpenComments.value || !props.commentSource) return
  const { platform, id } = props.commentSource
  comments?.toggle(event, {
    platform,
    id,
    title: props.title,
    cover: props.cover,
  })
}

const search = reactive({
  /** 仅用于当前歌单详情的输入，不写入全站搜索记录。 */
  query: '',
})
const input = useTemplateRef<HTMLInputElement>('filterInput')
const keyword = computed(() =>
  search.query.normalize('NFKC').trim().toLowerCase()
)
// 从整份歌单过滤原始索引，交给现有列表排序、分页和点播。
const matches = computed(() => {
  if (!keyword.value) return props.indices
  const words = keyword.value.split(/\s+/)
  return props.indices.filter(index => {
    const song = props.tracks[index]
    if (!song) return false
    const text = [song.title, song.artist, song.album, song.subtitle]
      .join(' ')
      .normalize('NFKC')
      .toLowerCase()
    return words.every(word => text.includes(word))
  })
})
const canPlayMatches = computed(
  () =>
    props.playable &&
    matches.value.some(index => isPlayableTrack(props.tracks[index]))
)
watch(
  keyword,
  () => {
    state.pg[props.listKey] = 1
  },
  { immediate: true }
)

// 清空筛选并把键盘焦点交还输入框，便于继续查找下一首。
function clearSearch(): void {
  search.query = ''
  input.value?.focus({ preventScroll: true })
}

// 输入法选词时由系统处理 Escape，正常输入时用它恢复完整歌单。
function handleEscape(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation()
    return
  }
  if (!search.query) return
  event.preventDefault()
  event.stopPropagation()
  clearSearch()
}
const sortOptions = computed(() => [
  { label: t('recent.default'), value: props.listKey + ':def' },
  { label: t('recent.songTitle'), value: props.listKey + ':title' },
  { label: t('nav.artist'), value: props.listKey + ':artist' },
  { label: t('table.duration'), value: props.listKey + ':dur' },
])

// 远端封面失效时在原位置使用曲库缺省图，保留信息区尺寸。
function useFallbackCover(event: Event): void {
  const image = event.currentTarget as HTMLImageElement
  if (image.getAttribute('src') !== defaultCover) image.src = defaultCover
}

// 页头氛围状态：封面主色三元组（"r,g,b"），供页头氛围光取用，取不到时为空串回退无光。
const head = reactive({
  /** 当前封面的主色，供氛围光按透明度取用。 */
  accent: '',
})

// 换封面时重新取主色，氛围光随之更新；取色失败或结果已过期时回退无光。
watch(
  () => props.cover,
  async (cover, _previous, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    if (!cover) {
      head.accent = ''
      return
    }
    const rgb = await artworkColor(cover, document)
    if (current) head.accent = rgb ? rgb.join(',') : ''
  },
  { immediate: true }
)
</script>

<template>
  <div class="playlist-layout">
    <header
      :key="title + '|' + (cover || '')"
      class="pl-head flex items-center gap-4.5"
      :class="{ 'pl-head-in': state.settings.motion }"
    >
      <!-- 页头氛围光：只取封面主色在页头带晕开一层柔光，换单时随封面交叉淡变，不进列表区。 -->
      <span
        v-if="head.accent"
        class="pl-head-glow"
        :style="{ '--pl-accent': head.accent }"
        aria-hidden="true"
      />
      <!-- 页头波普半调点阵：只铺在页头带，低透明从左向右渐显，不进列表区。 -->
      <span
        class="pl-head-dots pop-halftone"
        aria-hidden="true"
      />
      <!-- 页头半调第二层：更大间距的蓝点错位叠在第一层右侧，形成点田层次，仍不进文案区。 -->
      <span
        class="pl-head-dots pl-head-dots-accent pop-halftone"
        aria-hidden="true"
      />
      <img
        :src="cover || defaultCover"
        alt=""
        width="148"
        height="148"
        decoding="async"
        data-pl-cover
        @error="useFallbackCover"
      />
      <div class="pl-info min-w-0">
        <div
          class="pl-kicker flex items-center gap-2 text-[11px] leading-4 font-bold tracking-[.1em]"
        >
          <slot name="kicker">{{ t('playlist.kicker') }}</slot>
        </div>
        <h3
          data-pl-name
          tabindex="-1"
          :title="title"
        >
          {{ title }}
        </h3>
        <p
          v-if="description"
          data-pl-desc
        >
          {{ description }}
        </p>
        <div
          class="pl-actions mt-[14px] flex flex-wrap items-center gap-x-3 gap-y-2"
        >
          <BaseButton
            class="banner-play inline-flex min-h-9.5 items-center gap-2 rounded-full border-none px-4.5 py-2 text-sm leading-5 font-semibold tracking-[.02em] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/85"
            icon="play"
            :disabled="!canPlayMatches"
            @click="emit('play', matches, !!keyword)"
          >
            {{ t(keyword ? 'playlist.playResults' : 'playlist.playAll') }}
          </BaseButton>
          <span
            data-pl-meta
            class="tabular-nums"
            >{{ meta }}</span
          >
          <!-- 次要操作整组换行，窄窗下仍保持相同的按钮尺寸和焦点顺序。 -->
          <div class="pl-tools flex items-center gap-2">
            <BaseButton
              :disabled="!playable"
              icon="shuffle"
              :aria-label="t('playlist.shuffle')"
              :data-tooltip="t('playlist.shuffleHint')"
              @click="emit('shuffle')"
            />
            <BaseButton
              v-if="canOpenComments"
              data-playlist-comments-trigger
              aria-haspopup="dialog"
              :aria-label="t('playlist.comments')"
              :data-tooltip="t('playlist.comments')"
              :aria-expanded="commentsOpen"
              :aria-controls="
                commentsOpen ? 'playlist-comments-panel' : undefined
              "
              icon="message-square-text"
              @click="toggleComments"
            />
            <slot name="actions" />
          </div>
          <slot name="sync-status" />
          <span
            :class="{ 'sr-only': !keyword }"
            aria-live="polite"
            aria-atomic="true"
            >{{
              keyword ? t('playlist.matchCount', { count: matches.length }) : ''
            }}</span
          >
        </div>
      </div>
    </header>
    <template v-if="showListTools">
      <div
        class="sortbar m-[16px_2px_2px] flex flex-wrap items-center gap-[9px]"
      >
        <span
          class="sort-lab text-[13px] leading-4 font-medium tracking-[.015em] opacity-70"
          >{{ t('playlist.sortLabel') }}</span
        >
        <PlayerTabs
          kind="segment"
          class="sort-seg inline-flex gap-[3px] rounded-full p-[3px]"
          role="group"
          :aria-label="t('playlist.sort')"
          hook="data-sort"
          :options="sortOptions"
        />
        <!-- 歌单内搜索直接筛选本页已加载的完整曲目，清空后恢复原有排序。 -->
        <div
          v-if="indices.length"
          class="search-box playlist-filter"
          role="search"
          :aria-label="t('playlist.search')"
        >
          <Icon
            :icon="uiIcons.search"
            aria-hidden="true"
          />
          <input
            ref="filterInput"
            v-model="search.query"
            type="search"
            :placeholder="t('playlist.searchHint')"
            :aria-label="t('playlist.searchLabel')"
            autocomplete="off"
            @keydown.esc="handleEscape"
          />
          <Transition
            name="filter-clear"
            :css="state.settings.motion"
          >
            <BaseButton
              v-if="search.query"
              class="filter-clear"
              icon="x"
              :aria-label="t('playlist.clear')"
              @click="clearSearch"
            />
          </Transition>
        </div>
      </div>
    </template>
    <div
      v-if="showListTools && keyword && !matches.length"
      class="grid min-h-40 place-content-center justify-items-center gap-3"
    >
      <EmptyState
        icon="search"
        aria-hidden="true"
      />
      <p class="text-sm text-white/70">{{ t('playlist.noMatches') }}</p>
    </div>
    <slot
      v-else
      :indices="matches"
      :filtered="!!keyword"
    />
  </div>
</template>

<style scoped>
.pl-head {
  position: relative;
  padding-block: 4px 8px;
}
/* 页头氛围光：封面主色径向晕开，只铺页头带左侧封面周围，向右向下渐隐，不进列表区。 */
.pl-head-glow {
  position: absolute;
  /* 与主内容区 22px 横向内边距齐平，避免窄窗多出横向滚动条。 */
  inset: -18px -22px;
  background: radial-gradient(
    ellipse 680px 280px at 110px 50%,
    rgba(var(--pl-accent, 255, 255, 255), 0.32),
    rgba(var(--pl-accent, 255, 255, 255), 0.12) 52%,
    transparent 76%
  );
  pointer-events: none;
}
/* 换歌单时页头整组淡入：新封面与文案 200ms 淡入上浮，只动 opacity/transform；关动效时不加此类。 */
@media (prefers-reduced-motion: no-preference) {
  .pl-head-in {
    animation: pl-head-in 200ms ease-out both;
  }
  .pl-head-in .pl-head-glow {
    animation: pl-glow-in 260ms ease-out both;
  }
}
@keyframes pl-head-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
@keyframes pl-glow-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
/* 半调点阵层：点色提到 20%，遮罩推迟到 36% 后才渐显——左侧文案区保持干净，右侧空区点田可感知。 */
.pl-head-dots {
  position: absolute;
  inset: -6px -12px;
  --pop-halftone-color: rgb(255 255 255 / 20%);
  mask-image: linear-gradient(90deg, transparent 36%, #000 76%);
  -webkit-mask-image: linear-gradient(90deg, transparent 36%, #000 76%);
}
/* 歌单封面：与效果图一致的干净圆角大封面，不带贴纸白边与硬阴影，颜色交给封面本身。 */
.pl-head > img {
  flex: none;
  width: 148px;
  height: 148px;
  border-radius: 18px;
  object-fit: cover;
  box-shadow: 0 18px 36px rgb(0 0 0 / 35%);
}
.pl-head > :not(.pl-head-dots):not(.pl-head-glow) {
  position: relative;
}
/* 类型 kicker 改波普平涂 chip：pop-blue 实底白字，歌单/发现/每日三处详情页头统一。 */
.pl-kicker {
  width: fit-content;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--pop-blue);
  color: #fff;
  opacity: 1;
}
.pl-info {
  max-width: 100%;
}
.pl-info h3:focus {
  outline: none;
}
.pl-actions [data-pl-meta] {
  font-size: 13px;
  font-weight: 500;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.banner-play:disabled {
  opacity: 0.45;
}
.playlist-filter {
  position: relative;
  display: flex;
  align-items: center;
  gap: 7px;
  width: min(240px, 100%);
  min-height: 34px;
  margin-inline-start: auto;
  padding: 0 30px 0 11px;
  border-radius: 999px;
  font-size: 12px;
  line-height: 1.4;
}
.playlist-filter input {
  width: 100%;
  min-height: 32px;
  font-size: 14px;
  font-weight: 400;
  letter-spacing: 0.02em;
  background: transparent;
}
.playlist-filter input::placeholder {
  color: rgb(255 255 255 / 56%);
}
.playlist-filter input::-webkit-search-cancel-button {
  display: none;
}
.playlist-filter:has(input:focus-visible) > svg {
  opacity: 1;
}
.filter-clear {
  position: absolute;
  right: 3px;
  display: grid;
  place-items: center;
  width: 27px;
  height: 27px;
  border-radius: 50%;
}
.filter-clear:hover,
.filter-clear:focus-visible {
  background: rgb(255 255 255 / 0.16);
}
.filter-clear svg {
  width: 14px;
  height: 14px;
}
@media (prefers-reduced-motion: no-preference) {
  .filter-clear-enter-active,
  .filter-clear-leave-active {
    transition: opacity 160ms ease;
  }
  .filter-clear-enter-from,
  .filter-clear-leave-to {
    opacity: 0;
  }
}
@media (max-width: 700px) {
  .playlist-filter {
    width: 100%;
    margin-inline-start: 0;
  }
}
/* 随机、评论与页面传入的移除按钮共用同一组圆形操作。 */
.pl-tools :deep(button) {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  border-radius: 50%;
  border: 1px solid rgb(255 255 255 / 22%);
  background-color: rgb(255 255 255 / 6%);
}
.liquid-win .pl-tools :deep(button) {
  border-color: rgb(255 255 255 / 34%);
  background-image: linear-gradient(
    160deg,
    rgb(255 255 255 / 16%),
    transparent
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 32%);
}
.pl-tools :deep(svg) {
  width: 17px;
  height: 17px;
}
.pl-tools :deep(button:disabled) {
  opacity: 0.45;
}
.pl-tools :deep(button:focus-visible) {
  outline: 2px solid rgb(255 255 255 / 85%);
  outline-offset: 2px;
}
.pl-tools :deep(button:enabled:hover),
.pl-tools :deep(button[aria-expanded='true']) {
  background-color: rgb(255 255 255 / 16%);
}
@media (prefers-reduced-motion: no-preference) {
  .pl-head-in .pl-tools :deep(button) {
    transition:
      background-color 150ms ease,
      color 150ms ease,
      transform 150ms ease;
  }
  .pl-head-in .pl-tools :deep(button:enabled:active) {
    transform: scale(0.94);
  }
}
/* 半调第二层：22px 蓝点与第一层错位，只在最右 40% 出现，给点田加一层色彩深度。 */
.pl-head-dots-accent {
  position: absolute;
  inset: -6px -12px;
  --pop-halftone-color: rgb(126 172 255 / 15%);
  --pop-halftone-size: 22px;
  background-position: 7px 9px;
  mask-image: linear-gradient(90deg, transparent 60%, #000 92%);
  -webkit-mask-image: linear-gradient(90deg, transparent 60%, #000 92%);
}
@media (max-width: 880px) {
  .pl-head > img {
    width: 118px;
    height: 118px;
  }
}
</style>
