<script setup lang="ts">
import CollectionDetail from '@/components/player/CollectionDetail.vue'
import NeteaseCollectionSubscription from '@/components/player/NeteaseCollectionSubscription.vue'
</script>

<template>
  <!-- 艺人详情使用已核实的网易云目录编号查询账号关注。 -->
  <CollectionDetail kind="artist">
    <template #actions="{ platform, resourceId }">
      <NeteaseCollectionSubscription
        v-if="platform === 'netease'"
        kind="artists"
        :resource-id="resourceId"
      />
    </template>
  </CollectionDetail>
</template>
