<script setup lang="ts">
import {
  computed,
  onActivated,
  reactive,
  toRefs,
  useTemplateRef,
  watch,
} from 'vue'
import { Icon } from '@iconify/vue/offline'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseCheckbox from '@/components/ui/BaseCheckbox.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { uiIcons } from '@/components/ui/icon-data'
import ContentImportHeader from '@/components/player/ContentImportHeader.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { isNativeStorageSupported } from '@/services/storage'
import { pickLocalAudio } from '@/services/player/local-audio'
import { notify } from '@/services/notification'
import { usePlayerStore } from '@/stores/player'
const { state, tracks, controller } = usePlayer()
const {
  registerLocalTracks,
  loadLocalAudioLibrary,
  createCustomPlaylist,
  addTracksToCustomPlaylist,
} = usePlayerStore()
const native = isNativeStorageSupported()
const NEW_PLAYLIST = '__new_playlist__'
const view = reactive({
  // 系统选择器保持单一活动操作，选择时给对应按钮显示进度。
  picking: null as 'files' | 'folder' | null,
  // 查询原生登记库时显示内容加载。
  reading: false,
  // 默认收起手动登记，保留已输入的资料。
  manualOpen: false,
  // 仅筛选当前本机曲库，无需写入全局搜索。
  query: '',
  // 当前勾选的曲库索引，随筛选结果自动清理。
  selected: new Set<number>(),
})
// 使用真实曲库位置，让统一列表继续处理播放、菜单和排序。
const uploadedIndices = computed(() =>
  tracks.map((_, index) => index).filter(index => tracks[index]!.mine)
)
// 按当前原生文件或网页会话的可用状态统计可播放的曲目。
const available = computed(
  () =>
    uploadedIndices.value.filter(index => tracks[index]?.localAudio?.available)
      .length
)
// 桌面端只统计已登记但当前无法访问的文件。
const unavailable = computed(() =>
  native
    ? uploadedIndices.value.filter(index => {
        const audio = tracks[index]?.localAudio
        return audio && !audio.available
      }).length
    : 0
)
const { uploads, upMsg } = toRefs(state)
// 只有尚未登记且持有文件的队列项可以加入曲库。
const pendingFiles = computed(
  () => uploads.value.filter(item => !!item.file && !item.added).length
)
const librarySearch = useTemplateRef<HTMLInputElement>('librarySearch')
const keyword = computed(() =>
  view.query.normalize('NFKC').trim().toLowerCase()
)
// 与歌单内搜索一致，按歌名、歌手和专辑匹配，并保留曲目的原索引。
const matchingIndices = computed(() => {
  if (!keyword.value) return uploadedIndices.value
  const words = keyword.value.split(/\s+/)
  return uploadedIndices.value.filter(index => {
    const track = tracks[index]!
    const text = [track.title, track.artist, track.album]
      .join(' ')
      .normalize('NFKC')
      .toLowerCase()
    return words.every(word => text.includes(word))
  })
})

// 新的搜索词应从匹配列表的第一页显示。
watch(keyword, () => {
  state.pg.up = 1
})
// 搜索筛选或曲库刷新后只保留当前结果中的勾选，避免批量操作隐藏曲目。
watch(matchingIndices, indices => {
  const visible = new Set(indices)
  for (const index of view.selected) {
    if (!visible.has(index)) view.selected.delete(index)
  }
})

const selectedCount = computed(() =>
  matchingIndices.value.reduce(
    (count, index) => count + (view.selected.has(index) ? 1 : 0),
    0
  )
)
const allSelected = computed(
  () =>
    matchingIndices.value.length > 0 &&
    selectedCount.value === matchingIndices.value.length
)
// 批量操作菜单列出可追加的自建歌单，并保留一键新建入口。
const playlistOptions = computed(() => [
  ...state.myLists
    .filter(item => !!item.id)
    .map(item => ({
      value: item.id!,
      label: item.name,
      detail: item.count ? `${item.count} 首` : undefined,
    })),
  { value: NEW_PLAYLIST, label: '新建歌单并添加' },
])

