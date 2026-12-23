<script setup lang="ts">
import { onBeforeUnmount, reactive, useTemplateRef, watch } from 'vue'
import { isTauri } from '@tauri-apps/api/core'
import { getCurrentWindow } from '@tauri-apps/api/window'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { notify } from '@/services/notification'
import {
  downloadAccess,
  lockDownloads,
  unlockDownloads,
} from '@/services/player/download-access'

const nativeSettings = isTauri() && getCurrentWindow().label === 'settings'
const version = __APP_INFO__.version
const input = useTemplateRef<HTMLInputElement>('passphrase')
const state = reactive({
  // 只有在版本号上连续操作五次才展开授权框。
  open: false,
  // 打开时固定本次操作，避免收到授权事件的瞬间跳到另一个表单。
  locking: false,
})
let presses = 0
let lastPress = 0

// 拦截系统连续触发的回车键，保留 Enter 和空格的原生单次确认。
function preventAutoRepeat(event: KeyboardEvent): void {
  if (event.repeat) event.preventDefault()
}

// 版本号同时接收鼠标和键盘点击，单次长按不能累积次数。
function pressVersion(event: MouseEvent): void {
  if (!nativeSettings || state.open || downloadAccess.busy) return
  const now = performance.now()
  presses = now - lastPress > 1500 ? 1 : presses + 1
  lastPress = now
  if (presses < 5) return
  presses = 0
  if (!downloadAccess.ready) {
    notify('正在确认本设备的授权，请稍后重试。')
    return
  }
  // 原生对话框关闭时会将焦点还给打开它的按钮。
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
  state.locking = downloadAccess.allowed
  state.open = true
}

// 口令只留在密码框里，关闭、提交和设置窗口卸载前立即移除。
function clearInput(): void {
  if (input.value) input.value.value = ''
}

// 已提交的授权操作由原生端确认结果，期间不能通过遮罩或 Escape 提前关闭。
function close(): void {
  if (downloadAccess.busy) return
  clearInput()
  state.open = false
}

// 其他窗口撤销授权后，旧的锁定确认不再有效。
watch(() => downloadAccess.allowed, close)
onBeforeUnmount(clearInput)

// 只向原生授权命令提交输入值，不写入可持久化的设置或窗口快照。
async function submit(): Promise<void> {
  if (!state.open || downloadAccess.busy) return
  const locking = state.locking
  const passphrase = input.value?.value ?? ''
  if (
    !locking &&
    (!passphrase.trim() || new TextEncoder().encode(passphrase).length > 1024)
  ) {
    notify(
      passphrase.trim() ? '口令过长，请检查后重试。' : '请输入口令。',
      'error'
    )
    input.value?.focus()
    return
  }
  clearInput()
  try {
    if (locking) await lockDownloads()
    else await unlockDownloads(passphrase)
    close()
    notify(
      locking
        ? '已锁定本设备，已下载的文件仍可播放。'
        : '已解锁，可在歌曲的更多操作中下载。'
    )
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '暂时无法确认授权，请稍后重试。',
      'error'
    )
    input.value?.focus()
  }
}
</script>

<template>
  <!-- 网页只展示版本信息，独立设置窗的原生按钮支持 Enter 和空格。 -->
  <component
    :is="nativeSettings ? BaseButton : 'span'"
    class="about-val flex-none rounded-lg text-right font-mono text-[11.5px] font-bold opacity-[.72]"
    :class="{ 'version-button': nativeSettings }"
    :aria-label="'版本 ' + version"
    :aria-haspopup="nativeSettings ? 'dialog' : undefined"
    data-about-version
    @keydown.enter="preventAutoRepeat"
    @blur="presses = 0"
    @click="pressVersion"
    >v{{ version }}</component
  >

  <!-- 原生顶层弹窗复用焦点管理、过渡、滚动区和固定操作栏。 -->
  <BaseDialog
    v-if="nativeSettings"
    :model-value="state.open"
    class="download-access"
    data-download-access
    labelled-by="download-access-title"
    described-by="download-access-hint"
    @update:model-value="close"
  >
    <form
      class="flex min-h-0 flex-col"
      autocomplete="off"
      :aria-busy="downloadAccess.busy"
      @submit.prevent="submit"
    >
      <div class="panel-scroll min-h-0 overflow-y-auto p-5">
        <h3
          id="download-access-title"
          class="m-0 text-[15px] leading-6 font-bold"
        >
          {{ state.locking ? '锁定本设备的歌曲下载？' : '解锁歌曲下载' }}
        </h3>
        <p
          id="download-access-hint"
          class="mt-1 mb-0 text-xs leading-5 text-white/75"
        >
          {{
            state.locking
              ? '已下载的文件会保留。再次下载需要重新验证口令。'
              : '验证后可在歌曲的更多操作中下载。授权仅在本设备生效，最长有效期为 30 天。'
          }}
        </p>
        <label
          v-if="!state.locking"
          class="mt-4 block text-xs leading-5 font-semibold"
          for="download-passphrase"
        >
          下载口令
          <input
            id="download-passphrase"
            ref="passphrase"
            autofocus
            type="password"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            :readonly="!state.open || downloadAccess.busy"
            class="mt-1.5 block h-10 w-full rounded-xl border border-white/20 bg-black/20 px-3 text-sm font-normal text-white focus:border-white/60"
          />
        </label>
      </div>
      <div class="panel-actions flex flex-wrap items-center justify-end gap-2">
        <BaseButton
          class="imp-pick access-action rounded-full px-4"
          data-download-access-cancel
          :disabled="downloadAccess.busy"
          @click="close"
          >取消</BaseButton
        >
        <BaseButton
          type="submit"
          data-download-access-submit
          class="access-action inline-flex items-center justify-center gap-1.5 rounded-full bg-white px-4 text-zinc-900"
          :icon="state.locking ? 'log-out' : 'check'"
          :loading="downloadAccess.busy"
          >{{ state.locking ? '锁定本设备' : '验证' }}</BaseButton
        >
      </div>
    </form>
  </BaseDialog>
</template>

<style scoped>
.version-button {
  min-height: 32px;
  padding-inline: 6px;
  margin-inline-end: -6px;
}
.version-button:hover {
  background: rgb(255 255 255 / 9%);
  opacity: 1;
}
.download-access[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  max-width: 380px;
  background: rgb(25 25 33 / 90%);
  border-color: rgb(255 255 255 / 20%);
  backdrop-filter: blur(18px);
}
.liquid-win .download-access[open] {
  border-color: rgb(255 255 255 / 36%);
  background: linear-gradient(145deg, rgb(58 57 73 / 88%), rgb(21 22 31 / 86%));
  backdrop-filter: blur(16px) saturate(1.4);
  box-shadow:
    inset 0 1px 1px #ffffff66,
    0 20px 72px #0007;
}
.access-action {
  min-height: 34px;
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}
.access-action:enabled:hover {
  opacity: 0.84;
}
.access-action:disabled {
  opacity: 0.6;
}
.version-button:active,
.access-action:enabled:active {
  transform: scale(0.97);
}
@media (prefers-reduced-motion: no-preference) {
  .version-button,
  .access-action {
    transition:
      transform 150ms ease,
      opacity 150ms ease,
      background-color 150ms ease;
  }
  .settings-calm .version-button,
  .settings-calm .access-action {
    transition: none;
  }
}
</style>
