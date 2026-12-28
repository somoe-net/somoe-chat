<script setup lang="ts">
/**
 * 节日氛围特效（Canvas 粒子，全屏装饰层，pointer-events-none）：
 * - 圣诞 / 年末（12-20 ~ 12-30）：飘雪
 * - 跨年（12-31 ~ 01-03）：彩带
 * - 情人节（02-13 ~ 02-15）：粉色花瓣
 * 设置 → 系统可整体关闭（useAppSettings.festiveEffects）。
 * 页面隐藏（document.hidden）时暂停 rAF，组件卸载清理全部监听。
 */
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useAppSettings } from '../composables/useAppSettings'

const { festiveEffects } = useAppSettings()

type EffectKind = 'snow' | 'confetti' | 'petal'

interface Particle {
  x: number
  y: number
  size: number
  /** 下落速度（px/frame） */
  vy: number
  /** 水平漂移（px/frame，含正负） */
  vx: number
  /** 摆动相位 / 旋转角 */
  phase: number
  /** 相位步进 / 旋转速度 */
  spin: number
  /** 0-1 透明度 */
  alpha: number
  /** confetti / petal 配色 */
  color: string
}

const CONFETTI_COLORS = ['#ff9d76', '#f79fc4', '#ffd98e', '#8fdcbd', '#b9a3f5', '#8fb7ff']
const PETAL_COLORS = ['#f9c8d9', '#f79fc4', '#ffd6e4']

/** 今天处于哪个特效窗口（MM-DD；跨年窗口跨年边界直接判断日期） */
function effectOfToday(): EffectKind | null {
  const now = new Date()
  const md = (now.getMonth() + 1) * 100 + now.getDate()
  if (md >= 1220 && md <= 1230) return 'snow'
  if (md >= 1231 || md <= 103) return 'confetti'
  if (md >= 213 && md <= 215) return 'petal'
  return null
}

const canvasRef = ref<HTMLCanvasElement | null>(null)
let ctx: CanvasRenderingContext2D | null = null
let rafId = 0
let particles: Particle[] = []
let running = false
let kind: EffectKind | null = null

function makeParticle(w: number, h: number, k: EffectKind, initial: boolean): Particle {
  const base: Particle = {
    x: Math.random() * w,
    y: initial ? Math.random() * h : -20,
    size: 0,
    vy: 1,
    vx: 0,
    phase: Math.random() * Math.PI * 2,
    spin: 0.02 + Math.random() * 0.06,
    alpha: 0.5 + Math.random() * 0.5,
    color: '',
  }
  if (k === 'snow') {
    base.size = 2 + Math.random() * 3.5
    base.vy = 0.5 + Math.random() * 1.1
    base.vx = 0
  } else if (k === 'confetti') {
    base.size = 4 + Math.random() * 5
    base.vy = 1.2 + Math.random() * 2.2
    base.vx = (Math.random() - 0.5) * 1.6
    base.color = CONFETTI_COLORS[Math.floor(Math.random() * CONFETTI_COLORS.length)]!
  } else {
    base.size = 4 + Math.random() * 4
    base.vy = 0.7 + Math.random() * 1.2
    base.vx = 0.4 + Math.random() * 0.8
    base.color = PETAL_COLORS[Math.floor(Math.random() * PETAL_COLORS.length)]!
  }
  return base
}

function resizeCanvas(): void {
  const canvas = canvasRef.value
  if (!canvas) return
  canvas.width = window.innerWidth
  canvas.height = window.innerHeight
  if (kind !== null) {
    // 尺寸变化后按新窗口面积重建粒子
    seedParticles(true)
  }
}

/** 按窗口面积播种粒子（initial = 首次铺满屏幕；之后从顶部入场） */
function seedParticles(initial: boolean): void {
  const w = window.innerWidth
  const h = window.innerHeight
  const k = kind
  if (k === null) {
    particles = []
    return
  }
  const target = Math.min(120, Math.max(40, Math.floor((w * h) / 16000)))
  particles = []
  for (let i = 0; i < target; i++) {
    particles.push(makeParticle(w, h, k, initial))
  }
}

function tick(): void {
  if (!running) return
  const ctx2 = ctx
  const canvas = canvasRef.value
  if (!ctx2 || !canvas || kind === null) {
    rafId = requestAnimationFrame(tick)
    return
  }
  ctx2.clearRect(0, 0, canvas.width, canvas.height)
  const w = canvas.width
  const h = canvas.height
  for (const p of particles) {
    p.phase += p.spin
    if (kind === 'snow') {
      p.x += Math.sin(p.phase) * 0.8
      p.y += p.vy
    } else {
      p.x += p.vx + Math.sin(p.phase) * 0.5
      p.y += p.vy
    }
    if (p.y > h + 24 || p.x < -24 || p.x > w + 24) {
      Object.assign(p, makeParticle(w, h, kind, false))
      continue
    }
    ctx2.globalAlpha = p.alpha
    if (kind === 'snow') {
      ctx2.fillStyle = '#ffffff'
      ctx2.beginPath()
      ctx2.arc(p.x, p.y, p.size, 0, Math.PI * 2)
      ctx2.fill()
    } else if (kind === 'confetti') {
      ctx2.save()
      ctx2.translate(p.x, p.y)
      ctx2.rotate(p.phase)
      ctx2.fillStyle = p.color
      ctx2.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2)
      ctx2.restore()
    } else {
      ctx2.save()
      ctx2.translate(p.x, p.y)
      ctx2.rotate(p.phase)
      ctx2.fillStyle = p.color
      ctx2.beginPath()
      ctx2.ellipse(0, 0, p.size, p.size * 0.55, 0, 0, Math.PI * 2)
      ctx2.fill()
      ctx2.restore()
    }
  }
  ctx2.globalAlpha = 1
  rafId = requestAnimationFrame(tick)
}

function start(): void {
  if (running) return
  running = true
  rafId = requestAnimationFrame(tick)
}

function stop(): void {
  running = false
  cancelAnimationFrame(rafId)
}

function evaluate(): void {
  const k = effectOfToday()
  kind = k
  if (k === null || !festiveEffects.value) {
    stop()
    particles = []
    const canvas = canvasRef.value
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height)
    return
  }
  seedParticles(true)
  if (!document.hidden) start()
}

function onVisibility(): void {
  if (kind === null || !festiveEffects.value) return
  if (document.hidden) stop()
  else start()
}

let dayTimer: ReturnType<typeof setInterval> | null = null

onMounted(() => {
  const canvas = canvasRef.value
  if (canvas) ctx = canvas.getContext('2d')
  // 先按视口初始化画布位图尺寸（否则停留在 300×150 默认值，粒子只在左上角一小片）
  resizeCanvas()
  window.addEventListener('resize', resizeCanvas)
  document.addEventListener('visibilitychange', onVisibility)
  // 每小时复查一次（跨过午夜换特效窗口；开关关闭时保持静默）
  dayTimer = setInterval(evaluate, 3_600_000)
  evaluate()
})

onBeforeUnmount(() => {
  stop()
  window.removeEventListener('resize', resizeCanvas)
  document.removeEventListener('visibilitychange', onVisibility)
  if (dayTimer !== null) clearInterval(dayTimer)
})

watch(festiveEffects, () => evaluate())
</script>

<template>
  <canvas
    ref="canvasRef"
    class="pointer-events-none fixed inset-0 z-[70] h-full w-full"
    aria-hidden="true"
  ></canvas>
</template>
