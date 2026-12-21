<script setup lang="ts">
import { computed, reactive, toRefs } from 'vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import { usePlayer } from '@/composables/usePlayer'
import { notify } from '@/services/notification'
import {
  equalizerBands,
  equalizerPresets,
  equalizerHeadroom,
  parseEqualizerGains,
} from '@/services/player/equalizer'

interface UserPreset {
  id: string
  name: string
  description: string
  gains: number[]
  preamp: number
}
const player = usePlayer()
const { settings } = toRefs(player.state)
const gains = computed(() => parseEqualizerGains(player.state.settings.eqGains))
// 响应式状态
const state = reactive({
  // 自定义预设名称草稿，不直接写入主窗口。
  name: '',
  // 删除自定义预设需要用户确认。
  deletePreset: null as UserPreset | null,
  // 是否展示删除确认弹窗。
  deleteOpen: false,
})
const { name, deletePreset, deleteOpen } = toRefs(state)
const customPresets = computed(() => {
  try {
    const value: unknown = JSON.parse(player.state.settings.eqCustomPresets)
    if (!Array.isArray(value)) return []
    return value
      .filter(
        item =>
          item &&
          typeof item.id === 'string' &&
          typeof item.name === 'string' &&
          Array.isArray(item.gains) &&
          item.gains.length === 10 &&
          Number.isFinite(item.preamp)
      )
      .slice(0, 20)
      .map(item => ({
        id: item.id,
        name: item.name.slice(0, 40),
        description: '我的自定义预设',
        gains: parseEqualizerGains(item.gains.join(',')),
        preamp: Math.max(-12, Math.min(12, item.preamp)),
      })) as UserPreset[]
  } catch {
    return []
  }
})
// 内置与自定义预设共用选择入口，手动调节后的曲线没有对应选项。
const presets = computed(() => [...equalizerPresets, ...customPresets.value])
const presetOptions = computed(() =>
  presets.value.map(preset => ({
    value: preset.id,
    label: preset.name,
    title: preset.description,
  }))
)
const selectedPreset = computed(() =>
  presets.value.find(preset => preset.name === settings.value.eq)
)
const effectivePreamp = computed(() =>
  equalizerHeadroom({
    enabled: true,
    preamp: player.state.settings.eqPreamp,
    gains: gains.value,
    autoHeadroom: player.state.settings.eqAutoHeadroom,
  })
)
const points = computed(() =>
  gains.value
    .map((gain, index) => `${22 + index * 66},${72 - gain * 4}`)
    .join(' ')
)
const statusLabel = computed(
  () =>
    ({
      active: 'EQ 已作用于真实音频',
      bypassed: '当前为旁路 / 原声',
      pending: '等待真实音源或音频权限',
      unavailable: '当前音源不支持 EQ，保持原声',
    })[player.state.equalizerStatus]
)

// 将增益换算成轨道位置，填充范围从中央的 0 dB 延伸至当前值。
function gainFill(gain: number) {
  return { '--eq-level': `${((gain + 12) / 24) * 100}%` }
}

// 菜单按稳定编号选择预设，忽略已经从草稿中移除的项目。
function selectPreset(id: string): void {
  const preset = presets.value.find(item => item.id === id)
  if (preset) choosePreset(preset)
}

// 选择预设时只更新当前设置草稿，点击应用/保存后才改变主窗口音色。
function choosePreset(preset: {
  name: string
  gains: readonly number[]
  preamp: number
}): void {
  player.setSetting('eq', preset.name)
  player.setSetting('eqGains', preset.gains.join(','))
  player.setSetting('eqPreamp', preset.preamp)
  player.setSetting('eqEnabled', true)
}

// 连续拖动只改变该频段数值；音频侧在应用后做平滑参数更新，不闪烁整个面板。
function updateBand(index: number, value: number): void {
  const next = [...gains.value]
  next[index] = Number.isFinite(value) ? Math.max(-12, Math.min(12, value)) : 0
  player.setSetting('eqGains', next.join(','))
  player.setSetting('eq', '自定义')
}

// 前级增益在安全范围内变化，自动余量保护可以进一步衰减叠加峰值。
function updatePreamp(event: Event): void {
  player.setSetting(
    'eqPreamp',
    Math.max(
      -12,
      Math.min(12, Number((event.target as HTMLInputElement).value))
    )
  )
}