// 全选框按当前筛选结果选择或清空所有匹配曲目。
function toggleAllSelected(checked: boolean): void {
  for (const index of matchingIndices.value) {
    if (checked) view.selected.add(index)
    else view.selected.delete(index)
  }
}
// 单行复选框只改变对应曲目的勾选状态，不影响播放。
function setTrackSelected(index: number, selected: boolean): void {
  if (selected) view.selected.add(index)
  else view.selected.delete(index)
}
// 本地歌单写入或校验失败时给出明确提示，避免成功文案覆盖错误。
function notifyPlaylistFailure(
  reason: 'storage' | 'limit' | 'unsupported' | undefined
): void {
  if (reason === 'limit') notify('本地歌单数量或曲目数已达上限。', 'error')
  else if (reason === 'unsupported')
    notify('网页临时文件或手动登记曲目无法保存到本地歌单。', 'error')
  else notify('本地歌单未能保存，请检查本机存储空间或权限。', 'error')
}
// 把当前勾选的曲目批量加入已有歌单或新建歌单，完成后清空选择。
function addSelectedToPlaylist(value: string): void {
  const indices = matchingIndices.value.filter(index =>
    view.selected.has(index)
  )
  if (!indices.length) return
  if (value === NEW_PLAYLIST) {
    const result = createCustomPlaylist(indices)
    if (!result.playlist || !result.saved) {
      notifyPlaylistFailure(result.reason)
      return
    }
    notify(
      `已添加 ${result.playlist.count} 首到《${result.playlist.name}》` +
        (result.skipped ? `，跳过 ${result.skipped} 首无法保存的曲目` : '')
    )
    view.selected.clear()
    return
  }
  const playlist = state.myLists.find(item => item.id === value)
  if (!playlist) return
  const result = addTracksToCustomPlaylist(value, indices)
  if (!result) return
  if (!result.saved) {
    notifyPlaylistFailure(result.reason)
    return
  }
  if (result.added) {
    notify(
      `已添加 ${result.added} 首到《${playlist.name}》` +
        (result.existing ? `，${result.existing} 首已存在` : '') +
        (result.skipped ? `，跳过 ${result.skipped} 首无法保存的曲目` : '') +
        (result.reason === 'limit' ? '（已达到曲目上限）' : '')
    )
    view.selected.clear()
  } else if (result.skipped) {
    notifyPlaylistFailure(result.reason ?? 'unsupported')
  } else if (result.existing) {
    notify(`所选的 ${result.existing} 首已在《${playlist.name}》中`)
    view.selected.clear()
  } else {
    notify('无法添加到歌单，请重试。', 'error')
  }
}

// 清空筛选时把键盘焦点交还给输入框。
function clearLibrarySearch(): void {
  view.query = ''
  librarySearch.value?.focus({ preventScroll: true })
}

// 原生选择器只返回此次允许的文件资料，取消时保持原有曲库。
async function chooseAudio(kind: 'files' | 'folder'): Promise<void> {
  if (view.picking) return
  view.picking = kind
  try {
    const result = await pickLocalAudio(kind)
    registerLocalTracks(result.tracks)
    const count = result.tracks.length
    if (count || result.skippedCount)
      notify(
        `已确认 ${count} 首本机曲目${result.skippedCount ? ` · 跳过 ${result.skippedCount} 个不可用文件` : ''}`
      )
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '无法导入本机音频。',
      'error'
    )
  } finally {
    view.picking = null
  }
}

// 自动核对复用启动时的结果，手动检查则立即验证文件可用状态。
async function refreshLocalFiles(force = false): Promise<void> {
  if (!native || view.reading) return
  view.reading = true
  try {
    await loadLocalAudioLibrary(force)
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '无法读取本机曲库。',
      'error'
    )
  } finally {
    view.reading = false
  }
}
onActivated(() => refreshLocalFiles())
</script>

