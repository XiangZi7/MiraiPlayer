<script setup lang="ts">
import { useRouter } from 'vue-router'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { usePlayer } from '@/composables/usePlayer'
import type { PublicPlaylistSummary } from '@/api'
import { defaultCover } from '@/services/player/catalog'

defineProps<{
  // 网易云推荐歌单摘要，来自推荐接口，与发现区的热门歌单分开。
  playlists: PublicPlaylistSummary[]
  // 首次读取推荐时的加载态。
  loading: boolean
  // 推荐读取失败时显示重试入口。
  failed: boolean
}>()
const emit = defineEmits<{ retry: [] }>()
const { controller } = usePlayer()
const router = useRouter()

// 打开推荐歌单：沿用发现区的歌单详情路由，平台固定为网易云。
function openPlaylist(list: PublicPlaylistSummary): void {
  const path = router.resolve({
    name: 'discovery',
    params: { platform: 'netease', id: list.id },
  }).fullPath
  controller()?.navigate('discovery', undefined, false, path)
}
</script>

<template>
  <section
    class="rec-section"
    aria-labelledby="home-rec-title"
  >
    <div
      class="feat-head m-[24px_2px_12px] flex items-center justify-between gap-2"
    >
      <h5 id="home-rec-title">
        推荐歌单 <span class="rec-sub">网易云音乐 · 按你的口味推荐</span>
      </h5>
      <BaseButton
        v-if="failed"
        class="rounded-md px-2 py-1 text-xs text-white/75 hover:bg-white/10 focus-visible:outline-2"
        :loading="loading"
        @click="emit('retry')"
        >重试</BaseButton
      >
    </div>
    <p
      v-if="loading && !playlists.length"
      class="rec-state"
    >
      正在读取推荐歌单…
    </p>
    <p
      v-else-if="failed && !playlists.length"
      class="rec-state"
    >
      推荐歌单暂时不可用
    </p>
    <div
      v-else
      class="rec-rail"
    >
      <BaseButton
        v-for="list in playlists.slice(0, 10)"
        :key="list.id"
        class="rec-card"
        :aria-label="'查看《' + list.title + '》'"
        @click="openPlaylist(list)"
      >
        <span class="rec-cover">
          <CoverThumbnail
            :src="list.coverUrl || defaultCover"
            :size="148"
            alt=""
          />
          <span
            class="rec-count"
            v-if="list.trackCount != null"
            >{{ list.trackCount }} 首</span
          >
        </span>
        <span class="rec-name">{{ list.title }}</span>
      </BaseButton>
    </div>
  </section>
</template>

<style scoped>
.rec-sub {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 500;
  color: rgb(255 255 255 / 50%);
}
.rec-state {
  color: rgb(255 255 255 / 55%);
  font-size: 13px;
  padding: 12px 2px 20px;
}
/* 推荐歌单横滑轨道：一行卡片，末尾露边提示可滑，与发现 rail 同一手势。 */
.rec-rail {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 148px;
  gap: 14px;
  overflow-x: auto;
  padding: 2px 2px 10px;
  scrollbar-width: none;
  scroll-snap-type: x proximity;
}
.rec-rail::-webkit-scrollbar {
  display: none;
}
.rec-card {
  display: grid;
  gap: 8px;
  min-width: 0;
  padding: 0;
  color: inherit;
  text-align: start;
  cursor: pointer;
  scroll-snap-align: start;
  background: none;
  border: none;
}
.rec-card:focus-visible {
  outline: 2px solid white;
  outline-offset: 3px;
  border-radius: 14px;
}
.rec-cover {
  position: relative;
  display: block;
  border-radius: 14px;
  overflow: hidden;
  box-shadow: 0 8px 22px rgb(0 0 0 / 32%);
}
.rec-cover :deep(img) {
  display: block;
  width: 148px;
  height: 148px;
  object-fit: cover;
  transition: transform 220ms ease;
}
.rec-card:hover .rec-cover :deep(img) {
  transform: scale(1.045);
}
.rec-count {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 2px 7px;
  border-radius: 999px;
  background: rgb(10 10 16 / 62%);
  backdrop-filter: blur(6px);
  font-size: 11px;
  color: rgb(255 255 255 / 88%);
}
.rec-name {
  font-size: 13px;
  font-weight: 550;
  line-height: 1.4;
  color: rgb(255 255 255 / 88%);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .rec-cover :deep(img) {
    transition: none;
  }
}
</style>
