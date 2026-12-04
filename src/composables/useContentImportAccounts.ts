import { computed, type Ref } from 'vue'
import type { MusicPlatform } from '@/api'
import {
  contentImportPlatforms,
  platformAccountPlatforms,
  useCatalogCapabilities,
} from '@/composables/useCatalogCapabilities'
import { isLinkedMusicPlatform } from '@/constants/music'
import { catalogAccounts } from '@/services/player/catalog-account-session'
import { playbackAccount } from '@/services/player/playback-session'
import { tuneWeaveAccounts } from '@/services/player/tuneweave-session'
import type { LinkedProfiles } from '@/stores/player'

// 页面和侧栏按当前可关联的平台统计，同一平台的公开资料和播放账号只计一次。
export function useContentImportAccounts(
  linkedProfiles: Readonly<Ref<LinkedProfiles>>
) {
  useCatalogCapabilities('accountAuth')
  const accountPlatforms = computed(() =>
    contentImportPlatforms.value.filter(
      platform =>
        isLinkedMusicPlatform(platform) ||
        platformAccountPlatforms.value.includes(platform)
    )
  )
  // 采用已核验的登录资料，只有公开关联时沿用公开昵称。
  const accounts = computed(() => {
    const values = new Map<MusicPlatform, string>()
    for (const platform of accountPlatforms.value) {
      if (isLinkedMusicPlatform(platform)) {
        const current =
          platform === 'netease'
            ? playbackAccount.value
            : platformAccountPlatforms.value.includes(platform)
              ? tuneWeaveAccounts[platform]
              : null
        const account = current ?? linkedProfiles.value[platform]
        if (account)
          values.set(platform, account.displayName || `UID ${account.userId}`)
      } else {
        const account = catalogAccounts[platform]
        if (account) values.set(platform, account.name || `UID ${account.uid}`)
      }
    }
    return values
  })
  return { accountPlatforms, accounts }
}
