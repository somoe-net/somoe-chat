<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import lottie, { type AnimationItem } from 'lottie-web'
import { loadLottieData } from '../utils/dotLottie'

const props = defineProps<{
  /** 表情名（不含扩展名） */
  name: string
  /** 渲染尺寸（正方形，px） */
  size?: number
}>()

const emit = defineEmits<{
  /** 动画数据加载并开始渲染后触发（海报 → 动画切换时机） */
  (e: 'ready'): void
}>()

const size = props.size ?? 64
const container = ref<HTMLDivElement | null>(null)
/** 动画实例：首次进入视口才 fetch + 加载，滚出视口暂停 */
let anim: AnimationItem | null = null
let loading = false
let observer: IntersectionObserver | null = null

function destroy(): void {
  anim?.destroy()
  anim = null
}

async function ensureLoaded(): Promise<void> {
  if (anim || loading || !container.value) return
  loading = true
  try {
    const data = await loadLottieData(props.name)
    if (!data || !container.value) return
    anim = lottie.loadAnimation({
      container: container.value,
      renderer: 'svg',
      loop: true,
      autoplay: true,
      animationData: data,
    })
    emit('ready')
  } catch {
    /* 加载失败保持占位 */
  } finally {
    loading = false
  }
}

onMounted(() => {
  if (!container.value) return
  observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          void ensureLoaded()
          anim?.play()
        } else {
          anim?.pause()
        }
      }
    },
    { rootMargin: '120px' },
  )
  observer.observe(container.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  observer = null
  destroy()
})
</script>

<template>
  <span
    class="lottie-face inline-block shrink-0"
    :style="{ width: `${size}px`, height: `${size}px` }"
    :aria-label="name"
  >
    <span ref="container" class="block size-full"></span>
  </span>
</template>

<style scoped>
.lottie-face :deep(svg) {
  width: 100%;
  height: 100%;
}
</style>
