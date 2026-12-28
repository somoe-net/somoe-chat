<script setup lang="ts">
/**
 * 聊天统计面板（数据手账）：基于本机已加载的时间线做房间级统计——
 * 消息总量 / 记录跨度 / 最热闹的一天 / 24 小时活跃分布 /
 * 发言排行榜 / 消息构成 / 常用表情回应，和纸手账风展示。
 * 纯本地计算（不请求服务器），翻页回溯加载得越多统计越准。
 */
import { computed } from 'vue'
import { BarChart3, PartyPopper, X } from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { isRecord, readString } from '../lib/matrix/types'
import { isSystemEvent, matrix } from '../lib/matrix/client'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{ room: ChatRoom; inline?: boolean }>()

const emit = defineEmits<{ (e: 'close'): void }>()

interface SpeakerRow {
  userId: string
  name: string
  count: number
  ratio: number
}

interface Stats {
  totalMsgs: number
  totalReacts: number
  firstTs: number
  lastTs: number
  hours: number[]
  busiestDay: { key: string; label: string; count: number } | null
  speakers: SpeakerRow[]
  kinds: { label: string; count: number }[]
  topEmojis: { key: string; count: number }[]
  nightCount: number
  /** 每天消息数（YYYY-MM-DD → 条数） */
  days: Map<string, number>
}

const KIND_LABELS: Record<string, string> = {
  'm.text': '文字',
  'm.image': '图片',
  'm.video': '视频',
  'm.audio': '语音',
  'm.file': '文件',
  'm.sticker': '贴纸',
  'm.poll.start': '投票',
  other: '其它',
}

function dayKeyOf(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function dayLabelOf(key: string): string {
  const [y, m, d] = key.split('-')
  if (!y || !m || !d) return key
  return `${Number(m)} 月 ${Number(d)} 日`
}

/** 是否编辑版本（m.replace 关系，内容已并入原消息，不重复计数） */
function isReplaceOf(ev: MatrixEvent): boolean {
  const rel = ev.content['m.relates_to']
  return isRecord(rel) && readString(rel['rel_type']) === 'm.replace'
}

const stats = computed<Stats>(() => {
  const hours = new Array<number>(24).fill(0)
  const speakers = new Map<string, number>()
  const kinds = new Map<string, number>()
  const emojis = new Map<string, number>()
  const days = new Map<string, number>()
  let totalMsgs = 0
  let totalReacts = 0
  let firstTs = 0
  let lastTs = 0
  for (const ev of props.room.timeline) {
    if (isSystemEvent(ev)) continue
    if (firstTs === 0) firstTs = ev.origin_server_ts
    lastTs = ev.origin_server_ts
    if (ev.type === 'm.reaction') {
      const rel = ev.content['m.relates_to']
      const key = isRecord(rel) ? readString(rel['key']) : undefined
      if (key) emojis.set(key, (emojis.get(key) ?? 0) + 1)
      totalReacts++
      continue
    }
    if (isReplaceOf(ev)) continue
    totalMsgs++
    speakers.set(ev.sender, (speakers.get(ev.sender) ?? 0) + 1)
    const h = new Date(ev.origin_server_ts).getHours()
    hours[h] = (hours[h] ?? 0) + 1
    const dk = dayKeyOf(ev.origin_server_ts)
    days.set(dk, (days.get(dk) ?? 0) + 1)
    const kind =
      ev.type === 'm.sticker'
        ? 'm.sticker'
        : ev.type === 'm.poll.start'
          ? 'm.poll.start'
          : ev.type === 'm.message'
            ? (readString(ev.content['msgtype']) ?? 'm.text')
            : 'other'
    kinds.set(kind, (kinds.get(kind) ?? 0) + 1)
  }
  // 最热闹的一天
  let busiestDay: Stats['busiestDay'] = null
  for (const [key, count] of days) {
    if (!busiestDay || count > busiestDay.count) {
      busiestDay = { key, label: dayLabelOf(key), count }
    }
  }
  // 发言排行（Top 8）
  const speakerRows: SpeakerRow[] = [...speakers.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([userId, count]) => ({
      userId,
      name: matrix.memberName(props.room, userId),
      count,
      ratio: totalMsgs > 0 ? count / totalMsgs : 0,
    }))
  // 消息构成（按量降序）
  const kindRows = [...kinds.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k, count]) => ({ label: KIND_LABELS[k] ?? k, count }))
  const topEmojis = [...emojis.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([key, count]) => ({ key, count }))
  return {
    totalMsgs,
    totalReacts,
    firstTs,
    lastTs,
    hours,
    busiestDay,
    speakers: speakerRows,
    kinds: kindRows,
    topEmojis,
    nightCount: hours.slice(0, 6).reduce((a, b) => a + b, 0),
    days,
  }
})

