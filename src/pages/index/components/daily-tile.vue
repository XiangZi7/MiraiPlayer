<script setup lang="ts">
import {
  computed,
  onDeactivated,
  onScopeDispose,
  reactive,
  toRefs,
  watch,
} from 'vue'
import type { CSSProperties } from 'vue'
import { useI18n } from 'vue-i18n'
import { getNeteaseAccountMode } from '@/api/netease-home'
import BaseButton from '@/components/ui/BaseButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { usePlayer } from '@/composables/usePlayer'
import { defaultCover } from '@/constants/music'
import { notify } from '@/services/notification'
import { preferenceTrackKey } from '@/services/player/preferences'
import { artworkColor } from '@/services/player/artwork-color'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import type { SourceTrack } from '@/types/prototype'

const props = defineProps<{
  songs: SourceTrack[]
  retryPublic: boolean
  retryAccount: boolean
  loading: boolean
  // 使用同一首歌的稳定标识，兼顾线上和本地曲目。
  currentKey: string
}>()
const emit = defineEmits<{
  retry: []
  playTrack: [position: number]
}>()
const { state: playerState, controller } = usePlayer()
const { t } = useI18n()
useCatalogCapabilities('accountRecommendations')
const state = reactive({
  // 首曲封面的主色，只用于卡片顶部的一层淡色。
  accent: '',
  // 私人 FM 正在读取首批或刷新节目，等待反馈显示在触发按钮内。
  fmLoading: false,
})
const { fmLoading } = toRefs(state)
const firstFmBatchLoading = computed(
  () => state.fmLoading && !playerState.radioOn
)
const homeVisible = computed(
  () => playerState.page === 'home' && !playerState.stage
)
const canPlayPrivateFm = computed(
  () =>
    !!playbackAccount.value &&
    accountRecommendationModes.value.includes('private-fm')
)
let fmRequest: AbortController | undefined

// 取消尚未提交的节目请求并复位按钮，避免旧结果覆盖后续点播。
function cancelPrivateFm(): void {
  fmRequest?.abort()
  fmRequest = undefined
  state.fmLoading = false
}

// 页面、授权或当前播放改变后，丢弃原来等待的私人 FM 节目。
watch(
  [
    playbackRevision,
    canPlayPrivateFm,
    homeVisible,
    () => playerState.queue,
    () => playerState.idx,
  ],
  cancelPrivateFm,
  { flush: 'sync' }
)
onDeactivated(cancelPrivateFm)
onScopeDispose(cancelPrivateFm)

// 读取当前授权账号的节目，以平台原序启动或刷新私人 FM 队列。
async function playPrivateFm(): Promise<void> {
  if (!canPlayPrivateFm.value || !homeVisible.value || fmRequest) return
  const request = new AbortController()
  fmRequest = request
  state.fmLoading = true
  try {
    const songs = await getNeteaseAccountMode('private-fm', request.signal)
    if (request.signal.aborted) return
    if (!controller()?.startPrivateFm(songs)) notify(t('privateFm.empty'))
  } catch {
    if (!request.signal.aborted) notify(t('privateFm.failed'), 'error')
  } finally {
    if (fmRequest === request) {
      fmRequest = undefined
      state.fmLoading = false
    }
  }
}

// 主按钮启动私人 FM，已启动时结束续播并取消还在等待的刷新。
function togglePrivateFm(): void {
  if (playerState.radioOn) {
    cancelPrivateFm()
    controller()?.stopPrivateFm()
  } else {
    void playPrivateFm()
  }
}

// 首屏最多展示八首，点播时仍向上层传递原歌单中的位置。
const preview = computed(() => props.songs.slice(0, 8))
const washStyle = computed<CSSProperties | undefined>(() =>
  state.accent
    ? ({ '--tile-accent': state.accent } as CSSProperties)
    : undefined
)

// 主打卡片仅在首页露出时为第一首封面取色，全屏覆盖和路由切走时暂停取样。
watch(
  () => (homeVisible.value ? props.songs[0]?.cover || defaultCover : undefined),
  async (source, _, onCleanup) => {
    if (!source) return
    let current = true
    onCleanup(() => {
      current = false
    })
    if (source === defaultCover) {
      state.accent = ''
      return
    }
    const rgb = await artworkColor(source, document)
    if (current) state.accent = rgb ? `rgb(${rgb.join(' ')})` : ''
  },
  { immediate: true }
)
</script>

