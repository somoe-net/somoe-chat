<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ArrowDown, ArrowUp, History, LoaderCircle, Quote } from '@lucide/vue'
import { chatConfig } from '../config/chat.config'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { isSystemEvent, matrix } from '../lib/matrix/client'
import { formatDay, startOfDay } from '../utils/format'
import { useAppSettings } from '../composables/useAppSettings'
import MessageBubble from './MessageBubble.vue'
import ActivePollsPanel from './ActivePollsPanel.vue'

const props = defineProps<{
  room: ChatRoom
  /** 多选模式：MessageBubble 切换为点击选中 */
  selectionMode?: boolean
  /** 多选模式下已选中的事件 id 集合 */
  selectedIds?: Set<string>
}>()

const emit = defineEmits<{
  (e: 'reply', ev: MatrixEvent, quote?: string): void
  (e: 'edit', ev: MatrixEvent): void
  (e: 'view', ev: MatrixEvent): void
  (e: 'thread', rootId: string): void
  (e: 'forward', ev: MatrixEvent): void
  (e: 'view-url', url: string, name: string): void
  (e: 'toggle-select', ev: MatrixEvent): void
  (e: 'mention', userId: string): void
  (e: 'member', userId: string): void
}>()

/** 聊天区背景纹理（data-chat-bg 属性，CSS 图案消费）；custom = 自定义背景图（内联 backgroundImage） */
const { chatBackground, customChatBg, compactMode, chatWidth } = useAppSettings()

/** 需要播放入场动画的消息 id（底部新到的消息；首次加载 / 翻页回溯 / 跳转替换不播） */
const enterAnimIds = ref(new Set<string>())

watch(
  () => props.room.timeline[props.room.timeline.length - 1]?.event_id,
  (id, oldId) => {
    if (!id || !oldId || id === oldId) return
    // 旧尾部必须在当前时间线里：被整体替换（切房 / 跳转重载）不播
    const idx = props.room.timeline.findIndex((e) => e.event_id === oldId)
    if (idx < 0) return
    for (let i = idx + 1; i < props.room.timeline.length; i++) {
      const ev = props.room.timeline[i]
      if (ev && !isSystemEvent(ev)) enterAnimIds.value.add(ev.event_id)
    }
    if (enterAnimIds.value.size > 120) {
      enterAnimIds.value = new Set([...enterAnimIds.value].slice(-120))
    }
  },
)

/** 时间线渲染项：日期分隔条 or 未读分隔线 or 消息 */
type Item =
  | { kind: 'day'; key: string; ts: number }
  | { kind: 'unread'; key: string }
  | { kind: 'msg'; key: string; ev: MatrixEvent; showHeader: boolean }

const GROUP_GAP_MS = 5 * 60000

const items = computed<Item[]>(() => {
  const list: Item[] = []
  // 被忽略用户的事件不渲染（服务器只过滤新同步，已加载的靠本地过滤）
  const ignored = matrix.ignoredUsers
  // 未读分隔线：锚点是上个已读事件（m.fully_read），锚点不在窗口内时视为早于窗口（放最前）
  const anchorId = props.room.unreadMarkerEventId
  const anchorIdx = anchorId
    ? props.room.timeline.findIndex((e) => e.event_id === anchorId)
    : -1
  let dividerPending = anchorId !== null
  let prevDay = -1
  let prevSender = ''
  let prevTs = 0
  for (let i = 0; i < props.room.timeline.length; i++) {
    const ev = props.room.timeline[i]
    if (ignored.has(ev.sender)) continue
    // 投票响应/结束事件不单独渲染（结果聚合进 PollCard）
    if (ev.type === 'm.poll.response' || ev.type === 'm.poll.end') continue
    if (dividerPending && (anchorIdx === -1 || i > anchorIdx)) {
      list.push({ kind: 'unread', key: 'unread-divider' })
      dividerPending = false
    }
    const day = startOfDay(ev.origin_server_ts)
    if (day !== prevDay) {
      list.push({ kind: 'day', key: `day-${ev.event_id}`, ts: ev.origin_server_ts })
      prevDay = day
      prevSender = ''
    }
    const system = isSystemEvent(ev)
    const showHeader =
      !system && (prevSender !== ev.sender || ev.origin_server_ts - prevTs > GROUP_GAP_MS)
    list.push({ kind: 'msg', key: ev.event_id, ev, showHeader })
    if (!system) {
      prevSender = ev.sender
      prevTs = ev.origin_server_ts
    }
  }
  return list
})

