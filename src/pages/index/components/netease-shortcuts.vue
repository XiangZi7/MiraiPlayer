<script setup lang="ts">
import { useId } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import PlatformIcon from '@/components/player/PlatformIcon.vue'

defineProps<{
  cover?: string
  heartbeatLoading: boolean
  radars: readonly {
    id: string
    title: string | null
    coverUrl: string | null
    total: number | null
  }[]
  radarLoading: boolean
  radarIncomplete: boolean
  motion: boolean
}>()
const emit = defineEmits<{
  heartbeat: []
  openRadar: [id: string]
  retryRadar: []
}>()
const sectionId = useId()
</script>

<template>
  <section
    class="netease-shortcuts"
    :class="{ 'has-motion': motion }"
    :aria-labelledby="sectionId"
    data-netease-shortcuts
  >
    <div class="flex items-center gap-2.5">
      <PlatformIcon
        platform="netease"
        class="station-icon"
      />
      <h2
        :id="sectionId"
        class="station-title"
      >
        网易云音乐
      </h2>
    </div>

    <div class="station-grid">
      <article
        class="heartbeat-card"
        :aria-labelledby="sectionId + '-heartbeat'"
      >
        <div
          class="heartbeat-art"
          aria-hidden="true"
        >
          <span class="vinyl-disc" />
          <span class="vinyl-sleeve">
            <CoverThumbnail
              v-if="cover"
              class="sleeve-cover"
              :src="cover"
              :size="160"
              alt=""
              loading="lazy"
            />
            <svg
              v-else
              class="sleeve-heart"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              stroke-width="1.5"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path
                d="M16 26 6.3 16.5A6.4 6.4 0 0 1 16 8.3a6.4 6.4 0 0 1 9.7 8.2z"
              />
              <path d="M7.2 15.1h4.5l1.5-3.4 2.7 7.6 2.1-4.2h6.8" />
            </svg>
          </span>
        </div>
        <div class="heartbeat-copy">
          <h3 :id="sectionId + '-heartbeat'">心动模式</h3>
          <p>从你的红心歌曲出发，听见更多相似旋律</p>
          <BaseButton
            class="heartbeat-start"
            data-netease-shortcut="heartbeat"
            :aria-busy="heartbeatLoading || undefined"
            :aria-disabled="heartbeatLoading || undefined"
            @click="!heartbeatLoading && emit('heartbeat')"
          >
            <span
              v-if="heartbeatLoading"
              class="heartbeat-spinner"
              aria-hidden="true"
            />
            <svg
              v-else
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
            <span>{{ heartbeatLoading ? '正在准备' : '开始心动' }}</span>
          </BaseButton>
          <span
            role="status"
            class="sr-only"
            >{{ heartbeatLoading ? '正在准备心动模式' : '' }}</span
          >
        </div>
      </article>

      <section
        class="radar-card"
        :aria-labelledby="sectionId + '-radar'"
        :aria-busy="radarLoading || undefined"
        data-netease-radar
      >
        <header class="radar-heading">
          <h3 :id="sectionId + '-radar'">雷达歌单</h3>
          <BaseButton
            v-if="radarIncomplete"
            class="radar-retry"
            :loading="radarLoading"
            @click="emit('retryRadar')"
          >
            重试
          </BaseButton>
        </header>
        <ul
          v-if="radars.length"
          class="radar-grid"
        >
          <li
            v-for="radar in radars"
            :key="radar.id"
          >
            <BaseButton
              class="radar-item"
              :data-netease-radar-id="radar.id"
              :aria-label="'查看' + (radar.title || '雷达歌单')"
              :title="radar.title || undefined"
              @click="emit('openRadar', radar.id)"
            >
              <span
                class="radar-cover"
                aria-hidden="true"
              >
                <CoverThumbnail
                  v-if="radar.coverUrl"
                  :src="radar.coverUrl"
                  :size="160"
                  alt=""
                  loading="lazy"
                />
                <svg
                  v-else
                  width="27"
                  height="27"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.4"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path
                    d="M12 21a9 9 0 1 1 9-9m-9 5a5 5 0 1 1 5-5m-5 0 6-6m-6 6h9m-9 0v9m4.5-4.5h.01"
                  />
                </svg>
              </span>
              <span class="radar-copy">
                <span class="radar-name">{{ radar.title || '雷达歌单' }}</span>
                <span
                  v-if="radar.total !== null"
                  class="radar-total"
                  >{{ radar.total }} 首</span
                >
              </span>
              <svg
                class="radar-arrow"
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                stroke-width="1.6"
                stroke-linecap="round"
                stroke-linejoin="round"
                aria-hidden="true"
              >
                <path d="m6 3.5 4.5 4.5L6 12.5" />
              </svg>
            </BaseButton>
          </li>
        </ul>
        <p
          v-else
          class="radar-status"
          role="status"
        >
          {{
            radarLoading
              ? '正在读取雷达歌单…'
              : radarIncomplete
                ? '暂时无法读取雷达歌单'
                : '暂无雷达歌单'
          }}
        </p>
      </section>
    </div>
  </section>
