<script setup lang="ts">
import {
  computed,
  nextTick,
  onDeactivated,
  onUnmounted,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { getNeteaseAccountMode } from '@/api/netease-home'
import BaseButton from '@/components/ui/BaseButton.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import TrackTableHeader from '@/components/player/TrackTableHeader.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { artworkColor } from '@/services/player/artwork-color'
import { isPlayableTrack } from '@/services/player/local-audio'
import { notify } from '@/services/notification'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
const { state, tracks, controller } = usePlayer()
const { t } = useI18n()
useCatalogCapabilities('accountRecommendations')
const canPlayPrivateFm = computed(
  () =>
    !!playbackAccount.value &&
    accountRecommendationModes.value.includes('private-fm')
)
const fmButtonClass =
  'radio-ghost inline-flex min-h-9 max-w-full items-center justify-center gap-2 rounded-full px-3.5 text-xs leading-5 font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80'
const privateFmPlaying = computed(() => state.radioMode === 'private-fm')
const currentTrack = computed(() => tracks[state.idx])
const canUseCurrent = computed(
  () => !!currentTrack.value?.catalog && isPlayableTrack(currentTrack.value)
)
// 已开启的电台保留原始歌曲，尚未开启时用当前在线歌曲预览。
const seed = computed(() => {
  if (state.radioOn && state.radioSeed !== null) return tracks[state.radioSeed]
  return canUseCurrent.value ? currentTrack.value : undefined
})
const track = computed(() =>
  state.radioOn ? (currentTrack.value ?? seed.value) : seed.value
)
// 按真实播放位置截取后续节目，普通播放队列独立留在底栏。
const segStart = computed(() => {
  const queue = state.queue ?? []
  const current = state.queuePosition
  return (queue[current] === state.idx ? current : queue.indexOf(state.idx)) + 1
})
const upcomingCount = computed(() =>
  state.radioOn ? Math.max(0, (state.queue?.length ?? 0) - segStart.value) : 0
)
const upcoming = computed(() =>
  state.radioOn
    ? (state.queue ?? []).slice(segStart.value, segStart.value + 12)
    : []
)
const nextPosition = computed(() => {
  if (!state.radioOn || !state.queue) return -1
  return state.queue.findIndex(
    (index, position) =>
      position >= segStart.value && isPlayableTrack(tracks[index])
  )
})
const needsSeed = computed(() => !track.value)
const page = useTemplateRef<HTMLElement>('radioPage')

// 电台队列拖拽状态：位置一律记绝对队列位置，与主队列面板共用同一套 moveQueue 重排。
const drag = reactive({
  /** 正在拖拽的绝对队列位置。 */
  from: null as number | null,
  /** 当前悬停的绝对队列位置。 */
  over: null as number | null,
  /** 是否放到目标行之后。 */
  after: false,
})

// 开始拖拽片段内的一行：本地行号换算为绝对队列位置后记录。
function startDrag(event: DragEvent, position: number): void {
  drag.from = segStart.value + position
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(drag.from))
  }
}

// 按目标行中线判断前插或后插，与主队列面板的悬停规则一致。
function hoverDrag(event: DragEvent, position: number): void {
  const target = segStart.value + position
  if (drag.from === null || drag.from === target) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  drag.over = target
  drag.after = event.clientY - rect.top > rect.height / 2
}

// 结束或取消拖拽后清除拖放标记，防止残留高亮。
function endDrag(): void {
  drag.from = null
  drag.over = null
}

// 从行内子控件移动时保留落点，离开整行才清除插入标记。
function leaveDrag(event: DragEvent): void {
  if (
    event.currentTarget instanceof Element &&
    event.relatedTarget instanceof Node &&
    event.currentTarget.contains(event.relatedTarget)
  )
    return
  drag.over = null
}

// 放置后写回真实队列：目标插入点夹在片段范围内，绝不动已播与当前曲，也不把曲目拖出片段。
function dropDrag(event: DragEvent, position: number): void {
  event.preventDefault()
  if (drag.from !== null) {
    const start = segStart.value
    const target = Math.max(
      start,
      Math.min(
        start + upcoming.value.length,
        start + position + (drag.after ? 1 : 0)
      )
    )
    controller()?.moveQueue(drag.from, target)
  }
  endDrag()
}
// 节目行色阶类：按相似标签分三档，同专辑最实、同歌手次之、相似推荐最淡，行内 chip 据此取色。
function tagTier(index: number): string {
  const source = tag(index)
  return source === 'album'
    ? 'tag-album'
    : source === 'artist'
      ? 'tag-artist'
      : 'tag-similar'
}
// 推荐类型只按种子来源判定，切换界面语言时保持同一分类。
function tag(
  index: number
): 'privateFm' | 'album' | 'artist' | 'similar' | undefined {
  if (privateFmPlaying.value) return 'privateFm'
  const original = seed.value
  if (!original) return undefined
  return original.album !== '—' && tracks[index]!.album === original.album
    ? 'album'
    : tracks[index]!.artist === original.artist
      ? 'artist'
      : 'similar'
}
// 按当前语言显示曲目推荐类型，保留无种子时的空标签。
function tagLabel(index: number): string {
  const source = tag(index)
  return source ? t(`radio.tags.${source}`) : ''
}
// 根据种子来源说明平台推荐及本机候选的使用方式。
const seedNote = computed(() => {
  const original = seed.value
  if (!original) return ''
  const note =
    original.catalog?.platform === 'netease'
      ? 'radio.neteaseSeedNote'
      : 'radio.localSeedNote'
  return t(note)
})
// 音源加载与节目推荐独立展示，电台开着也可以暂停播放。
const phase = computed(() => {
  if (!state.radioOn) return 'ready'
  if (state.audioLoading) return 'loading'
  if (state.playing) return 'playing'
  if (state.catalogStatus === 'unavailable' || state.catalogStatus === 'error')
    return 'unavailable'
  return 'paused'
})
const phaseLabel = {
  ready: 'radio.ready',
  loading: 'radio.loadingPlayback',
  playing: 'radio.onAir',
  paused: 'radio.paused',
  unavailable: 'radio.playbackUnavailable',
} as const
const { radioOn, radioLoading, playing, audioLoading } = toRefs(state)

