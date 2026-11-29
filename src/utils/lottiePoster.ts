import lottie, { type AnimationItem } from 'lottie-web'
import { loadLottieData } from './dotLottie'

/**
 * 渲染 Lottie 首帧为 PNG Blob：
 * 发送动态表情时作为 m.sticker 事件的静态预览图上传，
 * 让不支持 Lottie 的客户端（Element 等）也能看到静态表情。
 * 数据走统一加载入口（dotlottie 优先，裸 JSON 回退）。
 */
export async function renderLottiePoster(name: string, size = 256): Promise<Blob | null> {
  const data = await loadLottieData(name)
  return renderPosterFromData(data, size)
}

/** 通用：animationData → 首帧 PNG Blob */
export async function renderPosterFromData(data: unknown, size = 256): Promise<Blob | null> {
  if (!data) return null
  let anim: AnimationItem | null = null
  try {
    const canvas = document.createElement('canvas')
    canvas.width = size
    canvas.height = size
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    anim = lottie.loadAnimation({
      container: canvas,
      renderer: 'canvas',
      loop: false,
      autoplay: false,
      animationData: data,
      rendererSettings: { context: ctx },
    })
    // DOMLoaded 兜底超时：个别资源加载异常时不至于卡住发送
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, 3000)
      anim!.addEventListener('DOMLoaded', () => {
        window.clearTimeout(timer)
        resolve()
      })
    })
    anim.goToAndStop(0, true)
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'))
  } catch {
    return null
  } finally {
    anim?.destroy()
  }
}
