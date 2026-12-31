<script setup lang="ts">
import {
  computed,
  onDeactivated,
  onUnmounted,
  reactive,
  useId,
  watch,
} from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import { usePlayerStore } from '@/stores/player'
import { defaultCover } from '@/services/player/catalog'
import {
  currentKugouIdentity,
  importKugouAccountPlaylist,
  kugouAccountPlaylistId,
  kugouPlaylistPageSize,
  listKugouAccountPlaylists,
  type KugouAccountPlaylist,
} from '@/services/player/kugou-account-playlists'
import {
  kugouEditionNames,
  tuneWeaveAccounts,
} from '@/services/player/tuneweave-session'
import { notify } from '@/services/notification'

const open = defineModel<boolean>({ default: false })
const player = usePlayerStore()
const identity = computed(currentKugouIdentity)
const titleId = useId()
const helpId = useId()
const view = reactive({
  // 当前账号目录的显示页。
  items: [] as KugouAccountPlaylist[],
  // 上游目录快照，翻页必须与首次读取一致。
  snapshot: undefined as string | undefined,
  // 当前目录的真实歌单总数。
  total: 0,
  // 当前目录页码。
  page: 1,
  // 从第一页重新探测时递增，允许就地重试。
  retry: 0,
  // 目录正在读取时隐藏旧内容。
  loading: false,
  // 目录加载错误只在内容区域显示。
  error: '',
  // 记录正在完整读取的原生歌单引用。
  importing: '',
})
let pendingImport: AbortController | undefined
const accountLabel = computed(() =>
  identity.value
    ? kugouEditionNames[identity.value.edition] +
      ' · ' +
      (tuneWeaveAccounts.kugou?.displayName || 'UID ' + identity.value.uid)
    : ''
)

// 收起弹窗或切换会话时丢弃旧导入结果。
function cancelImport(): void {
  pendingImport?.abort()
  pendingImport = undefined
  view.importing = ''
}

// 目录变化或失败后从第一页重新建立平台快照。
function resetDirectory(): void {
  view.items = []
  view.snapshot = undefined
  view.total = 0
  view.page = 1
  view.retry++
}

// 确保重新打开或更换账号时不会复用上一份目录。
watch(
  [open, identity],
  ([show, account]) => {
    cancelImport()
    resetDirectory()
    if (show && !account) open.value = false
  },
  { flush: 'sync' }
)
onDeactivated(() => {
  open.value = false
})
onUnmounted(cancelImport)

// 目录翻页或刷新时取消前一页的显示更新，保持上游排序。
watch(
  [open, identity, () => view.page, () => view.retry],
  async ([show, account, page], _, onCleanup) => {
    if (!show || !account) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    view.items = []
    view.loading = true
    view.error = ''
    const snapshot = page === 1 ? undefined : view.snapshot
    try {
      const result = await listKugouAccountPlaylists(
        account,
        (page - 1) * kugouPlaylistPageSize,
        request.signal,
        snapshot
      )
      if (request.signal.aborted) return
      if (snapshot && result.total !== view.total)
        throw new Error('酷狗歌单数量已变化，请刷新目录。')
      view.items = result.items
      view.snapshot = result.snapshotId
      view.total = result.total
    } catch (error) {
      if (!request.signal.aborted)
        view.error = error instanceof Error ? error.message : String(error)
    } finally {
      if (!request.signal.aborted) view.loading = false
    }
  },
  { immediate: true }
)

// 通过原生来源引用识别本机副本，与同名公开歌单独立。
function isImported(item: KugouAccountPlaylist): boolean {
  const account = identity.value
  return (
    !!account &&
    player.state.imported.some(
      list =>
        list.id ===
        'kugou:' +
          kugouAccountPlaylistId({ ...account, reference: item.reference })
    )
  )
}

// 完整读回同一歌单快照后才保存，失败保留上次副本。
async function importPlaylist(item: KugouAccountPlaylist): Promise<void> {
  const account = identity.value
  if (!account || pendingImport) return
  const request = new AbortController()
  pendingImport = request
  view.importing = item.reference
  try {
    const playlist = await importKugouAccountPlaylist(
      account,
      item,
      request.signal
    )
    request.signal.throwIfAborted()
    player.saveImportedPlaylist(playlist)
    notify(`已保存《${item.title}》 · ${playlist.tracks.length} 首`)
  } catch (error) {
    if (!request.signal.aborted)
      notify(error instanceof Error ? error.message : String(error), 'error')
  } finally {
    if (pendingImport === request) {
      pendingImport = undefined
      view.importing = ''
    }
  }
}
</script>

