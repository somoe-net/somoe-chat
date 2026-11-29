<script setup lang="ts">
/**
 * 进行中投票固定面板（聊天区右上角浮层）：
 * 时间线里未结束的 m.poll.start 以 PollCard 形式钉在右上角，
 * 消息再多也不会被顶走；支持收起/展开、点击「定位」跳回消息流原位。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { BarChart3, ChevronDown, LocateFixed } from '@lucide/vue'
import type { ChatRoom, MatrixEvent } from '../lib/matrix/types'
import { isPollEnded, matrix } from '../lib/matrix/client'
import PollCard from './PollCard.vue'

const props = defineProps<{
  room: ChatRoom
}>()

/** 慢速时钟：让截止时间到点后本面板也能自行移除投票卡（PollCard 内部另有秒级倒计时） */
const now = ref(Date.now())
let ticker: number | undefined
onMounted(() => {
  ticker = window.setInterval(() => {
    now.value = Date.now()
  }, 5000)
})
onBeforeUnmount(() => {
  if (ticker !== undefined) window.clearInterval(ticker)
})

/** 进行中的投票（未结束、未撤回、发送未失败） */
const activePolls = computed<MatrixEvent[]>(() =>
  props.room.timeline.filter(
    (ev) =>
      ev.type === 'm.poll.start' &&
      !props.room.redactedIds.has(ev.event_id) &&
      ev.unsigned?.failed !== true &&
      !isPollEnded(props.room, ev, now.value),
  ),
)

const collapsed = ref(false)

/** 新投票出现时自动展开 */
watch(
  () => activePolls.value.map((e) => e.event_id).join('\n'),
  (ids, old) => {
    if (old === undefined || ids === old) return
    const known = new Set(old.split('\n'))
    if (ids.split('\n').some((id) => id !== '' && !known.has(id))) collapsed.value = false
  },
)

function locate(ev: MatrixEvent): void {
  void matrix.jumpToEvent(props.room.roomId, ev.event_id)
}
</script>

<template>
  <transition name="fade-up">
    <div
      v-if="activePolls.length > 0"
      class="pointer-events-none absolute right-3 top-3 z-20 flex w-[300px] max-w-[calc(100%-1.5rem)] flex-col gap-2 sm:right-5 sm:w-80"
      aria-label="进行中的投票"
    >
      <!-- 标题条 -->
      <div
        class="pointer-events-auto flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card/95 px-3 py-1.5 shadow-tape backdrop-blur-sm"
      >
        <BarChart3 class="size-3.5 shrink-0 text-washi-purple" aria-hidden="true" />
        <span class="min-w-0 flex-1 truncate font-hand text-[11px] text-ink-soft">
          进行中的投票{{ activePolls.length > 1 ? ` · ${activePolls.length} 个` : '' }}
        </span>
        <button
          type="button"
          class="grid size-5 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          :aria-label="collapsed ? '展开投票面板' : '收起投票面板'"
          :title="collapsed ? '展开' : '收起'"
          @click="collapsed = !collapsed"
        >
          <ChevronDown class="size-3.5 transition-transform" :class="collapsed ? '' : 'rotate-180'" />
        </button>
      </div>

      <!-- 投票卡列表 -->
      <div
        v-if="!collapsed"
        class="pointer-events-auto flex max-h-[55vh] flex-col gap-2 overflow-y-auto overscroll-contain pr-0.5"
      >
        <div v-for="ev in activePolls" :key="ev.event_id" class="flex flex-col gap-1">
          <PollCard :room="room" :ev="ev" />
          <button
            type="button"
            class="flex items-center justify-center gap-1 rounded-full border border-line/60 bg-paper-card/90 py-1 font-hand text-[10px] text-ink-soft backdrop-blur-sm transition-colors hover:text-accent"
            @click="locate(ev)"
          >
            <LocateFixed class="size-3" />
            在消息流中定位
          </button>
        </div>
      </div>
    </div>
  </transition>
</template>
