<script setup lang="ts">
/**
 * 转发目标选择弹窗：列出已加入房间；
 * 单选模式点击即转发；多选模式可勾选多个房间批量转发。
 * 支持多条源消息（消息多选批量转发，按顺序逐条发出）。
 * （文本原样重发、媒体复用 mxc 不重新上传，见 matrix.forwardEvent）
 */
import { computed, ref } from 'vue'
import { Check, CornerUpRight, ListChecks, LoaderCircle, Search, X } from '@lucide/vue'
import type { MatrixEvent } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'
import UserAvatar from './UserAvatar.vue'

const props = defineProps<{
  /** 待转发的源消息（一条或多条，多条时按顺序逐条转发） */
  sources: MatrixEvent[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const keyword = ref('')
const forwarding = ref(false)
const error = ref('')

/** 剩余待转发的源消息（中断后重试只补发剩余） */
const pendingSources = ref<MatrixEvent[]>([...props.sources])

/** 多选模式：勾选多个房间后一次性批量转发 */
const multiMode = ref(false)
/** 已勾选的目标房间 id（顺序即转发顺序） */
const selected = ref<string[]>([])

function toggleMulti(): void {
  multiMode.value = !multiMode.value
  selected.value = []
  error.value = ''
}

function toggleSelect(roomId: string): void {
  const i = selected.value.indexOf(roomId)
  if (i === -1) selected.value.push(roomId)
  else selected.value.splice(i, 1)
}

/** 可转发的房间（已加入 + 非空间），按最近活跃排序，支持关键词过滤 */
const targets = computed(() => {
  const q = keyword.value.trim().toLowerCase()
  return matrix.sortedRooms.value
    .filter((r) => r.membershipState === 'join' && r.roomType !== 'm.space')
    .filter((r) => {
      if (!q) return true
      const name = matrix.roomDisplayName(r).toLowerCase()
      return name.includes(q) || r.roomId.toLowerCase().includes(q)
    })
})

/** 把剩余源消息按顺序转发到某房间：成功一条移除一条，中断重试只补发剩余 */
async function forwardAllTo(roomId: string): Promise<void> {
  forwarding.value = true
  error.value = ''
  try {
    while (pendingSources.value.length > 0) {
      await matrix.forwardEvent(roomId, pendingSources.value[0]!)
      pendingSources.value.shift()
    }
    emit('close')
  } catch {
    error.value = `转发中断：还剩 ${pendingSources.value.length} 条未完成，重试只补发剩余部分`
    forwarding.value = false
  }
}

async function doForward(roomId: string): Promise<void> {
  if (forwarding.value) return
  await forwardAllTo(roomId)
}

/** 批量转发勾选的房间：逐个房间把剩余源消息全部转完，成功即从勾选移除 */
async function forwardSelected(): Promise<void> {
  if (forwarding.value || selected.value.length === 0) return
  forwarding.value = true
  error.value = ''
  try {
    while (selected.value.length > 0) {
      const roomId = selected.value[0]!
      for (const ev of [...pendingSources.value]) {
        await matrix.forwardEvent(roomId, ev)
        pendingSources.value.shift()
      }
      selected.value.shift()
    }
    emit('close')
  } catch {
    error.value = `转发中断：还剩 ${pendingSources.value.length} 条未完成，重试只补发剩余部分`
    forwarding.value = false
  }
}
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="转发消息"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[70vh] w-full max-w-sm flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-purple/20 text-ink">
          <CornerUpRight class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">
          转发{{ sources.length > 1 ? ` ${sources.length} 条消息 ` : '' }}到…
        </p>
        <button
          type="button"
          class="flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-[11px] transition-colors"
          :class="
            multiMode
              ? 'bg-accent/15 font-medium text-accent'
              : 'text-ink-soft hover:bg-paper-dark hover:text-ink'
          "
          :aria-pressed="multiMode"
          @click="toggleMulti"
        >
          <ListChecks class="size-3.5" />
          多选
        </button>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="取消转发"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 目标过滤 -->
      <div
        class="mb-2.5 flex items-center gap-2 rounded-2xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 transition-colors focus-within:border-accent/60"
      >
        <Search class="size-4 shrink-0 text-ink-soft" />
        <input
          v-model="keyword"
          type="search"
          name="forward-room-search"
          autocomplete="off"
          placeholder="找房间…"
          class="w-full bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
        />
      </div>

      <!-- 房间列表 -->
      <ul class="min-h-0 flex-1 space-y-0.5 overflow-y-auto pr-1">
        <li v-for="room in targets" :key="room.roomId">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-2xl px-2 py-1.5 text-left transition-colors hover:bg-paper-dark/60 disabled:cursor-wait disabled:opacity-50"
            :class="multiMode && selected.includes(room.roomId) ? 'bg-paper-dark' : ''"
            :disabled="forwarding"
            @click="multiMode ? toggleSelect(room.roomId) : doForward(room.roomId)"
          >
            <span
              v-if="multiMode"
              class="grid size-5 shrink-0 place-items-center rounded-md border transition-colors"
              :class="
                selected.includes(room.roomId)
                  ? 'border-accent bg-accent text-white'
                  : 'border-line/80 text-transparent'
              "
            >
              <Check class="size-3.5" />
            </span>
            <UserAvatar
              :name="matrix.roomDisplayName(room)"
              :seed="room.roomId"
              :mxc="matrix.roomAvatarMxc(room)"
              :size="32"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium text-ink">
                {{ matrix.roomDisplayName(room) }}
              </span>
              <span class="block truncate text-[10px] text-ink-soft">{{ room.roomId }}</span>
            </span>
            <CornerUpRight
              v-if="!multiMode"
              class="size-3.5 shrink-0 text-ink-soft"
            />
          </button>
        </li>
        <li v-if="targets.length === 0" class="px-2 py-4 text-center text-xs text-ink-soft">
          没有匹配的房间
        </li>
      </ul>

      <!-- 多选模式：批量转发条 -->
      <button
        v-if="multiMode"
        type="button"
        class="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-2xl bg-accent py-2.5 text-sm font-medium text-white shadow-tape transition-colors hover:bg-accent/85 disabled:cursor-not-allowed disabled:opacity-50"
        :disabled="forwarding || selected.length === 0"
        @click="forwardSelected"
      >
        <LoaderCircle v-if="forwarding" class="size-4 animate-spin" />
        {{
          forwarding
            ? '正在转发…'
            : selected.length === 0
              ? '勾选要转发到的房间'
              : `转发到 ${selected.length} 个房间`
        }}
      </button>

      <!-- 转发中 / 失败提示 -->
      <p
        v-if="forwarding || error"
        class="mt-2 flex items-center gap-1.5 text-[11px]"
        :class="error ? 'text-red-400' : 'text-ink-soft'"
      >
        <LoaderCircle v-if="forwarding" class="size-3.5 animate-spin" />
        {{ error || '正在转发…' }}
      </p>
    </div>
  </div>
</template>
