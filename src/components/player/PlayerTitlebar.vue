<script setup lang="ts">
import { computed, onScopeDispose, shallowRef, toRefs, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import PlayerSettingsButton from '@/components/player/PlayerSettingsButton.vue'
import { useRoute, useRouter } from 'vue-router'
import { getPublicUserPlaylists, type MusicPlatform } from '@/api'
import { usePlayer } from '@/composables/usePlayer'
import { publicAvatar } from '@/services/public-avatar'
import { usePlayerStore } from '@/stores/player'
import BaseButton from '@/components/ui/BaseButton.vue'
import PlayerSearchBox from '@/components/player/PlayerSearchBox.vue'
import PlayerUpdateControl from '@/components/player/PlayerUpdateControl.vue'
import AccountMenu from '@/components/player/AccountMenu.vue'
import LocalWeather from '@/components/player/LocalWeather.vue'
import WindowControls from '@/components/ui/WindowControls.vue'

const { state, tracks } = usePlayer()
const { t } = useI18n()
const { settings, linkedProfiles } = toRefs(state)
const router = useRouter()
const route = useRoute()
// 标题栏与浏览器共用已经提交的历史条目，快速取消的导航不会产生空白后退步骤。
const navigation = shallowRef(router.options.history.state)
onScopeDispose(
  router.afterEach(() => {
    navigation.value = router.options.history.state
  })
)
const { setLinkedProfile } = usePlayerStore()
const title = computed(() => {
  const pageTitle = t('nav.' + state.page)
  if (!['album', 'artist', 'playlist'].includes(state.page)) return pageTitle
  const track = tracks[state.playlistIdx]
  const catalogName =
    typeof route.query.name === 'string'
      ? route.query.name.trim()
      : route.query.platform !== undefined
        ? ''
        : typeof route.query.artist === 'string'
          ? route.query.artist.trim()
          : undefined
  const detail =
    state.page === 'playlist'
      ? (state.customPl?.name ??
        (route.query.playlist === undefined ? track?.album : ''))
      : (catalogName ??
        (state.page === 'artist' ? track?.artist : track?.album))
  return detail ? pageTitle + ' · ' + detail : pageTitle
})

// 旧公开关联缺少头像时，按原 UID 补齐一次；取消关联或切换账号后丢弃旧响应。
watch(
  () => state.linkedProfiles.netease?.userId,
  async (userId, _, onCleanup) => {
    if (!userId || publicAvatar(state.linkedProfiles.netease?.avatarUrl)) return
    const request = new AbortController()
    onCleanup(() => request.abort())
    try {
      const profile = await getPublicUserPlaylists(
        'netease',
        userId,
        1,
        1,
        request.signal
      )
      const current = state.linkedProfiles.netease
      const avatarUrl = publicAvatar(profile.avatarUrl)
      if (
        !request.signal.aborted &&
        profile.platform === 'netease' &&
        profile.userId === userId &&
        current?.userId === userId &&
        !publicAvatar(current.avatarUrl) &&
        avatarUrl
      )
        setLinkedProfile('netease', { ...current, avatarUrl })
    } catch {
      // 头像补齐失败时保留关联和已有的中性头像。
    }
  },
  { immediate: true }
)

function connectPlatform(platform: MusicPlatform): void {
  void router.push({
    path: '/connect',
    query: { platform, account: String(Date.now()) },
  })
}
</script>

<template>
  <!-- 各页面共用顶栏，设置入口固定在头像左侧。 -->
  <div
    class="win-chrome windows-titlebar relative z-[5] flex h-[42px] flex-none items-center gap-[14px] p-[0_16px]"
    data-tauri-drag-region
  >
    <div
      v-if="settings.interfaceTheme === 'magazine'"
      class="player-brand hidden"
      data-tauri-drag-region
    >
      <img
        src="@/assets/miraiplayer.png"
        alt=""
        draggable="false"
      />
      Mirai Player
    </div>
    <div class="chrome-nav flex flex-none items-center gap-[4px]">
      <BaseButton
        data-nav-back
        :disabled="!navigation.back"
        @click="router.back()"
        :aria-label="t('nav.back')"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M14.5 5.5L8 12l6.5 6.5" /></svg
      ></BaseButton>
      <BaseButton
        data-nav-fwd
        :disabled="!navigation.forward"
        @click="router.forward()"
        :aria-label="t('nav.forward')"
        ><svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.4"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <path d="M9.5 5.5L16 12l-6.5 6.5" /></svg
      ></BaseButton>
    </div>
    <span
      v-if="settings.interfaceTheme === 'classic'"
      aria-hidden="true"
      class="h-3.5 w-px shrink-0 bg-white/10"
    ></span>
    <div
      :class="
        settings.interfaceTheme === 'classic'
          ? 'chrome-title min-w-0 flex-1 truncate text-[12.5px] font-bold tracking-[.02em] opacity-[.85]'
          : 'sr-only'
      "
      data-chrome-title
      data-tauri-drag-region
    >
      {{ title }}
    </div>
    <PlayerSearchBox
      variant="titlebar"
      :label="t('nav.catalogSearch')"
    />
    <LocalWeather
      :enabled="settings.weather"
      :motion="settings.motion"
    />
    <div class="titlebar-account-actions flex flex-none items-center gap-1">
      <PlayerUpdateControl :motion="settings.motion" />
      <PlayerSettingsButton
        class="grid size-9 place-items-center text-white/80 hover:text-white motion-safe:transition-colors motion-safe:duration-150"
        data-titlebar-settings
      />
      <AccountMenu
        :profiles="linkedProfiles"
        :motion="settings.motion"
        @platform="connectPlatform"
      />
    </div>
    <WindowControls class="titlebar-window-controls" />
  </div>
</template>

<style scoped>
.windows-titlebar {
  height: 42px;
  gap: 12px;
  padding: 0 0 0 16px;
}
.windows-titlebar .chrome-nav button {
  width: 32px;
  height: 32px;
  border-radius: 8px;
}
.windows-titlebar .chrome-title {
  position: static;
  flex: 1 1 0;
  min-width: 0;
  max-width: none;
  transform: none;
  text-align: left;
  font-size: 13px;
  line-height: 20px;
  letter-spacing: 0;
  opacity: 0.7;
}
.windows-titlebar .chrome-search {
  width: clamp(220px, 23vw, 340px);
  margin-left: 0;
  font-size: 13px;
}
.windows-titlebar .chrome-search :deep(input) {
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  letter-spacing: 0;
}
.windows-titlebar .chrome-search :deep(svg) {
  width: 14px;
  height: 14px;
}
/* 窄窗仍把窗口操作固定在最右，优先压缩搜索栏的留白。 */
@media (max-width: 640px) {
  .windows-titlebar {
    gap: 5px;
    padding-left: 8px;
  }
  .windows-titlebar .chrome-search {
    min-width: 0;
    flex: 1;
  }
  .windows-titlebar .chrome-nav button {
    width: 26px;
  }
  .titlebar-window-controls :deep(button) {
    width: 34px;
  }
}
</style>
