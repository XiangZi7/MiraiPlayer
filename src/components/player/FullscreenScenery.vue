<script setup lang="ts">
defineProps<{ moving: boolean }>()
</script>

<template>
  <div
    class="fs-scenery pointer-events-none absolute inset-0 z-[1] overflow-hidden"
    data-scene="magazine"
    :class="{ moving }"
    aria-hidden="true"
  >
    <i class="shape first" /><i class="shape second" />
  </div>
</template>

<style scoped>
.shape {
  position: absolute;
  display: block;
}
/* 时尚的两道极光从封面后展开，留下右侧的歌词阅读空间。 */
.fs-scenery {
  background: radial-gradient(
    ellipse at 14% 70%,
    transparent 20%,
    rgb(4 8 22 / 30%) 85%
  );
}
.fs-scenery .shape {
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
.fs-scenery .second {
  rotate: -28deg;
  translate: 9% 13%;
  opacity: 0.35;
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
