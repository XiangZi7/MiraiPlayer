<script setup lang="ts">
import { computed, reactive, useTemplateRef, watch } from 'vue'
import { useElementVisibility, usePreferredReducedMotion } from '@vueuse/core'
import { Icon } from '@iconify/vue/offline'
import moon from '@iconify-icons/lucide/moon'
import book from '@iconify-icons/lucide/book-open'
import waves from '@iconify-icons/lucide/waves'
import dumbbell from '@iconify-icons/lucide/dumbbell'
import cloudMoon from '@iconify-icons/lucide/cloud-moon'
import type { CatalogTrack, MusicPlatform } from '@/api'
import { uiIcons } from '@/components/ui/icon-data'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  playlistSearchPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { defaultCover, toSourceTrack } from '@/services/player/catalog'
import {
  mixSceneTracks,
  readSceneTracks,
  scenes,
} from '@/pages/index/scene-radio'
import PreviewTracks from '@/pages/index/components/preview-tracks.vue'

const props = defineProps<{
  platform?: MusicPlatform
  day: string
  visible: boolean
  preview: CatalogTrack[]
  currentKey: string
}>()
const emit = defineEmits<{ play: [songs: CatalogTrack[], position: number] }>()
const { state, tracks, controller } = usePlayer()
useCatalogCapabilities('playlistSearch')
// 海报拼图分界并非精确等距，各行向内留出几像素以免缩放时露出相邻画面。
const sceneArt = [
  { icon: moon, position: '0%' },
  { icon: book, position: '25.65%' },
  { icon: waves, position: '50%' },
  { icon: dumbbell, position: '74.7%' },
  { icon: cloudMoon, position: '99.3%' },
]
const reduced = usePreferredReducedMotion()
const motion = computed(
  () => state.settings.motion && reduced.value !== 'reduce'
)
const radio = useTemplateRef<HTMLElement>('radio')
const nearby = useElementVisibility(radio, {
  rootMargin: '160px 0px',
})
const view = reactive({
  // 当前选择的场景及其对应的插画位置。
  index: 0,
  // 手动重试次数，切换场景时不复用错误。
  retry: 0,
  // 每个场景只保留当前来源当天的真实候选和浏览位置。
  batches: new Map<number, { songs: CatalogTrack[]; start: number }>(),
  // 仅在当前场景的请求失败时显示重试。
  failed: false,
})
const scene = computed(() => scenes[view.index]!)
const batch = computed(() => view.batches.get(view.index))
const songs = computed(() => {
  const current = batch.value
  return current ? current.songs.slice(current.start, current.start + 4) : []
})
const picks = computed(() =>
  songs.value.map(track => ({ song: toSourceTrack(track) }))
)
const recent = computed(() =>
  state.recent.filter(index => tracks[index]?.catalog).slice(0, 4)
)
const status = computed(() => {
  if (view.failed) return 'failed'
  if (props.visible && !props.platform) return 'offline'
  if (!batch.value) return 'loading'
  return songs.value.length ? 'ready' : 'empty'
})

// 切换平台或日期后释放旧候选，离开首页和快速切换场景时取消尚未完成的请求。
watch(
  [
    () => props.day,
    () => props.platform,
    () => props.visible && nearby.value && !state.stage,
    () => view.index,
    () => view.retry,
  ],
  async ([day, platform, active, index, retry], previous, onCleanup) => {
    const sourceChanged = day !== previous[0] || platform !== previous[1]
    if (sourceChanged) view.batches.clear()
    // 滚出视口或从其他页面返回时保留错误态，不反复请求故障中的服务。
    if (sourceChanged || index !== previous[3] || retry !== previous[4])
      view.failed = false
    if (!active || !platform || view.failed || view.batches.has(index)) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const lists = await readSceneTracks(
        platform,
        scenes[index]!,
        day,
        playlistSearchPlatforms.value?.includes(platform) ?? true,
        request.signal
      )
      if (request.signal.aborted) return
      const history = state.recent.slice(0, 40).flatMap(i => {
        const track = tracks[i]
        return track?.catalog
          ? [{ title: track.title, artists: track.artists ?? [track.artist] }]
          : []
      })
      view.batches.set(index, {
        songs: mixSceneTracks(lists, props.preview, history),
        start: 0,
      })
    } catch {
      if (!request.signal.aborted) view.failed = true
    }
  },
  { immediate: true }
)

