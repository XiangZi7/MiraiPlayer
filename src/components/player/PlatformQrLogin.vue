<script setup lang="ts">
import { computed } from 'vue'
import type { MusicPlatform } from '@/api'
import type { QrLoginProfile, QrScanPreview } from '@/api/auth'
import type { LoginViewStatus } from '@/services/platform-login'
import { platformNames } from '@/services/player/catalog'
import { rememberPlayback } from '@/services/player/playback-session'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlatformLoginQr from '@/components/player/PlatformLoginQr.vue'

const props = defineProps<{
  platform: MusicPlatform | null
  status: LoginViewStatus
  qrCodeUrl: string
  error: string
  profile: QrLoginProfile | null
  scanPreview?: QrScanPreview | null
  busy: boolean
  commentsOutcome?: 'granted' | 'missing'
  retryAvailable?: boolean
}>()
const emit = defineEmits<{
  profile: [input: string]
}>()
const platformLabel = computed(() =>
  props.platform ? platformNames[props.platform] : '音乐平台'
)
const compact = computed(() => props.platform === 'netease')
// 扫码状态只显示已确认的当次进度，评论权限以服务端实际授权为准。
const message = computed(() => {
  if (props.commentsOutcome === 'granted')
    return '评论权限已生效，可以发表评论、回复和点赞。'
  if (props.commentsOutcome === 'missing')
    return '本次扫码未开通评论权限。勾选「评论互动」后可重新扫码。'
  switch (props.status) {
    case 'idle':
    case 'creating':
      return '正在向音乐平台申请二维码…'
    case 'waiting':
      return `请使用${platformLabel.value} App 扫码，并在 App 内确认。`
    case 'scanned':
      return `已扫码，请在${platformLabel.value} App 内确认登录。`
    case 'authorized':
      return props.platform === 'kugou'
        ? '酷狗账号已确认，正在关联公开资料。'
        : props.busy
          ? '账号已确认，正在读取公开歌单…'
          : '账号已确认。'
    case 'expired':
      return '二维码已过期。'
    case 'error':
      return props.error || '本次扫码未完成。'
  }
})
const showQr = computed(
  () =>
    !!props.qrCodeUrl &&
    (props.status === 'waiting' || props.status === 'scanned')
)
</script>

<template>
  <section
    :class="
      compact
        ? 'connection-qr @container rounded-[14px] border p-3'
        : 'mt-5 text-center'
    "
    aria-label="扫码登录"
  >
    <PlatformLoginQr
      :src="showQr ? qrCodeUrl : undefined"
      :alt="'使用' + platformLabel + ' App 扫描此登录二维码'"
      :message="message"
      :loading="status === 'idle' || status === 'creating'"
      :scanned="status === 'scanned'"
      :scan-preview="status === 'scanned' ? scanPreview : null"
      :failed="status === 'error' || status === 'expired'"
      :compact="compact"
      :retry-available="retryAvailable"
    >
      <template
        v-if="
          compact && (status !== 'authorized' || commentsOutcome === 'granted')
        "
        #title
      >
        <h3 class="m-0 mb-1 text-sm font-semibold text-white/95">
          {{ commentsOutcome === 'granted' ? '授权完成' : '扫码确认' }}
        </h3>
      </template>
      <template #details>
        <p
          v-if="compact && (status === 'waiting' || status === 'scanned')"
          class="mt-2 mb-0 text-[11px] leading-relaxed text-white/65"
        >
          {{
            rememberPlayback
              ? '扫码后可同步红心、读取每日推荐与会员权益，并在此 Windows 设备上记住登录。'
              : '扫码后，本次会话可同步红心，读取每日推荐与会员权益。'
          }}
        </p>
      </template>
    </PlatformLoginQr>
    <p
      v-if="error && status !== 'error'"
      class="mt-2 text-[12px] leading-relaxed text-red-300"
      role="alert"
    >
      {{ error }}
    </p>
    <BaseButton
      v-if="status === 'authorized' && profile && !commentsOutcome"
      class="mt-2 min-h-11 rounded-full bg-white px-5 text-[12px] font-extrabold text-[#121218]"
      :loading="busy"
      @click="emit('profile', profile.userId)"
      >{{
        busy
          ? '正在读取…'
          : platform === 'kugou'
            ? '确认关联资料'
            : '重试读取公开歌单'
      }}</BaseButton
    >
    <p
      v-if="!compact"
      class="mt-4 mb-0 text-[11px] leading-relaxed text-white/55"
    >
      酷狗扫码可关联公开资料，公开歌单可通过分享链接导入。
    </p>
  </section>
</template>

<style scoped>
.connection-qr {
  border-color: rgb(255 255 255 / 12%);
  background: rgb(0 0 0 / 12%);
}

.liquid-win .connection-qr {
  border-color: rgb(255 255 255 / 22%);
  background: linear-gradient(160deg, rgb(255 255 255 / 9%), rgb(0 0 0 / 13%));
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 12%);
}
</style>
