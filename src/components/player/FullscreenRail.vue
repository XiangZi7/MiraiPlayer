<script setup lang="ts">
import { computed, useId } from 'vue'

const props = defineProps<{
  /** 根据当前曲目生成同一首歌固定不变的海岸轮廓。 */
  seed: number
  /** 播放位置与实际时长之比。 */
  progress: number
  /** 舞台及系统设置都允许动效时跟随播放位置。 */
  moving: boolean
}>()

const fadeId = useId()
const position = computed(() =>
  props.moving && Number.isFinite(props.progress)
    ? Math.min(1, Math.max(0, props.progress))
    : null
)

// 两层山脊共享歌曲种子，改变起伏的相位和高度，避免切换进度时重新采样。
function ridge(phase: number, base: number): string {
  const seed = props.seed >>> 0
  const points = Array.from({ length: 25 }, (_, i) => {
    const y =
      base +
      19 * Math.sin(i * 0.55 + (seed % 16) * 0.4 + phase) +
      8 * Math.cos(((seed % 9) + 2) * i * 0.091 + phase) +
      ((seed >>> (i % 24)) & 15)
    return `L${i * 60} ${Math.round(y)}`
  })
  return `M0 684 ${points.join(' ')} V695H0Z`
}

const horizon = computed(() => ridge(0, 561))
const shore = computed(() => ridge(2, 592))

// 用一条路径重复桥拱和电线杆，减少全屏切歌时需保留的装饰节点。
function repeatPath(count: number, interval: number, path: string): string {
  return Array.from(
    { length: count },
    (_, i) => `M${i * interval} ${path}`
  ).join(' ')
}

const bridge = repeatPath(24, 61, '698v-72h62v72h-7v-26a24 24 0 0 0-48 0v26Z')
const wires = repeatPath(10, 156, '623v-69m-9 6h23m-23 8h23m-14-8q78 11 156 0')
// 将海面反光按亮度分组，避免为每条波纹创建一个元素。
const ripples = Array.from({ length: 13 }, (_, group) => {
  let path = ''
  for (let i = group; i < 160; i += 13) {
    path += `M${(i * 673) % 1500} ${704 + ((i * 13) % 150)}h${((i * 11) % 53) + 2}`
  }
  return { path, opacity: 0.15 + ((group * 9) % 13) / 22 }
})
</script>

<template>
  <div
    class="fs-rail pointer-events-none absolute inset-0 z-[1] overflow-hidden"
    :class="{ moving }"
    aria-hidden="true"
  >
    <!-- 太阳独立于横向铺开的桥面，宽窄窗口下都保持正圆。 -->
    <i
      :key="'sun-' + seed"
      class="sun"
      :style="{
        transform: `translate(-50%, calc(-50% + ${position === null ? 0 : ((position * 60 - 40) / 864) * 100}vh))`,
      }"
    />
    <svg
      class="absolute inset-0 h-full w-full"
      viewBox="0 0 1440 864"
      preserveAspectRatio="none"
    >
      <defs>
        <linearGradient
          :id="fadeId"
          x2="0"
          y2="1"
        >
          <stop
            stop-color="#0e191e"
            stop-opacity="0"
          />
          <stop
            offset="1"
            stop-color="#0b151c"
            stop-opacity=".93"
          />
        </linearGradient>
      </defs>
      <path
        d="M1210 282q11-3 18 6q3-11 18-13M1280 245q10-3 16 5q6-11 17-9M1250 315q6-2 12 4q4-9 13-10"
        fill="none"
        stroke="#fbecd2"
        stroke-width="2"
        opacity=".87"
      />
      <path
        :d="horizon"
        fill="var(--rail-horizon)"
      />
      <path
        :d="shore"
        fill="var(--rail-shore)"
      />
      <path
        d="M0 680H1440V864H0Z"
        fill="var(--rail-horizon)"
      />
      <g
        v-once
        fill="none"
        stroke="#a1ccc7"
        stroke-width="1.4"
        opacity=".34"
      >
        <path
          v-for="wave in ripples"
          :key="wave.opacity"
          :opacity="wave.opacity"
          :d="wave.path"
        />
      </g>
      <path
        :d="bridge"
        fill="#0f2430"
      />
      <path
        d="M0 621H1440V637H0Z"
        fill="#0f2430"
      />
      <path
        :d="wires"
        stroke="#112631"
        fill="none"
        stroke-width="2"
      />
      <!-- 切歌重置列车位置，不从上一首的终点倒车。 -->
      <g
        :key="'train-' + seed"
        class="train"
        :style="{
          transform: `translateX(${position === null ? 805 : 1480 - 1990 * position}px)`,
        }"
      >
        <g
          v-for="car in 4"
          :key="car"
          :transform="`translate(${(car - 1) * 125} 0)`"
        >
          <rect
            x="0"
            y="593"
            width="123"
            height="29"
            rx="4"
            fill="#102536"
          />
          <path
            d="M0 613H123"
            stroke="var(--stage-signal)"
            stroke-width="3"
          />
          <rect
            v-for="pane in 10"
            :key="pane"
            :x="(pane - 1) * 12 + 4"
            y="599"
            width="7"
            height="8"
            fill="#f8daac"
            :opacity="0.4 + ((pane - 1) % 4) * 0.15"
          />
        </g>
      </g>
      <path
        d="M0 569H1440V864H0Z"
        :fill="`url(#${fadeId})`"
      />
    </svg>
  </div>
</template>

<style scoped>
.fs-rail {
  background: linear-gradient(
    180deg,
    var(--rail-deep),
    color-mix(in srgb, var(--rail-deep), var(--rail-horizon) 58%) 54%,
    var(--rail-horizon) 78%
  );
}
.sun {
  position: absolute;
  left: 89.167%;
  top: 64.236%;
  width: min(11.11vw, 18.52vh);
  aspect-ratio: 1;
  border-radius: 50%;
  background: var(--stage-signal);
}
@media (prefers-reduced-motion: no-preference) {
  .moving :is(.train, .sun) {
    transition: transform 220ms linear;
  }
}
</style>