<template>
  <div
    class="page-panel import-files hidden"
    data-panel="upload"
    :data-motion-off="!state.settings.motion ? '' : undefined"
  >
    <ContentImportHeader title="本地曲目" />

    <section
      class="local-import-card mt-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl p-4"
      aria-labelledby="local-import-title"
      :data-drop="native ? undefined : ''"
    >
      <div class="flex min-w-0 flex-[1_1_16rem] items-start gap-3">
        <span
          class="local-icon grid size-10 shrink-0 place-items-center rounded-xl"
        >
          <Icon
            :icon="uiIcons.music"
            class="size-5"
            aria-hidden="true"
          />
        </span>
        <div class="min-w-0">
          <h4
            id="local-import-title"
            class="text-sm leading-5 font-bold"
          >
            添加本地音频
          </h4>
          <p class="mt-1 text-xs leading-[18px] text-white/75">
            <template v-if="native">
              可选择多个文件或整个文件夹，原文件留在原处。
            </template>
            <template v-else>
              <span class="local-drop-idle"
                >可以选择或拖入音频文件及文件夹。</span
              >
              <span class="local-drop-active">松开以添加到导入队列。</span>
            </template>
          </p>
          <p class="mt-1 text-xs leading-[18px] text-white/65">
            MP3、FLAC、AAC、M4A、WAV、OGG、OPUS
            <span
              v-if="!native"
              class="block"
              >网页重新载入后需重新选择。</span
            >
          </p>
        </div>
      </div>
      <div class="local-import-actions flex flex-wrap gap-2">
        <BaseButton
          icon="file-plus"
          class="banner-play local-action"
          :data-native-local-pick="native ? '' : undefined"
          :data-pick-files="native ? undefined : ''"
          :loading="view.picking === 'files'"
          :disabled="!!view.picking"
          @click="native && chooseAudio('files')"
        >
          选择文件
        </BaseButton>
        <BaseButton
          icon="folder-open"
          class="up-ghostbtn local-action"
          :data-native-local-folder-pick="native ? '' : undefined"
          :data-pick-dir="native ? undefined : ''"
          :loading="view.picking === 'folder'"
          :disabled="!!view.picking"
          @click="native && chooseAudio('folder')"
        >
          选择文件夹
        </BaseButton>
      </div>
      <template v-if="!native">
        <input
          type="file"
          data-file-input
          accept=".mp3,.flac,.aac,.m4a,.wav,.ogg,.opus"
          multiple
          hidden
        />
        <input
          type="file"
          data-dir-input
          webkitdirectory
          hidden
        />
      </template>
    </section>

    <section
      v-if="!native && uploads.length"
      class="mt-5"
      aria-labelledby="local-queue-title"
    >
      <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h4
            id="local-queue-title"
            class="text-sm leading-5 font-bold"
          >
            导入队列
          </h4>
          <p class="text-xs leading-[18px] text-white/65">
            {{
              pendingFiles
                ? `${pendingFiles} 个文件待加入`
                : '所有文件已加入曲库'
            }}
          </p>
        </div>
        <BaseButton
          icon="plus"
          class="up-ghostbtn local-action local-action--compact"
          :disabled="!pendingFiles"
          @click="controller()?.addUploadToLibrary()"
        >
          全部加入
        </BaseButton>
      </div>
      <ul class="m-0 grid list-none gap-2 p-0">
        <li
          v-for="(file, index) in uploads"
          :key="index"
          class="file-row flex items-center gap-3 rounded-[13px] border border-transparent px-3 py-2"
        >
          <span class="fi">
            <Icon
              :icon="uiIcons.music"
              class="size-4"
              aria-hidden="true"
            />
          </span>
          <div class="it">
            <b :title="file.name">{{ file.name }}</b>
            <span class="block truncate">
              {{ file.folder ? `文件夹「${file.folder}」 · ` : ''
              }}{{ file.size }} ·
              {{ file.ext || '音频' }}
            </span>
          </div>
          <span
            v-if="file.added"
            class="inline-flex shrink-0 items-center gap-1 text-xs leading-5 text-emerald-200"
          >
            <Icon
              :icon="uiIcons.check"
              class="size-4"
              aria-hidden="true"
            />
            已加入
          </span>
          <BaseButton
            v-else
            class="up-ghostbtn local-action local-action--compact shrink-0"
            @click="controller()?.addUploadToLibrary(index)"
          >
            加入曲库
          </BaseButton>
        </li>
      </ul>
    </section>

    <section
      class="local-library mt-5"
      aria-labelledby="local-library-title"
    >
      <div class="mb-2 flex flex-wrap items-start justify-between gap-2">
        <div>
          <div class="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h4
              id="local-library-title"
              class="text-sm leading-5 font-bold"
            >
              本机曲库
            </h4>
            <p
              v-if="uploadedIndices.length"
              class="text-xs leading-[18px] text-white/70"
            >
              {{ uploadedIndices.length }} 首 · {{ available }} 首可播放
            </p>
          </div>
          <p
            v-if="unavailable"
            class="mt-1 text-xs leading-[18px] text-white/75"
          >
            {{ unavailable }} 首文件不可用，可在曲目菜单中重新定位。
          </p>
        </div>
        <BaseButton
          v-if="native"
          icon="refresh-cw"
          class="up-ghostbtn local-action local-action--compact"
          :loading="view.reading && !!uploadedIndices.length"
          :disabled="view.reading"
          @click="refreshLocalFiles(true)"
        >
          检查文件
        </BaseButton>
      </div>
      <div
        v-if="uploadedIndices.length"
        class="local-library-search mb-2 flex max-w-sm items-center gap-2 rounded-[11px] px-3"
        role="search"
        aria-label="本机曲库搜索"
      >
        <Icon
          :icon="uiIcons.search"
          class="size-4 shrink-0 text-white/65"
          aria-hidden="true"
        />
        <input
          ref="librarySearch"
          v-model="view.query"
          data-local-library-search
          class="min-h-9 min-w-0 flex-1 bg-transparent text-[13px] leading-5 placeholder:text-white/65"
          type="search"
          placeholder="搜索歌名、歌手或专辑"
          aria-label="搜索本机曲库中的歌名、歌手或专辑"
          autocomplete="off"
        />
        <BaseButton
          v-if="view.query"
          icon="x"
          class="local-search-clear -mr-1.5 grid size-7 shrink-0 place-items-center rounded-full text-white/75 hover:bg-white/10 hover:text-white"
          data-local-library-search-clear
          aria-label="清空本机曲库搜索"
          @click="clearLibrarySearch"
        />
      </div>
      <div
        v-if="matchingIndices.length"
        class="local-select-bar mb-2 flex flex-wrap items-center gap-2 rounded-[13px] border border-white/10 px-3 py-2"
        data-local-selection-bar
      >
        <label
          class="inline-flex cursor-pointer items-center gap-2 text-xs leading-5 font-semibold text-white/85"
        >
          <BaseCheckbox
            :model-value="allSelected"
            aria-label="全选当前列表"
            data-local-select-all
            @update:model-value="toggleAllSelected"
          />
          全选
        </label>
        <span
          class="text-xs leading-5 text-white/65"
          data-local-selected-count
          >已选 {{ selectedCount }} 首</span
        >
        <BaseChoiceMenu
          class="ml-auto"
          label="选择歌单"
          display-value="添加到歌单"
          value=""
          action-menu
          :options="playlistOptions"
          :enabled="selectedCount > 0"
          :motion="state.settings.motion"
          @select="addSelectedToPlaylist"
        />
      </div>
      <div
        v-if="view.reading && !uploadedIndices.length"
        class="local-library-empty flex min-h-20 items-center justify-center gap-2 rounded-[13px] p-3 text-xs text-white/75"
        role="status"
      >
        <Icon
          :icon="uiIcons['loader-circle']"
          class="local-loading-icon size-4 motion-safe:animate-spin"
          aria-hidden="true"
        />
        正在读取本机曲库…
      </div>
      <TrackList
        v-else-if="matchingIndices.length"
        :indices="matchingIndices"
        list-key="up"
        play-as-queue
        selectable
        :selected-indices="view.selected"
        @toggle-select="setTrackSelected"
      />
      <div
        v-else-if="uploadedIndices.length"
        class="local-library-empty local-library-no-results rounded-[13px] px-3 py-4"
        data-empty-state
        role="status"
      >
        <p class="text-[13px] leading-5 font-semibold">没有匹配的曲目</p>
        <p class="text-xs leading-[18px] text-white/70">
          换个关键词，或清空搜索查看全部曲目。
        </p>
      </div>
      <div
        v-else
        class="local-library-empty flex items-center gap-3 rounded-[13px] p-3"
        data-empty-state
      >
        <span
          class="local-icon grid size-9 shrink-0 place-items-center rounded-[10px]"
        >
          <Icon
            :icon="uiIcons.list"
            class="size-4"
            aria-hidden="true"
          />
        </span>
        <div class="min-w-0">
          <p class="text-[13px] leading-5 font-semibold">曲库还没有曲目</p>
          <p class="text-xs leading-[18px] text-white/70">
            {{
              native
                ? '在上方选择音频文件或文件夹，即可加入曲库。'
                : '选择音频后，在导入队列点击「加入曲库」。'
            }}
          </p>
        </div>
      </div>
    </section>

    <div
      v-if="!native"
      class="my-4 border-t border-white/10 pt-2"
    >
      <BaseButton
        icon="pencil"
        class="local-manual-toggle flex min-h-9 w-full items-center gap-2 rounded-lg px-2 text-left text-[13px] leading-5 font-semibold text-white/80"
        data-local-manual-toggle
        :aria-expanded="view.manualOpen"
        aria-controls="local-manual-entry"
        @click="view.manualOpen = !view.manualOpen"
      >
        <span class="grow">手动登记曲目信息</span>
        <Icon
          :icon="uiIcons['chevron-right']"
          class="local-manual-chevron size-4 shrink-0"
          aria-hidden="true"
        />
      </BaseButton>
      <Transition
        name="local-disclosure"
        :css="state.settings.motion"
      >
        <div
          v-show="view.manualOpen"
          id="local-manual-entry"
          class="px-2 pt-2"
          :inert="!view.manualOpen"
        >
          <p class="mb-3 text-xs leading-[18px] text-white/70">
            此处仅登记歌曲资料。要播放曲目，请通过上方入口添加音频文件。
          </p>
          <form
            class="up-form grid items-end gap-2"
            @submit.prevent
          >
            <label>
              歌名 <span class="text-white/70">（必填）</span>
              <input
                type="text"
                data-up-title
                aria-required="true"
              />
            </label>
            <label>
              歌手
              <input
                type="text"
                data-up-artist
              />
            </label>
            <label>
              专辑
              <input
                type="text"
                data-up-album
              />
            </label>
            <BaseButton
              type="submit"
              icon="plus"
              class="up-add local-action rounded-[11px] border-none bg-white"
              data-up-add
            >
              登记曲目
            </BaseButton>
          </form>
          <p
            class="src-note"
            :class="{ 'mt-2': upMsg }"
            role="status"
          >
            {{ upMsg }}
          </p>
        </div>
      </Transition>
    </div>
  </div>
