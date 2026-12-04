<script setup lang="ts">
import {
  computed,
  onDeactivated,
  onUnmounted,
  reactive,
  toRefs,
  watch,
} from 'vue'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { getNeteaseAccountMode } from '@/api/netease-home'
import BaseButton from '@/components/ui/BaseButton.vue'
import TrackRow from '@/components/player/TrackRow.vue'
import TrackTableHeader from '@/components/player/TrackTableHeader.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { artworkColor } from '@/services/player/artwork-color'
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
const track = computed(() => tracks[state.radioSeed ?? state.idx])
// 电台片段在真实队列中的起始位置：当前曲之后一位，片段内本地行号加上它就是绝对队列位置。
const segStart = computed(() => {
  const queue = state.queue || []
  return queue.indexOf(state.idx) + 1
})
const upcoming = computed(() => {
  const queue = state.queue || []
  return queue.slice(segStart.value, segStart.value + 12)
})
// 没有种子、队列或在途推荐时，把留白让给统一的选歌入口。
const needsSeed = computed(
  () => !track.value && !upcoming.value.length && !state.radioLoading
)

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
  const seed = track.value
  if (!seed) return undefined
  return seed.album !== '—' && tracks[index]!.album === seed.album
    ? 'album'
    : tracks[index]!.artist === seed.artist
      ? 'artist'
      : 'similar'
}
// 按当前语言显示曲目推荐类型，保留无种子时的空标签。
function tagLabel(index: number): string {
  const source = tag(index)
  return source ? t(`radio.tags.${source}`) : ''
}
// 节目单构成统计：按相似标签逐行归类，供「关于这个电台」实时展示三种来源各占多少首。
const tagStats = computed(() => {
  const stats = { album: 0, artist: 0, similar: 0 }
  for (const index of upcoming.value) {
    const source = tag(index)
    if (source === 'album') stats.album += 1
    else if (source === 'artist') stats.artist += 1
    else stats.similar += 1
  }
  return stats
})
// 根据种子来源说明平台推荐及本机候选的使用方式。
const seedNote = computed(() => {
  const seed = track.value
  if (!seed) return ''
  const note =
    seed.catalog?.platform === 'netease'
      ? 'radio.neteaseSeedNote'
      : 'radio.localSeedNote'
  return t(note, { title: seed.title })
})
// 节目单只在无在途请求时提示没有后续曲目。
const listEmptyLabel = computed(() =>
  t(track.value ? 'radio.emptyUpcoming' : 'radio.chooseSeed')
)
// 种子卡同步当前电台是否运行、等待或已无后续曲目。
const statusText = computed(() => {
  const seed = track.value
  if (!seed) return ''
  if (privateFmPlaying.value)
    return t(
      state.radioLoading ? 'radio.loadingPrivateFm' : 'radio.activePrivateFm'
    )
  if (state.radioLoading) return t('radio.loadingSimilar')
  if (!state.radioOn) return t('radio.off')
  return t(
    upcoming.value.length
      ? 'radio.activeWithTracks'
      : 'radio.activeWithoutTracks'
  )
})
const { radioOn, radioLoading, playing } = toRefs(state)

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
    if (!controller()?.startPrivateFm(songs)) {
      notify(t('radio.emptyPrivateFm'))
      return
    }
    notify(t('radio.playingPrivateFm'))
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
    class="page-panel hidden"
    data-panel="radio"
  >
    <div
      class="radio-shell"
      :style="view.accent ? { '--radio-accent': view.accent } : undefined"
    >
      <!-- 页头整行：左侧标题组，右侧状态位与左栏面板呼应（播出中指示点 / 未开启时种子歌名）。 -->
      <div class="pg-head radio-head">
        <div>
          <h3>{{ t('nav.radio') }}</h3>
          <p v-if="!needsSeed">
            {{
              t(
                privateFmPlaying
                  ? 'radio.privateFmDescription'
                  : 'radio.description'
              )
            }}
          </p>
        </div>
        <div
          v-if="!needsSeed"
          class="flex max-w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        >
          <div
            v-if="radioOn || track"
            class="radio-head-note"
            role="status"
          >
            <template v-if="radioOn">
              <span
                class="radio-live-dot"
                :class="{ 'dot-live': playing && view.animate }"
                aria-hidden="true"
              />
              <span>{{ t(playing ? 'radio.live' : 'radio.active') }}</span>
            </template>
            <span
              v-else-if="track"
              class="radio-head-seed truncate"
              :title="track.title"
            >
              {{ t('radio.seedTitle', { title: track.title }) }}
            </span>
          </div>
          <Transition
            name="radio-status"
            :css="view.animate"
          >
            <BaseButton
              v-if="canPlayPrivateFm"
              icon="radio"
              :class="fmButtonClass"
              :loading="view.fmLoading"
              @click="playPrivateFm"
              >{{ t('radio.playPrivateFm') }}</BaseButton
            >
          </Transition>
        </div>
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
                    {{ t('radio.chooseSeed') }}
                  </h4>
                  <p
                    class="mt-2 mb-0 text-[13px] leading-relaxed text-white/75"
                  >
                    {{ t('radio.noSeed') }}
                  </p>
                  <div
                    class="radio-empty-actions mt-4 flex flex-wrap items-center justify-center gap-2.5"
                  >
                    <BaseButton
                      icon="search"
                      class="smart-play inline-flex min-h-10 items-center gap-2 rounded-full border-none px-4 text-[13px] font-extrabold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80"
                      @click="controller()?.navigate('search')"
                      >{{ t('radio.goToSearch') }}</BaseButton
                    >
                    <BaseButton
                      icon="list"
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
                        : 'radio.seedTag'
                    )
                  }}</span>
                  <span
                    v-if="radioOn"
                    class="onair pop-sticker onair-pop"
                    :class="{
                      'onair-live': playing,
                      'onair-static': !view.animate,
                    }"
                    role="status"
                  >
                    <span
                      class="onair-bars"
                      aria-hidden="true"
                      ><i /><i /><i
                    /></span>
                    {{ t(playing ? 'radio.onAir' : 'radio.active') }}
                  </span>
                </div>
                <div class="radio-coverwrap">
                  <!-- 同心波纹：以唱片井为圆心荡开的专辑色细环，被面板裁切收住，播出时最外圈极慢呼吸扩散。 -->
                  <div
                    class="radio-ripples"
                    aria-hidden="true"
                  >
                    <i /><i /><i /><i
                      :class="{ 'ripple-live': playing && view.animate }"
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
                        'disc-paused': !playing,
                      }"
                      :src="track.cover"
                      alt=""
                    />
                  </div>
                </div>
                <div class="rseed-txt radio-stage-txt">
                  <b>{{ t('radio.stationTitle', { title: track.title }) }}</b>
                  <span>{{ track.artist }} · {{ track.album }}</span>
                </div>
                <BaseButton
                  class="banner-play radio-toggle inline-flex min-h-[46px] w-full items-center justify-center gap-[8px] rounded-full border-none px-[30px] py-[12px] text-[14px] font-extrabold"
                  data-radio-toggle
                  :disabled="!track"
                  :aria-pressed="radioOn"
                  @click="controller()?.toggleRadio()"
                  >{{ t(radioOn ? 'radio.stop' : 'radio.start') }}</BaseButton
                >
                <Transition
                  name="radio-status"
                  mode="out-in"
                  :css="view.animate"
                >
                  <span
                    :key="statusText"
                    class="radio-status"
                    data-radio-status
                    >{{ statusText }}</span
                  >
                </Transition>
              </section>
            </Transition>
          </aside>
          <!-- 右栏：上半是带序号的节目单队列，下半是电台构成统计与种子来源。 -->
          <div
            v-if="!needsSeed"
            class="radio-main"
          >
            <div
              class="radio-list"
              data-radio-list
              role="region"
              :aria-label="t('radio.upcoming')"
            >
              <TrackTableHeader v-if="upcoming.length" />
              <!-- 节目表格：共用曲库行，保留推荐来源和按真实队列位置拖拽。 -->
              <TrackRow
                v-for="(index, position) in upcoming"
                :key="index"
                class="radio-row"
                :class="{
                  dragging: drag.from === segStart + position,
                  'drop-before':
                    drag.over === segStart + position && !drag.after,
                  'drop-after': drag.over === segStart + position && drag.after,
                }"
                :track="tracks[index]!"
                :number="position + 1"
                :active="index === state.idx"
                draggable="true"
                @play="controller()?.selectTrack(index, true)"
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
                  :aria-label="t('radio.loadingUpcoming')"
                  role="status"
                >
                  <span
                    class="size-5 rounded-full border-2 border-white/20 border-t-white/80"
                    :class="{ 'animate-spin': view.animate }"
                    aria-hidden="true"
                  />
                </div>
                <EmptyState
                  v-else-if="!upcoming.length"
                  class="radio-list-empty"
                  icon="playlist"
                  :label="listEmptyLabel"
                />
              </Transition>
            </div>
            <!-- 关于这个电台：三种来源的实时计数与种子来源说明，只在有种子时出现。 -->
            <section
              v-if="track && !privateFmPlaying"
              class="radio-about"
            >
              <div class="radio-secttl">{{ t('radio.about') }}</div>
              <div class="radio-stats">
                <div
                  class="radio-stat"
                  data-radio-stat="album"
                >
                  <b>{{ tagStats.album }}</b><span>{{
                    t('radio.tags.album')
                  }}</span>
                </div>
                <div
                  class="radio-stat"
                  data-radio-stat="artist"
                >
                  <b>{{ tagStats.artist }}</b><span>{{
                    t('radio.tags.artist')
                  }}</span>
                </div>
                <div
                  class="radio-stat"
                  data-radio-stat="similar"
                >
                  <b>{{ tagStats.similar }}</b><span>{{
                    t('radio.tags.similar')
                  }}</span>
                </div>
              </div>
              <!-- 种子来源：种子封面缩略打头，来源一眼可辨，文案随后。 -->
              <div class="radio-seednote">
                <img
                  class="radio-seedthumb"
                  :src="track.cover"
                  alt=""
                  aria-hidden="true"
                />
                <span>{{ seedNote }}</span>
              </div>
            </section>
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
.radio-head-note {
  display: inline-flex;
  min-width: 0;
  max-width: 100%;
  align-items: center;
  gap: 7px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.04em;
  white-space: nowrap;
}
/* 播出指示点：取专辑色，播出且动效允许时缓慢呼吸；未开启时这里改显种子歌名小字。 */
.radio-live-dot {
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: 50%;
  background: rgb(var(--radio-accent, 255, 255, 255));
  box-shadow: 0 0 0 3px rgba(var(--radio-accent, 255, 255, 255), 0.18);
}
@media (prefers-reduced-motion: no-preference) {
  .radio-live-dot.dot-live {
    animation: radio-dot-pulse 1.6s ease-in-out infinite;
  }
}
@keyframes radio-dot-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.4;
  }
}
.radio-head-seed {
  font-weight: 600;
  opacity: 0.6;
}