// 电台页展示状态：动效许可与舞台氛围色集中在此，模板只读这一组。
const view = reactive({
  /** 是否允许淡入淡出与律动动画（设置关闭动效或系统减动时为 false）。 */
  animate: true,
  /** 种子封面主色三元组（"r,g,b"）：供页面氛围与封面光环按不同透明度取用，取不到时为空串回退中性。 */
  accent: '',
  /** 当前正在请求的私人 FM 批次，会话或页面改变时取消。 */
  fmLoading: false,
})
let fmRequest: AbortController | undefined

// 离开电台或变更授权时取消待播节目，不覆盖用户接着选择的歌曲。
function cancelPrivateFm(): void {
  fmRequest?.abort()
  fmRequest = undefined
  view.fmLoading = false
}
watch([playbackRevision, canPlayPrivateFm], cancelPrivateFm, { flush: 'sync' })
onDeactivated(cancelPrivateFm)
onUnmounted(cancelPrivateFm)

// 通过真实电台入口开始或结束，切换按钮保留焦点且取消较早的 FM 请求。
function toggleStation(): void {
  cancelPrivateFm()
  if (state.radioOn || canUseCurrent.value) controller()?.toggleRadio()
}

// 用实际正在播的在线歌曲重开，保持共享播放状态与曲目位置。
function useCurrentSong(): void {
  if (!canUseCurrent.value) return
  const focused =
    document.activeElement ===
    page.value?.querySelector('[data-radio-use-current]')
  cancelPrivateFm()
  controller()?.startRadio(state.idx)
  if (focused)
    void nextTick(() =>
      page.value?.querySelector<HTMLElement>('[data-radio-playback]')?.focus()
    )
}

// 正在点播时可以直接取消，正常播放与暂停用和底栏一致的控制入口。
function toggleStationPlayback(): void {
  controller()?.dispatch({
    type: state.playing || state.audioLoading ? 'pause' : 'play',
  })
}

// 精确播放节目在队列中的位置，保持电台和手动调整过的播放顺序。
function playProgramme(position: number): void {
  if (!state.radioOn || position < segStart.value) return
  const focusedRow = page.value?.querySelector('.radio-row:focus-within')
  cancelPrivateFm()
  controller()?.selectQueuePosition(position)
  if (focusedRow)
    void nextTick(() => {
      if (!focusedRow.isConnected && document.activeElement === document.body)
        page.value
          ?.querySelector<HTMLElement>('[data-radio-next]')
          ?.focus({ preventScroll: true })
    })
}

// 读取网易云私人 FM 首批节目，随后由电台的真实队列继续接续。
async function playPrivateFm(): Promise<void> {
  if (!canPlayPrivateFm.value || fmRequest) return
  const request = new AbortController()
  fmRequest = request
  view.fmLoading = true
  const queue = state.queue
  const current = state.idx
  try {
    const songs = await getNeteaseAccountMode('private-fm', request.signal)
    if (
      request.signal.aborted ||
      state.idx !== current ||
      state.queue !== queue
    )
      return
    if (!controller()?.startPrivateFm(songs)) notify(t('radio.emptyPrivateFm'))
  } catch {
    if (!request.signal.aborted) notify(t('radio.failedPrivateFm'), 'error')
  } finally {
    if (fmRequest === request) {
      fmRequest = undefined
      view.fmLoading = false
    }
  }
}

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
// 同步动效许可：设置关闭动效或系统减动时立即切换为静态呈现。
function syncMotion(): void {
  view.animate = state.settings.motion && !reducedMotion.matches
}
watch(() => state.settings.motion, syncMotion, { immediate: true })
useEventListener(reducedMotion, 'change', syncMotion)

// 电台可见时才取种子封面主色，离开后停止跟随后台切歌更新氛围。
watch(
  () => (state.page === 'radio' ? track.value?.cover : undefined),
  async (cover, _previous, onCleanup) => {
    let current = true
    onCleanup(() => {
      current = false
    })
    if (!cover) {
      view.accent = ''
      return
    }
    const rgb = await artworkColor(cover, document)
    if (current) view.accent = rgb ? rgb.join(',') : ''
  },
  { immediate: true }
)
</script>