// 只切换展示的四首歌，不抢占正在播放的队列。末页不足四首按实际数量展示。
function changeBatch(): void {
  const current = batch.value
  if (current && current.songs.length > 4) {
    current.start =
      current.start + 4 < current.songs.length ? current.start + 4 : 0
  }
}

// 失败或没有匹配歌曲时允许重新读取当前场景。
function retryScene(): void {
  view.batches.delete(view.index)
  view.retry++
}

// 键盘切换时先把焦点交给新标签，曲目加载和面板过渡不阻塞焦点。
function moveTab(event: KeyboardEvent): void {
  const last = scenes.length - 1
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? last
        : event.key === 'ArrowRight'
          ? (view.index + 1) % scenes.length
          : event.key === 'ArrowLeft'
            ? (view.index + last) % scenes.length
            : undefined
  if (next === undefined) return
  event.preventDefault()
  view.index = next
  radio.value
    ?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    [next]?.focus({ preventScroll: true })
}
</script>
<template>
  <!-- 场景入口和换批操作固定在面板外，列表加载时仍可随时换台。 -->
  <section
    ref="radio"
    class="scene-radio"
    aria-labelledby="scene-title"
    :class="{ 'preview-motion': motion }"
  >
    <div class="scene-head flex items-center">
      <h5 id="scene-title">场景电台</h5>
      <div
        role="tablist"
        aria-label="听歌场景"
        class="scene-tabs flex items-center"
        @keydown="moveTab"
      >
        <BaseButton
          v-for="(item, index) in scenes"
          :key="item.name"
          :id="'scene-tab-' + index"
          role="tab"
          aria-controls="scene-panel"
          :aria-selected="index === view.index"
          :tabindex="index === view.index ? 0 : -1"
          @click="view.index = index"
        >
          <Icon
            v-if="view.index === index"
            :icon="sceneArt[index]!.icon"
            class="size-3.5"
            aria-hidden="true"
          />{{ item.name }}
        </BaseButton>
      </div>
      <BaseButton
        class="scene-refresh ml-auto flex items-center gap-1.5 rounded-full px-2 hover:bg-white/10 disabled:opacity-45"
        icon="refresh-cw"
        :disabled="!batch || batch.songs.length <= 4"
        @click="changeBatch"
        >换一批</BaseButton
      >
    </div>
    <!-- 同一块玻璃面板上分开切换插画与曲目，换批不重绘左侧海报。 -->
    <div
      id="scene-panel"
      role="tabpanel"
      :aria-labelledby="'scene-tab-' + view.index"
      class="scene-body"
    >
      <Transition
        name="radio-fade"
        :css="motion"
      >
        <div
          v-if="nearby || batch"
          :key="scene.name"
          aria-hidden="true"
          class="scene-art"
          :style="{ '--strip': sceneArt[view.index]!.position }"
        ></div>
      </Transition>
      <div class="scene-copy relative">
        <Transition
          name="radio-fade"
          :css="motion"
          mode="out-in"
        >
          <h6 :key="scene.name">{{ scene.title }}</h6>
        </Transition>
        <BaseButton
          class="scene-play inline-flex items-center gap-1.5 rounded-full bg-white font-bold text-black"
          icon="play"
          :disabled="!songs.length"
          @click="emit('play', songs, 0)"
          >播放全部</BaseButton
        >
      </div>
      <div
        class="scene-right relative min-w-0"
        :aria-busy="status === 'loading'"
        aria-live="polite"
      >
        <Transition
          name="radio-fade"
          mode="out-in"
          :css="motion"
        >
          <div
            v-if="status === 'ready'"
            class="scene-tracks"
            :key="scene.name + '-' + batch?.start"
          >
            <PreviewTracks
              :picks="picks"
              :current-key="currentKey"
              @play="emit('play', songs, $event)"
            />
          </div>
          <div
            v-else
            :key="status"
            class="scene-status flex items-center justify-center gap-2 text-white/75"
            role="status"
          >
            <template v-if="status === 'loading'"
              ><Icon
                :icon="uiIcons['loader-circle']"
                :class="{ 'animate-spin': motion }"
                aria-hidden="true"
              />正在加载推荐…</template
            >
            <span v-else-if="status === 'offline'">暂无可用的在线曲库</span>
            <template v-else>
              <span>{{
                status === 'failed' ? '推荐暂时加载失败' : '暂时没有匹配的歌曲'
              }}</span>
              <BaseButton
                class="rounded-full bg-white/10 px-3 py-1.5 hover:bg-white/20"
                @click="retryScene"
                >重试</BaseButton
              >
            </template>
          </div>
        </Transition>
      </div>
    </div>
  </section>
  <!-- 最近播放保留原队列顺序与查看全部入口。 -->
  <section
    v-if="recent.length"
    aria-labelledby="recent-picks-title"
    class="recent-picks"
  >
    <div class="feat-head mb-3 flex items-center justify-between">
      <h5 id="recent-picks-title">最近播放</h5>
      <BaseButton
        class="rounded-md px-2 py-1 text-xs text-white/75 hover:bg-white/10"
        @click="controller()?.navigate('recent')"
        >查看全部 ›</BaseButton
      >
    </div>
    <div class="recent-grid">
      <BaseButton
        v-for="index in recent"
        :key="index"
        class="shelf-track"
        @click="controller()?.playTracks(recent, index)"
      >
        <CoverThumbnail
          :src="tracks[index]!.cover || defaultCover"
          :size="128"
          alt=""
          loading="lazy"
        />
        <span class="min-w-0"
          ><b>{{ tracks[index]!.title }}</b
          ><small>{{ tracks[index]!.artist }}</small></span
        >
      </BaseButton>
    </div>
  </section>
