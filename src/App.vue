<script setup lang="ts">
import { RouterView } from 'vue-router'
import { RefreshCw, X } from '@lucide/vue'
import { appUpdateAvailable } from './composables/useAppUpdate'
import FestiveEffects from './components/FestiveEffects.vue'

/** 刷新页面加载新版本 */
function applyUpdate(): void {
  window.location.reload()
}

/** 暂不刷新，收起提示条 */
function dismissUpdate(): void {
  appUpdateAvailable.value = false
}
</script>

<template>
  <RouterView v-slot="{ Component }">
    <transition name="dissolve" mode="out-in" appear>
      <component :is="Component" />
    </transition>
  </RouterView>

  <!-- 节日氛围特效（飘雪 / 彩带 / 花瓣；设置可关） -->
  <FestiveEffects />

  <!-- 新版本提示贴纸条（Service Worker 检测到更新） -->
  <transition name="fade-up">
    <div
      v-if="appUpdateAvailable"
      class="fixed left-1/2 top-4 z-[120] flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line/70 bg-paper-card py-1.5 pl-4 pr-1.5 shadow-card"
      role="status"
    >
      <span class="font-hand text-xs whitespace-nowrap text-ink">✨ 新版本到啦，刷新焕新～</span>
      <button
        type="button"
        class="flex shrink-0 items-center gap-1 rounded-full bg-accent/90 px-2.5 py-1 font-hand text-[11px] text-white transition-transform hover:scale-105 active:scale-95"
        @click="applyUpdate"
      >
        <RefreshCw class="size-3" />
        刷新
      </button>
      <button
        type="button"
        class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
        aria-label="暂不刷新"
        @click="dismissUpdate"
      >
        <X class="size-3.5" />
      </button>
    </div>
  </transition>
</template>
