<script setup lang="ts">
/**
 * 收藏夹弹窗：列出收藏的消息（im.somoe.bookmarks 云同步），
 * 点击条目跳到对应房间并定位原消息；右侧按钮取消收藏。
 */
import { computed, ref } from 'vue'
import { Bookmark, BookmarkX, Search, X } from '@lucide/vue'
import type { BookmarkEntry } from '../lib/matrix/client'
import { matrix } from '../lib/matrix/client'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'jump', entry: BookmarkEntry): void
}>()

const keyword = ref('')
const removingId = ref('')

const entries = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return matrix.bookmarks.value
  return matrix.bookmarks.value.filter((b) => {
    if (b.preview.toLowerCase().includes(q)) return true
    if (b.senderName.toLowerCase().includes(q)) return true
    const room = matrix.rooms.get(b.roomId)
    if (room) {
      const name = matrix.roomDisplayName(room).toLowerCase()
      if (name.includes(q)) return true
    }
    return b.roomId.toLowerCase().includes(q)
  })
})

/** 条目所属房间显示名（房间不在本地缓存时回退房间 id） */
function roomLabelOf(entry: BookmarkEntry): string {
  const room = matrix.rooms.get(entry.roomId)
  return room ? matrix.roomDisplayName(room) : entry.roomId
}

function dateOf(ts: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`
}

async function remove(entry: BookmarkEntry): Promise<void> {
  if (removingId.value) return
  removingId.value = entry.eventId
  try {
    await matrix.removeBookmark(entry.eventId)
  } finally {
    removingId.value = ''
  }
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="收藏夹"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[70vh] w-full max-w-sm flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-yellow/25 text-ink">
          <Bookmark class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">收藏夹</p>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭收藏夹"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 过滤 -->
      <div
        class="mb-2.5 flex items-center gap-2 rounded-2xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 transition-colors focus-within:border-accent/60"
      >
        <Search class="size-4 shrink-0 text-ink-soft" />
        <input
          v-model="keyword"
          type="search"
          name="bookmark-search"
          autocomplete="off"
          placeholder="找收藏…"
          class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
        />
      </div>

      <!-- 收藏列表 -->
      <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        <li v-for="entry in entries" :key="entry.eventId">
          <div
            class="group flex w-full cursor-pointer items-start gap-2 rounded-2xl px-2 py-1.5 text-left transition-colors hover:bg-paper-dark/60"
            @click="emit('jump', entry)"
          >
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium text-ink">
                {{ entry.preview || '（无预览）' }}
              </span>
              <span class="block truncate text-[10px] text-ink-soft">
                {{ entry.senderName }} · {{ roomLabelOf(entry) }} · {{ dateOf(entry.addedAt) }}
              </span>
            </span>
            <button
              type="button"
              class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft opacity-0 transition-all hover:bg-red-400/10 hover:text-red-400 group-hover:opacity-100"
              :aria-label="removingId === entry.eventId ? '正在取消收藏' : '取消收藏'"
              :title="removingId === entry.eventId ? '正在取消收藏…' : '取消收藏'"
              :disabled="removingId === entry.eventId"
              @click.stop="remove(entry)"
            >
              <BookmarkX class="size-3.5" :class="removingId === entry.eventId ? 'animate-pulse' : ''" />
            </button>
          </div>
        </li>
        <li
          v-if="entries.length === 0"
          class="px-2 py-6 text-center text-xs text-ink-soft"
        >
          {{ keyword ? '没有匹配的收藏' : '还没有收藏的消息——鼠标悬停到消息上点 🔖 试试' }}
        </li>
      </ul>
    </div>
  </div>
</template>
