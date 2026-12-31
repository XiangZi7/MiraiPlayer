<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  reactive,
  useId,
  useTemplateRef,
  watch,
} from 'vue'
import {
  changeAccountPlaylist,
  listAccountPlaylists,
  readAccountPlaylist,
  type AccountLibraryCapability,
  type AccountPlaylist,
  type AccountPlaylistChange,
  type AccountPlaylistDetail,
} from '@/api/account-library'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { fetchLinkedPlaylist } from '@/services/player/catalog'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { usePlayerStore } from '@/stores/player'

const props = defineProps<{ capability: AccountLibraryCapability }>()
const open = defineModel<boolean>({ default: false })
const player = usePlayerStore()
const { state, tracks, controller } = usePlayer()
const titleId = useId()
const accountId = useId()
const heading = useTemplateRef<HTMLHeadingElement>('heading')
const confirmationPanel = useTemplateRef<HTMLDivElement>('confirmationPanel')
const view = reactive({
  // 当前目录或曲目页。
  page: 1,
  // 选中的歌单，空值表示账号目录。
  selected: null as AccountPlaylist | null,
  // 当前页的账号歌单摘要。
  directory: [] as AccountPlaylist[],
  // 当前曲目页及服务端确认的歌单属性。
  detail: null as AccountPlaylistDetail | null,
  // 以平台顺序为准的移动起点与目标位置。
  move: null as { from: number; to: number | '' } | null,
  // 平台是否返回下一页。
  more: false,
  // 只读请求等待状态。
  loading: false,
  // 读取失败状态放在内容区。
  error: '',
  // 创建或重命名的草稿。
  name: '',
  // 用户核对目标后才会发送的写操作。
  confirmation: null as { change: AccountPlaylistChange; label: string } | null,
  // 写入与读回期间避免再次提交。
  writing: false,
  // 当前公开歌单正在完整读取并保存到本机。
  importing: false,
  // 完成写入或主动刷新后重新读取当前页。
  refresh: 0,
})
let mutation: AbortController | undefined
let pendingImport: AbortController | undefined
const account = computed(() =>
  playbackAccount.value?.library ? playbackAccount.value : null
)
const currentTrackId = computed(() => {
  const track = tracks[state.idx]?.catalog
  return track?.platform === 'netease' && /^[1-9]\d{0,19}$/.test(track.id)
    ? track.id
    : ''
})
const editable = computed(
  () =>
    view.detail?.playlist.owned === true &&
    view.detail.playlist.editable === true
)
const inputLabel = computed(() =>
  view.selected ? '歌单新名称' : '新建私密歌单名称'
)
const canSetName = computed(() =>
  view.selected
    ? editable.value && props.capability.playlistRename === true
    : props.capability.playlistCreate === true
)
const canReorder = computed(() => {
  const detail = view.detail
  return (
    props.capability.playlistTrackReorder === true &&
    editable.value &&
    !!detail?.orderRevision &&
    detail.total !== null &&
    detail.total > 1 &&
    detail.total <= 10_000
  )
})
const orderedRows = computed(() => {
  const detail = view.detail
  if (!detail) return []
  const tracks = new Map(detail.tracks.map(track => [track.id, track]))
  return detail.trackIds.map((id, index) => ({
    id,
    position: (detail.pageNum - 1) * detail.pageSize + index + 1,
    track: tracks.get(id),
  }))
})
const buttonClass =
  'imp-pick min-h-8 shrink-0 rounded-full border border-white/20 px-3 text-xs font-semibold hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2'

// 关闭或授权变化时清除只在当前账号使用的数据和草稿。
function reset(): void {
  mutation?.abort()
  mutation = undefined
  pendingImport?.abort()
  pendingImport = undefined
  Object.assign(view, {
    page: 1,
    selected: null,
    directory: [],
    detail: null,
    more: false,
    loading: false,
    error: '',
    name: '',
    move: null,
    confirmation: null,
    writing: false,
    importing: false,
  })
}

watch(
  [open, () => account.value?.userId, playbackRevision],
  ([visible, userId], previous) => {
    reset()
    if (visible && (!userId || previous?.[0])) open.value = false
  },
  { flush: 'sync' }
)
onBeforeUnmount(reset)

