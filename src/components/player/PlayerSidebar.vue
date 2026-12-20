<script setup lang="ts">
import { toRef, toRefs } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { computed, nextTick, reactive, watch, useTemplateRef } from 'vue'
import { useRouter } from 'vue-router'
import { useEventListener } from '@vueuse/core'
import type { Playlist } from '@/stores/player'
import { usePlayerStore } from '@/stores/player'
import { usePlayer } from '@/composables/usePlayer'
import { useI18n } from 'vue-i18n'
import {
  contentImportPlatforms,
  refreshPlatformAccountPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { useContentImportAccounts } from '@/composables/useContentImportAccounts'
import { defaultCover, isLinkedMusicPlatform } from '@/constants/music'
import {
  catalogAccountDesktop,
  refreshCatalogAccount,
} from '@/services/player/catalog-account-session'
import { firstTrackIndices } from '@/services/player/library'
import { notify } from '@/services/notification'
const { state, tracks, controller, requestPlaylistRemoval } = usePlayer()
const store = usePlayerStore()
const { t } = useI18n()
useCatalogCapabilities('platforms', 'trackCatalog')
const { accounts, accountPlatforms } = useContentImportAccounts(
  toRef(state, 'linkedProfiles')
)
// 网关确认可用后从原生内存恢复账号摘要，打开内容导入之前也能看到实际计数。
watch(
  accountPlatforms,
  (platforms, previous) => {
    if (!catalogAccountDesktop) return
    for (const platform of platforms) {
      if (!isLinkedMusicPlatform(platform) && !previous?.includes(platform))
        void refreshCatalogAccount(platform).catch(() => {})
    }
  },
  { immediate: true }
)
if (catalogAccountDesktop)
  useEventListener(window, 'focus', () => {
    void refreshPlatformAccountPlatforms(false)
  })
const router = useRouter()
const sidebarRoot = useTemplateRef<HTMLElement>('sidebarRoot')
const albums = computed(() => firstTrackIndices(tracks, 'album', true))
const indexedPlaylist = computed(
  () =>
    router.currentRoute.value.path === '/playlist' &&
    router.currentRoute.value.query.playlist === undefined
)
// 侧栏本地专辑入口按曲库索引打开。
function openPlaylist(index: number): void {
  controller()?.navigate('playlist', index)
}

// 已导入和本机自建歌单都按稳定编号导航；仅重选平台同步歌单时强制回源。
function openCustom(item: Playlist): void {
  const id = item.id
  if (!id) return
  if (
    router.currentRoute.value.path === '/playlist' &&
    router.currentRoute.value.query.playlist === id
  ) {
    if (!item.localCopy && state.imported.some(list => list.id === id))
      state.playlistReload++
    return
  }
  const path = router.resolve({
    path: '/playlist',
    query: { playlist: id },
  }).fullPath
  controller()?.navigate('playlist', state.playlistIdx, false, path)
}

// 新建本地自建歌单并立即保存，分配独立于名称与顺序的稳定地址后打开。
function createPlaylist(): void {
  const result = store.createCustomPlaylist()
  if (result.playlist) openCustom(result.playlist)
  if (!result.saved)
    notify(
      result.reason === 'limit'
        ? '本地歌单数量已达上限。'
        : '本地歌单未能保存，请检查本机存储空间或权限。',
      'error'
    )
}
// 编辑歌单后聚焦名称输入框，不重新生成侧栏 DOM。
async function rename(index: number): Promise<void> {
  state._renaming = index
  state._delPl = null
  await nextTick()
  const input =
    sidebarRoot.value?.querySelector<HTMLInputElement>('.plist-edit input')
  input?.focus()
  input?.select()
}
// 就地修改歌单名称并保存，已打开的详情和历史记录继续引用同一份歌单。
function save(index: number, event: Event): void {
  const row = (event.currentTarget as HTMLElement).closest('.plist-edit')
  const name = row?.querySelector('input')?.value.trim()
  const item = state.myLists[index]
  if (name && item?.id) {
    const result = store.renameCustomPlaylist(item.id, name)
    if (result.renamed && !result.saved)
      notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
  }
  state._renaming = -1
  controller()?.render()
}
// 删除前切换到原稿的行内确认状态，退出重命名。
function confirmDelete(item: Playlist): void {
  state._delPl = item.id ?? item.name
  state._renaming = -1
}

// 删除选中的自建歌单并同步本地存储，删除当前项后返回首页。
function remove(index: number): void {
  const item = state.myLists[index]
  if (!item?.id) return
  const opened =
    router.currentRoute.value.path === '/playlist' &&
    router.currentRoute.value.query.playlist === item.id
  const result = store.removeCustomPlaylist(item.id)
  if (!result.removed) return
  if (!result.saved)
    notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
  state._delPl = null
  state._renaming = -1
  if (opened) {
    state.customPl = null
    controller()?.navigate('home')
  } else controller()?.render()
}

// 侧栏自建歌单拖动状态，记录来源行和落点前后。
const playlistDrag = reactive({
  source: null as number | null,
  over: null as number | null,
  after: false,
})
// 开始拖动侧栏自建歌单，编辑或删除确认期间不进入拖放。
function startPlaylistDrag(event: DragEvent, index: number): void {
  if (state._renaming >= 0 || state._delPl) return
  playlistDrag.source = index
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', String(index))
  }
}
// 按目标行中线标记歌单前插或后插，并允许浏览器触发 drop。
function overPlaylist(event: DragEvent, index: number): void {
  if (playlistDrag.source === null || playlistDrag.source === index) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  playlistDrag.over = index
  playlistDrag.after = event.clientY - rect.top > rect.height / 2
}
// 取消拖动或离开时清除全部落点标记。
function endPlaylistDrag(): void {
  playlistDrag.source = null
  playlistDrag.over = null
  playlistDrag.after = false
}
// 完成侧栏歌单拖动排序并保存，失败时给出提示。
function dropPlaylist(event: DragEvent, index: number): void {
  event.preventDefault()
  if (
    playlistDrag.source === null ||
    playlistDrag.source === index ||
    playlistDrag.over !== index
  )
    return
  const result = store.moveCustomPlaylist(
    playlistDrag.source,
    index + Number(playlistDrag.after)
  )
  endPlaylistDrag()
  if (!result.moved) return
  if (!result.saved)
    notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
  controller()?.render()
}
// 侧栏增删行也会改变选中项的位置，待 DOM 更新后重新测量滑动高亮。
watch(
  () => [
    state.myLists.length,
    state.imported,
    state.customPl?.id ?? state.customPl?.name,
    state._renaming,
    state._delPl,
  ],
  () => {
    state._pageKey = ''
    controller()?.render()
  },
  { flush: 'post' }
)
const { page, customPl, playlistIdx, myLists, _renaming, _delPl, imported } =
  toRefs(state)
