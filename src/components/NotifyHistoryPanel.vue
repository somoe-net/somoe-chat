<script setup lang="ts">
/**
 * 通知历史：桌面通知触发过的消息记录（本机最多 50 条，新在前），
 * 点击条目跳到对应房间并定位原消息；可单条清掉或全部清空。
 * 隐私模式触发时正文已脱敏（「收到了一条新消息」），这里原样展示。
 */
import { computed } from 'vue'
import { BellRing, Trash2, X } from '@lucide/vue'
import { matrix } from '../lib/matrix/client'
import UserAvatar from './UserAvatar.vue'

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'jump', roomId: string, eventId: string): void
}>()

/** MM-dd HH:mm 显示 */
function formatTime(ts: number): string {
  const d = new Date(ts)
  const md = `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return `${md} ${hm}`
}

const rows = computed(() => matrix.notifyHistory.value)

function clearAll(): void {
  matrix.clearNotifyHistory()
}

function removeOne(ts: number): void {
  matrix.removeNotifyHistoryEntry(ts)
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="通知历史"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[72vh] w-full max-w-md flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-purple/40 text-ink">
          <BellRing class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">通知历史</p>
        <button
          v-if="rows.length > 0"
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400"
          aria-label="清空通知历史"
          title="清空全部记录"
          @click="clearAll()"
        >
          <Trash2 class="size-4" />
        </button>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <p class="mb-2.5 font-hand text-[11px] leading-relaxed text-ink-soft">
        这里记录触发出桌面通知的消息（页面在后台时收到、且通过了开关与勿扰检查），
        最多保留 50 条、只存在本机
      </p>

      <!-- 列表 -->
      <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        <li v-for="row in rows" :key="row.ts" class="group/row relative">
          <button
            type="button"
            class="flex w-full items-start gap-2.5 rounded-2xl px-2 py-2 text-left transition-colors hover:bg-paper-dark/60"
            @click="emit('jump', row.roomId, row.eventId)"
          >
            <UserAvatar :name="row.senderName" :seed="row.senderId" :mxc="row.avatarMxc" :size="30" />
            <span class="min-w-0 flex-1">
              <span class="flex items-baseline gap-1.5">
                <span class="truncate text-xs font-medium text-ink">{{ row.senderName }}</span>
                <span class="truncate font-hand text-[10px] text-accent/80">{{ row.roomName }}</span>
                <span class="ml-auto shrink-0 text-[10px] tabular-nums text-ink-soft">
                  {{ formatTime(row.ts) }}
                </span>
              </span>
              <span class="mt-0.5 line-clamp-2 block break-words text-xs text-ink/80">
                {{ row.body }}
              </span>
            </span>
          </button>
          <button
            type="button"
            class="absolute right-1 top-1.5 grid size-6 place-items-center rounded-full text-ink-soft opacity-0 transition-all hover:bg-paper-dark hover:text-red-400 group-hover/row:opacity-100"
            :aria-label="`删掉这条记录：${row.senderName}`"
            title="删掉这条记录"
            @click.stop="removeOne(row.ts)"
          >
            <X class="size-3" />
          </button>
        </li>
        <li v-if="rows.length === 0" class="px-2 py-6 text-center font-hand text-xs text-ink-soft/80">
          还没有通知记录——后台收到提醒消息后会出现在这里
        </li>
      </ul>
    </div>
  </div>
</template>