</template>

<style scoped>
.scene-radio,
.recent-picks {
  margin-top: clamp(20px, 2cqw, 30px);
}
h5 {
  margin: 0;
  color: white;
  font-size: var(--section-title);
  font-weight: 750;
  line-height: 1.4;
  white-space: nowrap;
}
.scene-head {
  gap: clamp(12px, 2.4cqw, 34px);
  margin: 0 0 13px;
  font-size: var(--item-title);
}
.scene-tabs {
  gap: 4px;
}
.scene-tabs button,
.scene-refresh {
  height: 32px;
  white-space: nowrap;
  color: #ffffffe0;
  font-weight: 550;
}
.scene-tabs button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: clamp(60px, 6.6cqw, 88px);
  border-radius: 999px;
}
.scene-tabs button[aria-selected='false']:hover {
  background: #ffffff18;
}
.scene-tabs button[aria-selected='true'] {
  background: #fff1bd;
  color: #1d1125;
  font-weight: 750;
  box-shadow: 2px 2px #100b20;
}
.scene-body {
  position: relative;
  isolation: isolate;
  display: grid;
  grid-template-columns: minmax(0, 1.57fr) minmax(0, 1fr);
  overflow: hidden;
  border-radius: 17px;
  background: linear-gradient(112deg, #080e2a 20%, #111223d9);
  box-shadow: inset 0 0 0 1px #ffffff20;
}
.liquid-win .scene-body {
  background:
    linear-gradient(130deg, #101729f2 26%, #10132690),
    linear-gradient(160deg, #ffffff38, transparent);
  box-shadow:
    inset 0 1px 0 #ffffff66,
    inset 0 0 0 1px #ffffff3b;
}
.scene-art {
  position: absolute;
  inset: 0 auto 0 0;
  width: 64%;
  background:
    linear-gradient(90deg, #050a2890 0%, #050a2850 26%, transparent 56%),
    url('/images/radio-scenes.jpg') 50% var(--strip) / 100% 520% no-repeat;
  mask-image: linear-gradient(to right, #000 77%, transparent 96%);
  pointer-events: none;
}
.scene-copy {
  display: grid;
  --scene-size: clamp(27px, 3.65cqw, 54px);
  grid-template-rows: calc(var(--scene-size) * 1.2) auto;
  justify-content: start;
  align-content: center;
  gap: clamp(26px, 3cqw, 42px);
  padding-inline: clamp(18px, 3.4cqw, 54px);
}
.scene-copy h6 {
  grid-row: 1;
  margin: 0;
  position: relative;
  color: #fffdf5;
  font-weight: 850;
  font-size: var(--scene-size);
  line-height: 1.2;
  transform: skew(-9deg) rotate(-3deg);
  text-shadow:
    2px 3px #080419,
    4px 5px #ed1f76;
}
.scene-copy h6::after {
  content: '';
  position: absolute;
  top: 114%;
  left: 2%;
  width: 73%;
  height: 23%;
  background: #ffdd37;
  clip-path: polygon(0 30%, 65% 0, 54% 48%, 100% 10%, 42% 96%, 47% 44%, 0 76%);
}
.scene-play {
  grid-row: 2;
  justify-self: start;
  padding: 0 16px;
  min-height: 35px;
  font-size: var(--item-title);
  box-shadow: 3px 3px 0 #07061a;
}
.scene-play :deep(svg path) {
  fill: currentColor;
}
.scene-play:disabled {
  opacity: 0.64;
}
.scene-play:hover:enabled {
  background: #ffdf42;
}
.scene-right {
  --cover: clamp(40px, 4cqw, 56px);
  display: grid;
  grid-template-rows: minmax(calc(max(44px, var(--cover)) * 4 + 24px), auto);
  padding: clamp(10px, 1.1cqw, 15px) clamp(15px, 2.2cqw, 38px)
    clamp(10px, 1.1cqw, 15px) 8px;
}
.scene-tracks {
  display: grid;
  align-content: center;
  gap: 8px;
}
.scene-status {
  font-size: var(--item-title);
}
.recent-grid {
  display: grid;
  gap: 12px;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
.shelf-track {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 12px;
  padding: 5px;
  border-radius: 12px;
  text-align: left;
}
.shelf-track img {
  width: clamp(44px, 5.4cqw, 68px);
  aspect-ratio: 1;
  border-radius: 10px;
  object-fit: cover;
  flex: none;
}
.shelf-track b,
.shelf-track small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: var(--item-title);
}
.shelf-track small {
  margin-top: 3px;
  color: #ffffffb8;
  font-size: var(--item-meta);
}
.shelf-track:hover {
  background: #ffffff13;
}
button:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.radio-fade-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .preview-motion button {
    transition:
      color 150ms ease,
      background-color 150ms ease,
      opacity 150ms ease;
  }
  .radio-fade-enter-active,
  .radio-fade-leave-active {
    transition: opacity 170ms ease;
  }
  .radio-fade-enter-from,
  .radio-fade-leave-to {
    opacity: 0;
  }
}
@container (max-width:799px) {
  .recent-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .scene-body {
    grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr);
  }
  .scene-art {
    width: 57%;
  }
}
@container (max-width:649px) {
  .scene-head {
    flex-wrap: wrap;
    row-gap: 8px;
  }
  .scene-tabs {
    order: 3;
    width: 100%;
    justify-content: space-between;
    gap: 2px;
  }
  .scene-tabs button {
    width: auto;
    flex: 1;
    font-size: 12px;
    gap: 3px;
  }
  .scene-tabs button[aria-selected='true'] {
    flex: 1.35;
  }
  .scene-body {
    display: block;
  }
  .scene-art,
  .scene-copy {
    width: 100%;
    height: clamp(142px, 32cqw, 206px);
  }
  .scene-art {
    mask-image: linear-gradient(to bottom, #000 87%, transparent);
  }
  .scene-right {
    padding: 10px 16px 16px;
  }
  .scene-copy {
    gap: 24px;
  }
  .scene-play {
    padding-inline: 12px;
    min-height: 32px;
  }
}
@container (max-width:400px) {
  .recent-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
  .scene-copy {
    --scene-size: 23px;
  }
}
</style>
