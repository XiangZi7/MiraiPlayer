<script setup lang="ts">
import BaseButton from '@/components/ui/BaseButton.vue'
import {
  computed,
  nextTick,
  reactive,
  watch,
  useTemplateRef,
  toRef,
  toRefs,
} from 'vue'
import { useRouter } from 'vue-router'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { useEventListener, useMediaQuery } from '@vueuse/core'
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
import { notifyPlaylistFailure } from '@/services/player/playlist-feedback'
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
const narrow = useMediaQuery('(max-width: 640px)')
// 窄窗按宽窗的顺序列出自建和导入歌单，用来源区分同名歌单。
const compactPlaylists = computed(() => [
  ...state.myLists.map(list => ({ value: list.id, label: list.name })),
  ...state.imported.flatMap(list =>
    list.id ? [{ value: list.id, label: list.name, detail: list.source }] : []
  ),
  { value: 'new', label: t('nav.newPlaylist') },
])

// 窄窗收起侧栏列表后仍可从同一入口打开或新建歌单。
function choosePlaylist(id: string): void {
  if (id === 'new') {
    void createPlaylist()
    return
  }
  const item =
    state.myLists.find(list => list.id === id) ??
    state.imported.find(list => list.id === id)
  if (item) openCustom(item)
}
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

// 通过稳定编号绑定行内操作，跨窗口调整顺序时不改变编辑目标。
const editor = reactive({
  /** 当前重命名或确认删除的歌单编号。 */
  id: '',
  /** 正在显示的行内表单。 */
  mode: 'rename' as 'rename' | 'delete',
  /** 保存失败时保留输入名称。 */
  name: '',
  /** 防止重复提交同一操作。 */
  saving: false,
  /** 新建按钮的等待状态。 */
  creating: false,
})

// 写入成功后再打开歌单，用户已切走时不打断新的导航。
async function createPlaylist(): Promise<void> {
  if (editor.creating) return
  const path = router.currentRoute.value.fullPath
  editor.creating = true
  try {
    const result = await store.createCustomPlaylist()
    if (!result.playlist) notifyPlaylistFailure(result.reason)
    else if (router.currentRoute.value.fullPath === path)
      openCustom(result.playlist)
  } finally {
    editor.creating = false
  }
}

// 退出中的旧行立即停止响应指针和键盘，快速开关不会重复提交。
function disableOutgoingRow(element: Element): void {
  element.setAttribute('inert', '')
}

// 快速取消时 Vue 可能复用刚退出的行，立即恢复交互。
function enableIncomingRow(element: Element): void {
  element.removeAttribute('inert')
}

// 显示重命名或删除确认，默认聚焦输入框或安全的取消操作。
async function editPlaylist(
  id: string,
  name: string,
  mode: 'rename' | 'delete'
): Promise<void> {
  if (editor.saving) return
  Object.assign(editor, { id, name, mode })
  await nextTick()
  if (editor.id !== id) return
  const field = sidebarRoot.value?.querySelector<HTMLElement>(
    '[data-edit-id="' + CSS.escape(id) + '"] [data-initial-focus]'
  )
  field?.focus()
  if (field instanceof HTMLInputElement) field.select()
}

// 结束编辑后优先恢复原行焦点，删除后使用邻项或新建按钮。
async function finishEdit(id: string): Promise<void> {
  editor.id = ''
  await nextTick()
  if (editor.id) return
  const root = sidebarRoot.value
  const target =
    root?.querySelector<HTMLElement>(
      '[data-custom="' + CSS.escape(id) + '"]'
    ) ?? root?.querySelector<HTMLElement>('[data-newpl]')
  target?.focus()
}

