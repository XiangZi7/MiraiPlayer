<script setup lang="ts">
import CollectionDetail from '@/components/player/CollectionDetail.vue'
import NeteaseCollectionSubscription from '@/components/player/NeteaseCollectionSubscription.vue'
</script>

<template>
  <!-- 专辑详情使用已核实的网易云目录编号查询账号收藏。 -->
  <CollectionDetail kind="album">
    <template #actions="{ platform, resourceId }">
      <NeteaseCollectionSubscription
        v-if="platform === 'netease'"
        kind="albums"
        :resource-id="resourceId"
      />
    </template>
  </CollectionDetail>
</template>
