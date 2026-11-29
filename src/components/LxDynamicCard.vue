<script setup lang="ts">
/**
 * LX 动态分享卡片：配图 + 日期标题 + 内容 + 域名，整卡点击新标签打开动态页。
 */
import { computed } from 'vue'
import type { LxDynamicShare } from '../utils/lxshare'

const props = defineProps<{
  share: LxDynamicShare
  /** 是否自己发的（配色：白系 / accent 系） */
  own: boolean
}>()

const host = computed(() => {
  try {
    return new URL(props.share.url).hostname
  } catch {
    return ''
  }
})
</script>

<template>
  <a
    :href="share.url"
    target="_blank"
    rel="noopener noreferrer"
    class="block w-64 max-w-full overflow-hidden rounded-2xl border transition-colors"
    :class="own
      ? 'border-white/40 bg-white/10 hover:bg-white/15'
      : 'border-line/60 bg-paper/70 hover:border-accent/50'"
    aria-label="动态分享"
  >
    <img
      v-if="share.imageUrl"
      :src="share.imageUrl"
      alt=""
      class="h-28 w-full object-cover"
      loading="lazy"
      referrerpolicy="no-referrer"
      draggable="false"
    />
    <div class="p-2.5">
      <p class="line-clamp-2 font-hand text-xs leading-snug">📝 {{ share.title }}</p>
      <p
        v-if="share.desc"
        class="mt-1 line-clamp-2 text-[10px] leading-snug opacity-70"
      >{{ share.desc }}</p>
      <p class="mt-1 truncate text-[10px] opacity-60">{{ host }}</p>
    </div>
  </a>
</template>