<template>
  <article
    class="tile daily-tile"
    :style="washStyle"
    aria-labelledby="daily-tile-title"
  >
    <!-- 标题与私人 FM 操作同排，未授权时仅保留曲目标题。 -->
    <div class="daily-head">
      <h3 id="daily-tile-title">今日曲目</h3>
      <Transition
        name="daily-fm"
        :css="playerState.settings.motion"
      >
        <div
          v-if="canPlayPrivateFm"
          class="daily-fm-actions"
          :class="{ 'daily-fm-static': !playerState.settings.motion }"
        >
          <BaseButton
            :icon="
              firstFmBatchLoading
                ? 'loader-circle'
                : playerState.radioOn
                  ? 'square'
                  : 'radio'
            "
            class="daily-ghost"
            :aria-label="playerState.radioOn ? undefined : t('privateFm.play')"
            :title="
              playerState.radioOn ? t('privateFm.stop') : t('privateFm.play')
            "
            :aria-busy="firstFmBatchLoading || undefined"
            :aria-disabled="firstFmBatchLoading || undefined"
            @click="togglePrivateFm"
          >
            <template v-if="playerState.radioOn">{{
              t('privateFm.stop')
            }}</template>
            <template v-else>{{ t('privateFm.short') }}</template>
          </BaseButton>
          <Transition
            name="daily-fm"
            :css="playerState.settings.motion"
          >
            <BaseButton
              v-if="playerState.radioOn"
              :icon="fmLoading ? 'loader-circle' : 'refresh-cw'"
              class="daily-ghost daily-fm-refresh"
              :aria-label="t('privateFm.refresh')"
              :title="t('privateFm.refresh')"
              :aria-busy="fmLoading || undefined"
              :aria-disabled="fmLoading || undefined"
              @click="playPrivateFm"
            >
            </BaseButton>
          </Transition>
        </div>
      </Transition>
    </div>
    <!-- 保留完整的曲目操作，不再在首页其余区域重复展示这些歌。 -->
    <Transition
      name="daily-fm"
      mode="out-in"
      :css="playerState.settings.motion"
    >
      <div
        v-if="preview.length"
        class="daily-rows"
      >
        <TrackRow
          v-for="(song, position) in preview"
          :key="preferenceTrackKey(song) + '-' + position"
          class="daily-row"
          :track="song"
          :number="position + 1"
          :active="preferenceTrackKey(song) === currentKey"
          :data-tooltip="song.title + ' · ' + song.artist"
          @play="emit('playTrack', position)"
        />
      </div>
      <!-- 加载和空态在原位置切换，账号和公开推荐使用各自的重试入口。 -->
      <div
        v-else
        :key="loading ? 'loading' : 'empty'"
        class="daily-empty"
        role="status"
        :aria-busy="loading"
      >
        <span v-if="loading">正在读取推荐…</span>
        <template v-else>
          <EmptyState
            label="暂无推荐曲目"
            aria-hidden="true"
          />
          <p v-if="retryAccount || retryPublic">
            {{ retryAccount ? '网易云账号推荐暂不可用' : '公开推荐暂不可用' }}
            <BaseButton
              class="ml-2 rounded underline underline-offset-2 focus-visible:outline-2"
              @click="emit('retry')"
            >
              {{ retryAccount ? '重试账号推荐' : '重试' }}
            </BaseButton>
          </p>
          <p v-else>暂无可播放的推荐曲目</p>
        </template>
      </div>
    </Transition>
  </article>
</template>

<style scoped>
.daily-tile {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  min-width: 0;
  container: picks / inline-size;
}
.daily-tile::before {
  content: '';
  position: absolute;
  pointer-events: none;
  z-index: -1;
  inset: 0;
  border-radius: inherit;
  background: radial-gradient(
    ellipse at top left,
    var(--tile-accent, transparent),
    transparent 78%
  );
  opacity: 0.16;
}
.daily-head,
.daily-fm-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
.daily-head {
  justify-content: space-between;
  flex-wrap: wrap;
  min-height: 30px;
}
.daily-head h3 {
  font-size: 16px;
  font-weight: 750;
  color: white;
}
.daily-fm-refresh {
  width: 30px;
}
.daily-fm-actions .daily-ghost[aria-busy='true'] {
  cursor: wait;
}
@media (prefers-reduced-motion: no-preference) {
  .daily-fm-actions:not(.daily-fm-static)
    .daily-ghost[aria-busy='true']
    :deep(svg) {
    animation: var(--animate-spin);
  }
}

