<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  BellOff,
  Boxes,
  Check,
  ChevronRight,
  DoorClosed,
  LoaderCircle,
  Pencil,
  Pin,
  PinOff,
  Search,
  SearchCheck,
  X,
} from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'
import { relativeTime } from '../utils/format'
import { useAppSettings } from '../composables/useAppSettings'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{
  rooms: ChatRoom[]
  activeId: string | null
}>()

const emit = defineEmits<{
  (e: 'select', roomId: string, eventId?: string): void
}>()

/** 隐私预览：开 = 消息预览替换成「收到新消息」（草稿仍显示，那是自己写的） */
const { privacyPreview } = useAppSettings()

const keyword = ref('')
/** 只看有未读的房间（会话内开关，不持久化） */
const onlyUnread = ref(false)
/** 类型筛选：全部 / 私聊 / 群组 / 空间（会话内开关，不持久化） */
type RoomTypeFilter = 'all' | 'dm' | 'group' | 'space'
const typeFilter = ref<RoomTypeFilter>('all')
const ROOM_TYPE_FILTERS: { value: RoomTypeFilter; label: string }[] = [
  { value: 'all', label: '全部' },
  { value: 'dm', label: '私聊' },
  { value: 'group', label: '群组' },
  { value: 'space', label: '空间' },
]
/** 正在处理接受/拒绝的房间 */
const pendingInvite = ref<string | null>(null)

const filtered = computed(() => {
  let list = props.rooms
  if (onlyUnread.value) {
    list = list.filter((r) => r.notificationCount > 0 || r.highlightCount > 0)
  }
  if (typeFilter.value === 'dm') {
    list = list.filter((r) => Boolean(r.directPeerId))
  } else if (typeFilter.value === 'group') {
    list = list.filter((r) => !r.directPeerId && r.roomType !== 'm.space')
  } else if (typeFilter.value === 'space') {
    list = list.filter((r) => r.roomType === 'm.space')
  }
  const kw = keyword.value.trim().toLowerCase()
  if (!kw) return list
  return list.filter((r) => matrix.roomDisplayName(r).toLowerCase().includes(kw))
})

/** 邀请 / 敲门中 / 已加入的房间分别分组 */
const invitedRooms = computed(() => filtered.value.filter((r) => r.membershipState === 'invite'))
const knockedRooms = computed(() => filtered.value.filter((r) => r.membershipState === 'knock'))
const joinedRooms = computed(() => filtered.value.filter((r) => r.membershipState === 'join'))

/** 列表行：小节标题 or 房间（置顶组在前，自定义分组、空间依次排布） */
interface Row {
  kind: 'header' | 'room'
  key: string
  label?: string
  /** 自定义分组的可折叠小节（header 专属） */
  collapsible?: boolean
  /** 折叠小节里的房间数（header 专属角标） */
  count?: number
  room?: ChatRoom
}

/** 折叠的自定义分组（localStorage 持久化） */
const COLLAPSED_TAGS_KEY = 'somoe-chat-collapsed-room-tags'
/** 旧键（无 somoe-chat- 前缀，避免混入其它应用）读取时迁移 */
const COLLAPSED_TAGS_LEGACY_KEY = 'somoe-collapsed-room-tags'
const collapsedTags = ref(new Set<string>(readCollapsedTags()))

function readCollapsedTags(): string[] {
  try {
    const raw = localStorage.getItem(COLLAPSED_TAGS_KEY)
    if (raw !== null) return Array.isArray(JSON.parse(raw)) ? JSON.parse(raw) : []
    // 旧键迁移：读到新键为止，搬完删旧键
    const legacy = localStorage.getItem(COLLAPSED_TAGS_LEGACY_KEY)
    if (legacy !== null) {
      const tags = Array.isArray(JSON.parse(legacy)) ? JSON.parse(legacy) : []
      localStorage.setItem(COLLAPSED_TAGS_KEY, JSON.stringify(tags))
      localStorage.removeItem(COLLAPSED_TAGS_LEGACY_KEY)
      return tags
    }
    return []
  } catch {
    return []
  }
}

function toggleTagSection(name: string): void {
  const next = new Set(collapsedTags.value)
  if (next.has(name)) next.delete(name)
  else next.add(name)
  collapsedTags.value = next
  localStorage.setItem(COLLAPSED_TAGS_KEY, JSON.stringify([...next]))
}

