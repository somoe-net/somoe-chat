<script setup lang="ts">
/**
 * 快速切换房间（Ctrl+K）：命令面板式弹窗——输入即过滤
 * （房名 / 别名 / 房间 ID / 成员名子串），键盘 ↑↓ 选择、
 * Enter 进入、Esc 关闭，未读角标 + 当前房间高亮。
 * 列表顺序沿用 sortedRooms（置顶在前、其余按最近活跃）。
 */
import { computed, nextTick, onMounted, ref } from 'vue'
import { BellOff, CornerDownLeft, Search } from '@lucide/vue'
import { matrix } from '../lib/matrix/client'
import type { ChatRoom } from '../lib/matrix/types'
import UserAvatar from './UserAvatar.vue'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'select', roomId: string): void
}>()

const term = ref('')
const sel = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)
const listRef = ref<HTMLDivElement | null>(null)

const MAX_ROWS = 60

interface Row {
  room: ChatRoom
  name: string
  preview: string
}

const rows = computed<Row[]>(() => {
  const q = term.value.trim().toLowerCase()
  const rooms = matrix.sortedRooms.value.filter(
    (r) => r.membershipState === 'join' && r.roomType !== 'm.space',
  )
  const out: Row[] = []
  for (const room of rooms) {
    const name = matrix.roomDisplayName(room)
    if (q) {
      const alias = (room.canonicalAlias ?? '').toLowerCase()
      const hit =
        name.toLowerCase().includes(q) ||
        alias.includes(q) ||
        room.roomId.toLowerCase().includes(q)
      if (!hit) {
        // 成员名兜底匹配（大房间只抽查最近活跃的 80 位）
        let memberHit = false
        let checked = 0
        for (const member of room.members.values()) {
          if (checked >= 80) break
          checked++
          if ((member.displayName ?? '').toLowerCase().includes(q)) {
            memberHit = true
            break
          }
        }
        if (!memberHit) continue
      }
    }
    out.push({ room, name, preview: matrix.roomPreview(room) })
    if (out.length >= MAX_ROWS) break
  }
  return out
})

function moveSel(delta: number): void {
  const n = rows.value.length
  if (n === 0) return
  sel.value = (sel.value + delta + n) % n
  void nextTick(() => {
    listRef.value
      ?.querySelector(`[data-idx="${sel.value}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  })
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    emit('close')
  } else if (e.key === 'ArrowDown') {
    e.preventDefault()
    moveSel(1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    moveSel(-1)
  } else if (e.key === 'Enter') {
    e.preventDefault()
    const row = rows.value[sel.value]
    if (row) emit('select', row.room.roomId)
  }
}

function onInput(): void {
  sel.value = 0
}

onMounted(() => {
  inputRef.value?.focus()
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]"
    role="dialog"
    aria-label="快速切换房间"
    @click.self="emit('close')"
  >
    <div
      class="rise-in absolute left-1/2 top-[12vh] w-full max-w-lg -translate-x-1/2 overflow-hidden rounded-3xl border border-line/70 bg-paper-card shadow-page"
    >
      <!-- 输入框 -->
      <div class="flex items-center gap-2.5 border-b border-line/60 px-4 py-3">
        <Search class="size-4 shrink-0 text-ink-soft" />
        <input
          ref="inputRef"
          v-model="term"
          type="text"
          class="min-w-0 flex-1 bg-transparent font-hand text-sm text-ink outline-none placeholder:text-ink-soft/60"
          placeholder="搜索房间、别名或成员名…"
          @input="onInput"
          @keydown="onKeydown"
        />
        <kbd
          class="shrink-0 rounded-md border border-line/70 bg-paper px-1.5 py-0.5 font-hand text-[10px] text-ink-soft"
        >
          Esc
        </kbd>
      </div>

      <!-- 房间列表 -->
      <div ref="listRef" class="max-h-[52vh] overflow-y-auto overscroll-contain p-2">
        <p
          v-if="rows.length === 0"
          class="px-3 py-8 text-center font-hand text-sm text-ink-soft/80"
        >
          没有找到这样的房间呢
        </p>
        <button
          v-for="(row, i) in rows"
          :key="row.room.roomId"
          :data-idx="i"
          type="button"
          class="flex w-full cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors"
          :class="
            i === sel
              ? 'bg-accent/15'
              : row.room.roomId === matrix.activeRoomId.value
                ? 'bg-paper-dark/70'
                : 'hover:bg-paper-dark/60'
          "
          @mouseenter="sel = i"
          @click="emit('select', row.room.roomId)"
        >
          <UserAvatar
            :name="row.name"
            :seed="row.room.directPeerId ?? row.room.roomId"
            :mxc="matrix.roomAvatarMxc(row.room)"
            :size="38"
            :show-presence="row.room.isDirect && row.room.directPeerId !== undefined"
          />
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1">
              <BellOff
                v-if="matrix.mutedRooms.has(row.room.roomId)"
                class="size-3 shrink-0 text-ink-soft/70"
                title="已免打扰"
              />
              <span class="truncate font-hand text-sm text-ink">{{ row.name }}</span>
              <span
                v-if="row.room.roomId === matrix.activeRoomId.value"
                class="shrink-0 rounded-full bg-accent/20 px-1.5 text-[10px] text-ink-soft"
                >当前</span
              >
            </span>
            <span class="mt-0.5 block truncate text-[11px] text-ink-soft">{{
              row.preview
            }}</span>
          </span>
          <span
            v-if="row.room.notificationCount > 0"
            class="grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold text-white shadow-sticker"
            :class="row.room.highlightCount > 0 ? 'bg-red-500' : 'bg-accent'"
          >
            {{ row.room.notificationCount > 99 ? '99+' : row.room.notificationCount }}
          </span>
          <CornerDownLeft
            v-if="i === sel"
            class="size-3.5 shrink-0 text-ink-soft/60"
          />
        </button>
      </div>

      <!-- 底部提示 -->
      <div
        class="flex items-center justify-between border-t border-line/60 bg-paper/60 px-4 py-1.5 text-[10px] text-ink-soft"
      >
        <span>↑↓ 选择 · Enter 进入 · Esc 关闭</span>
        <span class="font-hand">{{ rows.length }} 个房间</span>
      </div>
    </div>
  </div>
</template>