// 归零曲线与前级，不擅自改变 EQ 开关。
function resetCurve(): void {
  player.setSetting('eqGains', equalizerBands.map(() => 0).join(','))
  player.setSetting('eqPreamp', 0)
  player.setSetting('eq', '平直')
}

// 保存最多二十个独立自定义预设，仍属于可取消的设置草稿。
function savePreset(): void {
  const title = state.name.trim()
  if (!title || title.length > 40) {
    notify('请输入 1–40 字的预设名称。', 'error')
    return
  }
  if (equalizerPresets.some(item => item.name === title)) {
    notify('请使用与内置预设不同的名称。', 'error')
    return
  }
  const next = customPresets.value.filter(item => item.name !== title)
  if (next.length >= 20) {
    notify('最多保存 20 个自定义预设，请先删除不需要的项目。', 'error')
    return
  }
  next.push({
    id: `user-${Date.now().toString(36)}`,
    name: title,
    description: '我的自定义预设',
    gains: [...gains.value],
    preamp: player.state.settings.eqPreamp,
  })
  player.setSetting('eqCustomPresets', JSON.stringify(next))
  player.setSetting('eq', title)
  state.name = ''
  notify('预设已加入草稿，点击应用或保存后写入本机。')
}

// 删除前展示明确确认，不影响当前正在使用的曲线。
function requestDelete(preset: UserPreset): void {
  state.deletePreset = preset
  state.deleteOpen = true
}
// 确认后仅从草稿中删除指定预设，取消设置仍可撤销。
function confirmDelete(): void {
  if (state.deletePreset)
    player.setSetting(
      'eqCustomPresets',
      JSON.stringify(
        customPresets.value.filter(item => item.id !== state.deletePreset!.id)
      )
    )
  state.deleteOpen = false
  state.deletePreset = null
  notify('预设已从草稿移除，应用后生效。')
}
</script>

