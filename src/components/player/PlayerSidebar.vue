<script setup lang="ts">
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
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
import BaseContextMenu, {
  type ContextMenuEntry,
} from '@/components/ui/BaseContextMenu.vue'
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
const sidebarPlaylists = computed(() => store.sidebarPlaylists)
const importedIds = computed(() => new Set(state.imported.map(item => item.id)))
// 窄窗按宽窗的顺序列出自建和导入歌单，用来源区分同名歌单。
const compactPlaylists = computed(() => [
  ...sidebarPlaylists.value.map(list => ({
    value: list.id,
    label: list.name,
    detail: importedIds.value.has(list.id) ? list.source : undefined,
  })),
  { value: 'new', label: t('nav.newPlaylist') },
])

// 窄窗收起侧栏列表后仍可从同一入口打开或新建歌单。
function choosePlaylist(id: string): void {
  if (id === 'new') {
    void createPlaylist()
    return
  }
  const item = sidebarPlaylists.value.find(list => list.id === id)
  if (item) openCustom(item)
}
const sidebarRoot = useTemplateRef<HTMLElement>('sidebarRoot')
const playlistMenu =
  useTemplateRef<InstanceType<typeof BaseContextMenu>>('playlistMenu')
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
    if (!item.localCopy && importedIds.value.has(id)) state.playlistReload++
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

// 侧栏右键和菜单键共用入口，按稳定编号区分本机自建歌单与已导入的副本。
function openPlaylistMenu(
  event: MouseEvent | KeyboardEvent,
  item: Playlist
): void {
  const id = item.id
  const trigger = (event.target as Element | null)?.closest('button')
  if (
    !id ||
    !(trigger instanceof HTMLElement) ||
    !playlistMenu.value?.handles(event)
  )
    return
  const entries: ContextMenuEntry[] = []
  if (importedIds.value.has(id)) {
    if (!requestPlaylistRemoval) return
    entries.push({
      id: 'remove-playlist',
      label: t('playlist.remove'),
      iconName: 'trash-2',
      danger: true,
      action: () => requestPlaylistRemoval(id),
    })
  } else {
    entries.push(
      {
        id: 'rename-playlist',
        label: t('playlist.rename'),
        iconName: 'pencil',
        action: () => editPlaylist(id, item.name, 'rename'),
      },
      {
        id: 'delete-playlist',
        label: t('playlist.delete'),
        iconName: 'trash-2',
        danger: true,
        action: () => editPlaylist(id, item.name, 'delete'),
      }
    )
  }
  playlistMenu.value.open(event, {
    label: item.name,
    trigger,
    sections: [entries],
  })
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
  const index = sidebarPlaylists.value.findIndex(item => item.id === id)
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
    const neighbor =
      sidebarPlaylists.value[index] ?? sidebarPlaylists.value[index - 1]
    await finishEdit(mode === 'rename' ? id : (neighbor?.id ?? ''))
  } finally {
    editor.saving = false
  }
}

const playlistDrag = reactive({
  /** 正在调整显示顺序的本机歌单或已导入副本。 */
  source: '',
  /** 指针所在的目标歌单。 */
  over: '',
  /** 当前插入点在目标行下方。 */
  after: false,
})

// 自建和导入歌单共用拖动入口，列表内按稳定编号解析位置。
function startPlaylistDrag(event: DragEvent, id: string): void {
  if (editor.id || sidebarPlaylists.value.length < 2) {
    event.preventDefault()
    return
  }
  playlistMenu.value?.close()
  playlistDrag.source = id
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', id)
  }
}

