<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Delete, Lock } from '@lucide/vue'
import { useAppLock } from '../composables/useAppLock'

const { locked, tryUnlock } = useAppLock()

const input = ref('')
const shake = ref(false)
const checking = ref(false)
let shakeTimer: ReturnType<typeof setTimeout> | null = null

function push(d: string): void {
  if (!locked.value || checking.value) return
  if (input.value.length >= 6) return
  input.value += d
  if (input.value.length === 6) void submit()
}

function backspace(): void {
  if (checking.value) return
  input.value = input.value.slice(0, -1)
}

async function submit(): Promise<void> {
  if (!locked.value || checking.value) return
  if (!/^\d{4,6}$/.test(input.value)) return
  checking.value = true
  const ok = await tryUnlock(input.value)
  checking.value = false
  if (ok) {
    input.value = ''
    return
  }
  // 输错：抖一下清空重输
  shake.value = false
  requestAnimationFrame(() => (shake.value = true))
  if (shakeTimer) clearTimeout(shakeTimer)
  shakeTimer = setTimeout(() => (shake.value = false), 500)
  input.value = ''
}

function onKeydown(e: KeyboardEvent): void {
  if (!locked.value) return
  if (/^[0-9]$/.test(e.key)) push(e.key)
  else if (e.key === 'Backspace') backspace()
  else if (e.key === 'Enter') void submit()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (shakeTimer) clearTimeout(shakeTimer)
})
</script>

<template>
  <div
    v-if="locked"
    class="fixed inset-0 z-[90] grid place-items-center overflow-hidden bg-paper"
    role="dialog"
    aria-label="应用已锁定"
  >
    <!-- 背景点缀：两枚和纸胶带 -->
    <span
      class="pointer-events-none absolute -left-10 top-14 size-44 rotate-[-18deg] rounded-lg bg-washi-yellow/40"
      aria-hidden="true"
    ></span>
    <span
      class="pointer-events-none absolute -right-12 bottom-20 size-48 rotate-[24deg] rounded-lg bg-washi-blue/40"
      aria-hidden="true"
    ></span>

    <div class="relative flex flex-col items-center gap-6 px-6" :class="shake ? 'pin-shake' : ''">
      <!-- 锁图标 -->
      <div class="grid size-16 place-items-center rounded-3xl border border-line/60 bg-paper-card shadow-tape">
        <Lock class="size-8 text-accent" />
      </div>
      <div class="text-center">
        <p class="font-hand text-lg text-ink">手账已上锁</p>
        <p class="mt-0.5 text-[11px] text-ink-soft">输入 PIN 解锁继续</p>
      </div>

      <!-- 已输入位数指示 -->
      <div class="flex items-center gap-3" aria-hidden="true">
        <span
          v-for="i in 6"
          :key="i"
          class="size-3 rounded-full border transition-all duration-150"
          :class="
            i <= input.length
              ? 'scale-110 border-accent bg-accent'
              : 'border-line bg-paper-dark'
          "
        ></span>
      </div>

      <!-- 数字键盘 -->
      <div class="grid grid-cols-3 gap-3">
        <button
          v-for="d in ['1', '2', '3', '4', '5', '6', '7', '8', '9']"
          :key="d"
          type="button"
          class="grid size-14 place-items-center rounded-2xl border border-line/70 bg-paper-card font-hand text-xl text-ink shadow-tape transition-all duration-150 hover:-translate-y-0.5 active:scale-95"
          @click="push(d)"
        >
          {{ d }}
        </button>
        <span></span>
        <button
          type="button"
          class="grid size-14 place-items-center rounded-2xl border border-line/70 bg-paper-card font-hand text-xl text-ink shadow-tape transition-all duration-150 hover:-translate-y-0.5 active:scale-95"
          @click="push('0')"
        >
          0
        </button>
        <button
          type="button"
          class="grid size-14 place-items-center rounded-2xl border border-line/70 bg-paper-card text-ink-soft shadow-tape transition-all duration-150 hover:-translate-y-0.5 active:scale-95"
          aria-label="删除一位"
          @click="backspace"
        >
          <Delete class="size-5" />
        </button>
      </div>

      <!-- 解锁按钮（4/5 位 PIN 手动提交；6 位自动） -->
      <button
        type="button"
        class="rounded-full bg-gradient-to-r from-accent to-washi-pink px-10 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-60"
        :disabled="checking"
        @click="submit()"
      >
        解锁
      </button>
      <p class="font-hand text-[11px] text-ink-soft">
        PIN 为 4-6 位数字，输完点「解锁」（输满 6 位自动提交）
      </p>
    </div>
  </div>
</template>