<template>
  <!-- 均衡器完整业务区：真实十频段、保护设置、预设和自定义集中展示。 -->
  <section
    class="eq-panel space-y-[14px]"
    :class="{ 'eq-calm': !settings.motion, 'eq-bypassed': !settings.eqEnabled }"
  >
    <div
      class="eq-console set-card rounded-2xl border border-transparent px-4 py-3"
    >
      <header class="flex flex-wrap items-center justify-between gap-3">
        <h3 class="m-0 text-[15px] font-bold">十频段均衡器</h3>
        <!-- 选择预设自动启用均衡器，关闭时仍可先编辑草稿。 -->
        <div class="ml-auto flex min-w-0 items-center gap-4">
          <BaseChoiceMenu
            class="eq-chooser"
            variant="field"
            label="均衡器预设"
            :options="presetOptions"
            :value="selectedPreset?.id ?? ''"
            :display-value="selectedPreset?.name ?? '自定义'"
            :motion="settings.motion"
            @select="selectPreset"
          />
          <BaseButton
            class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
            :class="{ on: settings.eqEnabled }"
            role="switch"
            :aria-checked="settings.eqEnabled"
            aria-label="启用均衡器"
            @click="player.setSetting('eqEnabled', !settings.eqEnabled)"
            ><i
          /></BaseButton>
        </div>
      </header>
      <!-- 十频段滑杆：原生键盘可操作，频段说明和当前 dB 可由辅助技术读取。 -->
      <div
        class="eq-bands mt-3 grid grid-cols-10 gap-y-4 font-mono tabular-nums"
      >
        <label
          v-for="(band, index) in equalizerBands"
          :key="band.frequency"
          class="flex min-w-0 flex-col items-center gap-1.5"
          :title="band.description"
        >
          <output class="text-[11px] whitespace-nowrap text-white/65"
            >{{ gains[index]! > 0 ? '+' : ''
            }}{{ gains[index]!.toFixed(1) }}</output
          >
          <input
            type="range"
            min="-12"
            max="12"
            step="0.5"
            :value="gains[index]"
            :aria-label="`${band.label} 增益`"
            :aria-valuetext="`${gains[index]} 分贝`"
            class="eq-slider eq-band"
            :style="gainFill(gains[index]!)"
            @input="
              updateBand(
                index,
                Number(($event.target as HTMLInputElement).value)
              )
            "
            @dblclick="updateBand(index, 0)"
          />
          <span class="text-xs font-medium whitespace-nowrap">{{
            band.frequency < 1000 ? band.frequency : band.frequency / 1000 + 'K'
          }}</span>
        </label>
      </div>
      <div class="mt-3 flex flex-wrap items-center justify-between gap-2">
        <span class="text-[11px] leading-5 text-white/65">
          31 Hz–16 kHz · ±12 dB · 每步 0.5 dB · 双击滑杆归零
        </span>
        <BaseButton
          class="imp-pick rounded-full px-3 py-1 text-xs leading-5"
          @click="resetCurve"
          >重置曲线</BaseButton
        >
      </div>
      <div class="mt-3 border-t border-white/10 pt-3">
        <div class="flex items-baseline justify-between gap-3 text-xs">
          <h4 class="m-0 shrink-0 font-semibold">设置曲线 · dB</h4>
          <span class="min-w-0 truncate text-white/65">{{
            settings.eqEnabled ? (selectedPreset?.name ?? '自定义') : '旁路'
          }}</span>
        </div>
        <!-- 曲线预览：展示设置值，不冒充设备频响测量。 -->
        <div class="mt-1 flex items-center gap-2">
          <div
            aria-hidden="true"
            class="flex h-16 flex-col justify-between text-right font-mono text-[10px] leading-5 text-white/65"
          >
            <span>+12</span><span>0</span><span>−12</span>
          </div>
          <svg
            class="block h-16 min-w-0 flex-1"
            viewBox="12 0 614 144"
            preserveAspectRatio="none"
            role="img"
            aria-label="十个频段的增益设置曲线"
          >
            <path
              d="M22 24H616M22 72H616M22 120H616"
              stroke="currentColor"
              class="text-white/15"
              stroke-dasharray="3 5"
              vector-effect="non-scaling-stroke"
            />
            <polygon
              :points="`22,72 ${points} 616,72`"
              fill="currentColor"
              class="text-white/5"
            />
            <polyline
              :points="points"
              fill="none"
              stroke="currentColor"
              stroke-width="1.75"
              vector-effect="non-scaling-stroke"
              stroke-linejoin="round"
              stroke-linecap="round"
              class="text-white/80"
            />
            <circle
              v-for="(gain, index) in gains"
              :key="index"
              :cx="22 + index * 66"
              :cy="72 - gain * 4"
              r="3"
              fill="currentColor"
              class="text-white/90"
            />
          </svg>
        </div>

        <!-- 只在切换预设时替换说明，拖动曲线时保持控制区位置。 -->
        <div class="min-h-10 text-[11.5px] leading-5 text-white/65">
          <Transition
            name="eq-copy"
            mode="out-in"
            :css="settings.motion"
          >
            <p
              :key="selectedPreset?.id ?? ''"
              class="m-0"
            >
              {{ selectedPreset?.description ?? '自定义频段曲线' }}
            </p>
          </Transition>
          <p class="m-0">曲线仅展示设置值，不代表硬件校准或听力保护。</p>
        </div>
      </div>
    </div>
    <div class="set-card rounded-2xl border border-transparent px-4">
      <!-- 前级与余量：用户增益和保护后的估算增益分别展示。 -->
      <div class="set-row flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
        <div class="set-txt min-w-0 flex-1 basis-40">
          <b>前级增益</b>
          <span>保护后估算 {{ effectivePreamp.toFixed(1) }} dB（48 kHz）</span>
        </div>
        <div class="flex min-w-0 flex-1 basis-48 items-center gap-2">
          <input
            type="range"
            min="-12"
            max="12"
            step="0.5"
            :value="settings.eqPreamp"
            aria-label="均衡器前级增益"
            :aria-valuetext="`${settings.eqPreamp} 分贝`"
            class="eq-slider eq-preamp"
            :style="gainFill(settings.eqPreamp)"
            @input="updatePreamp"
          />
          <span class="w-16 shrink-0 text-right font-mono text-xs tabular-nums">
            {{ settings.eqPreamp.toFixed(1) }} dB
          </span>
        </div>
      </div>
      <div class="set-row flex items-center gap-3 py-3">
        <div class="set-txt min-w-0 flex-1">
          <b>自动余量保护</b>
          <span
            >根据相邻频段的叠加峰值降低前级，减少削波风险。关闭后请保守调整音量。</span
          >
        </div>
        <BaseButton
          class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
          :class="{ on: settings.eqAutoHeadroom }"
          role="switch"
          :aria-checked="settings.eqAutoHeadroom"
          aria-label="自动余量保护"
          @click="player.setSetting('eqAutoHeadroom', !settings.eqAutoHeadroom)"
          ><i
        /></BaseButton>
      </div>
      <p
        class="m-0 border-t border-white/10 py-3 text-xs leading-5 text-white/65"
      >
        主窗口状态：{{ statusLabel }}。应用或保存后生效。当前音源不支持 EQ
        时会保持原声。
      </p>
    </div>
    <!-- 自定义预设：最多二十项，保存和删除仍遵循设置草稿语义。 -->
    <section class="set-card rounded-2xl border border-transparent px-4 py-3">
      <h4 class="m-0 mb-3 text-sm font-semibold">我的预设</h4>
      <form
        class="flex gap-[8px]"
        @submit.prevent="savePreset"
      >
        <input
          v-model="name"
          maxlength="40"
          aria-label="自定义均衡器预设名称"
          placeholder="为当前曲线命名…"
          class="min-w-0 flex-1 rounded-xl border border-white/20 bg-black/15 px-3 py-2 text-xs leading-5 text-white placeholder:text-white/60"
        /><BaseButton
          type="submit"
          class="imp-pick shrink-0 rounded-full px-3 py-2 text-xs leading-5"
          >保存预设</BaseButton
        >
      </form>
      <div
        v-if="customPresets.length"
        class="mt-[8px] space-y-[5px]"
      >
        <div
          v-for="preset in customPresets"
          :key="preset.id"
          class="flex items-center gap-[8px] rounded-[10px] bg-white/3 px-[10px] py-[7px]"
        >
          <BaseButton
            class="min-w-0 flex-1 truncate bg-transparent text-left text-xs leading-5 text-white/75 hover:text-white aria-pressed:font-bold aria-pressed:text-white"
            :title="preset.name"
            :aria-pressed="selectedPreset?.id === preset.id"
            @click="choosePreset(preset)"
            >{{ preset.name }}</BaseButton><BaseButton
            class="rounded-full px-3 py-1 text-xs leading-5 text-white/70 hover:bg-white/8 hover:text-white"
            :aria-label="`删除预设 ${preset.name}`"
            @click="requestDelete(preset)"
            >删除</BaseButton
          >
        </div>
      </div>
    </section>
    <!-- 自定义删除确认：仅删除指定预设，不清理播放配置或其它用户数据。 -->
    <BaseDialog
      v-model="deleteOpen"
      class="eq-delete"
      labelled-by="eq-delete-title"
      described-by="eq-delete-description"
    >
      <div class="panel-scroll min-h-0 overflow-y-auto p-5">
        <h3
          id="eq-delete-title"
          class="m-0 text-[15px] font-bold"
        >
          删除自定义预设？
        </h3>
        <p
          id="eq-delete-description"
          class="mt-2 text-xs leading-5 wrap-anywhere text-white/75"
        >
          移除「{{
            deletePreset?.name
          }}」，当前曲线仍然保留。应用前可通过取消设置撤销。
        </p>
      </div>
      <div class="panel-actions flex flex-wrap items-center justify-end gap-2">
        <BaseButton
          class="imp-pick rounded-full px-[13px] py-[7px] text-xs leading-5"
          autofocus
          @click="deleteOpen = false"
          >取消</BaseButton
        ><BaseButton
          class="banner-play rounded-full px-[13px] py-[7px] text-xs leading-5"
          @click="confirmDelete"
          >删除预设</BaseButton
        >
      </div>
    </BaseDialog>
  </section>
