<script setup lang="ts">
import { markRaw, reactive, useId, useTemplateRef, watch } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import { parseUniPlaylist, uniPlaylistMaxBytes, type UniPlaylistDocument } from '@/services/player/uni-playlist'
import { maxSavedTracks } from '@/services/player/preferences'
import { usePlayerStore } from '@/stores/player'

const open = defineModel<boolean>('open', { default: false })
const emit = defineEmits<{ imported: [id: string] }>()
const { state: playerState, controller } = usePlayer()
const store = usePlayerStore()
const titleId = useId()
const descriptionId = useId()
const fileField = useTemplateRef<HTMLInputElement>('fileField')
const state = reactive({
  /** 文件读取期间保留按钮位置与焦点。 */
  reading: false,
  /** 已通过格式校验的可导入文档。 */
  document: null as UniPlaylistDocument | null,
})
let revision = 0

// 关闭时取消本轮文件读取结果，不让前一次打开覆盖下一次选择。
watch(open, visible => {
  if (visible) return
  revision++
  state.reading = false
  state.document = null
  if (fileField.value) fileField.value.value = ''
}, { flush: 'sync' })

// 在用户操作中打开原生文件选择器，之后仍可重复选择同一份文档。
function chooseFile(): void {
  fileField.value?.click()
}

// 校验尺寸和结构后才展示摘要。直到选择目标前，文件不会改变播放器数据。
async function readFile(event: Event): Promise<void> {
  const field = event.target as HTMLInputElement
  const file = field.files?.[0]
  field.value = ''
  if (!file) return
  const attempt = ++revision
  state.document = null
  state.reading = true
  try {
    if (file.size > uniPlaylistMaxBytes) throw new Error('请选择 4 MiB 以内的 Uni Playlist 文件。')
    const document = parseUniPlaylist(await file.text())
    if (attempt === revision && open.value) state.document = markRaw(document)
  } catch (error) {
    if (attempt === revision && open.value)
      notify(error instanceof Error ? error.message : '无法读取 Uni Playlist 文件。', 'error')
  } finally {
    if (attempt === revision) state.reading = false
  }
}

// 将文件保存为独立的本机歌单副本，导入成功后由入口决定是否打开它。
function savePlaylist(): void {
  if (!state.document || state.reading) return
  try {
    const list = store.saveUniPlaylist(state.document)
    open.value = false
    notify('Uni Playlist 已保存到歌单。')
    if (list.id) emit('imported', list.id)
  } catch {
    notify('无法保存歌单，请检查本机存储空间。', 'error')
  }
}

// 将每个条目依次追加到队尾，保留正在播放的歌曲。
function addQueue(): void {
  const player = controller()
  const document = state.document
  if (!player || !document?.item_count || state.reading) return
  if (document.item_count + (playerState.queue?.length ?? 0) > maxSavedTracks) {
    notify(`播放队列最多可保存 ${maxSavedTracks} 首，请移出部分歌曲后再添加。`, 'error')
    return
  }
  const indices = store.registerUniTracks(document)
  player.appendTracks(indices)
  open.value = false
  notify(`已向队列添加 ${indices.length} 首。`)
}
</script>

<template>
  <!-- 文件导入弹窗：选择文件、核对歌单，再确认添加目标。 -->
  <BaseDialog v-model="open" :labelled-by="titleId" :described-by="descriptionId">
    <div class="flex max-h-[calc(100dvh-34px)] min-h-0 flex-col">
      <!-- 内容区独立滚动，操作栏在窄窗口中保持可见。 -->
      <div class="panel-scroll min-h-0 space-y-3 overflow-y-auto px-5 pt-5 pb-4">
        <h2 :id="titleId" class="text-base font-semibold">导入 Uni Playlist</h2>
        <p :id="descriptionId" class="text-xs leading-relaxed text-white/65">
          选择 4 MiB 以内的 TuneWeave v1 文件。支持网易云、酷我、QQ 音乐、咪咕和汽水的歌曲，每份最多 3,000 首。
        </p>
        <input ref="fileField" type="file" accept=".json,application/json" hidden @change="readFile" />
        <BaseButton
          class="min-h-8 rounded-lg border border-white/15 px-3 text-xs"
          icon="file-up"
          :disabled="state.reading"
          autofocus
          data-uni-file-picker
          @click="chooseFile"
        >{{ state.reading ? '正在读取…' : '选择歌单文件' }}</BaseButton>
        <Transition name="uni-preview" :css="playerState.settings.motion">
          <div v-if="state.document" role="status" class="min-w-0 space-y-1 rounded-lg border border-white/10 bg-white/5 p-3">
            <p class="truncate text-sm font-medium" :title="state.document.name">{{ state.document.name }}</p>
            <p class="text-xs text-white/65">{{ state.document.item_count }} 首</p>
          </div>
        </Transition>
      </div>
      <!-- 按用户选择保存副本或追加队列，关闭按钮始终可用。 -->
      <div class="panel-actions flex shrink-0 flex-wrap justify-end gap-2 px-5 py-3">
        <BaseButton class="min-h-8 rounded-lg px-3 text-xs" @click="open = false">关闭</BaseButton>
        <BaseButton class="min-h-8 rounded-lg border border-white/15 px-3 text-xs" :disabled="!state.document?.item_count || state.reading" data-uni-add-queue @click="addQueue">添加到队列</BaseButton>
        <BaseButton class="min-h-8 rounded-lg bg-white/15 px-3 text-xs" :disabled="!state.document || state.reading" data-uni-save-playlist @click="savePlaylist">保存到歌单</BaseButton>
      </div>
    </div>
  </BaseDialog>
</template>

<style scoped>
@media (prefers-reduced-motion: no-preference) {
  .uni-preview-enter-active,
  .uni-preview-leave-active {
    transition: opacity 180ms ease;
  }
  .uni-preview-enter-from,
  .uni-preview-leave-to {
    opacity: 0;
  }
}
</style>
