<script setup lang="ts">
/**
 * 投票卡片（m.poll.start，MSC3381）：
 * 选项按钮投票（单选、可改票）、disclosed 模式显示票数进度条、
 * 发起人可结束投票；响应/结束事件走 /relations m.reference 拉取 + 本地增量合并。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { BarChart3, Check, LoaderCircle, SquareCheck, Timer } from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { isRecord, readString } from '../lib/matrix/types'
import { matrix, pollDeadlineOf } from '../lib/matrix/client'

interface PollAnswer {
  id: string
  text: string
}

const props = defineProps<{
  room: ChatRoom
  ev: MatrixEvent
}>()

// ---------- 投票内容解析 ----------

const question = computed(
  () =>
    readString(
      isRecord(props.ev.content['question'])
        ? props.ev.content['question']['org.matrix.msc1767.text']
        : undefined,
    ) ?? '投票',
)

const answers = computed<PollAnswer[]>(() => {
  const raw = props.ev.content['answers']
  if (!Array.isArray(raw)) return []
  const out: PollAnswer[] = []
  for (const item of raw) {
    if (!isRecord(item)) continue
    const id = readString(item['id'])
    if (!id) continue
    const text =
      readString(item['org.matrix.msc1767.text']) ?? readString(item['text']) ?? id
    out.push({ id, text })
  }
  return out
})

const disclosed = computed(() => props.ev.content['kind'] !== 'm.poll.undisclosed')

// ---------- 响应 / 结束事件聚合 ----------

const loading = ref(true)
const responses = ref<MatrixEvent[]>([])
const endedAt = ref<number | null>(null)

/** 本投票的 rel 指向（m.reference → poll start id） */
function relatesToMe(ev: MatrixEvent): boolean {
  const rel = isRecord(ev.content['m.relates_to']) ? ev.content['m.relates_to'] : null
  return isRecord(rel) && readString(rel['event_id']) === props.ev.event_id
}

async function loadRelations(): Promise<void> {
  loading.value = true
  try {
    const all = await matrix.fetchPollRelations(props.room.roomId, props.ev.event_id)
    mergeRelations(all)
  } catch {
    /* 网络失败：保留本地数据 */
  } finally {
    loading.value = false
  }
}

/** 合并响应 / 结束事件（按 event_id 去重；end 取最早） */
function mergeRelations(evs: MatrixEvent[]): void {
  const known = new Set(responses.value.map((e) => e.event_id))
  for (const e of evs) {
    if (e.type === 'm.poll.response' && relatesToMe(e) && !known.has(e.event_id)) {
      responses.value.push(e)
      known.add(e.event_id)
    }
    if (e.type === 'm.poll.end' && relatesToMe(e)) {
      endedAt.value =
        endedAt.value === null ? e.origin_server_ts : Math.min(endedAt.value, e.origin_server_ts)
    }
  }
}

/** 本地时间线 / pollEvents 增量：新到的 response / end（含自己本地回显） */
watch(
  () => [props.room.timeline.length, props.room.pollEvents.length],
  () => {
    mergeRelations(props.room.timeline)
    mergeRelations(props.room.pollEvents)
  },
)

onMounted(() => void loadRelations())

// ---------- 统计 ----------

/** 每人最新一票（sender → answerIds） */
const votesByUser = computed<Map<string, string[]>>(() => {
  const latest = new Map<string, MatrixEvent>()
  for (const e of responses.value) {
    const prev = latest.get(e.sender)
    if (!prev || e.origin_server_ts >= prev.origin_server_ts) latest.set(e.sender, e)
  }
  const out = new Map<string, string[]>()
  for (const [sender, e] of latest) {
    const resp = isRecord(e.content['m.poll.response']) ? e.content['m.poll.response'] : null
    const raw = resp ? resp['answers'] : isRecord(e.content['responses']) ? e.content['responses'] : null
    if (!Array.isArray(raw)) continue
    const ids = raw.filter((a): a is string => typeof a === 'string')
    if (ids.length > 0) out.set(sender, ids)
  }
  return out
})

/** 每选项票数 */
const counts = computed<Map<string, number>>(() => {
  const out = new Map<string, number>()
  for (const ids of votesByUser.value.values()) {
    for (const id of ids) out.set(id, (out.get(id) ?? 0) + 1)
  }
  return out
})

const totalVoters = computed(() => votesByUser.value.size)
const totalVotes = computed(() => {
  let n = 0
  for (const c of counts.value.values()) n += c
  return n
})

/** 我当前的选择 */
const myAnswers = computed<string[] | null>(() => {
  const me = matrix.me.value
  return me ? (votesByUser.value.get(me) ?? null) : null
})

/** 选项行渲染数据 */
interface AnswerRow extends PollAnswer {
  count: number
  percent: number
  mine: boolean
}

const rows = computed<AnswerRow[]>(() =>
  answers.value.map((a) => {
    const count = counts.value.get(a.id) ?? 0
    const mine = myAnswers.value?.includes(a.id) ?? false
    return {
      ...a,
      count,
      percent: totalVotes.value > 0 ? Math.round((count / totalVotes.value) * 100) : 0,
      mine,
    }
  }),
)

const ended = computed(
  () => endedAt.value !== null || (deadline.value !== null && now.value >= deadline.value),
)

// ---------- 定时结束（im.somoe.poll_deadline） ----------

/** 截止时间戳（ms；无则 null = 不限时） */
const deadline = computed(() => pollDeadlineOf(props.ev))

