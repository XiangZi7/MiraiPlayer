<script setup lang="ts">
import { computed } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  audioOutputOptions,
  systemAudioOutput,
} from '@/services/player/audio-output'

defineProps<{ above?: boolean }>()
const { state, setSetting, requestOutputDevice } = usePlayer()
const authorization = '\u0000'
const options = computed(() => {
  const items: { value: string; label: string; disabled?: boolean }[] =
    audioOutputOptions(state.audioOutput.devices)
  if (state.audioOutput.canRequest && requestOutputDevice)
    items.push({
      value: authorization,
      label: '授权音频设备…',
      disabled: state.audioOutput.busy,
    })
  return items
})
const activeLabel = computed(
  () =>
    options.value.find(item => item.value === state.audioOutput.active)
      ?.label ?? (state.audioOutput.active ? '设备不可用' : systemAudioOutput)
)
const hint = computed(() =>
  state.audioOutput.busy
    ? '正在切换歌曲输出设备'
    : `歌曲输出设备 · ${activeLabel.value}`
)

// 系统授权只由用户手势启动，其余选项交给当前播放器立即应用。
function selectOutput(value: string): void {
  if (value === authorization) requestOutputDevice?.()
  else setSetting('output', value)
}
</script>

<template>
  <BaseChoiceMenu
    label="歌曲输出设备"
    :value="state.audioOutput.active"
    :display-value="activeLabel"
    :above="above"
    :context-key="String(state.stage)"
    :options="options"
    :enabled="state.audioOutput.supported && options.length > 1"
    :busy="state.audioOutput.busy"
    :motion="state.settings.motion"
    @select="selectOutput"
  >
    <template #trigger="{ open, menuId, canOpen, openMenu, close }">
      <BaseButton
        class="ctl"
        data-volbtn
        aria-label="音量 70% — 点击静音"
        :aria-description="
          canOpen ? hint + '，右键或 Shift+F10 切换' : undefined
        "
        :aria-haspopup="canOpen ? 'menu' : undefined"
        :aria-expanded="canOpen ? open : undefined"
        :aria-controls="open ? menuId : undefined"
        :aria-keyshortcuts="canOpen ? 'Shift+F10' : undefined"
        :aria-busy="state.audioOutput.busy || undefined"
        @click="close()"
        @contextmenu.prevent.stop="openMenu()"
        @keydown.shift.f10.prevent.stop="openMenu()"
      />
    </template>
  </BaseChoiceMenu>
</template>