// 指针跨过同一行的图标或标题时保留插入线。
function leavePlaylist(event: DragEvent, id: string): void {
  if (playlistDrag.over !== id) return
  if (
    event.relatedTarget instanceof Node &&
    (event.currentTarget as HTMLElement).contains(event.relatedTarget)
  )
    return
  playlistDrag.over = ''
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
  const id = sidebarPlaylists.value[from]?.id
  if (!id || editor.id || to < 0 || to > sidebarPlaylists.value.length) return
  const focus = document.activeElement
  const result = await store.moveSidebarPlaylist(from, to)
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
  const source = sidebarPlaylists.value.findIndex(
    item => item.id === playlistDrag.source
  )
  if (playlistDrag.over === id && source !== index)
    void movePlaylist(source, index + Number(playlistDrag.after))
  endPlaylistDrag()
}

// 跨窗口删除时取消已失效的编辑，重排和重命名后重新测量高亮位置。
watch(
  [sidebarPlaylists, () => state.customPl?.id, () => state.customPl?.name],
  () => {
    playlistMenu.value?.close()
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
const { page, customPl, playlistIdx } = toRefs(state)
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
    <div
      v-if="state.settings.interfaceTheme === 'classic'"
      class="brand flex items-center gap-[12px] p-[6px_8px_16px]"
    >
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
      data-nav="listen"
      icon="radio"
    >
      {{ t('nav.listen') }}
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
      class="side-label side-mini-label playlist-heading flex items-center justify-between"
    >
      <span class="flex min-w-0 items-baseline gap-1.5">
        <span class="truncate">{{ t('nav.myPlaylists') }}</span>
        <span
          v-if="sidebarPlaylists.length"
          class="playlist-total"
          >{{ sidebarPlaylists.length }}</span
        >
      </span>
      <BaseButton
        class="newpl-btn inline-flex min-h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[11px]/4 font-bold [&>svg]:size-3"
        :loading="editor.creating"
        :aria-label="t('nav.newPlaylist')"
        data-newpl
        type="button"
        icon="plus"
        @click="createPlaylist"
        >{{ t('nav.newPlaylist') }}</BaseButton
      >
    </div>
    <div class="sidebar-collections relative">
      <!-- 歌单选中背景跟随列表滚动，导航选中背景始终留在导航区。 -->
      <div
        class="side-pill pl pointer-events-none absolute inset-x-0 top-0 z-[1] opacity-0"
        data-collection-pill
        aria-hidden="true"
      ></div>
      <div class="playlist-stack">
        <!-- 自建歌单的行内操作共享同一网格位置，切换时不挤动相邻歌单。 -->
        <div
          v-for="(item, index) in sidebarPlaylists"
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
              class="z-2 flex min-h-[42px] min-w-0 items-center gap-1 rounded-xl px-1"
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
              class="plist-row relative flex min-w-0 items-center rounded-xl"
              :class="{
                dragging: playlistDrag.source === item.id,
                'drop-before':
                  playlistDrag.over === item.id && !playlistDrag.after,
                'drop-after':
                  playlistDrag.over === item.id && playlistDrag.after,
              }"
              :draggable="!editor.id && sidebarPlaylists.length > 1"
              @dragstart="startPlaylistDrag($event, item.id)"
              @dragover="overPlaylist($event, item.id)"
              @dragleave="leavePlaylist($event, item.id)"
              @dragend="endPlaylistDrag"
              @drop.prevent="dropPlaylist(item.id, index)"
              @contextmenu="openPlaylistMenu($event, item)"
              @keydown="openPlaylistMenu($event, item)"
            >
              <BaseButton
                class="plist flex min-h-[42px] min-w-0 items-center gap-2.5 rounded-[11px] border-none bg-transparent px-2.5 py-1.5 text-left text-[13px]/5 font-semibold text-inherit"
                :data-custom="item.id"
                :data-tooltip="item.name"
                data-tooltip-overflow
                aria-haspopup="menu"
                aria-keyshortcuts="Shift+F10 ContextMenu"
                :class="{ on: page === 'playlist' && customPl?.id === item.id }"
                @click="openCustom(item)"
              >
                <CoverThumbnail
                  :size="40"
                  draggable="false"
                  loading="lazy"
                  :src="
                    item.cover ||
                    (item.count &&
                      tracks[item.trackIndices?.[0] ?? -1]?.cover) ||
                    defaultCover
                  "
                  alt=""
                />
                <span class="min-w-0 truncate">{{ item.name }}</span>
              </BaseButton>
              <!-- 封面上的透明按钮用抓手光标提示拖动，键盘聚焦时保留焦点框。 -->
              <BaseButton
                class="pl-grip absolute left-2.5 z-3 size-7 cursor-grab rounded-lg bg-transparent active:cursor-grabbing disabled:pointer-events-none"
                :data-move-id="item.id"
                :disabled="!!editor.id || sidebarPlaylists.length < 2"
                :aria-label="t('playlist.moveList', { name: item.name })"
                :aria-description="t('playlist.moveHint')"
                aria-keyshortcuts="ArrowUp ArrowDown"
                @click="openCustom(item)"
                @keydown.up.stop.prevent="movePlaylist(index, index - 1)"
                @keydown.down.stop.prevent="movePlaylist(index, index + 2)"
              />
            </div>
          </Transition>
        </div>
      </div>
      <!-- 本地专辑由曲库生成，与可排序的个人歌单分区。 -->
      <div
        v-if="albums.length"
        class="side-label playlist-heading"
      >
        {{ t('nav.albums') }}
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
          ><CoverThumbnail
            :size="40"
            loading="lazy"
            :src="tracks[index]!.cover"
            alt=""
          /><span>{{ tracks[index]!.album }}</span></BaseButton
        >
      </div>
    </div>
    <!-- 歌单操作菜单挂到当前窗口玻璃根层，避免被侧栏滚动区裁切。 -->
    <BaseContextMenu
      ref="playlistMenu"
      :motion="state.settings.motion"
    />
  </aside>
</template>

<style scoped>
.sidebar-collections {
  display: contents;
}
.sidebar:not(.playlist-motion) .side-pill {
  transition: none;
}
.playlist-heading {
  margin: 8px 6px 2px;
  padding: 12px 2px 2px 4px;
  border-top: 1px solid rgb(255 255 255 / 13%);
  color: rgb(255 255 255 / 78%);
  font-size: 11.5px;
  line-height: 18px;
  font-weight: 700;
  letter-spacing: 0.04em;
  gap: 4px;
}
.playlist-total {
  color: rgb(255 255 255 / 62%);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
}
.playlist-heading .newpl-btn {
  letter-spacing: 0;
}
.newpl-btn:hover:enabled {
  background-color: rgb(255 255 255 / 22%);
}
.newpl-btn:focus-visible {
  outline: 2px solid white;
  outline-offset: 2px;
}
.playlist-slot {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}
.playlist-slot > * {
  grid-area: 1 / 1;
}
.playlist-slot .pl-mini {
  display: grid;
  place-items: center;
  min-height: 28px;
  min-width: 26px;
  border-radius: 8px;
  cursor: pointer;
  font-size: 12px;
  line-height: 20px;
  font-weight: 600;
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
.playlist-slot .pl-mini:enabled:hover {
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
  .playlist-stack {
    display: none;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .playlist-edit-enter-active,
  .playlist-edit-leave-active {
    transition:
      opacity 160ms ease,
      transform 160ms ease;
  }
  .playlist-motion :is(.pl-mini, .plist-edit button, .plist-row, .newpl-btn) {
    transition:
      opacity 150ms ease,
      color 150ms ease,
      background-color 150ms ease;
  }
}
.plist-row.dragging {
  opacity: 0.35;
}
.plist-row:is(.drop-before, .drop-after)::after {
  content: '';
  position: absolute;
  z-index: 4;
  inset-inline: 7px;
  height: 2px;
  border-radius: 2px;
  background: rgb(255 255 255 / 90%);
  pointer-events: none;
}
.plist-row.drop-before::after {
  top: -1px;
}
.plist-row.drop-after::after {
  bottom: -1px;
}
</style>
