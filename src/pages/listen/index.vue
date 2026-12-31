<script setup lang="ts">
import {
  computed,
  onActivated,
  onDeactivated,
  onMounted,
  onUnmounted,
  reactive,
  shallowRef,
  watch,
} from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import { usePlayer } from '@/composables/usePlayer'
import { usePlayerStore } from '@/stores/player'
import { notify } from '@/services/notification'
import { notifyPlaylistFailure } from '@/services/player/playlist-feedback'
import { appleSession, logoutApple } from '@/services/player/apple-music'
import { podcast, primePodcast, speeds } from '@/services/player/podcast'
import { httpGet, httpPost } from '@/utils/http'
import { formatTime } from '@/utils/format'
import {
  countries,
  directory,
  episodes,
  feedUrl,
  netease,
  parseLink,
  playlist,
  sources,
  sourceTrack,
  type Row,
  type Source,
  type Subscription,
  type View,
} from '@/pages/listen/directory'

const { controller, state, tracks } = usePlayer()
const store = usePlayerStore()
const key = 'mirai.podcast.subscriptions.v1'
const size = 20
const rateOptions = speeds.map(speed => ({
  label: speed + '×',
  value: String(speed),
}))
const types = [
  { value: 'song', label: '歌曲' },
  { value: 'album', label: '专辑' },
]
const ui = reactive({
  /** 独立来源与地区，不改写顶栏搜索。 */
  source: 'podcast' as Source,
  /** 当前商店。 */
  country: 'cn',
  /** 苹果音乐目录查询类型。 */
  type: 'song',
  /** 用户输入的节目名或公开链接。 */
  term: '',
  /** 内容请求状态。 */
  loading: false,
  /** 歌单正在写入本机。 */
  saving: false,
  /** 正在退出第三方会话。 */
  leaving: false,
  /** 页面中的可见页码。 */
  page: 1,
  /** 上次目录页码。 */
  previous: 1,
  /** 公开节目订阅，仅保留稳定路径和最新单集编号。 */
  subscriptions: [] as Subscription[],
  /** 服务端公开能力，未配置时仍支持目录。 */
  apple: false,
  /** 官方授权页面地址。 */
  site: 'https://www.ximalaya.com/',
  /** 仅在用户打开获批的喜马拉雅 H5 时创建隔离页面。 */
  showPartner: false,
  /** 等待合作页面加载完成。 */
  partnerLoading: false,
  /** 失败时可返回原站核对节目是否公开。 */
  fallback: '',
  /** 区分同名查询的内容切换。 */
  revision: 0,
})
// 大型 RSS 只按页展示，切换来源即释放上个节目的临时地址。
const view = shallowRef<View>()
let previous: View | undefined
let operation: AbortController | undefined
let refresh: AbortController | undefined
let timer: number | undefined
let initialized = false
const current = computed(() => tracks[state.idx])
const isMusic = computed(() => ui.source === 'music')
const results = computed(
  () => view.value?.items.slice((ui.page - 1) * size, ui.page * size) ?? []
)
const pages = computed(() => Math.ceil((view.value?.items.length || 0) / size))
const followed = computed(() =>
  ui.subscriptions.some(item => item.feed === view.value?.show?.feed)
)
const placeholder = computed(() =>
  isMusic.value
    ? '搜索歌曲、专辑或粘贴 Apple Music 链接'
    : ui.source === 'ximalaya'
      ? '搜索公开节目或粘贴喜马拉雅专辑链接'
      : '搜索播客或粘贴公开 RSS、节目链接'
)
const featured = computed(() =>
  ui.source === 'ximalaya'
    ? ui.subscriptions.filter(item =>
        new URL(item.feed).hostname.endsWith('.ximalaya.com')
      )
    : ui.subscriptions
)