</template>

<style scoped>
.local-import-card {
  border: 1px solid rgb(255 255 255 / 13%);
  background:
    radial-gradient(
      ellipse at top left,
      rgb(140 146 234 / 13%),
      transparent 65%
    ),
    rgb(29 29 39 / 78%);
  box-shadow: 0 8px 22px rgb(0 0 0 / 13%);
  backdrop-filter: blur(16px);
  transition: border-color 160ms ease;
}

.liquid-win .local-import-card {
  border-color: rgb(226 230 255 / 25%);
  background:
    radial-gradient(
      ellipse at top left,
      rgb(143 157 248 / 21%),
      transparent 63%
    ),
    linear-gradient(155deg, rgb(77 81 113 / 42%), rgb(23 24 37 / 73%));
  box-shadow:
    inset 0 1px 0 rgb(248 249 255 / 14%),
    0 8px 22px rgb(0 0 0 / 17%);
  backdrop-filter: blur(20px) saturate(145%);
}

.local-import-card.drag {
  border-color: rgb(190 210 255 / 80%);
  box-shadow:
    inset 0 0 0 1px rgb(190 210 255 / 38%),
    0 8px 22px rgb(0 0 0 / 17%);
}

.local-drop-active,
.local-import-card.drag .local-drop-idle {
  display: none;
}