<template>
  <!-- radio 页面：电台控制台——左栏固定身份面板（唱片井、ON AIR 与开关），右栏节目单队列与电台信息。 -->
  <div
    ref="radioPage"
    class="page-panel hidden"
    data-panel="radio"
  >
    <div
      class="radio-shell"
      :class="{ 'radio-motion': view.animate }"
      :style="view.accent ? { '--radio-accent': view.accent } : undefined"
    >
      <!-- 页头保留独立的账号私人 FM 入口。 -->
      <div class="pg-head radio-head">
        <h3>{{ t('nav.radio') }}</h3>
        <Transition
          name="radio-status"
          :css="view.animate"
        >
          <BaseButton
            v-if="!needsSeed && canPlayPrivateFm"
            icon="radio"
            :class="fmButtonClass"
            :loading="view.fmLoading"
            @click="playPrivateFm"
            >{{
              t(
                privateFmPlaying
                  ? 'radio.refreshPrivateFm'
                  : 'radio.playPrivateFm'
              )
            }}</BaseButton
          >
        </Transition>
      </div>
      <Transition
        name="radio-hero"
        mode="out-in"
        :css="view.animate"
      >
        <div
          :key="needsSeed ? 'empty' : 'station'"
          class="radio-grid"
          :class="{ 'radio-grid-idle': needsSeed }"
        >
          <!-- 左栏身份面板：sticky 固定，专辑色 wash 与同心波纹只压在面板内。 -->
          <aside class="radio-side">
            <div
              class="radio-sidewash"
              aria-hidden="true"
            ></div>
            <!-- ON AIR 半调层：仅电台开启时在面板顶部（唱片井上方）透出一层极淡网点，向下渐隐，被面板裁切收住。 -->
            <div
              v-if="radioOn"
              class="pop-halftone radio-halftone"
              :class="{ 'halftone-in': view.animate }"
              aria-hidden="true"
            ></div>
            <Transition
              name="radio-hero"
              mode="out-in"
              :css="view.animate"
            >
              <!-- 无种子空态：插画、说明和选歌动作在同一处引导区。 -->
              <section
                v-if="!track"
                key="empty"
                class="radio-empty"
                data-radio-empty
              >
                <!-- 空态插画：少女抱黑胶的波普贴纸图，白边加投影，暗示从一首歌开始。 -->
                <img
                  class="radio-empty-art"
                  src="/images/pop-radio.webp"
                  width="1600"
                  height="1600"
                  alt=""
                  decoding="async"
                />
                <div class="radio-empty-copy min-w-0">
                  <h4
                    class="m-0 text-xl leading-snug font-extrabold break-words"
                  >
                    {{ t('radio.needOnlineSong') }}
                  </h4>
                  <p
                    class="mt-2 mb-0 text-[13px] leading-relaxed text-white/75"
                  >
                    {{
                      currentTrack?.localAudio
                        ? t('radio.localSongHint', {
                            title: currentTrack.title,
                          })
                        : t('radio.noSeed')
                    }}
                  </p>
                  <div
                    class="radio-empty-actions mt-4 flex flex-wrap items-center justify-center gap-2.5"
                  >
                    <BaseButton
                      icon="search"
                      data-radio-pick-search
                      class="smart-play inline-flex min-h-10 items-center gap-2 rounded-full border-none px-4 text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                      @click="controller()?.navigate('search')"
                      >{{ t('radio.goToSearch') }}</BaseButton
                    >
                    <BaseButton
                      icon="list"
                      data-radio-pick-library
                      class="radio-ghost inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-[13px] font-bold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                      @click="controller()?.navigate('library')"
                      >{{ t('radio.openLibrary') }}</BaseButton
                    >
                  </div>
                  <Transition
                    name="radio-status"
                    :css="view.animate"
                  >
                    <div
                      v-if="needsSeed && canPlayPrivateFm"
                      class="radio-private-fm mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-2 border-t border-white/12 pt-3"
                    >
                      <BaseButton
                        icon="radio"
                        :class="fmButtonClass"
                        :loading="view.fmLoading"
                        @click="playPrivateFm"
                        >{{ t('radio.playPrivateFm') }}</BaseButton
                      >
                      <span class="text-xs leading-5 text-white/65">{{
                        t('radio.privateFmOrder')
                      }}</span>
                    </div>
                  </Transition>
                </div>
              </section>
              <!-- 身份区：唱片井当主角，台名、开关与状态文案在面板内沿纵轴成体系排布。 -->
              <section
                v-else
                key="seed"
                class="radio-hero radio-stage"
              >
                <div class="radio-chips">
                  <span class="rseed-tag">{{
                    t(
                      privateFmPlaying
                        ? 'radio.tags.privateFm'
                        : radioOn
                          ? 'radio.nowPlaying'
                          : 'radio.seedTag'
                    )
                  }}</span>
                  <span
                    class="radio-phase"
                    :class="{ 'pop-sticker radio-onair': phase === 'playing' }"
                    data-radio-status
                    :data-radio-phase="phase"
                    role="status"
                  >
                    <span
                      v-if="phase === 'playing'"
                      class="radio-onair-bars"
                      aria-hidden="true"
                    >
                      <i /><i /><i />
                    </span>
                    <span
                      v-else
                      class="radio-status-dot"
                      aria-hidden="true"
                    />
                    {{ t(phaseLabel[phase]) }}
                  </span>
                </div>
                <div class="radio-coverwrap">
                  <!-- 同心波纹：以唱片井为圆心荡开的专辑色细环，被面板裁切收住，播出时最外圈极慢呼吸扩散。 -->
                  <div
                    class="radio-ripples"
                    aria-hidden="true"
                  >
                    <i /><i /><i /><i
                      :class="{
                        'ripple-live': radioOn && playing && view.animate,
                      }"
                    />
                  </div>
                  <img
                    class="radio-cover-glow"
                    :src="track.cover"
                    alt=""
                    aria-hidden="true"
                  />
                  <!-- 唱片井：圆形封面坐进深色厚环，播放中封面本体缓慢旋转，暂停时冻结在当前角度。 -->
                  <div class="radio-well">
                    <img
                      class="radio-cover"
                      :class="{
                        'disc-spin': view.animate,
                        'disc-paused': !radioOn || !playing,
                      }"
                      :src="track.cover"
                      alt=""
                    />
                  </div>
                </div>
                <div class="rseed-txt radio-stage-txt">
                  <b
                    data-radio-current
                    :title="track.title"
                    >{{ track.title }}</b
                  >
                  <span>{{
                    [track.artist, track.album]
                      .filter(value => value && value !== '—')
                      .join(' · ')
                  }}</span>
                  <span
                    v-if="
                      radioOn && !privateFmPlaying && seed && seed !== track
                    "
                    class="radio-seed-label"
                    data-radio-seed
                  >
                    {{ t('radio.seedTitle', { title: seed.title }) }}
                  </span>
                </div>
                <div
                  class="radio-stage-actions flex flex-wrap items-center justify-center gap-2"
                >
                  <BaseButton
                    v-if="radioOn"
                    class="banner-play radio-toggle radio-action"
                    :icon="
                      audioLoading
                        ? 'loader-circle'
                        : playing
                          ? 'pause'
                          : 'play'
                    "
                    :class="{ 'radio-audio-wait': audioLoading }"
                    data-radio-playback
                    @click="toggleStationPlayback"
                    >{{
                      t(
                        audioLoading
                          ? 'radio.cancelPlayback'
                          : playing
                            ? 'radio.pausePlayback'
                            : 'radio.resumePlayback'
                      )
                    }}</BaseButton
                  >
                  <BaseButton
                    class="radio-toggle radio-action"
                    :class="radioOn ? 'radio-ghost' : 'banner-play'"
                    :icon="radioOn ? 'square' : 'radio'"
                    data-radio-toggle
                    @click="toggleStation"
                    >{{
                      t(radioOn ? 'radio.stop' : 'radio.startWithCurrent')
                    }}</BaseButton
                  >
                  <BaseButton
                    v-if="
                      radioOn &&
                      !privateFmPlaying &&
                      canUseCurrent &&
                      seed !== track
                    "
                    class="radio-reseed radio-ghost radio-action"
                    icon="radio"
                    data-radio-use-current
                    @click="useCurrentSong"
                    >{{ t('radio.changeSeed') }}</BaseButton
                  >
                </div>
              </section>
            </Transition>
          </aside>
          <!-- 右栏区分未开启的说明和真实节目单。 -->
          <div
            v-if="!needsSeed"
            class="radio-main"
          >
            <Transition
              name="radio-hero"
              mode="out-in"
              :css="view.animate"
            >
              <section
                v-if="!radioOn"
                key="ready"
                class="radio-guide p-4"
                aria-labelledby="radio-guide-title"
              >
                <h4
                  id="radio-guide-title"
                  class="text-sm font-extrabold"
                >
                  {{ t('radio.readyTitle') }}
                </h4>
                <p class="mt-1.5 text-[13px] leading-relaxed text-white/75">
                  {{ t('radio.readyHint') }}
                </p>
                <p
                  v-if="seedNote"
                  class="mt-2 text-xs leading-relaxed text-white/65"
                >
                  {{ seedNote }}
                </p>
                <div class="mt-3 flex flex-wrap gap-2">
                  <BaseButton
                    icon="search"
                    class="radio-ghost radio-action"
                    data-radio-pick-search
                    @click="controller()?.navigate('search')"
                    >{{ t('radio.goToSearch') }}</BaseButton
                  >
                  <BaseButton
                    icon="list"
                    class="radio-ghost radio-action"
                    data-radio-pick-library
                    @click="controller()?.navigate('library')"
                    >{{ t('radio.openLibrary') }}</BaseButton
                  >
                </div>
              </section>
              <div
                v-else
                key="schedule"
                class="radio-list"
                data-radio-list
                role="region"
                aria-labelledby="radio-programme-title"
                :aria-busy="radioLoading"
              >
                <div
                  data-radio-programme-header
                  class="radio-programme-head flex flex-wrap items-center justify-between gap-2"
                >
                  <div
                    class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1"
                  >
                    <h4
                      id="radio-programme-title"
                      class="text-sm font-extrabold"
                    >
                      {{ t('radio.upcoming') }}
                    </h4>
                    <span
                      v-if="upcomingCount"
                      class="text-xs text-white/70"
                      >{{
                        t('radio.queuedCount', { count: upcomingCount })
                      }}</span
                    >
                  </div>
                  <BaseButton
                    icon="skip-forward"
                    class="radio-ghost radio-action"
                    data-radio-next
                    :aria-disabled="nextPosition < 0"
                    @click="playProgramme(nextPosition)"
                    >{{ t('radio.nextTrack') }}</BaseButton
                  >
                </div>
                <TrackTableHeader v-if="upcoming.length" />
                <!-- 节目表格：共用曲库行，保留推荐来源和按真实队列位置拖拽。 -->
                <TrackRow
                  v-for="(index, position) in upcoming"
                  :key="`${index}-${upcoming.indexOf(index) === position ? 'first' : segStart + position}`"
                  class="radio-row"
                  :class="{
                    dragging: drag.from === segStart + position,
                    'drop-before':
                      drag.over === segStart + position && !drag.after,
                    'drop-after':
                      drag.over === segStart + position && drag.after,
                  }"
                  :track="tracks[index]!"
                  :number="position + 1"
                  :active="false"
                  draggable="true"
                  @play="playProgramme(segStart + position)"
                  @dragstart="startDrag($event, position)"
                  @dragover="hoverDrag($event, position)"
                  @dragleave="leaveDrag"
                  @dragend="endDrag"
                  @drop="dropDrag($event, position)"
                >
                  <template #after-artist>
                    <span
                      class="radio-track-tag"
                      :class="tagTier(index)"
                      >{{ tagLabel(index) }}</span
                    >
                  </template>
                </TrackRow>
                <!-- 节目单没有即时候选时，使用原有的空态尺寸展示相似歌曲加载。 -->
                <Transition
                  name="radio-status"
                  mode="out-in"
                  :css="view.animate"
                >
                  <div
                    v-if="!upcoming.length && radioLoading"
                    class="radio-list-empty flex items-center justify-center"
                    role="status"
                  >
                    <span
                      class="size-5 rounded-full border-2 border-white/20 border-t-white/80"
                      :class="{ 'animate-spin': view.animate }"
                      aria-hidden="true"
                    />
                    <span>{{
                      t(
                        privateFmPlaying
                          ? 'radio.loadingPrivateFm'
                          : 'radio.loadingUpcoming'
                      )
                    }}</span>
                  </div>
                  <div
                    v-else-if="!upcoming.length"
                    class="radio-list-empty"
                  >
                    <p>
                      {{
                        t(
                          privateFmPlaying
                            ? 'radio.privateFmOrder'
                            : 'radio.emptyUpcoming'
                        )
                      }}
                    </p>
                    <BaseButton
                      v-if="privateFmPlaying"
                      icon="skip-forward"
                      class="radio-ghost radio-action"
                      @click="controller()?.dispatch({ type: 'next' })"
                      >{{ t('radio.nextTrack') }}</BaseButton
                    >
                    <BaseButton
                      v-else
                      icon="search"
                      class="radio-ghost radio-action"
                      data-radio-pick-search
                      @click="controller()?.navigate('search')"
                      >{{ t('radio.goToSearch') }}</BaseButton
                    >
                  </div>
                </Transition>
                <p
                  v-if="upcomingCount > upcoming.length"
                  class="mt-2 text-xs text-white/65"
                >
                  {{ t('radio.visibleQueue', { count: upcoming.length }) }}
                </p>
              </div>
            </Transition>
          </div>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
