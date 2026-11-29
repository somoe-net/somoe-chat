<script setup lang="ts">
/**
 * 提及收件箱：聚合所有房间里 @ 我 / @全体 的消息
 * （扫描本地已加载时间线，最近 120 条按时间倒序），
 * 点击条目跳到对应房间并定位原消息。
 */
import { computed, ref } from 'vue'
import { AtSign, Search, X } from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { isRecord } from '../lib/matrix/types'
import { matrix, messageBodyOf } from '../lib/matrix/client'
import { stripReplyFallback } from '../utils/format'
import UserAvatar from './UserAvatar.vue'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'jump', roomId: string, eventId: string): void
}>()

const keyword = ref('')

interface MentionRow {
  room: ChatRoom
  ev: MatrixEvent
}

/** @ 我 / @room 的消息（本地时间线，ts 降序，上限 120） */
const allRows = computed<MentionRow[]>(() => {
  const me = matrix.me.value
  if (!me) return []
  const out: MentionRow[] = []
  for (const room of matrix.rooms.values()) {
    if (room.membershipState !== 'join' || room.roomType === 'm.space') continue
    for (const ev of room.timeline) {
      if (ev.sender === me || ev.event_id.startsWith('~local.')) continue
      if (room.redactedIds.has(ev.event_id)) continue
      if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') continue
      const mentions = ev.content['m.mentions']
      if (!isRecord(mentions)) continue
      const mentionedMe =
        Array.isArray(mentions['user_ids']) && mentions['user_ids'].includes(me)
      const atRoom = mentions['room'] === true
      if (!mentionedMe && !atRoom) continue
      out.push({ room, ev })
    }
  }
  out.sort((a, b) => b.ev.origin_server_ts - a.ev.origin_server_ts)
  return out.slice(0, 120)
})

/** 关键词过滤（房间名 / 发送者 / 内容） */
const rows = computed<MentionRow[]>(() => {
  const q = keyword.value.trim().toLowerCase()
  if (!q) return allRows.value
  return allRows.value.filter(({ room, ev }) => {
    const roomName = matrix.roomDisplayName(room).toLowerCase()
    const sender = matrix.memberName(room, ev.sender).toLowerCase()
    const body = stripReplyFallback(messageBodyOf(ev)).toLowerCase()
    return roomName.includes(q) || sender.includes(q) || body.includes(q)
  })
})

/** MM-dd HH:mm 显示 */
function formatTime(ts: number): string {
  const d = new Date(ts)
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${md} ${hm}`
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="提及收件箱"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[72vh] w-full max-w-md flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-yellow/40 text-ink">
          <AtSign class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">谁在 @ 我</p>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭"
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
          name="mention-inbox-search"
          autocomplete="off"
          placeholder="找房间 / 人 / 内容…"
          class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
        />
      </div>

      <!-- 提及列表 -->
      <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        <li v-for="row in rows" :key="row.ev.event_id">
          <button
            type="button"
            class="flex w-full items-start gap-2.5 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-paper-dark/60"
            @click="emit('jump', row.room.roomId, row.ev.event_id)"
          >
            <UserAvatar
              :name="matrix.memberName(row.room, row.ev.sender)"
              :seed="row.ev.sender"
              :mxc="row.room.members.get(row.ev.sender)?.avatarMxc"
              :size="30"
            />
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline gap-1.5">
                <span class="truncate text-xs font-medium text-ink">
                  {{ matrix.memberName(row.room, row.ev.sender) }}
                </span>
                <span class="truncate font-hand text-[10px] text-accent/80">
                  {{ matrix.roomDisplayName(row.room) }}
                </span>
                <span class="ml-auto shrink-0 text-[10px] tabular-nums text-ink-soft">
                  {{ formatTime(row.ev.origin_server_ts) }}
                </span>
              </span>
              <span class="mt-0.5 line-clamp-2 block break-words text-xs text-ink/80">
                {{ stripReplyFallback(messageBodyOf(row.ev)) }}
              </span>
            </span>
          </button>
        </li>
        <li v-if="rows.length === 0" class="px-2 py-6 text-center font-hand text-xs text-ink-soft/80">
          {{ keyword.trim() ? '没有匹配的提及' : '最近没人 @ 你，清清静静～' }}
        </li>
      </ul>
    </div>
  </div>
</template>