.local-import-card.drag .local-drop-active {
  display: inline;
}

.local-icon {
  border: 1px solid rgb(218 224 255 / 15%);
  background: rgb(177 187 255 / 12%);
  color: #e1e7ff;
}

.liquid-win .local-icon {
  border-color: rgb(218 224 255 / 28%);
  background: linear-gradient(
    160deg,
    rgb(177 187 255 / 24%),
    rgb(177 187 255 / 9%)
  );
  box-shadow: inset 0 1px 0 rgb(248 249 255 / 12%);
}

.local-action {
  display: inline-flex;
  min-height: 38px;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 7px 14px;
  font-size: 13px;
  font-weight: 700;
  line-height: 20px;
  white-space: nowrap;
  transition:
    filter 140ms ease,
    transform 140ms ease;
}

.local-action:not(.up-add) {
  border-radius: 999px;
}

.local-action--compact {
  min-height: 34px;
  padding: 5px 11px;
  font-size: 12px;
}

.local-action:disabled {
  cursor: default;
  opacity: 0.65;
}

.local-action:enabled:hover {
  filter: brightness(1.12);
}

.local-action:enabled:active {
  transform: translateY(1px);
}

.local-action:focus-visible,
.local-manual-toggle:focus-visible,
.local-search-clear:focus-visible,
.local-library-search:has(input:focus-visible) {
  outline: 2px solid #dce4ff;
  outline-offset: 2px;
}