/* 控制台外壳：页头在上，分栏在下，整页用满内容区宽度。 */
.radio-shell {
  position: relative;
  padding: 0 4px 10px;
  container: radio-layout / inline-size;
}

/* 页头整行：标题组在左，状态位在右并与面板顶边对齐，窄窗时自然换行；右侧留出浮动面板开关的避让位。 */
.radio-head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px 20px;
  padding-right: 46px;
}
/* 分栏：左栏身份面板固定宽，右栏节目单与信息弹性占满剩余宽度。 */
.radio-grid {
  display: flex;
  align-items: flex-start;
  gap: 20px;
  margin-top: 16px;
}

/* 尚未开始时居中显示选歌引导，宽高随内容区调整。 */
.radio-grid-idle {
  justify-content: center;
  margin-top: clamp(1rem, 4vh, 2.5rem);
}
.radio-grid-idle .radio-side {
  position: relative;
  top: 0;
  width: min(100%, 45rem);
  margin-inline: auto;
  padding: clamp(1.25rem, 4cqi, 3rem);
}
/* 左栏身份面板：sticky 固定在滚动视口顶部，玻璃底与圆角收住内部的 wash 与波纹；内边距四边对称，高度贴合内容。 */
.radio-side {
  position: sticky;
  top: 8px;
  flex: none;
  width: 384px;
  overflow: hidden;
  border-radius: 24px;
  padding: 24px;
}
.glass-win .radio-grid:not(.radio-grid-idle) .radio-side {
  border: 1px solid rgb(255 255 255 / 9%);
  background: rgb(255 255 255 / 4.5%);
  box-shadow: 0 18px 44px rgb(0 0 0 / 32%);
}
.liquid-win .radio-grid:not(.radio-grid-idle) .radio-side {
  border: 1px solid rgb(255 255 255 / 26%);
  background: linear-gradient(
    155deg,
    rgb(255 255 255 / 13%),
    rgb(255 255 255 / 4.5%)
  );
  box-shadow:
    inset 0 1px 0 rgb(255 255 255 / 24%),
    0 18px 44px rgb(0 0 0 / 32%);
}
.glass-win .radio-grid-idle .radio-side,
.glass-win .radio-guide,
.glass-win .radio-list {
  background: rgb(31 32 45 / 66%);
  border: 1px solid rgb(255 255 255 / 12%);
  backdrop-filter: blur(16px);
  box-shadow: 0 12px 24px rgb(0 0 0 / 20%);
}
/* 选歌说明与节目单保留独立的玻璃底，液态版补一层顶部高光。 */
.liquid-win .radio-grid-idle .radio-side,
.liquid-win .radio-guide,
.liquid-win .radio-list {
  background: linear-gradient(
    155deg,
    rgb(153 167 235 / 19%),
    rgb(42 46 64 / 58%)
  );
  border: 1px solid rgb(255 255 255 / 25%);
  backdrop-filter: blur(20px) saturate(145%);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.24),
    0 12px 24px rgb(0 0 0 / 20%);
}

