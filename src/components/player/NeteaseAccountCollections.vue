<script setup lang="ts">
import { computed, reactive, toRefs, useId, watch } from 'vue'
import {
  getAccountCollections,
  type AccountCollectionItem,
  type AccountCollectionKind,
  type AccountCollectionsCapability,
} from '@/api/account-collections'
import CoverThumbnail from '@/components/player/CoverThumbnail.vue'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseDialog from '@/components/ui/BaseDialog.vue'
import PaginationBar from '@/components/ui/PaginationBar.vue'
import SlidingTabs from '@/components/ui/SlidingTabs.vue'
import { usePlayer } from '@/composables/usePlayer'
import {
  playbackAccount,
  playbackRevision,
} from '@/services/player/playback-session'
import { HttpError } from '@/utils/http'

const props = defineProps<{ capability: AccountCollectionsCapability }>()
const emit = defineEmits<{ authorize: [] }>()
const open = defineModel<boolean>({ default: false })
const domId = useId()
const { state: player } = usePlayer()
const pageSize = 50
const categories = [
  { value: 'albums', label: '收藏专辑' },
  { value: 'artists', label: '关注艺人' },
] as const
const state = reactive({
  // 最近主动查看的账号目录类别。
  kind: 'albums' as AccountCollectionKind,
  // 当前页只在弹窗当前账号与类别下读取。
  page: 1,
  // 当前请求序号，显式重试才能重新读取错误页。
  retry: 0,
  // 仅保存当前授权账号从网关返回的这一页。
  items: [] as AccountCollectionItem[],
  // 已确认还有后续平台页时才提供下一页入口。
  hasMore: false,
  // 当前目录的读取、会话失效和错误状态。
  phase: 'loading' as 'loading' | 'ready' | 'permission' | 'failed',
})
const { page, phase, items, hasMore, retry } = toRefs(state)
const available = computed(() =>
  categories.filter(item =>
    item.value === 'albums'
      ? props.capability.albumRead === true
      : props.capability.artistRead === true
  )
)
const kind = computed(
  () =>
    available.value.find(item => item.value === state.kind)?.value ??
    available.value[0]?.value
)
const account = computed(() =>
  playbackAccount.value?.collections ? playbackAccount.value : null
)
const uid = computed(() => account.value?.userId)
const authority = computed(() => `${uid.value ?? ''}:${playbackRevision.value}`)
const emptyText = computed(() =>
  kind.value === 'artists'
    ? '这个账号还没有关注艺人。'
    : '这个账号还没有收藏专辑。'
)
const rows = computed(() =>
  state.items.map(item => ({
    ...item,
    target: {
      path: kind.value === 'artists' ? '/artist' : '/album',
      query: { platform: 'netease', id: item.id },
    },
  }))
)

// 切换标签、账号或路由时立即丢弃旧目录，快速切换只请求最后一项。
watch(
  [open, uid, playbackRevision, kind, () => state.page, () => state.retry],
  ([visible, userId, , selected, number], _, onCleanup) => {
    state.items = []
    state.hasMore = false
    state.phase = 'loading'
    if (!visible || !userId || !selected) {
      state.page = 1
      return
    }
    const request = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const result = await getAccountCollections(
          userId,
          selected,
          number,
          pageSize,
          request.signal
        )
        if (request.signal.aborted || uid.value !== userId) return
        if (
          result?.platform !== 'netease' ||
          result.kind !== selected ||
          result.pageNum !== number ||
          result.pageSize !== pageSize ||
          typeof result.hasMore !== 'boolean' ||
          !Array.isArray(result.items) ||
          result.items.length > pageSize ||
          (result.hasMore && !result.items.length) ||
          result.items.some(
            item =>
              !item ||
              typeof item.id !== 'string' ||
              !/^[1-9][0-9]{0,19}$/.test(item.id) ||
              typeof item.title !== 'string' ||
              !item.title.trim()
          ) ||
          new Set(result.items.map(item => item.id)).size !==
            result.items.length
        )
          throw new Error('收藏目录响应无效')
        state.items = result.items
        state.hasMore = result.hasMore
        state.phase = 'ready'
      } catch (error) {
        if (!request.signal.aborted && uid.value === userId)
          state.phase =
            error instanceof HttpError &&
            (error.status === 401 || error.status === 403)
              ? 'permission'
              : 'failed'
      }
    }, 100)
    onCleanup(() => {
      clearTimeout(timer)
      request.abort()
    })
  },
  { immediate: true, flush: 'sync' }
)

// 只切换到服务声明的类别，并从该目录第一页开始浏览。
function chooseKind(value: string): void {
  const item = available.value.find(item => item.value === value)
  if (!item || item.value === kind.value) return
  state.kind = item.value
  state.page = 1
}

// 先清空旧目录，通过父页面的同一扫码入口申请独立授权。
function authorize(): void {
  open.value = false
  emit('authorize')
}
</script>