.daily-ghost {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid rgb(255 255 255 / 16%);
  border-radius: 99px;
  background: rgb(255 255 255 / 6%);
  backdrop-filter: blur(6px);
  color: #fff;
  font-size: 12px;
  font-weight: 650;
  line-height: 1.25;
  cursor: pointer;
  transition:
    background-color 140ms ease,
    transform 140ms ease;
}
.daily-ghost:hover {
  background: rgb(255 255 255 / 16%);
}
.daily-ghost:active {
  transform: scale(0.96);
}
.daily-ghost:focus-visible {
  outline: 2px solid white;
  outline-offset: 4px;
}
.daily-fm-static .daily-ghost {
  transition: none;
}
.daily-fm-static .daily-ghost:active {
  transform: none;
}
.daily-fm-enter-active,
.daily-fm-leave-active {
  transition: opacity 180ms ease;
}
.daily-fm-enter-from,
.daily-fm-leave-to {
  opacity: 0;
}
.daily-fm-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: reduce) {
  .daily-ghost,
  .daily-fm-enter-active,
  .daily-fm-leave-active {
    transition: none;
  }
  .daily-fm-actions .daily-ghost:active {
    transform: none;
  }
}
.daily-fm-actions .daily-fm-refresh {
  padding: 0;
}
.liquid-win .daily-fm-actions .daily-ghost {
  background-image: linear-gradient(160deg, #ffffff24, transparent);
  border-color: #ffffff47;
  box-shadow: inset 0 1px #ffffff47;
}
/* 窄窗和短歌单使用单列，宽窗四行与榜单等高。 */
.daily-rows {
  flex: 1;
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  grid-auto-rows: minmax(60px, 1fr);
  gap: 0 clamp(12px, 4cqw, 32px);
  margin-top: 10px;
  align-content: center;
}
.daily-rows:not(:has(.daily-row:nth-child(5))) {
  grid-template-columns: minmax(0, 1fr);
  grid-auto-rows: minmax(60px, 74px);
}
.daily-row {
  --track-table-cover: 40px;
  --track-table-inset: 5px;
  --track-table-cover-gap: 10px;
  --track-signal-x: 20px;
  --track-signal-bg: rgb(10 12 24 / 68%);
  position: relative;
}
.daily-row :deep(.trow) {
  grid-template-columns: minmax(0, 1fr) auto;
  column-gap: 6px;
  min-width: 0;
  height: 100%;
  padding-block: 6px;
}
.daily-row :deep(.num),
.daily-row :deep(.alb) {
  display: none;
}
.daily-row :deep(.tt b) {
  font-size: 14px;
  line-height: 20px;
}
.daily-row :deep(.track-row-artists),
.daily-row :deep(.dur) {
  font-size: 12px;
}
.daily-row :deep(.context-trigger) {
  margin: 0;
  justify-self: center;
}
/* 桌面端的时长位置在悬停或键盘操作时切换为更多按钮。 */
@media (hover: hover) and (pointer: fine) {
  .daily-row {
    --track-table-actions: 0px;
  }
  .daily-row :deep(.context-trigger) {
    position: absolute;
    right: 4px;
    opacity: 0;
    pointer-events: none;
  }
  .daily-row:is(:hover, :focus-within, :has([aria-expanded='true']))
    :deep(.context-trigger) {
    opacity: 1;
    pointer-events: auto;
  }
  .daily-row:is(:hover, :focus-within, :has([aria-expanded='true']))
    :deep(.dur) {
    opacity: 0;
  }
}
@container picks (max-width: 390px) {
  .daily-rows {
    grid-template-columns: minmax(0, 1fr);
  }
}
/* 读取、失败与空态沿用同一块居中区域。 */
.daily-empty {
  flex: 1;
  min-height: 176px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12.5px;
  line-height: 1.6;
  color: rgb(255 255 255 / 62%);
  text-align: center;
}
.daily-empty [data-empty-state] {
  height: auto;
}
</style>
