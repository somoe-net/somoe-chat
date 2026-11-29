<script setup lang="ts">
defineProps<{
  on: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'toggle'): void
}>()
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="on"
    :disabled="disabled"
    class="relative h-6.5 w-11 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-60"
    :class="on ? 'bg-accent' : 'bg-ink-soft/30'"
    @click="emit('toggle')"
  >
    <span
      class="absolute left-0.5 top-0.5 size-5.5 rounded-full bg-white shadow transition-transform duration-200"
      :class="on ? 'translate-x-[1.125rem]' : 'translate-x-0'"
    ></span>
  </button>
</template>
