<script setup lang="ts">
import PlayerTabs from '@/components/player/PlayerTabs.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

defineProps<{ flush?: boolean }>()

const { t } = useI18n()
const options = computed(() =>
  ['library', 'albums', 'artists', 'playlists', 'liked', 'recent', 'smart'].map(
    value => ({
      value,
      label: t('nav.' + (value === 'library' ? 'allSongs' : value)),
    })
  )
)
</script>

<template>
  <PlayerTabs
    class="pg-tabs inline-flex max-w-full flex-none flex-wrap gap-1 self-start rounded-full p-1"
    style="anchor-name: --library-tabs"
    :class="{ 'mt-4': !flush }"
    role="tablist"
    aria-label="音乐库分类"
    hook="data-lib-tab"
    :options="options"
  />
</template>
