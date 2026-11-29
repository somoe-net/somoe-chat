<script setup lang="ts">
/**
 * 语音条播放器：波形条 + 播放/暂停 + 点击定位 + 倍速（1x/1.5x/2x）。
 * 波形优先取消息自带的 im.somoe.waveform；没有的（历史消息 / 其它客户端发的）
 * 懒解码生成（fetch + decodeAudioData，结果按 url 缓存，上限 80 条）。
 * 同一页面同时只有一个语音条在播（模块级互斥）。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { LoaderCircle, Pause, Play } from '@lucide/vue'
import { WAVEFORM_BUCKETS, computeWaveform, formatAudioDuration } from '../utils/waveform'

const props = defineProps<{
  /** 可直接播放的媒体地址（已签名下载 url） */
  src: string
  /** 消息自带的波形（content.im.somoe.waveform）；无则懒解码生成 */
  peaks: number[] | null
  /** 是否自己发的（配色：白系 / accent 系） */
  own: boolean
}>()

/** 懒解码结果缓存（url → 波形数据；超出淘汰最早条目） */
const waveCache = new Map<string, { peaks: number[]; duration: number }>()
const WAVE_CACHE_MAX = 80

const audioRef = ref<HTMLAudioElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const playing = ref(false)
const currentTime = ref(0)
const duration = ref(0)
const rate = ref(1)
const decoding = ref(false)
/** 波形数据：props 有则直接用，否则保持空、挂载后懒解码补 */
const bars = ref<number[]>(props.peaks ?? [])

// props.peaks 只在组件创建时取一次（消息波形不会变）；src 变化视为换源重置
watch(
  () => props.src,
  () => {
    playing.value = false
    currentTime.value = 0
    duration.value = 0
    bars.value = props.peaks ?? []
  },
)

/** 页面内互斥：正在播的语音条 */
let activeInstance: { pauseSelf(): void } | null = null
const self = { pauseSelf: () => audioRef.value?.pause() }

/** CSS 变量取色（跟随主题切换） */
function cssVar(name: string, fallback: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return v || fallback
}

function draw(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  const dpr = window.devicePixelRatio || 1
  const w = canvas.clientWidth
  const h = canvas.clientHeight
  if (w === 0 || h === 0) return
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
  }
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const list = bars.value.length > 0 ? bars.value : Array<number>(WAVEFORM_BUCKETS).fill(6)
  const n = list.length
  const gap = 2
  const barW = Math.max(1, (w - gap * (n - 1)) / n)
  const progress = duration.value > 0 ? currentTime.value / duration.value : 0
  const playedBars = Math.round(progress * n)
  const accent = cssVar('--color-accent', '#6d5dfc')
  const ink = cssVar('--color-ink', '#3f3d56')
  for (let i = 0; i < n; i += 1) {
    const bh = Math.max(2, ((list[i] ?? 6) / 100) * (h - 2))
    const x = i * (barW + gap)
    const y = (h - bh) / 2
    if (props.own) {
      ctx.globalAlpha = i < playedBars ? 0.95 : 0.45
      ctx.fillStyle = '#ffffff'
    } else {
      ctx.globalAlpha = 1
      ctx.fillStyle = i < playedBars ? accent : ink
      if (i >= playedBars) ctx.globalAlpha = 0.28
    }
    ctx.fillRect(x, y, barW, bh)
  }
  ctx.globalAlpha = 1
}

function toggle(): void {
  const audio = audioRef.value
  if (!audio) return
  if (audio.paused) {
    if (activeInstance && activeInstance !== self) activeInstance.pauseSelf()
    activeInstance = self
    audio.playbackRate = rate.value
    void audio.play()
  } else {
    audio.pause()
  }
}

