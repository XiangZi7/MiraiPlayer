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
  reconnecting?: boolean
  busy: boolean
}>()
const emit = defineEmits<{
  profile: [input: string]
  retry: []
}>()
const platformLabel = computed(() =>
  props.platform ? platformNames[props.platform] : '音乐平台'
)
const compact = computed(() => props.platform === 'netease')
// 确认后只获取歌单目录，用户在下一步勾选需要导入的歌单。
const message = computed(() => {
  if (props.reconnecting)
    return props.status === 'scanned'
      ? '已扫码，正在重新查询确认结果，无需重复扫码。'
      : '连接暂时中断，正在重新查询扫码结果…'
  switch (props.status) {
    case 'idle':
    case 'creating':
      return '正在向音乐平台申请二维码…'
    case 'waiting':
      if (props.platform === 'kugou')
        return '请用酷狗音乐或酷狗概念版扫码，并在手机上确认。'
      return `请使用${platformLabel.value} App 扫码，并在 App 内确认。`
    case 'scanned':
      if (props.platform === 'kugou') return '已扫码，请在手机上确认登录。'
      return `已扫码，请在${platformLabel.value} App 内确认登录。`
    case 'authorized':
      return props.platform === 'kugou'
        ? props.busy
          ? '正在读取酷狗歌单目录…'
          : '酷狗账号已确认。'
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
      :loading="
        status === 'idle' ||
        status === 'creating' ||
        (status === 'authorized' && !compact && busy)
      "
      :scanned="status === 'scanned'"
      :scan-preview="status === 'scanned' ? scanPreview : null"
      :failed="status === 'error' || status === 'expired'"
      :retry-available="platform === 'kugou'"
      :compact="compact"
      @retry="emit('retry')"
    >
      <template
        v-if="compact"
        #title
      >
        <h3 class="m-0 mb-1 text-sm font-semibold text-white/95">扫码确认</h3>
      </template>
      <template #details>
        <p
          v-if="compact && (status === 'waiting' || status === 'scanned')"
          class="mt-2 mb-0 text-[11px] leading-relaxed text-white/65"
        >
          {{
            rememberPlayback
              ? '扫码会申请当前可用的全部账号权限，并在此 Windows 设备上记住登录。'
              : '扫码会为本次会话申请当前可用的全部账号权限。'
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
      v-if="status === 'authorized' && profile && (compact || !busy)"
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
      扫码会关联头像和昵称，不会修改酷狗云端歌单。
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