// 目录和曲目页都有独立取消范围，旧响应不能覆盖后来打开的账号或歌单。
watch(
  [
    open,
    () => account.value?.userId,
    () => view.selected?.id,
    () => view.page,
    () => view.refresh,
  ],
  async ([visible, userId, playlistId, page], _, onCleanup) => {
    if (!visible || !userId) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    view.error = ''
    view.loading = true
    view.detail = null
    view.move = null
    view.directory = []
    view.more = false
    try {
      const result = playlistId
        ? await readAccountPlaylist(userId, playlistId, page, request.signal)
        : await listAccountPlaylists(userId, page, request.signal)
      request.signal.throwIfAborted()
      view.more = result.hasMore
      if ('tracks' in result) view.detail = result
      else view.directory = result.playlists
    } catch (error) {
      if (!request.signal.aborted)
        view.error =
          error instanceof Error ? error.message : '读取账号歌单失败。'
    } finally {
      if (!request.signal.aborted) view.loading = false
    }
  },
  { immediate: true }
)

// 切换目录或打开歌单时从第一页读取并聚焦标题。
async function selectPlaylist(playlist: AccountPlaylist | null): Promise<void> {
  view.selected = playlist
  view.page = 1
  view.name = ''
  view.confirmation = null
  view.move = null
  await nextTick()
  heading.value?.focus({ preventScroll: true })
}

// 播放用户在当前页点选的歌曲，通过正常队列获取当次授权音源。
function playTrack(position: number): void {
  if (!view.detail) return
  const visibleTracks = orderedRows.value.flatMap(item =>
    item.track ? [{ track: item.track, position: item.position }] : []
  )
  const index = visibleTracks.findIndex(item => item.position === position)
  const queue = player.registerCatalogTracks(
    visibleTracks.map(item => item.track)
  )
  const track = queue[index]
  if (track !== undefined) controller()?.playTracks(queue, track)
}

// 保留公开歌单的完整顺序后更新本机副本，提示平台未返回详情的位置数。
async function importPublicPlaylist(): Promise<void> {
  const playlist = view.detail?.playlist
  if (
    !open.value ||
    !account.value ||
    playlist?.visibility !== 'public' ||
    pendingImport
  )
    return
  const request = new AbortController()
  pendingImport = request
  view.importing = true
  try {
    const publicPlaylist = await fetchLinkedPlaylist(
      'netease',
      playlist.id,
      request.signal
    )
    request.signal.throwIfAborted()
    player.saveImportedPlaylist(publicPlaylist)
    const missing = publicPlaylist.tracks.filter(
      track => track.metadataUnavailable === true
    ).length
    notify(
      `已保存《${publicPlaylist.title || playlist.title}》 · ${publicPlaylist.tracks.length} 首${missing ? `，${missing} 首平台暂未提供详情` : ''}`
    )
  } catch (error) {
    if (!request.signal.aborted)
      notify(
        error instanceof Error ? error.message : '无法导入公开歌单。',
        'error'
      )
  } finally {
    if (pendingImport === request) {
      pendingImport = undefined
      view.importing = false
    }
  }
}

// 从歌单中一个确切的位置发起移动，保留同一歌曲的重复出现。
function startMove(from: number): void {
  if (!canReorder.value || view.importing) return
  view.move = { from, to: '' }
}

// 用户确认具体目标位置后，锁定歌单顺序版本与总量。
function prepareMove(): void {
  const move = view.move
  const detail = view.detail
  if (
    !canReorder.value ||
    !move ||
    !detail?.orderRevision ||
    detail.total === null ||
    typeof move.to !== 'number' ||
    !Number.isInteger(move.to) ||
    move.to < 1 ||
    move.to > detail.total ||
    move.to === move.from
  )
    return
  view.confirmation = {
    change: {
      id: detail.playlist.id,
      from: move.from,
      to: move.to,
      total: detail.total,
      revision: detail.orderRevision,
    },
    label: `将《${detail.playlist.title}》的第 ${move.from} 首歌移到第 ${move.to} 位`,
  }
}

// 生成创建或改名确认内容，确认之前不向平台发请求。
function prepareName(): void {
  const title = view.name.trim()
  if (!canSetName.value || !title || view.importing) return
  const id = view.detail?.playlist.id
  view.confirmation = id
    ? {
        change: { id, title },
        label: `将《${view.detail?.playlist.title}》改名为《${title}》`,
      }
    : {
        change: { title, visibility: 'private' },
        label: `创建私密歌单《${title}》`,
      }
}

