<script setup lang="ts">
/**
 * 发起投票弹窗：问题 + 2-10 个选项 + 盲投开关（disclosed），
 * 确认后以 m.poll.start 事件发出（MSC3381）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { BarChart3, LoaderCircle, Plus, Trash2, X } from '@lucide/vue'
import type { ChatRoom } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'

const props = defineProps<{
  room: ChatRoom
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

const QUESTION_MAX = 100
const OPTION_MAX = 60
const MIN_OPTIONS = 2
const MAX_OPTIONS = 10

/** 自动结束档位（分钟；0 = 不限时；-1 = 自定义时间） */
const AUTO_END_CUSTOM = -1
const AUTO_END_OPTIONS: { minutes: number; label: string }[] = [
  { minutes: 0, label: '不限时' },
  { minutes: 10, label: '10 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 360, label: '6 小时' },
  { minutes: 1440, label: '24 小时' },
  { minutes: AUTO_END_CUSTOM, label: '自定义' },
]

const question = ref('')
const options = ref<string[]>(['', ''])
const disclosed = ref(true)
const autoEndMin = ref(0)
/** 自定义结束时间（datetime-local 字符串，autoEndMin === -1 时启用） */
const customEndAt = ref('')
const sending = ref(false)
const error = ref('')

const trimmed = computed(() => options.value.map((o) => o.trim()))
const filledOptions = computed(() => trimmed.value.filter((o) => o !== ''))

/** 自定义时间解析出的时间戳（无效 / 过去时间 = null） */
const customEndTs = computed<number | null>(() => {
  if (autoEndMin.value !== AUTO_END_CUSTOM || customEndAt.value === '') return null
  const ts = new Date(customEndAt.value).getTime()
  return Number.isNaN(ts) || ts <= Date.now() ? null : ts
})

/** 最终截止时间戳（undefined = 不限时） */
const autoEndDeadline = computed<number | undefined>(() => {
  if (autoEndMin.value === 0) return undefined
  if (autoEndMin.value > 0) return Date.now() + autoEndMin.value * 60000
  return customEndTs.value ?? undefined
})

/** datetime-local 输入框的 min（当前时间）与 max（服务器允许的最大延迟） */
const customEndMinAttr = computed(() => toLocalInput(Date.now() + 60000))
const customEndMaxAttr = computed(() =>
  toLocalInput(Date.now() + matrix.maxScheduleDelayMs.value),
)

const valid = computed(
  () =>
    question.value.trim().length > 0 &&
    question.value.trim().length <= QUESTION_MAX &&
    filledOptions.value.length >= MIN_OPTIONS &&
    filledOptions.value.every((o) => o.length <= OPTION_MAX) &&
    (autoEndMin.value !== AUTO_END_CUSTOM || customEndTs.value !== null),
)

/** ms 时间戳 → datetime-local 取值（本地时区分辨率到分钟） */
function toLocalInput(ts: number): string {
  const d = new Date(ts - (ts % 60000))
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function addOption(): void {
  if (options.value.length < MAX_OPTIONS) options.value.push('')
}

function removeOption(i: number): void {
  if (options.value.length > MIN_OPTIONS) options.value.splice(i, 1)
}

async function submit(): Promise<void> {
  if (!valid.value || sending.value) return
  sending.value = true
  error.value = ''
  try {
    // 空选项剔除，保持顺序；档位 / 自定义时间 → 截止时间戳
    const deadline = autoEndDeadline.value
    const ev = await matrix.sendPollStart(
      props.room.roomId,
      question.value.trim(),
      filledOptions.value,
      disclosed.value,
      deadline,
    )
    // 定时结束：服务器支持 MSC4140 且在最大延迟内 → 到点由服务器发出 m.poll.end
    if (ev && deadline !== undefined) {
      const delayMs = deadline - Date.now()
      if (matrix.scheduledMessagesEnabled.value && delayMs <= matrix.maxScheduleDelayMs.value) {
        try {
          await matrix.schedulePollEnd(props.room.roomId, ev.event_id, delayMs)
        } catch {
          /* 服务器定时失败：im.somoe.poll_deadline 字段仍让各端到点冻结 */
        }
      }
    }
    emit('close')
  } catch {
    error.value = '投票发起失败，请重试'
  } finally {
    sending.value = false
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="发起投票"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[80vh] w-full max-w-sm flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-3 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-purple/40 text-ink">
          <BarChart3 class="size-4" />
        </span>
        <p class="flex-1 font-hand text-base text-ink">发起投票</p>
        <button
          type="button"
          class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 问题 -->
      <label class="mb-1 block font-hand text-[11px] text-ink-soft" for="poll-question">
        想问点什么？
      </label>
      <input
        id="poll-question"
        v-model="question"
        type="text"
        maxlength="100"
        placeholder="比如：今天下午喝什么？"
        class="mb-3 w-full rounded-2xl border border-line/70 bg-paper/60 px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
      />

      <!-- 选项 -->
      <label class="mb-1 block font-hand text-[11px] text-ink-soft"> 选项（2-10 个） </label>
      <div class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-1">
        <div v-for="(_, i) in options" :key="i" class="flex items-center gap-1.5">
          <span class="grid size-6 shrink-0 place-items-center rounded-full bg-washi-purple/30 font-hand text-[10px] text-ink">
            {{ i + 1 }}
          </span>
          <input
            v-model="options[i]"
            type="text"
            :maxlength="60"
            :placeholder="`选项 ${i + 1}`"
            class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper/60 px-2.5 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
            @keydown.enter.prevent="addOption()"
          />
          <button
            type="button"
            class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-30"
            :disabled="options.length <= 2"
            :aria-label="`删除选项 ${i + 1}`"
            @click="removeOption(i)"
          >
            <Trash2 class="size-3.5" />
          </button>
        </div>
        <button
          type="button"
          class="mt-0.5 flex items-center justify-center gap-1 rounded-xl border border-dashed border-line/70 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
          :disabled="options.length >= 10"
          @click="addOption()"
        >
          <Plus class="size-3.5" />
          加一个选项
        </button>
      </div>

      <!-- 自动结束 -->
      <label class="mb-1 mt-3 block font-hand text-[11px] text-ink-soft">
        到点自动结束（可选）
      </label>
      <div class="flex flex-wrap gap-1.5">
        <button
          v-for="opt in AUTO_END_OPTIONS"
          :key="opt.minutes"
          type="button"
          class="rounded-full border px-2.5 py-1 font-hand text-[11px] transition-colors"
          :class="
            autoEndMin === opt.minutes
              ? 'border-accent/70 bg-accent/15 text-accent'
              : 'border-line/70 text-ink-soft hover:border-accent/40 hover:text-accent'
          "
          :aria-pressed="autoEndMin === opt.minutes"
          @click="autoEndMin = opt.minutes"
        >
          {{ opt.label }}
        </button>
      </div>

      <!-- 自定义结束时间选择 -->
      <div v-if="autoEndMin === AUTO_END_CUSTOM" class="mt-2 flex items-center gap-2">
        <input
          v-model="customEndAt"
          type="datetime-local"
          class="min-w-0 flex-1 rounded-xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 font-hand text-xs text-ink outline-none transition-colors focus:border-accent/60"
          :min="customEndMinAttr"
          :max="customEndMaxAttr"
        />
        <span
          class="shrink-0 font-hand text-[10px] leading-tight text-ink-soft"
          :class="customEndTs === null && customEndAt !== '' ? 'text-red-400' : ''"
        >
          <template v-if="customEndTs === null">选一个未来的时间</template>
          <template v-else-if="customEndTs > Date.now() + matrix.maxScheduleDelayMs.value">
            超出服务器定时上限，到点仅本站自动结束
          </template>
          <template v-else>到点自动结束</template>
        </span>
      </div>

      <!-- 盲投开关 -->
      <label
        class="mt-3 flex cursor-pointer items-center justify-between gap-3 rounded-2xl border border-line/60 bg-paper/50 px-3 py-2"
      >
        <span class="min-w-0">
          <span class="block text-xs text-ink">盲投模式</span>
          <span class="mt-0.5 block text-[11px] leading-relaxed text-ink-soft">
            开启后投票期间不显示票数，结束后揭晓
          </span>
        </span>
        <input
          type="checkbox"
          class="sr-only"
          :checked="!disclosed"
          @change="disclosed = !disclosed"
        />
        <span
          class="grid size-9 shrink-0 place-items-center rounded-full border font-hand text-[10px] transition-colors"
          :class="
            disclosed
              ? 'border-line/60 text-ink-soft'
              : 'border-accent/60 bg-accent/15 text-accent'
          "
          aria-hidden="true"
        >
          {{ disclosed ? '明投' : '盲投' }}
        </span>
      </label>

      <p v-if="error" class="mt-2 font-hand text-[11px] text-red-400">{{ error }}</p>

      <!-- 提交 -->
      <button
        type="button"
        class="mt-3 flex items-center justify-center gap-1.5 rounded-full bg-accent px-4 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
        :disabled="!valid || sending"
        @click="submit()"
      >
        <LoaderCircle v-if="sending" class="size-4 animate-spin" />
        <BarChart3 v-else class="size-4" />
        发起投票
      </button>
    </div>
  </div>
</template>
