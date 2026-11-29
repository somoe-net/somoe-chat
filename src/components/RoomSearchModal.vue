<script setup lang="ts">
/**
 * 消息搜索：传 room = 房间内搜索；不传 room = 跨全部已加入房间全局搜索
 * （Tuwunel 服务端搜索，服务端索引只覆盖其部署后写入的消息，历史消息可能搜不到），
 * 点击结果跳转定位到原消息（全局模式会先切到对应房间）。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { LoaderCircle, Search, X } from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { matrix, messageBodyOf } from '../lib/matrix/client'
import { stripReplyFallback } from '../utils/format'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{
  room?: ChatRoom | null
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'jump', eventId: string, roomId?: string): void
}>()

/** 全局模式：不限定房间，跨全部已加入房间搜 */
const globalMode = computed(() => !props.room)

const term = ref('')
const searching = ref(false)
const loadingMore = ref(false)
const error = ref('')
const searched = ref(false)
const results = ref<MatrixEvent[]>([])
const total = ref(0)
const nextBatch = ref<string | null>(null)

/** 输入防抖 400ms 后自动搜索 */
let debounceTimer: ReturnType<typeof setTimeout> | null = null

function clearDebounce(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
}

/** yyyy-MM-dd HH:mm 完整时间（搜索结果可能很久远） */
function formatTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 搜索（batch 非空 = 翻页追加） */
async function doSearch(batch?: string): Promise<void> {
  const q = term.value.trim()
  if (!q || (batch ? loadingMore.value : searching.value)) return
  if (batch) {
    loadingMore.value = true
  } else {
    searching.value = true
    results.value = []
    total.value = 0
  }
  error.value = ''
  try {
    const { hits, nextBatch: nb, total: t } = await matrix.searchMessages(
      q,
      batch,
      20,
      props.room?.roomId,
    )
    // 翻页去重
    if (batch) {
      const seen = new Set(results.value.map((e) => e.event_id))
      for (const h of hits) {
        if (!seen.has(h.event.event_id)) results.value.push(h.event)
      }
    } else {
      results.value = hits.map((h) => h.event)
    }
    total.value = t
    nextBatch.value = nb
    searched.value = true
  } catch {
    error.value = '搜索失败了，稍后再试试'
  } finally {
    searching.value = false
    loadingMore.value = false
  }
}

watch(term, () => {
  clearDebounce()
  const q = term.value.trim()
  if (!q) {
    // 清空关键词 = 回到初始态
    results.value = []
    total.value = 0
    nextBatch.value = null
    searched.value = false
    error.value = ''
    return
  }
  debounceTimer = setTimeout(() => void doSearch(), 400)
})

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

// ---------- 全局模式：结果分散在不同房间，按 event 的 room_id 找房间 ----------

/** 结果所属房间（全局搜索已过滤为已加入房间，正常都能找到；找不到返回 null） */
function roomOfEv(ev: MatrixEvent): ChatRoom | null {
  if (props.room) return props.room
  return ev.room_id ? matrix.rooms.get(ev.room_id) ?? null : null
}

/** 结果发送者显示名（房间缺失时回退原始 user id） */
function memberNameOf(ev: MatrixEvent): string {
  const r = roomOfEv(ev)
  return r ? matrix.memberName(r, ev.sender) : ev.sender
}

/** 结果发送者头像 mxc（取不到返回 undefined） */
function avatarMxcOf(ev: MatrixEvent): string | undefined {
  const r = roomOfEv(ev)
  return r ? r.members.get(ev.sender)?.avatarMxc : undefined
}

/** 结果所属房间名（全局模式结果行上显示房间徽标） */
function roomNameOf(ev: MatrixEvent): string {
  const r = roomOfEv(ev)
  return r ? matrix.roomDisplayName(r) : ev.room_id ?? ''
}

// ---------- 关键词高亮：结果正文里 <mark> 匹配片段 ----------

/** 高亮片段：hit 段用样式强调，其余原样 */
interface HighlightPart {
  text: string
  hit: boolean
}

