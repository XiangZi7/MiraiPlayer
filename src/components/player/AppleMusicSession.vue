<script setup lang="ts">
import { onUnmounted } from 'vue'
import {
  appleSession,
  appleFrameUrl,
  connectApple,
  disconnectApple,
} from '@/services/player/apple-music'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'

// 关闭后释放未完成的授权页面，保留已授权的同一播放器。
function close(): void {
  if (!appleSession.authorized && !appleSession.visible) disconnectApple()
}
onUnmounted(disconnectApple)
</script>

<template>
  <BaseDialog
    v-model="appleSession.visible"
    labelled-by="apple-login-title"
    @close="close"
  >
    <div class="flex items-center justify-between gap-4">
      <strong id="apple-login-title">Apple Music</strong>
      <BaseButton
        icon="x"
        aria-label="关闭授权"
        class="rounded-full p-2 hover:bg-white/10"
        @click="appleSession.visible = false"
      />
    </div>
    <iframe
      :src="appleFrameUrl"
      title="Apple Music 登录"
      allow="autoplay; encrypted-media"
      sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-forms"
      @load="connectApple"
    />
  </BaseDialog>
</template>

<style scoped>
dialog {
  margin: auto;
  width: min(390px, 94vw);
  padding: 18px 22px;
  color: white;
  border-radius: 22px;
  background: rgb(28 25 37/0.93);
  backdrop-filter: blur(26px);
  border: 1px solid #ffffff26;
  box-shadow: 0 20px 70px #0005;
}
dialog::backdrop {
  background: #0d071657;
}
.liquid-win dialog {
  background: linear-gradient(155deg, #615573d9, #241c36e6);
  border-color: #ffffff42;
  box-shadow:
    inset 0 1px #ffffff36,
    0 20px 70px #0005;
}
iframe {
  width: 100%;
  border: none;
  height: 134px;
}
</style>
