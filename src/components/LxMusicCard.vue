<script setup lang="ts">
/**
 * LX Music 分享卡片：封面 + 标题/歌手/专辑 + 播放/暂停 + 进度条。
 * 同一页面同时只有一个音乐卡在播（模块级互斥）；音源是分享直链
 * （有过期时间），加载/播放失败显示行内提示。
 */
import { computed, onBeforeUnmount, ref } from 'vue'
import { LoaderCircle, Music, Pause, Play } from '@lucide/vue'
import { formatAudioDuration } from '../utils/waveform'
import type { LxMusicShare } from '../utils/lxshare'

const props = defineProps<{
  share: LxMusicShare
  /** 是否自己发的（配色：白系 / accent 系） */
  own: boolean
}>()

const playing = ref(false)
const loading = ref(false)
const failed = ref(false)
const currentTime = ref(0)
const duration = ref(props.share.durationSec ?? 0)

const audio = new Audio(props.share.audioUrl)
audio.preload = 'none'

/** 页面内互斥：正在播的音乐卡 */
let activeCard: { stop(): void } | null = null
const self = { stop: () => audio.pause() }

function toggle(): void {
  if (audio.paused) {
    if (activeCard && activeCard !== self) activeCard.stop()
    activeCard = self
    failed.value = false
    loading.value = true
    audio
      .play()
      .then(() => {
        loading.value = false
      })
      .catch(() => {
        loading.value = false
        failed.value = true
        playing.value = false
      })
  } else {
    audio.pause()
  }
}

audio.addEventListener('loadedmetadata', () => {
  if (Number.isFinite(audio.duration) && audio.duration > 0) duration.value = audio.duration
})
audio.addEventListener('timeupdate', () => {
  currentTime.value = audio.currentTime
})
audio.addEventListener('play', () => {
  playing.value = true
})
audio.addEventListener('pause', () => {
  playing.value = false
})
audio.addEventListener('ended', () => {
  playing.value = false
  currentTime.value = 0
})

const progress = computed(() =>
  duration.value > 0 ? Math.min(100, (currentTime.value / duration.value) * 100) : 0,
)

const subtitle = computed(() =>
  [props.share.artist, props.share.album].filter((s) => s !== '').join(' · '),
)

const metaLine = computed(() => {
  const dur = duration.value > 0 ? formatAudioDuration(duration.value) : ''
  return [props.share.platform, dur].filter((s) => s !== '').join(' · ')
})

const timeText = computed(
  () =>
    `${formatAudioDuration(currentTime.value)} / ${duration.value > 0 ? formatAudioDuration(duration.value) : '–:––'}`,
)

/** 点进度条定位（音频未加载时仅更新视图位置，播放后生效） */
function onBarClick(e: MouseEvent): void {
  const el = e.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  if (duration.value <= 0) return
  if (audio.readyState > 0) audio.currentTime = ratio * duration.value
  currentTime.value = ratio * duration.value
}

onBeforeUnmount(() => {
  audio.pause()
  if (activeCard === self) activeCard = null
  audio.removeAttribute('src')
  audio.load()
})
</script>

<template>
  <div
    class="w-64 max-w-full rounded-2xl border p-2.5"
    :class="own ? 'border-white/40 bg-white/10' : 'border-line/60 bg-paper/70'"
    role="group"
    aria-label="音乐分享"
  >
    <div class="flex items-center gap-2.5">
      <img
        v-if="share.coverUrl"
        :src="share.coverUrl"
        alt="封面"
        class="size-14 shrink-0 rounded-xl object-cover"
        loading="lazy"
        referrerpolicy="no-referrer"
        draggable="false"
      />
      <div
        v-else
        class="grid size-14 shrink-0 place-items-center rounded-xl"
        :class="own ? 'bg-white/15' : 'bg-accent/10'"
      >
        <Music class="size-6" :class="own ? 'text-white/80' : 'text-accent'" />
      </div>
      <div class="min-w-0 flex-1">
        <p class="truncate font-hand text-xs leading-snug" :title="share.title">{{ share.title }}</p>
        <p v-if="subtitle" class="mt-0.5 truncate text-[10px] opacity-70">{{ subtitle }}</p>
        <p v-if="metaLine" class="mt-0.5 truncate text-[10px] opacity-60">{{ metaLine }}</p>
      </div>
      <button
        type="button"
        class="grid size-9 shrink-0 place-items-center rounded-full transition-transform active:scale-95"
        :class="own ? 'bg-white/20 text-white hover:bg-white/30' : 'bg-accent/15 text-accent hover:bg-accent/25'"
        :aria-label="playing ? '暂停' : '播放'"
        @click="toggle()"
      >
        <LoaderCircle v-if="loading && !playing" class="size-4 animate-spin" />
        <Pause v-else-if="playing" class="size-4" />
        <Play v-else class="size-4 translate-x-px" />
      </button>
    </div>
    <div class="mt-2 flex items-center gap-2">
      <div
        class="h-1.5 min-w-0 flex-1 cursor-pointer overflow-hidden rounded-full"
        :class="own ? 'bg-white/20' : 'bg-paper-dark'"
        role="progressbar"
        :aria-valuenow="Math.round(progress)"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-label="播放进度，点击定位"
        @click="onBarClick"
      >
        <div
          class="h-full rounded-full"
          :class="own ? 'bg-white/80' : 'bg-accent'"
          :style="{ width: `${progress}%` }"
        ></div>
      </div>
      <span class="shrink-0 text-[10px] tabular-nums opacity-70">{{ timeText }}</span>
    </div>
    <p v-if="failed" class="mt-1.5 text-[10px] text-red-400">音源加载失败，分享链接可能已过期</p>
    <a
      v-if="share.sourceUrl"
      :href="share.sourceUrl"
      target="_blank"
      rel="noopener noreferrer"
      class="mt-1.5 inline-block max-w-full truncate text-[10px] underline underline-offset-2 opacity-60 transition-opacity hover:opacity-100"
      :title="share.sourceUrl"
    >在{{ share.platform || '来源平台' }}打开</a>
  </div>
</template>
