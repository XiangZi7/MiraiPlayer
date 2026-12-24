<script setup lang="ts">
import { computed, reactive } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import { getSimilarTracks, type CatalogTrack } from '@/api'
import { catalogKey } from '@/services/player/catalog'
import { notify } from '@/services/notification'

const props = defineProps<{
  // 雷达种子：今日推荐曲目，按口味现算相似歌单。
  seeds: CatalogTrack[]
}>()
const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const view = reactive({
  // 正在扫描生成歌单，期间禁用重复生成。
  building: false,
  // 最近一次生成的曲目数，生成后在副文案展示。
  generated: 0,
})
const subtitle = computed(() => {
  if (view.building) return '雷达扫描中 · 正在按你的口味现算歌单…'
  if (view.generated) return `已生成 ${view.generated} 首 · 点按重新扫描一份`
  return '按今日推荐现算 · 每次都不同'
})

// 生成私人雷达：多颗种子的相似歌曲合并去重，排除种子本身后整队播放。
async function startRadar(): Promise<void> {
  if (view.building) return
  const seeds = props.seeds
    .filter(track => track.platform === 'netease')
    .slice(0, 3)
  if (!seeds.length) {
    notify('雷达暂无可用种子，等今日推荐加载后再试', 'error')
    return
  }
  view.building = true
  const request = new AbortController()
  try {
    const seen = new Set(seeds.map(catalogKey))
    const queue: CatalogTrack[] = []
    for (const seed of seeds) {
      try {
        const similar = await getSimilarTracks(seed.id, request.signal)
        for (const track of similar) {
          const key = catalogKey(track)
          if (seen.has(key)) continue
          seen.add(key)
          queue.push(track)
          if (queue.length >= 24) break
        }
      } catch {
        /* 单颗种子失败不阻断其余种子 */
      }
      if (queue.length >= 24) break
    }
    if (!queue.length) throw new Error('相似歌曲暂不可用')
    const indices = registerCatalogTracks(queue)
    controller()?.playTracks(indices, indices[0]!)
    view.generated = queue.length
    notify(`私人雷达已生成 · ${queue.length} 首`)
  } catch {
    notify('私人雷达暂时生成失败，请稍后重试', 'error')
  } finally {
    view.building = false
  }
}
</script>

<template>
  <BaseButton
    class="tile radar-tile"
    :class="{ 'radar-anim': state.settings.motion }"
    :disabled="view.building"
    aria-label="生成私人雷达歌单"
    @click="startRadar"
  >
    <!-- 雷达盘：放大后贴右缘出血，整张卡像一台正在扫描的雷达屏。 -->
    <span
      class="radar-scope"
      :class="{ scanning: view.building }"
      aria-hidden="true"
    >
      <span class="radar-ring radar-ring-1"></span>
      <span class="radar-ring radar-ring-2"></span>
      <span class="radar-ring radar-ring-3"></span>
      <span class="radar-sweep"></span>
      <i class="radar-blip radar-blip-1"></i>
      <i class="radar-blip radar-blip-2"></i>
      <i class="radar-blip radar-blip-3"></i>
      <i class="radar-blip radar-blip-4"></i>
    </span>
    <span class="radar-text">
      <span class="radar-kicker">RADAR · 私人雷达</span>
      <b>雷达歌单</b>
      <span class="radar-sub">{{ subtitle }}</span>
      <!-- 来源 chips：把雷达的算法来源明示成两枚小签，生成后补一枚数量签。 -->
      <span
        class="radar-chips"
        aria-hidden="true"
      >
        <span class="radar-chip">推荐种子</span>
        <span class="radar-chip">相似扩展</span>
        <span
          v-if="view.generated"
          class="radar-chip radar-chip-on"
          >{{ view.generated }} 首</span
        >
      </span>
      <!-- 行动行落在文字流底部：圆钮加文字，不再孤立飘右。 -->
      <span
        class="radar-action"
        aria-hidden="true"
      >
        <span class="radar-play">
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
            class="radar-spin"
          ></span>
        </span>
        {{
          view.building ? '扫描中…' : view.generated ? '重新扫描' : '开始扫描'
        }}
      </span>
    </span>
  </BaseButton>