// 订阅只接收本地已验证的公开路径，损坏记录不阻塞其他来源。
function restore(): void {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(rows))
      ui.subscriptions = rows
        .filter(
          item =>
            item &&
            typeof item.title === 'string' &&
            typeof item.feed === 'string' &&
            feedUrl(item.feed) === item.feed &&
            item.feed
        )
        .map(item => ({
          id: item.feed,
          title: item.title,
          feed: item.feed,
          artist: typeof item.artist === 'string' ? item.artist : '',
          cover: typeof item.cover === 'string' ? feedUrl(item.cover) : '',
          link: typeof item.link === 'string' ? feedUrl(item.link) : '',
          seen: typeof item.seen === 'string' ? item.seen : '',
          latest: typeof item.latest === 'string' ? item.latest : '',
          checked: Number.isFinite(item.checked) ? item.checked : 0,
        }))
  } catch {
    /* 本机存储不可用时保持空列表。 */
  }
}

// 仅在写入成功后切换订阅按钮。
function persist(rows: Subscription[], quiet = false): void {
  try {
    localStorage.setItem(key, JSON.stringify(rows))
    ui.subscriptions = rows
  } catch {
    if (!quiet) notify('订阅未保存，请检查本机存储空间。', 'error')
  }
}

// 只保存节目摘要和已读位置，不把整期音频或签名链接写入本机。
function follow(): void {
  const show = view.value?.show
  if (!show?.feed) return
  const rest = ui.subscriptions.filter(item => item.feed !== show.feed)
  const seen = view.value?.items[0]?.id || ''
  if (!followed.value)
    rest.unshift({
      id: show.id,
      title: show.title,
      artist: show.artist,
      cover: show.cover,
      link: show.link,
      feed: show.feed,
      seen,
      latest: seen,
      checked: Date.now(),
    })
  persist(rest)
}

// 逐个检查到期节目，离开页面就取消，失败时保留此前的已读标识。
async function refreshSubscriptions(): Promise<void> {
  if (refresh || document.hidden) return
  const task = (refresh = new AbortController())
  try {
    for (const item of ui.subscriptions) {
      if (task.signal.aborted || document.hidden) break
      if (Date.now() - item.checked < 3600000) continue
      try {
        const result = await httpPost<{ items: { id: string }[] }>(
          '/listen/feed',
          { url: item.feed, latest: true },
          { signal: task.signal }
        )
        if (task.signal.aborted || !ui.subscriptions.includes(item)) continue
        item.latest = result.items[0]?.id || item.latest
        item.checked = Date.now()
        persist(ui.subscriptions, true)
      } catch {
        /* 单个站点不可用时仍检查后续订阅。 */
      }
    }
  } finally {
    if (refresh === task) refresh = undefined
  }
}

// 取消上次请求并隔离迟到响应，空白页和出错页仍可继续使用搜索。
function cancel(): void {
  operation?.abort()
  operation = undefined
  ui.loading = false
}

// 仅提交最后一次查询结果，保留当前目录的返回位置。
async function load(
  fetcher: (signal: AbortSignal) => Promise<View>,
  detail = false,
  paging = false
): Promise<void> {
  cancel()
  const task = (operation = new AbortController())
  ui.loading = true
  try {
    const data = await fetcher(task.signal)
    if (task.signal.aborted) return
    if (detail) {
      previous = view.value
      ui.previous = ui.page
    } else if (!paging) previous = undefined
    view.value = data
    ui.page = 1
    ui.revision++
    ui.fallback = ''
    if (data.kind === 'episodes') {
      const item = ui.subscriptions.find(row => row.feed === data.show?.feed)
      if (item) {
        item.latest = item.seen = data.items[0]?.id || item.seen
        item.checked = Date.now()
        persist(ui.subscriptions, true)
      }
    }
  } catch (error) {
    if (!task.signal.aborted)
      notify(error instanceof Error ? error.message : '节目加载失败。', 'error')
  } finally {
    if (operation === task) cancel()
  }
}

