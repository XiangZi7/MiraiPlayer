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
/* 以本曲封面的局部做双色网印，斜切画面和唱词之间留一道纸边。 */
[data-scene='chat'] {
  background:
    radial-gradient(
      ellipse at 97% 20%,
      color-mix(in srgb, var(--stage-glow) 40%, #182034),
      transparent 67%
    ),
    #0b101e;
}
[data-scene='chat'] .first {
  inset: 0;
  /* 纸边在上下控件后淡出，避免切穿顶栏和播放条的玻璃背景。 */
  background: linear-gradient(
    transparent 54px,
    #fffaeb 100px,
    #fffaeb calc(100% - 166px),
    transparent calc(100% - 124px)
  );
  clip-path: polygon(0 0, 49% 0, 39% 100%, 0 100%);
}
[data-scene='chat'] .first::before {
  content: '';
  position: absolute;
  inset: 0 0 0 -6px;
  translate: -5px;
  clip-path: inherit;
  background:
    radial-gradient(ellipse at 24% 25%, #fff1 0, transparent 45%),
    linear-gradient(
      165deg,
      #090e2161 4%,
      #0810326e 39%,
      #080e22bf 75%,
      #101526 92%
    ),
    var(--chat-photo) left center / max(56vw, 112vh) auto no-repeat,
    linear-gradient(150deg, var(--stage-azure), var(--stage-black));
  filter: saturate(0.84);
}
[data-scene='chat'] .second {
  inset: 0 52% 0 0;
  background: radial-gradient(circle, #0c0d225c 1.35px, transparent 1.6px) 0 0 /
    5px 5px;
  mask-image: linear-gradient(100deg, #000 5%, #0009 56%, transparent 90%);
}
[data-scene='chat'] .third {
  inset: 4% -20% -35% 60%;
  background: radial-gradient(ellipse, var(--stage-signal), transparent 65%);
  opacity: 0.16;
}
.fs-reading [data-scene='chat'] .first,
.fs-reading [data-scene='chat'] .second {
  display: none;
}
@media (min-width: 761px) and (min-height: 611px) {
  /* 缺词海报在 45% 处落标题，分界线始终留在封面与标题之间。 */
  .fs-poster [data-scene='chat'] .first {
    clip-path: polygon(0 0, 44% 0, 40% 100%, 0 100%);
  }
}
@media (max-width: 760px), (max-height: 610px) {
  [data-scene='chat'] .first {
    background: #fffaeb;
    clip-path: polygon(0 0, 100% 0, 100% 28%, 0 37%);
  }
  [data-scene='chat'] .first::before {
    background-size: cover;
    background-position: 50% 35%;
    translate: 0 -3px;
    filter: brightness(0.54);
  }
}
@media (prefers-reduced-motion: no-preference) {
  .moving .shape {
    animation: scenery-drift 22s ease-in-out infinite alternate;
  }
  .moving .second {
    animation-direction: alternate-reverse;
    animation-duration: 29s;
  }
  [data-scene='chat'].moving .first,
  [data-scene='chat'].moving .second {
    animation: none;
  }
  [data-scene='chat'].moving .third {
    animation: chat-float 14s ease-in-out infinite alternate;
  }
}
@keyframes scenery-drift {
  to {
    transform: translate(12px, -14px);
  }
}
@keyframes chat-float {
  to {
    transform: translate(-13%, -6%);
  }
}
</style>