<template>
  <BaseDialog
    v-model="open"
    :labelled-by="titleId"
    :described-by="helpId"
    class="kugou-playlist-dialog"
  >
    <header
      class="flex shrink-0 items-start justify-between gap-3 border-b border-white/10 px-5 py-4"
    >
      <div class="min-w-0">
        <h2
          :id="titleId"
          class="m-0 text-base font-bold"
        >
          酷狗账号歌单
        </h2>
        <p
          :id="helpId"
          class="mt-1 mb-0 truncate text-xs text-white/65"
          :title="accountLabel"
        >
          {{ accountLabel }}
        </p>
      </div>
      <BaseButton
        class="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/5 text-lg hover:bg-white/10"
        icon="x"
        aria-label="关闭酷狗账号歌单"
        @click="open = false"
      />
    </header>
    <div
      data-kugou-account-playlists
      class="panel-scroll min-h-24 flex-1 overflow-y-auto px-4 py-3"
      :aria-busy="view.loading"
    >
      <div
        v-if="view.loading || view.error || !view.items.length"
        class="grid min-h-[150px] place-items-center text-center text-[13px] text-white/70"
        role="status"
      >
        {{
          view.loading
            ? '正在读取酷狗账号歌单…'
            : view.error || '账号暂时没有可导入的歌单。'
        }}
      </div>
      <ul
        v-else
        class="m-0 grid list-none gap-2 p-0"
      >
        <li
          v-for="item in view.items"
          :key="item.reference"
          class="flex min-h-14 items-center gap-3 rounded-[13px] border border-white/10 bg-white/5 px-3 py-2"
        >
          <CoverThumbnail
            :size="36"
            :src="item.coverUrl || defaultCover"
            class="size-9 shrink-0 rounded-lg object-cover"
            alt=""
            loading="lazy"
          />
          <div class="min-w-0 flex-1">
            <strong
              class="block truncate text-[13px]"
              :title="item.title"
              >{{ item.title }}</strong
            >
            <span class="text-xs text-white/60"
              >{{ item.kind === 'created' ? '自建' : '收藏'
              }}{{
                item.trackCount == null ? '' : ' · ' + item.trackCount + ' 首'
              }}</span
            >
          </div>
          <BaseButton
            class="min-h-8 shrink-0 rounded-full border border-white/20 px-3 text-xs font-semibold hover:bg-white/10"
            :loading="view.importing === item.reference"
            :disabled="!!view.importing"
            :aria-label="(isImported(item) ? '更新 ' : '导入 ') + item.title"
            @click="importPlaylist(item)"
            >{{ isImported(item) ? '更新' : '导入' }}</BaseButton
          >
        </li>
      </ul>
    </div>
    <footer
      class="panel-actions flex shrink-0 flex-wrap items-center justify-between gap-2 px-5"
    >
      <BaseButton
        class="min-h-8 rounded-full border border-white/20 px-3 text-xs font-semibold hover:bg-white/10"
        :disabled="view.loading || !!view.importing"
        @click="resetDirectory"
        >刷新目录</BaseButton
      >
      <PaginationBar
        v-model:current="view.page"
        page-key="kugou-account-playlists"
        compact
        :page-size="kugouPlaylistPageSize"
        :total="view.total"
        unit="个歌单"
        :disabled="!!view.error || !!view.importing"
        :loading="view.loading"
      />
    </footer>
  </BaseDialog>
</template>

<style scoped>
.kugou-playlist-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100vw - 28px));
  max-height: calc(100dvh - 28px);
  padding: 0;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 16px;
  color: white;
  background: rgb(25 25 33 / 91%);
  backdrop-filter: blur(18px);
  box-shadow: 0 20px 72px #0007;
}
.kugou-playlist-dialog[open] {
  display: flex;
}
:global(.liquid-win .kugou-playlist-dialog) {
  border-color: rgb(255 255 255 / 36%);
  background: linear-gradient(145deg, rgb(58 57 73 / 90%), rgb(21 22 31 / 89%));
  backdrop-filter: blur(16px) saturate(1.4);
  box-shadow:
    inset 0 1px 1px #ffffff55,
    0 20px 72px #0007;
}
</style>