// 来源切换立即作废旧请求并重置分页。
function switchSource(value: string, reset = true): void {
  const option = sources.find(item => item.value === value)
  if (!option) return
  cancel()
  // 无凭证时大陆 iTunes 音乐关键词查询为空，公开音乐目录默认显示香港商店。
  if (reset && (value === 'music') !== isMusic.value)
    ui.country = value === 'music' ? 'hk' : 'cn'
  ui.source = option.value
  ui.page = 1
  if (reset) ui.term = ''
  ui.fallback = ''
  view.value = previous = undefined
  if (reset && value === 'netease') void load(signal => netease(signal))
  if (reset && value === 'ximalaya')
    void load(signal => directory('ximalaya', ui.country, signal))
}

// 用推荐关键词发起与输入框相同的查询。
function suggest(name: string): void {
  ui.term = name
  search()
}

// 处理关键字和分享链接，歌单与会员权限不足时保留原站入口。
function search(): void {
  const text = ui.term.trim()
  if (!text) return
  let link
  try {
    link = parseLink(text, ui.country)
  } catch (error) {
    notify(error instanceof Error ? error.message : '链接无效。', 'error')
    return
  }
  ui.fallback = ''
  if (!link) {
    const kind = isMusic.value ? ui.type : ui.source
    void load(signal => directory(kind, ui.country, signal, text))
    return
  }
  if (link.market) ui.country = link.market
  const { id = '', type, feed } = link
  switchSource(
    feed
      ? feed.includes('.ximalaya.com/')
        ? 'ximalaya'
        : 'podcast'
      : type === 'podcast'
        ? 'podcast'
        : 'music',
    false
  )
  ui.fallback = link.link || ''
  const row = {
    id: id || feed || '',
    title: 'Apple Music',
    feed,
    link: link.link,
  }
  if (feed) void load(signal => episodes(row, signal))
  else if (type === 'playlist')
    void load(signal => playlist(row, ui.country, false, signal))
  else if (type === 'podcast')
    void load(async signal => {
      const show = (await directory(type, ui.country, signal, '', id)).items[0]
      if (!show?.feed) throw new Error('此节目没有公开订阅地址。')
      return episodes(show, signal)
    })
  else
    void load(async signal => {
      const songs = await directory('song', ui.country, signal, '', id)
      return {
        ...songs,
        title: type === 'album' ? 'Apple Music 专辑' : 'Apple Music',
      }
    })
}

// 官方合作页面自行处理登录和会员权限。避免与主播放器同时发声。
function openPartner(): void {
  controller()?.dispatch({ type: 'pause' })
  ui.partnerLoading = true
  ui.showPartner = true
}
// 系统媒体键重新启动主播放器时立即卸载合作页面。
watch(
  () => state.playing,
  playing => {
    if (playing) ui.showPartner = false
  }
)

// 在原平台打开节目或账号页，拒绝非平台域和非 HTTPS 跳转。
async function openSite(link?: string): Promise<void> {
  if (!link) return
  try {
    const url = new URL(link)
    if (
      url.protocol !== 'https:' ||
      !/^(?:music\.apple\.com|podcasts\.apple\.com|music\.163\.com|[\w.-]+\.ximalaya\.com)$/.test(
        url.hostname
      )
    )
      throw new Error()
    if (isTauri()) await openUrl(url.href)
    else window.open(url.href, '_blank', 'noopener,noreferrer')
  } catch {
    notify('无法打开平台页面。', 'error')
  }
}

// 收藏和点播使用相同的稳定编号与曲目映射。
function register(rows: Row[]): number[] {
  if (view.value?.kind === 'programs')
    return store.registerCatalogTracks(
      rows.flatMap(row => (row.track ? [row.track] : []))
    )
  return store.registerListeningTracks(
    rows.map(row => sourceTrack(row, view.value?.show))
  )
}