const listRows = computed<Row[]>(() => {
  const rows: Row[] = []
  const spaces = joinedRooms.value.filter((r) => r.roomType === 'm.space')
  const pinned = joinedRooms.value.filter(
    (r) => r.pinned && r.roomType !== 'm.space',
  )
  const low = joinedRooms.value.filter(
    (r) => !r.pinned && r.lowPriority && r.roomType !== 'm.space',
  )
  // 有自定义分组的房间归入其第一个分组小节（一房一节，避免重复行）；其余进「全部房间」
  const sectionOf = new Map<string, string>()
  const tagNames = new Set<string>()
  for (const r of joinedRooms.value) {
    if (r.roomType === 'm.space' || r.userTags.length === 0) continue
    const name = r.userTags[0].slice(2)
    sectionOf.set(r.roomId, name)
    tagNames.add(name)
  }
  const rest = joinedRooms.value.filter(
    (r) => !r.pinned && !r.lowPriority && r.roomType !== 'm.space' && !sectionOf.has(r.roomId),
  )
  if (pinned.length > 0) {
    rows.push({ kind: 'header', key: 'h-pin', label: '置顶的房间' })
    for (const r of pinned) rows.push({ kind: 'room', key: r.roomId, room: r })
  }
  if (spaces.length > 0) {
    rows.push({ kind: 'header', key: 'h-space', label: '空间' })
    for (const r of spaces) rows.push({ kind: 'room', key: r.roomId, room: r })
  }
  for (const name of [...tagNames].sort((a, b) => a.localeCompare(b, 'zh'))) {
    const groupRooms = joinedRooms.value.filter((r) => sectionOf.get(r.roomId) === name)
    const collapsed = collapsedTags.value.has(name)
    rows.push({
      kind: 'header',
      key: `h-tag-${name}`,
      label: name,
      collapsible: true,
      count: groupRooms.length,
    })
    if (!collapsed) {
      for (const r of groupRooms) rows.push({ kind: 'room', key: r.roomId, room: r })
    }
  }
  if (rest.length > 0) {
    if (pinned.length > 0 || spaces.length > 0 || tagNames.size > 0) {
      rows.push({ kind: 'header', key: 'h-all', label: '全部房间' })
    }
    for (const r of rest) rows.push({ kind: 'room', key: r.roomId, room: r })
  }
  if (low.length > 0) {
    rows.push({ kind: 'header', key: 'h-low', label: '低优先级' })
    for (const r of low) rows.push({ kind: 'room', key: r.roomId, room: r })
  }
  return rows
})

// ---------- 消息全文搜索 ----------

/** 搜索结果行（已解析出房间对象） */
interface SearchRow {
  room: ChatRoom
  event: MatrixEvent
}

const SEARCH_MIN_CHARS = 2
const searching = ref(false)
const searchRows = ref<SearchRow[]>([])
/** 服务端搜索翻页游标（null 表示没有下一页） */
const searchBatch = ref<string | null>(null)
const moreLoading = ref(false)
let searchTimer: ReturnType<typeof setTimeout> | null = null
let searchSeq = 0

watch(keyword, (kw) => {
  if (searchTimer) clearTimeout(searchTimer)
  const term = kw.trim()
  if (term.length < SEARCH_MIN_CHARS) {
    searching.value = false
    searchRows.value = []
    searchBatch.value = null
    return
  }
  searching.value = true
  const seq = ++searchSeq
  searchTimer = setTimeout(async () => {
    try {
      const { hits, nextBatch } = await matrix.searchMessages(term)
      // 过期结果丢弃（输入变化后晚到的响应）
      if (seq !== searchSeq) return
      searchRows.value = hits.flatMap((h) => {
        const room = matrix.rooms.get(h.roomId)
        return room ? [{ room, event: h.event }] : []
      })
      searchBatch.value = nextBatch
    } catch {
      if (seq === searchSeq) {
        searchRows.value = []
        searchBatch.value = null
      }
    } finally {
      if (seq === searchSeq) searching.value = false
    }
  }, 450)
})

