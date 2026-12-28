<script setup lang="ts">
import { Icon } from '@iconify/vue/offline'
import play from '@iconify-icons/lucide/play'
import rewind from '@iconify-icons/lucide/rewind'
import fastForward from '@iconify-icons/lucide/fast-forward'
import volume2 from '@iconify-icons/lucide/volume-2'
import volume1 from '@iconify-icons/lucide/volume-1'
import volumeX from '@iconify-icons/lucide/volume-x'
import minimize from '@iconify-icons/lucide/minimize'
import IslandCover from '@/components/player/IslandCover.vue'
import type { SourceTrack } from '@/types/prototype'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseChoiceMenu from '@/components/ui/BaseChoiceMenu.vue'
import { playbackQualityKeys, playbackQualityOptions } from '@/constants/music'
import { platformNames } from '@/services/player/catalog'
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import DeferredSettingsPanel from '@/pages/settings/components/deferred-settings-panel.vue'
import DownloadAccess from '@/pages/settings/components/download-access.vue'
import AppUpdatePanel from '@/pages/settings/components/app-update-panel.vue'
import GlobalShortcutsPanel from '@/pages/settings/components/global-shortcuts-panel.vue'
import { computed, reactive, toRefs, useId, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { interfaceLanguages } from '@/i18n'
import {
  bannerArtAssets,
  bannerArtOptions,
  clearCustomBannerArt,
  customBannerArt,
  saveCustomBannerArt,
} from '@/services/player/banner-art'
import { usePlayer } from '@/composables/usePlayer'
import type { SettingsSection } from '@/types/settings'
import { isTauri } from '@tauri-apps/api/core'
import { openUrl } from '@tauri-apps/plugin-opener'
import { notify } from '@/services/notification'
import { sleepTimerOptions } from '@/services/player/sleep-timer'
import { audioOutputOptions } from '@/services/player/audio-output'
import type { AutostartDraft } from '@/services/player/autostart'

const props = defineProps<{
  section: SettingsSection
  track: Pick<SourceTrack, 'cover' | 'title'>
  autostart: AutostartDraft
  autostartSaving: boolean
}>()
const emit = defineEmits<{ 'toggle-autostart': [] }>()
const { state, qualityPlatform, setSetting, setNowPlaying } = usePlayer()
const { t } = useI18n()
const { settings, npOpen } = toRefs(state)
const appInfo = __APP_INFO__
const themes = [
  { value: 'classic', label: '经典', detail: '深色主区域，卡片式首页' },
  { value: 'magazine', label: '破框杂志', detail: '封面取色，通栏杂志海报' },
] as const
const materials = [
  { label: '跟随窗口', value: 'match' },
  { label: '毛玻璃', value: 'frosted' },
  { label: '液态玻璃', value: 'liquid' },
] as const
const localTransitionAvailable = isTauri()
const gaplessDescriptionId = useId()
const crossfadeDescriptionId = useId()
const qualityDescriptionId = useId()
const outputDescriptionId = useId()
const autostartDescriptionId = useId()
const autostartDescription = computed(() => {
  if (props.autostartSaving) return '正在应用 Windows 开机启动设置。'
  if (props.autostart.status === 'loading')
    return '正在读取 Windows 开机启动状态。'
  if (props.autostart.status === 'error')
    return '无法读取 Windows 开机启动状态。'
  if (props.autostart.status === 'unavailable')
    return 'Windows 安装版支持在当前用户登录时启动。'
  return `Windows 当前${props.autostart.active ? '已开启' : '已关闭'}。点击应用后更新登录时的启动设置。`
})
const languageDescriptionId = useId()
const outputOptions = computed(() =>
  audioOutputOptions(state.audioOutput.devices)
)
const outputDescription = computed(() => {
  const output = state.audioOutput
  if (output.busy) return '正在切换歌曲输出设备。'
  if (!output.supported) return '当前环境的歌曲播放使用系统默认输出。'
  if (output.devices.length) return '应用后切换歌曲输出，仅对本次会话生效。'
  return output.canRequest
    ? '右键点击播放器底栏的音量图标可授权设备。'
    : '当前仅有系统默认输出。'
})
const qualityPlatformName = computed(() => platformNames[qualityPlatform.value])
const qualityKey = computed(() => playbackQualityKeys[qualityPlatform.value])
const qualityOptions = computed(() =>
  playbackQualityOptions(qualityPlatform.value)
)
const qualityDescription = computed(() =>
  qualityPlatform.value === 'netease'
    ? `${qualityPlatformName.value}点播时优先请求所选音质，实际音质由平台返回。`
    : `桌面版连接${qualityPlatformName.value}账号后，将优先请求所选音质。`
)
const sleepClock = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const sleepDescription = computed(() =>
  state.sleepDeadline === null
    ? '应用后开始计时，到时暂停播放。'
    : `预计 ${sleepClock.format(state.sleepDeadline)} 暂停歌曲。`
)

// 桌面窗口在系统浏览器打开项目主页，网页预览沿用链接的原生行为。
async function openProject(event: MouseEvent): Promise<void> {
  if (!isTauri()) return
  event.preventDefault()
  try {
    await openUrl(appInfo.homepage)
  } catch {
    notify('无法打开项目主页，请稍后重试。', 'error')
  }
}

// 淡化滑块更新当前设置草稿，由底栏的应用或保存统一提交。
function updateCrossfade(event: Event): void {
  setSetting(
    'localPcmFadeSeconds',
    Number((event.target as HTMLInputElement).value)
  )
}

const bannerArtInput = useTemplateRef<HTMLInputElement>('bannerArtInput')
// 横幅自定义图上传状态：处理期间禁止重复选择同一入口。
const bannerArtState = reactive({
  /** 压缩与写入本机存储进行中。 */ busy: false,
})

// 打开系统文件选择器挑一张横幅图。
function pickBannerArt(): void {
  bannerArtInput.value?.click()
}

// 保存选中的图片为自定义横幅图：压缩与存储走 banner-art 服务，成功失败都给通知；
// 图片是即时数据（不走设置草稿），选完即存、横幅随选择生效。
async function onBannerArtFile(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || bannerArtState.busy) return
  bannerArtState.busy = true
  try {
    await saveCustomBannerArt(file)
    notify('横幅图片已更新')
  } catch (error) {
    notify(
      error instanceof Error ? error.message : '横幅图片保存失败，请重试。',
      'error'
    )
  } finally {
    bannerArtState.busy = false
  }
}

