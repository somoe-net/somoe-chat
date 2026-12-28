<script setup lang="ts">
import { useTheme } from '../composables/useTheme'
import { Sun, MoonStar } from '@lucide/vue'

const props = defineProps<{
  /** 紧凑尺寸（36px，侧栏头部快捷区用） */
  compact?: boolean
}>()

const { theme, toggle } = useTheme()
</script>

<template>
  <button
    type="button"
    class="grid shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-paper-dark"
    :class="props.compact ? 'size-9' : 'size-10'"
    :aria-label="theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'"
    :title="theme === 'dark' ? '切回白天 ☀' : '切换夜聊模式 ☾'"
    @click="toggle"
  >
    <Sun v-if="theme === 'dark'" class="size-5 rotate-12 transition-transform" />
    <MoonStar v-else class="size-5 -rotate-12 transition-transform" />
  </button>
</template>
