<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { usePlayer } from '@/composables/usePlayer'
import type { CatalogPlaylist, CatalogTrack } from '@/api'
import { selectArtistPicks } from '@/pages/index/public-playlists'

const props = defineProps<{
  playlists: CatalogPlaylist[]
  preview: CatalogTrack[]
  // 公开歌单尚未返回时先显示骨架位。
  loading: boolean
}>()
const emit = defineEmits<{ play: [songs: CatalogTrack[]] }>()
const { state } = usePlayer()
const picks = computed(() => selectArtistPicks(props.playlists, props.preview))

// 封面失效时露出唱片中央的歌手首字，保持头像布局稳定。
function fallbackCover(event: Event): void {
  const cover = event.currentTarget as HTMLImageElement
  cover.hidden = true
}
</script>

<template>
  <article
    class="home-artists artist-tile"
    aria-labelledby="home-artist-title"
  >
    <div class="artist-head">
      <h3 id="home-artist-title">歌手选听</h3>
    </div>
    <!-- 歌手以圆形头像横排，点任意一位直接播放其选听曲目。 -->
    <div
      v-if="picks.length"
      class="artist-strip"
    >
      <BaseButton
        v-for="pick in picks"
        :key="pick.name"
        class="artist-pick"
        :class="{ 'artist-motion': state.settings.motion }"
        :aria-label="'播放' + pick.name + '的 ' + pick.songs.length + ' 首歌曲'"
        @click="emit('play', pick.songs)"
      >
        <span
          class="record"
          aria-hidden="true"
        >
          <span class="record-label">
            {{ [...pick.name][0] }}
            <CoverThumbnail
              v-if="pick.cover"
              :key="pick.cover"
              :src="pick.cover"
              :size="120"
              alt=""
              loading="lazy"
              @error="fallbackCover"
            />
          </span>
        </span>
        <span class="artist-meta">
          <b>{{ pick.name }}</b>
          <span>{{ pick.songs.length }} 首歌曲</span>
        </span>
        <span
          class="artist-play"
          aria-hidden="true"
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="currentColor"
          >
            <path d="M8 5.5v13l11-6.5z" />
          </svg>
        </span>
      </BaseButton>
    </div>
    <div
      v-else-if="loading"
      class="artist-strip"
      aria-hidden="true"
    >
      <div
        v-for="slot in 3"
        :key="slot"
        class="artist-pick artist-skeleton"
      ></div>
    </div>
    <p
      v-else
      class="artist-empty"
    >
      暂无歌手选听，公开歌单恢复后这里会按歌手聚合曲目。
    </p>
  </article>
</template>

<style scoped>
.artist-tile {
  display: flex;
  flex-direction: column;
}
.artist-head {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.artist-head h3 {
  margin: 0;
  flex: none;
  font-size: var(--section-title);
  font-weight: 750;
  color: #fff;
}
/* 头像条：三位歌手等分横排，窄窗改为纵排。 */
.artist-strip {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: clamp(14px, 3.2cqw, 52px);
  margin-top: 10px;
}
@container (max-width: 619px) {
  .artist-strip {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
}
.artist-pick {
  display: grid;
  --record-size: clamp(48px, 6cqw, 76px);
  grid-template-columns: calc(var(--record-size) * 1.26) minmax(0, 1fr) auto;
  align-items: center;
  gap: clamp(10px, 1.4cqw, 22px);
  min-width: 0;
  padding: 5px 7px 5px 3px;
  border-radius: 12px;
  text-align: left;
}
.artist-pick:hover,
.artist-pick:focus-visible {
  background: rgb(255 255 255 / 9%);
}
.artist-pick:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
/* 歌手名与选听数纵向居中成组，小字与名字共用同一基线节奏。 */
.artist-meta {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  min-width: 0;
}
.artist-meta b,
.artist-meta span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.artist-meta b {
  font-size: var(--item-title);
  font-weight: 650;
  line-height: 1.35;
}
.artist-meta span {
  font-size: var(--item-meta);
  line-height: 1.4;
  color: rgb(255 255 255 / 60%);
}
.artist-play {
  display: grid;
  place-items: center;
  width: 32px;
  height: 32px;
  background: #ffffff0d;
  border: 1px solid rgb(255 255 255 / 22%);
  border-radius: 50%;
}
.artist-pick:is(:hover, :focus-visible) .artist-play {
  background: #fff;
  color: #242329;
}
/* 真实曲目封面放在唱片前，唱片始终露出四分之一。 */
.record {
  position: relative;
  display: flex;
  align-items: center;
  height: var(--record-size);
}
.record::before {
  content: '';
  position: absolute;
  right: 0;
  height: 86%;
  aspect-ratio: 1;
  border-radius: 50%;
  background:
    conic-gradient(
      from 45deg,
      transparent,
      #ffffff36,
      transparent 24%,
      transparent 61%,
      #ffffff28,
      transparent 86%
    ),
    repeating-radial-gradient(circle, #0b0b11 0 1px, #1e1e22 1.5px 2px);
  border: 1px solid #ffffff24;
}
.record-label {
  position: relative;
  display: grid;
  place-items: center;
  width: var(--record-size);
  height: 100%;
  overflow: hidden;
  border-radius: 50%;
  background: #eb6e93;
  color: #20111d;
  font-size: 18px;
  font-weight: 750;
  box-shadow:
    0 0 0 1px #ffffff33,
    3px 2px 8px #0006;
}
.liquid-win .record-label {
  box-shadow:
    0 0 0 1px #ffffff61,
    3px 2px 8px #0006;
}
@media (prefers-reduced-motion: no-preference) {
  .artist-motion .record::before {
    transition: transform 180ms ease;
  }
  .artist-motion:is(:hover, :focus-visible) .record::before {
    transform: translateX(9%) rotate(24deg);
  }
}
.artist-pick:nth-child(2) .record-label {
  background: #9fb7bc;
}
.artist-pick:nth-child(3) .record-label {
  background: #b9a5bd;
}
.record img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
@media (prefers-reduced-motion: no-preference) {
  .artist-motion,
  .artist-motion .artist-play {
    transition:
      background-color 150ms ease,
      color 150ms ease;
  }
}
.artist-empty {
  margin: 0;
  padding: 14px 2px 4px;
  font-size: max(13px, var(--item-meta));
  line-height: 1.6;
  color: rgb(255 255 255 / 58%);
}
.artist-skeleton {
  border-style: dashed;
  background: rgb(255 255 255 / 3%);
  cursor: default;
}
</style>