// 移除自定义横幅图：只清图数据，横幅随即回退原始人物，人物选择本身不动。
function removeBannerArt(): void {
  clearCustomBannerArt()
  notify('已移除自定义横幅图')
}

// 人物预览卡的缩略图来源：内置人物用各自的横幅整图，自定义卡用已上传的图
// （没传时返回空，卡面显示未上传占位）。
function bannerArtThumb(value: string): string {
  if (value === 'custom') return customBannerArt.value
  return bannerArtAssets[value]?.art ?? ''
}

// 点选人物预览卡：与原分段控件同一条草稿通路，应用或保存后正式生效。
function pickBannerCharacter(value: string): void {
  setSetting('bannerCharacter', value)
}
</script>

<template>
  <div
    :data-section="section"
    data-panel="settings"
  >
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'general'">
      <section>
        <h3 class="pg-secttl">窗口与定时</h3>
        <div class="set-card rounded-2xl px-4 py-1">
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-0 flex-1">
              <b>关闭时收起到系统托盘</b>
              <span id="close-to-tray-help"
                >开启后，关闭窗口时继续播放。关闭此选项后，关窗即退出。</span
              >
            </div>
            <!-- 设置开关：只修改草稿，应用或保存后生效。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.closeToTray }"
              role="switch"
              :aria-checked="settings.closeToTray"
              aria-label="关闭时收起到系统托盘"
              aria-describedby="close-to-tray-help"
              @click="setSetting('closeToTray', !settings.closeToTray)"
              ><i></i
            ></BaseButton>
          </div>
          <div
            class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 p-[12px_0]"
          >
            <div class="set-txt min-w-0 flex-1 basis-40">
              <b>睡眠定时器</b
              ><span data-sleep-timer-status>{{ sleepDescription }}</span>
            </div>
            <!-- 页面分类与排序组件：复用公共标签条和原稿滑动胶囊。 -->
            <PlayerTabs
              kind="segment"
              class="set-seg flex flex-none flex-wrap justify-end gap-[4px]"
              setting-key="sleep"
              role="group"
              aria-label="睡眠定时器"
              hook="data-set-seg"
              :options="sleepTimerOptions"
            />
          </div>
        </div>
      </section>
      <section>
        <h3 class="pg-secttl">本地播放</h3>
        <div class="set-card rounded-2xl px-4 py-1">
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>无缝播放</b>
              <span :id="gaplessDescriptionId">{{
                localTransitionAvailable
                  ? '顺序播放兼容的本机 PCM16 WAV 时，按采样帧衔接下一首。'
                  : '在桌面版顺序播放本机 PCM16 WAV 时可用。'
              }}</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.localPcmGapless }"
              role="switch"
              :aria-checked="settings.localPcmGapless"
              :aria-describedby="gaplessDescriptionId"
              :disabled="!localTransitionAvailable"
              @click="setSetting('localPcmGapless', !settings.localPcmGapless)"
              aria-label="无缝播放"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>交叉淡化</b>
              <span :id="crossfadeDescriptionId">{{
                localTransitionAvailable
                  ? '在兼容的本机 WAV 之间重叠淡入淡出。开启时优先采用所设淡化时长。'
                  : '在桌面版顺序播放本机 PCM16 WAV 时可用。'
              }}</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.localPcmCrossfade }"
              role="switch"
              :aria-checked="settings.localPcmCrossfade"
              :aria-describedby="crossfadeDescriptionId"
              :disabled="!localTransitionAvailable"
              @click="
                setSetting('localPcmCrossfade', !settings.localPcmCrossfade)
              "
              aria-label="交叉淡化"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>淡化时长</b
              ><span>交叉淡化持续 {{ settings.localPcmFadeSeconds }} 秒</span>
            </div>
            <div class="set-slider w-[min(35vw,172px)] flex-none">
              <input
                type="range"
                class="disabled:cursor-not-allowed disabled:opacity-50"
                min="0"
                max="12"
                step="1"
                :value="settings.localPcmFadeSeconds"
                :style="{
                  '--p': (settings.localPcmFadeSeconds / 12) * 100 + '%',
                }"
                :disabled="
                  !localTransitionAvailable || !settings.localPcmCrossfade
                "
                @input="updateCrossfade"
                aria-label="交叉淡化时长"
              />
            </div>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>音量标准化</b
              ><span
                >按 ReplayGain 曲目增益与峰值标签调整本地 FLAC 的响度。</span
              >
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.normalize }"
              role="switch"
              :aria-checked="settings.normalize"
              @click="setSetting('normalize', !settings.normalize)"
              aria-label="音量标准化"
              ><i></i
            ></BaseButton>
          </div>
        </div>
      </section>
    </template>
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'audio'"
      ><section>
        <h3 class="sr-only">音质与输出</h3>
        <div
          class="set-card rounded-[16px] border border-transparent p-[4px_14px]"
        >
          <div
            class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 py-[5px]"
          >
            <div class="set-txt min-w-0 flex-1 basis-44">
              <b>默认播放音质</b>
              <span :id="qualityDescriptionId">{{ qualityDescription }}</span>
            </div>
            <!-- 播放音质设置：按当前平台展示档位，选择结果写入设置草稿。 -->
            <BaseChoiceMenu
              variant="field"
              :label="`${qualityPlatformName}默认播放音质`"
              :description-id="qualityDescriptionId"
              :value="settings[qualityKey]"
              :options="qualityOptions"
              :motion="settings.motion"
              @select="setSetting(qualityKey, $event)"
            />
          </div>
          <div
            class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 py-[5px]"
          >
            <div class="set-txt min-w-0 flex-1 basis-44">
              <b>输出设备</b
              ><span :id="outputDescriptionId">{{ outputDescription }}</span>
            </div>
            <BaseChoiceMenu
              variant="field"
              label="歌曲输出设备"
              :description-id="outputDescriptionId"
              :value="settings.output"
              :options="outputOptions"
              :display-value="
                outputOptions.find(option => option.value === settings.output)
                  ?.label ?? '设备不可用'
              "
              :enabled="
                state.audioOutput.supported &&
                !state.audioOutput.busy &&
                (outputOptions.length > 1 || Boolean(settings.output))
              "
              :busy="state.audioOutput.busy"
              :motion="settings.motion"
              @select="setSetting('output', $event)"
            />
          </div>
        </div>
      </section>
      <!-- 音效完整设置：真实十频段与预设、自定义保存集中展示。 -->
      <DeferredSettingsPanel section="audio" />
    </template>
    <!-- 缓存与下载完整设置：目录草稿、实际占用、下载音质与安全清理。 -->
    <DeferredSettingsPanel
      v-if="section === 'storage'"
      section="storage"
    />
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'appearance'"
      ><section>
        <fieldset class="theme-picker">
          <legend class="mb-2.5 text-sm font-semibold">界面主题</legend>
          <div class="grid grid-cols-2 gap-3">
            <label
              v-for="theme in themes"
              :key="theme.value"
              class="theme-choice"
            >
              <input
                type="radio"
                class="sr-only"
                name="interfaceTheme"
                :value="theme.value"
                :checked="settings.interfaceTheme === theme.value"
                @change="setSetting('interfaceTheme', theme.value)"
              />
              <span
                class="theme-preview"
                :class="theme.value"
                aria-hidden="true"
              >
                <span class="theme-hero"></span>
              </span>
              <span class="theme-label">
                <b>{{ theme.label }}</b>
                <small>{{ theme.detail }}</small>
              </span>
              <i
                class="theme-check"
                aria-hidden="true"
              ></i>
            </label>
          </div>
        </fieldset>
        <fieldset class="material-picker">
          <legend class="mb-2.5 text-sm font-semibold">玻璃质感</legend>
          <div class="grid grid-cols-3 gap-3">
            <label
              v-for="option in materials"
              :key="option.value"
              class="material-choice"
              :data-slide-value="option.value"
            >
              <input
                type="radio"
                class="sr-only"
                name="glassStyle"
                :checked="settings.glassStyle === option.value"
                :value="option.value"
                @change="setSetting('glassStyle', option.value)"
              />
              <span
                class="material-art"
                aria-hidden="true"
              ></span>
              <span class="material-name"
                ><i aria-hidden="true"></i>{{ option.label }}</span
              >
            </label>
          </div>
        </fieldset>
        <div
          class="set-card rounded-[16px] border border-transparent p-[4px_14px]"
        >
          <div
            class="set-row flex flex-wrap items-center gap-x-[14px] gap-y-2 py-3"
          >
            <div class="set-txt min-w-0 flex-1 basis-44">
              <b>{{ t('settings.language') }}</b>
              <span :id="languageDescriptionId">{{
                t('settings.languageHint')
              }}</span>
            </div>
            <BaseChoiceMenu
              variant="field"
              :label="t('settings.language')"
              :description-id="languageDescriptionId"
              :value="settings.language"
              :options="interfaceLanguages"
              :motion="settings.motion"
              @select="setSetting('language', $event)"
            />
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>底栏频谱</b><span>在播放进度条下方显示音频频谱</span>
            </div>
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.bottomSpectrum }"
              role="switch"
              aria-label="底栏频谱"
              :aria-checked="settings.bottomSpectrum"
              @click="setSetting('bottomSpectrum', !settings.bottomSpectrum)"
              ><i
            /></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>天气胶囊</b
              ><span>顶栏与全屏显示本地天气和附近城市，地名在设备上匹配。</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.weather }"
              role="switch"
              :aria-checked="settings.weather"
              @click="setSetting('weather', !settings.weather)"
              aria-label="天气胶囊"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>界面动效</b
              ><span>天气图标漂移、全屏背景巨字缓漂等动态效果</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.motion }"
              role="switch"
              :aria-checked="settings.motion"
              @click="setSetting('motion', !settings.motion)"
              aria-label="界面动效"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>正在播放面板</b
              ><span
                >在主窗口右侧显示封面、曲目信息和播放队列，也可用分隔线上的箭头收起。</span
              >
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: npOpen }"
              role="switch"
              :aria-checked="npOpen"
              @click="setNowPlaying(!npOpen)"
              aria-label="正在播放面板"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex flex-col gap-[10px] p-[12px_0]">
            <div class="set-txt min-w-[0]">
              <b>横幅人物</b
              ><span
                >选择后点击「应用」或「保存」即可更换首页横幅。内置人物的点阵会随音乐律动。</span
              >
            </div>
            <!-- 横幅人物预览卡：每张卡带人物横幅缩略图，点卡即选；选项数据驱动，新增内置人物只改 banner-art.ts。 -->
            <div
              class="banner-art-cards"
              role="radiogroup"
              aria-label="横幅人物"
            >
              <button
                v-for="option in bannerArtOptions"
                :key="option.value"
                type="button"
                class="banner-art-card"
                :class="{ on: settings.bannerCharacter === option.value }"
                role="radio"
                :aria-checked="settings.bannerCharacter === option.value"
                :data-banner-card="option.value"
                @click="pickBannerCharacter(option.value)"
              >
                <span class="banner-art-thumb">
                  <img
                    v-if="bannerArtThumb(option.value)"
                    :src="bannerArtThumb(option.value)"
                    alt=""
                  />
                  <span
                    v-else
                    class="banner-art-empty"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.8"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M12 16V5" />
                      <path d="m7.5 9.5 4.5-4.5 4.5 4.5" />
                      <path
                        d="M4 16.5V19a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19v-2.5"
                      />
                    </svg>
                    <span>未上传</span>
                  </span>
                  <span
                    v-if="settings.bannerCharacter === option.value"
                    class="banner-art-check"
                    aria-hidden="true"
                  >
                    <svg
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="3.2"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="m4.5 12.5 5 5 10-11" />
                    </svg>
                  </span>
                </span>
                <span class="banner-art-name">{{ option.label }}</span>
              </button>
            </div>
          </div>
          <!-- 自定义上传展开区：选中“自定义上传”才出现，含预览、换图与移除。 -->
          <Transition name="banner-art">
            <div
              v-if="settings.bannerCharacter === 'custom'"
              class="set-row flex items-center gap-[14px] p-[12px_0]"
            >
              <img
                v-if="customBannerArt"
                :src="customBannerArt"
                class="banner-art-preview"
                alt="自定义横幅图预览"
              />
              <div class="set-txt min-w-[0] flex-1">
                <b>{{
                  customBannerArt ? '已上传自定义图' : '尚未上传'
                }}</b><span>{{
                  customBannerArt
                    ? '横幅正在使用这张图，换一张会立即生效。'
                    : '还没上传时横幅先显示原始人物，上传后立即切换。'
                }}</span>
              </div>
              <div class="main-chips flex flex-none items-center gap-[7px]">
                <!-- 页面操作按钮：打开系统文件选择器挑图。 -->
                <BaseButton
                  class="min-h-[30px] rounded-full px-[13px] py-[6px] text-[11.5px] font-bold disabled:opacity-40"
                  :loading="bannerArtState.busy"
                  :disabled="bannerArtState.busy"
                  @click="pickBannerArt"
                  >{{ customBannerArt ? '更换图片' : '选择图片' }}</BaseButton
                >
                <!-- 页面操作按钮：移除自定义图，横幅回退原始人物。 -->
                <BaseButton
                  v-if="customBannerArt"
                  class="min-h-[30px] rounded-full px-[13px] py-[6px] text-[11.5px] font-bold disabled:opacity-40"
                  :disabled="bannerArtState.busy"
                  @click="removeBannerArt"
                  >移除</BaseButton
                >
              </div>
              <input
                ref="bannerArtInput"
                type="file"
                accept="image/*"
                hidden
                @change="onBannerArtFile"
              />
            </div>
          </Transition>
        </div></section
    ></template>
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'desktop'"
      ><section>
        <div class="set-card rounded-2xl px-4 py-1">
          <div class="island-scene">
            <!-- 按原生小窗的收起状态预览，不接管真实灵动岛的拖动和播放操作。 -->
            <div
              class="island-preview mx-auto flex items-center gap-[9px] rounded-full px-2 text-[12.5px] font-bold text-white"
              role="img"
              :aria-label="'桌面灵动岛预览，' + track.title"
            >
              <IslandCover
                :src="track.cover"
                :motion="settings.motion"
              />
              <span
                class="min-w-0 flex-1 truncate"
                :title="track.title"
                >{{ track.title }}</span
              >
              <span
                class="cap-eq flex h-3 flex-none items-end gap-[2.5px]"
                aria-hidden="true"
              >
                <i /><i /><i />
              </span>
              <span
                class="grid size-6 shrink-0 place-items-center text-[11px] opacity-70"
                aria-hidden="true"
                >▸</span
              >
            </div>
          </div>
          <!-- 桌面灵动岛及其拖动吸附设置。 -->
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-0 flex-1">
              <b>桌面灵动岛</b><span>在桌面置顶显示歌词，按住可拖动</span>
            </div>
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.lyricIsland }"
              role="switch"
              :aria-checked="settings.lyricIsland"
              aria-label="桌面灵动岛"
              @click="setSetting('lyricIsland', !settings.lyricIsland)"
              ><i
            /></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>桌面灵动岛贴边吸附</b
              ><span>拖近屏幕工作区边缘后松开，胶囊会自动贴边</span>
            </div>
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0 disabled:opacity-50"
              :class="{ on: settings.lyricIslandSnap }"
              role="switch"
              :aria-checked="settings.lyricIslandSnap"
              :disabled="!settings.lyricIsland"
              aria-label="桌面灵动岛贴边吸附"
              @click="setSetting('lyricIslandSnap', !settings.lyricIslandSnap)"
              ><i
            /></BaseButton>
          </div>
        </div>
      </section>
      <section>
        <div class="set-card rounded-2xl px-4 py-1">
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>桌面歌词</b><span>在桌面置顶显示歌词，可拖动调整位置</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.deskLyrics }"
              role="switch"
              :aria-checked="settings.deskLyrics"
              @click="setSetting('deskLyrics', !settings.deskLyrics)"
              aria-label="桌面歌词"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>桌面歌词锁定</b
              ><span
                >锁定后可点击歌词下方的窗口，在这里关闭锁定即可恢复拖动</span
              >
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.deskLock }"
              role="switch"
              :aria-checked="settings.deskLock"
              @click="setSetting('deskLock', !settings.deskLock)"
              aria-label="桌面歌词锁定"
              ><i></i
            ></BaseButton>
          </div>
        </div>
      </section>
      <section>
        <div class="set-card rounded-2xl px-4 py-1">
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>托盘迷你播放器</b
              ><span>从系统托盘打开迷你播放器，关闭此项会收起已打开的小窗</span>
            </div>
            <!-- 页面操作按钮：复用公共按钮的点击、禁用与加载语义。 -->
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: settings.trayMini }"
              role="switch"
              :aria-checked="settings.trayMini"
              @click="setSetting('trayMini', !settings.trayMini)"
              aria-label="托盘迷你播放器"
              ><i></i
            ></BaseButton>
          </div>
          <div class="set-row flex items-center gap-[14px] py-3">
            <div class="set-txt min-w-0 flex-1">
              <b>开机启动</b
              ><span
                :id="autostartDescriptionId"
                aria-live="polite"
                >{{ autostartDescription }}</span
              >
            </div>
            <BaseButton
              class="switch relative h-[25px] w-[42px] flex-none rounded-full p-0"
              :class="{ on: autostart.selected === true }"
              role="switch"
              :aria-checked="autostart.selected === true"
              aria-label="开机启动"
              :aria-describedby="autostartDescriptionId"
              :disabled="autostart.status !== 'ready'"
              :loading="autostartSaving || autostart.status === 'loading'"
              @click="emit('toggle-autostart')"
              ><i
            /></BaseButton>
          </div>
        </div></section
    ></template>
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'shortcuts'"
      ><section>
        <h3
          class="pg-secttl m-[0_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
        >
          窗口快捷键
        </h3>
        <div
          class="set-card rounded-[16px] border border-transparent p-[4px_14px]"
        >
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="play"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1">
              <b>播放 / 暂停</b
              ><span
                >焦点在按钮上时空格仍用于触发按钮，在输入框里打字时不触发</span
              >
            </div>
            <kbd>空格</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="rewind"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1"><b>快退 5 秒</b></div>
            <kbd class="direction-key">←</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="fastForward"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1"><b>快进 5 秒</b></div>
            <kbd class="direction-key">→</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="volume2"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1">
              <b>音量增大</b><span>每次 +5</span>
            </div>
            <kbd class="direction-key">↑</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="volume1"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1">
              <b>音量减小</b><span>每次 −5</span>
            </div>
            <kbd class="direction-key">↓</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="volumeX"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1">
              <b>静音 / 恢复音量</b><span>恢复到静音前的音量</span>
            </div>
            <kbd>M</kbd>
          </div>
          <div class="key-row flex items-center gap-[14px] p-[10px_0]">
            <Icon
              :icon="minimize"
              class="shortcut-icon"
              aria-hidden="true"
            />
            <div class="set-txt min-w-[0] flex-1">
              <b>关闭全屏播放 / 返回首页</b>
            </div>
            <kbd>Esc</kbd>
          </div>
        </div>
      </section>
      <GlobalShortcutsPanel />
    </template>
    <!-- 设置分组：保留原稿控件，按左侧分类展示。 -->
    <template v-if="section === 'about'">
      <div
        class="about-art"
        aria-hidden="true"
      >
        <div class="about-signature">
          <img
            src="@/pages/settings/mark.svg"
            width="56"
            height="34"
            alt=""
          />
          <span>Mirai</span>
          <small>MUSIC PLAYER</small>
        </div>
      </div>
      <AppUpdatePanel />
      <section>
        <h3
          class="pg-secttl m-[0_2px_8px] text-[11px] font-extrabold tracking-[.11em] opacity-[.6]"
        >
          应用信息
        </h3>
        <div
          class="set-card rounded-[16px] border border-transparent p-[4px_14px]"
        >
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b
                ><img
                  src="@/assets/miraiplayer.png"
                  width="28"
                  height="28"
                  class="mr-2 inline-block align-middle"
                  alt=""
                />Mirai Player</b
              ><span>{{ appInfo.description }}</span>
            </div>
            <!-- 桌面设置窗在版本号上接收连续操作，授权独立于设置草稿。 -->
            <DownloadAccess />
          </div>
          <div
            class="set-row flex flex-wrap items-center gap-[14px] p-[12px_0]"
          >
            <div class="set-txt min-w-0 flex-1">
              <b>开发者</b><span>{{ appInfo.author }}</span>
            </div>
            <a
              :href="appInfo.homepage"
              target="_blank"
              rel="noopener noreferrer"
              class="rounded-sm text-[13px] font-semibold underline underline-offset-4 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-4"
              @click="openProject"
              >GitHub 项目主页</a
            >
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>数据说明</b
              ><span
                >公开歌单和已应用的设置保存在本机。音频与歌词由曲目来源提供。</span
              >
            </div>
          </div>
          <div class="set-row flex items-center gap-[14px] p-[12px_0]">
            <div class="set-txt min-w-[0] flex-1">
              <b>技术栈</b><span>Vue 3 + Tauri，在线曲库通过 FastAPI 获取</span>
            </div>
          </div>
        </div>
      </section></template
    >
  </div>