/** 每秒跳动的时钟（仅设置了截止时间才走表） */
const now = ref(Date.now())
let clock: number | undefined
onMounted(() => {
  if (deadline.value !== null) {
    clock = window.setInterval(() => {
      now.value = Date.now()
    }, 1000)
  }
})
onBeforeUnmount(() => {
  if (clock !== undefined) window.clearInterval(clock)
})

/** 倒计时文案（未结束且未到点时显示；null = 不显示） */
const countdownText = computed<string | null>(() => {
  if (ended.value || deadline.value === null) return null
  const ms = deadline.value - now.value
  if (ms <= 0) return null
  const totalSec = Math.floor(ms / 1000)
  const days = Math.floor(totalSec / 86400)
  const hours = Math.floor((totalSec % 86400) / 3600)
  const minutes = Math.floor((totalSec % 3600) / 60)
  const seconds = totalSec % 60
  const pad = (n: number): string => String(n).padStart(2, '0')
  if (days > 0) return `${days} 天 ${hours} 小时`
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`
  return `${minutes}:${pad(seconds)}`
})

// ---------- 交互 ----------

const voting = ref(false)

/** 点选项：单选（再点同一个 = 保持，点别的 = 改票） */
async function vote(answerId: string): Promise<void> {
  if (ended.value || voting.value || answers.value.length === 0) return
  if (myAnswers.value?.includes(answerId)) return
  voting.value = true
  try {
    await matrix.sendPollResponse(props.room.roomId, props.ev.event_id, [answerId])
  } catch {
    /* 失败静默：下次点击重试 */
  } finally {
    voting.value = false
  }
}

const ending = ref(false)

/** 结束投票（发起人） */
async function doEndPoll(): Promise<void> {
  if (ended.value || ending.value) return
  ending.value = true
  try {
    await matrix.endPoll(props.room.roomId, props.ev.event_id)
  } catch {
    /* 失败静默 */
  } finally {
    ending.value = false
  }
}

const isMine = computed(() => props.ev.sender === matrix.me.value)
</script>

<template>
  <div
    class="w-full max-w-sm rounded-2xl border border-line/60 bg-paper-card p-3 shadow-tape"
    role="group"
    aria-label="投票"
  >
    <!-- 标题行 -->
    <p class="mb-2 flex items-center gap-1.5 font-hand text-[11px] text-ink-soft">
      <BarChart3 class="size-3.5 text-washi-purple" />
      投票
      <span class="ml-auto tabular-nums">
        {{ ended ? '已结束' : '进行中' }} · {{ totalVoters }} 人参与
      </span>
    </p>

    <!-- 问题 -->
    <p class="mb-2.5 break-words text-sm font-medium text-ink">{{ question }}</p>

    <!-- 加载中 -->
    <p v-if="loading && responses.length === 0" class="flex items-center gap-1.5 py-2 font-hand text-xs text-ink-soft">
      <LoaderCircle class="size-3.5 animate-spin" />
      正在拉取投票结果…
    </p>

    <!-- 选项列表 -->
    <ul v-else class="flex flex-col gap-1.5">
      <li v-for="row in rows" :key="row.id">
        <button
          type="button"
          class="relative w-full overflow-hidden rounded-xl border px-2.5 py-1.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-70"
          :class="[
            row.mine
              ? 'border-accent/70 bg-accent/10'
              : 'border-line/60 hover:border-accent/50 hover:bg-paper-dark/60',
            (ended || voting) && !row.mine ? 'opacity-80' : '',
          ]"
          :disabled="ended || voting"
          :aria-pressed="row.mine"
          @click="vote(row.id)"
        >
          <!-- 票数进度条（disclosed 或已结束时展示） -->
          <span
            v-if="disclosed || ended"
            class="absolute inset-y-0 left-0 bg-washi-purple/25 transition-all"
            :style="{ width: `${row.percent}%` }"
            aria-hidden="true"
          />
          <span class="relative flex items-center gap-1.5">
            <Check
              v-if="row.mine"
              class="size-3.5 shrink-0 text-accent"
              aria-label="我的选择"
            />
            <SquareCheck v-else class="size-3.5 shrink-0 text-ink-soft/50" />
            <span class="min-w-0 flex-1 break-words text-xs text-ink">{{ row.text }}</span>
            <span
              v-if="disclosed || ended"
              class="shrink-0 text-[10px] tabular-nums text-ink-soft"
            >
              {{ row.count }} 票
              <span v-if="totalVotes > 0">· {{ row.percent }}%</span>
            </span>
          </span>
        </button>
      </li>
    </ul>

    <!-- undisclosed 提示 -->
    <p v-if="!disclosed && !ended" class="mt-2 font-hand text-[10px] text-ink-soft/80">
      盲投模式：投票期间不显示票数，结束后揭晓
    </p>

    <!-- 定时结束倒计时 -->
    <p
      v-if="countdownText"
      class="mt-1.5 flex items-center gap-1 font-hand text-[10px] text-ink-soft/80"
    >
      <Timer class="size-3 shrink-0" />
      到点自动结束 · 剩余 {{ countdownText }}
    </p>

    <!-- 发起人操作 -->
    <div v-if="isMine && !ended" class="mt-2.5 flex justify-end">
      <button
        type="button"
        class="flex items-center gap-1 rounded-full border border-line/70 px-2.5 py-1 font-hand text-[10px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-red-400 disabled:cursor-wait disabled:opacity-60"
        :disabled="ending"
        @click="doEndPoll()"
      >
        <LoaderCircle v-if="ending" class="size-3 animate-spin" />
        结束投票
      </button>
    </div>
  </div>
</template>