/* 版块标题与首页同规格：15px 特粗、字距 -0.01em（对齐 .feat-head h5）。 */
.radio-secttl {
  margin: 0 2px 12px;
  font-size: 15px;
  font-weight: 800;
  letter-spacing: -0.01em;
}

/* 分栏：左栏身份面板固定宽，右栏节目单与信息弹性占满剩余宽度。 */
.radio-grid {
  display: flex;
  align-items: flex-start;
  gap: 28px;
  margin-top: 20px;
}

/* 尚未开始时居中显示选歌引导，宽高随内容区调整。 */
.radio-grid-idle {
  justify-content: center;
  margin-top: clamp(1.5rem, 8vh, 4rem);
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
.glass-win .radio-side {
  background: rgba(255, 255, 255, 0.045);
  border: 1px solid rgba(255, 255, 255, 0.09);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.32);
}
/* 液态配方与首页 tile 对齐：155deg 渐变、26% 边、24% 顶部内高光。 */
.liquid-win .radio-side {
  background: linear-gradient(
    155deg,
    rgba(255, 255, 255, 0.13),
    rgba(255, 255, 255, 0.045)
  );
  border: 1px solid rgba(255, 255, 255, 0.26);
  box-shadow:
    inset 0 1px 0 rgba(255, 255, 255, 0.24),
    0 18px 44px rgba(0, 0, 0, 0.32);
}