</template>

<style scoped>
/* 雷达 tile：左文字流、右雷达盘出血，深色底加薄荷绿扫描，与心动一冷一热。 */
.radar-tile {
  position: relative;
  display: flex;
  align-items: stretch;
  width: 100%;
  min-height: 150px;
  padding: 20px 22px;
  overflow: hidden;
  color: inherit;
  text-align: start;
  cursor: pointer;
}
.radar-tile:hover,
.radar-tile:focus-visible {
  background: rgb(255 255 255 / 7.5%);
}
.radar-tile:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.radar-tile:disabled {
  cursor: wait;
}
/* 雷达盘放大到 190px 贴右缘出血，只露大半个圆。 */
.radar-scope {
  position: absolute;
  top: 50%;
  right: -52px;
  width: 190px;
  height: 190px;
  transform: translateY(-50%);
  border: 1px solid rgb(46 196 182 / 32%);
  border-radius: 50%;
  background: radial-gradient(
    circle,
    rgb(46 196 182 / 10%) 0%,
    rgb(46 196 182 / 2%) 72%
  );
  overflow: hidden;
  pointer-events: none;
}
.radar-ring {
  position: absolute;
  border: 1px solid rgb(46 196 182 / 20%);
  border-radius: 50%;
}
.radar-ring-1 {
  inset: 30px;
}
.radar-ring-2 {
  inset: 60px;
}
.radar-ring-3 {
  inset: 86px;
}
.radar-sweep {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    rgb(46 196 182 / 50%),
    rgb(46 196 182 / 0) 62deg,
    transparent 70deg
  );
  opacity: 0.85;
}
.radar-blip {
  position: absolute;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #2ec4b6;
  box-shadow: 0 0 7px rgb(46 196 182 / 85%);
}
.radar-blip-1 {
  left: 52px;
  top: 40px;
}
.radar-blip-2 {
  left: 96px;
  top: 84px;
}
.radar-blip-3 {
  left: 44px;
  bottom: 48px;
}
.radar-blip-4 {
  left: 118px;
  bottom: 30px;
}
.radar-text {
  position: relative;
  z-index: 2;
  min-width: 0;
  max-width: 68%;
  display: grid;
  grid-template-rows: auto auto auto 1fr auto;
  gap: 2px;
  align-items: start;
  justify-items: start;
}
.radar-kicker {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: rgb(46 196 182 / 85%);
}
.radar-text b {
  font-size: 24px;
  font-weight: 800;
  line-height: 1.22;
  color: #fff;
}
.radar-sub {
  font-size: 12.5px;
  line-height: 1.45;
  color: rgb(255 255 255 / 62%);
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}
/* 来源 chips：细边小签成排，数量签生成后以薄荷色点亮。 */
.radar-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 9px;
}
.radar-chip {
  padding: 3px 8px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 999px;
  font-size: 11px;
  line-height: 1.3;
  color: rgb(255 255 255 / 62%);
}
.radar-chip-on {
  border-color: rgb(46 196 182 / 45%);
  color: #2ec4b6;
}
/* 行动行：薄荷圆钮加文字标签，落在 chips 下方。 */
.radar-action {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  margin-top: 11px;
  font-size: 12.5px;
  font-weight: 650;
  color: rgb(255 255 255 / 88%);
}
.radar-play {
  display: grid;
  place-items: center;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  background: #2ec4b6;
  color: #0b201d;
  box-shadow: 0 4px 12px rgb(46 196 182 / 30%);
}
.radar-spin {
  width: 14px;
  height: 14px;
  border: 2px solid rgb(11 32 29 / 30%);
  border-top-color: #0b201d;
  border-radius: 50%;
  animation: radar-rotate 0.7s linear infinite;
}
@media (prefers-reduced-motion: no-preference) {
  .radar-anim .radar-sweep {
    animation: radar-rotate 5s linear infinite;
  }
  .radar-anim .radar-scope.scanning .radar-sweep {
    animation-duration: 1.1s;
  }
}
@keyframes radar-rotate {
  to {
    transform: rotate(360deg);
  }
}
</style>
