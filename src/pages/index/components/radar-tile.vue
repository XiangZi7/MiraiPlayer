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
  if (view.building) return '正在查找相似歌曲…'
  if (view.generated) return `已生成 ${view.generated} 首歌曲`
  return '从今日推荐中探索更多新歌'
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
      <b>雷达歌单</b>
      <span
        class="radar-sub"
        :title="subtitle"
        >{{ subtitle }}</span
      >
      <!-- 与心动模式并排，操作位置保持一致。 -->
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
  width: calc(100% - 100px);
  display: grid;
  grid-template-rows: auto 1fr auto;
  gap: 2px;
  align-items: start;
  justify-items: start;
}
.radar-text b {
  font-size: 21px;
  font-weight: 800;
  line-height: 1.22;
  color: #fff;
}
.radar-sub {
  font-size: 12.5px;
  line-height: 1.45;
  color: rgb(255 255 255 / 62%);
  max-width: 100%;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.radar-action {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  margin-top: 10px;
  padding-inline: 14px;
  border-radius: 999px;
  background: #2ec4b6;
  box-shadow: 0 4px 12px rgb(46 196 182 / 22%);
  color: #0b201d;
  font-size: 12.5px;
  font-weight: 700;
}
.radar-play {
  display: grid;
  place-items: center;
}
.radar-spin {
  width: 14px;
  height: 14px;
  border: 2px solid rgb(11 32 29 / 30%);
  border-top-color: #0b201d;
  border-radius: 50%;
}
@media (prefers-reduced-motion: no-preference) {
  .radar-anim .radar-spin {
    animation: radar-rotate 0.7s linear infinite;
  }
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