/** 把正文按关键词切片（大小写不敏感全局匹配；关键词为空原样返回） */
function highlightParts(text: string, query: string): HighlightPart[] {
  const q = query.trim()
  if (!q) return [{ text, hit: false }]
  const parts: HighlightPart[] = []
  const lower = text.toLowerCase()
  const needle = q.toLowerCase()
  let idx = 0
  while (idx <= lower.length) {
    const found = lower.indexOf(needle, idx)
    if (found === -1) {
      parts.push({ text: text.slice(idx), hit: false })
      break
    }
    if (found > idx) parts.push({ text: text.slice(idx, found), hit: false })
    parts.push({ text: text.slice(found, found + q.length), hit: true })
    idx = found + q.length
  }
  return parts
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  clearDebounce()
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="房间内搜索"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[72vh] w-full max-w-md flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-green/40 text-ink">
          <Search class="size-4" />
        </span>
        <p class="min-w-0 flex-1 truncate font-hand text-base text-ink">
          {{ props.room ? `在「${matrix.roomDisplayName(props.room)}」里找` : '在全部房间找' }}
        </p>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 搜索框 -->
      <form
        class="mb-2.5 flex items-center gap-2 rounded-2xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 transition-colors focus-within:border-accent/60"
        @submit.prevent="() => doSearch()"
      >
        <Search class="size-4 shrink-0 text-ink-soft" />
        <input
          v-model="term"
          type="search"
          name="room-search-term"
          autocomplete="off"
          :placeholder="globalMode ? '搜所有房间里的消息…' : '搜这个房间里的消息…'"
          class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
        />
        <LoaderCircle v-if="searching" class="size-4 shrink-0 animate-spin text-accent" />
      </form>

      <p v-if="error" class="mb-1.5 px-1 font-hand text-[11px] text-red-400">{{ error }}</p>
      <p v-else-if="searched && total > results.length" class="mb-1.5 px-1 font-hand text-[11px] text-ink-soft">
        共 {{ total }} 条命中，先看最近的 {{ results.length }} 条
      </p>

      <!-- 结果列表 -->
      <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        <li v-for="ev in results" :key="ev.event_id">
          <button
            type="button"
            class="flex w-full items-start gap-2.5 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-paper-dark/60"
            @click="emit('jump', ev.event_id, ev.room_id)"
          >
            <UserAvatar
              :name="memberNameOf(ev)"
              :seed="ev.sender"
              :mxc="avatarMxcOf(ev)"
              :size="30"
            />
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline gap-1.5">
                <span class="truncate text-xs font-medium text-ink">
                  {{ memberNameOf(ev) }}
                </span>
                <span
                  v-if="globalMode"
                  class="max-w-[8rem] truncate rounded-full bg-washi-green/40 px-1.5 py-px text-[10px] text-ink/80"
                  :title="roomNameOf(ev)"
                >
                  {{ roomNameOf(ev) }}
                </span>
                <span class="ml-auto shrink-0 text-[10px] tabular-nums text-ink-soft">
                  {{ formatTime(ev.origin_server_ts) }}
                </span>
              </span>
              <span class="mt-0.5 line-clamp-2 block break-words text-xs text-ink/80">
                <template v-for="(part, i) in highlightParts(stripReplyFallback(messageBodyOf(ev)), term)" :key="i">
                  <mark v-if="part.hit" class="rounded-[4px] bg-washi-yellow/70 px-0.5 text-ink">{{ part.text }}</mark>
                  <template v-else>{{ part.text }}</template>
                </template>
              </span>
            </span>
          </button>
        </li>

        <!-- 翻页 -->
        <li v-if="nextBatch" class="flex justify-center pt-1.5">
          <button
            type="button"
            class="flex items-center gap-1.5 rounded-full border border-line/70 px-3.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
            :disabled="loadingMore"
            @click="doSearch(nextBatch ?? undefined)"
          >
            <LoaderCircle v-if="loadingMore" class="size-3 animate-spin" />
            再找找
          </button>
        </li>

        <!-- 空态 -->
        <li
          v-if="!searching && results.length === 0"
          class="px-2 py-6 text-center font-hand text-xs leading-relaxed text-ink-soft/80"
        >
          <template v-if="!searched">{{ globalMode ? '输入关键词，翻遍所有房间的消息' : '输入关键词，找找这个房间里的旧消息' }}</template>
          <template v-else-if="error">{{ error }}</template>
          <template v-else>没找到「{{ term.trim() }}」相关的内容</template>
        </li>
        <li v-else-if="searching && results.length === 0" class="px-2 py-6 text-center font-hand text-xs text-ink-soft/80">
          正在翻箱倒柜…
        </li>
      </ul>

      <p class="mt-2 border-t border-line/40 pt-2 text-center font-hand text-[10px] text-ink-soft/70">
        服务端搜索只覆盖近期收录的消息，太旧的内容可能搜不到
      </p>
    </div>
  </div>
</template>