/** 搜索结果翻页：用 next_batch 拉下一页，event_id 去重后追加 */
async function loadMoreSearch(): Promise<void> {
  const term = keyword.value.trim()
  const batch = searchBatch.value
  if (moreLoading.value || term.length < SEARCH_MIN_CHARS || !batch) return
  moreLoading.value = true
  const seq = searchSeq
  try {
    const { hits, nextBatch } = await matrix.searchMessages(term, batch)
    // 关键词已变：丢弃
    if (seq !== searchSeq) return
    const seen = new Set(searchRows.value.map((r) => r.event.event_id))
    for (const h of hits) {
      if (seen.has(h.event.event_id)) continue
      const room = matrix.rooms.get(h.roomId)
      if (!room) continue
      seen.add(h.event.event_id)
      searchRows.value.push({ room, event: h.event })
    }
    searchBatch.value = nextBatch
  } catch {
    /* ignore */
  } finally {
    if (seq === searchSeq) moreLoading.value = false
  }
}

/** 是否显示消息搜索区 */
const showSearch = computed(() => keyword.value.trim().length >= SEARCH_MIN_CHARS)

onBeforeUnmount(() => {
  if (searchTimer) clearTimeout(searchTimer)
})

async function acceptInvite(roomId: string): Promise<void> {
  pendingInvite.value = roomId
  try {
    await matrix.acceptInvite(roomId)
    emit('select', roomId)
  } catch {
    /* 失败静默，下次同步重试 */
  } finally {
    pendingInvite.value = null
  }
}

async function declineInvite(roomId: string): Promise<void> {
  pendingInvite.value = roomId
  try {
    await matrix.declineInvite(roomId)
  } catch {
    /* ignore */
  } finally {
    pendingInvite.value = null
  }
}

/** 正在取消敲门的房间 */
const pendingKnock = ref<string | null>(null)

