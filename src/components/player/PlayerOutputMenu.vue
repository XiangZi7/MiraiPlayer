<script setup lang="ts">
import { computed } from 'vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { usePlayer } from '@/composables/usePlayer'
import { audioOutputOptions, systemAudioOutput } from '@/services/player/audio-output'

withDefaults(defineProps<{ variant?: 'icon' | 'compact'; above?: boolean }>(), { variant: 'icon', above: false })
const { state, setSetting, requestOutputDevice } = usePlayer()
const authorization = '\u0000'
const options = computed(() => {
  const items: { value: string; label: string; disabled?: boolean }[] = audioOutputOptions(state.audioOutput.devices)
  if (state.audioOutput.canRequest && requestOutputDevice)
    items.push({ value: authorization, label: '授权音频设备…', disabled: state.audioOutput.busy })
  return items
})
const activeLabel = computed(() => options.value.find(item => item.value === state.audioOutput.active)?.label
  ?? (state.audioOutput.active ? '设备不可用' : systemAudioOutput))
const hint = computed(() => state.audioOutput.busy ? '正在切换歌曲输出设备' : `歌曲输出设备 · ${activeLabel.value}`)

// 系统授权只由用户手势启动，其余选项交给当前播放器立即应用。
function selectOutput(value: string): void {
  if (value === authorization) requestOutputDevice?.()
  else setSetting('output', value)
}
</script>

<template>
  <BaseChoiceMenu
    :variant="variant"
    label="歌曲输出设备"
    :value="state.audioOutput.active"
    :display-value="variant === 'compact' ? `输出 · ${activeLabel}` : activeLabel"
    :hint="hint"
    :above="above"
    :context-key="String(state.stage)"
    :options="options"
    :enabled="state.audioOutput.supported && options.length > 1"
    :busy="state.audioOutput.busy"
    :motion="state.settings.motion"
    :trigger-icon="variant === 'icon' ? 'M5 4h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M8 20h8 M12 16v4' : undefined"
    @select="selectOutput"
  />
</template>
