/**
 * PWA 版本更新检测：注册 Service Worker（仅生产）并监听新版本就绪，
 * 通过 appUpdateAvailable 通知 UI 弹「刷新焕新」提示条。
 */
import { ref } from 'vue'

/** 生产环境检测到新版本 Service Worker 已就绪，等待用户刷新 */
export const appUpdateAvailable = ref(false)

/** 注册 Service Worker 并监听版本更新（main.ts 调用，仅 PROD 生效） */
export function initAppUpdate(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  window.addEventListener('load', () => {
    void navigator.serviceWorker
      .register('/sw.js')
      .then((reg) => {
        // 每 30 分钟检查一次更新；页面重新可见时也检查
        window.setInterval(() => void reg.update(), 30 * 60 * 1000)
        document.addEventListener('visibilitychange', () => {
          if (!document.hidden) void reg.update()
        })
        reg.addEventListener('updatefound', () => {
          const worker = reg.installing
          if (!worker) return
          worker.addEventListener('statechange', () => {
            // installed 且已有旧 SW 在控制页面 → 新版本就绪
            if (worker.state === 'installed' && navigator.serviceWorker.controller) {
              appUpdateAvailable.value = true
            }
          })
        })
      })
      .catch(() => {
        /* SW 注册失败不致命，静默 */
      })
  })
}
