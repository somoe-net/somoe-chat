import { computed, ref, watch, watchEffect } from 'vue'

export type Theme = 'light' | 'dark'
export type ThemeMode = 'light' | 'dark' | 'system'

const STORAGE_KEY = 'somoe-chat-theme'
const AMOLED_KEY = 'somoe-chat-amoled'

function isThemeMode(v: string | null): v is ThemeMode {
  return v === 'light' || v === 'dark' || v === 'system'
}

function getInitialMode(): ThemeMode {
  const saved = localStorage.getItem(STORAGE_KEY)
  return isThemeMode(saved) ? saved : 'system'
}

/** 主题模式：手动选择（亮/暗）或跟随系统 */
const mode = ref<ThemeMode>(getInitialMode())

/** AMOLED 纯黑：暗色下把纸面换成纯黑系（省电护眼，亮色下无效果） */
const amoled = ref(localStorage.getItem(AMOLED_KEY) === '1')

/** 系统偏好（实时监听变化，跟随系统模式下即时切换） */
const prefersDark = ref(window.matchMedia('(prefers-color-scheme: dark)').matches)
window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  prefersDark.value = e.matches
})

/** 实际生效的主题：夜间自动暗色优先 > 模式 + 系统偏好推导 */
const theme = computed<Theme>(() => {
  if (nightDark.value && nightActive.value) return 'dark'
  return mode.value === 'system' ? (prefersDark.value ? 'dark' : 'light') : mode.value
})

// ---------- 夜间自动暗色（定时段自动切暗色，时段外回到外观设置） ----------

const NIGHT_KEY = 'somoe-chat-night-dark'
const NIGHT_START_KEY = 'somoe-chat-night-dark-start'
const NIGHT_END_KEY = 'somoe-chat-night-dark-end'

const nightDark = ref(localStorage.getItem(NIGHT_KEY) === '1')
const nightStart = ref(localStorage.getItem(NIGHT_START_KEY) ?? '19:00')
const nightEnd = ref(localStorage.getItem(NIGHT_END_KEY) ?? '07:00')

/** HH:MM → 当天分钟数（容错解析，非法输入归 0） */
function toMinutes(hhmm: string): number {
  const parts = hhmm.split(':')
  const h = Math.min(23, Math.max(0, Number(parts[0]) || 0))
  const m = parts.length > 1 ? Math.min(59, Math.max(0, Number(parts[1]) || 0)) : 0
  return h * 60 + m
}

/** 当前是否落在夜间时段（支持跨午夜，如 22:00→7:00） */
function inNightWindow(start: string, end: string): boolean {
  const now = new Date()
  const cur = now.getHours() * 60 + now.getMinutes()
  const s = toMinutes(start)
  const e = toMinutes(end)
  return s <= e ? cur >= s && cur < e : cur >= s || cur < e
}

const nightActive = ref(inNightWindow(nightStart.value, nightEnd.value))

/** 30s 心跳：跨过时段边界自动切换 */
setInterval(() => {
  nightActive.value = inNightWindow(nightStart.value, nightEnd.value)
}, 30000)

watch([nightStart, nightEnd], () => {
  nightActive.value = inNightWindow(nightStart.value, nightEnd.value)
})
watch(nightDark, (v) => localStorage.setItem(NIGHT_KEY, v ? '1' : '0'))
watch(nightStart, (v) => localStorage.setItem(NIGHT_START_KEY, v))
watch(nightEnd, (v) => localStorage.setItem(NIGHT_END_KEY, v))

/**
 * 按当前 DOM 状态与本地设置刷新浏览器主题色。
 * 主题风格（手账/纯色/圣诞）与 AMOLED 都会影响底色，切换时需重新同步。
 */
export function syncMetaThemeColor(): void {
  const dark = document.documentElement.classList.contains('dark')
  const raw = localStorage.getItem('somoe-chat-theme-style')
  // 缺省主题为圣诞（见 useAppSettings readThemeStyle）
  const style = raw === 'plain' || raw === 'journal' ? raw : 'christmas'
  const amoledOn = localStorage.getItem('somoe-chat-amoled') === '1'
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) return
  if (dark) {
    meta.content =
      style === 'plain' ? '#000000' : style === 'christmas' ? '#0f1713' : amoledOn ? '#000000' : '#141630'
  } else {
    meta.content =
      style === 'plain' ? '#ffffff' : style === 'christmas' ? '#fff7ef' : '#fff9f2'
  }
}

function applyTheme(t: Theme) {
  document.documentElement.classList.toggle('dark', t === 'dark')
  document.documentElement.dataset.amoled = amoled.value && t === 'dark' ? '1' : '0'
  syncMetaThemeColor()
}

applyTheme(theme.value)
watchEffect(() => applyTheme(theme.value))
watch(mode, (m) => localStorage.setItem(STORAGE_KEY, m))
watch(amoled, (v) => localStorage.setItem(AMOLED_KEY, v ? '1' : '0'))

export function useTheme() {
  const toggle = () => {
    mode.value = theme.value === 'dark' ? 'light' : 'dark'
  }
  return { mode, theme, toggle, amoled, nightDark, nightStart, nightEnd }
}
