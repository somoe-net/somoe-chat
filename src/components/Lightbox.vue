<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  LoaderCircle,
  Maximize,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from '@lucide/vue'
import { copyUrlAsPng } from '../utils/mediaClipboard'
import { matrix } from '../lib/matrix/client'
import type { MatrixEvent } from '../lib/matrix/types'

const props = defineProps<{
  url: string
  name: string
  /** 相册模式：当前序号（1 起）与总数；无相册时不传 */
  index?: number
  total?: number
  /** 相册模式：相册事件列表（渲染底部缩略图胶带条；单张模式不传） */
  events?: MatrixEvent[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'prev'): void
  (e: 'next'): void
  (e: 'jump', index: number): void
}>()

/** 相册模式（>1 张时可切换） */
const gallery = computed(() => (props.total ?? 0) > 1)

// ---------- 相册缩略图条：底部胶带条，点击直达任意一张 ----------

/** event_id → 96px 缩略图 URL（加载中/失败的项不在此 Map，条上显示占位底色） */
const stripThumbs = ref<Record<string, string>>({})
/** 缩略图条滚动容器（当前项自动滚到可见区） */
const stripEl = ref<HTMLElement | null>(null)
/** 当前高亮序号（0 起；单张/无相册为 -1） */
const stripActive = computed(() => (gallery.value ? (props.index ?? 1) - 1 : -1))

watch(
  () => props.events,
  async (events) => {
    stripThumbs.value = {}
    if (!events) return
    for (const ev of events) {
      const mxc =
        typeof ev.content['url'] === 'string' ? (ev.content['url'] as string) : null
      if (!mxc) continue
      try {
        const url = await matrix.resolveMedia(mxc, 96, 96)
        if (props.events !== events) return
        stripThumbs.value = { ...stripThumbs.value, [ev.event_id]: url }
      } catch {
        /* 缩略图拉不到：条上该项保持占位底色 */
      }
    }
  },
  { immediate: true },
)

/** 当前缩略图滚进可见区（翻页/直达后居中） */
watch(stripActive, async (i) => {
  if (i < 0) return
  await nextTick()
  const el = stripEl.value?.querySelector<HTMLElement>(`[data-thumb="${i}"]`)
  el?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' })
})

/** 查看器变换状态：缩放 / 旋转 / 平移 */
const scale = ref(1)
const rotation = ref(0)
const tx = ref(0)
const ty = ref(0)
const dragging = ref(false)

const transform = computed(
  () => `translate(${tx.value}px, ${ty.value}px) scale(${scale.value}) rotate(${rotation.value}deg)`,
)

const atOrigin = computed(
  () => scale.value === 1 && tx.value === 0 && ty.value === 0 && rotation.value % 360 === 0,
)

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
  else if (gallery.value && e.key === 'ArrowLeft') emit('prev')
  else if (gallery.value && e.key === 'ArrowRight') emit('next')
}

function reset(): void {
  scale.value = 1
  rotation.value = 0
  tx.value = 0
  ty.value = 0
}

function zoomBy(delta: number): void {
  scale.value = Math.min(5, Math.max(0.2, Math.round((scale.value + delta) * 10) / 10))
}

function onWheel(e: WheelEvent): void {
  e.preventDefault()
  zoomBy(e.deltaY < 0 ? 0.2 : -0.2)
}

function onDoubleClick(): void {
  if (atOrigin.value) scale.value = 2
  else reset()
}

// ---------- 拖拽平移 + 双指捏合缩放（Pointer Events，捕获指针防丢） ----------

let dragStartX = 0
let dragStartY = 0
let originTx = 0
let originTy = 0

/** 活跃触点（捏合需要 ≥2 指） */
const activePointers = new Map<number, { x: number; y: number }>()
/** 捏合起始快照：初始两指距 / 起始缩放 / 起始中点与平移 */
let pinchStart: { dist: number; scale: number; midX: number; midY: number; tx: number; ty: number } | null =
  null

function pointerDist(): number {
  const pts = [...activePointers.values()]
  return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
}

function pointerMid(): { x: number; y: number } {
  const pts = [...activePointers.values()]
  return { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2 }
}

function onPointerDown(e: PointerEvent): void {
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  if (activePointers.size === 2) {
    // 进入捏合：停掉单指拖拽
    dragging.value = false
    const mid = pointerMid()
    pinchStart = {
      dist: pointerDist(),
      scale: scale.value,
      midX: mid.x,
      midY: mid.y,
      tx: tx.value,
      ty: ty.value,
    }
    return
  }
  if (e.button !== 0) return
  dragging.value = true
  dragStartX = e.clientX
  dragStartY = e.clientY
  originTx = tx.value
  originTy = ty.value
}

function onPointerMove(e: PointerEvent): void {
  if (activePointers.has(e.pointerId)) {
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
  }
  // 双指捏合：按两指距离比缩放 + 中点位移平移
  if (activePointers.size >= 2 && pinchStart) {
    const mid = pointerMid()
    const ratio = pinchStart.dist > 0 ? pointerDist() / pinchStart.dist : 1
    scale.value = Math.min(5, Math.max(0.2, Math.round(pinchStart.scale * ratio * 10) / 10))
    tx.value = pinchStart.tx + (mid.x - pinchStart.midX)
    ty.value = pinchStart.ty + (mid.y - pinchStart.midY)
    return
  }
  if (!dragging.value) return
  tx.value = originTx + e.clientX - dragStartX
  ty.value = originTy + e.clientY - dragStartY
}

