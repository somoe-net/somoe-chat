<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { AtSign, LoaderCircle, MessagesSquare, Send, X } from '@lucide/vue'
import type { ChatRoom, MatrixEvent, MentionDraft } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'
import { useMentions } from '../composables/useMentions'
import { useSlashCommands } from '../composables/useSlashCommands'
import { useColonEmoji } from '../composables/useColonEmoji'
import { formatClock } from '../utils/format'
import MessageBubble from './MessageBubble.vue'
import UserAvatar from './UserAvatar.vue'

/**
 * 话题串侧板：根消息 + 串内消息 + 迷你输入区
 * 打开时由父级触发 matrix.loadThread 拉取历史，之后靠 sync 增量更新
 */
const props = defineProps<{
  room: ChatRoom
  rootId: string
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'view', ev: MatrixEvent): void
  (e: 'view-url', url: string, name: string): void
}>()

const rootEvent = computed<MatrixEvent | null>(() => {
  const room = props.room
  return (
    room.timeline.find((e) => e.event_id === props.rootId) ??
    room.orphanEvents.get(props.rootId) ??
    null
  )
})

// 根消息不在本地时兜底拉取
watch(
  () => [props.room.roomId, props.rootId] as const,
  async () => {
    if (!rootEvent.value) await matrix.fetchEventInto(props.room.roomId, props.rootId)
  },
  { immediate: true },
)

const threadInfo = computed(() => props.room.threads.get(props.rootId) ?? null)
const messages = computed<MatrixEvent[]>(() => {
  const list = props.room.threadMessages.get(props.rootId)
  return list ? [...list] : []
})

// 是否正在等 loadThread 的历史（缓存尚未建立）
const loadingHistory = computed(() => !props.room.threadMessages.has(props.rootId))

const listEl = ref<HTMLElement | null>(null)

async function scrollBottom(): Promise<void> {
  await nextTick()
  const node = listEl.value
  if (node) node.scrollTo({ top: node.scrollHeight })
}

watch(
  () => [props.rootId, messages.value[messages.value.length - 1]?.event_id] as const,
  () => void scrollBottom(),
  { immediate: true },
)

// ---------- 迷你输入区 ----------

const draft = ref('')
const sending = ref(false)
const threadInput = ref<HTMLTextAreaElement | null>(null)

// ---------- @ 提及（与主输入区共用逻辑） ----------

const {
  open: mentionOpen,
  index: mentionIndex,
  candidates: mentionCandidates,
  total: mentionTotal,
  detect: detectMention,
  pick: pickMention,
  onKey: onMentionKey,
  buildDraft: buildMentionDraft,
  consumeDraft: consumeMentionDraft,
} = useMentions(computed(() => props.room), draft)

// ---------- 斜杠命令（与主输入区共用逻辑） ----------

const {
  open: slashOpen,
  index: slashIndex,
  candidates: slashCandidates,
  pick: pickSlash,
  onKey: onSlashKey,
  apply: applySlash,
} = useSlashCommands(draft, computed(() => true))

// ---------- 冒号快捷表情（与主输入区共用逻辑） ----------

const {
  open: colonOpen,
  index: colonIndex,
  candidates: colonCandidates,
  detect: detectColon,
  pick: pickColon,
  hover: hoverColon,
  onKey: onColonKey,
} = useColonEmoji(draft)

/** 输入变化：同时检测 @ 提及与 :name 表情 */
function onThreadInput(): void {
  detectMention(threadInput.value)
  detectColon(threadInput.value)
}

function hoverMention(i: number): void {
  mentionIndex.value = i
}

/** 浮层滚动容器：键盘导航时让高亮项滚进可视区 */
const mentionListEl = ref<HTMLElement | null>(null)
watch(mentionIndex, () => {
  void nextTick(() => {
    mentionListEl.value
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  })
})

async function send(): Promise<void> {
  const body = draft.value.trim()
  if (!body || sending.value) return
  const mention: MentionDraft | null = buildMentionDraft()
  // 斜杠命令：/me → 话题串内的动作消息，表情命令 → 追加表情
  let emote = false
  let effectiveBody = body
  const applied = applySlash(body)
  if (applied) {
    effectiveBody = applied.body
    emote = applied.kind === 'emote'
  }
  sending.value = true
  try {
    await matrix.sendThreadReply(props.room.roomId, props.rootId, effectiveBody, mention ?? undefined, emote)
    draft.value = ''
    consumeMentionDraft()
  } catch {
    /* 发送失败：保留草稿 */
  } finally {
    sending.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (onSlashKey(e, threadInput.value)) return
  if (onMentionKey(e, threadInput.value)) return
  if (onColonKey(e, threadInput.value)) return
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault()
    void send()
  }
}

function onEsc(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}
</script>