</template>

<style scoped>
.theme-picker {
  border: 0;
  margin: 0 0 18px;
  padding: 0 4px;
  min-width: 0;
  container-type: inline-size;
}
.theme-choice {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid #fff2;
  border-radius: 14px;
  background: #ffffff08;
  cursor: pointer;
}
.theme-preview {
  position: relative;
  flex: none;
  width: 84px;
  height: 53px;
  overflow: hidden;
  border: 1px solid #fff2;
  border-radius: 6px;
  background: linear-gradient(90deg, #34313c 18%, #16161d 18%);
  box-shadow: 0 2px 6px #0003;
}
.theme-preview::before,
.theme-preview::after {
  content: '';
  position: absolute;
}
.theme-preview::before {
  inset: 0 0 auto;
  height: 6px;
  background: #26262e;
  border-bottom: 1px solid #ffffff15;
}
.theme-hero {
  position: absolute;
  inset: 10px 5px 20px 19px;
  border-radius: 3px;
  background: #082f80 url('/images/pop-hero.webp') center / cover;
}
.theme-preview::after {
  inset: auto 5px 4px 19px;
  height: 13px;
  background: linear-gradient(
    90deg,
    #765641 54%,
    transparent 54% 59%,
    #30303c 59%
  );
  border-radius: 2px;
}
.theme-preview.magazine {
  background: linear-gradient(145deg, #9b5836, #21172a 65%, #6c341e);
}
.magazine::before {
  background: transparent;
  border: 0;
}
.magazine .theme-hero::before {
  content: '';
  position: absolute;
  inset: -6px 0 0;
  background: url('/images/pop-hero-chara.webp') center / cover;
}
.magazine .theme-hero::after {
  content: 'DAILY MIX';
  position: absolute;
  top: 5px;
  left: 3px;
  font: 900 7px/10px sans-serif;
  transform: scaleX(0.72);
  transform-origin: left;
}
.theme-preview.magazine::after {
  background: linear-gradient(
    90deg,
    #d3382a 20%,
    transparent 20% 24%,
    #5ba6ee 24% 44%,
    transparent 44% 48%,
    #fcce43 48% 68%,
    transparent 68% 74%,
    #ffffff38 74%
  );
}
.theme-label {
  display: grid;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.theme-label b {
  font-size: 14px;
  line-height: 20px;
}
.theme-label small {
  font-size: 12px;
  line-height: 1.5;
  color: #fffb;
}
.theme-check {
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1px solid #fff6;
  flex: none;
}
.theme-choice:hover {
  background-color: #ffffff13;
}
.theme-choice:has(:checked) {
  background-color: #ffffff16;
  border-color: #fffc;
}
.theme-choice:has(:checked) .theme-check {
  background: white;
  box-shadow: inset 0 0 0 3px #373345;
  border-color: white;
}
.theme-choice:has(:focus-visible) {
  outline: 2px solid white;
  outline-offset: 3px;
}
@container (max-width: 550px) {
  .theme-choice {
    padding: 10px;
    gap: 8px;
  }
  .theme-preview {
    width: 62px;
    height: 42px;
  }
}
@container (max-width: 420px) {
  .theme-preview {
    display: none;
  }
}
@media (prefers-reduced-motion: no-preference) {
  .theme-choice {
    transition:
      background-color 0.18s,
      border-color 0.18s;
  }
}
/* 材质对比保持取景一致，跟随窗口并排显示两种效果。 */
.material-picker {
  min-width: 0;
  margin: 0 0 14px;
  padding: 0 4px;
  border: 0;
}
.material-choice {
  cursor: pointer;
  display: grid;
  position: relative;
  gap: 8px;
  justify-items: center;
}
.material-art {
  display: grid;
  place-items: center;
  width: 100%;
  height: clamp(80px, 13vh, 122px);
  border-radius: 14px;
  border: 1px solid rgb(255 255 255 / 20%);
  background: rgb(255 255 255 / 5%) url('@/pages/settings/dusk.jpg') left 79% /
    210% auto;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 16%);
  transition:
    border-color 160ms,
    box-shadow 160ms,
    transform 160ms;
}
.material-art::before,
.material-art::after {
  content: '';
  grid-area: 1/1;
  width: 62%;
  height: 72%;
  border-radius: 13px;
}
.material-art::before {
  background: rgb(26 25 32 / 56%);
  backdrop-filter: blur(9px);
  box-shadow:
    inset 0 0 0 1px rgb(255 255 255 / 22%),
    0 4px 12px rgb(0 0 0 / 22%);
}
.material-art::after {
  background: linear-gradient(
    165deg,
    rgb(255 255 255 / 24%),
    rgb(255 255 255 / 5%)
  );
  backdrop-filter: blur(1.5px) saturate(1.55);
  box-shadow:
    inset 0 1.5px 1px rgb(255 255 255 / 80%),
    inset 0 0 0 1px rgb(255 255 255 / 52%),
    0 4px 12px rgb(0 0 0 / 22%);
}
[data-slide-value='frosted'] .material-art::after,
[data-slide-value='liquid'] .material-art::before {
  display: none;
}
[data-slide-value='match'] .material-art::before {
  clip-path: inset(0 50% 0 0);
}
[data-slide-value='match'] .material-art::after {
  clip-path: inset(0 0 0 50%);
}
.material-choice:hover .material-art {
  border-color: rgb(255 255 255 / 58%);
  transform: translateY(-1px);
}
.material-choice input:checked + .material-art {
  border-color: white;
  box-shadow:
    0 0 0 1px rgb(255 255 255 / 70%),
    0 4px 12px rgb(0 0 0 / 24%);
}
.material-choice input:focus-visible + .material-art {
  outline: 2px solid white;
  outline-offset: 3px;
}
.material-name {
  display: flex;
  gap: 6px;
  align-items: center;
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
  color: rgb(255 255 255 / 72%);
}
.material-name i {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1px solid rgb(255 255 255 / 40%);
}
.material-choice input:checked ~ .material-name {
  color: white;
}
.material-choice input:checked ~ .material-name i {
  background: white;
  border-color: transparent;
}
.material-choice input:checked ~ .material-name i::after {
  content: '';
  width: 5px;
  height: 9px;
  border: solid var(--pop-ink);
  border-width: 0 2px 2px 0;
  transform: translateY(-1px) rotate(45deg);
}
/* 对齐桌面灵动岛的收起尺寸及两种玻璃材质。 */
.island-scene {
  margin: 10px 0 4px;
  padding: 22px 12px;
  border-radius: 11px;
  background:
    radial-gradient(ellipse at 35% 0%, #baadff3b, transparent 72%),
    linear-gradient(130deg, #6290f320, #e589ae24);
  box-shadow: inset 0 0 0 1px #ffffff0c;
}
.island-preview {
  width: min(320px, 100%);
  height: 40px;
  border: 1px solid rgb(255 255 255 / 25%);
  background: linear-gradient(
    135deg,
    rgb(32 35 46 / 98.5%),
    rgb(14 16 24 / 98%)
  );
  backdrop-filter: blur(22px) saturate(1.25);
  box-shadow:
    0 4px 12px rgb(0 0 0 / 24%),
    inset 0 1px 0 rgb(255 255 255 / 8%);
}
.liquid-win .island-preview {
  border-color: rgb(255 255 255 / 48%);
  background: linear-gradient(
    160deg,
    rgb(58 58 74 / 98.5%),
    rgb(20 20 33 / 98%)
  );
  box-shadow:
    inset 0 1.5px 1px rgb(255 255 255 / 48%),
    0 4px 12px rgb(0 0 0 / 24%);
}
/* 方向键单独使用本机符号字体，避免窄字面的箭头在小字号下糊成横线。 */
kbd.direction-key {
  font:
    600 16px/16.5px 'Segoe UI Symbol',
    sans-serif;
}
.shortcut-icon {
  width: 18px;
  height: 18px;
  flex: none;
  color: rgb(255 255 255 / 80%);
}
.about-art {
  display: flex;
  align-items: center;
  padding-left: 8%;
  aspect-ratio: 3 / 1;
  min-height: 154px;
  max-height: 320px;
  border-radius: 16px;
  background:
    linear-gradient(90deg, rgb(34 13 24 / 40%), transparent 60%),
    url('@/pages/settings/mirai-kuriyama.jpg') 76% 35% / cover;
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 18%);
}
.about-signature {
  display: grid;
  justify-items: center;
  color: white;
  text-shadow: 0 2px 12px rgb(48 12 27 / 70%);
}
.about-signature span {
  font: italic 400 clamp(48px, 8.2vw, 88px)/1.04 var(--serif);
  letter-spacing: -0.055em;
  padding-right: 0.08em;
}
.about-signature small {
  font-size: 10px;
  letter-spacing: 0.4em;
  font-weight: 600;
  margin-top: 6px;
}
@media (max-width: 520px) {
  .material-art {
    height: 76px;
    background-size: cover;
  }
  .material-name {
    font-size: 12px;
    gap: 4px;
  }
  .about-art {
    padding-left: 4%;
  }
}
/* 横幅人物预览卡：等分排布（宽窗 6 列、中窗 4 列、窄窗 2 列，11 张卡排 6+5 两行不落单），缩略图按横幅 3:1 裁切不变形。 */
.banner-art-cards {
  display: grid;
  grid-template-columns: repeat(6, minmax(0, 1fr));
  gap: 10px;
}
@media (max-width: 1080px) {
  .banner-art-cards {
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
}
@media (max-width: 680px) {
  .banner-art-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
.banner-art-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 6px;
  border-radius: 12px;
  border: 1px solid rgb(255 255 255 / 10%);
  background: rgb(255 255 255 / 4%);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 160ms ease,
    background-color 160ms ease;
}
.banner-art-card:hover {
  border-color: rgb(255 255 255 / 32%);
}
.banner-art-card:focus-visible {
  outline: 2px solid rgb(255 255 255 / 75%);
  outline-offset: 2px;
}
/* 人物和玻璃材质的选中项都使用白色勾选标记。 */
.banner-art-card.on {
  border-color: rgb(255 255 255 / 78%);
  background: rgb(255 255 255 / 9%);
}
.banner-art-thumb {
  position: relative;
  display: block;
  aspect-ratio: 3 / 1;
  border-radius: 8px;
  overflow: hidden;
  background: rgb(255 255 255 / 5%);
}
.banner-art-thumb img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.banner-art-empty {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  border: 1.5px dashed rgb(255 255 255 / 28%);
  border-radius: 8px;
  color: rgb(255 255 255 / 55%);
  font-size: 10.5px;
  font-weight: 700;
}
.banner-art-empty svg {
  width: 16px;
  height: 16px;
}
.banner-art-check {
  position: absolute;
  top: 5px;
  right: 5px;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 999px;
  background: #fff;
  color: var(--pop-ink);
  box-shadow: 0 1px 5px rgb(0 0 0 / 45%);
}
.banner-art-check svg {
  width: 11px;
  height: 11px;
}
.banner-art-name {
  padding: 0 2px;
  font-size: 11.5px;
  font-weight: 700;
  opacity: 0.72;
}
.banner-art-card.on .banner-art-name {
  opacity: 1;
}
.settings-calm .banner-art-card {
  transition: none;
}
@media (prefers-reduced-motion: reduce) {
  .banner-art-card {
    transition: none;
  }
}
/* 自定义横幅图预览：按横幅 3:1 比例裁切的小图，与设置卡片的圆角和细边一致。 */
.banner-art-preview {
  width: 120px;
  height: 40px;
  flex: none;
  border-radius: 10px;
  border: 1px solid rgb(255 255 255 / 12%);
  object-fit: cover;
}
/* 自定义上传展开区淡入淡出：与设置分类切换同档（约 200ms），只动透明度与小位移。 */
.banner-art-enter-active,
.banner-art-leave-active {
  transition:
    opacity 200ms ease,
    transform 200ms ease;
}
.banner-art-enter-from,
.banner-art-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
.settings-calm .banner-art-enter-active,
.settings-calm .banner-art-leave-active {
  transition: none;
}
.settings-calm .banner-art-enter-from,
.settings-calm .banner-art-leave-to {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .banner-art-enter-active,
  .banner-art-leave-active {
    transition: none;
  }
  .banner-art-enter-from,
  .banner-art-leave-to {
    transform: none;
  }
}
</style>
