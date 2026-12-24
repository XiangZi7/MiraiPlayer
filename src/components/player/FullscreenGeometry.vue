<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{ seed: number }>()
const colors = [
  '#131923',
  'var(--stage-signal)',
  '#f9efd9',
  'var(--stage-azure)',
]

// 从同一个种子拆出九格的配色、方向和形状，中心始终保留唱片圆心。
const tiles = computed(() =>
  Array.from({ length: 9 }, (_, index) => {
    const column = index % 3
    const base = (props.seed >>> (index * 3)) % 4
    return {
      position: `translate(${column * 100} ${Math.floor(index / 3) * 100})`,
      rotation: `rotate(${(index % 4) * 90} 50 50)`,
      background: colors[base],
      foreground: colors[(base + 1 + column) % 4],
      shape: index === 4 ? 3 : (props.seed >>> (index * 2 + 5)) % 3,
    }
  })
)
const stripeCount = computed(() => 7 + (props.seed % 8))
const angle = computed(() => ((props.seed >>> 7) % 4) * 90)
</script>

<template>
  <svg
    class="fs-geometry"
    viewBox="0 0 300 300"
    role="img"
    aria-label="根据歌名和歌手生成的几何封面"
  >
    <g :transform="`rotate(${angle} 150 150)`">
      <g
        v-for="tile in tiles"
        :key="tile.position"
        :transform="tile.position"
      >
        <rect
          width="101"
          height="101"
          :fill="tile.background"
        />
        <g
          :fill="tile.foreground"
          :transform="tile.rotation"
        >
          <path
            v-if="tile.shape === 0"
            d="M0 0H100L0 100Z"
          />
          <path
            v-else-if="tile.shape === 1"
            d="M0 100A100 100 0 0 1 100 0V100Z"
          />
          <template v-else-if="tile.shape === 2">
            <rect
              v-for="stripe in stripeCount"
              :key="stripe"
              :x="((stripe - 1) * 100) / stripeCount"
              :width="50 / stripeCount"
              height="100"
            />
          </template>
          <template v-else>
            <circle
              cx="50"
              cy="50"
              r="40"
            />
            <circle
              cx="50"
              cy="50"
              r="9"
              :fill="tile.background"
            />
          </template>
        </g>
      </g>
    </g>
  </svg>
</template>