/** 正在输入的人（不含自己） */
const typingNames = computed(() =>
  props.room.typingUsers
    .filter((u) => u !== matrix.me.value)
    .map((u) => matrix.memberName(props.room, u)),
)


const el = ref<HTMLElement | null>(null)
const atBottom = ref(true)
const loadingHistory = ref(false)

function scrollToBottom(smooth = false): void {
  const node = el.value
  if (!node) return
  node.scrollTo({ top: node.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  atBottom.value = true
}

function onScroll(): void {
  const node = el.value
  if (!node) return
  const distance = node.scrollHeight - node.scrollTop - node.clientHeight
  atBottom.value = distance < 120
  refreshUnreadPill()
  // 滚动接近顶部：自动翻一页更早的历史（loadingHistory 内部去重，按钮方式仍保留）
  if (
    chatConfig.historyAutoLoad &&
    !props.room.historyExhausted &&
    node.scrollTop <= chatConfig.historyAutoLoadThreshold
  ) {
    void loadEarlier()
  }
}

/** 加载更早的历史并保持视口位置 */
async function loadEarlier(): Promise<void> {
  if (loadingHistory.value) return
  loadingHistory.value = true
  const node = el.value
  const prevHeight = node?.scrollHeight ?? 0
  try {
    const added = await matrix.loadHistory(props.room.roomId)
    await nextTick()
    if (node) {
      node.scrollTop += node.scrollHeight - prevHeight
      // 自动加载开启且用户仍停在顶部：接着翻下一页（added=0 时不再链式，防死循环）
      if (
        added > 0 &&
        chatConfig.historyAutoLoad &&
        !props.room.historyExhausted &&
        node.scrollTop <= chatConfig.historyAutoLoadThreshold
      ) {
        loadingHistory.value = false
        await loadEarlier()
      }
    }
  } finally {
    loadingHistory.value = false
  }
}

// 切房间：跳到底部
watch(
  () => props.room.roomId,
  async () => {
    atBottom.value = true
    // 未读分隔线尚未「找到」：底部按钮待命（无未读时 computed 兜底不显示）
    unreadVisited.value = false
    await nextTick()
    scrollToBottom()
    refreshUnreadPill()
    matrix.acknowledgeRoom(props.room.roomId)
  },
)

// 新消息：贴底（或自己发的）则自动滚动并清未读；离底时新消息立一条未读分隔线
watch(
  () => props.room.timeline[props.room.timeline.length - 1]?.event_id,
  async (id) => {
    if (!id) return
    const last = props.room.timeline[props.room.timeline.length - 1]
    const own = last?.sender === matrix.me.value
    if (!atBottom.value && !own && !props.room.unreadMarkerEventId) {
      const prev = props.room.timeline[props.room.timeline.length - 2]
      if (prev) props.room.unreadMarkerEventId = prev.event_id
    }
    if (atBottom.value || own) {
      await nextTick()
      scrollToBottom(true)
      if (atBottom.value) matrix.acknowledgeRoom(props.room.roomId)
    }
  },
)

// 跳转定位（搜索结果点击）：滚动到目标消息并高亮
watch(
  () => matrix.jumpRequest.value,
  async (req) => {
    if (!req) return
    await nextTick()
    const node = el.value?.querySelector<HTMLElement>(
      `[data-event-id="${CSS.escape(req.eventId)}"]`,
    )
    if (node) {
      node.scrollIntoView({ block: 'center' })
      node.classList.add('jump-flash')
      window.setTimeout(() => node.classList.remove('jump-flash'), 2600)
    }
    matrix.jumpRequest.value = null
  },
)

/** 跳转查看历史后：拉取最新一页替换时间线窗口并定位到最新一条 */
function backToLatest(): void {
  void matrix.backToLatest(props.room.roomId)
}

// ---------- 跳到未读（未读分隔线不在视口时底部悬浮按钮） ----------

/** 本次进入房间后是否已「找到」未读位置（分隔线进入过视口或点过按钮） */
const unreadVisited = ref(false)

function unreadDividerEl(): HTMLElement | null {
  return el.value?.querySelector<HTMLElement>('[data-unread-divider]') ?? null
}

/** 未读分隔线进入视口：视为已找到未读位置，按钮退场 */
function refreshUnreadPill(): void {
  if (unreadVisited.value) return
  const node = unreadDividerEl()
  const container = el.value
  if (!node || !container) return
  const c = container.getBoundingClientRect()
  const r = node.getBoundingClientRect()
  if (r.bottom >= c.top && r.top <= c.bottom) unreadVisited.value = true
}

const showJumpUnread = computed(
  () => props.room.unreadMarkerEventId !== null && !unreadVisited.value,
)

/** 跳到未读：分隔线在窗口内则平滑滚过去，否则用 /context 回溯到锚点 */
function jumpToUnread(): void {
  const marker = props.room.unreadMarkerEventId
  if (!marker) return
  const node = unreadDividerEl()
  if (node) {
    node.scrollIntoView({ block: 'center', behavior: 'smooth' })
  } else {
    void matrix.jumpToEvent(props.room.roomId, marker)
  }
  unreadVisited.value = true
}

// ---------- 划词引用：选中某条消息的文字后弹出「引用」按钮 ----------

/** 悬浮引用按钮（选区上方，fixed 定位；ev = 被选消息，selText = 划选的文本） */
const quotePopup = ref<{ x: number; y: number; ev: MatrixEvent; selText: string } | null>(null)
let selectionDebounce: ReturnType<typeof setTimeout> | null = null

function hideQuotePopup(): void {
  quotePopup.value = null
}

/** 选区变化（防抖 150ms）：起止都落在同一条消息内才显示按钮 */
function onSelectionChange(): void {
  if (selectionDebounce !== null) clearTimeout(selectionDebounce)
  selectionDebounce = setTimeout(() => {
    selectionDebounce = null
    if (props.selectionMode) {
      hideQuotePopup()
      return
    }
    const container = el.value
    const sel = document.getSelection()
    if (!container || !sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideQuotePopup()
      return
    }
    const range = sel.getRangeAt(0)
    const bubbleOf = (node: Node | null): HTMLElement | null => {
      const parent = node instanceof HTMLElement ? node : node?.parentElement ?? null
      const bubble = parent?.closest<HTMLElement>('[data-event-id]')
      return bubble && container.contains(bubble) ? bubble : null
    }
    const start = bubbleOf(sel.anchorNode)
    const end = bubbleOf(sel.focusNode)
    if (!start || start !== end) {
      hideQuotePopup()
      return
    }
    // data-event-id → dataset 键名为 camelCase（dataset.eventId），用 getAttribute 直取
    const eventId = start.getAttribute('data-event-id') ?? ''
    const ev = props.room.timeline.find((e) => e.event_id === eventId)
    if (!ev) {
      hideQuotePopup()
      return
    }
    const rect = range.getBoundingClientRect()
    // 划选文本压成一行、截 200 字符（作为引用片段进回复 fallback 行，太长反而难读）
    const norm = sel.toString().replace(/\s+/g, ' ').trim()
    if (!norm) {
      hideQuotePopup()
      return
    }
    quotePopup.value = {
      x: rect.left + rect.width / 2,
      y: Math.max(rect.top - 6, 30),
      ev,
      selText: norm.length > 200 ? `${norm.slice(0, 200)}…` : norm,
    }
  }, 150)
}

/** 点击引用按钮：带上划选片段转为回复该消息（片段进 fallback 行 + 引用块） */
function applyQuoteReply(): void {
  const popup = quotePopup.value
  if (!popup) return
  hideQuotePopup()
  document.getSelection()?.removeAllRanges()
  emit('reply', popup.ev, popup.selText)
}

/** 点到按钮以外任何地方收起引用按钮（capture 保证先于选区被清掉） */
function onDocMouseDown(e: MouseEvent): void {
  if (quotePopup.value === null) return
  const target = e.target
  if (target instanceof Element && target.closest('[data-quote-popup]')) return
  hideQuotePopup()
}

onMounted(() => {
  document.addEventListener('selectionchange', onSelectionChange)
  document.addEventListener('mousedown', onDocMouseDown, true)
})
onBeforeUnmount(() => {
  document.removeEventListener('selectionchange', onSelectionChange)
  document.removeEventListener('mousedown', onDocMouseDown, true)
  if (selectionDebounce !== null) clearTimeout(selectionDebounce)
  hideQuotePopup()
})

onMounted(async () => {
  await nextTick()
  scrollToBottom()
  matrix.acknowledgeRoom(props.room.roomId)
})
</script>

<template>
  <div
    class="relative flex min-h-0 flex-1 flex-col"
    :data-chat-bg="chatBackground"
    :style="
      chatBackground === 'custom' && customChatBg
        ? {
            // 底层自定义图 + 顶层纸色 35% 半透明遮罩（保气泡可读性；暗色自动跟随 --color-paper）
            backgroundImage: `linear-gradient(color-mix(in srgb, var(--color-paper) 35%, transparent), color-mix(in srgb, var(--color-paper) 35%, transparent)), url(${customChatBg})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
          }
        : undefined
    "
  >
    <div
      ref="el"
      class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 sm:px-5"
      @scroll="onScroll"
    >
      <!-- 历史分页 -->
      <div v-if="!room.historyExhausted" class="mb-2 flex justify-center">
        <button
          type="button"
          class="inline-flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card/80 px-4 py-1.5 font-hand text-xs text-ink shadow-tape transition-colors hover:bg-paper-dark disabled:opacity-60"
          :disabled="loadingHistory"
          @click="loadEarlier()"
        >
          <LoaderCircle v-if="loadingHistory" class="size-3.5 animate-spin" />
          {{ loadingHistory ? '翻旧手账中…' : '查看更早的消息' }}
        </button>
      </div>
      <p
        v-else-if="room.timeline.length > 0"
        class="mb-3 text-center font-hand text-[11px] text-ink-soft/60"
      >
        —— 已经是最早的消息啦 ——
      </p>

      <!-- 时间线（紧凑模式收紧间距；宽度跟随「聊天区宽度」设置，与底部输入区同宽） -->
      <div
        class="mx-auto flex w-full flex-col"
        :class="compactMode ? 'gap-0' : 'gap-1.5'"
        :style="{ maxWidth: `${chatWidth}px` }"
      >
        <template v-for="item in items" :key="item.key">
          <!-- 日期分隔：和纸胶带条 -->
          <div
            v-if="item.kind === 'day'"
            class="flex items-center gap-3"
            :class="compactMode ? 'my-1.5' : 'my-3'"
          >
            <span class="h-px flex-1 bg-line/70"></span>
            <span
              class="-rotate-2 rounded-full px-3 py-0.5 font-hand text-[11px] text-ink shadow-tape"
              style="background-color: color-mix(in srgb, var(--color-washi-yellow) 65%, transparent)"
            >
              {{ formatDay(item.ts) }}
            </span>
            <span class="h-px flex-1 bg-line/70"></span>
          </div>
          <!-- 未读分隔线 -->
          <div
            v-else-if="item.kind === 'unread'"
            data-unread-divider
            class="my-2.5 flex items-center gap-3"
          >
            <span class="h-px flex-1 bg-accent/60"></span>
            <span
              class="-rotate-1 rounded-full px-3 py-0.5 font-hand text-[11px] text-white shadow-sticker"
              style="background-color: var(--color-accent)"
            >
              新的消息
            </span>
            <span class="h-px flex-1 bg-accent/60"></span>
          </div>
          <MessageBubble
            v-else
            :room="room"
            :ev="item.ev"
            :show-header="item.showHeader"
            :enter-animate="enterAnimIds.has(item.ev.event_id)"
            :selection-mode="selectionMode"
            :selected="selectedIds?.has(item.ev.event_id)"
            :data-event-id="item.ev.event_id"
            @reply="emit('reply', $event)"
            @edit="emit('edit', $event)"
            @view="emit('view', $event)"
            @thread="emit('thread', $event)"
            @forward="emit('forward', $event)"
            @view-url="(u: string, n: string) => emit('view-url', u, n)"
            @toggle-select="emit('toggle-select', $event)"
            @mention="emit('mention', $event)"
            @member="emit('member', $event)"
          />
        </template>

        <!-- 正在输入 -->
        <div
          v-if="typingNames.length > 0"
          class="mt-1.5 flex items-center gap-2 px-1 font-hand text-xs text-ink-soft"
        >
          <span class="flex items-center gap-1">
            <span class="typing-dot size-1.5 rounded-full bg-accent"></span>
            <span class="typing-dot size-1.5 rounded-full bg-accent"></span>
            <span class="typing-dot size-1.5 rounded-full bg-accent"></span>
          </span>
          {{ typingNames.join('、') }} 正在输入…
        </div>
      </div>
    </div>

    <!-- 进行中投票固定面板（右上角浮层，不随消息滚动） -->
    <ActivePollsPanel :room="room" />

    <!-- 跳到最新 -->
    <transition name="fade-up">
      <button
        v-if="!atBottom"
        type="button"
        class="absolute bottom-4 right-4 z-10 grid size-10 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink shadow-card backdrop-blur transition-transform hover:scale-105 active:scale-95"
        aria-label="跳到最新消息"
        @click="scrollToBottom(true)"
      >
        <ArrowDown class="size-4" />
      </button>
    </transition>

    <!-- 跳到未读 -->
    <transition name="fade-up">
      <button
        v-if="showJumpUnread"
        type="button"
        class="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-accent/60 bg-paper-card/95 px-4 py-1.5 font-hand text-xs text-accent shadow-card backdrop-blur transition-transform hover:scale-105 active:scale-95"
        aria-label="跳到未读消息"
        @click="jumpToUnread()"
      >
        <ArrowUp class="size-3.5" />
        跳到未读
      </button>
    </transition>

    <!-- 跳转查看历史：回到最新 -->
    <transition name="fade-up">
      <button
        v-if="room.contextJumped"
        type="button"
        class="absolute top-3 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-accent/60 bg-paper-card/95 px-4 py-1.5 font-hand text-xs text-accent shadow-card backdrop-blur transition-transform hover:scale-105 active:scale-95"
        aria-label="回到最新消息"
        @click="backToLatest()"
      >
        <History class="size-3.5" />
        正在查看较早的消息 · 回到最新
      </button>
    </transition>

    <!-- 划词引用：选区上方悬浮「引用」按钮（Teleport 到 body——壳层 backdrop-filter 会给 fixed 建包含块导致定位偏移） -->
    <Teleport to="body">
      <transition name="fade-up">
        <button
          v-if="quotePopup"
          data-quote-popup
          type="button"
          class="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-1 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink shadow-card transition-transform hover:scale-105 active:scale-95"
          :style="{ left: `${quotePopup.x}px`, top: `${quotePopup.y}px` }"
          aria-label="引用这段内容回复"
          @mousedown.prevent
          @click="applyQuoteReply()"
        >
          <Quote class="size-3.5 text-accent" />
          引用
        </button>
      </transition>
    </Teleport>
  </div>
</template>