function onCanvasClick(e: MouseEvent): void {
  const canvas = canvasRef.value
  const audio = audioRef.value
  if (!canvas || !audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return
  const rect = canvas.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  audio.currentTime = ratio * audio.duration
  currentTime.value = audio.currentTime
  draw()
}

/** 倍速循环 1x → 1.5x → 2x → 1x */
function cycleRate(): void {
  rate.value = rate.value === 1 ? 1.5 : rate.value === 1.5 ? 2 : 1
  if (audioRef.value) audioRef.value.playbackRate = rate.value
}

function onLoadedMetadata(e: Event): void {
  const el = e.target as HTMLAudioElement
  if (Number.isFinite(el.duration) && el.duration > 0) duration.value = el.duration
}

function onTimeUpdate(e: Event): void {
  const el = e.target as HTMLAudioElement
  currentTime.value = el.currentTime
  draw()
}

function onEnded(): void {
  playing.value = false
  currentTime.value = 0
  draw()
}

/** 无自带波形：fetch 解码生成（失败静默，平条 + audio 元素时长兜底） */
async function decodePeaks(): Promise<void> {
  if (bars.value.length > 0) return
  const cached = waveCache.get(props.src)
  if (cached) {
    bars.value = cached.peaks
    if (!duration.value) duration.value = cached.duration
    draw()
    return
  }
  decoding.value = true
  try {
    const resp = await fetch(props.src)
    if (!resp.ok) return
    const data = await computeWaveform(await resp.blob())
    if (!data) return
    waveCache.set(props.src, data)
    if (waveCache.size > WAVE_CACHE_MAX) {
      const oldest = waveCache.keys().next().value
      if (oldest !== undefined) waveCache.delete(oldest)
    }
    if (bars.value.length === 0) {
      bars.value = data.peaks
      draw()
    }
    if (!duration.value) duration.value = data.duration
  } catch {
    /* CORS / 网络失败：保留平条 */
  } finally {
    decoding.value = false
  }
}

onMounted(() => {
  void decodePeaks()
  draw()
})

onBeforeUnmount(() => {
  audioRef.value?.pause()
  if (activeInstance === self) activeInstance = null
})
</script>

<template>
  <div class="flex items-center gap-2.5" role="group" aria-label="语音消息播放器">
    <button
      type="button"
      class="grid size-9 shrink-0 place-items-center rounded-full transition-transform active:scale-95"
      :class="
        own
          ? 'bg-white/20 text-white hover:bg-white/30'
          : 'bg-accent/15 text-accent hover:bg-accent/25'
      "
      :aria-label="playing ? '暂停' : '播放'"
      @click="toggle()"
    >
      <LoaderCircle v-if="decoding && !playing" class="size-4 animate-spin" />
      <Pause v-else-if="playing" class="size-4" />
      <Play v-else class="size-4 translate-x-px" />
    </button>
    <canvas
      ref="canvasRef"
      class="h-9 w-44 shrink-0 cursor-pointer sm:w-56"
      aria-label="波形，点击定位播放进度"
      @click="onCanvasClick"
    ></canvas>
    <span
      class="shrink-0 text-xs tabular-nums"
      :class="own ? 'text-white/80' : 'text-ink-soft'"
    >
      {{ formatAudioDuration(currentTime) }} /
      {{ duration > 0 ? formatAudioDuration(duration) : '–:––' }}
    </span>
    <button
      type="button"
      class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors"
      :class="
        own
          ? 'bg-white/15 text-white/90 hover:bg-white/25'
          : 'bg-paper-dark text-ink-soft hover:text-ink'
      "
      :aria-label="`播放速度 ${rate} 倍，点击切换`"
      @click="cycleRate()"
    >
      {{ rate }}x
    </button>
    <audio
      ref="audioRef"
      :src="props.src"
      preload="metadata"
      class="hidden"
      @loadedmetadata="onLoadedMetadata"
      @timeupdate="onTimeUpdate"
      @play="playing = true"
      @pause="playing = false"
      @ended="onEnded"
    ></audio>
  </div>
</template>