</template>

<style scoped>
.netease-shortcuts {
  display: grid;
  container: netease-station / inline-size;
  min-width: 0;
  gap: 14px;
}
.station-icon {
  width: 25px;
  height: 25px;
  border-radius: 7px;
}
.station-title {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
  color: #fff;
}
.station-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.59fr) minmax(0, 1fr);
  gap: 14px;
}
.heartbeat-card,
.radar-card {
  min-width: 0;
  border: 1px solid rgb(255 255 255 / 11%);
  border-radius: 20px;
  box-shadow:
    inset 0 1px rgb(255 255 255 / 6%),
    0 9px 26px rgb(0 0 0 / 12%);
  backdrop-filter: blur(13px);
}
.heartbeat-card {
  position: relative;
  isolation: isolate;
  display: grid;
  align-items: end;
  min-height: 244px;
  overflow: hidden;
  padding: 20px;
  border-color: rgb(229 155 166 / 23%);
  background:
    radial-gradient(ellipse at 92% 2%, rgb(113 46 66 / 81%), transparent 78%),
    linear-gradient(145deg, #32212b, #211a25 70%);
}
.liquid-win .heartbeat-card {
  border-color: rgb(252 186 197 / 34%);
  background:
    radial-gradient(ellipse at 94% 0%, rgb(143 64 85 / 72%), transparent 81%),
    linear-gradient(148deg, rgb(98 57 72 / 66%), rgb(29 23 35 / 83%) 80%);
  box-shadow:
    inset 0 1px rgb(255 228 236 / 28%),
    0 12px 30px rgb(0 0 0 / 16%);
  backdrop-filter: blur(13px) saturate(1.3);
}
/* 唱片和封套叠放在右上，底部暗角为标题和操作留出对比。 */
.heartbeat-art {
  position: absolute;
  z-index: -1;
  inset: 0;
  pointer-events: none;
}
.heartbeat-art::after {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(0deg, rgb(24 17 27 / 86%) 3%, transparent 78%),
    linear-gradient(90deg, rgb(26 18 29 / 64%), transparent 78%);
  content: '';
}
.vinyl-disc {
  position: absolute;
  top: 3%;
  right: 3%;
  width: clamp(145px, 22cqw, 242px);
  aspect-ratio: 1;
  border: 1px solid rgb(255 184 202 / 30%);
  border-radius: 50%;
  background:
    radial-gradient(circle, #381d2d 0 5%, #ad546d 6% 15%, transparent 16%),
    repeating-radial-gradient(
      circle,
      transparent 0 5px,
      rgb(243 156 181 / 13%) 5.5px 6px
    ),
    conic-gradient(
      from 37deg,
      #321f2c,
      #5a3543 24%,
      #221c24 47%,
      #714354 72%,
      #321f2c
    );
  box-shadow: 0 12px 28px rgb(13 8 17 / 43%);
  transform: rotate(7deg);
}
.vinyl-sleeve {
  position: absolute;
  top: 12%;
  right: 22%;
  display: grid;
  width: clamp(105px, 15cqw, 161px);
  aspect-ratio: 1;
  place-items: center;
  overflow: hidden;
  border: 1px solid rgb(255 195 208 / 34%);
  border-radius: 12px;
  background: linear-gradient(140deg, #8f526a, #5d3548 60%, #402735);
  box-shadow:
    0 12px 28px rgb(11 6 14 / 43%),
    inset 0 1px rgb(255 226 233 / 22%);
  color: #f3b1c4;
  transform: rotate(-10deg);
}
.sleeve-cover {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.sleeve-heart {
  width: 51%;
  height: 51%;
}
.heartbeat-copy {
  min-width: 0;
  max-width: min(100%, 270px);
}
.heartbeat-copy h3 {
  margin: 0;
  font-size: clamp(24px, 3.3cqw, 35px);
  font-weight: 850;
  line-height: 1.16;
  color: #fff7f9;
}
.heartbeat-copy p {
  margin: 7px 0 13px;
  color: rgb(255 235 242 / 85%);
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.heartbeat-start {
  display: inline-flex;
  min-width: 105px;
  min-height: 36px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding-inline: 12px;
  border: 1px solid rgb(255 235 243 / 70%);
  border-radius: 999px;
  background: #f5d9e4;
  color: #3b2233;
  font-size: 12px;
  font-weight: 780;
  cursor: pointer;
}
.liquid-win .heartbeat-start {
  background: linear-gradient(155deg, #fff0f6, #f0cad9);
  box-shadow: inset 0 1px 0 #fff7fb;
}
.heartbeat-start:hover:not([aria-disabled='true']) {
  background: #fff2f7;
}
.heartbeat-start[aria-disabled='true'] {
  cursor: progress;
}
.heartbeat-spinner {
  width: 14px;
  height: 14px;
  border: 2px solid rgb(65 28 48 / 24%);
  border-top-color: #4b2a3b;
  border-radius: 50%;
}
.radar-card {
  display: grid;
  align-content: start;
  gap: 12px;
  padding: 17px;
  background:
    radial-gradient(ellipse at 100% 0, rgb(106 168 158 / 10%), transparent 72%),
    rgb(255 255 255 / 4%);
}
.liquid-win .radar-card {
  border-color: rgb(255 255 255 / 25%);
  background:
    radial-gradient(ellipse at 100% 0, rgb(117 184 174 / 12%), transparent 72%),
    linear-gradient(153deg, rgb(255 255 255 / 13%), rgb(255 255 255 / 4%));
  box-shadow:
    inset 0 1px rgb(255 255 255 / 25%),
    0 10px 27px rgb(0 0 0 / 16%);
  backdrop-filter: blur(13px) saturate(1.25);
}
.radar-heading {
  display: flex;
  min-height: 26px;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.radar-heading h3 {
  margin: 0;
  color: #fff;
  font-size: 16px;
  font-weight: 780;
}
.radar-retry {
  min-height: 28px;
  padding-inline: 9px;
  border: 1px solid rgb(255 255 255 / 14%);
  border-radius: 999px;
  font-size: 12px;
  color: #fff;
  cursor: pointer;
}
.radar-retry:hover:not(:disabled) {
  background: rgb(255 255 255 / 13%);
}
.netease-shortcuts:not(.has-motion) :deep(.base-button-spinner) {
  animation: none;
}
.radar-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.radar-item {
  position: relative;
  display: grid;
  width: 100%;
  grid-template-columns: minmax(0, 1fr) 14px;
  grid-template-areas:
    'cover cover'
    'copy arrow';
  align-items: center;
  row-gap: 8px;
  padding: 5px 5px 8px;
  border: 1px solid rgb(255 255 255 / 9%);
  border-radius: 13px;
  background: rgb(255 255 255 / 4%);
  color: #fff;
  text-align: start;
  cursor: pointer;
}
.liquid-win .radar-item {
  border-color: rgb(255 255 255 / 16%);
  background: linear-gradient(
    160deg,
    rgb(255 255 255 / 9%),
    rgb(255 255 255 / 3%)
  );
  box-shadow: inset 0 1px rgb(255 255 255 / 12%);
}
.radar-item:hover,
.radar-item:focus-visible {
  border-color: rgb(191 234 229 / 39%);
  background-color: rgb(144 205 192 / 10%);
}
.radar-cover {
  display: grid;
  grid-area: cover;
  position: relative;
  place-items: center;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 8px;
  background: linear-gradient(140deg, #355451, #202b32);
  color: #a6d6ce;
}
.radar-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.radar-copy {
  display: grid;
  grid-area: copy;
  min-width: 0;
  min-height: 30px;
  margin-inline-start: 3px;
  align-content: center;
  gap: 2px;
}
.radar-name,
.radar-total {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.radar-name {
  font-size: 12px;
  font-weight: 730;
  line-height: 1.35;
}
.radar-total {
  color: rgb(255 255 255 / 68%);
  font-size: 10.5px;
  line-height: 1.35;
}
.radar-arrow {
  grid-area: arrow;
  color: rgb(255 255 255 / 61%);
}
.radar-status {
  display: grid;
  min-height: 150px;
  margin: 0;
  place-items: center;
  color: rgb(255 255 255 / 72%);
  font-size: 13px;
  text-align: center;
}
.heartbeat-start:focus-visible,
.radar-item:focus-visible,
.radar-retry:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}
@container netease-station (max-width: 680px) {
  .station-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .heartbeat-card {
    min-height: 190px;
  }
  .vinyl-disc {
    right: 6%;
  }
  .vinyl-sleeve {
    right: 20%;
  }
}
@container netease-station (max-width: 360px) {
  .heartbeat-card {
    padding: 16px;
  }
  .radar-card {
    padding: 13px;
  }
  .radar-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .radar-item {
    grid-template: 'cover copy arrow' 44px / 44px minmax(0, 1fr) 14px;
    gap: 8px;
    padding: 5px 8px 5px 5px;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .has-motion .heartbeat-start,
  .has-motion .radar-item,
  .has-motion .radar-retry {
    transition:
      background-color 150ms ease,
      border-color 150ms ease,
      transform 150ms ease;
  }
  .has-motion .heartbeat-start:active:not([aria-disabled='true']),
  .has-motion .radar-item:active {
    transform: translateY(1px);
  }
  .has-motion .heartbeat-spinner {
    animation: heartbeat-spin 850ms linear infinite;
  }
}
@keyframes heartbeat-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