/** 记录跨度（天） */
const spanDays = computed(() => {
  if (stats.value.firstTs === 0) return 0
  return Math.max(1, Math.ceil((stats.value.lastTs - stats.value.firstTs) / 86400000))
})

const maxHour = computed(() => Math.max(1, ...stats.value.hours))
/** 活跃峰值时段（小时） */
const peakHour = computed(() => {
  let best = 0
  for (let h = 1; h < 24; h++) {
    if ((stats.value.hours[h] ?? 0) > (stats.value.hours[best] ?? 0)) best = h
  }
  return best
})

const memberCount = computed(() => props.room.joinedCount || props.room.members.size)

// ---------- 每日活跃热力图（近 12 周，周一开头） ----------

const HEAT_WEEKS = 12

interface HeatCell {
  ts: number
  count: number
  level: number
}

const HEAT_LEVEL_BG = ['bg-line/60', 'bg-accent/25', 'bg-accent/45', 'bg-accent/70', 'bg-accent']

const heatmap = computed<{ cells: HeatCell[][]; startTs: number; endTs: number }>(() => {
  const dayMap = stats.value.days
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const dow = (today.getDay() + 6) % 7 // 周一 = 0
  const start = new Date(today)
  start.setDate(today.getDate() - dow - (HEAT_WEEKS - 1) * 7)
  const cells: HeatCell[][] = []
  let max = 0
  let startTs = start.getTime()
  for (let w = 0; w < HEAT_WEEKS; w++) {
    const col: HeatCell[] = []
    for (let d = 0; d < 7; d++) {
      const date = new Date(start)
      date.setDate(start.getDate() + w * 7 + d)
      const ts = date.getTime()
      if (ts > today.getTime()) {
        col.push({ ts, count: -1, level: -1 }) // 未来日期留白
        continue
      }
      const count = dayMap.get(dayKeyOf(ts)) ?? 0
      if (count > max) max = count
      col.push({ ts, count, level: 0 })
    }
    cells.push(col)
  }
  for (const col of cells) {
    for (const cell of col) {
      if (cell.count < 0) continue
      cell.level =
        cell.count === 0
          ? 0
          : max <= 1
            ? 4
            : Math.min(4, Math.max(1, Math.ceil((cell.count / max) * 4)))
    }
  }
  return { cells, startTs, endTs: today.getTime() }
})

const heatStartLabel = computed(() => {
  const d = new Date(heatmap.value.startTs)
  return `${d.getMonth() + 1}月${d.getDate()}日`
})
const heatEndLabel = computed(() => {
  const d = new Date(heatmap.value.endTs)
  return `${d.getMonth() + 1}月${d.getDate()}日`
})

/** 热力图格子悬浮文案：x月x日 · n 条 / 无消息 */
function heatCellTitle(cell: HeatCell): string {
  if (cell.count < 0) return ''
  const d = new Date(cell.ts)
  return `${d.getMonth() + 1}月${d.getDate()}日 · ${cell.count > 0 ? `${cell.count} 条` : '无消息'}`
}

