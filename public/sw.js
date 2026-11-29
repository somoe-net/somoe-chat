/*
 * somoe chat 基础 Service Worker（仅生产环境注册）
 * 策略：
 *  - 页面导航：网络优先，离线回退到缓存的壳页面
 *  - /assets/（Vite 哈希产物，不可变）：缓存优先
 *  - 其余请求：直接透传（API / 媒体走 chat.gbk.ink 跨域，不经过这里）
 * 发版后如需强制清理旧缓存，把 VERSION 改成新值即可。
 */
const VERSION = 'v1'
const SHELL_CACHE = `somoe-chat-shell-${VERSION}`
const ASSET_CACHE = `somoe-chat-assets-${VERSION}`
const KNOWN_CACHES = [SHELL_CACHE, ASSET_CACHE]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(['/', '/manifest.webmanifest']))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => !KNOWN_CACHES.includes(k)).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // 页面导航：网络优先，离线时回退到缓存的壳
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const copy = res.clone()
          void caches.open(SHELL_CACHE).then((cache) => cache.put('/', copy))
          return res
        })
        .catch(() =>
          caches.match('/').then((hit) => hit || caches.match('/index.html')),
        ),
    )
    return
  }

  // Vite 哈希产物：不可变，缓存优先
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        (hit) =>
          hit ||
          fetch(request).then((res) => {
            const copy = res.clone()
            void caches.open(ASSET_CACHE).then((cache) => cache.put(request, copy))
            return res
          }),
      ),
    )
  }
})
