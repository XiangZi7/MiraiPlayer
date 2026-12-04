<script setup lang="ts">
import { computed, onActivated, reactive, toRefs } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import TrackList from '@/components/player/TrackList.vue'
import { usePlayer } from '@/composables/usePlayer'
import { isNativeStorageSupported } from '@/services/storage'
import { pickLocalAudio } from '@/services/player/local-audio'
import { notify } from '@/services/notification'
import { usePlayerStore } from '@/stores/player'
const { state, tracks, controller } = usePlayer()
const { registerLocalTracks, loadLocalAudioLibrary } = usePlayerStore()
const native = isNativeStorageSupported()
const view = reactive({
  // 系统选择器保持单一活动操作，选择时给对应按钮显示进度。
  picking: null as 'files' | 'folder' | null,
  // 查询原生登记库时显示内容加载。
  reading: false,
})
const uploadedIndices = computed(() =>
  tracks.map((_, index) => index).filter(index => tracks[index]!.mine)
)
const available = computed(
  () =>
    uploadedIndices.value.filter(index => tracks[index]?.localAudio?.available)
      .length
)
const { uploads, upAdded, upMsg } = toRefs(state)
const pendingFiles = computed(
  () => uploads.value.filter(item => !!item.file && !item.added).length
)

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
  <!-- upload 页面：保留原稿内容区域与交互顺序。 -->
  <div
    class="page-panel import-files hidden"
    data-panel="upload"
  >
    <div class="pg-head">
      <h3>本地曲目</h3>
      <p>
        {{
          native
            ? '选择音频文件或文件夹，原文件留在原处，可从音乐库播放。'
            : '选择或拖入音频文件，可在当前网页播放。重新载入后需要再次选择。'
        }}
      </p>
    </div>
    <!-- 页面分类与排序组件：复用公共标签条和原稿滑动胶囊。 -->
    <PlayerTabs
      class="pg-tabs mt-[16px] inline-flex max-w-[100%] flex-wrap gap-[4px] rounded-full p-[4px]"
      role="tablist"
      aria-label="内容导入分类"
      hook="data-src-tab"
      :options="[
        { label: '平台对接', value: 'connect' },
        { label: '本地曲目', value: 'upload' },
        { label: '下载管理', value: 'downloads' },
      ]"
    />
    <template v-if="native">
      <div class="up-drop mt-4 rounded-[18px] px-5 py-7 text-center">
        <b>选择本机音频</b>
        <p class="mt-2 text-[13px] text-white/65">
          支持 MP3、FLAC、AAC、M4A、WAV、OGG、OPUS，可一并读取子文件夹。
        </p>
        <div class="up-pickrow flex flex-wrap justify-center gap-2">
          <BaseButton
            class="banner-play min-h-[38px] rounded-full px-[18px] text-[13px] font-extrabold"
            data-native-local-pick
            :loading="view.picking === 'files'"
            :disabled="!!view.picking"
            @click="chooseAudio('files')"
            >选择文件</BaseButton
          >
          <BaseButton
            class="up-ghostbtn min-h-[38px] rounded-full px-[18px] text-[13px] font-extrabold"
            :loading="view.picking === 'folder'"
            :disabled="!!view.picking"
            @click="chooseAudio('folder')"
            >选择文件夹</BaseButton
          >
        </div>
      </div>
      <div class="mt-5 flex flex-wrap items-center justify-between gap-2">
        <h4 class="import-section-title">
          本机曲库 · {{ available }} 首可播放
        </h4>
        <BaseButton
          class="up-ghostbtn min-h-8 rounded-full px-3 text-xs font-semibold"
          :disabled="view.reading"
          @click="refreshLocalFiles(true)"
          >检查文件</BaseButton
        >
      </div>
      <div
        v-if="view.reading && !uploadedIndices.length"
        class="grid min-h-36 place-items-center text-[13px]"
        role="status"
      >
        正在读取本机曲库…
      </div>
      <TrackList
        v-else
        :indices="uploadedIndices"
        list-key="up"
        play-as-queue
        empty-art="/images/pop-boombox.webp"
        empty="选择音频以加入本机曲库。"
      />
    </template>
    <template v-else>
      <div
        class="up-drop mt-[16px] rounded-[18px] p-[26px_18px] text-center"
        data-drop
      >
        <!-- 波普贴纸：黄星压在上传框右上角。 -->
        <span
          class="up-drop-star pop-sticker"
          style="--pop-sticker-angle: 10deg"
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24">
            <path
              class="sticker-halo"
              d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
            />
            <path
              class="sticker-star"
              d="M12 1.8l3.1 6.6 7.2.8-5.3 4.9 1.4 7.1L12 17.7l-6.4 3.5 1.4-7.1-5.3-4.9 7.2-.8z"
            />
          </svg>
        </span>
        <b>把音频文件或整个文件夹拖到这里</b>
        <p>
          可选择 MP3、FLAC、AAC、M4A、WAV、OGG、OPUS
          及子文件夹，播放取决于浏览器支持的编码。
        </p>
        <div class="up-pickrow flex flex-wrap justify-center gap-[9px]">
          <!-- 页面操作按钮：选择文件。 -->
          <BaseButton
            class="banner-play inline-flex min-h-[38px] items-center gap-[8px] rounded-full border-none p-[9px_18px] text-[13px] font-extrabold"
            data-pick-files
            >选择文件</BaseButton
          ><!-- 页面操作按钮：选择文件夹。 -->
          <BaseButton
            class="up-ghostbtn min-h-[38px] rounded-full p-[9px_18px] text-[13px] font-extrabold"
            data-pick-dir
            >选择文件夹</BaseButton
          >
        </div>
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
      </div>
      <div
        class="lib-stats mt-[16px] grid grid-cols-[repeat(4,1fr)] gap-[10px]"
      >
        <div>
          <b>{{ uploads.length }}</b><span>队列文件</span>
        </div>
        <div>
          <b>{{ available }}</b><span>本机音频</span>
        </div>
        <div>
          <b>{{ pendingFiles }}</b
          ><span>待加入曲库</span>
        </div>
        <div><b class="stat-text">本次会话</b><span>保留时长</span></div>
      </div>
      <div class="mt-5 flex flex-wrap items-center justify-between gap-2">
        <h4 class="import-section-title">导入队列</h4>
        <BaseButton
          v-if="uploads.length"
          icon="plus"
          class="up-ghostbtn inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-xs font-semibold"
          :disabled="!pendingFiles"
          @click="controller()?.addUploadToLibrary()"
          >全部加入</BaseButton
        >
      </div>
      <!-- 本地文件队列：展示真实文件名与大小，加入同一曲库。 -->
      <div>
        <div
          v-for="(file, index) in uploads"
          :key="index"
          class="file-row mb-[7px] flex items-center gap-[11px] rounded-[13px] border border-transparent p-[9px_11px]"
        >
          <span class="fi">♪</span
          ><span class="it"
            ><b>{{ file.name }}</b
            ><span
              >{{ file.folder ? '文件夹「' + file.folder + '」 · ' : ''
              }}{{ file.size }} · {{ file.ext || 'AUDIO' }}</span
            ></span
          ><!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
          <BaseButton
            class="imp-pick min-h-[30px] flex-none rounded-full p-[6px_12px] text-[11.5px] font-extrabold"
            :class="{ on: file.added }"
            :disabled="file.added"
            @click="controller()?.addUploadToLibrary(index)"
            >{{ file.added ? '已加入' : '加入曲库' }}</BaseButton
          >
        </div>
      </div>
      <!-- 导入队列空态：复用收音机波普贴纸，配合文案说明登记入口。 -->
      <div
        v-if="!uploads.length"
        class="flex min-h-35 flex-col items-center justify-center gap-3 px-4 py-4 text-center text-[12.5px] text-white/65"
        data-empty-state
      >
        <img
          class="pop-sticker pop-sticker--framed size-28 rounded-2xl object-cover"
          style="--pop-sticker-angle: -3deg"
          src="/images/pop-boombox.webp"
          alt=""
          loading="lazy"
          decoding="async"
        />
        <p>选择音频文件后，可从队列加入本机曲库。</p>
      </div>
      <h4 class="import-section-title">手动登记曲目信息</h4>
      <form
        class="up-form grid items-end gap-2"
        @submit.prevent
      >
        <label
          >歌名 <span class="text-white/55">（必填）</span>
          <input
            type="text"
            data-up-title
            aria-required="true"
          />
        </label>
        <label
          >歌手<input
            type="text"
            data-up-artist
        /></label>
        <label
          >专辑<input
            type="text"
            data-up-album
        /></label>
        <!-- 页面操作按钮：加入音乐库。 -->
        <BaseButton
          type="submit"
          class="up-add min-h-[38px] rounded-[11px] border-none bg-white px-4 font-bold whitespace-nowrap"
          data-up-add
          >登记曲目</BaseButton
        >
      </form>
      <div
        v-if="upMsg"
        class="src-note mt-2"
      >
        {{ upMsg }}
      </div>
      <h4 class="import-section-title">
        本机曲库 · <span>{{ upAdded }}</span> 首
      </h4>
      <!-- 歌曲列表组件：统一曲目选择、排序、分页及播放状态。 -->
      <TrackList
        :indices="uploadedIndices"
        list-key="up"
        play-as-queue
        empty-art="/images/pop-radio.webp"
        empty="暂无已登记曲目"
      />
    </template>
  </div>
</template>

<style scoped>
/* 页头标题与首页版块标题同规格。 */
.pg-head h3 {
  font-size: 17px;
}
/* 上传框作贴纸定位锚点，虚线框本体与拖拽状态不变。 */
.up-drop {
  position: relative;
}
/* 星星贴纸：外圈白星作贴纸白边，内星黄底粗黑描边；倾斜与投影走共享 .pop-sticker。 */
.up-drop-star {
  position: absolute;
  top: -13px;
  right: 22px;
  z-index: 1;
  width: 36px;
  height: 36px;
}
.up-drop-star svg {
  display: block;
  width: 100%;
  height: 100%;
}
.up-drop-star .sticker-halo {
  fill: #fff;
}
.up-drop-star .sticker-star {
  fill: var(--pop-yellow);
  stroke: var(--pop-ink);
  stroke-width: 1.4;
  transform: scale(0.76);
  transform-origin: center;
}
</style>
