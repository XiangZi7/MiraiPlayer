<script setup lang="ts">
import { computed, nextTick, reactive, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { getNeteasePodcastPrograms, getNeteasePodcasts, type PodcastPage, type PodcastProgramPage } from '@/api/podcasts'
import BaseButton from '@/components/ui/BaseButton.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import { usePlayer } from '@/composables/usePlayer'
import { defaultCover } from '@/services/player/catalog'
import { usePlayerStore } from '@/stores/player'
import { formatTime } from '@/utils/format'

const { state, controller } = usePlayer()
const { registerCatalogTracks } = usePlayerStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const heading = useTemplateRef<HTMLElement>('heading')
const podcastId = computed(() => typeof route.params.podcastId === 'string' ? route.params.podcastId : '')
const view = reactive({
  // 详情关闭后回到之前浏览的目录页。
  catalogPage: 1,
  // 节目页使用与播客绑定的页码。
  programPage: 1,
  // 当前加载完成的公开目录或节目。
  result: null as PodcastPage | PodcastProgramPage | null,
  // 当前显示区的加载及可恢复失败状态。
  phase: 'loading' as 'loading' | 'ready' | 'failed',
  // 重试时保持当前位置。
  retry: 0,
})
const programs = computed(() => view.result && 'podcast' in view.result ? view.result : null)
const catalog = computed(() => view.result && !('podcast' in view.result) ? view.result : null)
const number = computed({
  get: () => podcastId.value ? view.programPage : view.catalogPage,
  // 手动翻页只改变当前目录类型。
  set: value => { if (podcastId.value) view.programPage = value; else view.catalogPage = value },
})
const date = computed(() => new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }))

// 更换播客时从节目第一页开始，目录浏览的位置继续保留。
watch(podcastId, () => { view.programPage = 1 }, { flush: 'sync' })

// 旧页面和页码的网络结果不得更新当前可见节目。
watch([() => route.name, podcastId, number, () => view.retry], async ([page, id, index], previous, onCleanup) => {
  if (page !== 'podcasts') return
  const request = new AbortController()
  onCleanup(() => request.abort())
  view.phase = 'loading'
  view.result = null
  try {
    const result = id
      ? await getNeteasePodcastPrograms(id, index, request.signal)
      : await getNeteasePodcasts(index, request.signal)
    if (request.signal.aborted) return
    if (result.platform !== 'netease' || result.pageNum !== index || !Array.isArray(result.items) ||
      (id && (!('podcast' in result) || result.podcast.id !== id))) throw new Error('播客列表与当前页面不一致。')
    view.result = result
    view.phase = 'ready'
    if (previous?.[1] !== id && id) {
      await nextTick()
      if (!request.signal.aborted) heading.value?.focus({ preventScroll: true })
    }
  } catch {
    if (!request.signal.aborted) view.phase = 'failed'
  }
}, { immediate: true })

// 跟随同源公开播客编号，进入详情或返回目录。
function openPodcast(id = ''): void {
  void router.push({ name: 'podcasts', params: id ? { podcastId: id } : {} })
}

// 把本页可请求点播的节目按平台原序接入同一音乐队列。
function playProgram(id: string): void {
  const items = programs.value?.items.flatMap(item => item.track?.platform === 'netease' ? [{ id: item.id, track: item.track }] : []) ?? []
  const start = items.findIndex(item => item.id === id)
  if (start < 0) return
  const queue = registerCatalogTracks(items.map(item => item.track))
  if (queue[start] !== undefined) controller()?.playTracks(queue, queue[start])
}
</script>

