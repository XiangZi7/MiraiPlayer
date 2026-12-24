<script setup lang="ts">
import { computed } from 'vue'

const props = defineProps<{
  theme: string
  cover: string
  seed: number
  sequence: string
  moving: boolean
}>()

// 用曲目种子的不同段分别选择取景中心和两条切片的错位量。
const cuts = computed(() => ({
  // 选择边缘纹理，减少相邻取景框反复出现正中人像。
  '--slice-x': `-${(props.seed % 2 ? 76 : 3) + (props.seed % 13)}cqi`,
  '--slice-y': `-${80 + ((props.seed >>> 8) % 16)}cqi`,
  '--side-start': `${4 + ((props.seed >>> 16) % 12)}%`,
  '--foot-start': `${5 + ((props.seed >>> 24) % 16)}%`,
}))
</script>

<template>
  <div
    class="fs-print-art pointer-events-none absolute inset-0 z-4"
    aria-hidden="true"
  >
    <template v-if="theme === 'riso'">
      <i class="halftone" />
      <svg
        class="register"
        viewBox="0 0 40 40"
        fill="none"
      >
        <circle
          cx="20"
          cy="20"
          r="17"
          fill="var(--print-paper)"
        />
        <circle
          cx="22"
          cy="19"
          r="10"
          stroke="var(--print-accent)"
          stroke-width="3"
        />
        <path
          d="M1 20H39M20 1V39M30 20a10 10 0 1 1-20 0 10 10 0 1 1 20 0"
          stroke="var(--print-ink)"
          stroke-width="1.5"
        />
      </svg>
      <span class="proof">
        <i />
        <span v-if="sequence">{{ sequence }}</span>
      </span>
    </template>
    <div
      v-else-if="theme === 'fragment'"
      class="cuts absolute inset-0"
      :class="{ moving, geometric: !cover }"
      :style="cuts"
    >
      <i class="slice side" />
      <i class="slice foot" />
    </div>
    <svg
      v-else-if="theme === 'margin'"
      class="seal"
      viewBox="0 0 48 48"
      fill="none"
    >
      <rect
        width="48"
        height="48"
        rx="3"
        fill="#b33828"
      />
      <g
        stroke="var(--print-paper)"
        stroke-width="1.8"
      >
        <rect
          x="4"
          y="4"
          width="40"
          height="40"
          rx="1.5"
        />
        <path
          d="M4 10H19V17H10V23H19V37H10V30H4M25 4V44M31 4V18H44M37 4V12M31 44V25H38V37H44"
        />
      </g>
    </svg>
  </div>
</template>

<style scoped>
.fs-print-art {
  container: print-art / inline-size;
}

/* 套印只在两角加网点，中部保留封面的笔触和原有细节。 */
.halftone {
  position: absolute;
  inset: 0;
  background: radial-gradient(circle, var(--print-ink) 0 18%, transparent 25%) 0
    0 / clamp(3px, 1.1cqi, 5px) clamp(3px, 1.1cqi, 5px);
  mask-image: linear-gradient(45deg, black, transparent 37% 63%, black);
  opacity: 0.44;
}
.register {
  position: absolute;
  width: 9%;
  left: -4.5%;
  top: -4.5%;
}
.proof {
  position: absolute;
  right: -1.8%;
  bottom: 5%;
  display: flex;
  align-items: center;
  gap: 1.6cqi;
  padding: 1.2cqi 1.6cqi;
  background: var(--print-paper);
  color: var(--print-ink);
  font: 650 clamp(10px, 3cqi, 14px) / 1 var(--stage-mono);
  box-shadow: 0.65cqi 0.65cqi var(--print-accent);
}
.proof i {
  width: 9cqi;
  height: 3cqi;
  background: linear-gradient(
    90deg,
    var(--print-ink) 33%,
    var(--print-accent) 33% 67%,
    var(--print-ink) 67%
  );
  mask-image: linear-gradient(90deg, black 67%, #0006 67%);
}

/* 两个裁窗共用大图的封面地址，保持方形取景避免宽高比失真。 */
.slice {
  position: absolute;
  overflow: hidden;
  background: var(--stage-glow);
}
.side {
  left: 105%;
  top: var(--side-start);
  width: 22%;
  height: 82%;
  --drift-y: -4%;
}
.foot {
  top: 104%;
  left: var(--foot-start);
  width: 78%;
  height: 14%;
  --drift-x: -5%;
}
.slice::before {
  content: '';
  position: absolute;
  width: 116cqi;
  aspect-ratio: 1;
  left: var(--slice-x);
  top: -9cqi;
  background: var(--print-cover) center / cover no-repeat;
}
.foot::before {
  left: -10cqi;
  top: var(--slice-y);
}
.geometric .slice::before {
  background: repeating-linear-gradient(
    135deg,
    var(--stage-azure) 0 11cqi,
    var(--stage-paper) 11cqi 14cqi,
    var(--stage-signal) 14cqi 23cqi,
    var(--stage-black) 23cqi 31cqi
  );
}

.seal {
  position: absolute;
  width: 9%;
  bottom: 7%;
  right: -4.5%;
  rotate: -3deg;
}

@container print-art (max-width: 150px) {
  .halftone,
  .proof span {
    display: none;
  }
  .seal,
  .register {
    width: 14%;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .slice::before {
    animation: slide-cut 14s ease-in-out infinite alternate paused;
  }
  .moving .slice::before {
    animation-play-state: running;
  }
}
@keyframes slide-cut {
  to {
    transform: translate(var(--drift-x, 0), var(--drift-y, 0));
  }
}
</style>