// 操作区替换后先把焦点交给取消按钮，防止回车直接提交。
function focusConfirmation(): void {
  confirmationPanel.value
    ?.querySelector('button')
    ?.focus({ preventScroll: true })
}

// 放弃写入时恢复到标题，确认按钮消失后依旧可用键盘浏览。
function cancelConfirmation(): void {
  view.confirmation = null
  heading.value?.focus({ preventScroll: true })
}

// 曲目变更锁定账号、歌单和歌曲，切歌后确认仍使用打开时的歌曲。
function prepareTrack(
  action: 'add' | 'remove',
  trackId: string,
  title: string
): void {
  const playlist = view.detail?.playlist
  if (
    !playlist ||
    !editable.value ||
    view.importing ||
    !/^[1-9]\d{0,19}$/.test(trackId)
  )
    return
  if (
    action === 'add'
      ? props.capability.playlistTrackAdd !== true
      : props.capability.playlistTrackRemove !== true
  )
    return
  view.confirmation = {
    change: { id: playlist.id, action, trackIds: [trackId] },
    label:
      action === 'add'
        ? `将《${title}》添加到《${playlist.title}》`
        : `从《${playlist.title}》移除《${title}》`,
  }
}

// 每次确认仅提交一次，成功或状态不明时重新读取账号歌单。
async function confirmWrite(): Promise<void> {
  const userId = account.value?.userId
  const confirmation = view.confirmation
  if (!userId || !confirmation || mutation) return
  const request = new AbortController()
  mutation = request
  view.writing = true
  try {
    const result = await changeAccountPlaylist(
      userId,
      confirmation.change,
      request.signal
    )
    request.signal.throwIfAborted()
    view.name = ''
    if (view.selected) view.selected = result.playlist
    else view.page = 1
    view.refresh++
    notify(
      result.changed ? '已在网易云确认歌单变更' : '网易云歌单已经符合当前操作'
    )
  } catch (error) {
    if (request.signal.aborted) return
    view.refresh++
    notify(
      error instanceof Error && error.name !== 'playlist_write_unconfirmed'
        ? error.message
        : '暂时无法确认平台写入结果，正在刷新歌单。',
      'error'
    )
  } finally {
    if (mutation === request) {
      mutation = undefined
      view.writing = false
      view.confirmation = null
      await nextTick()
      heading.value?.focus({ preventScroll: true })
    }
  }
}
</script>