</template>

<style scoped>
.eq-panel {
  container: equalizer / inline-size;
  --eq-track: rgb(255 255 255 / 18%);
  --eq-fill: rgb(255 255 255 / 78%);
}

/* 旁路时保留草稿可编辑性，仅减弱增益填充。 */
.eq-bypassed {
  --eq-fill: rgb(255 255 255 / 52%);
}

.eq-chooser {
  width: clamp(104px, 24cqi, 152px);
}
.eq-chooser :deep(.choice-trigger) {
  width: 100%;
}

input.eq-slider {
  --eq-zero: rgb(255 255 255 / 30%);
  --eq-thumb-size: 12px;
  --eq-shadow: 0 2px 8px rgb(0 0 0 / 35%);
  --eq-fill-start: min(50%, var(--eq-level));
  --eq-fill-end: max(50%, var(--eq-level));
  margin: 0;
  border-radius: 999px;
  background:
    linear-gradient(var(--eq-zero), var(--eq-zero)) center / var(--eq-zero-size)
      no-repeat,
    linear-gradient(
        var(--eq-track-direction),
        var(--eq-track) 0 var(--eq-fill-start),
        var(--eq-fill) var(--eq-fill-start) var(--eq-fill-end),
        var(--eq-track) var(--eq-fill-end) 100%
      )
      center / var(--eq-track-size) no-repeat;
}