// 保存失败时保持行内编辑状态，成功后按提交目标恢复焦点和当前页。
async function submitEdit(): Promise<void> {
  if (!editor.id || editor.saving) return
  const { id, mode, name } = editor
  const index = state.myLists.findIndex(item => item.id === id)
  if (index < 0 || (mode === 'rename' && !name.trim())) return
  editor.saving = true
  try {
    const result =
      mode === 'rename'
        ? await store.renameCustomPlaylist(id, name)
        : await store.removeCustomPlaylist(id)
    if (!result.saved) {
      notifyPlaylistFailure()
      editor.saving = false
      await nextTick()
      if (editor.id === id && document.activeElement === document.body)
        sidebarRoot.value
          ?.querySelector<HTMLElement>('[data-edit-id] [data-initial-focus]')
          ?.focus()
      return
    }
    if (
      mode === 'delete' &&
      router.currentRoute.value.path === '/playlist' &&
      router.currentRoute.value.query.playlist === id
    )
      controller()?.navigate('home')
    const neighbor = state.myLists[index] ?? state.myLists[index - 1]
    await finishEdit(mode === 'rename' ? id : (neighbor?.id ?? ''))
  } finally {
    editor.saving = false
  }
}

const playlistDrag = reactive({
  /** 当前拖动的自建歌单。 */
  source: '',
  /** 指针所在的目标歌单。 */
  over: '',
  /** 当前插入点在目标行下方。 */
  after: false,
})

// 拖动只在自建歌单间生效，传递稳定编号而非易变的行号。
function startPlaylistDrag(event: DragEvent, id: string): void {
  if (editor.id) return
  playlistDrag.source = id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
}

// 以目标行中线为界指示插入位置。
function overPlaylist(event: DragEvent, id: string): void {
  if (!playlistDrag.source || playlistDrag.source === id) return
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  playlistDrag.over = id
  playlistDrag.after = event.clientY - rect.top > rect.height / 2
}

// 结束或取消拖动，清理插入线。
function endPlaylistDrag(): void {
  playlistDrag.source = ''
  playlistDrag.over = ''
  playlistDrag.after = false
}

// 方向键和指针共用移动逻辑，保存后继续聚焦同一歌单的手柄。
async function movePlaylist(from: number, to: number): Promise<void> {
  const id = state.myLists[from]?.id
  if (!id || editor.id || to < 0 || to > state.myLists.length) return
  const focus = document.activeElement
  const result = await store.moveCustomPlaylist(from, to)
  if (!result.saved) notifyPlaylistFailure()
  if (!result.moved) return
  await nextTick()
  if (
    document.activeElement !== focus &&
    document.activeElement !== document.body
  )
    return
  const handle = sidebarRoot.value?.querySelector<HTMLElement>(
    '[data-move-id="' + CSS.escape(id) + '"]'
  )
  handle?.focus({ preventScroll: true })
  handle?.scrollIntoView({ block: 'nearest' })
}

// 按最新顺序解析拖动来源和落点，已被移除的目标不再提交。
function dropPlaylist(id: string, index: number): void {
  const source = state.myLists.findIndex(
    item => item.id === playlistDrag.source
  )
  if (playlistDrag.over === id && source !== index)
    void movePlaylist(source, index + Number(playlistDrag.after))
  endPlaylistDrag()
}

