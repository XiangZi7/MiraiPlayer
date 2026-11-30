<script setup lang="ts">
import TrayMenu from '@/components/tray/TrayMenu.vue'
import NotificationHost from '@/components/ui/NotificationHost.vue'
import { useTrayMenu } from '@/composables/useTrayMenu'

const {
  snapshot,
  glassStyle,
  nativeBackdrop,
  motion,
  miniEnabled,
  busy,
  volume,
  cycle,
  opened,
  run,
  setVolume,
  dismiss,
  resize,
} = useTrayMenu()
</script>

<template>
  <!-- 仅在卡片外保留透明阴影画布，菜单不使用主播放器窗口外框。 -->
  <div
    class="native-tray"
    :class="{ calm: !motion }"
    @contextmenu.prevent
  >
    <!-- 自定义托盘的快捷操作和当前曲目。 -->
    <TrayMenu
      :snapshot="snapshot"
      :glass-style="glassStyle"
      :native-backdrop="nativeBackdrop"
      :motion="motion"
      :mini-enabled="miniEnabled"
      :busy="busy"
      :volume="volume"
      :cycle="cycle"
      :opened="opened"
      @action="run"
      @playback="run"
      @volume="setVolume"
      @dismiss="dismiss"
      @resize="resize"
    />
    <!-- 原生操作失败时复用应用的通知样式，菜单高度保持稳定。 -->
    <NotificationHost class="tray-notification" />
  </div>
</template>

<style scoped>
:global(html[data-tray-surface]),
:global(html[data-tray-surface] body),
:global(html[data-tray-surface] #app) {
  background: transparent !important;
}
.native-tray {
  /* 与原生托盘窗口的 SURFACE_INSET 保持一致。 */
  --tray-inset: 24px;
  position: relative;
  width: 100%;
  height: 100%;
  padding: var(--tray-inset);
  background: transparent;
}
.tray-notification {
  inset-inline: calc(var(--tray-inset) + 6px);
  top: calc(var(--tray-inset) + 78px);
}
</style>