/* 面板氛围：只取种子封面主色，以唱片井圆心（面板内 y≈200px）晕开一层柔和径向光，面板边缘保持干净。 */
.radio-sidewash {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    circle var(--radio-wash-radius, 360px) at
      var(--radio-wash-center, 50% 200px),
    rgba(var(--radio-accent, 255, 255, 255), 0.15),
    rgba(var(--radio-accent, 255, 255, 255), 0.05) 48%,
    transparent 72%
  );
  pointer-events: none;
}
/* 空态让柔光淡入页面，液态玻璃多留一点冷色底光。 */
.radio-grid-idle .radio-side {
  max-width: 44rem;
}
.radio-grid-idle .radio-sidewash {
  background: radial-gradient(
    ellipse 49% 50% at 51% 55%,
    rgb(var(--radio-idle-glow, 255 255 255) / 13%) 8%,
    rgb(var(--radio-idle-glow, 255 255 255) / 6%) 50%,
    transparent
  );
}
.liquid-win .radio-grid-idle .radio-sidewash {
  --radio-idle-glow: 211 224 255;
}
.radio-stage,
.radio-empty {
  position: relative;
}

/* ON AIR 半调层：贴面板顶部横贯唱片井上方，网点极淡且向下渐隐；内容层（波纹、封面、文字）在其上方，不被覆盖。 */
.radio-halftone {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 190px;
  --pop-halftone-color: rgb(255 255 255 / 8%);
  --pop-halftone-size: 12px;
  mask-image: linear-gradient(180deg, #000 22%, transparent 92%);
  -webkit-mask-image: linear-gradient(180deg, #000 22%, transparent 92%);
}
@media (prefers-reduced-motion: no-preference) {
  .radio-halftone.halftone-in {
    animation: radio-halftone-in 260ms ease-out both;
  }
}
@keyframes radio-halftone-in {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

/* 身份区：所有元素沿面板中轴排布，唱片井是唯一主角。 */
.radio-stage {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
}
.radio-chips {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 24px;
  flex-wrap: wrap;
  margin-bottom: 20px;
}
.radio-stage .rseed-tag {
  margin-left: 0;
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 999px;
  padding: 5px 9px;
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.08em;
  opacity: 0.85;
}

/* 唱片井：圆形封面坐进一口深色厚环（内阴影压出井深、顶部细高光描边），井外是专辑色柔光。 */
.radio-coverwrap {
  position: relative;
  flex: none;
  width: var(--radio-disc-size, 264px);
  height: var(--radio-disc-size, 264px);
}
.radio-well {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: radial-gradient(circle at 34% 30%, #2e2e35, #17171c 68%, #101014);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.28),
    inset 0 3px 8px rgba(255, 255, 255, 0.07),
    inset 0 16px 30px rgba(0, 0, 0, 0.48),
    inset 0 -16px 30px rgba(0, 0, 0, 0.5),
    0 0 0 1px rgba(255, 255, 255, 0.05),
    0 24px 48px rgba(0, 0, 0, 0.48);
}
.radio-cover {
  width: calc(100% * 232 / 264);
  height: calc(100% * 232 / 264);
  border-radius: 50%;
  object-fit: cover;
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.12),
    0 10px 26px rgba(0, 0, 0, 0.5);
}
.radio-cover-glow {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  object-fit: cover;
  filter: blur(30px) saturate(1.3);
  opacity: 0.38;
  transform: scale(1.08) translateY(10px);
}

/* 封面本体旋转：动效允许时动画常驻，暂停用 animation-play-state 冻结在当前角度，不跳回起点。 */
@media (prefers-reduced-motion: no-preference) {
  .radio-cover.disc-spin {
    animation: radio-disc-spin 24s linear infinite;
  }
  .radio-cover.disc-paused {
    animation-play-state: paused;
  }
}
@keyframes radio-disc-spin {
  to {
    transform: rotate(360deg);
  }
}

/* 同心波纹：以唱片井为圆心荡开的专辑色细环，透明度逐圈递减；最外圈在播出时极慢呼吸扩散，超出面板的部分被裁掉。 */
.radio-ripples {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 0;
  height: 0;
  pointer-events: none;
}
.radio-ripples i {
  position: absolute;
  top: 50%;
  left: 50%;
  border: 1px solid rgba(var(--radio-accent, 255, 255, 255), 0.09);
  border-radius: 50%;
  transform: translate(-50%, -50%);
}
.radio-ripples i:nth-child(1) {
  width: 330px;
  height: 330px;
}
.radio-ripples i:nth-child(2) {
  width: 460px;
  height: 460px;
  border-color: rgba(var(--radio-accent, 255, 255, 255), 0.07);
}
.radio-ripples i:nth-child(3) {
  width: 590px;
  height: 590px;
  border-color: rgba(var(--radio-accent, 255, 255, 255), 0.055);
}
.radio-ripples i:nth-child(4) {
  width: 720px;
  height: 720px;
  border-color: rgba(var(--radio-accent, 255, 255, 255), 0.04);
}
@media (prefers-reduced-motion: no-preference) {
  .radio-ripples i.ripple-live {
    animation: radio-ripple-breathe 7s ease-in-out infinite alternate;
  }
}
@keyframes radio-ripple-breathe {
  from {
    transform: translate(-50%, -50%) scale(1);
    opacity: 0.55;
  }
  to {
    transform: translate(-50%, -50%) scale(1.04);
    opacity: 1;
  }
}

/* 台名与歌手专辑：面板内居中大字，长标题单行省略不撑破面板。 */
.radio-stage-txt {
  max-width: 100%;
  min-width: 0;
  margin-top: 22px;
}
.radio-stage-txt b {
  display: -webkit-box;
  overflow: hidden;
  font-size: 22px;
  font-weight: 800;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.radio-stage-txt span {
  display: block;
  margin-top: 6px;
  overflow: hidden;
  font-size: 13px;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.62;
}
/* 空态默认居中堆叠，宽窗把插画、选歌说明和按钮放进同一水平阅读动线。 */
.radio-empty {
  display: grid;
  justify-items: center;
  gap: 1rem;
  text-align: center;
}
.radio-empty-copy {
  max-width: 28rem;
}
/* 空态插画：圆角方形贴纸图，白色粗边加深色描线与投影，轻微倾斜模拟贴纸贴上感。 */
.radio-empty-art {
  box-sizing: border-box;
  width: min(100%, clamp(7.5rem, 26cqi, 10rem));
  height: auto;
  aspect-ratio: 1;
  border: 3px solid #fff;
  border-radius: 22px;
  object-fit: cover;
  box-shadow:
    0 0 0 1.5px rgb(10 8 18 / 55%),
    0 14px 30px rgb(0 0 0 / 38%);
  transform: rotate(-2deg);
}
@container radio-layout (min-width: 41rem) {
  .radio-grid-idle .radio-empty {
    grid-template-columns: 11.5rem minmax(0, 1fr);
    align-items: center;
    justify-items: start;
    gap: clamp(1.5rem, 4cqi, 3rem);
    text-align: left;
  }
  .radio-grid-idle .radio-empty-art {
    width: 100%;
  }
  .radio-grid-idle :is(.radio-empty-actions, .radio-private-fm) {
    justify-content: flex-start;
  }
}

/* 空态次级入口：底色压到近透明、只留描边，与实心主按钮拉开主次；配方仍随双材质走。 */
.glass-win .radio-ghost {
  background: rgba(255, 255, 255, 0.03);
  border: 1px solid rgba(255, 255, 255, 0.2);
  color: #fff;
}
.liquid-win .radio-ghost {
  background: linear-gradient(
    160deg,
    rgba(255, 255, 255, 0.1),
    rgba(255, 255, 255, 0.02)
  );
  border: 1px solid rgba(255, 255, 255, 0.36);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.4);
  color: #fff;
}
/* 空态双按钮反馈：与开关胶囊同一套悬停提亮、按下轻缩。 */
@media (prefers-reduced-motion: no-preference) {
  .radio-motion :is(.radio-ghost, .radio-action, .radio-empty .smart-play) {
    transition:
      filter 150ms ease,
      transform 150ms ease;
  }
}
.radio-ghost:hover,
.radio-empty .smart-play:hover {
  filter: brightness(1.14);
}
.radio-motion :is(.radio-action, .radio-empty .smart-play):active:enabled {
  transform: scale(0.98);
}

/* 右栏：节目单与电台信息上下排布，弹性占满左栏之外的宽度。 */
.radio-main {
  flex: 1;
  min-width: 0;
}

.radio-guide,
.radio-list {
  border-radius: 18px;
}

.radio-programme-head {
  min-height: 54px;
  padding: 8px 12px;
  border-bottom: 1px solid rgb(255 255 255 / 10%);
}

.radio-list :deep(.table-head),
.radio-list > .radio-row {
  margin-inline: 6px;
}

.radio-list-empty {
  display: flex;
  min-height: 136px;
  flex-wrap: wrap;
  align-content: center;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 12px;
  color: rgb(255 255 255 / 76%);
  font-size: 13px;
  text-align: center;
}

.radio-phase {
  display: inline-flex;
  min-height: 24px;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  padding: 3px 8px;
  background: rgb(255 255 255 / 8%);
  color: rgb(255 255 255 / 82%);
  font-size: 11px;
  font-weight: 700;
}

.radio-status-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: currentColor;
}

/* 播出时恢复原来的黄底贴纸，暂停和加载使用常规状态胶囊。 */
.radio-phase.radio-onair {
  --pop-sticker-angle: -4deg;
  border: 2px solid #fff;
  padding: 4px 9px;
  background: var(--pop-yellow);
  color: var(--pop-ink);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.06em;
}

.radio-onair-bars {
  display: inline-flex;
  flex: none;
  align-items: flex-end;
  gap: 2.5px;
  height: 11px;
}

.radio-onair-bars i {
  width: 3px;
  height: 100%;
  border-radius: 2px;
  background: currentColor;
  transform: scaleY(var(--radio-bar-height, 0.4));
  transform-origin: bottom;
}

.radio-onair-bars i:nth-child(2) {
  --radio-bar-height: 0.85;
  --radio-bar-delay: 250ms;
}

.radio-onair-bars i:nth-child(3) {
  --radio-bar-height: 0.6;
  --radio-bar-delay: 500ms;
}

@media (prefers-reduced-motion: no-preference) {
  .radio-motion .radio-onair-bars i {
    animation: radio-eq 900ms ease-in-out var(--radio-bar-delay, 0ms) infinite
      alternate;
  }
}

@keyframes radio-eq {
  from {
    transform: scaleY(var(--radio-bar-height, 0.4));
  }
  to {
    transform: scaleY(1);
  }
}

.radio-phase[data-radio-phase='loading'],
.radio-phase[data-radio-phase='unavailable'] {
  color: #f4d1b2;
}

.radio-stage-txt .radio-seed-label {
  color: #c6ceec;
  opacity: 0.9;
}

.radio-stage-actions {
  width: 100%;
  margin-top: 18px;
}

.radio-action {
  display: inline-flex;
  min-height: 34px;
  max-width: 100%;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 999px;
  padding: 6px 11px;
  font-size: 12px;
  font-weight: 750;
  line-height: 20px;
}

.radio-stage-actions .radio-action {
  min-height: 38px;
  padding-inline: 13px;
}

.radio-action:focus-visible {
  outline: 2px solid #dce4ff;
  outline-offset: 2px;
}

.radio-action[aria-disabled='true'] {
  opacity: 0.48;
  cursor: default;
}

.radio-shell:not(.radio-motion) :deep(.base-button-spinner) {
  animation: none;
}

@media (prefers-reduced-motion: no-preference) {
  .radio-motion .radio-audio-wait :deep(svg) {
    animation: radio-disc-spin 0.9s linear infinite;
  }
}

/* 序号为可拖位置，曲目和专辑文字沿用表格的点击行为。 */
.radio-row :deep(.num) {
  cursor: grab;
}

/* 电台专属的推荐来源贴在歌手后，不占用列表的操作列。 */
.radio-track-tag {
  flex: none;
  margin-inline-start: 2px;
  padding: 0 5px;
  border: 1px solid rgb(255 255 255 / 20%);
  border-radius: 999px;
  background: rgb(255 255 255 / 9%);
  color: rgb(255 255 255 / 75%);
  font-size: 10px;
  line-height: 1.4;
}
.radio-track-tag.tag-album {
  border-color: rgb(255 255 255 / 32%);
  background: rgb(255 255 255 / 15%);
}
.radio-track-tag.tag-similar {
  border-color: rgb(255 255 255 / 13%);
  background: rgb(255 255 255 / 5%);
}
.liquid-win .radio-track-tag {
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 22%);
}

/* 拖拽状态与主队列一致，落点沿目标行的上或下缘标出。 */
.radio-row.dragging {
  opacity: 0.35;
}
.radio-row.drop-before :deep(.trow) {
  box-shadow: inset 0 2px 0 rgba(255, 255, 255, 0.9);
}
.radio-row.drop-after :deep(.trow) {
  box-shadow: inset 0 -2px 0 rgba(255, 255, 255, 0.9);
}

/* 按电台实际可用宽度切到单列，给表头、封面与歌名保留足够空间。 */
@container radio-layout (max-width: 760px) {
  .radio-grid {
    flex-direction: column;
    gap: 22px;
  }
  .radio-side {
    position: relative;
    top: auto;
    width: 100%;
  }
  .radio-main {
    width: 100%;
  }
}
@container radio-layout (max-width: 38rem) {
  .radio-side {
    --radio-wash-center: 64px 64px;
    --radio-wash-radius: 220px;
    padding: 14px;
  }

  .radio-stage {
    --radio-disc-size: clamp(68px, 20cqi, 100px);
    display: grid;
    grid-template-columns: var(--radio-disc-size) minmax(0, 1fr);
    grid-template-areas: 'disc chips' 'disc track' 'actions actions';
    gap: 5px 12px;
    align-items: center;
    text-align: start;
  }

  .radio-coverwrap {
    grid-area: disc;
  }

  .radio-ripples {
    transform: scale(0.5);
  }

  .radio-chips {
    grid-area: chips;
    justify-content: flex-start;
    margin: 0;
  }

  .radio-stage-txt {
    grid-area: track;
    margin: 0;
  }

  .radio-stage-txt b {
    font-size: 17px;
  }

  .radio-stage-actions {
    grid-area: actions;
    justify-content: flex-start;
    margin-top: 5px;
  }
}

@media (max-height: 35rem) {
  .radio-grid-idle {
    margin-top: 1.25rem;
  }
  .radio-grid-idle .radio-side {
    padding-block: 1.25rem;
  }
  .radio-grid-idle .radio-empty {
    gap: 0.75rem;
  }
  .radio-grid-idle .radio-empty-actions {
    margin-top: 0.75rem;
  }
  .radio-grid-idle .radio-empty-art {
    max-width: 7.25rem;
  }
  @container radio-layout (max-width: 41rem) {
    .radio-grid-idle .radio-empty {
      grid-template-columns: minmax(0, 1fr) clamp(3.25rem, 14cqi, 5rem);
      align-items: center;
      justify-items: start;
      text-align: left;
    }
    .radio-grid-idle .radio-empty-copy {
      grid-area: 1 / 1;
    }
    .radio-grid-idle .radio-empty-art {
      grid-area: 1 / 2;
    }
    .radio-grid-idle :is(.radio-empty-actions, .radio-private-fm) {
      justify-content: flex-start;
    }
  }
}

/* 状态切换淡入淡出：只动 opacity/transform，160–260ms。 */
@media (prefers-reduced-motion: no-preference) {
  .radio-hero-enter-active,
  .radio-hero-leave-active {
    transition:
      opacity 200ms ease,
      transform 200ms ease;
  }
  .radio-hero-enter-from {
    opacity: 0;
    transform: translateY(6px);
  }
  .radio-hero-leave-to {
    opacity: 0;
    transform: translateY(-4px);
  }
  .radio-status-enter-active,
  .radio-status-leave-active {
    transition: opacity 160ms ease;
  }
  .radio-status-enter-from,
  .radio-status-leave-to {
    opacity: 0;
  }
}
</style>