/* 面板氛围：只取种子封面主色，以唱片井圆心（面板内 y≈200px）晕开一层柔和径向光，面板边缘保持干净。 */
.radio-sidewash {
  position: absolute;
  inset: 0;
  background: radial-gradient(
    circle 360px at 50% 200px,
    rgba(var(--radio-accent, 255, 255, 255), 0.15),
    rgba(var(--radio-accent, 255, 255, 255), 0.05) 48%,
    transparent 72%
  );
  pointer-events: none;
}
/* 空态让柔光淡入页面，液态玻璃多留一点冷色底光。 */
.radio-grid-idle .radio-side {
  background: transparent;
  border-color: transparent;
  box-shadow: none;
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
  width: 264px;
  height: 264px;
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
  width: 232px;
  height: 232px;
  border-radius: 50%;
  object-fit: cover;
  box-shadow:
    0 0 0 1px rgba(255, 255, 255, 0.12),
    0 10px 26px rgba(0, 0, 0, 0.5);
}
.radio-cover-glow {
  position: absolute;
  inset: 0;
  width: 264px;
  height: 264px;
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
  display: block;
  overflow: hidden;
  font-size: 22px;
  font-weight: 800;
  letter-spacing: -0.01em;
  text-overflow: ellipsis;
  white-space: nowrap;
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
.radio-toggle {
  margin-top: 18px;
}
/* 开关胶囊反馈：悬停提亮、按下轻缩，120–180ms，只动 filter/transform。 */
@media (prefers-reduced-motion: no-preference) {
  .radio-toggle {
    transition:
      filter 150ms ease,
      transform 150ms ease;
  }
}
.radio-toggle:hover:not(:disabled) {
  filter: brightness(1.07);
}
.radio-toggle:active:not(:disabled) {
  transform: scale(0.98);
}
/* 状态文案与右栏小字同规格：12px、行高 1.6。 */
.radio-status {
  display: block;
  max-width: 100%;
  margin-top: 12px;
  font-size: 12px;
  line-height: 1.6;
  text-align: center;
  opacity: 0.55;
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

/* ON AIR 指示：三柱律动，仅在播出中且动效允许时跳动。 */
.onair {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 9px;
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.08);
  font-size: 10px;
  font-weight: 800;
  letter-spacing: 0.06em;
  white-space: nowrap;
}
/* ON AIR 贴纸徽章：播出时换成波普黄平涂、深色字与贴纸白边，.pop-sticker 提供投影，这里把倾斜收至 -4°；律动柱走 currentColor 自动转深色。 */
.onair.onair-pop {
  --pop-sticker-angle: -4deg;
  background: var(--pop-yellow);
  border: 2px solid #fff;
  color: var(--pop-ink);
}
.onair-bars {
  display: inline-flex;
  align-items: flex-end;
  gap: 2.5px;
  height: 11px;
}
.onair-bars i {
  width: 3px;
  height: 40%;
  border-radius: 2px;
  background: currentColor;
}
.onair-bars i:nth-child(2) {
  height: 85%;
  animation-delay: 0.25s;
}
.onair-bars i:nth-child(3) {
  height: 60%;
  animation-delay: 0.5s;
}
@media (prefers-reduced-motion: no-preference) {
  .onair-live .onair-bars i {
    animation: radio-eq 0.9s ease-in-out infinite alternate;
  }
}
.onair-static .onair-bars i {
  animation: none;
}
@keyframes radio-eq {
  from {
    height: 25%;
  }
  to {
    height: 100%;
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
  .radio-ghost,
  .radio-empty .smart-play {
    transition:
      filter 150ms ease,
      transform 150ms ease;
  }
}
.radio-ghost:hover,
.radio-empty .smart-play:hover {
  filter: brightness(1.14);
}
.radio-ghost:active,
.radio-empty .smart-play:active {
  transform: scale(0.98);
}

/* 右栏：节目单与电台信息上下排布，弹性占满左栏之外的宽度。 */
.radio-main {
  flex: 1;
  min-width: 0;
}

.radio-list :deep(.table-head) {
  padding-block-start: 0;
}

/* 右栏空态：图标块拉高到与左栏空面板相当，图标落在右栏竖向中线附近，不贴顶。 */
.radio-list-empty {
  min-height: 326px;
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

/* 关于这个电台：与节目单之间一条发丝线分隔，三枚统计 tile 与首页 tile 同圆角同配方，数字与标签成组。 */
.radio-about {
  margin-top: 30px;
  padding-top: 22px;
  border-top: 1px solid rgba(255, 255, 255, 0.07);
}
.radio-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}
.radio-stat {
  padding: 16px 18px 14px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.045);
}
/* 液态 tile 配方与首页对齐：155deg 渐变、26% 边、24% 顶部内高光。 */
.liquid-win .radio-stat {
  border-color: rgba(255, 255, 255, 0.26);
  background: linear-gradient(
    155deg,
    rgba(255, 255, 255, 0.13),
    rgba(255, 255, 255, 0.045)
  );
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.24);
}
/* 统计数字大号等宽，与标签上下成组，三枚 tile 等高对齐。 */
.radio-stat b {
  display: block;
  font-size: 26px;
  font-weight: 800;
  line-height: 1.15;
  font-variant-numeric: tabular-nums;
}
.radio-stat span {
  display: block;
  margin-top: 4px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.05em;
  opacity: 0.55;
}
/* 统计数字按来源染波普色：同专辑蓝、同歌手粉、相似推荐紫；标签仍走上面的灰。 */
.radio-stat[data-radio-stat='album'] b {
  color: var(--pop-blue);
}
.radio-stat[data-radio-stat='artist'] b {
  color: var(--pop-pink);
}
.radio-stat[data-radio-stat='similar'] b {
  color: var(--pop-violet);
}
/* 种子来源：18px 圆角封面缩略打头，文案随后，来源一眼可辨。 */
.radio-seednote {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 14px 2px 0;
  font-size: 12px;
  line-height: 1.65;
}
.radio-seedthumb {
  flex: none;
  width: 18px;
  height: 18px;
  margin-top: 1px;
  border-radius: 5px;
  object-fit: cover;
}
.radio-seednote span {
  opacity: 0.55;
}

