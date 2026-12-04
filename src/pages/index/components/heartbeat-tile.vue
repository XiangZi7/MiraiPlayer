<script setup lang="ts">
import { computed, onDeactivated, onUnmounted, reactive, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import { getCatalogTrack, getSimilarTracks, type CatalogTrack } from '@/api'
import { getNeteaseAccountMode } from '@/api/netease-home'
import {
  accountRecommendationModes,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { catalogKey } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { notify } from '@/services/notification'

const props = defineProps<{
  // 无红心种子时回退使用的今日推荐曲目。
  seeds: CatalogTrack[]
}>()
const { state, tracks, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
useCatalogCapabilities('accountRecommendations')
const official = computed(
  () =>
    !!playbackAccount.value &&
    accountRecommendationModes.value.includes('heartbeat')
)
let pending: AbortController | undefined
const view = reactive({
  // 正在拉取种子详情与相似歌曲，期间禁用重复开启。
  building: false,
  // 最近一次成功生成的心动队列长度，生成后在副文案展示。
  generated: 0,
})
// 红心曲目里带网易云目录信息的数量，决定种子来源文案。
const likedCatalog = computed(() =>
  tracks.filter(
    (track, index) =>
      state.liked[index] && track.catalog?.platform === 'netease'
  )
)
// 种子封面组：优先红心曲目封面，不足时用今日推荐封面补齐，只取前三张叠放展示。
const seedCovers = computed(() => {
  const liked = likedCatalog.value.map(track => track.cover).filter(Boolean)
  const daily = props.seeds
    .map(track => track.coverUrl)
    .filter(Boolean) as string[]
  return [...liked, ...daily].slice(0, 3)
})
// 种子说明：展示第一颗种子的歌名，让用户点之前就知道从哪首歌出发。
const seedNote = computed(() => {
  if (official.value) return '种子 · 网易云账号红心歌单'
  const first = likedCatalog.value[0]?.title ?? props.seeds[0]?.title
  return first ? `种子 · 《${first}》等` : '种子 · 今日推荐'
})
const subtitle = computed(() => {
  if (official.value) {
    if (view.building) return '正在读取网易云心动推荐…'
    return view.generated
      ? `网易云心动队列 · ${view.generated} 首`
      : '网易云账号推荐 · 以红心歌单为种子'
  }
  if (view.building) return '正在按你的红心现算心动队列…'
  if (view.generated)
    return `心动队列已生成 · ${view.generated} 首，喜欢与相似交替续播`
  return likedCatalog.value.length
    ? `以你的 ${likedCatalog.value.length} 首红心为种子 · 喜欢与相似交替续播`
    : '从今日推荐出发 · 喜欢与相似交替续播'
})

// 组装心动种子：优先红心曲目的完整目录信息，不足时回退今日推荐。
async function collectSeeds(signal: AbortSignal): Promise<CatalogTrack[]> {
  const seeds: CatalogTrack[] = []
  for (const track of likedCatalog.value.slice(0, 3)) {
    try {
      seeds.push(await getCatalogTrack('netease', track.catalog!.id, signal))
    } catch {
      /* 单个种子失败不阻断其余种子 */
    }
  }
  if (seeds.length) return seeds
  return props.seeds.filter(track => track.platform === 'netease').slice(0, 3)
}

// 离开卡片或切换账号后取消推荐，防止已有曲目被旧请求替换。
function cancelHeartbeat(): void {
  pending?.abort()
  pending = undefined
  view.building = false
  view.generated = 0
}
watch([playbackRevision, official], cancelHeartbeat, { flush: 'sync' })
onDeactivated(cancelHeartbeat)
onUnmounted(cancelHeartbeat)

// 带设备授权时播放平台原序，其他场景按本机红心和相似曲生成队列。
async function startHeartbeat(): Promise<void> {
  if (view.building) return
  view.building = true
  const request = new AbortController()
  pending = request
  const previousQueue = state.queue
  const previousTrack = state.idx
  const useOfficial = official.value
  try {
    if (useOfficial) {
      const songs = await getNeteaseAccountMode('heartbeat', request.signal)
      if (
        request.signal.aborted ||
        previousQueue !== state.queue ||
        previousTrack !== state.idx
      )
        return
      if (!songs.length) {
        notify('网易云暂无心动曲目，可以先收藏喜欢的歌曲')
        return
      }
      const indices = registerCatalogTracks(songs)
      if (indices[0] === undefined) throw new Error('没有可用的心动曲目')
      controller()?.playTracks(indices, indices[0])
      view.generated = indices.length
      return
    }
    const seeds = await collectSeeds(request.signal)
    request.signal.throwIfAborted()
    if (!seeds.length) throw new Error('暂无可用种子')
    const queue: CatalogTrack[] = []
    const seen = new Set<string>()
    // 一首种子接三首相似，去重后保留交替顺序。
    function push(track: CatalogTrack): void {
      const key = catalogKey(track)
      if (seen.has(key)) return
      seen.add(key)
      queue.push(track)
    }
    for (const seed of seeds) {
      push(seed)
      try {
        const similar = await getSimilarTracks(seed.id, request.signal)
        similar.slice(0, 3).forEach(push)
      } catch {
        /* 相似拉取失败时只保留种子本身 */
      }
      request.signal.throwIfAborted()
    }
    if (previousQueue !== state.queue || previousTrack !== state.idx) return
    if (queue.length < 2) throw new Error('相似歌曲暂不可用')
    const indices = registerCatalogTracks(queue)
    controller()?.playTracks(indices, indices[0]!)
    view.generated = queue.length
    notify(`心动模式已开启 · ${queue.length} 首`)
  } catch {
    if (!request.signal.aborted)
      notify(
        useOfficial
          ? '网易云心动推荐暂不可用，请稍后重试'
          : '心动模式暂时开启失败，请稍后重试',
        'error'
      )
  } finally {
    if (pending === request) {
      pending = undefined
      view.building = false
    }
  }
}
</script>

<template>
  <BaseButton
    class="tile heartbeat-tile"
    :class="{ 'hb-anim': state.settings.motion }"
    :disabled="view.building"
    aria-label="开启心动模式"
    @click="startHeartbeat"
  >
    <span class="hb-text">
      <span class="hb-kicker">HEARTBEAT · 智能续播</span>
      <b>心动模式</b>
      <span class="hb-sub">{{ subtitle }}</span>
      <span class="hb-seed-note">{{ seedNote }}</span>
      <!-- 行动钮做成白色胶囊落在文字流里，不再孤立地飘在最右。 -->
      <span
        class="hb-action"
        aria-hidden="true"
      >
        <svg
          v-if="!view.building"
          width="13"
          height="13"
          viewBox="0 0 24 24"
          fill="currentColor"
        >
          <path d="M8 5.5v13l11-6.5z" />
        </svg>
        <span
          v-else
          class="hb-spin"
        ></span>
        {{
          view.building ? '生成中' : view.generated ? '再来一轮' : '开启心动'
        }}
      </span>
    </span>
    <!-- 封面扇：三张种子封面在右侧扇形展开，是这张卡的主视觉。 -->
    <span
      class="hb-fan"
      aria-hidden="true"
    >
      <img
        v-for="(cover, at) in seedCovers"
        :key="at"
        :src="cover"
        alt=""
        loading="lazy"
        :class="'fan-' + at"
      />
      <span class="hb-fan-heart">
        <svg
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path
            d="M12 20.7C6.4 16.9 3 13.6 3 9.9 3 7.2 5 5 7.6 5c1.7 0 3.4.9 4.4 2.4C13 5.9 14.7 5 16.4 5 19 5 21 7.2 21 9.9c0 3.7-3.4 7-9 10.8z"
          />
        </svg>
      </span>
    </span>
    <!-- 心电线：贴 tile 底边的心跳波形，静止时是装饰线，动效开启时缓慢描画。 -->
    <svg
      class="hb-ecg"
      viewBox="0 0 600 28"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d="M0 15 H120 l10-9 12 18 9-13 6 4 H300 l10-9 12 18 9-13 6 4 H480 l10-9 12 18 9-13 6 4 H600"
        fill="none"
        stroke="currentColor"
        stroke-width="1.6"
        stroke-linejoin="round"
        stroke-linecap="round"
      />
    </svg>
  </BaseButton>
</template>

<style scoped>
/* 心动 tile：背景沿用项目 tile 的暗玻璃（父级 .tile 统一提供），粉色只作点缀。 */
.tile.heartbeat-tile {
  position: relative;
  display: flex;
  align-items: stretch;
  width: 100%;
  min-height: 150px;
  padding: 20px 22px;
  overflow: hidden;
  color: #fff;
  text-align: start;
  cursor: pointer;
}
.heartbeat-tile:hover,
.heartbeat-tile:focus-visible {
  background: rgb(255 255 255 / 7.5%);
}
.heartbeat-tile:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.heartbeat-tile:disabled {
  cursor: wait;
}
.hb-text {
  position: relative;
  z-index: 2;
  min-width: 0;
  max-width: 62%;
  display: grid;
  grid-template-rows: auto auto auto 1fr auto;
  gap: 2px;
  align-items: start;
  justify-items: start;
}
.hb-kicker {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: #ef5d87;
}
.hb-text b {
  font-size: 24px;
  font-weight: 800;
  line-height: 1.22;
}
.hb-sub {
  font-size: 12.5px;
  line-height: 1.45;
  color: rgb(255 255 255 / 62%);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
.hb-seed-note {
  font-size: 12px;
  color: rgb(255 255 255 / 55%);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 100%;
}
/* 行动胶囊：波普粉平涂作点缀，与封面扇的心形徽章呼应。 */
.hb-action {
  display: inline-flex;
  align-items: center;
  min-height: 34px;
  gap: 7px;
  margin-top: 11px;
  padding-inline: 14px;
  border-radius: 999px;
  background: #e83e6b;
  color: #fff;
  font-size: 12.5px;
  font-weight: 700;
  box-shadow: 0 4px 14px rgb(232 62 107 / 28%);
}
.hb-spin {
  width: 13px;
  height: 13px;
  border: 2px solid rgb(255 255 255 / 35%);
  border-top-color: #fff;
  border-radius: 50%;
  animation: hb-rotate 0.7s linear infinite;
}
/* 封面扇：三张封面以扇形错角叠在右侧，中间一张在最上层。 */
.hb-fan {
  position: absolute;
  z-index: 2;
  top: 50%;
  right: 26px;
  width: 150px;
  height: 110px;
  transform: translateY(-54%);
  pointer-events: none;
}
.hb-fan img {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 86px;
  height: 86px;
  border-radius: 14px;
  object-fit: cover;
  border: 2px solid rgb(255 255 255 / 65%);
  box-shadow: 0 10px 24px rgb(23 18 31 / 38%);
}
.hb-fan .fan-0 {
  transform: translate(-88%, -50%) rotate(-11deg);
  z-index: 1;
}
.hb-fan .fan-1 {
  transform: translate(-50%, -56%) rotate(0deg);
  z-index: 3;
}
.hb-fan .fan-2 {
  transform: translate(-12%, -50%) rotate(11deg);
  z-index: 2;
}
.hb-fan-heart {
  position: absolute;
  z-index: 4;
  left: 50%;
  bottom: -4px;
  transform: translateX(-50%);
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: #fff;
  color: #e83e6b;
  box-shadow: 0 4px 12px rgb(23 18 31 / 32%);
}
.hb-fan-heart svg {
  width: 16px;
  height: 16px;
}
/* 心电线贴底满宽，白色低透明，只作装饰不挡点击。 */
.hb-ecg {
  position: absolute;
  z-index: 2;
  left: 0;
  right: 0;
  bottom: 5px;
  width: 100%;
  height: 24px;
  color: rgb(232 62 107 / 42%);
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .hb-anim .hb-fan-heart svg {
    animation: hb-beat 1.6s ease-in-out infinite;
    transform-origin: center;
  }
  .hb-anim .hb-ecg path {
    stroke-dasharray: 1400;
    stroke-dashoffset: 1400;
    animation: hb-draw 5.5s linear infinite;
  }
}
@keyframes hb-draw {
  0% {
    stroke-dashoffset: 1400;
  }
  55%,
  100% {
    stroke-dashoffset: 0;
  }
}
@keyframes hb-beat {
  0%,
  100% {
    transform: scale(1);
  }
  12% {
    transform: scale(1.16);
  }
  24% {
    transform: scale(1);
  }
  36% {
    transform: scale(1.1);
  }
  48% {
    transform: scale(1);
  }
}
@keyframes hb-rotate {
  to {
    transform: rotate(360deg);
  }
}
</style>