<template>
  <aside
    class="absolute inset-y-0 right-0 z-20 flex w-full flex-col border-l border-line/60 bg-paper-card/95 shadow-page backdrop-blur sm:w-[26rem]"
    @keydown="onEsc"
  >
    <!-- 头 -->
    <header class="flex min-h-[3.5rem] shrink-0 items-center gap-2.5 border-b border-line/60 px-3 py-2">
      <span
        class="grid size-8 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-washi-blue to-washi-purple text-white shadow-sticker"
      >
        <MessagesSquare class="size-4" />
      </span>
      <div class="min-w-0 flex-1">
        <p class="font-hand text-sm text-ink">话题串</p>
        <p class="truncate text-[11px] text-ink-soft">
          {{ threadInfo ? `${threadInfo.replyCount} 条回复` : '还没有回复' }}
        </p>
      </div>
      <button
        type="button"
        class="grid size-9 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
        aria-label="关闭话题串"
        title="关闭话题串"
        @click="emit('close')"
      >
        <X class="size-4" />
      </button>
    </header>

    <!-- 消息列表 -->
    <div ref="listEl" class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-3">
      <p
        v-if="loadingHistory"
        class="flex items-center justify-center gap-1.5 py-4 font-hand text-xs text-ink-soft/70"
      >
        <LoaderCircle class="size-3.5 animate-spin" />
        正在翻找话题串…
      </p>

      <!-- 根消息 -->
      <div v-if="rootEvent" class="mb-3 rounded-2xl border border-line/50 bg-paper/60 p-2.5">
        <p class="mb-1.5 flex items-center gap-1.5 font-hand text-[11px] text-ink-soft/70">
          <UserAvatar
            :name="matrix.memberName(room, rootEvent.sender)"
            :seed="rootEvent.sender"
            :mxc="room.members.get(rootEvent.sender)?.avatarMxc"
            :size="18"
          />
          {{ matrix.memberName(room, rootEvent.sender) }} · {{ formatClock(rootEvent.origin_server_ts) }}
        </p>
        <MessageBubble
          :room="room"
          :ev="rootEvent"
          :show-header="false"
          plain
          @view="emit('view', $event)"
          @view-url="(u: string, n: string) => emit('view-url', u, n)"
        />
      </div>
      <p v-else class="mb-3 text-center font-hand text-[11px] text-ink-soft/60">
        （根消息不在本地缓存里）
      </p>

      <!-- 串内消息 -->
      <div class="flex flex-col gap-1">
        <MessageBubble
          v-for="ev in messages"
          :key="ev.event_id"
          :room="room"
          :ev="ev"
          :show-header="false"
          plain
          @view="emit('view', $event)"
          @view-url="(u: string, n: string) => emit('view-url', u, n)"
        />
      </div>

      <p
        v-if="!loadingHistory && messages.length === 0"
        class="py-4 text-center font-hand text-xs text-ink-soft/70"
      >
        在下面说第一句话，开始这个话题吧
      </p>
    </div>

    <!-- 迷你输入区 -->
    <div class="shrink-0 border-t border-line/60 p-2.5">
      <div class="relative">
        <!-- 斜杠命令浮层 -->
        <div
          v-if="slashOpen && slashCandidates.length > 0"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-48 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in slashCandidates"
            :key="c.cmd"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === slashIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            @mousedown.prevent
            @click="pickSlash(c, threadInput)"
          >
            <span
              class="shrink-0 rounded-lg bg-washi-blue/30 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink"
            >
              {{ c.cmd }}
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs text-ink">{{ c.desc }}</span>
              <span class="block truncate text-[10px] text-ink-soft">{{ c.usage }}</span>
            </span>
          </button>
        </div>
        <!-- @ 提及浮层 -->
        <div
          v-if="mentionOpen && mentionCandidates.length > 0"
          ref="mentionListEl"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-48 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in mentionCandidates"
            :key="c.kind === 'room' ? 'room' : c.userId"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === mentionIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            :data-active="i === mentionIndex"
            @mouseenter="hoverMention(i)"
            @mousedown.prevent
            @click="pickMention(c, threadInput)"
          >
            <span
              v-if="c.kind === 'room'"
              class="grid size-6 shrink-0 place-items-center rounded-full bg-washi-yellow/40 text-ink"
            >
              <AtSign class="size-3" />
            </span>
            <UserAvatar
              v-else
              :name="c.name"
              :seed="c.userId"
              :mxc="room.members.get(c.userId)?.avatarMxc"
              :size="24"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium text-ink">{{
                c.kind === 'room' ? '@room' : c.name
              }}</span>
              <span v-if="c.kind === 'user'" class="block truncate text-[10px] text-ink-soft">{{
                c.userId
              }}</span>
              <span v-else class="block text-[10px] text-ink-soft">提醒房间里的所有人</span>
            </span>
          </button>
          <p
            v-if="mentionTotal > mentionCandidates.length"
            class="border-t border-line/60 px-2.5 pb-0.5 pt-1.5 text-[11px] text-ink-soft"
          >
            已显示前 {{ mentionCandidates.length }} 项（共 {{ mentionTotal }} 项匹配），
            继续输入可精确过滤
          </p>
        </div>
        <!-- 冒号快捷表情浮层 -->
        <div
          v-if="colonOpen && colonCandidates.length > 0"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-48 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in colonCandidates"
            :key="c.name"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === colonIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            :data-active="i === colonIndex"
            @mouseenter="hoverColon(i)"
            @mousedown.prevent
            @click="pickColon(threadInput)"
          >
            <span class="w-6 shrink-0 text-center text-xl leading-none">{{ c.emoji }}</span>
            <span class="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">:{{ c.name }}:</span>
          </button>
        </div>
        <div
          class="flex items-end gap-2 rounded-2xl border border-line/60 bg-paper/80 px-3 py-2 transition-colors focus-within:border-accent/60"
        >
          <textarea
            ref="threadInput"
            v-model="draft"
            rows="1"
            placeholder="回复这个话题…"
            class="max-h-24 w-full resize-none bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
            @input="onThreadInput"
            @keydown="onKeydown"
          ></textarea>
          <button
            type="button"
            class="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-accent to-washi-pink text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
            aria-label="发送"
            title="发送（Enter）"
            :disabled="!draft.trim() || sending"
            @click="send()"
          >
            <LoaderCircle v-if="sending" class="size-4 animate-spin" />
            <Send v-else class="size-4" />
          </button>
        </div>
      </div>
    </div>
  </aside>
</template>