input.eq-band {
  --eq-track-direction: to top;
  --eq-track-size: 4px calc(100% - var(--eq-thumb-size));
  --eq-zero-size: 10px 1px;
  width: 32px;
  max-width: 100%;
  height: clamp(100px, 22dvh, 166px);
  flex: none;
  writing-mode: vertical-lr;
  direction: rtl;
}

input.eq-preamp {
  --eq-track-direction: to right;
  --eq-track-size: calc(100% - var(--eq-thumb-size)) 4px;
  --eq-zero-size: 1px 10px;
  width: 100%;
  height: 24px;
}

input.eq-slider::-webkit-slider-runnable-track {
  width: 100%;
  height: var(--eq-thumb-size);
  background: transparent;
}

input.eq-band::-webkit-slider-runnable-track {
  width: var(--eq-thumb-size);
  height: 100%;
}

input.eq-slider::-webkit-slider-thumb {
  width: var(--eq-thumb-size);
  height: var(--eq-thumb-size);
  margin: 0;
  background: #fff;
  box-shadow: var(--eq-shadow);
}

input.eq-slider::-moz-range-track,
input.eq-slider::-moz-range-progress {
  background: transparent;
}

input.eq-slider::-moz-range-thumb {
  width: var(--eq-thumb-size);
  height: var(--eq-thumb-size);
  background: #fff;
  box-shadow: var(--eq-shadow);
}

input.eq-slider:enabled:is(:hover, :focus-visible, :active) {
  --eq-shadow: 0 0 0 4px rgb(255 255 255 / 14%), 0 2px 8px rgb(0 0 0 / 35%);
}
input.eq-slider:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}
.eq-bands label:is(:hover, :focus-within) output {
  color: #fff;
}

@media (prefers-reduced-motion: no-preference) {
  .eq-panel:not(.eq-calm) input.eq-slider::-webkit-slider-thumb {
    transition: box-shadow 140ms ease;
  }
  .eq-panel:not(.eq-calm) input.eq-slider::-moz-range-thumb {
    transition: box-shadow 140ms ease;
  }
}

@container equalizer (max-width: 395px) {
  .eq-bands {
    grid-template-columns: repeat(5, minmax(0, 1fr));
  }
  input.eq-band {
    height: 96px;
  }
}

.eq-delete[open] {
  display: flex;
  max-width: 410px;
  flex-direction: column;
  overflow: hidden;
}
.eq-panel :deep(:focus-visible) {
  outline: 2px solid rgb(255 255 255 / 0.72);
  outline-offset: 3px;
}
.eq-copy-enter-active,
.eq-copy-leave-active {
  transition:
    opacity 150ms ease,
    transform 150ms ease;
}
.eq-copy-enter-from,
.eq-copy-leave-to {
  opacity: 0;
  transform: translateY(3px);
}
.eq-calm .eq-copy-enter-active,
.eq-calm .eq-copy-leave-active {
  transition: none;
}
.eq-calm .eq-copy-enter-from,
.eq-calm .eq-copy-leave-to {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .eq-copy-enter-active,
  .eq-copy-leave-active {
    transition: none;
  }
  .eq-copy-enter-from,
  .eq-copy-leave-to {
    transform: none;
  }
}
</style>