/** MM-dd 短日期 */
function shortDate(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const overview = computed(() => [
  { label: '消息', value: String(stats.value.totalMsgs), bg: 'bg-washi-blue/40' },
  { label: '成员', value: String(memberCount.value), bg: 'bg-washi-green/40' },
  { label: '跨度', value: `${spanDays.value} 天`, bg: 'bg-washi-yellow/40' },
  { label: '回应', value: String(stats.value.totalReacts), bg: 'bg-washi-pink/40' },
])
</script>

<template>
  <div
    :class="inline ? 'flex h-full min-h-0 w-full flex-col' : 'fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]'"
    :role="inline ? undefined : 'dialog'"
    aria-label="聊天统计"
    @click.self="!inline && emit('close')"
  >
    <div
      :class="inline
        ? 'flex h-full w-full flex-col overflow-hidden p-4'
        : 'rise-in relative flex max-h-[80vh] w-full max-w-lg flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page'"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-green/40 text-ink">
          <BarChart3 class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">数据手账</p>
        <button
          v-if="!inline"
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 统计主体 -->
      <div class="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        <!-- 概览四宫格 -->
        <div class="grid grid-cols-4 gap-2">
          <div
            v-for="cell in overview"
            :key="cell.label"
            class="rounded-2xl border border-line/50 p-2 text-center"
            :class="cell.bg"
          >
            <p class="font-hand text-base leading-tight text-ink">{{ cell.value }}</p>
            <p class="text-[10px] text-ink-soft">{{ cell.label }}</p>
          </div>
        </div>

        <!-- 最热闹的一天 -->
        <div
          v-if="stats.busiestDay"
          class="flex items-center gap-2.5 rounded-2xl border border-line/50 bg-washi-yellow/20 px-3 py-2.5"
        >
          <PartyPopper class="size-5 shrink-0 text-ink" />
          <p class="min-w-0 flex-1 font-hand text-xs leading-relaxed text-ink">
            最热闹的一天是
            <span class="text-accent">{{ stats.busiestDay.label }}</span>
            ，那天大家聊了 <span class="text-accent">{{ stats.busiestDay.count }}</span> 条消息
          </p>
        </div>

        <!-- 24 小时活跃分布 -->
        <section>
          <h3 class="mb-1.5 font-hand text-xs text-ink-soft">24 小时活跃分布</h3>
          <div class="rounded-2xl border border-line/50 bg-paper/50 px-3 pb-2 pt-3">
            <div class="flex h-16 items-end gap-[3px]">
              <div
                v-for="(n, h) in stats.hours"
                :key="h"
                class="group/h flex-1 rounded-t-[3px] transition-colors"
                :class="n > 0 ? 'bg-accent/45 hover:bg-accent' : 'bg-line/60'"
                :style="{ height: `${Math.max(4, (n / maxHour) * 100)}%` }"
                :title="`${String(h).padStart(2, '0')}:00 · ${n} 条`"
              ></div>
            </div>
            <div class="mt-1 flex justify-between text-[9px] text-ink-soft">
              <span>0点</span>
              <span>6点</span>
              <span>12点</span>
              <span>18点</span>
              <span>23点</span>
            </div>
            <p class="mt-1 font-hand text-[11px] text-ink-soft">
              高峰在 {{ String(peakHour).padStart(2, '0') }} 点前后
              <template v-if="stats.nightCount > 0">
                · 凌晨 0-6 点还聊了 {{ stats.nightCount }} 条，夜猫子警告
              </template>
            </p>
          </div>
        </section>

        <!-- 每日活跃热力图（近 12 周） -->
        <section>
          <h3 class="mb-1.5 font-hand text-xs text-ink-soft">每日活跃热力图 · 近 12 周</h3>
          <div class="rounded-2xl border border-line/50 bg-paper/50 px-3 py-3">
            <div class="overflow-x-auto pb-0.5">
              <div class="flex w-max gap-[3px]">
                <div v-for="(col, w) in heatmap.cells" :key="w" class="flex flex-col gap-[3px]">
                  <div
                    v-for="(cell, d) in col"
                    :key="d"
                    class="size-2.5 shrink-0 rounded-[3px] transition-colors"
                    :class="cell.level < 0 ? 'bg-transparent' : [HEAT_LEVEL_BG[cell.level]]"
                    :title="heatCellTitle(cell)"
                  ></div>
                </div>
              </div>
            </div>
            <div class="mt-2 flex items-center justify-between text-[9px] text-ink-soft">
              <span>{{ heatStartLabel }} ~ {{ heatEndLabel }}</span>
              <span class="flex items-center gap-1">
                少
                <i
                  v-for="lv in 5"
                  :key="lv"
                  class="inline-block size-2 rounded-[2px]"
                  :class="HEAT_LEVEL_BG[lv - 1]"
                ></i>
                多
              </span>
            </div>
          </div>
        </section>

        <!-- 发言排行榜 -->
        <section v-if="stats.speakers.length > 0">
          <h3 class="mb-1.5 font-hand text-xs text-ink-soft">发言排行榜</h3>
          <ul class="space-y-1.5">
            <li
              v-for="(s, i) in stats.speakers"
              :key="s.userId"
              class="flex items-center gap-2 rounded-2xl border border-line/50 bg-paper/50 px-2.5 py-1.5"
            >
              <span
                class="grid size-5 shrink-0 place-items-center rounded-full font-hand text-[10px] text-ink"
                :class="i === 0 ? 'bg-washi-yellow' : i === 1 ? 'bg-washi-blue/70' : i === 2 ? 'bg-washi-pink/70' : 'bg-paper-dark'"
              >
                {{ i + 1 }}
              </span>
              <UserAvatar :name="s.name" :seed="s.userId" :size="26" />
              <span class="w-16 shrink-0 truncate text-[11px] text-ink">{{ s.name }}</span>
              <span class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-paper-dark">
                <span
                  class="block h-full rounded-full"
                  :class="i === 0 ? 'bg-accent' : 'bg-accent/50'"
                  :style="{ width: `${Math.max(6, s.ratio * 100)}%` }"
                ></span>
              </span>
              <span class="shrink-0 font-hand text-[11px] text-ink-soft">{{ s.count }} 条</span>
            </li>
          </ul>
        </section>

        <!-- 消息构成 -->
        <section v-if="stats.kinds.length > 0">
          <h3 class="mb-1.5 font-hand text-xs text-ink-soft">消息构成</h3>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="k in stats.kinds"
              :key="k.label"
              class="rounded-full border border-line/60 bg-paper/60 px-2.5 py-0.5 text-[11px] text-ink"
            >
              {{ k.label }} <span class="font-hand text-ink-soft">{{ k.count }}</span>
            </span>
          </div>
        </section>

        <!-- 常用表情回应 -->
        <section v-if="stats.topEmojis.length > 0">
          <h3 class="mb-1.5 font-hand text-xs text-ink-soft">常用表情回应</h3>
          <div class="flex flex-wrap gap-1.5">
            <span
              v-for="e in stats.topEmojis"
              :key="e.key"
              class="flex items-center gap-1 rounded-2xl border border-line/60 bg-paper/60 px-2 py-1"
            >
              <span class="text-sm">{{ e.key.length > 8 ? e.key.slice(0, 8) + '…' : e.key }}</span>
              <span class="font-hand text-[10px] text-ink-soft">×{{ e.count }}</span>
            </span>
          </div>
        </section>

        <p class="pb-1 text-center font-hand text-[10px] text-ink-soft">
          基于本机已加载的记录统计（{{ stats.firstTs ? shortDate(stats.firstTs) : '-' }} ~
          {{ stats.lastTs ? shortDate(stats.lastTs) : '-' }}），往上翻页加载得越多越准
        </p>
      </div>
    </div>
  </div>
</template>
