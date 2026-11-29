<script setup lang="ts">
/**
 * 消息源码查看器：右键菜单「查看源码」打开，
 * 展示消息事件的原始 JSON（content / type / sender / unsigned 等全量字段），
 * 可一键复制。挂载在 MessageBubble 内，需 Teleport 到 body
 * （壳层 backdrop-filter 会给 fixed 建包含块导致定位偏移）。
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Braces, Check, Copy, X } from '@lucide/vue'
import type { MatrixEvent } from '../lib/matrix/types'

const props = defineProps<{
  ev: MatrixEvent
}>()

const emit = defineEmits<{
  (e: 'close'): void
}>()

/** 原始事件 JSON（2 空格缩进美化） */
const rawJson = computed(() => JSON.stringify(props.ev, null, 2))

const copied = ref(false)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

async function copyJson(): Promise<void> {
  try {
    await navigator.clipboard.writeText(rawJson.value)
    copied.value = true
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
    }, 1500)
  } catch {
    /* 剪贴板不可用（非安全上下文等）时静默失败 */
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (copiedTimer) clearTimeout(copiedTimer)
})
</script>

<template>
  <div
    class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
    role="dialog"
    aria-label="消息源码"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex max-h-[82vh] w-full max-w-lg flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-4 shadow-page"
    >
      <!-- 标题行 -->
      <div class="mb-2 flex items-center gap-2">
        <span class="grid size-8 place-items-center rounded-xl bg-washi-yellow/40 text-ink">
          <Braces class="size-4" />
        </span>
        <div class="min-w-0 flex-1">
          <p class="font-hand text-base text-ink">消息源码</p>
          <p class="truncate font-hand text-[10px] text-ink-soft" :title="ev.event_id">
            {{ ev.event_id }}
          </p>
        </div>
        <button
          type="button"
          class="flex items-center gap-1 rounded-full px-2.5 py-1 font-hand text-xs transition-colors"
          :class="copied ? 'bg-accent/15 text-accent' : 'text-ink-soft hover:bg-paper-dark hover:text-ink'"
          :aria-label="copied ? '已复制' : '复制 JSON'"
          @click="void copyJson()"
        >
          <Check v-if="copied" class="size-3.5" />
          <Copy v-else class="size-3.5" />
          {{ copied ? '已复制' : '复制' }}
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

      <!-- 原始 JSON -->
      <pre
        class="min-h-0 flex-1 overflow-auto rounded-2xl border border-line/50 bg-paper-dark/60 p-3 font-mono text-[11px] leading-relaxed break-anywhere text-ink"
      >{{ rawJson }}</pre>
    </div>
  </div>
</template>