async function cancelKnock(roomId: string): Promise<void> {
  pendingKnock.value = roomId
  try {
    await matrix.cancelKnock(roomId)
  } catch {
    /* ignore */
  } finally {
    pendingKnock.value = null
  }
}
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <!-- 搜索框 -->
    <div class="flex items-center gap-1.5 px-3 pb-2">
      <div
        class="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3.5 py-2 transition-colors focus-within:border-accent/60"
      >
        <Search class="size-4 shrink-0 text-ink-soft" />
        <input
          v-model="keyword"
          type="search"
          name="room-search"
          autocomplete="off"
          placeholder="翻找房间与消息…"
          class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
        />
      </div>
    </div>

    <!-- 筛选 chips：未读开关 + 类型单选（全部 / 私聊 / 群组 / 空间） -->
    <div class="flex items-center gap-1 overflow-x-auto px-3 pb-2" role="group" aria-label="房间筛选">
      <button
        type="button"
        class="shrink-0 rounded-full border px-2.5 py-1 font-hand text-xs transition-colors"
        :class="onlyUnread ? 'border-washi-yellow bg-washi-yellow/60 text-ink shadow-tape' : 'border-line/60 text-ink-soft hover:bg-paper-dark hover:text-ink'"
        :aria-pressed="onlyUnread"
        title="只显示有未读消息的房间"
        @click="onlyUnread = !onlyUnread"
      >
        未读
      </button>
      <button
        v-for="opt in ROOM_TYPE_FILTERS"
        :key="opt.value"
        type="button"
        class="shrink-0 rounded-full border px-2.5 py-1 font-hand text-xs transition-colors"
        :class="typeFilter === opt.value ? 'border-accent bg-accent text-white shadow-tape' : 'border-line/60 text-ink-soft hover:bg-paper-dark hover:text-ink'"
        :aria-pressed="typeFilter === opt.value"
        @click="typeFilter = opt.value"
      >
        {{ opt.label }}
      </button>
    </div>

    <!-- 房间列表 -->
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2">
      <p
        v-if="filtered.length === 0 && !showSearch"
        class="px-3 py-6 text-center font-hand text-sm text-ink-soft/80"
      >
        没有找到这样的房间呢
      </p>

      <!-- 邀请卡片 -->
      <div
        v-for="room in invitedRooms"
        :key="room.roomId"
        class="mb-2 rounded-2xl border border-washi-yellow/70 bg-washi-yellow/20 p-3 shadow-tape"
      >
        <div class="flex items-center gap-3">
          <UserAvatar
            :name="matrix.roomDisplayName(room)"
            :seed="room.directPeerId ?? room.roomId"
            :mxc="matrix.roomAvatarMxc(room)"
            :size="40"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate font-hand text-sm text-ink">
              {{ matrix.roomDisplayName(room) }}
            </p>
            <p class="truncate text-[11px] text-ink-soft">
              <template v-if="room.inviterId">
                {{ matrix.memberName(room, room.inviterId) }} 邀请你加入
              </template>
              <template v-else>收到一份房间邀请</template>
            </p>
          </div>
        </div>
        <div class="mt-2.5 flex gap-2">
          <button
            type="button"
            class="flex flex-1 items-center justify-center gap-1.5 rounded-full bg-accent px-3 py-1.5 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-60"
            :disabled="pendingInvite === room.roomId"
            @click="acceptInvite(room.roomId)"
          >
            <Check class="size-3.5" />
            接受
          </button>
          <button
            type="button"
            class="flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark disabled:cursor-wait disabled:opacity-60"
            :disabled="pendingInvite === room.roomId"
            @click="declineInvite(room.roomId)"
          >
            <X class="size-3.5" />
            拒绝
          </button>
        </div>
      </div>

      <!-- 敲门中卡片 -->
      <div
        v-for="room in knockedRooms"
        :key="room.roomId"
        class="mb-2 rounded-2xl border border-accent/40 bg-accent/10 p-3"
      >
        <div class="flex items-center gap-3">
          <UserAvatar
            :name="matrix.roomDisplayName(room)"
            :seed="room.roomId"
            :mxc="matrix.roomAvatarMxc(room)"
            :size="40"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate font-hand text-sm text-ink">
              {{ matrix.roomDisplayName(room) }}
            </p>
            <p class="flex items-center gap-1 truncate text-[11px] text-ink-soft">
              <DoorClosed class="size-3 shrink-0" />
              敲了门啦，等里面的人来开～
            </p>
          </div>
          <button
            type="button"
            class="shrink-0 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
            :disabled="pendingKnock === room.roomId"
            @click="cancelKnock(room.roomId)"
          >
            <LoaderCircle v-if="pendingKnock === room.roomId" class="inline size-3 animate-spin" />
            取消
          </button>
        </div>
      </div>

      <!-- 已加入房间（置顶组在前） -->
      <template v-for="row in listRows" :key="row.key">
        <!-- 可折叠的自定义分组标题 -->
        <button
          v-if="row.kind === 'header' && row.collapsible"
          type="button"
          class="flex w-full items-center gap-1.5 px-3 pb-1 pt-2 font-hand text-[11px] text-ink-soft/80 transition-colors hover:text-ink"
          @click="toggleTagSection(row.label ?? '')"
        >
          <ChevronRight
            class="size-3 transition-transform"
            :class="collapsedTags.has(row.label ?? '') ? '' : 'rotate-90'"
          />
          <span class="min-w-0 truncate">{{ row.label }}</span>
          <span
            v-if="collapsedTags.has(row.label ?? '') && row.count"
            class="rounded-full bg-paper-dark px-1.5 text-[10px] text-ink-soft"
          >
            {{ row.count }}
          </span>
        </button>
        <p
          v-else-if="row.kind === 'header'"
          class="px-3 pb-1 pt-2 font-hand text-[11px] text-ink-soft/70"
        >
          {{ row.label }}
        </p>
        <div
          v-else-if="row.room"
          class="group/room relative mb-0.5 flex w-full cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2.5 text-left transition-colors"
          :class="row.room.roomId === activeId ? 'bg-accent/15' : 'hover:bg-paper-dark/80'"
          role="button"
          tabindex="0"
          @click="emit('select', row.room.roomId)"
          @keydown.enter="emit('select', row.room.roomId)"
        >
          <UserAvatar
            :name="matrix.roomDisplayName(row.room)"
            :seed="row.room.directPeerId ?? row.room.roomId"
            :mxc="matrix.roomAvatarMxc(row.room)"
            :size="44"
            :show-presence="row.room.isDirect && row.room.directPeerId !== undefined"
          />
          <span class="min-w-0 flex-1 pr-5">
            <span class="flex items-baseline justify-between gap-2">
              <span class="flex min-w-0 items-center gap-1">
                <BellOff
                  v-if="matrix.mutedRooms.has(row.room.roomId)"
                  class="size-3 shrink-0 text-ink-soft/70"
                  title="已免打扰"
                />
                <span class="truncate font-hand text-sm text-ink">
                  {{ matrix.roomDisplayName(row.room) }}
                </span>
                <span
                  v-if="row.room.roomType === 'm.space'"
                  class="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-washi-purple/30 px-1.5 text-[10px] text-ink-soft"
                  title="空间（房间的集合）"
                >
                  <Boxes class="size-2.5" />空间
                </span>
              </span>
              <span class="shrink-0 text-[11px] text-ink-soft">
                {{ relativeTime(row.room.lastActivityTs) }}
              </span>
            </span>
            <span class="mt-0.5 flex items-center justify-between gap-2">
              <span class="flex min-w-0 items-center gap-1">
                <template v-if="row.room.draftText">
                  <Pencil class="size-3 shrink-0 text-accent" title="有未发送的草稿" />
                  <span class="truncate text-xs text-accent/90">草稿：{{ row.room.draftText }}</span>
                </template>
                <span v-else class="truncate text-xs text-ink-soft">{{
                  privacyPreview ? '收到新消息' : matrix.roomPreview(row.room)
                }}</span>
              </span>
              <span
                v-if="row.room.notificationCount > 0"
                class="grid h-5 min-w-5 shrink-0 place-items-center rounded-full px-1.5 text-[11px] font-semibold text-white shadow-sticker"
                :class="row.room.highlightCount > 0 ? 'bg-red-500' : 'bg-accent'"
                :title="row.room.highlightCount > 0 ? '有 @ 你或关键字的未读消息' : undefined"
              >
                {{ row.room.notificationCount > 99 ? '99+' : row.room.notificationCount }}
              </span>
            </span>
          </span>
          <!-- 置顶按钮 -->
          <button
            type="button"
            class="absolute right-2 top-2.5 z-10 grid size-6 place-items-center rounded-full transition-all hover:bg-paper-dark"
            :class="
              row.room.pinned
                ? 'text-washi-yellow opacity-90'
                : 'text-ink-soft opacity-0 group-hover/room:opacity-100'
            "
            :aria-label="row.room.pinned ? '取消置顶' : '置顶房间'"
            :title="row.room.pinned ? '取消置顶' : '置顶'"
            @click.stop="matrix.togglePinRoom(row.room.roomId)"
            @keydown.enter.stop
          >
            <PinOff v-if="row.room.pinned" class="size-3.5" />
            <Pin v-else class="size-3.5" />
          </button>
        </div>
      </template>

      <!-- 消息全文搜索结果 -->
      <template v-if="showSearch">
        <p class="flex items-center gap-1.5 px-3 pb-1 pt-3 font-hand text-[11px] text-ink-soft/70">
          <SearchCheck class="size-3" />
          消息里的痕迹
        </p>
        <p
          v-if="searching"
          class="px-3 py-2 text-center font-hand text-xs text-ink-soft/70"
        >
          正在翻找手账…
        </p>
        <p
          v-else-if="searchRows.length === 0"
          class="px-3 py-2 text-center font-hand text-xs text-ink-soft/70"
        >
          消息里没有找到
        </p>
        <div
          v-for="row in searchRows"
          :key="row.event.event_id"
          class="mb-0.5 flex w-full cursor-pointer items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-paper-dark/80"
          role="button"
          tabindex="0"
          @click="emit('select', row.room.roomId, row.event.event_id)"
          @keydown.enter="emit('select', row.room.roomId, row.event.event_id)"
        >
          <UserAvatar
            :name="matrix.roomDisplayName(row.room)"
            :seed="row.room.directPeerId ?? row.room.roomId"
            :mxc="matrix.roomAvatarMxc(row.room)"
            :size="36"
          />
          <span class="min-w-0 flex-1">
            <span class="flex items-baseline justify-between gap-2">
              <span class="truncate font-hand text-xs text-ink">
                {{ matrix.roomDisplayName(row.room) }}
              </span>
              <span class="shrink-0 text-[10px] text-ink-soft">
                {{ relativeTime(row.event.origin_server_ts) }}
              </span>
            </span>
            <span class="mt-0.5 block truncate text-[11px] text-ink-soft">
              {{ matrix.senderDisplayNameOf(row.room, row.event) }}：{{ matrix.replySnippetOf(row.event) }}
            </span>
          </span>
        </div>
        <!-- 翻页：还有下一页时展示 -->
        <button
          v-if="!searching && searchBatch"
          type="button"
          class="mx-auto mb-1 mt-1 flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card px-3.5 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
          :disabled="moreLoading"
          @click="loadMoreSearch()"
        >
          <LoaderCircle v-if="moreLoading" class="size-3.5 animate-spin" />
          找到更多结果
        </button>
        <p
          v-else-if="!searching && searchRows.length > 0"
          class="px-3 pb-2 pt-1 text-center text-[10px] text-ink-soft/60"
        >
          — 翻完啦，就这些痕迹 —
        </p>
      </template>
    </div>
  </div>
</template>
