<script setup lang="ts">
defineProps<{ theme: string; moving: boolean }>()
</script>

<template>
  <div
    class="fs-scenery pointer-events-none absolute inset-0 z-[1] overflow-hidden"
    :data-scene="theme"
    :class="{ moving }"
    aria-hidden="true"
  >
    <i class="shape first" /><i class="shape second" /><i class="shape third" />
  </div>
</template>

<style scoped>
.shape {
  position: absolute;
  display: block;
}
/* 时尚的两道极光从封面后展开，留下右侧的歌词阅读空间。 */
[data-scene='magazine'] {
  background: radial-gradient(
    ellipse at 14% 70%,
    transparent 20%,
    rgb(4 8 22 / 30%) 85%
  );
}
[data-scene='magazine'] .shape {
  inset: -35% -20%;
  background: radial-gradient(
    ellipse 60% 14% at 25% 60%,
    transparent 60%,
    var(--amb2, #86b8de66) 73%,
    transparent 100%
  );
  rotate: -18deg;
  opacity: 0.65;
}
[data-scene='magazine'] .second {
  rotate: -28deg;
  translate: 9% 13%;
  opacity: 0.35;
}
[data-scene='magazine'] .third {
  display: none;
}
/* 对话只留随封面变化的柔光，文字侧保持稳定的暗底。 */
[data-scene='chat'] {
  background: linear-gradient(
    120deg,
    color-mix(in srgb, var(--stage-base) 58%, #1e1d2c),
    #101421 72%
  );
}
[data-scene='chat'] .first {
  inset: -15% 30% -10% -25%;
  background: radial-gradient(
    ellipse at 50% 48%,
    color-mix(in srgb, var(--stage-glow) 68%, #8888ae),
    transparent 66%
  );
  opacity: 0.68;
}
[data-scene='chat'] .second {
  inset: 15% -35% -60% 40%;
  background: radial-gradient(
    ellipse at center,
    var(--stage-signal),
    transparent 64%
  );
  opacity: 0.12;
}
[data-scene='chat'] .third {
  display: none;
}
@media (prefers-reduced-motion: no-preference) {
  .moving .shape {
    animation: scenery-drift 22s ease-in-out infinite alternate;
  }
  .moving .second {
    animation-direction: alternate-reverse;
    animation-duration: 29s;
  }
}
@keyframes scenery-drift {
  to {
    transform: translate(12px, -14px);
  }
}
</style>