/* 按电台实际可用宽度切到单列，给表头、封面与歌名保留足够空间。 */
@container radio-layout (max-width: 760px) {
  .radio-grid {
    flex-direction: column;
    gap: 22px;
  }
  .radio-side {
    position: static;
    width: 100%;
  }
  .radio-main {
    width: 100%;
  }
}
@media (max-width: 700px) {
  /* 窄窗唱片井缩小，面板 wash 圆心同步移到小井中心。 */
  .radio-sidewash {
    background: radial-gradient(
      circle 280px at 50% 168px,
      rgba(var(--radio-accent, 255, 255, 255), 0.15),
      rgba(var(--radio-accent, 255, 255, 255), 0.05) 48%,
      transparent 72%
    );
  }
  .radio-coverwrap,
  .radio-cover-glow {
    width: 200px;
    height: 200px;
  }
  .radio-cover {
    width: 176px;
    height: 176px;
  }
  .radio-ripples i:nth-child(1) {
    width: 254px;
    height: 254px;
  }
  .radio-ripples i:nth-child(2) {
    width: 352px;
    height: 352px;
  }
  .radio-ripples i:nth-child(3) {
    width: 450px;
    height: 450px;
  }
  .radio-ripples i:nth-child(4) {
    width: 548px;
    height: 548px;
  }
  .radio-stage-txt b {
    font-size: 20px;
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