<template>
  <!-- 当前账号的收藏目录使用原生模态层，滚动正文和页码操作分开。 -->
  <BaseDialog
    v-model="open"
    :labelled-by="domId + '-title'"
    :described-by="domId + '-account'"
    class="account-collections-dialog"
  >
    <header
      class="flex shrink-0 justify-between gap-3 border-b border-white/10 px-5 py-4"
    >
      <div class="min-w-0">
        <h2
          :id="domId + '-title'"
          class="m-0 text-base font-bold"
        >
          网易云收藏与关注
        </h2>
        <p
          :id="domId + '-account'"
          class="mt-1 mb-0 truncate text-xs text-white/70"
        >
          {{ account?.displayName || '网易云账号' }}
        </p>
      </div>
      <BaseButton
        icon="x"
        class="grid size-8 shrink-0 place-items-center rounded-[10px] bg-white/5 hover:bg-white/10 focus-visible:outline-2"
        aria-label="关闭网易云收藏与关注"
        @click="open = false"
      />
    </header>
    <!-- 只显示实际开通的收藏类别。 -->
    <div
      v-if="available.length > 1"
      class="shrink-0 px-4 pt-3"
    >
      <SlidingTabs
        class="set-seg inline-flex"
        role="group"
        kind="segment"
        aria-label="网易云收藏类别"
        :options="available"
        :model-value="kind ?? ''"
        @update:model-value="chooseKind"
      />
    </div>
    <!-- 列表取得真实账号数据后才显示，封面按视口加载。 -->
    <div
      class="panel-scroll min-h-32 flex-1 overflow-y-auto px-4 py-3"
      :aria-busy="phase === 'loading'"
    >
      <Transition
        :key="authority"
        name="account-collection-content"
        mode="out-in"
        :css="player.settings.motion"
      >
        <div
          v-if="phase !== 'ready'"
          key="status"
          class="grid min-h-32 place-content-center justify-items-center gap-3 text-center text-sm"
        >
          <p
            v-if="phase === 'loading'"
            role="status"
          >
            正在读取网易云收藏…
          </p>
          <template v-else-if="phase === 'permission'">
            <p role="status">请重新授权网易云收藏与关注。</p>
            <BaseButton
              class="rounded-full border border-white/20 px-3 py-1.5 text-xs focus-visible:outline-2"
              @click="authorize"
              >前往扫码授权</BaseButton
            >
          </template>
          <template v-else>
            <p role="status">暂时无法读取网易云收藏。</p>
            <BaseButton
              class="rounded-full border border-white/20 px-3 py-1.5 text-xs focus-visible:outline-2"
              @click="retry++"
              >重试读取</BaseButton
            >
          </template>
        </div>
        <div
          v-else
          :key="kind"
          class="min-h-32"
        >
          <p
            v-if="!items.length"
            class="grid min-h-32 place-content-center text-center text-sm text-white/70"
            role="status"
          >
            {{ page === 1 ? emptyText : '这一页没有可显示的内容。' }}
          </p>
          <ul
            v-else
            class="m-0 grid list-none gap-1.5 p-0"
            :aria-label="kind === 'artists' ? '艺人关注列表' : '专辑收藏列表'"
          >
            <li
              v-for="item in rows"
              :key="item.id"
              class="min-w-0"
            >
              <RouterLink
                :to="item.target"
                data-netease-account-collection
                class="account-collection-row flex items-center gap-3 rounded-xl px-3 py-2 text-inherit hover:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2"
                @click="open = false"
              >
                <CoverThumbnail
                  :src="item.coverUrl ?? ''"
                  :size="40"
                  class="size-10 shrink-0 rounded-lg object-cover"
                  loading="lazy"
                  alt=""
                />
                <strong
                  class="min-w-0 truncate text-sm"
                  :title="item.title"
                  >{{ item.title }}</strong
                >
              </RouterLink>
            </li>
          </ul>
        </div>
      </Transition>
    </div>
    <div
      v-if="page > 1 || hasMore"
      class="panel-actions shrink-0 px-4 py-2"
    >
      <PaginationBar
        v-model:current="page"
        page-key="netease-collections"
        mode="cursor"
        compact
        :unit="kind === 'artists' ? '位歌手' : '张专辑'"
        :loading="phase === 'loading'"
        :has-next="hasMore"
        :continues="hasMore"
      />
    </div>
  </BaseDialog>
</template>

<style scoped>
.account-collections-dialog {
  width: min(560px, calc(100vw - 32px));
  max-width: none;
}
.account-collections-dialog[open] {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.account-collection-row {
  border: 1px solid rgb(255 255 255 / 10%);
  background-color: rgb(255 255 255 / 5%);
}
.liquid-win .account-collection-row {
  border-color: rgb(255 255 255 / 19%);
  background-image: linear-gradient(
    145deg,
    rgb(255 255 255 / 12%),
    rgb(255 255 255 / 4%)
  );
}
.account-collection-content-leave-active {
  pointer-events: none;
}
@media (prefers-reduced-motion: no-preference) {
  .account-collection-content-enter-active,
  .account-collection-content-leave-active {
    transition: opacity 170ms ease;
  }
  .account-collection-content-enter-from,
  .account-collection-content-leave-to {
    opacity: 0;
  }
}
</style>