.local-library-search {
  border: 1px solid rgb(255 255 255 / 15%);
  background: rgb(255 255 255 / 6%);
}

.liquid-win .local-library-search {
  border-color: rgb(235 238 255 / 22%);
  background: linear-gradient(
    155deg,
    rgb(219 227 255 / 14%),
    rgb(219 227 255 / 5%)
  );
}

.local-library-search input {
  outline: none;
}

.local-library-search input::-webkit-search-cancel-button {
  appearance: none;
}

.local-library-empty {
  border: 1px solid rgb(255 255 255 / 9%);
  background: rgb(255 255 255 / 4%);
}

.liquid-win .local-library-empty {
  border-color: rgb(235 238 255 / 17%);
  background: linear-gradient(
    155deg,
    rgb(219 227 255 / 11%),
    rgb(219 227 255 / 4%)
  );
  box-shadow: inset 0 1px 0 rgb(248 249 255 / 8%);
}

.local-manual-toggle {
  transition:
    background-color 160ms ease,
    color 160ms ease;
}

.local-manual-toggle:hover {
  background: rgb(255 255 255 / 7%);
  color: #fff;
}

.local-manual-chevron {
  transition: transform 160ms ease;
}

.local-manual-toggle[aria-expanded='true'] .local-manual-chevron {
  transform: rotate(90deg);
}

.local-disclosure-enter-active,
.local-disclosure-leave-active {
  transition:
    opacity 180ms ease,
    transform 180ms ease;
}

.local-disclosure-enter-from,
.local-disclosure-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}

[data-motion-off]
  :is(
    .local-import-card,
    .local-action,
    .local-manual-chevron,
    .local-manual-toggle
  ) {
  transition: none;
}

[data-motion-off] .local-action:active {
  transform: none;
}

[data-motion-off] .local-loading-icon {
  animation: none;
}

@container (max-width: 480px) {
  .local-import-actions {
    width: 100%;
  }

  .local-import-actions .local-action {
    flex: 1 0 auto;
  }
}

@media (prefers-reduced-motion: reduce) {
  .local-import-card,
  .local-action,
  .local-manual-chevron,
  .local-manual-toggle,
  .local-disclosure-enter-active,
  .local-disclosure-leave-active {
    transition: none;
  }

  .local-action:active {
    transform: none;
  }
}
</style>
