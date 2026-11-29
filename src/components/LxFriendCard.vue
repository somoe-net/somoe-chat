<script setup lang="ts">
/**
 * LX 友链分享卡片：头像 + 名称 + 简介，整卡点击新标签打开友链站点。
 */
import type { LxFriendShare } from '../utils/lxshare'

defineProps<{
  share: LxFriendShare
  /** 是否自己发的（配色：白系 / accent 系） */
  own: boolean
}>()
</script>

<template>
  <a
    :href="share.url"
    target="_blank"
    rel="noopener noreferrer"
    class="flex w-64 max-w-full items-center gap-3 rounded-2xl border p-2.5 transition-colors"
    :class="own
      ? 'border-white/40 bg-white/10 hover:bg-white/15'
      : 'border-line/60 bg-paper/70 hover:border-accent/50'"
    aria-label="友链分享"
  >
    <img
      v-if="share.avatar"
      :src="share.avatar"
      alt=""
      class="size-12 shrink-0 rounded-xl object-cover"
      loading="lazy"
      referrerpolicy="no-referrer"
      draggable="false"
    />
    <div class="min-w-0 flex-1">
      <p class="truncate font-hand text-xs leading-snug">🔗 {{ share.name }}</p>
      <p
        v-if="share.desc"
        class="mt-1 line-clamp-2 text-[10px] leading-snug opacity-70"
      >{{ share.desc }}</p>
    </div>
  </a>
</template>