// 用本机歌单存放完整的可用目录曲目，只有持久化成功后才显示完成。
async function saveList(): Promise<void> {
  const data = view.value
  if (!data?.items.length || ui.saving) return
  ui.saving = true
  try {
    const saved = await store.createCustomPlaylist(
      register(data.items),
      data.title
    )
    if (!saved.playlist) notifyPlaylistFailure(saved.reason)
    else
      notify(
        '已保存到「' +
          saved.playlist.name +
          '」，共 ' +
          saved.playlist.count +
          ' 首' +
          (saved.skipped ? '，跳过 ' + saved.skipped + ' 项' : '')
      )
  } finally {
    ui.saving = false
  }
}

// 识别当前播放行，保留点击暂停和取消加载的能力。
function selected(item: Row): boolean {
  if (view.value?.kind === 'programs')
    return (
      !!item.track &&
      current.value?.catalog?.platform === 'netease' &&
      item.track.id === current.value.catalog.id
    )
  return (
    ['episodes', 'songs'].includes(view.value?.kind || '') &&
    current.value?.listening?.id === item.id
  )
}

// 登录在单独的 SDK 页面完成，取消时不自动继续点播。
function login(): void {
  appleSession.mounted = appleSession.visible = true
}

// 切换账号前停止 Apple 音源，其他平台照常播放。
async function logout(): Promise<void> {
  ui.leaving = true
  if (current.value?.listening?.kind === 'apple')
    controller()?.dispatch({ type: 'pause' })
  try {
    await logoutApple()
    switchSource('music')
  } catch {
    notify('退出未完成，请稍后重试。', 'error')
  } finally {
    ui.leaving = false
  }
}

// 行操作与真实授权、播放和节目可用状态一致。
function rowAction(item: Row): string {
  const kind = view.value?.kind
  if (selected(item) && state.audioLoading) return '取消'
  if (selected(item) && state.playing) return '暂停'
  if (
    (kind === 'songs' && !ui.apple) ||
    (kind === 'shows' && !item.feed) ||
    (kind === 'programs' && !item.track)
  )
    return '原站'
  if (kind === 'songs' && !appleSession.authorized) return '登录'
  return kind && ['songs', 'episodes', 'programs'].includes(kind)
    ? '播放'
    : '查看'
}

// 目录下钻与播放共用行按钮，音乐播放须由已授权的 SDK 执行。
function choose(item: Row, position: number): void {
  const kind = view.value?.kind
  if (kind === 'shows' || !kind) {
    if (!item.feed) {
      void openSite(item.link)
      return
    }
    ui.fallback = item.link || ''
    void load(signal => episodes(item, signal), true)
  } else if (kind === 'albums')
    void load(
      async signal => ({
        ...(await directory('song', ui.country, signal, '', item.id)),
        show: item,
        title: item.title,
      }),
      true
    )
  else if (kind === 'stations') void load(signal => netease(signal, item), true)
  else if (kind === 'library')
    void load(signal => playlist(item, ui.country, true, signal), true)
  else {
    if (kind === 'songs' && !appleSession.authorized) {
      if (ui.apple) login()
      else void openSite(item.link || 'https://music.apple.com/')
      return
    }
    if (selected(item)) {
      controller()?.dispatch({ type: 'toggle' })
      return
    }
    if (kind === 'programs' && !item.track) {
      void openSite(item.sourceUrl)
      return
    }
    const program = kind === 'programs'
    const rows = program
      ? results.value.filter(row => row.track)
      : results.value
    if (kind === 'episodes') primePodcast(rows)
    controller()?.playOrderedTracks(
      register(rows),
      program ? rows.indexOf(item) : position
    )
  }
}

// 返回原搜索结果，直接打开链接的详情返回订阅列表。
function back(): void {
  cancel()
  ui.fallback = ''
  view.value = previous
  previous = undefined
  ui.page = ui.previous
  ui.revision++
}

// 网易云按接口翻页，其他来源只切换可见行，不重复下载订阅。
function turn(delta: number): void {
  const page = view.value
  if (page?.number) {
    void load(
      signal => netease(signal, page.show, page.number! + delta),
      false,
      true
    )
  } else ui.page += delta
}