function onPointerUp(e: PointerEvent): void {
  activePointers.delete(e.pointerId)
  if (activePointers.size < 2) pinchStart = null
  if (activePointers.size === 1) {
    // 一指抬起：剩余手指无缝接回单指拖拽
    dragging.value = true
    const [p] = [...activePointers.values()]
    dragStartX = p.x
    dragStartY = p.y
    originTx = tx.value
    originTy = ty.value
  } else if (activePointers.size === 0) {
    dragging.value = false
  }
}

function download(): void {
  const a = document.createElement('a')
  a.href = props.url
  a.download = props.name
  document.body.appendChild(a)
  a.click()
  a.remove()
}

// ---------- 复制图片到剪贴板（png 位图，可随处粘贴） ----------

const copyState = ref<'idle' | 'busy' | 'done'>('idle')
let copyResetTimer: ReturnType<typeof setTimeout> | null = null

onBeforeUnmount(() => {
  if (copyResetTimer !== null) clearTimeout(copyResetTimer)
})

async function copyImage(): Promise<void> {
  if (copyState.value !== 'idle') return
  copyState.value = 'busy'
  const ok = await copyUrlAsPng(props.url)
  copyState.value = ok ? 'done' : 'idle'
  if (copyResetTimer !== null) clearTimeout(copyResetTimer)
  if (ok) copyResetTimer = setTimeout(() => (copyState.value = 'idle'), 1500)
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

/** 相册翻页（index 变化）时还原缩放 / 旋转 / 平移；同图升级原图（index 不变）不打断当前查看状态 */
watch(
  () => props.index,
  () => reset(),
)
</script>

<template>
  <div
    class="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
    role="dialog"
    aria-label="图片预览"
    @click.self="emit('close')"
  >
    <img
      :src="url"
      :alt="name"
      class="max-h-[88vh] max-w-[92vw] touch-none select-none rounded-xl object-contain shadow-card"
      :style="{ transform, cursor: dragging ? 'grabbing' : 'grab' }"
      draggable="false"
      @wheel="onWheel"
      @dblclick="onDoubleClick"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
    />

    <!-- 相册切换（← →） -->
    <button
      v-if="gallery"
      type="button"
      class="absolute left-3 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
      aria-label="上一张"
      title="上一张（←）"
      @click="emit('prev')"
    >
      <ChevronLeft class="size-6" />
    </button>
    <button
      v-if="gallery"
      type="button"
      class="absolute right-3 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
      aria-label="下一张"
      title="下一张（→）"
      @click="emit('next')"
    >
      <ChevronRight class="size-6" />
    </button>

    <!-- 工具条 -->
    <div class="absolute right-4 top-4 flex items-center gap-2">
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        aria-label="放大"
        title="放大"
        @click="zoomBy(0.2)"
      >
        <ZoomIn class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        aria-label="缩小"
        title="缩小"
        @click="zoomBy(-0.2)"
      >
        <ZoomOut class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        aria-label="旋转"
        title="旋转 90°"
        @click="rotation += 90"
      >
        <RotateCw class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        :aria-label="atOrigin ? '放大到 200%' : '还原'"
        :title="atOrigin ? '放大到 200%' : '还原'"
        @click="onDoubleClick()"
      >
        <Maximize class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        :aria-label="copyState === 'done' ? '已复制到剪贴板' : '复制图片'"
        :title="copyState === 'done' ? '已复制到剪贴板' : '复制图片'"
        :disabled="copyState === 'busy'"
        @click="copyImage()"
      >
        <Check v-if="copyState === 'done'" class="size-5 text-emerald-400" />
        <LoaderCircle v-else-if="copyState === 'busy'" class="size-5 animate-spin" />
        <Copy v-else class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        aria-label="下载原图"
        title="下载原图"
        @click="download()"
      >
        <Download class="size-5" />
      </button>
      <button
        type="button"
        class="grid size-10 place-items-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/25"
        aria-label="关闭预览"
        @click="emit('close')"
      >
        <X class="size-5" />
      </button>
    </div>

    <!-- 相册缩略图胶带条：点击直达任意一张，当前项高亮并自动居中 -->
    <div
      v-if="gallery && events && events.length > 1"
      ref="stripEl"
      class="absolute bottom-11 left-1/2 flex max-w-[92vw] -translate-x-1/2 items-center gap-1.5 overflow-x-auto rounded-full bg-white/10 px-2 py-1.5 backdrop-blur-sm [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      aria-label="相册缩略图"
    >
      <button
        v-for="(ev, i) in events"
        :key="ev.event_id"
        type="button"
        :data-thumb="i"
        class="size-10 shrink-0 overflow-hidden rounded-lg bg-white/15 transition-shadow"
        :class="i === stripActive ? 'ring-2 ring-washi-yellow ring-offset-1 ring-offset-black/60' : 'opacity-70 hover:opacity-100'"
        :aria-label="`查看第 ${i + 1} 张`"
        :aria-current="i === stripActive"
        @click="emit('jump', i)"
      >
        <img
          v-if="stripThumbs[ev.event_id]"
          :src="stripThumbs[ev.event_id]"
          :alt="`第 ${i + 1} 张缩略图`"
          class="size-full object-cover"
          draggable="false"
        />
      </button>
    </div>

    <p class="absolute bottom-4 left-1/2 max-w-[80vw] -translate-x-1/2 truncate font-hand text-xs text-white/70">
      {{ name }} · {{ Math.round(scale * 100) }}%<template v-if="gallery"> · {{ index }} / {{ total }}</template>
    </p>
  </div>
</template>
