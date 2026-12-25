<script setup lang="ts">
import {
  computed,
  onDeactivated,
  onScopeDispose,
  reactive,
  toRefs,
  watch,
} from 'vue'
import { useI18n } from 'vue-i18n'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import { getNeteaseAccountMode } from '@/api/netease-home'
import { notify } from '@/services/notification'
import { playbackRevision } from '@/services/player/playback-session'
const { state: playerState, controller } = usePlayer()
const { t } = useI18n()
const state = reactive({
  // 首次播放与刷新共用同一个可取消的请求。
  fmLoading: false,
})
const { fmLoading } = toRefs(state)
const firstFmBatchLoading = computed(
  () => state.fmLoading && !playerState.radioOn
)
const homeVisible = computed(
  () => playerState.page === 'home' && !playerState.stage
)
let fmRequest: AbortController | undefined

// 取消尚未提交的节目请求并复位按钮，避免旧结果覆盖后续点播。
function cancelPrivateFm(): void {
  fmRequest?.abort()
  fmRequest = undefined
  state.fmLoading = false
}

// 页面、授权或当前播放改变后，丢弃原来等待的私人 FM 节目。
watch(
  [
    playbackRevision,

    homeVisible,
    () => playerState.queue,
    () => playerState.idx,
  ],
  cancelPrivateFm,
  { flush: 'sync' }
)
onDeactivated(cancelPrivateFm)
onScopeDispose(cancelPrivateFm)

// 读取当前授权账号的节目，以平台原序启动或刷新私人 FM 队列。
async function playPrivateFm(): Promise<void> {
  if (!homeVisible.value || fmRequest) return
  const request = new AbortController()
  fmRequest = request
  state.fmLoading = true
  try {
    const songs = await getNeteaseAccountMode('private-fm', request.signal)
    if (request.signal.aborted) return
    if (!controller()?.startPrivateFm(songs)) notify(t('privateFm.empty'))
  } catch {
    if (!request.signal.aborted) notify(t('privateFm.failed'), 'error')
  } finally {
    if (fmRequest === request) {
      fmRequest = undefined
      state.fmLoading = false
    }
  }
}

// 主按钮启动私人 FM，已启动时结束续播并取消还在等待的刷新。
function togglePrivateFm(): void {
  if (playerState.radioOn) {
    cancelPrivateFm()
    controller()?.stopPrivateFm()
  } else {
    void playPrivateFm()
  }
}
</script>
<template>
  <div class="discover-card daily-fm-actions relative min-w-0">
    <BaseButton
      class="album-cover"
      :aria-label="
        playerState.radioOn ? t('privateFm.stop') : t('privateFm.play')
      "
      :aria-busy="firstFmBatchLoading"
      :aria-disabled="firstFmBatchLoading"
      @click="togglePrivateFm"
    >
      <img
        src="/images/private-fm.jpg"
        alt=""
      />
      <span
        v-if="firstFmBatchLoading"
        class="absolute inset-0 grid place-items-center rounded-xl bg-black/40"
        role="status"
        >加载中…</span
      >
      <b>{{
        playerState.radioOn ? t('privateFm.stop') : t('privateFm.short')
      }}</b>
    </BaseButton>
    <Transition
      name="discovery-platform"
      :css="playerState.settings.motion"
    >
      <BaseButton
        v-if="playerState.radioOn"
        icon="refresh-cw"
        class="daily-fm-refresh"
        :loading="fmLoading"
        :aria-label="t('privateFm.refresh')"
        :title="t('privateFm.refresh')"
        @click="playPrivateFm"
      />
    </Transition>
  </div>
</template>
<style scoped>
.daily-fm-refresh {
  position: absolute;
  top: 10px;
  right: 10px;
  background: #15151cda;
  color: white;
  display: grid;
  place-items: center;
  border-radius: 50%;
  width: 36px;
  height: 36px;
}
.daily-fm-refresh:focus-visible {
  outline: 2px solid white;
}
@media (prefers-reduced-motion: no-preference) {
  .discovery-platform-enter-active,
  .discovery-platform-leave-active {
    transition: opacity 160ms ease;
  }
  .discovery-platform-enter-from,
  .discovery-platform-leave-to {
    opacity: 0;
  }
}
</style>
