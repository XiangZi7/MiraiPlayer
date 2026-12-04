<script setup lang="ts">
import { computed, onMounted, reactive } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  canConfigureGlobalShortcuts,
  captureGlobalShortcut,
  globalShortcutActions,
  readGlobalShortcuts,
  type GlobalShortcutAction,
  type GlobalShortcuts,
} from '@/services/player/global-shortcuts'
import { notify } from '@/services/notification'

const { state, setSetting } = usePlayer()
const view = reactive({
  /** 当前原生宿主是否开放全局快捷键。 */
  available: false,
  /** 正在等待实际按键的操作，失焦即取消。 */
  recording: null as GlobalShortcutAction | null,
})
const draft = computed(() =>
  readGlobalShortcuts(state.settings.globalShortcuts)
)
const description = computed(() => {
  if (!view.available) return '全局快捷键在 Windows 桌面应用中可用。'
  if (state.globalShortcutsActive)
    return '全局快捷键已启用，新的组合键在应用后生效。'
  return '应用后，播放器在后台或最小化时也可响应已配置组合键。'
})

// 当前窗口只改草稿，实际系统注册交给设置提交。
function update(change: Partial<GlobalShortcuts>): void {
  setSetting('globalShortcuts', JSON.stringify({ ...draft.value, ...change }))
}

// 捕获时拦截播放器快捷键，允许 Tab 离开或 Escape 取消本次录入。
function capture(event: KeyboardEvent, action: GlobalShortcutAction): void {
  if (view.recording !== action || event.key === 'Tab') return
  event.preventDefault()
  event.stopPropagation()
  if (event.key === 'Escape') {
    view.recording = null
    return
  }
  if (
    event.repeat ||
    ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph'].includes(event.key)
  )
    return
  const chord = captureGlobalShortcut(event)
  if (!chord) {
    notify('请按 Ctrl 或 Alt 加字母、数字或 F1–F12 组合键。', 'error')
    return
  }
  if (
    globalShortcutActions.some(
      ({ key }) => key !== action && draft.value[key] === chord
    )
  ) {
    notify('这个组合键已绑定另一项操作。', 'error')
    return
  }
  update({ [action]: chord })
  view.recording = null
}

// 挂载时向宿主查询能力，避免浏览器预览展示不可用的输入控件。
onMounted(async () => {
  view.available = await canConfigureGlobalShortcuts().catch(() => false)
})
</script>

<template>
  <section>
    <h3
      class="pg-secttl m-[0_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
    >
      全局快捷键
    </h3>
    <div class="set-card rounded-[16px] border border-transparent p-[4px_14px]">
      <div class="set-row flex items-center gap-[14px] py-3">
        <div class="set-txt min-w-0 flex-1">
          <b>启用全局快捷键</b><span>{{ description }}</span>
        </div>
        <BaseButton
          class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
          :class="{ on: draft.enabled && view.available }"
          role="switch"
          :aria-checked="draft.enabled && view.available"
          aria-label="启用全局快捷键"
          :disabled="!view.available"
          @click="update({ enabled: !draft.enabled })"
          ><i
        /></BaseButton>
      </div>
      <div
        v-for="action in globalShortcutActions"
        v-show="view.available"
        :key="action.key"
        class="key-row flex flex-wrap items-center gap-2 py-2.5"
      >
        <div class="set-txt min-w-0 flex-1 basis-28">
          <b>{{ action.label }}</b>
        </div>
        <BaseButton
          class="rounded-md border border-white/20 bg-white/5 px-2 py-1.5 text-xs font-semibold transition-colors hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2 motion-reduce:transition-none"
          :aria-label="`${action.label}快捷键，${draft[action.key] || '未设置'}`"
          :aria-pressed="view.recording === action.key"
          @click="
            view.recording = view.recording === action.key ? null : action.key
          "
          @blur="view.recording = null"
          @keydown="capture($event, action.key)"
          >{{
            view.recording === action.key
              ? '按下组合键…'
              : draft[action.key] || '录入组合键'
          }}</BaseButton
        >
        <BaseButton
          class="rounded-md px-2 py-1.5 text-xs text-white/70 transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-40 motion-reduce:transition-none"
          :aria-label="`清除${action.label}快捷键`"
          :disabled="!draft[action.key]"
          @click="update({ [action.key]: '' })"
          >清除</BaseButton
        >
      </div>
    </div>
  </section>
</template>
