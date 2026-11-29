import { createApp } from 'vue'
import { createRouter, createWebHistory } from 'vue-router'
import App from './App.vue'
import ChatView from './views/ChatView.vue'
import LoginView from './views/LoginView.vue'
import { matrix } from './lib/matrix/client'
import { initAppUpdate } from './composables/useAppUpdate'
import './style.css'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'chat', component: ChatView },
    { path: '/login', name: 'login', component: LoginView },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
})

// 路由守卫：未登录一律去登录页，已登录不回登录页
router.beforeEach((to) => {
  const authed = matrix.session.value !== null
  if (to.name !== 'login' && !authed) return { name: 'login' }
  if (to.name === 'login' && authed) return { name: 'chat' }
  return undefined
})

createApp(App).use(router).mount('#app')

// PWA：仅生产环境注册 Service Worker 并监听版本更新（可安装 + 基本离线壳 + 刷新焕新提示）
initAppUpdate()