// 加载部署能力与到期订阅，切回缓存页面时复用已完成的结果。
function activate(): void {
  if (timer !== undefined) return
  if (!initialized) {
    initialized = true
    restore()
    void httpGet<{ apple: boolean; ximalaya: string }>('/listen/capabilities')
      .then(data => {
        ui.apple = data.apple
        if (/^https:\/\/[a-z0-9.-]+\.ximalaya\.com\//i.test(data.ximalaya))
          ui.site = data.ximalaya
      })
      .catch(() => {
        initialized = false
      })
  }
  void refreshSubscriptions()
  timer = window.setInterval(refreshSubscriptions, 3600000)
}

// 页面离开后停止刷新，不打断由主播放器接管的媒体。
function deactivate(): void {
  ui.showPartner = false
  cancel()
  refresh?.abort()
  refresh = undefined
  clearInterval(timer)
  timer = undefined
}
onMounted(activate)
onActivated(activate)
onDeactivated(deactivate)
onUnmounted(deactivate)
</script>

<template>
  <div
    class="page-panel hidden"
    data-panel="listen"
  >
    <section
      class="listen-page flex min-w-0 flex-col gap-4"
      aria-label="播客与音乐"
    >
      <header
        class="np-safe-header flex flex-wrap items-center justify-between gap-3"
      >
        <h2 class="m-0 text-2xl font-extrabold">播客与音乐</h2>
        <SlidingTabs
          class="sort-seg inline-flex flex-wrap gap-[3px] rounded-full p-[3px]"
          kind="segment"
          role="group"
          aria-label="收听来源"
          arrow-navigation
          :model-value="ui.source"
          :options="sources"
          @update:model-value="switchSource"
        />
      </header>
      <div
        v-if="ui.source !== 'netease'"
        class="listen-box"
      >
        <form
          class="flex min-w-0 flex-wrap items-center gap-2"
          @submit.prevent="search"
        >
          <input
            v-model="ui.term"
            class="min-w-0 flex-[1_1_170px]"
            type="search"
            :placeholder="placeholder"
            :aria-label="placeholder"
            maxlength="2048"
            autocomplete="off"
          />
          <BaseChoiceMenu
            v-if="isMusic"
            label="查询类型"
            :options="types"
            :value="ui.type"
            :motion="state.settings.motion"
            @select="ui.type = $event"
          />
          <BaseChoiceMenu
            label="商店地区"
            :options="countries"
            :value="ui.country"
            :motion="state.settings.motion"
            @select="ui.country = $event"
          />
          <BaseButton
            v-if="ui.loading"
            class="pill"
            icon="x"
            @click="cancel"
            >取消</BaseButton
          >
          <BaseButton
            v-else
            class="pill primary"
            icon="search"
            type="submit"
            :disabled="!ui.term.trim()"
            >搜索</BaseButton
          >
        </form>
        <div class="tools mt-3">
          <template v-if="isMusic">
            <template v-if="appleSession.authorized">
              <BaseButton
                class="pill"
                icon="list-music"
                @click="
                  load(signal =>
                    playlist(
                      { id: '', title: '我的 Apple Music 歌单' },
                      ui.country,
                      true,
                      signal
                    )
                  )
                "
                >我的歌单</BaseButton
              >
              <BaseButton
                class="pill"
                icon="log-out"
                :loading="ui.leaving"
                @click="logout"
                >退出授权</BaseButton
              >
            </template>
            <BaseButton
              v-else-if="ui.apple"
              class="pill"
              icon="music"
              @click="login"
              >登录 Apple Music</BaseButton
            >
            <span class="hint">{{
              appleSession.authorized
                ? '播放范围以账号订阅和地区为准。'
                : ui.apple
                  ? '登录后可访问资料库和订阅播放。'
                  : '当前可搜索并保存曲目，登录和站内播放需要配置 MusicKit。'
            }}</span>
            <BaseButton
              class="pill"
              icon="link"
              @click="openSite(ui.fallback || 'https://music.apple.com/')"
              >打开 Apple Music</BaseButton
            >
          </template>
          <template v-else>
            <span class="hint">{{
              ui.source === 'ximalaya'
                ? '收录发布者公开分发的播客。会员和有声书请前往喜马拉雅。'
                : '可直接粘贴 Apple 播客、喜马拉雅专辑或公开 RSS 地址。'
            }}</span>
            <BaseButton
              v-if="
                ui.source === 'ximalaya' &&
                ui.site !== 'https://www.ximalaya.com/'
              "
              class="pill"
              icon="radio"
              @click="openPartner"
              >喜马拉雅会员与有声书</BaseButton
            >
            <BaseButton
              v-if="ui.source === 'ximalaya'"
              class="pill"
              icon="link"
              @click="openSite(ui.fallback || view?.show?.link || ui.site)"
              >喜马拉雅官网</BaseButton
            >
            <BaseChoiceMenu
              v-if="
                view?.kind === 'episodes' ||
                current?.listening?.kind === 'podcast'
              "
              label="播客倍速"
              :options="rateOptions"
              :value="String(podcast.speed)"
              :motion="state.settings.motion"
              @select="podcast.speed = Number($event)"
            />
          </template>
        </div>
      </div>
      <Transition
        name="listen"
        mode="out-in"
      >
        <div
          v-if="ui.loading"
          class="empty"
          role="status"
        >
          <BaseButton
            loading
            class="inline-flex items-center gap-2"
            >正在加载</BaseButton
          >
          <BaseButton
            v-if="ui.source === 'netease'"
            class="pill"
            @click="cancel"
            >取消</BaseButton
          >
        </div>
        <div
          v-else-if="view"
          :key="ui.revision + '-' + ui.page"
        >
          <div class="tools mb-3">
            <BaseButton
              class="pill"
              icon="chevron-left"
              @click="back"
              >返回</BaseButton
            >
            <h3
              class="m-0 min-w-0 flex-1 truncate text-base font-extrabold"
              :title="view.title"
            >
              {{ view.title }}
            </h3>
            <span
              v-if="!view.number"
              class="hint"
              >{{ view.items.length }}
              {{
                view.kind === 'episodes'
                  ? '期'
                  : view.kind === 'songs'
                    ? '首'
                    : '项'
              }}</span
            >
            <BaseButton
              v-if="view.kind === 'episodes'"
              class="pill"
              :icon="followed ? 'check' : 'plus'"
              :aria-pressed="followed"
              @click="follow"
              >{{ followed ? '已订阅' : '订阅' }}</BaseButton
            >
            <BaseButton
              v-if="view.kind === 'songs' && view.items.length"
              class="pill"
              icon="list-plus"
              :loading="ui.saving"
              @click="saveList"
              >保存为歌单</BaseButton
            >
            <BaseButton
              v-if="view.show?.link"
              class="pill"
              icon="link"
              @click="openSite(view.show.link)"
              >原站</BaseButton
            >
          </div>
          <div
            v-if="!view.items.length"
            class="empty"
          >
            {{
              view.kind === 'episodes'
                ? '发布者还没有提供可用的公开音频。'
                : '没有可显示的结果，请更换关键词或地区。'
            }}
          </div>
          <div
            v-else
            class="rows"
          >
            <div
              v-for="(item, i) in results"
              :key="item.id + '-' + i"
              class="media-row flex min-w-0 items-center"
              :class="{ selected: selected(item) }"
            >
              <BaseButton
                class="media-main flex min-w-0 flex-1 items-center gap-3 text-left"
                @click="choose(item, i)"
              >
                <CoverThumbnail
                  class="size-11 shrink-0 rounded-[10px] object-cover"
                  loading="lazy"
                  alt=""
                  :src="item.cover || item.coverUrl || view.show?.cover || ''"
                  :size="44"
                />
                <span class="min-w-0 flex-1">
                  <strong
                    class="block truncate font-bold"
                    :title="item.title"
                    >{{ item.title }}</strong
                  >
                  <span class="hint mt-1 block truncate"
                    >{{
                      item.artist ||
                      item.creator ||
                      view.show?.artist ||
                      view.title
                    }}
                    <span
                      v-if="
                        view.kind === 'episodes' &&
                        state.settings.rememberPlayback &&
                        podcast.progress.has(item.id)
                      "
                    >
                      · 续听
                      {{ formatTime(podcast.progress.get(item.id)!) }}</span
                    >
                  </span>
                </span>
                <span
                  v-if="item.durationMs"
                  class="hint tabular-nums"
                  >{{ formatTime(item.durationMs / 1000) }}</span
                >
                <span class="hint">{{ rowAction(item) }}</span>
              </BaseButton>
              <BaseButton
                v-if="item.link || item.sourceUrl"
                class="external"
                icon="link"
                :aria-label="'在原站打开' + item.title"
                @click="openSite(item.link || item.sourceUrl)"
              />
            </div>
          </div>
          <nav
            v-if="pages > 1 || view.number"
            class="tools mt-3 justify-center"
            aria-label="结果翻页"
          >
            <BaseButton
              class="pill"
              icon="chevron-left"
              :disabled="(view.number || ui.page) <= 1"
              @click="turn(-1)"
              >上一页</BaseButton
            >
            <span class="hint"
              >{{ view.number || ui.page }}
              {{ view.number ? '' : ' / ' + pages }}</span
            >
            <BaseButton
              class="pill"
              icon="chevron-right"
              :disabled="view.number ? !view.hasMore : ui.page >= pages"
              @click="turn(1)"
              >下一页</BaseButton
            >
          </nav>
        </div>
        <div
          v-else-if="isMusic"
          key="music"
          class="empty"
        >
          <strong>Apple Music</strong>
          <span class="hint">搜索歌曲和专辑，或粘贴公开歌单链接导入本机。</span>
        </div>
        <div
          v-else-if="ui.source === 'netease'"
          key="netease"
          class="empty"
        >
          <BaseButton
            class="pill"
            icon="refresh-cw"
            @click="switchSource('netease')"
            >加载网易云播客</BaseButton
          >
        </div>
        <div
          v-else
          key="subscriptions"
        >
          <h3 class="mb-3 text-base font-bold">我的订阅</h3>
          <div
            v-if="featured.length"
            class="rows"
          >
            <BaseButton
              v-for="show in featured"
              :key="show.feed"
              class="media-main media-row flex w-full items-center gap-3 text-left"
              @click="choose(show, 0)"
            >
              <CoverThumbnail
                class="size-12 rounded-[10px] object-cover"
                :src="show.cover || ''"
                :size="48"
                loading="lazy"
                alt=""
              />
              <span class="min-w-0 flex-1 truncate">{{ show.title }}</span>
              <span class="hint">{{
                show.latest !== show.seen ? '有更新' : '查看节目'
              }}</span>
            </BaseButton>
          </div>
          <div
            v-else
            class="empty"
          >
            <strong>发现喜欢的节目</strong>
            <span class="hint"
              >订阅后可以在这里查看更新，继续收听上次的单集。</span
            >
            <div class="tools justify-center">
              <BaseButton
                v-for="name in ['新闻早餐', '声东击西', '科技', '历史']"
                :key="name"
                class="pill"
                @click="suggest(name)"
                >{{ name }}</BaseButton
              >
            </div>
          </div>
        </div>
      </Transition>
    </section>
    <BaseDialog
      v-model="ui.showPartner"
      labelled-by="ximalaya-partner-title"
      class="partner"
    >
      <header class="tools p-4">
        <h3
          id="ximalaya-partner-title"
          class="m-0 flex-1 text-base font-bold"
        >
          喜马拉雅
        </h3>
        <BaseButton
          class="pill"
          icon="link"
          @click="openSite(ui.site)"
          >在官网打开</BaseButton
        >
        <BaseButton
          class="pill"
          icon="x"
          aria-label="关闭喜马拉雅"
          @click="ui.showPartner = false"
        />
      </header>
      <div class="relative h-[min(72dvh,720px)]">
        <iframe
          v-if="ui.showPartner"
          class="size-full border-none"
          :src="ui.site"
          title="喜马拉雅官方合作页面"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"
          allow="autoplay; encrypted-media"
          referrerpolicy="origin"
          @load="ui.partnerLoading = false"
        />
        <div
          v-if="ui.partnerLoading"
          role="status"
          class="pointer-events-none absolute inset-0 grid place-items-center"
        >
          正在连接喜马拉雅…
        </div>
      </div>
    </BaseDialog>
  </div>
</template>

<style scoped>
.partner {
  background: rgb(28 25 37/0.94);
  backdrop-filter: blur(24px);
}
.liquid-win .partner {
  background: linear-gradient(150deg, #514466e8, #211e32ea);
  border-color: #ffffff38;
  box-shadow:
    inset 0 1px #ffffff36,
    0 20px 70px #0005;
}
.listen-page {
  padding-bottom: 22px;
  font-size: 13px;
  line-height: 1.5;
}
.listen-box,
.rows,
.empty {
  border: 1px solid #ffffff1c;
  border-radius: 19px;
  background: rgb(28 24 39/0.26);
  box-shadow: 0 6px 22px #1009280a;
  backdrop-filter: blur(17px);
}
.listen-box {
  padding: 15px;
}
.liquid-win :is(.listen-box, .rows, .empty) {
  background: linear-gradient(140deg, #ffffff1a, #130e241c);
  backdrop-filter: blur(18px) saturate(145%);
  border-color: #ffffff32;
  box-shadow:
    inset 0 1px #ffffff2b,
    0 6px 24px #0001;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.hint {
  opacity: 0.72;
  font-size: 12px;
  line-height: 1.5;
}
.tools > .hint:first-child {
  flex: 1 1 190px;
}
input {
  height: 36px;
  padding: 0 14px;
  border: 1px solid #ffffff1c;
  border-radius: 18px;
  background: #100c2429;
  color: inherit;
  font: inherit;
}
input::placeholder {
  color: inherit;
  opacity: 0.65;
}
.pill,
.external {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  border-radius: 99px;
  min-height: 32px;
  padding: 0 12px;
  font-size: 12px;
  font-weight: 700;
  background: #ffffff14;
  white-space: nowrap;
  transition:
    background-color 150ms,
    opacity 150ms;
}
.primary,
.pill[aria-pressed='true'] {
  color: #211d32;
  background: #ffffffe6;
}
.primary:hover:not(:disabled),
.pill[aria-pressed='true']:hover {
  background: white;
}
.pill:not(.primary, [aria-pressed='true']):hover:not(:disabled),
.external:hover,
.media-row:hover,
.selected {
  background-color: #ffffff21;
}
.pill:disabled {
  opacity: 0.46;
  cursor: default;
}
.external {
  padding: 8px;
  background: transparent;
  margin-right: 8px;
}
.rows {
  padding: 4px;
  min-width: 0;
}
.media-row {
  border-radius: 15px;
  transition: background-color 150ms;
}
.media-main {
  padding: 9px 12px;
  border-radius: 15px;
}
.empty {
  display: flex;
  min-height: 216px;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 22px;
  text-align: center;
}
.empty strong {
  font-size: 17px;
}
button:focus-visible,
input:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 1px;
}
.listen-enter-active,
.listen-leave-active {
  transition:
    opacity 170ms,
    transform 170ms;
}
.listen-enter-from,
.listen-leave-to {
  opacity: 0;
  transform: translateY(4px);
}
.calm .listen-page * {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .listen-page * {
    transition: none;
  }
}
@media (max-width: 800px) {
  .media-main {
    gap: 7px;
    padding: 8px;
  }
  .listen-box {
    padding: 10px;
  }
}
</style>