</script>

<template>
  <!-- 原稿迁移区：结构、类名、图标、文案与交互钩子直接保留。 -->
  <aside
    ref="sidebarRoot"
    class="sidebar relative flex min-h-[0] flex-col gap-[4px] overflow-hidden p-[14px_12px_14px]"
    :class="{ 'playlist-motion': state.settings.motion }"
  >
    <div
      class="side-pill pointer-events-none absolute top-[0] right-[12px] left-[12px] z-[1] h-[38px] opacity-[0]"
      data-pill
      aria-hidden="true"
    ></div>
    <div class="brand flex items-center gap-[12px] p-[6px_8px_16px]">
      <img
        class="logo"
        src="@/assets/miraiplayer.png"
        width="40"
        height="40"
        alt=""
      />
      <div class="min-w-0">
        <b>Mirai Player</b
        ><span>{{
          state.settings.glassStyle === 'liquid'
            ? 'LIQUID EDITION'
            : 'FROSTED EDITION'
        }}</span>
      </div>
    </div>
    <BaseButton
      class="navitem on flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
      data-nav="home"
      icon="house"
    >
      {{ t('nav.home') }}
    </BaseButton>
    <BaseButton
      class="navitem flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
      data-nav="search"
      icon="search"
    >
      {{ t('nav.search') }}
    </BaseButton>
    <BaseButton
      class="navitem flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
      data-nav="library"
      data-hub="lib"
      icon="list"
    >
      {{ t('nav.library') }}<span class="count">{{ tracks.length }}</span>
    </BaseButton>
    <BaseButton
      class="navitem flex min-h-[38px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[9px_10px] text-left text-[13.5px] font-bold text-inherit"
      data-nav="connect"
      data-hub="src"
      icon="link"
    >
      {{ t('nav.connect')
      }}<span
        class="count"
        :title="
          t('nav.connectedPlatforms', {
            linked: accounts.size,
            total: accountPlatforms.length,
            available: contentImportPlatforms.length,
          })
        "
        >{{ accounts.size }}/{{ accountPlatforms.length }}</span
      >
    </BaseButton>
    <div
      class="side-label side-mini-label flex items-center justify-between p-[12px_10px_6px] pr-[6px] text-[10.5px] font-extrabold tracking-[.12em] opacity-[.55]"
    >
      <span>{{ t('nav.myPlaylists') }}</span><BaseButton
        class="newpl-btn inline-flex min-h-[22px] items-center gap-1 rounded-full p-[3px_9px] text-[10.5px] font-extrabold [&>svg]:size-3"
        data-newpl
        type="button"
        icon="plus"
        @click="createPlaylist"
        >{{ t('nav.newPlaylist') }}</BaseButton
      >
    </div>
    <div
      data-sidebar-lists
      :data-index-selection="indexedPlaylist || undefined"
    >
      <BaseButton
        v-for="index in albums"
        :key="index"
        class="plist flex min-h-[40px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[7px_10px] text-left text-[13px] font-semibold text-inherit"
        :class="{
          on:
            indexedPlaylist &&
            tracks[playlistIdx]?.album === tracks[index]!.album,
        }"
        @click="openPlaylist(index)"
        ><img
          decoding="async"
          loading="lazy"
          :src="tracks[index]!.cover"
          alt=""
        /><span>{{ tracks[index]!.album }}</span></BaseButton
      >
    </div>
    <div>
      <template
        v-for="(item, index) in myLists"
        :key="item.id ?? index"
      >
        <div
          v-if="_renaming === index"
          class="plist-edit flex items-center gap-[5px] p-[3px_2px]"
        >
          <input
            type="text"
            :value="item.name"
            maxlength="30"
            aria-label="歌单名称"
            @keydown.stop.enter="save(index, $event)"
            @keydown.stop.esc="_renaming = -1"
          /><BaseButton
            class="pl-mini min-h-[26px] flex-none cursor-pointer rounded-full p-[4px_10px] text-[11px] font-extrabold"
            @click="save(index, $event)"
            >保存</BaseButton
          ><BaseButton
            class="pl-mini min-h-[26px] flex-none cursor-pointer rounded-full p-[4px_10px] text-[11px] font-extrabold"
            @click="_renaming = -1"
            >取消</BaseButton
          >
        </div>
        <div
          v-else-if="_delPl === (item.id ?? item.name)"
          class="plist-confirm flex items-center gap-[6px] rounded-[11px] p-[6px_8px]"
        >
          <span
            class="cf-txt min-w-[0] flex-1 overflow-hidden text-[12px] font-bold text-ellipsis whitespace-nowrap"
            >删除「{{ item.name }}」？</span
          ><BaseButton
            class="pl-mini danger min-h-[26px] flex-none cursor-pointer rounded-full p-[4px_10px] text-[11px] font-extrabold"
            @click="remove(index)"
            >删除</BaseButton
          ><BaseButton
            class="pl-mini min-h-[26px] flex-none cursor-pointer rounded-full p-[4px_10px] text-[11px] font-extrabold"
            @click="_delPl = null"
            >取消</BaseButton
          >
        </div>
        <div
          v-else
          class="plist-row flex items-center gap-[2px]"
          :class="{
            dragging: playlistDrag.source === index,
            'drop-before':
              playlistDrag.over === index && !playlistDrag.after,
            'drop-after': playlistDrag.over === index && playlistDrag.after,
          }"
          draggable="true"
          @dragstart="startPlaylistDrag($event, index)"
          @dragover="overPlaylist($event, index)"
          @dragleave="playlistDrag.over = null"
          @dragend="endPlaylistDrag"
          @drop="dropPlaylist($event, index)"
        >
          <BaseButton
            class="plist flex min-h-[40px] w-full items-center gap-[10px] rounded-[11px] border-none bg-transparent p-[7px_10px] text-left text-[13px] font-semibold text-inherit"
            :data-custom="item.id ?? item.name"
            :class="{
              on: page === 'playlist' && item.id && customPl?.id === item.id,
            }"
            @click="openCustom(item)"
            ><span
              class="pl-grip pointer-events-none grid w-[9px] flex-none place-items-center opacity-[.32]"
              aria-hidden="true"
              ><svg
                viewBox="0 0 24 24"
                class="size-3.5"
                fill="currentColor"
              >
                <circle
                  cx="9"
                  cy="6"
                  r="1.6"
                />
                <circle
                  cx="15"
                  cy="6"
                  r="1.6"
                />
                <circle
                  cx="9"
                  cy="12"
                  r="1.6"
                />
                <circle
                  cx="15"
                  cy="12"
                  r="1.6"
                />
                <circle
                  cx="9"
                  cy="18"
                  r="1.6"
                />
                <circle
                  cx="15"
                  cy="18"
                  r="1.6"
                /></svg></span
            ><img
              draggable="false"
              decoding="async"
              loading="lazy"
              :src="item.cover || defaultCover"
              alt=""
            /><span>{{ item.name }}</span></BaseButton
          ><span class="pl-acts hidden flex-none gap-[4px] pr-[2px]"
            ><BaseButton
              class="pl-act grid h-[26px] w-[26px] cursor-pointer place-items-center rounded-[8px] p-0 text-white"
              :aria-label="'重命名歌单 ' + item.name"
              title="重命名"
              icon="pencil"
              @click.stop="rename(index)"
            />
            ><BaseButton
              class="pl-act grid h-[26px] w-[26px] cursor-pointer place-items-center rounded-[8px] p-0 text-white"
              :aria-label="'删除歌单 ' + item.name"
              title="删除"
              icon="trash-2"
              @click.stop="confirmDelete(item)"
            />
            ></span
          >
        </div>
      </template>
      <!-- 已导入歌单：移除按钮与打开按钮并列，键盘聚焦或触屏时也能操作。 -->
      <div
        v-for="item in imported"
        :key="item.id"
        class="plist-row flex items-center gap-0.5 max-[641px]:hidden"
      >
        <BaseButton
          class="plist flex min-h-10 items-center gap-2.5 rounded-[11px] border-none bg-transparent px-2.5 py-1.75 text-left text-[13px] font-semibold text-inherit"
          :data-custom="item.id"
          :class="{ on: page === 'playlist' && customPl?.id === item.id }"
          @click="openCustom(item)"
        >
          <img
            decoding="async"
            loading="lazy"
            :src="item.cover || defaultCover"
            alt=""
          />
          <span>{{ item.name }}</span>
        </BaseButton>
        <BaseButton
          v-if="item.id && requestPlaylistRemoval"
          class="pl-act z-2 mr-0.5 grid size-6.5 shrink-0 cursor-pointer place-items-center rounded-lg p-0 text-white hover:text-rose-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/85"
          icon="trash-2"
          :aria-label="t('playlist.removeNamed', { name: item.name })"
          :title="t('playlist.remove')"
          aria-haspopup="dialog"
          @click="requestPlaylistRemoval(item.id)"
        />
      </div>
    </div>
    <!-- 桌面功能在系统托盘；账号头像与设置统一在右上标题栏。 -->
  </aside>
</template>

<style scoped>
/* 精细指针按行显露操作，保留键盘可达性，触屏直接显示。 */
@media (hover: hover) and (pointer: fine) {
  .plist-row:not(:hover, :focus-within) > .pl-act {
    pointer-events: none;
    opacity: 0;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .playlist-motion .plist-row > .pl-act {
    transition:
      opacity 150ms ease,
      color 150ms ease;
  }
}
.plist-row.dragging {
  opacity: 0.35;
}
.plist-row.drop-before {
  box-shadow: inset 0 2px 0 rgb(255 255 255 / 85%);
}
.plist-row.drop-after {
  box-shadow: inset 0 -2px 0 rgb(255 255 255 / 85%);
}
</style>