// 跨窗口删除时取消已失效的编辑，重排和重命名后重新测量高亮位置。
watch(
  [
    () => state.myLists.map(item => item.id).join(),
    () => state.imported,
    () => state.customPl?.id,
    () => state.customPl?.name,
  ],
  () => {
    if (
      editor.id &&
      !editor.saving &&
      !state.myLists.some(list => list.id === editor.id)
    )
      editor.id = ''
    state._pageKey = ''
    controller()?.render()
  },
  { flush: 'post' }
)
const { page, customPl, playlistIdx, myLists, imported } = toRefs(state)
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
    <!-- 窄窗歌单操作挂到窗口根层，与批量添加菜单共用材质和键盘行为。 -->
    <BaseChoiceMenu
      v-if="narrow"
      data-compact-playlists
      trigger-icon="list"
      :display-value="t('nav.myPlaylists')"
      :label="t('nav.myPlaylists')"
      value=""
      action-menu
      :options="compactPlaylists"
      :busy="editor.creating"
      :motion="state.settings.motion"
      @select="choosePlaylist"
    />
    <div
      class="side-label side-mini-label flex items-center justify-between p-[12px_10px_6px] pr-[6px] text-[10.5px] font-extrabold tracking-[.12em] opacity-[.55]"
    >
      <span>{{ t('nav.myPlaylists') }}</span><BaseButton
        class="newpl-btn inline-flex min-h-[22px] items-center gap-1 rounded-full p-[3px_9px] text-[10.5px] font-extrabold [&>svg]:size-3"
        :loading="editor.creating"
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
      <!-- 自建歌单的行内操作共享同一网格位置，切换时不挤动相邻歌单。 -->
      <div
        v-for="(item, index) in myLists"
        :key="item.id"
        :data-playlist-anchor="item.id"
        class="playlist-slot min-w-0"
      >
        <Transition
          name="playlist-edit"
          :css="state.settings.motion"
          @before-leave="disableOutgoingRow"
          @before-enter="enableIncomingRow"
        >
          <form
            v-if="editor.id === item.id"
            :key="editor.mode"
            :class="editor.mode === 'rename' ? 'plist-edit' : 'plist-confirm'"
            class="z-2 flex min-h-10 min-w-0 items-center gap-1 rounded-xl px-1"
            :data-edit-id="item.id"
            @submit.prevent="submitEdit"
            @keydown.esc.stop.prevent="!editor.saving && finishEdit(item.id)"
          >
            <template v-if="editor.mode === 'rename'">
              <input
                v-model="editor.name"
                type="text"
                maxlength="60"
                :aria-label="t('playlist.name')"
                data-initial-focus
                :readonly="editor.saving"
                @keydown.stop.enter.prevent="
                  !$event.isComposing && submitEdit()
                "
              />
              <BaseButton
                class="pl-save grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg bg-white/90 text-slate-900 hover:bg-white"
                type="submit"
                icon="check"
                :aria-label="t('playlist.save')"
                :title="t('playlist.save')"
                :loading="editor.saving"
                :disabled="!editor.name.trim()"
              />
              <BaseButton
                class="grid size-7 shrink-0 cursor-pointer place-items-center rounded-lg text-white/85 hover:bg-white/15 hover:text-white"
                icon="x"
                :aria-label="t('playlist.cancel')"
                :title="t('playlist.cancel')"
                :disabled="editor.saving"
                @click="finishEdit(item.id)"
              />
            </template>
            <template v-else>
              <span
                class="min-w-0 flex-1 truncate text-xs/5 font-semibold"
                :title="t('playlist.deletePrompt', { name: item.name })"
                >{{ t('playlist.deletePrompt', { name: item.name }) }}</span
              >
              <BaseButton
                class="pl-mini danger"
                type="submit"
                :loading="editor.saving"
                >{{ t('playlist.delete') }}</BaseButton
              >
              <BaseButton
                class="pl-mini"
                data-initial-focus
                :disabled="editor.saving"
                @click="finishEdit(item.id)"
                >{{ t('playlist.cancel') }}</BaseButton
              >
            </template>
          </form>
          <div
            v-else
            class="plist-row flex min-w-0 items-center gap-0.5 rounded-xl"
            :class="{
              dragging: playlistDrag.source === item.id,
              'drop-before':
                playlistDrag.over === item.id && !playlistDrag.after,
              'drop-after': playlistDrag.over === item.id && playlistDrag.after,
            }"
            :draggable="!editor.id"
            @dragstart="startPlaylistDrag($event, item.id)"
            @dragover="overPlaylist($event, item.id)"
            @dragleave="
              playlistDrag.over === item.id && (playlistDrag.over = '')
            "
            @dragend="endPlaylistDrag"
            @drop.prevent="dropPlaylist(item.id, index)"
          >
            <BaseButton
              icon="grip-vertical"
              class="pl-grip z-2 grid h-8 w-6 shrink-0 cursor-grab place-items-center rounded-lg text-white/55 hover:bg-white/10 hover:text-white active:cursor-grabbing"
              :data-move-id="item.id"
              :disabled="!!editor.id || myLists.length < 2"
              :aria-label="t('playlist.moveList', { name: item.name })"
              :title="t('playlist.moveHint')"
              aria-keyshortcuts="ArrowUp ArrowDown"
              @keydown.up.stop.prevent="movePlaylist(index, index - 1)"
              @keydown.down.stop.prevent="movePlaylist(index, index + 2)"
            />
            <BaseButton
              class="plist flex min-h-10 min-w-0 items-center gap-2 rounded-[11px] border-none bg-transparent px-1 py-[5px] text-left text-[13px]/5 font-semibold text-inherit"
              :data-custom="item.id"
              :title="item.name"
              :class="{ on: page === 'playlist' && customPl?.id === item.id }"
              @click="openCustom(item)"
            >
              <img
                draggable="false"
                decoding="async"
                loading="lazy"
                :src="
                  item.cover ||
                  (item.count && tracks[item.trackIndices[0]!]?.cover) ||
                  defaultCover
                "
                alt=""
              />
              <span class="min-w-0 truncate">{{ item.name }}</span>
            </BaseButton>
            <span class="pl-acts z-2 flex shrink-0 gap-0.5">
              <BaseButton
                class="pl-act"
                :aria-label="t('playlist.renameNamed', { name: item.name })"
                :title="t('playlist.rename')"
                icon="pencil"
                @click="editPlaylist(item.id, item.name, 'rename')"
              />
              <BaseButton
                class="pl-act hover:text-rose-200"
                :aria-label="t('playlist.deleteNamed', { name: item.name })"
                :title="t('playlist.delete')"
                icon="trash-2"
                @click="editPlaylist(item.id, item.name, 'delete')"
              />
            </span>
          </div>
        </Transition>
      </div>
      <!-- 已导入歌单：移除按钮与打开按钮并列，键盘聚焦或触屏时也能操作。 -->
      <div
        v-for="item in imported"
        :key="item.id"
        :data-playlist-anchor="item.id || item.name"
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
.sidebar:not(.playlist-motion) > .side-pill {
  transition: none;
}
.playlist-slot {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.playlist-slot > * {
  grid-area: 1 / 1;
}
.playlist-slot .pl-mini,
.playlist-slot .pl-act {
  display: grid;
  place-items: center;
  min-height: 28px;
  min-width: 26px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 12px;
  line-height: 20px;
  font-weight: 600;
}
.playlist-slot .pl-mini {
  padding-inline: 6px;
  flex: none;
}
.playlist-slot button:focus-visible {
  outline: 2px solid rgb(255 255 255 / 85%);
  outline-offset: -2px;
}
.playlist-slot .pl-save:focus-visible {
  outline-color: rgb(15 23 42 / 85%);
  outline-offset: -4px;
}
.plist-edit input {
  height: 30px;
  padding: 4px 8px;
  border-color: rgb(255 255 255 / 26%);
  background: rgb(8 14 28 / 30%);
}
.liquid-win .plist-edit input {
  background:
    linear-gradient(165deg, rgb(255 255 255 / 10%), transparent),
    rgb(8 14 28 / 24%);
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 16%);
}
.plist-edit input:focus-visible {
  border-color: rgb(255 255 255 / 90%);
  outline: 1px solid rgb(255 255 255 / 26%);
}
.playlist-slot button:disabled {
  cursor: default;
  opacity: 0.45;
}
.playlist-slot :is(.pl-mini, .pl-act):enabled:hover {
  filter: brightness(1.25);
}
.playlist-edit-enter-from,
.playlist-edit-leave-to {
  opacity: 0;
  transform: translateY(2px);
}
.playlist-edit-leave-active {
  pointer-events: none;
}
@media (max-width: 640px) {
  .playlist-slot {
    display: none;
  }
}
/* 精细指针按行显露操作，保留键盘可达性，触屏直接显示。 */
@media (hover: hover) and (pointer: fine) {
  .playlist-slot .pl-acts {
    margin-left: -54px;
    opacity: 0;
    pointer-events: none;
  }
  .playlist-slot .plist-row:is(:hover, :focus-within) > .pl-acts {
    margin-left: 0;
    opacity: 1;
    pointer-events: auto;
  }
  .plist-row:not(:hover, :focus-within) > .pl-act {
    pointer-events: none;
    opacity: 0;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .playlist-edit-enter-active,
  .playlist-edit-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .playlist-motion
    :is(.pl-grip, .pl-acts, .pl-act, .pl-mini, .plist-edit button, .plist-row) {
    transition:
      opacity 150ms ease,
      color 150ms ease,
      background-color 150ms ease;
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