<template>
  <div class="page-panel hidden" data-panel="podcasts">
    <header class="pg-head flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 ref="heading" tabindex="-1" class="break-words">{{ programs?.podcast.title || t('podcasts.title') }}</h3>
        <p>{{ programs?.podcast.creator || t('podcasts.featured') }}</p>
      </div>
      <BaseButton v-if="podcastId" class="imp-pick min-h-8 rounded-full px-3 text-xs" @click="openPodcast()">{{ t('podcasts.backToDirectory') }}</BaseButton>
    </header>
    <Transition name="podcast-content" mode="out-in" :css="state.settings.motion">
      <div v-if="view.phase !== 'ready'" :key="view.phase" class="grid min-h-48 place-items-center text-center text-[13px]">
        <p v-if="view.phase === 'loading'" role="status">{{ t('podcasts.loading') }}</p>
        <div v-else class="grid justify-items-center gap-3">
          <p class="text-white/70">{{ t('podcasts.failed') }}</p>
          <BaseButton class="imp-pick min-h-8 rounded-full px-3 text-xs" @click="view.retry++">{{ t('common.reload') }}</BaseButton>
        </div>
      </div>
      <div v-else-if="programs" key="programs" class="mt-4">
        <p v-if="programs.podcast.description" class="mb-4 line-clamp-4 whitespace-pre-line text-[13px] text-white/70">{{ programs.podcast.description }}</p>
        <div v-if="programs.items.length" class="grid gap-2" :aria-label="t('podcasts.programs')">
          <article v-for="item in programs.items" :key="item.id"
            class="podcast-row flex flex-wrap items-center gap-3 rounded-[13px] border border-white/10 px-3 py-2.5">
            <div class="min-w-0 flex-1 basis-40">
              <strong class="block truncate text-[13px]" :title="item.title">{{ item.title }}</strong>
              <p class="mt-1 mb-0 text-xs text-white/60">
                {{ [item.publishedAt ? date.format(item.publishedAt) : '', item.durationMs ? formatTime(item.durationMs / 1000) : ''].filter(Boolean).join(' · ') }}
              </p>
            </div>
            <BaseButton v-if="item.track" class="imp-pick min-h-8 rounded-full px-3 text-xs"
              :aria-label="t('podcasts.playProgram', { title: item.title })" @click="playProgram(item.id)">{{ t('playback.play') }}</BaseButton>
            <a v-else :href="item.sourceUrl" target="_blank" rel="noopener noreferrer"
              class="rounded-full px-3 py-2 text-xs focus-visible:outline-2">{{ t('podcasts.openOnNetease') }}</a>
          </article>
        </div>
        <p v-else class="grid min-h-32 place-items-center text-sm text-white/65">{{ t('podcasts.emptyPrograms') }}</p>
      </div>
      <div v-else-if="catalog" key="catalog" class="mt-4">
        <div v-if="catalog.items.length" class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,250px),1fr))] gap-2" :aria-label="t('podcasts.popular')">
          <BaseButton v-for="item in catalog.items" :key="item.id" class="podcast-row flex min-h-[72px] min-w-0 items-center gap-3 rounded-[13px] border border-white/10 p-2.5 text-left"
            :title="item.title" @click="openPodcast(item.id)">
            <img :src="item.coverUrl || defaultCover" alt="" loading="lazy" decoding="async" class="size-12 shrink-0 rounded-lg object-cover" />
            <div class="min-w-0">
              <strong class="block truncate text-[13px]">{{ item.title }}</strong>
              <span class="mt-1 block truncate text-xs text-white/60">{{ [item.creator, item.category].filter(Boolean).join(' · ') }}</span>
            </div>
          </BaseButton>
        </div>
        <p v-else class="grid min-h-32 place-items-center text-sm text-white/65">{{ t('podcasts.emptyDirectory') }}</p>
      </div>
    </Transition>
    <PaginationBar v-if="view.result" v-model:current="number" :page-key="'podcast:' + podcastId" :unit="podcastId ? '条节目' : '部播客'" mode="cursor"
      :has-next="view.result.hasMore && number < 1000" />
  </div>
</template>

<style scoped>
.podcast-row { background: rgb(255 255 255 / 5%); }
button.podcast-row:hover { background: rgb(255 255 255 / 10%); }
:global(.liquid-win .podcast-row) { background: linear-gradient(145deg, #ffffff1a, #ffffff07); }
@media (prefers-reduced-motion: no-preference) {
  .podcast-content-enter-active, .podcast-content-leave-active { transition: opacity 180ms ease; }
  .podcast-content-enter-from, .podcast-content-leave-to { opacity: 0; }
}
</style>