<template>
  <BaseDialog
    v-model="open"
    :labelled-by="titleId"
    :described-by="accountId"
    class="account-playlist-dialog"
  >
    <header
      class="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-5 py-4"
    >
      <div class="min-w-0">
        <h2
          :id="titleId"
          ref="heading"
          tabindex="-1"
          class="m-0 truncate text-base font-bold"
          :title="view.detail?.playlist.title || view.selected?.title"
        >
          {{
            view.detail?.playlist.title ||
            view.selected?.title ||
            '网易云账号歌单'
          }}
        </h2>
        <p
          :id="accountId"
          class="mt-1 mb-0 truncate text-xs text-white/70"
        >
          {{ account?.displayName || '网易云账号' }} · UID {{ account?.userId }}
        </p>
      </div>
      <BaseButton
        class="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/5 text-lg hover:bg-white/10"
        icon="x"
        aria-label="关闭网易云账号歌单"
        @click="open = false"
      />
    </header>
    <div
      class="panel-scroll min-h-24 flex-1 overflow-y-auto px-4 py-3"
      :aria-busy="view.loading"
    >
      <Transition
        name="account-content"
        mode="out-in"
        :css="state.settings.motion"
      >
        <div
          v-if="view.loading || view.error"
          key="read"
          class="grid min-h-32 place-content-center justify-items-center gap-2 text-center text-sm"
          role="status"
        >
          {{ view.loading ? '正在读取网易云歌单…' : view.error }}
          <BaseButton
            v-if="view.error"
            :class="buttonClass"
            @click="view.refresh++"
            >重试读取</BaseButton
          >
        </div>
        <div
          v-else-if="view.detail"
          key="detail"
        >
          <p
            v-if="!orderedRows.length"
            class="py-5 text-center text-sm text-white/70"
            role="status"
          >
            当前页没有可显示的歌曲。
          </p>
          <ul
            v-else
            class="m-0 grid list-none gap-1.5 p-0"
          >
            <li
              v-for="item in orderedRows"
              :key="item.position"
              class="account-row flex flex-wrap items-center gap-2 rounded-xl px-3 py-2"
            >
              <span
                v-if="canReorder"
                class="w-8 shrink-0 text-right text-xs text-white/70 tabular-nums"
                >{{ item.position }}</span
              >
              <button
                v-if="item.track"
                type="button"
                :disabled="view.writing"
                class="min-w-24 flex-1 rounded text-left focus-visible:outline-2"
                :aria-label="`播放 ${item.track.title}`"
                @click="playTrack(item.position)"
              >
                <b
                  class="block truncate text-sm"
                  :title="item.track.title"
                  >{{ item.track.title }}</b
                >
                <span class="block truncate text-xs text-white/65">{{
                  item.track.artists.join(' / ')
                }}</span>
              </button>
              <span
                v-else
                class="min-w-24 flex-1 text-xs text-white/70"
                >歌曲信息暂不可用</span
              >
              <BaseButton
                v-if="canReorder"
                :class="buttonClass"
                :disabled="view.writing || !!view.confirmation"
                :aria-label="`移动第 ${item.position} 首歌`"
                @click="startMove(item.position)"
                >移动</BaseButton
              >
              <BaseButton
                v-if="editable && capability.playlistTrackRemove === true"
                :class="buttonClass"
                :disabled="view.writing || !!view.confirmation"
                :aria-label="`移除 ${item.track?.title || item.id}`"
                @click="
                  prepareTrack(
                    'remove',
                    item.id,
                    item.track?.title || '歌曲 ' + item.id
                  )
                "
                >移除</BaseButton
              >
            </li>
          </ul>
        </div>
        <div
          v-else
          key="directory"
        >
          <p
            v-if="!view.directory.length"
            class="py-5 text-center text-sm text-white/70"
            role="status"
          >
            当前页没有账号歌单。
          </p>
          <ul
            v-else
            class="m-0 grid list-none gap-2 p-0"
          >
            <li
              v-for="playlist in view.directory"
              :key="playlist.id"
              class="account-row flex items-center gap-3 rounded-xl p-2.5"
            >
              <CoverThumbnail
                v-if="playlist.coverUrl"
                :size="36"
                :src="playlist.coverUrl"
                alt=""
                loading="lazy"
                class="size-9 shrink-0 rounded-lg object-cover"
              />
              <div class="min-w-0 flex-1">
                <b
                  class="block truncate text-sm"
                  :title="playlist.title"
                  >{{ playlist.title }}</b
                >
                <span class="text-xs text-white/65"
                  >{{ playlist.owned ? '自建' : '收藏'
                  }}{{ playlist.visibility === 'private' ? ' · 私密' : ''
                  }}{{
                    playlist.trackCount === null
                      ? ''
                      : ` · ${playlist.trackCount} 首`
                  }}</span
                >
              </div>
              <BaseButton
                :class="buttonClass"
                :disabled="view.writing || !!view.confirmation"
                :aria-label="`查看 ${playlist.title}`"
                @click="selectPlaylist(playlist)"
                >查看</BaseButton
              >
            </li>
          </ul>
        </div>
      </Transition>
    </div>
    <footer class="panel-actions grid shrink-0 gap-2 px-4">
      <Transition
        name="account-content"
        mode="out-in"
        :css="state.settings.motion"
        @after-enter="focusConfirmation"
      >
        <div
          v-if="view.confirmation"
          key="confirm"
          ref="confirmationPanel"
          class="flex flex-wrap items-center gap-2"
        >
          <p
            class="m-0 min-w-0 flex-1 text-xs break-words"
            role="status"
          >
            确认{{ view.confirmation.label }}？
          </p>
          <BaseButton
            :class="buttonClass"
            :disabled="view.writing"
            @click="cancelConfirmation"
            >取消</BaseButton
          >
          <BaseButton
            :class="buttonClass"
            :loading="view.writing"
            :disabled="view.writing"
            @click="confirmWrite"
            >确认写入网易云</BaseButton
          >
        </div>
        <form
          v-else-if="view.move && canReorder"
          key="move"
          class="flex flex-wrap items-center gap-2"
          @submit.prevent="prepareMove"
        >
          <label class="flex min-w-0 flex-1 items-center gap-2 text-xs">
            第 {{ view.move.from }} 首移至
            <input
              v-model.number="view.move.to"
              type="number"
              min="1"
              :max="view.detail?.total ?? 1"
              required
              aria-label="移动到的位置"
              class="min-h-8 w-20 rounded-lg border border-white/20 bg-black/15 px-2 text-sm focus-visible:outline-2"
            />
          </label>
          <BaseButton
            :class="buttonClass"
            @click="view.move = null"
            >取消移动</BaseButton
          >
          <BaseButton
            type="submit"
            :class="buttonClass"
            :disabled="
              typeof view.move.to !== 'number' ||
              view.move.to === view.move.from
            "
            >核对位置</BaseButton
          >
        </form>
        <form
          v-else-if="canSetName"
          key="name"
          class="flex flex-wrap gap-2"
          @submit.prevent="prepareName"
        >
          <input
            v-model="view.name"
            :aria-label="inputLabel"
            :placeholder="inputLabel"
            maxlength="40"
            class="min-h-8 min-w-32 flex-1 rounded-lg border border-white/20 bg-black/15 px-2 text-sm focus-visible:outline-2"
          />
          <BaseButton
            type="submit"
            :class="buttonClass"
            :disabled="view.loading || !view.name.trim()"
            >{{ view.selected ? '改名' : '创建私密歌单' }}</BaseButton
          >
        </form>
      </Transition>
      <div class="flex flex-wrap items-center gap-2">
        <BaseButton
          v-if="view.selected"
          :class="buttonClass"
          :disabled="view.importing || !!view.confirmation"
          @click="selectPlaylist(null)"
          >返回歌单</BaseButton
        >
        <BaseButton
          v-if="view.detail?.playlist.visibility === 'public'"
          :class="buttonClass"
          :loading="view.importing"
          :disabled="view.writing || !!view.confirmation || !!view.move"
          @click="importPublicPlaylist"
          >{{
            view.importing ? '正在导入…' : '导入 / 更新公开歌单'
          }}</BaseButton
        >
        <BaseButton
          v-if="
            editable && capability.playlistTrackAdd === true && currentTrackId
          "
          :class="buttonClass"
          :disabled="view.importing || !!view.confirmation"
          @click="
            prepareTrack(
              'add',
              currentTrackId,
              tracks[state.idx]?.title || currentTrackId
            )
          "
          >添加当前歌曲</BaseButton
        >
        <BaseButton
          :class="buttonClass"
          :disabled="view.loading || view.importing || !!view.confirmation"
          @click="view.refresh++"
          >刷新</BaseButton
        >
        <div
          v-if="view.page > 1 || view.more"
          class="ml-auto flex items-center gap-2"
          aria-label="账号歌单分页"
        >
          <BaseButton
            :class="buttonClass"
            :disabled="
              view.page === 1 ||
              view.loading ||
              view.importing ||
              !!view.confirmation
            "
            @click="view.page--"
            >上一页</BaseButton
          >
          <span
            class="text-xs"
            aria-current="page"
            >第 {{ view.page }} 页</span
          >
          <BaseButton
            :class="buttonClass"
            :disabled="
              !view.more ||
              view.loading ||
              view.importing ||
              !!view.confirmation
            "
            @click="view.page++"
            >下一页</BaseButton
          >
        </div>
      </div>
    </footer>
  </BaseDialog>
</template>

<style scoped>
.account-playlist-dialog {
  width: min(600px, calc(100vw - 32px));
}
.account-playlist-dialog[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.account-row {
  border: 1px solid rgb(255 255 255 / 10%);
  background: rgb(255 255 255 / 5%);
}
.liquid-win .account-row {
  border-color: rgb(255 255 255 / 19%);
  background: linear-gradient(
    145deg,
    rgb(255 255 255 / 12%),
    rgb(255 255 255 / 4%)
  );
}
.account-content-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .account-content-enter-active,
  .account-content-leave-active {
    transition: opacity 160ms ease;
  }
  .account-content-enter-from,
  .account-content-leave-to {
    opacity: 0;
  }
}
</style>
