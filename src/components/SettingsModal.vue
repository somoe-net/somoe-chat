<script setup lang="ts">
import { computed, onMounted, ref, type Component } from 'vue'
import {
  Bell,
  Bomb,
  Camera,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Code,
  Download,
  ExternalLink,
  Globe,
  Home,
  KeyRound,
  LoaderCircle,
  Lock,
  LogOut,
  Mail,
  MailPlus,
  Monitor,
  Moon,
  Palette,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  Server,
  ShieldCheck,
  Sun,
  Upload,
  User,
  X,
} from '@lucide/vue'
import type { DeviceInfo, ThreepidInfo } from '../lib/matrix/types'
import { MatrixApiError } from '../lib/matrix/api'
import { matrix, type NotifySoundStyle } from '../lib/matrix/client'
import { appAuthor, chatConfig } from '../config/chat.config'
import { useTheme } from '../composables/useTheme'
import { useAppSettings, MSG_FONT_MIN, MSG_FONT_MAX, type AccentChoice, type ThemeStyle, type UiFont, type UiWeight } from '../composables/useAppSettings'
import { useAppLock } from '../composables/useAppLock'
import {
  importLocalStickerPack,
  localStickerPacks,
  LOCAL_PACK_MAX_IMAGES,
  LOCAL_PACK_MAX_PACKS,
  removeLocalStickerPack,
  renameLocalStickerPack,
} from '../lib/localStickerPacks'
import { clock24h, setClock24h } from '../utils/format'
import UserAvatar from './UserAvatar.vue'
import ToggleSwitch from './ToggleSwitch.vue'
import RendezvousScannerModal from './RendezvousScannerModal.vue'

const emit = defineEmits<{
  (e: 'close'): void
}>()

type Tab = 'profile' | 'appearance' | 'system' | 'notifications' | 'security' | 'sessions' | 'about'

const tab = ref<Tab>('profile')

/** 左侧菜单定义：key + 标签 + 图标 + 分区说明（右栏标题下的辅助文字） */
interface TabDef {
  key: Tab
  label: string
  description: string
  icon: Component
}

const tabs: TabDef[] = [
  { key: 'profile', label: '资料', description: '昵称、头像与个人名片', icon: User },
  { key: 'appearance', label: '外观', description: '主题风格、字体与聊天背景', icon: Palette },
  { key: 'system', label: '系统', description: '显示、输入与通用偏好', icon: Monitor },
  { key: 'notifications', label: '通知', description: '提醒方式与免打扰', icon: Bell },
  { key: 'security', label: '账号安全', description: '应用锁与安全选项', icon: KeyRound },
  { key: 'sessions', label: '会话', description: '登录设备与远端登出', icon: ShieldCheck },
  { key: 'about', label: '关于', description: '版本信息与项目说明', icon: Server },
]

/** 当前分区（右栏标题 + 说明） */
const activeTab = computed(() => tabs.find((t) => t.key === tab.value) ?? tabs[0]!)

// ---------- 系统设置：外观 / 显示 ----------

const { theme, mode, nightDark, nightStart, nightEnd, amoled } = useTheme()
const { edgeToEdge, fullscreen, setFullscreen, msgFontSize, chatWidth, uiScale, chatBackground, customChatBg, setCustomChatBg, clearCustomChatBg, compactMode, urlPreviews, lxShareRender, confirmLinks, enterToSend, messageActionsMode, privacyPreview, festiveEffects, accentChoice, accentEnabled, themeStyle, uiFont, uiWeight, roomInfoStyle, federatedStickersEnabled, edgeHighlight } =
  useAppSettings()

// ---------- 表情包：用户导入（本机 IndexedDB，不内置任何表情包数据） ----------

const stickerPackInput = ref<HTMLInputElement | null>(null)
const stickerPackNameInput = ref('')
const stickerPackBusy = ref(false)
const stickerPackMsg = ref('')
const stickerPackError = ref(false)

const localStickerImageCount = computed(() =>
  localStickerPacks.value.reduce((sum, p) => sum + p.images.length, 0),
)

async function onStickerPackPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length === 0 || stickerPackBusy.value) return
  stickerPackBusy.value = true
  stickerPackMsg.value = ''
  stickerPackError.value = false
  try {
    const pack = await importLocalStickerPack(files, stickerPackNameInput.value)
    stickerPackNameInput.value = ''
    stickerPackMsg.value = `已导入「${pack.name}」（${pack.images.length} 张）`
  } catch (err) {
    stickerPackError.value = true
    stickerPackMsg.value = err instanceof Error && err.message ? err.message : '导入失败，请重试'
  } finally {
    stickerPackBusy.value = false
  }
}

async function onRenameStickerPack(id: string, e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const pack = localStickerPacks.value.find((p) => p.id === id)
  stickerPackMsg.value = ''
  stickerPackError.value = false
  try {
    await renameLocalStickerPack(id, input.value)
    stickerPackMsg.value = '已重命名'
  } catch (err) {
    if (pack) input.value = pack.name
    stickerPackError.value = true
    stickerPackMsg.value = err instanceof Error && err.message ? err.message : '重命名失败'
  }
}

async function onRemoveStickerPack(id: string): Promise<void> {
  if (stickerPackBusy.value) return
  stickerPackBusy.value = true
  stickerPackMsg.value = ''
  stickerPackError.value = false
  try {
    await removeLocalStickerPack(id)
    stickerPackMsg.value = '已删除表情包'
  } catch (err) {
    stickerPackError.value = true
    stickerPackMsg.value = err instanceof Error && err.message ? err.message : '删除失败，请重试'
  } finally {
    stickerPackBusy.value = false
  }
}

/** 界面缩放档位（与 useAppSettings 的 UiScale 保持一致） */
const uiScaleOptions = ['0.8', '0.85', '0.95', '1', '1.05', '1.1', '1.25', '1.35'] as const

/** 强调色色板（和纸色板替换全站 accent，亮暗各自适配；swatch 显示亮色值） */
interface AccentSwatch {
  key: AccentChoice
  label: string
  color: string
}

const ACCENT_SWATCHES: AccentSwatch[] = [
  { key: 'default', label: '蜜桃橘', color: '#ff9d76' },
  { key: 'coral', label: '珊瑚', color: '#ff7a6b' },
  { key: 'rose', label: '玫红', color: '#f26d9d' },
  { key: 'sakura', label: '樱粉', color: '#f78fc9' },
  { key: 'grape', label: '葡萄', color: '#9d7bf2' },
  { key: 'ocean', label: '海空', color: '#4f9cf9' },
  { key: 'matcha', label: '抹茶', color: '#3fbf87' },
  { key: 'sunset', label: '落日', color: '#ff9345' },
]

/** 明暗模式（跟随 = 按设备偏好自动切换） */
const themeModeOptions: Array<{ key: 'light' | 'dark' | 'system'; label: string; icon: Component }> = [
  { key: 'light', label: '亮', icon: Sun },
  { key: 'dark', label: '暗', icon: Moon },
  { key: 'system', label: '跟随', icon: Monitor },
]

/** 主题风格选项（纯文字卡片：名称 + 一句配色说明，点选即时生效） */
interface ThemeStyleOption {
  key: ThemeStyle
  label: string
  hint: string
}

const themeStyleOptions: ThemeStyleOption[] = [
  { key: 'journal', label: '手账', hint: '奶油纸 · 夜星' },
  { key: 'plain', label: '纯色', hint: '纯白 · 纯黑' },
  { key: 'christmas', label: '圣诞', hint: '暖纸 · 松夜' },
]

/** 界面字体选项（卡片按对应字体实时预览；鸿蒙字体不移植，中文回退系统字体） */
interface UiFontOption {
  key: UiFont
  label: string
  hint: string
  className: string
}

const uiFontOptions: UiFontOption[] = [
  { key: 'system', label: '系统默认', hint: '跟随设备', className: 'font-ui-system' },
  { key: 'kuaile', label: '站酷快乐体', hint: '手写圆润', className: 'font-ui-kuaile' },
  { key: 'inter', label: 'Inter', hint: '西文无衬线', className: 'font-ui-inter' },
]

/** 界面字重档位（body 继承，标题/按钮同步跟随） */
const uiWeightOptions: Array<{ key: UiWeight; label: string }> = [
  { key: '300', label: '细' },
  { key: '400', label: '常规' },
  { key: '500', label: '中粗' },
  { key: '600', label: '加粗' },
]

// ---------- 应用锁（PIN） ----------

const { pinHash, setPin, tryUnlock, clearPin, lockNow } = useAppLock()

/** PIN 表单步骤：off 关闭态 / setup 设置新 PIN / change-old 验证旧 PIN（改）/ disable-old 验证旧 PIN（关） */
type PinStep = 'off' | 'setup' | 'change-old' | 'disable-old'

const pinMode = ref<PinStep>('off')
const pinOld = ref('')
const pinNew = ref('')
const pinNew2 = ref('')
const pinError = ref('')
const pinBusy = ref(false)

/** setup 步骤标题：开启 or 修改 */
const pinSetupTitle = computed(() => (pinHash.value === '' ? '设置应用锁 PIN' : '设置新 PIN'))

function resetPinForm(): void {
  pinMode.value = 'off'
  pinOld.value = ''
  pinNew.value = ''
  pinNew2.value = ''
  pinError.value = ''
}

/** 保存新 PIN（开启 / 修改共用） */
async function onPinSave(): Promise<void> {
  if (pinBusy.value) return
  pinError.value = ''
  if (!/^\d{4,6}$/.test(pinNew.value)) {
    pinError.value = 'PIN 需为 4-6 位数字'
    return
  }
  if (pinNew.value !== pinNew2.value) {
    pinError.value = '两次输入不一致'
    return
  }
  pinBusy.value = true
  const ok = await setPin(pinNew.value)
  pinBusy.value = false
  if (ok) resetPinForm()
  else pinError.value = '保存失败，请重试'
}

/** 验证旧 PIN 后进入下一步（next='setup' 改 PIN；next='disable' 关闭应用锁） */
async function onPinVerifyOld(next: 'setup' | 'disable'): Promise<void> {
  if (pinBusy.value) return
  pinError.value = ''
  pinBusy.value = true
  const ok = await tryUnlock(pinOld.value)
  pinBusy.value = false
  if (!ok) {
    pinError.value = '当前 PIN 不正确'
    return
  }
  if (next === 'disable') {
    clearPin()
    resetPinForm()
  } else {
    pinMode.value = 'setup'
    pinOld.value = ''
    pinNew.value = ''
    pinNew2.value = ''
  }
}

/** 聊天背景选项（和纸纹理 + 自定义图片） */
interface BgOption {
  key: typeof chatBackground.value
  label: string
}

const bgOptions: BgOption[] = [
  { key: 'plain', label: '素纸' },
  { key: 'grid', label: '方格' },
  { key: 'dots', label: '点阵' },
  { key: 'waves', label: '鳞纹' },
  { key: 'blossom', label: '落樱' },
  { key: 'custom', label: '自定义' },
]

/** 点背景选项：自定义还没图时直接打开文件选择 */
function onBgPick(key: typeof chatBackground.value): void {
  if (key === 'custom' && !customChatBg.value) {
    bgFileRef.value?.click()
    return
  }
  chatBackground.value = key
}

// ---------- 自定义聊天背景图：本地图片压缩后存 localStorage（dataURL） ----------

const bgFileRef = ref<HTMLInputElement | null>(null)
const bgUploadMsg = ref('')

/** dataURL 长度上限（localStorage 单键 ~5MB，留余量） */
const BG_MAX_DATAURL = 4_800_000

/** 压缩上传：最长边 1440px、JPEG；超限时逐级提高压缩率，仍超限提示换图 */
async function onBgFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  bgUploadMsg.value = ''
  if (!file) return
  if (!file.type.startsWith('image/')) {
    bgUploadMsg.value = '只能上传图片哦'
    return
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => reject(new Error('decode fail'))
      im.src = url
    })
    const max = 1440
    const scale = Math.min(1, max / Math.max(img.width, img.height))
    const w = Math.max(1, Math.round(img.width * scale))
    const h = Math.max(1, Math.round(img.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.drawImage(img, 0, 0, w, h)
    let data = canvas.toDataURL('image/jpeg', 0.82)
    for (let q = 0.72; data.length > BG_MAX_DATAURL && q >= 0.4; q -= 0.12) {
      data = canvas.toDataURL('image/jpeg', q)
    }
    if (data.length > BG_MAX_DATAURL) {
      bgUploadMsg.value = '这张图压不下去（超出本地存储上限），换一张试试'
      return
    }
    if (!setCustomChatBg(data)) {
      bgUploadMsg.value = '保存失败：浏览器本地存储空间不足'
      return
    }
    chatBackground.value = 'custom'
  } catch {
    bgUploadMsg.value = '图片读取失败，换一张试试'
  } finally {
    URL.revokeObjectURL(url)
  }
}

// ---------- 设置备份：导出 / 导入 localStorage 里的偏好（不含登录凭据） ----------

/** 备份文件结构 */
interface SettingsBackup {
  app: 'somoe-chat'
  version: number
  exportedAt: number
  entries: Record<string, string>
}

/** 绝不导出的键：登录凭据 */
const BACKUP_EXCLUDE_KEYS = new Set(['somoe-chat-session'])
/** 只备份本应用的键（somoe-chat- 前缀；同源部署的其它应用键不掺进来） */
const BACKUP_KEY_PREFIX = 'somoe-chat-'

const importInputRef = ref<HTMLInputElement | null>(null)
const importMsg = ref('')
const importOk = ref(false)

/** 导出全部偏好为 JSON 文件（主题、通知、隐私、房间分组折叠、草稿等本地设置） */
function exportSettings(): void {
  const entries: Record<string, string> = {}
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)
    if (!k || !k.startsWith(BACKUP_KEY_PREFIX) || BACKUP_EXCLUDE_KEYS.has(k)) continue
    const v = localStorage.getItem(k)
    if (v !== null) entries[k] = v
  }
  const backup: SettingsBackup = {
    app: 'somoe-chat',
    version: 1,
    exportedAt: Date.now(),
    entries,
  }
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  const a = document.createElement('a')
  a.href = url
  a.download = `somoe-chat-backup-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}.json`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

/** 读取备份文件并写回本地（覆盖同名键；登录凭据不参与） */
async function onImportFile(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  importMsg.value = ''
  importOk.value = false
  if (!file) return
  try {
    const data = JSON.parse(await file.text()) as Partial<SettingsBackup>
    if (data.app !== 'somoe-chat' || !data.entries || typeof data.entries !== 'object') {
      importMsg.value = '这不是 somoe-chat 的备份文件'
      return
    }
    let count = 0
    for (const k of Object.keys(data.entries)) {
      if (!k.startsWith(BACKUP_KEY_PREFIX) || BACKUP_EXCLUDE_KEYS.has(k)) continue
      const v = (data.entries as Record<string, unknown>)[k]
      if (typeof v !== 'string') continue
      localStorage.setItem(k, v)
      count++
    }
    importOk.value = count > 0
    importMsg.value =
      count > 0 ? `恢复了 ${count} 项本地设置，刷新页面后全部生效` : '备份里没有可恢复的设置'
  } catch {
    importMsg.value = '备份文件解析失败，请检查文件是否完整'
  }
}

/** 导入成功后的刷新入口（模板里拿不到 window） */
function reloadPage(): void {
  window.location.reload()
}

// ---------- 通知提示音（Web Audio 支持） ----------

const webAudioSupported = typeof AudioContext !== 'undefined'

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') emit('close')
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void matrix.loadServerVersions()
  void matrix.loadServerCapabilities()
  void loadMyFields()
  loadMyPresence()
})

function switchTab(t: Tab): void {
  tab.value = t
  if (t === 'profile') void loadMyFields()
  if (t === 'profile') loadMyPresence()
  if (t === 'sessions') void loadDevices()
  if (t === 'security') void loadEmails()
  if (t === 'about') void matrix.loadLocalUserCount()
}

// ---------- 资料 ----------

const myName = ref(matrix.displayName.value)
const nameSaved = ref(false)
const nameSaving = ref(false)
const nameError = ref('')
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarUploading = ref(false)

async function saveName(): Promise<void> {
  const name = myName.value.trim()
  if (!name || nameSaving.value) return
  nameSaving.value = true
  nameError.value = ''
  nameSaved.value = false
  try {
    await matrix.setDisplayName(name)
    nameSaved.value = true
    setTimeout(() => (nameSaved.value = false), 2000)
  } catch {
    nameError.value = '昵称保存失败，请重试'
  } finally {
    nameSaving.value = false
  }
}

async function onAvatarChosen(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  avatarUploading.value = true
  try {
    await matrix.setAvatarFromFile(file)
  } catch {
    /* ignore */
  } finally {
    avatarUploading.value = false
  }
}

// ---------- 在线状态（presence：在线/离开/隐身 + 状态文案） ----------

type PresenceMode = 'online' | 'unavailable' | 'offline'

const presenceMode = ref<PresenceMode>('online')
const presenceMsg = ref('')
const presenceSaving = ref(false)
const presenceSaved = ref(false)
const presenceError = ref('')

/** 打开资料页时回填当前状态（服务器记录优先，无则 online） */
function loadMyPresence(): void {
  const info = matrix.myPresence()
  if (info.presence === 'online' || info.presence === 'unavailable' || info.presence === 'offline') {
    presenceMode.value = info.presence
  }
  presenceMsg.value = info.statusMsg ?? ''
}

/** 在线状态选项 */
const PRESENCE_OPTIONS: Array<{ value: PresenceMode; label: string; hint: string }> = [
  { value: 'online', label: '在线', hint: '正常在线，别人能看到绿点' },
  { value: 'unavailable', label: '离开', hint: '挂机/忙碌，状态点变黄' },
  { value: 'offline', label: '隐身', hint: '不在线给别人看（消息照收）' },
]

async function savePresence(): Promise<void> {
  if (presenceSaving.value) return
  presenceSaving.value = true
  presenceError.value = ''
  presenceSaved.value = false
  try {
    await matrix.setPresence(presenceMode.value, presenceMsg.value.trim())
    presenceSaved.value = true
    setTimeout(() => (presenceSaved.value = false), 2000)
  } catch {
    presenceError.value = '状态保存失败，请重试'
  } finally {
    presenceSaving.value = false
  }
}

// ---------- 自定义资料字段（MSC4133，Matrix 1.16 扩展资料） ----------

/** 博客地址专用字段：有独立编辑入口，不进通用自定义字段列表 */
const BLOG_FIELD = 'blog.site.link'

/** 内置资料键：不进自定义字段列表（tz 的不稳定别名一并排除） */
const RESERVED_PROFILE_KEYS = new Set([
  'displayname',
  'avatar_url',
  'blurhash',
  'tz',
  'us.cloke.msc4175.tz',
  BLOG_FIELD,
])
/** 字段名规则：字母数字开头，可含 . _ -，≤ 64 字符 */
const FIELD_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i

const myFields = ref<Array<{ key: string; value: string }>>([])
const fieldsLoading = ref(false)
const fieldKeyInput = ref('')
const fieldValueInput = ref('')
const fieldBusy = ref(false)
const fieldError = ref('')
/** 正在改值的字段 */
const editingField = ref<string | null>(null)
const editingValue = ref('')

/** 拉取我的完整资料，筛出自定义字段（博客地址走专用输入框） */
async function loadMyFields(): Promise<void> {
  if (fieldsLoading.value) return
  fieldsLoading.value = true
  try {
    const profile = await matrix.getUserProfile(matrix.me.value)
    const blog = profile[BLOG_FIELD]
    blogUrl.value = typeof blog === 'string' ? blog : ''
    const custom: Array<{ key: string; value: string }> = []
    for (const [key, value] of Object.entries(profile)) {
      if (RESERVED_PROFILE_KEYS.has(key) || typeof value !== 'string' || value === '') continue
      custom.push({ key, value })
    }
    custom.sort((a, b) => a.key.localeCompare(b.key))
    myFields.value = custom
  } catch {
    myFields.value = []
  } finally {
    fieldsLoading.value = false
  }
}

// ---------- 博客地址（blog.site.link，名片上展示） ----------

const blogUrl = ref('')
const blogSaving = ref(false)
const blogSaved = ref(false)
const blogError = ref('')

/** 保存博客地址：留空则删除该字段；缺协议时自动补 https:// */
async function saveBlog(): Promise<void> {
  if (blogSaving.value) return
  const raw = blogUrl.value.trim()
  const url = raw === '' ? '' : /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  blogSaving.value = true
  blogError.value = ''
  blogSaved.value = false
  try {
    if (url === '') {
      await matrix.deleteProfileField(BLOG_FIELD)
    } else {
      if (url.length > 256) {
        blogError.value = '地址最长 256 字符'
        blogSaving.value = false
        return
      }
      await matrix.setProfileField(BLOG_FIELD, url)
      blogUrl.value = url
    }
    blogSaved.value = true
    setTimeout(() => (blogSaved.value = false), 2000)
  } catch (err) {
    blogError.value = err instanceof MatrixApiError ? `保存失败：${err.message}` : '保存失败，请重试'
  } finally {
    blogSaving.value = false
  }
}

/** 新增一个自定义字段 */
async function addField(): Promise<void> {
  const key = fieldKeyInput.value.trim()
  const value = fieldValueInput.value.trim()
  fieldError.value = ''
  if (!key || !value || fieldBusy.value) return
  if (!FIELD_NAME_RE.test(key)) {
    fieldError.value = '字段名只能用字母、数字、点、下划线和短横线（最长 64 字符）'
    return
  }
  if (RESERVED_PROFILE_KEYS.has(key.toLowerCase()) || myFields.value.some((f) => f.key === key)) {
    fieldError.value = '这个字段名是保留名或已存在'
    return
  }
  if (value.length > 256) {
    fieldError.value = '字段值最长 256 字符'
    return
  }
  fieldBusy.value = true
  try {
    await matrix.setProfileField(key, value)
    fieldKeyInput.value = ''
    fieldValueInput.value = ''
    await loadMyFields()
  } catch (err) {
    fieldError.value =
      err instanceof MatrixApiError ? `保存失败：${err.message}` : '保存失败，请重试'
  } finally {
    fieldBusy.value = false
  }
}

/** 删除自定义字段 */
async function removeField(key: string): Promise<void> {
  if (fieldBusy.value) return
  fieldBusy.value = true
  fieldError.value = ''
  try {
    await matrix.deleteProfileField(key)
    if (editingField.value === key) cancelFieldEdit()
    await loadMyFields()
  } catch {
    fieldError.value = '删除失败，请重试'
  } finally {
    fieldBusy.value = false
  }
}

function startFieldEdit(key: string, value: string): void {
  editingField.value = key
  editingValue.value = value
}

function cancelFieldEdit(): void {
  editingField.value = null
  editingValue.value = ''
}

/** 保存正在编辑的字段值 */
async function saveFieldEdit(): Promise<void> {
  const key = editingField.value
  const value = editingValue.value.trim()
  if (!key || !value || fieldBusy.value) return
  fieldBusy.value = true
  fieldError.value = ''
  try {
    await matrix.setProfileField(key, value)
    cancelFieldEdit()
    await loadMyFields()
  } catch (err) {
    fieldError.value =
      err instanceof MatrixApiError ? `保存失败：${err.message}` : '保存失败，请重试'
  } finally {
    fieldBusy.value = false
  }
}

// ---------- 账号安全 ----------

const oldPw = ref('')
const newPw = ref('')
const confirmPw = ref('')
const pwSaving = ref(false)
const pwError = ref('')
const pwSaved = ref(false)
/** 扫码登录新设备：打开相机扫描器全屏浮层 */
const qrScannerOpen = ref(false)
/** SSO 二次验证进行中：已打开 fallback 标签页，等用户完成 */
const ssoVerifying = ref(false)
/** 进行中的 UIA session 与新密码（SSO 验证流暂存） */
let pendingUiaaSession = ''
let pendingNewPw = ''

function onPwChanged(): void {
  pwSaved.value = true
  oldPw.value = ''
  newPw.value = ''
  confirmPw.value = ''
  setTimeout(() => (pwSaved.value = false), 3000)
}

async function changePassword(): Promise<void> {
  pwError.value = ''
  pwSaved.value = false
  if (!newPw.value) {
    pwError.value = '请填写新密码'
    return
  }
  if (newPw.value.length < 8) {
    pwError.value = '新密码至少 8 位'
    return
  }
  if (newPw.value !== confirmPw.value) {
    pwError.value = '两次输入的新密码不一致'
    return
  }
  if (pwSaving.value || ssoVerifying.value) return
  pwSaving.value = true
  try {
    const challenge = await matrix.getChangePasswordChallenge(newPw.value)
    if (challenge === null) {
      onPwChanged()
      return
    }
    const stages = challenge.flows.flatMap((f) => f.stages)
    const hasPasswordFlow = stages.includes('m.login.password')
    const hasSsoFlow = stages.includes('m.login.sso')
    if (oldPw.value && hasPasswordFlow) {
      if (!challenge.session) throw new Error('UIA session missing')
      await matrix.changePasswordWithPassword(challenge.session, oldPw.value, newPw.value)
      onPwChanged()
      return
    }
    if (hasSsoFlow && challenge.session) {
      // 认证登录的账号：新标签页打开认证中心完成二次验证
      pendingUiaaSession = challenge.session
      pendingNewPw = newPw.value
      ssoVerifying.value = true
      window.open(matrix.buildUiaaSsoFallbackUrl(challenge.session), '_blank')
      return
    }
    pwError.value = hasPasswordFlow ? '请输入当前密码' : '这个账号暂时无法在这里设置密码'
  } catch {
    pwError.value = '修改失败：密码不正确或服务器拒绝'
  } finally {
    pwSaving.value = false
  }
}

/** SSO 二次验证完成后确认提交 */
async function confirmSsoVerified(): Promise<void> {
  if (!pendingUiaaSession || pwSaving.value) return
  pwSaving.value = true
  pwError.value = ''
  try {
    await matrix.changePasswordConfirmSession(pendingUiaaSession, pendingNewPw)
    ssoVerifying.value = false
    pendingUiaaSession = ''
    pendingNewPw = ''
    onPwChanged()
  } catch {
    pwError.value = '还没有完成认证哦，去新打开的页面完成后再点一次'
  } finally {
    pwSaving.value = false
  }
}

function cancelSsoVerify(): void {
  ssoVerifying.value = false
  pendingUiaaSession = ''
  pendingNewPw = ''
  pwError.value = ''
}

// ---------- 会话管理 ----------

const devices = ref<DeviceInfo[]>([])
const devicesLoading = ref(false)
/** 正在下线的设备与密码输入 */
const removingId = ref<string | null>(null)
const removePw = ref('')
const removing = ref(false)

async function loadDevices(): Promise<void> {
  devicesLoading.value = true
  try {
    devices.value = await matrix.listDevices()
  } catch {
    devices.value = []
  } finally {
    devicesLoading.value = false
  }
}

function startRemove(deviceId: string): void {
  removingId.value = deviceId
  removePw.value = ''
}

async function confirmRemove(): Promise<void> {
  if (!removingId.value || !removePw.value || removing.value) return
  removing.value = true
  try {
    await matrix.logoutDevice(removingId.value, removePw.value)
    removingId.value = null
    removePw.value = ''
    await loadDevices()
  } catch {
    removePw.value = ''
  } finally {
    removing.value = false
  }
}

/** 设备改名（PUT /devices/{id}，无需 UIA） */
const renamingId = ref<string | null>(null)
const renameInput = ref('')
const renaming = ref(false)

function startRename(device: DeviceInfo): void {
  renamingId.value = device.device_id
  renameInput.value = device.display_name ?? ''
}

function cancelRename(): void {
  renamingId.value = null
  renameInput.value = ''
}

async function confirmRename(): Promise<void> {
  const id = renamingId.value
  const name = renameInput.value.trim()
  if (!id || !name || renaming.value) return
  renaming.value = true
  try {
    await matrix.renameDevice(id, name)
    cancelRename()
    await loadDevices()
  } catch {
    /* ignore：保留输入，用户可重试 */
  } finally {
    renaming.value = false
  }
}

// ---------- 邮箱绑定（3pid） ----------

const emails = ref<ThreepidInfo[]>([])
const emailsLoading = ref(false)
const removingEmail = ref<string | null>(null)

/**
 * 添加邮箱三步：requestToken（邮件 magic link）→ 用户点链接 → add（UIA：密码 / SSO fallback）；
 * 服务器未配置邮件发送时 requestToken 会报错，输入框旁给出容错提示
 */
const emailInput = ref('')
const emailStage = ref<'input' | 'sent'>('input')
const emailPending = ref<{ sid: string; clientSecret: string; email: string } | null>(null)
const emailPw = ref('')
const emailBusy = ref(false)
const emailError = ref('')
/** SSO 二次验证进行中：已打开 fallback 标签页，等用户完成（认证登录的账号绑定邮箱） */
const emailSsoVerifying = ref(false)
/** 邮箱绑定进行中的 UIA session（SSO 验证流暂存） */
let emailUiaaSession = ''

async function loadEmails(): Promise<void> {
  emailsLoading.value = true
  try {
    emails.value = await matrix.listEmails()
  } catch {
    emails.value = []
  } finally {
    emailsLoading.value = false
  }
}

async function sendEmailToken(): Promise<void> {
  const email = emailInput.value.trim()
  if (!email || emailBusy.value) return
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    emailError.value = '邮箱格式好像不太对'
    return
  }
  emailBusy.value = true
  emailError.value = ''
  try {
    const { sid, clientSecret } = await matrix.requestEmailToken(email)
    emailPending.value = { sid, clientSecret, email }
    emailStage.value = 'sent'
  } catch (err) {
    if (!(err instanceof MatrixApiError)) {
      emailError.value = '发送失败，请重试'
    } else if (err.errcode === 'M_THREEPID_IN_USE') {
      emailError.value =
        '这个邮箱已被本服务器的一个账号占用（一个邮箱只能绑一个账号）。如果那是你的其它账号——包括认证中心登录产生的账号——登录它、在 设置 → 账号安全 解绑邮箱后再来绑定；登录不了就去登录页用「忘记密码」凭这个邮箱找回。'
    } else if (err.errcode === 'M_THREEPID_DENIED') {
      emailError.value = '服务器还没有开通邮件服务，暂时无法发送验证邮件'
    } else {
      emailError.value = `发送失败：${err.message}`
    }
  } finally {
    emailBusy.value = false
  }
}

async function confirmEmailBind(): Promise<void> {
  const pending = emailPending.value
  if (!pending || emailBusy.value) return
  emailBusy.value = true
  emailError.value = ''
  try {
    const challenge = await matrix.getEmailBindChallenge(pending.sid, pending.clientSecret)
    if (challenge === null) {
      await onEmailBound()
      return
    }
    const stages = challenge.flows.flatMap((f) => f.stages)
    const hasPasswordFlow = stages.includes('m.login.password')
    const hasSsoFlow = stages.includes('m.login.sso')
    if (emailPw.value && hasPasswordFlow) {
      if (!challenge.session) throw new Error('UIA session missing')
      await matrix.confirmEmailWithPassword(
        challenge.session,
        emailPw.value,
        pending.sid,
        pending.clientSecret,
      )
      await onEmailBound()
      return
    }
    if (hasSsoFlow && challenge.session) {
      // 认证登录的账号：新标签页打开认证中心完成二次验证
      emailUiaaSession = challenge.session
      emailSsoVerifying.value = true
      window.open(matrix.buildUiaaSsoFallbackUrl(challenge.session), '_blank')
      return
    }
    emailError.value = hasPasswordFlow ? '请输入当前密码完成验证' : '这个账号暂时无法绑定邮箱'
  } catch (err) {
    emailError.value =
      err instanceof MatrixApiError
        ? `绑定失败：${err.message}`
        : '绑定失败，请确认已点击邮件里的验证链接'
  } finally {
    emailBusy.value = false
  }
}

/** SSO 二次验证完成后确认绑定 */
async function confirmEmailSsoVerified(): Promise<void> {
  const pending = emailPending.value
  if (!pending || !emailUiaaSession || emailBusy.value) return
  emailBusy.value = true
  emailError.value = ''
  try {
    await matrix.confirmEmailSsoSession(emailUiaaSession, pending.sid, pending.clientSecret)
    emailSsoVerifying.value = false
    emailUiaaSession = ''
    await onEmailBound()
  } catch {
    emailError.value = '还没有完成认证哦，去新打开的页面完成后再点一次'
  } finally {
    emailBusy.value = false
  }
}

function cancelEmailSsoVerify(): void {
  emailSsoVerifying.value = false
  emailUiaaSession = ''
  emailError.value = ''
}

/** 邮箱绑定成功后的收尾 */
async function onEmailBound(): Promise<void> {
  resetEmailFlow()
  await loadEmails()
}

function resetEmailFlow(): void {
  emailStage.value = 'input'
  emailPending.value = null
  emailInput.value = ''
  emailPw.value = ''
  emailError.value = ''
  emailSsoVerifying.value = false
  emailUiaaSession = ''
}

async function removeEmail(address: string): Promise<void> {
  if (removingEmail.value) return
  removingEmail.value = address
  try {
    await matrix.removeEmail(address)
    await loadEmails()
  } catch {
    /* ignore */
  } finally {
    removingEmail.value = null
  }
}

// ---------- 通知偏好（push rules） ----------

/** 有未读的房间数（通知页「全部已读」卡片提示用） */
const unreadRoomCount = computed(
  () =>
    matrix.sortedRooms.value.filter(
      (r) => r.notificationCount > 0 || r.highlightCount > 0,
    ).length,
)

/** 提醒开关公共执行器：串行化 + 失败提示 */
const notifyBusy = ref(false)
const notifyError = ref('')

async function runNotifyToggle(fn: () => Promise<void>): Promise<void> {
  if (notifyBusy.value) return
  notifyBusy.value = true
  notifyError.value = ''
  try {
    await fn()
  } catch {
    notifyError.value = '设置失败，请重试'
  } finally {
    notifyBusy.value = false
  }
}

function toggleDnd(on: boolean): void {
  void runNotifyToggle(() => matrix.setDndEnabled(on))
}

// ---------- 暂停提醒快捷档（勿扰 + 到期自动恢复） ----------

/** 快捷档：label + 时长；「明早 8 点」按当前时间算到下一个 08:00 */
const snoozePresets = computed(() => {
  const nextMorning = new Date()
  nextMorning.setHours(8, 0, 0, 0)
  if (nextMorning.getTime() <= Date.now()) nextMorning.setDate(nextMorning.getDate() + 1)
  return [
    { label: '1 小时', ms: 3600_000 },
    { label: '3 小时', ms: 3 * 3600_000 },
    { label: '到明早 8 点', ms: nextMorning.getTime() - Date.now() },
  ]
})

/** 暂停剩余时间文案（分钟级粗粒度；nowTick 心跳驱动刷新） */
const snoozeRemainText = computed(() => {
  const until = matrix.snoozeUntil.value
  if (until === null) return ''
  const remain = until - matrix.nowTick.value
  if (remain <= 0) return '即将恢复'
  const minutes = Math.round(remain / 60_000)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0 ? `${hours} 小时 ${rest} 分` : `${hours} 小时`
})

/** 暂停到几点（HH:mm） */
const snoozeUntilText = computed(() => {
  const until = matrix.snoozeUntil.value
  if (until === null) return ''
  const d = new Date(until)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

function applySnooze(ms: number): void {
  void runNotifyToggle(() => matrix.setSnooze(ms))
}

/** 立即恢复提醒（手动关闭勿扰，同时放弃暂停） */
function resumeNotify(): void {
  void runNotifyToggle(() => matrix.setDndEnabled(false))
}

// ---------- 定时勿扰时段（每天自动进入/退出勿扰） ----------

const scheduleEnabled = ref(matrix.dndSchedule.value?.enabled ?? false)
const scheduleStart = ref(matrix.dndSchedule.value?.start ?? '23:00')
const scheduleEnd = ref(matrix.dndSchedule.value?.end ?? '08:00')

/** 保存定时勿扰（本地配置，心跳在时段边界自动开关勿扰） */
function saveDndSchedule(): void {
  matrix.setDndSchedule({
    enabled: scheduleEnabled.value,
    start: scheduleStart.value || '23:00',
    end: scheduleEnd.value || '08:00',
  })
}

function toggleUserMention(on: boolean): void {
  void runNotifyToggle(() => matrix.setUserMentionNotify(on))
}

function toggleRoomMention(on: boolean): void {
  void runNotifyToggle(() => matrix.setRoomMentionNotify(on))
}

function toggleInvite(on: boolean): void {
  void runNotifyToggle(() => matrix.setInviteNotify(on))
}

// ---------- 通知提示音音色 ----------

/** 可选音色（Web Audio 合成，无音频资源依赖） */
const SOUND_STYLES: { id: NotifySoundStyle; label: string }[] = [
  { id: 'ding', label: '叮咚' },
  { id: 'bubble', label: '水泡' },
  { id: 'bell', label: '风铃' },
  { id: 'chirp', label: '鸟鸣' },
]

/** 切换音色并立即试听 */
function pickSoundStyle(id: NotifySoundStyle): void {
  matrix.setNotifySoundStyle(id)
  matrix.previewNotifySound()
}

// ---------- 浏览器桌面通知 ----------

/** 桌面通知开关：开启时请求浏览器授权；被拒/不可用给出对应提示 */
async function toggleDesktopNotify(on: boolean): Promise<void> {
  notifyError.value = ''
  if (!on) {
    matrix.disableDesktopNotify()
    return
  }
  if (!matrix.desktopNotifySupported) {
    notifyError.value = '当前浏览器不支持桌面通知'
    return
  }
  const ok = await matrix.requestDesktopNotify()
  if (!ok) {
    notifyError.value =
      matrix.desktopNotifyPermission.value === 'denied'
        ? '浏览器已拒绝通知授权，请在浏览器站点设置中允许后重试'
        : '未获得浏览器通知授权'
  }
}

/** 关键字提醒管理 */
const keywordInput = ref('')
const keywordBusy = ref(false)
const keywordError = ref('')
const keywordRemoving = ref<string | null>(null)

async function addKeyword(): Promise<void> {
  const keyword = keywordInput.value.trim()
  if (!keyword || keywordBusy.value) return
  keywordBusy.value = true
  keywordError.value = ''
  try {
    await matrix.addKeywordRule(keyword)
    keywordInput.value = ''
  } catch {
    keywordError.value = '添加失败，请重试'
  } finally {
    keywordBusy.value = false
  }
}

async function removeKeyword(ruleId: string): Promise<void> {
  if (keywordRemoving.value) return
  keywordRemoving.value = ruleId
  keywordError.value = ''
  try {
    await matrix.removeKeywordRule(ruleId)
  } catch {
    keywordError.value = '删除失败，请重试'
  } finally {
    keywordRemoving.value = null
  }
}

function toggleKeyword(ruleId: string, on: boolean): void {
  void runNotifyToggle(() => matrix.toggleKeywordRule(ruleId, on))
}

// ---------- 危险区：退出所有设备 / 注销账号 ----------

// 已忽略用户列表（安全 tab 管理，房间成员处添加）
const ignoredList = computed(() => Array.from(matrix.ignoredUsers))
const unignoring = ref<string | null>(null)

/** 取消忽略某用户 */
async function unignore(userId: string): Promise<void> {
  if (unignoring.value) return
  unignoring.value = userId
  try {
    await matrix.toggleIgnoreUser(userId, false)
  } catch {
    /* ignore */
  } finally {
    unignoring.value = null
  }
}

/** 应用版本号（chat.config.ts 的 appVersion） */
const appVersion = chatConfig.appVersion

/** 关于 tab：服务器房间版本摘要（空 = 未加载/不支持） */
const roomVersionsText = computed(() => {
  const versions = matrix.serverCapabilities.value?.capabilities?.['m.room_versions']
  if (!versions) return ''
  const available = versions.available ? Object.keys(versions.available).sort() : []
  const suffix = available.length > 0 ? `（支持 ${available.join('、')}）` : ''
  return `默认 ${versions.default ?? '—'}${suffix}`
})

/** 关于 tab：服务器自身版本（MSC4383，/versions 的 server 块） */
const serverVersionText = computed(() => {
  const server = matrix.serverInfo.value?.server
  if (!server) return ''
  const name = server.name ?? ''
  const version = server.version ?? ''
  return [name, version].filter(Boolean).join(' ')
})

/** 关于 tab：服务器已启用的不稳定特性旗标 */
const unstableFeatures = computed(() =>
  Object.entries(matrix.serverInfo.value?.unstable_features ?? {})
    .filter(([, enabled]) => enabled)
    .map(([name]) => name)
    .sort(),
)
const showUnstableList = ref(false)

/** 关于 tab：互联联邦站点图标加载失败标记（回退首字色块） */
const brokenFedIcons = ref<Record<string, true>>({})

/** 关于 tab「链接」卡片图标映射（AboutLink.icon → lucide 图标组件） */
const aboutLinkIcons = {
  globe: Globe,
  home: Home,
  download: Download,
  code: Code,
} as const

const logoutAllArmed = ref(false)
const logoutAllBusy = ref(false)

async function doLogoutAll(): Promise<void> {
  if (logoutAllBusy.value) return
  logoutAllBusy.value = true
  try {
    await matrix.logoutAll()
    emit('close')
  } catch {
    /* ignore */
  } finally {
    logoutAllBusy.value = false
  }
}

const deactArmed = ref(false)
const deactPw = ref('')
const deactBusy = ref(false)
const deactError = ref('')

async function doDeactivate(): Promise<void> {
  if (deactBusy.value) return
  if (!deactPw.value) {
    deactError.value = '请输入密码确认'
    return
  }
  deactBusy.value = true
  deactError.value = ''
  try {
    await matrix.deactivateAccount(deactPw.value)
    emit('close')
  } catch {
    deactError.value = '注销失败：密码不正确或服务器拒绝'
  } finally {
    deactBusy.value = false
  }
}

function cancelDeactivate(): void {
  deactArmed.value = false
  deactPw.value = ''
  deactError.value = ''
}

const myId = matrix.me.value
const homeserver = matrix.session.value?.homeserver ?? chatConfig.defaultHomeserver
</script>

<template>
  <div
    class="fixed inset-0 z-40 grid place-items-center bg-black/40 p-3 backdrop-blur-[3px] sm:p-4"
    role="dialog"
    aria-label="设置"
    @click.self="emit('close')"
  >
    <div
      class="rise-in relative flex h-[min(680px,calc(100vh-1.5rem))] w-full max-w-[920px] flex-col overflow-hidden rounded-[1.5rem] border border-line/70 bg-paper-card shadow-page"
    >
      <!-- 头部：手账题字 + 副标题（品牌/版本）+ 关闭 -->
      <header class="flex shrink-0 items-center gap-2.5 border-b border-line/60 px-4 py-3 sm:px-5 sm:py-3.5">
        <div
          class="grid size-8 shrink-0 place-items-center rounded-xl bg-accent/15 font-hand text-sm font-semibold text-accent"
          aria-hidden="true"
        >
          设
        </div>
        <div class="min-w-0">
          <h2 class="font-hand text-base leading-tight text-ink">设置小屋</h2>
          <p class="truncate text-[10px] text-ink-soft">
            {{ chatConfig.brandStart }}<span class="font-medium text-accent">{{ chatConfig.brandAccent }}</span>
            · 手账风 Matrix 聊天客户端 · v{{ appVersion }}
          </p>
        </div>
        <button
          type="button"
          class="ml-auto grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭设置"
          title="关闭设置"
          @click="emit('close')"
        >
          <X class="size-4.5" />
        </button>
      </header>

      <!-- 主体：分区导航（桌面左侧栏 / 窄屏顶部横滑）+ 右侧分区面板 -->
      <div class="flex min-h-0 flex-1 flex-col sm:flex-row">
        <!-- 分区导航 -->
        <nav
          class="scrollbar-none flex shrink-0 gap-1 overflow-x-auto border-b border-line/60 bg-paper/40 p-2 sm:w-[176px] sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r"
          aria-label="设置分区"
        >
          <button
            v-for="t in tabs"
            :key="t.key"
            type="button"
            class="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-left font-hand text-[12px] transition-colors"
            :class="
              tab === t.key
                ? 'bg-accent/10 font-semibold text-accent'
                : 'text-ink-soft hover:bg-paper-dark hover:text-ink'
            "
            :aria-current="tab === t.key"
            @click="switchTab(t.key)"
          >
            <component :is="t.icon" class="size-4 shrink-0" />
            {{ t.label }}
          </button>
        </nav>

        <!-- 右侧：分区标题（固定不滚）+ 滚动内容 -->
        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          <div class="shrink-0 px-5 pb-2 pt-4 sm:px-6">
            <h3 class="font-hand text-sm font-semibold text-ink">{{ activeTab.label }}</h3>
            <p class="mt-0.5 text-[11px] text-ink-soft">{{ activeTab.description }}</p>
          </div>

      <!-- form 包裹：把浏览器密码管理器的自动填充范围圈在表单内，
           避免其把保存的账号填进表单外的侧栏搜索框 -->
      <form class="min-h-0 flex-1 overflow-y-auto px-5 pb-5 sm:px-6" @submit.prevent>
        <!-- 用户名锚点：密码管理器优先认领此字段，不再向外搜索 -->
        <input
          type="text"
          name="username"
          autocomplete="username"
          tabindex="-1"
          aria-hidden="true"
          class="sr-only"
        />
        <!-- 资料 -->
        <section v-if="tab === 'profile'" class="flex flex-col gap-4">
          <div class="flex items-center gap-4">
            <div class="relative">
              <UserAvatar
                :name="matrix.displayName.value || myId"
                :seed="myId"
                :mxc="matrix.avatarMxc.value"
                :size="64"
              />
              <input
                ref="avatarInput"
                type="file"
                accept="image/*"
                class="hidden"
                aria-label="选择头像"
                @change="onAvatarChosen"
              />
              <button
                type="button"
                class="absolute -bottom-1 -right-1 grid size-7 place-items-center rounded-full border-2 border-paper-card bg-accent text-white shadow-sticker transition-transform hover:scale-110 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="avatarUploading"
                aria-label="更换头像"
                title="更换头像"
                @click="avatarInput?.click()"
              >
                <LoaderCircle v-if="avatarUploading" class="size-3.5 animate-spin" />
                <Camera v-else class="size-3.5" />
              </button>
            </div>
            <div class="min-w-0">
              <p class="truncate font-hand text-sm text-ink">{{ matrix.displayName.value || myId }}</p>
              <p class="truncate text-[11px] text-ink-soft">{{ myId }}</p>
            </div>
          </div>

          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">我的昵称</span>
            <input
              v-model="myName"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="给自己起个可爱的名字"
            />
          </label>
          <p v-if="nameError" class="text-xs text-red-400">{{ nameError }}</p>
          <button
            type="button"
            class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
            :disabled="nameSaving || !myName.trim()"
            @click="saveName()"
          >
            <LoaderCircle v-if="nameSaving" class="size-3.5 animate-spin" />
            <Check v-else-if="nameSaved" class="size-3.5" />
            {{ nameSaved ? '已保存' : '保存昵称' }}
          </button>

          <!-- 我的博客地址（blog.site.link，名片上展示） -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">我的博客地址</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/70">
              填自己的博客 / 主页链接，会显示在你的用户名片上，点你头像的人都能看到；留空保存即清除。
            </p>
            <input
              v-model="blogUrl"
              type="text"
              maxlength="256"
              class="mt-2 w-full rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="比如：https://example.com"
              @keydown.enter="saveBlog()"
            />
            <p v-if="blogError" class="mt-1.5 text-xs text-red-400">{{ blogError }}</p>
            <button
              type="button"
              class="mt-2 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
              :disabled="blogSaving"
              @click="saveBlog()"
            >
              <LoaderCircle v-if="blogSaving" class="size-3.5 animate-spin" />
              <Check v-else-if="blogSaved" class="size-3.5" />
              {{ blogSaved ? '已保存' : '保存博客地址' }}
            </button>
          </div>

          <!-- 在线状态（presence） -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">在线状态</p>
            <div class="mt-2 grid grid-cols-3 gap-1.5">
              <button
                v-for="opt in PRESENCE_OPTIONS"
                :key="opt.value"
                type="button"
                class="rounded-xl border px-2 py-2 text-center transition-colors"
                :class="
                  presenceMode === opt.value
                    ? 'border-accent/60 bg-accent/10 text-accent'
                    : 'border-line/60 bg-paper/60 text-ink-soft hover:bg-paper-dark/60'
                "
                :title="opt.hint"
                @click="presenceMode = opt.value"
              >
                <span class="block font-hand text-xs">{{ opt.label }}</span>
              </button>
            </div>
            <p class="mt-1.5 text-[11px] leading-relaxed text-ink-soft">
              {{ PRESENCE_OPTIONS.find((o) => o.value === presenceMode)?.hint }}
            </p>
            <input
              v-model="presenceMsg"
              type="text"
              maxlength="60"
              class="mt-2 w-full rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="状态文案（比如：在忙，晚点回～），留空则无"
            />
            <p v-if="presenceError" class="mt-1.5 text-xs text-red-400">{{ presenceError }}</p>
            <button
              type="button"
              class="mt-2 inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
              :disabled="presenceSaving"
              @click="savePresence()"
            >
              <LoaderCircle v-if="presenceSaving" class="size-3.5 animate-spin" />
              <Check v-else-if="presenceSaved" class="size-3.5" />
              {{ presenceSaved ? '已保存' : '保存状态' }}
            </button>
          </div>

          <!-- 自定义资料字段（MSC4133 扩展资料） -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">自定义资料字段</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/70">
              保存在服务器上的个人资料键值对（MSC4133），成员详情里可以看到，支持扩展资料的其它客户端也能读取。
            </p>

            <p
              v-if="fieldsLoading"
              class="mt-2 flex items-center gap-1.5 text-[11px] text-ink-soft/70"
            >
              <LoaderCircle class="size-3 animate-spin" />
              正在读取…
            </p>
            <template v-else>
              <!-- 已有字段列表 -->
              <div
                v-for="f in myFields"
                :key="f.key"
                class="mt-2 flex items-center gap-2 rounded-xl bg-paper/70 px-2.5 py-1.5"
              >
                <p class="min-w-0 flex-1 truncate text-[11px] text-ink">
                  <span class="font-medium">{{ f.key }}</span>
                  <span class="text-ink-soft">：{{ f.value }}</span>
                </p>
                <template v-if="editingField === f.key">
                  <input
                    v-model="editingValue"
                    type="text"
                    maxlength="256"
                    class="min-w-0 flex-1 rounded-lg border border-line/70 bg-paper-card px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                    @keydown.enter="saveFieldEdit()"
                  />
                  <button
                    type="button"
                    class="shrink-0 rounded-full bg-accent px-2.5 py-1 font-hand text-[10px] text-white transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                    :disabled="fieldBusy || !editingValue.trim()"
                    @click="saveFieldEdit()"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                    aria-label="取消编辑"
                    @click="cancelFieldEdit()"
                  >
                    <X class="size-3.5" />
                  </button>
                </template>
                <template v-else>
                  <button
                    type="button"
                    class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:opacity-50"
                    :aria-label="`编辑字段 ${f.key}`"
                    title="编辑字段值"
                    :disabled="fieldBusy"
                    @click="startFieldEdit(f.key, f.value)"
                  >
                    <Pencil class="size-3.5" />
                  </button>
                  <button
                    type="button"
                    class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                    :aria-label="`删除字段 ${f.key}`"
                    title="删除字段"
                    :disabled="fieldBusy"
                    @click="removeField(f.key)"
                  >
                    <X class="size-3.5" />
                  </button>
                </template>
              </div>
              <p v-if="myFields.length === 0" class="mt-1.5 text-[11px] text-ink-soft/70">
                还没有自定义字段，比如加一个「签名」或「主页」。
              </p>
            </template>

            <!-- 新增字段 -->
            <div class="mt-2.5 flex items-center gap-2">
              <input
                v-model="fieldKeyInput"
                type="text"
                maxlength="64"
                placeholder="字段名（如 bio）"
                class="w-28 shrink-0 rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5 text-[11px] text-ink outline-none focus:border-accent/60"
                @keydown.enter="addField()"
              />
              <input
                v-model="fieldValueInput"
                type="text"
                maxlength="256"
                placeholder="字段值…"
                class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5 text-[11px] text-ink outline-none focus:border-accent/60"
                @keydown.enter="addField()"
              />
              <button
                type="button"
                class="flex shrink-0 items-center gap-1 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="fieldBusy || fieldsLoading || !fieldKeyInput.trim() || !fieldValueInput.trim()"
                @click="addField()"
              >
                <LoaderCircle v-if="fieldBusy" class="size-3 animate-spin" />
                <Plus v-else class="size-3" />
                添加
              </button>
            </div>
            <p v-if="fieldError" class="mt-1.5 text-[11px] text-red-400">{{ fieldError }}</p>
          </div>
        </section>

        <!-- 外观：主题风格 / 强调色 / 界面字体 / 聊天背景 -->
        <section v-else-if="tab === 'appearance'" class="flex flex-col gap-3.5">
          <!-- 主题风格 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">主题风格</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/80">
              整套界面配色：手账是奶油纸与夜星，纯色是纯白与纯黑一一对应，圣诞是暖纸与松绿夜色（亮暗双版）
            </p>
            <div class="mt-2.5 grid grid-cols-3 gap-2">
              <button
                v-for="opt in themeStyleOptions"
                :key="opt.key"
                type="button"
                class="rounded-xl border px-2.5 py-2 text-left transition-colors"
                :class="
                  themeStyle === opt.key
                    ? 'border-accent/60 bg-accent/10'
                    : 'border-line/60 hover:border-accent/40'
                "
                :aria-pressed="themeStyle === opt.key"
                @click="themeStyle = opt.key"
              >
                <span class="block truncate font-hand text-[13px] text-ink">{{ opt.label }}</span>
                <span class="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-ink-soft">
                  <span class="truncate">{{ opt.hint }}</span>
                  <span v-if="themeStyle === opt.key" class="inline-flex items-center text-accent">
                    <Check class="size-2.5" />
                  </span>
                </span>
              </button>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 边缘高光：光晕 / 阴影 / 背景光斑；默认关闭更透亮 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">边缘高光</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  卡片光晕、投影与背景光斑；关闭后界面更透亮简洁（默认关闭）
                </p>
              </div>
              <ToggleSwitch :on="edgeHighlight" @toggle="edgeHighlight = !edgeHighlight" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 亮色 / 暗色 / 跟随系统 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">亮色 / 暗色</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  每种主题风格都配套亮暗两版，也可跟随系统自动切换
                </p>
              </div>
              <div class="flex shrink-0 rounded-full bg-paper-dark/50 p-1">
                <button
                  v-for="opt in themeModeOptions"
                  :key="opt.key"
                  type="button"
                  class="flex items-center gap-1 rounded-full px-2.5 py-1.5 font-hand text-[11px] transition-colors"
                  :class="mode === opt.key ? 'bg-paper-card text-accent shadow-tape' : 'text-ink-soft hover:text-ink'"
                  :aria-pressed="mode === opt.key"
                  @click="mode = opt.key"
                >
                  <component :is="opt.icon" class="size-3.5" />
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 纯黑背景（AMOLED，仅暗色生效） -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">纯黑背景（AMOLED）</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  暗色主题下把纸面换成纯黑系，OLED 屏幕更省电也更护眼；亮色下无效果
                </p>
              </div>
              <ToggleSwitch :on="amoled" @toggle="amoled = !amoled" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 夜间自动暗色 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">夜间自动暗色</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  每天到点自动切暗色，时段外恢复上面的亮暗设置（跨午夜也能配）
                </p>
              </div>
              <ToggleSwitch :on="nightDark" @toggle="nightDark = !nightDark" />
            </div>
            <!-- 时段配置（开启夜间自动暗色后显示） -->
            <div v-if="nightDark" class="mt-2 flex items-center gap-2">
              <label class="flex items-center gap-1.5 text-xs text-ink-soft">
                从
                <input
                  v-model="nightStart"
                  type="time"
                  class="rounded-lg border border-line/70 bg-paper-dark/50 px-2 py-1 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                />
              </label>
              <label class="flex items-center gap-1.5 text-xs text-ink-soft">
                到
                <input
                  v-model="nightEnd"
                  type="time"
                  class="rounded-lg border border-line/70 bg-paper-dark/50 px-2 py-1 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                />
              </label>
              <span class="font-hand text-[11px] text-ink-soft/70">自动暗色</span>
            </div>
          </div>

          <!-- 强调色（默认关闭：完全使用主题自身配色） -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="font-hand text-xs text-ink-soft">强调色</p>
                <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/80">
                  自定义全站强调色（自己气泡 / 按钮 / 未读徽标）；默认关闭，直接使用主题自身配色
                </p>
              </div>
              <ToggleSwitch :on="accentEnabled" @toggle="accentEnabled = !accentEnabled" />
            </div>
            <div
              class="mt-2.5 flex flex-wrap gap-2 transition-opacity"
              :class="accentEnabled ? '' : 'pointer-events-none opacity-40'"
            >
              <button
                v-for="s in ACCENT_SWATCHES"
                :key="s.key"
                type="button"
                class="group flex flex-col items-center gap-1 rounded-xl px-1 py-1"
                :aria-label="`强调色：${s.label}`"
                :title="s.label"
                @click="accentChoice = s.key"
              >
                <span
                  class="grid size-9 place-items-center rounded-full border transition-transform group-hover:scale-110"
                  :class="accentChoice === s.key ? 'border-ink/50 shadow-tape' : 'border-line/60'"
                >
                  <span
                    class="grid size-5 place-items-center rounded-full"
                    :style="{ backgroundColor: s.color }"
                  >
                    <Check v-if="accentChoice === s.key" class="size-3 text-white drop-shadow" />
                  </span>
                </span>
                <span
                  class="text-[10px]"
                  :class="accentChoice === s.key ? 'text-ink' : 'text-ink-soft'"
                >
                  {{ s.label }}
                </span>
              </button>
            </div>
            <p v-if="!accentEnabled" class="mt-1.5 text-[10px] text-ink-soft/70">
              已关闭：使用主题自带配色
            </p>
          </div>

          <!-- 界面字体 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">界面字体</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/80">
              全站统一字体（正文、标题、按钮、输入框一起换）；Inter 只覆盖西文，中文自动回退系统字体
            </p>
            <div class="mt-2.5 grid grid-cols-3 gap-2">
              <button
                v-for="opt in uiFontOptions"
                :key="opt.key"
                type="button"
                class="rounded-xl border px-2.5 py-2 text-left transition-colors"
                :class="
                  uiFont === opt.key
                    ? 'border-accent/60 bg-accent/10'
                    : 'border-line/60 hover:border-accent/40'
                "
                :aria-pressed="uiFont === opt.key"
                @click="uiFont = opt.key"
              >
                <span class="block truncate text-[15px] text-ink" :class="opt.className">小屋 Aa</span>
                <span class="mt-0.5 flex items-center justify-between gap-1 text-[10px] text-ink-soft">
                  <span>{{ opt.label }}</span>
                  <span v-if="uiFont === opt.key" class="inline-flex items-center gap-0.5 text-accent">
                    <Check class="size-2.5" />
                  </span>
                  <span v-else class="truncate">{{ opt.hint }}</span>
                </span>
              </button>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 界面字重 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">界面字重</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  全站正文的粗细（标题与按钮同步跟随）
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                <button
                  v-for="opt in uiWeightOptions"
                  :key="opt.key"
                  type="button"
                  class="rounded-full px-2 py-1 font-hand text-xs transition-colors"
                  :class="uiWeight === opt.key
                    ? 'bg-accent text-white shadow-sticker'
                    : 'text-ink-soft hover:text-accent'"
                  :aria-pressed="uiWeight === opt.key"
                  @click="uiWeight = opt.key"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>
          </div>

          <!-- 聊天背景 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">聊天背景</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/80">
              给消息区换一款纹理，方块即实际效果预览；也可以上传自己的背景图
            </p>
            <div class="mt-2.5 grid grid-cols-3 gap-2 sm:grid-cols-6">
              <button
                v-for="opt in bgOptions"
                :key="opt.key"
                type="button"
                class="group flex flex-col items-center gap-1"
                :aria-pressed="chatBackground === opt.key"
                :title="opt.label"
                @click="onBgPick(opt.key)"
              >
                <span
                  class="block h-14 w-full overflow-hidden rounded-xl border-2 bg-cover bg-center transition-transform group-hover:scale-[1.03]"
                  :class="chatBackground === opt.key ? 'border-accent/80 shadow-sticker' : 'border-line/50'"
                  :data-chat-bg="opt.key"
                  :style="
                    opt.key === 'custom' && customChatBg
                      ? { backgroundImage: `url(${customChatBg})` }
                      : undefined
                  "
                >
                  <span
                    v-if="opt.key === 'custom' && !customChatBg"
                    class="grid h-full w-full place-items-center text-ink-soft"
                  >
                    <Upload class="size-4" />
                  </span>
                </span>
                <span
                  class="font-hand text-[10px] leading-none"
                  :class="chatBackground === opt.key ? 'text-accent' : 'text-ink-soft'"
                >{{ opt.label }}</span>
              </button>
            </div>
            <!-- 自定义背景：上传 / 更换 / 清除 -->
            <div v-if="chatBackground === 'custom' || customChatBg" class="mt-2 flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                class="rounded-full border border-line/60 bg-paper/50 px-3 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
                @click="bgFileRef?.click()"
              >
                {{ customChatBg ? '更换图片' : '上传图片' }}
              </button>
              <button
                v-if="customChatBg"
                type="button"
                class="rounded-full border border-line/60 bg-paper/50 px-3 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-red-300 hover:text-red-400"
                @click="clearCustomChatBg()"
              >
                清除
              </button>
            </div>
            <p v-if="bgUploadMsg" class="mt-1 text-[11px] text-red-400">
              {{ bgUploadMsg }}
            </p>
            <input
              ref="bgFileRef"
              type="file"
              accept="image/*"
              class="hidden"
              @change="onBgFile"
            />
          </div>
        </section>

        <!-- 系统：显示与通用偏好 -->
        <section v-else-if="tab === 'system'" class="flex flex-col gap-3.5">
          <!-- 显示 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">显示与界面</p>

            <!-- 房间信息展示方式 -->
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">房间信息展示</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  点房间名打开信息时的样式：菜单信息面板（类似设置面板）或右侧抽屉
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                <button
                  v-for="opt in ([{ key: 'panel', label: '信息面板' }, { key: 'drawer', label: '右侧抽屉' }] as const)"
                  :key="opt.key"
                  type="button"
                  class="rounded-full px-2.5 py-1 font-hand text-xs transition-colors"
                  :class="roomInfoStyle === opt.key
                    ? 'bg-accent text-white shadow-sticker'
                    : 'text-ink-soft hover:text-accent'"
                  :aria-pressed="roomInfoStyle === opt.key"
                  @click="roomInfoStyle = opt.key"
                >
                  {{ opt.label }}
                </button>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 全屏展示 -->
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">全屏展示</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  让聊天铺满整个屏幕，按 Esc 可退出
                </p>
              </div>
              <ToggleSwitch :on="fullscreen" @toggle="setFullscreen(!fullscreen)" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 消息字号：滑块 + 加减按钮，实时生效（12–22px） -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">消息字号</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  拖滑块或点 A− / A+ 实时调节消息正文（{{ MSG_FONT_MIN }}–{{ MSG_FONT_MAX }}px）
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  class="grid size-6 place-items-center rounded-full border border-line/60 bg-paper-card font-hand text-[11px] text-ink-soft transition-colors hover:text-accent disabled:opacity-40"
                  :disabled="msgFontSize <= MSG_FONT_MIN"
                  aria-label="减小消息字号"
                  @click="msgFontSize = Math.max(MSG_FONT_MIN, msgFontSize - 1)"
                >
                  A−
                </button>
                <input
                  v-model.number="msgFontSize"
                  type="range"
                  :min="MSG_FONT_MIN"
                  :max="MSG_FONT_MAX"
                  step="1"
                  class="w-24 sm:w-28"
                  style="accent-color: var(--color-accent)"
                  aria-label="消息字号"
                />
                <button
                  type="button"
                  class="grid size-6 place-items-center rounded-full border border-line/60 bg-paper-card font-hand text-[11px] text-ink-soft transition-colors hover:text-accent disabled:opacity-40"
                  :disabled="msgFontSize >= MSG_FONT_MAX"
                  aria-label="增大消息字号"
                  @click="msgFontSize = Math.min(MSG_FONT_MAX, msgFontSize + 1)"
                >
                  A+
                </button>
                <span class="w-9 text-right font-hand text-xs tabular-nums text-ink-soft">
                  {{ msgFontSize }}px
                </span>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 聊天区宽度 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">聊天区宽度</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  消息列表与底部输入框的最大宽度（两者始终保持同宽；默认 896px，比旧版 768px 略宽）
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <input
                  v-model.number="chatWidth"
                  type="range"
                  min="640"
                  max="1280"
                  step="32"
                  class="w-28 sm:w-32"
                  style="accent-color: var(--color-accent)"
                  aria-label="聊天区宽度"
                />
                <span class="w-14 text-right font-hand text-xs tabular-nums text-ink-soft">
                  {{ chatWidth }}px
                </span>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 界面缩放 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">界面缩放</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  整个界面等比放大缩小（列表、气泡、按钮一起变）
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                <button
                  v-for="opt in uiScaleOptions"
                  :key="opt"
                  type="button"
                  class="rounded-full px-2 py-1 font-hand text-xs transition-colors"
                  :class="uiScale === opt
                    ? 'bg-accent text-white shadow-sticker'
                    : 'text-ink-soft hover:text-accent'"
                  :aria-pressed="uiScale === opt"
                  @click="uiScale = opt"
                >
                  {{ Math.round(Number(opt) * 100) }}%
                </button>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 节日氛围特效 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">节日氛围特效</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  圣诞飘雪、跨年彩带、情人节花瓣（开启后应景时自动出现）
                </p>
              </div>
              <ToggleSwitch :on="festiveEffects" @toggle="festiveEffects = !festiveEffects" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 无边距展示 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">无边距展示</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  去掉主界面四周留白、圆角与边框，贴边铺满窗口
                </p>
              </div>
              <ToggleSwitch :on="edgeToEdge" @toggle="edgeToEdge = !edgeToEdge" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 紧凑模式 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">紧凑模式</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  收紧消息间距、隐藏逐条时间（日期分隔保留），一屏看到更多消息
                </p>
              </div>
              <ToggleSwitch :on="compactMode" @toggle="compactMode = !compactMode" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 时间制式：24 小时制 / 上午下午 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">24 小时制</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  关闭后消息时间显示为「上午 9:05」这样的 12 小时制
                </p>
              </div>
              <ToggleSwitch :on="clock24h" @toggle="setClock24h(!clock24h)" />
            </div>

            <hr class="my-3 border-line/40" />

          </div>

          <!-- 隐私与链接 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">隐私与链接</p>

            <!-- 链接预览卡开关 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">链接预览卡</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  消息里的链接显示网页标题与配图预览；关闭后只保留链接文本，不加载预览
                </p>
              </div>
              <ToggleSwitch :on="urlPreviews" @toggle="urlPreviews = !urlPreviews" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- LX 分享渲染方式：原版富文本 / 卡片 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">LX 分享渲染</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  Lengxi 分享（音乐 / 文章 / 动态 / 友链）：按原版富文本显示，或解析为本站卡片
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                <button
                  v-for="opt in (['richtext', 'card'] as const)"
                  :key="opt"
                  type="button"
                  class="rounded-full px-2.5 py-1 font-hand text-xs transition-colors"
                  :class="lxShareRender === opt
                    ? 'bg-accent text-white shadow-sticker'
                    : 'text-ink-soft hover:text-accent'"
                  :aria-pressed="lxShareRender === opt"
                  @click="lxShareRender = opt"
                >
                  {{ opt === 'richtext' ? '原版富文本' : '卡片' }}
                </button>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 外链点击确认开关 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">外链点击确认</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后点消息里的链接先显示目标地址，确认后才打开——防钓鱼更安心
                </p>
              </div>
              <ToggleSwitch :on="confirmLinks" @toggle="confirmLinks = !confirmLinks" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 发送键行为开关 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">Enter 发送消息</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开：Enter 或 Ctrl/Cmd+Enter 发送、Shift+Enter 换行；关：Enter 换行、Ctrl/Cmd+Enter 发送（适合长文）
                </p>
              </div>
              <ToggleSwitch :on="enterToSend" @toggle="enterToSend = !enterToSend" />
            </div>

          </div>

          <!-- 消息与输入 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">消息与输入</p>

            <!-- 消息操作触发方式 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">消息操作方式</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  触发消息的回复 / 复制 / 撤回等操作：悬停浮出操作栏，或右键唤出菜单（触屏长按不受影响）
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                <button
                  v-for="opt in (['contextmenu', 'hover'] as const)"
                  :key="opt"
                  type="button"
                  class="rounded-full px-2.5 py-1 font-hand text-xs transition-colors"
                  :class="messageActionsMode === opt
                    ? 'bg-accent text-white shadow-sticker'
                    : 'text-ink-soft hover:text-accent'"
                  :aria-pressed="messageActionsMode === opt"
                  @click="messageActionsMode = opt"
                >
                  {{ opt === 'contextmenu' ? '右键菜单' : '悬停浮出' }}
                </button>
              </div>
            </div>

          </div>

          <!-- 表情包 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">表情包</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/80">
              不再内置任何表情包数据，由你自己导入使用：支持多选图片或一个 ZIP 压缩包，按包分组显示在输入框表情面板（仅存本机浏览器）
            </p>

            <!-- 导入表情包 -->
            <div class="mt-2.5 flex flex-col gap-2">
              <div class="flex flex-wrap items-center gap-2">
                <input
                  v-model="stickerPackNameInput"
                  type="text"
                  maxlength="40"
                  class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                  placeholder="表情包名称（可选，留空取 ZIP 名）"
                  aria-label="表情包名称"
                />
                <button
                  type="button"
                  class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-xs text-white transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-60"
                  :disabled="stickerPackBusy"
                  @click="stickerPackInput?.click()"
                >
                  <LoaderCircle v-if="stickerPackBusy" class="size-3 animate-spin" />
                  <Upload v-else class="size-3" />
                  导入表情包
                </button>
                <input
                  ref="stickerPackInput"
                  type="file"
                  accept="image/*,.zip,application/zip"
                  multiple
                  class="hidden"
                  aria-label="选择表情包图片或 ZIP"
                  @change="onStickerPackPicked"
                />
              </div>
              <p class="text-[10px] leading-relaxed text-ink-soft/70">
                最多 {{ LOCAL_PACK_MAX_PACKS }} 个包 · 每包最多 {{ LOCAL_PACK_MAX_IMAGES }} 张 · 单张 ≤ 10MB
              </p>
              <p v-if="stickerPackMsg" class="text-[11px]" :class="stickerPackError ? 'text-red-400' : 'text-emerald-600'">
                {{ stickerPackMsg }}
              </p>
            </div>

            <!-- 已导入表情包列表 -->
            <div class="mt-2.5">
              <p class="text-xs text-ink">
                已导入表情包
                <span class="ml-1 font-hand text-[11px] text-ink-soft">
                  {{ localStickerPacks.length }} 包 · {{ localStickerImageCount }} 张
                </span>
              </p>
              <ul v-if="localStickerPacks.length > 0" class="mt-1.5 flex flex-col gap-1.5">
                <li
                  v-for="pack in localStickerPacks"
                  :key="pack.id"
                  class="flex items-center gap-2 rounded-xl border border-line/50 bg-paper-card px-2.5 py-1.5"
                >
                  <input
                    class="min-w-0 flex-1 rounded-lg bg-transparent px-1 py-0.5 text-xs text-ink outline-none focus:bg-paper-dark/50"
                    type="text"
                    maxlength="40"
                    :value="pack.name"
                    :aria-label="`重命名表情包 ${pack.name}`"
                    @change="onRenameStickerPack(pack.id, $event)"
                  />
                  <span class="shrink-0 text-[11px] text-ink-soft">{{ pack.images.length }} 张</span>
                  <button
                    type="button"
                    class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                    :aria-label="`删除表情包 ${pack.name}`"
                    title="删除表情包"
                    :disabled="stickerPackBusy"
                    @click="onRemoveStickerPack(pack.id)"
                  >
                    <X class="size-3.5" />
                  </button>
                </li>
              </ul>
              <p v-else class="mt-1.5 text-xs text-ink-soft">
                还没有导入表情包，点上方「导入表情包」选图片或 ZIP
              </p>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 联邦共享表情包 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">联邦表情包</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  使用房间成员共享的表情包（m.room.image_pack 等联邦事件）；关闭后面板不再显示联邦表情页签
                </p>
              </div>
              <ToggleSwitch :on="federatedStickersEnabled" @toggle="federatedStickersEnabled = !federatedStickersEnabled" />
            </div>
          </div>

          <!-- 应用锁：PIN 解锁 -->
            <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
              <p class="font-hand text-xs text-ink-soft">应用锁</p>
              <p class="mt-1 text-[11px] leading-relaxed text-ink-soft">
                设置 4-6 位数字 PIN，刷新 / 重开页面后需先解锁才能进入——防借用电脑的人随手翻看
              </p>

              <!-- 新 PIN 表单（开启 / 修改共用） -->
              <div v-if="pinMode === 'setup'" class="mt-2.5 flex flex-col gap-2">
                <p class="font-hand text-[11px] text-ink">{{ pinSetupTitle }}</p>
                <input
                  v-model="pinNew"
                  type="password"
                  inputmode="numeric"
                  autocomplete="new-password"
                  maxlength="6"
                  placeholder="新 PIN（4-6 位数字）"
                  class="w-full rounded-xl border border-line/70 bg-paper-card px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                />
                <input
                  v-model="pinNew2"
                  type="password"
                  inputmode="numeric"
                  autocomplete="new-password"
                  maxlength="6"
                  placeholder="再输一遍"
                  class="w-full rounded-xl border border-line/70 bg-paper-card px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                />
                <p v-if="pinError" class="text-[11px] text-red-400">{{ pinError }}</p>
                <div class="flex gap-2">
                  <button
                    type="button"
                    class="flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                    :disabled="pinBusy"
                    @click="onPinSave()"
                  >
                    保存
                  </button>
                  <button
                    type="button"
                    class="rounded-full border border-line/70 px-3.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                    @click="resetPinForm()"
                  >
                    取消
                  </button>
                </div>
              </div>

              <!-- 未开启：入口按钮 -->
              <div v-else-if="pinHash === ''" class="mt-2.5">
                <button
                  type="button"
                  class="flex items-center gap-1.5 rounded-full border border-accent/60 px-3.5 py-1.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white"
                  @click="pinMode = 'setup'; pinNew = ''; pinNew2 = ''; pinError = ''"
                >
                  <Lock class="size-3.5" />
                  开启应用锁
                </button>
              </div>

              <!-- 已开启：管理按钮 + 旧 PIN 验证表单 -->
              <template v-else>
                <div class="mt-2.5 flex flex-wrap items-center gap-2">
                  <span
                    class="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-1 font-hand text-[11px] text-emerald-600"
                  >
                    <Check class="size-3" />
                    已开启
                  </span>
                  <button
                    type="button"
                    class="flex items-center gap-1.5 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                    @click="lockNow()"
                  >
                    <Lock class="size-3.5" />
                    立即锁定
                  </button>
                  <button
                    type="button"
                    class="rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                    @click="pinMode = 'change-old'; pinOld = ''; pinError = ''"
                  >
                    修改 PIN
                  </button>
                  <button
                    type="button"
                    class="rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400"
                    @click="pinMode = 'disable-old'; pinOld = ''; pinError = ''"
                  >
                    关闭
                  </button>
                </div>
                <!-- 修改 PIN：先验证旧 PIN -->
                <div v-if="pinMode === 'change-old'" class="mt-2.5 flex flex-col gap-2">
                  <input
                    v-model="pinOld"
                    type="password"
                    inputmode="numeric"
                    maxlength="6"
                    placeholder="当前 PIN"
                    class="w-full rounded-xl border border-line/70 bg-paper-card px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                  />
                  <p v-if="pinError" class="text-[11px] text-red-400">{{ pinError }}</p>
                  <div class="flex gap-2">
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                      :disabled="pinBusy"
                      @click="onPinVerifyOld('setup')"
                    >
                      下一步
                    </button>
                    <button
                      type="button"
                      class="rounded-full border border-line/70 px-3.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                      @click="resetPinForm()"
                    >
                      取消
                    </button>
                  </div>
                </div>
                <!-- 关闭应用锁：先验证旧 PIN -->
                <div v-else-if="pinMode === 'disable-old'" class="mt-2.5 flex flex-col gap-2">
                  <input
                    v-model="pinOld"
                    type="password"
                    inputmode="numeric"
                    maxlength="6"
                    placeholder="当前 PIN"
                    class="w-full rounded-xl border border-line/70 bg-paper-card px-3 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                  />
                  <p v-if="pinError" class="text-[11px] text-red-400">{{ pinError }}</p>
                  <div class="flex gap-2">
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-full bg-red-400 px-3.5 py-1.5 font-hand text-[11px] text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                      :disabled="pinBusy"
                      @click="onPinVerifyOld('disable')"
                    >
                      确认关闭
                    </button>
                    <button
                      type="button"
                      class="rounded-full border border-line/70 px-3.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                      @click="resetPinForm()"
                    >
                      取消
                    </button>
                  </div>
                </div>
              </template>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 设置备份：导出 / 导入本地偏好 -->
            <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
              <p class="font-hand text-xs text-ink-soft">设置备份</p>
              <p class="mt-1 text-[11px] leading-relaxed text-ink-soft">
                把主题、通知、隐私开关、房间分组等本地偏好打包成文件，换电脑或重装浏览器时导入即可找回；
                登录凭据不会包含在内
              </p>
              <div class="mt-2.5 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  class="flex items-center gap-1.5 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                  @click="exportSettings()"
                >
                  <Download class="size-3.5" />
                  导出备份
                </button>
                <button
                  type="button"
                  class="flex items-center gap-1.5 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                  @click="importInputRef?.click()"
                >
                  <Upload class="size-3.5" />
                  导入备份
                </button>
                <button
                  v-if="importOk"
                  type="button"
                  class="flex items-center gap-1.5 rounded-full border border-accent/60 bg-accent/10 px-3 py-1.5 font-hand text-[11px] text-ink transition-colors hover:bg-accent/20"
                  @click="reloadPage"
                >
                  <RefreshCw class="size-3.5" />
                  立即刷新
                </button>
                <input
                  ref="importInputRef"
                  type="file"
                  accept="application/json,.json"
                  class="hidden"
                  @change="onImportFile"
                />
              </div>
              <p
                v-if="importMsg"
                class="mt-2 font-hand text-[11px]"
                :class="importOk ? 'text-emerald-600' : 'text-red-400'"
              >
                {{ importMsg }}
              </p>
            </div>
        </section>

        <!-- 通知偏好 -->
        <section v-else-if="tab === 'notifications'" class="flex flex-col gap-3.5">
          <!-- 一键全部已读 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">未读整理</p>
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">全部标为已读</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  当前 {{ matrix.totalUnread.value }} 条未读，分布在
                  {{ unreadRoomCount }} 个房间，一键清零不再打扰
                </p>
              </div>
              <button
                type="button"
                class="flex shrink-0 items-center gap-1.5 rounded-full border border-line/60 bg-paper-dark/60 px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:bg-paper-card hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="matrix.totalUnread.value === 0"
                @click="matrix.markAllRoomsRead()"
              >
                <CheckCheck class="size-3.5" />
                全部已读
              </button>
            </div>
          </div>

          <!-- 浏览器桌面通知 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">桌面通知</p>
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">浏览器桌面通知</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  页面在后台时，私聊、@你、@room 和关键字消息弹出系统通知；点击通知跳到对应房间。
                  遵循勿扰模式与房间静音设置。
                </p>
                <p
                  v-if="matrix.desktopNotifyPermission.value === 'denied'"
                  class="mt-1 text-[11px] text-red-400"
                >
                  浏览器已拒绝本站的通知授权，请在浏览器站点设置中允许通知后开启
                </p>
                <p
                  v-else-if="!matrix.desktopNotifySupported"
                  class="mt-1 text-[11px] text-red-400"
                >
                  当前浏览器不支持桌面通知
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.desktopNotifyEnabled.value"
                @toggle="toggleDesktopNotify(!matrix.desktopNotifyEnabled.value)"
              />
            </div>
          </div>

          <!-- 通知提示音 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">提示音</p>
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">新消息提示音</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  收到私聊、@你、@room 或关键字命中时播放一声提示音（无需桌面通知授权）。
                  遵循勿扰模式与房间静音，正在看的房间不响。
                </p>
                <p v-if="!webAudioSupported" class="mt-1 text-[11px] text-red-400">
                  当前浏览器不支持 Web Audio
                </p>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <button
                  v-if="matrix.notifySoundEnabled.value"
                  type="button"
                  class="rounded-full border border-line/60 bg-paper-dark/60 px-2.5 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
                  @click="matrix.previewNotifySound()"
                >
                  试听
                </button>
                <ToggleSwitch
                  :on="matrix.notifySoundEnabled.value"
                  @toggle="matrix.setNotifySound(!matrix.notifySoundEnabled.value)"
                />
              </div>
            </div>

            <!-- 音色选择（点击切换并试听） -->
            <div v-if="matrix.notifySoundEnabled.value" class="mt-3">
              <p class="text-[11px] text-ink-soft">音色（点击切换并试听）</p>
              <div class="mt-1.5 flex flex-wrap gap-1.5">
                <button
                  v-for="s in SOUND_STYLES"
                  :key="s.id"
                  type="button"
                  class="rounded-full border px-3 py-1 font-hand text-xs transition-colors"
                  :class="
                    matrix.notifySoundStyle.value === s.id
                      ? 'border-accent/70 bg-accent/10 text-accent'
                      : 'border-line/60 bg-paper-dark/40 text-ink-soft hover:border-accent/50 hover:text-accent'
                  "
                  @click="pickSoundStyle(s.id)"
                >
                  {{ s.label }}
                </button>
              </div>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 通知隐私模式 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">通知隐私模式</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后系统通知正文只显示「收到了一条新消息」，
                  不在通知栏暴露聊天内容（锁屏 / 共享屏幕时更安心）
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.notifyPrivacyEnabled.value"
                @toggle="matrix.setNotifyPrivacy(!matrix.notifyPrivacyEnabled.value)"
              />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 隐私预览 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">隐藏消息预览</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后房间列表的消息预览统一显示「收到新消息」，
                  旁人瞟一眼侧栏也看不到聊天内容（未发送的草稿仍会显示）
                </p>
              </div>
              <ToggleSwitch :on="privacyPreview" @toggle="privacyPreview = !privacyPreview" />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 不发输入状态 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">不发输入状态</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后别人看不到你「正在输入…」（本端他人的输入提示不受影响）
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.typingPrivacyEnabled.value"
                @toggle="matrix.setTypingPrivacy(!matrix.typingPrivacyEnabled.value)"
              />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 不发已读回执 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">不发已读回执</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后别人看不到你「已读」（m.read 公开回执不上报；
                  自己的未读标记照常保留，未读分隔线不受影响）
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.readReceiptsHidden.value"
                @toggle="matrix.setReadPrivacy(!matrix.readReceiptsHidden.value)"
              />
            </div>
          </div>

          <!-- 提醒偏好 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">提醒偏好</p>

            <!-- 勿扰模式 -->
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">勿扰模式</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  开启后不再提醒任何消息，未读数仍会累计
                </p>
              </div>
              <ToggleSwitch :on="matrix.dndEnabled.value" @toggle="toggleDnd(!matrix.dndEnabled.value)" />
            </div>

            <!-- 暂停提醒快捷档：开启勿扰并记到期时间，心跳到点自动恢复 -->
            <div v-if="matrix.snoozeUntil.value === null" class="mt-2 flex flex-wrap items-center gap-1.5">
              <span class="font-hand text-[11px] text-ink-soft">暂时静音：</span>
              <button
                v-for="p in snoozePresets"
                :key="p.label"
                type="button"
                class="rounded-full border border-line/60 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
                :disabled="notifyBusy"
                @click="applySnooze(p.ms)"
              >
                {{ p.label }}
              </button>
            </div>
            <div
              v-else
              class="mt-2 flex items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-2.5 py-1.5"
            >
              <p class="text-[11px] leading-relaxed text-ink">
                已暂停提醒，{{ snoozeUntilText }} 自动恢复
                <span class="text-ink-soft">（剩 {{ snoozeRemainText }}）</span>
              </p>
              <button
                type="button"
                class="shrink-0 rounded-full border border-line/60 px-2.5 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
                :disabled="notifyBusy"
                @click="resumeNotify()"
              >
                立即恢复
              </button>
            </div>

            <!-- 定时勿扰时段：每天固定时段自动开/关勿扰 -->
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">定时勿扰</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  每天固定时段自动开启勿扰，时段结束自动恢复（支持跨午夜，如 23:00 到次日 08:00）
                </p>
              </div>
              <ToggleSwitch :on="scheduleEnabled" @toggle="scheduleEnabled = !scheduleEnabled; saveDndSchedule()" />
            </div>
            <div v-if="scheduleEnabled" class="mt-2 flex items-center gap-2 pl-1">
              <input
                v-model="scheduleStart"
                type="time"
                class="rounded-lg border border-line/60 bg-paper/70 px-2 py-1 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                @change="saveDndSchedule()"
              />
              <span class="font-hand text-[11px] text-ink-soft">到</span>
              <input
                v-model="scheduleEnd"
                type="time"
                class="rounded-lg border border-line/60 bg-paper/70 px-2 py-1 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                @change="saveDndSchedule()"
              />
              <span class="font-hand text-[11px] text-ink-soft">自动勿扰</span>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- @我 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">@我</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  别人 @ 你的名字时提醒
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.userMentionNotifyEnabled.value"
                @toggle="toggleUserMention(!matrix.userMentionNotifyEnabled.value)"
              />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- @全体成员 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">@全体成员</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  有人发送 @room 提醒全房间时提醒你
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.roomMentionNotifyEnabled.value"
                @toggle="toggleRoomMention(!matrix.roomMentionNotifyEnabled.value)"
              />
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 新邀请 -->
            <div class="flex items-center justify-between gap-3">
              <div class="min-w-0">
                <p class="text-xs text-ink">新房间邀请</p>
                <p class="mt-0.5 text-[11px] leading-relaxed text-ink-soft">
                  被邀请加入新房间时提醒
                </p>
              </div>
              <ToggleSwitch
                :on="matrix.inviteNotifyEnabled.value"
                @toggle="toggleInvite(!matrix.inviteNotifyEnabled.value)"
              />
            </div>
          </div>
          <p v-if="notifyError" class="text-xs text-red-400">{{ notifyError }}</p>

          <!-- 关键字提醒 -->
          <div class="rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">关键字提醒</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft">
              消息正文包含关键字时提醒（在房间未静音的前提下生效）
            </p>
            <div class="mt-2.5 flex items-center gap-2">
              <input
                v-model="keywordInput"
                type="text"
                class="min-w-0 flex-1 rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                placeholder="输入关键字，如：急、开会"
                @keydown.enter.prevent="addKeyword()"
              />
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3.5 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60 disabled:hover:scale-100"
                :disabled="keywordBusy || !keywordInput.trim()"
                @click="addKeyword()"
              >
                <LoaderCircle v-if="keywordBusy" class="size-3.5 animate-spin" />
                <Plus v-else class="size-3.5" />
                添加
              </button>
            </div>
            <p v-if="keywordError" class="mt-1.5 text-xs text-red-400">{{ keywordError }}</p>
            <div
              v-if="matrix.keywordRules.value.length > 0"
              class="mt-2.5 flex flex-col gap-2"
            >
              <div
                v-for="rule in matrix.keywordRules.value"
                :key="rule.ruleId"
                class="flex items-center gap-2.5 rounded-2xl border border-line/50 bg-paper-dark/40 px-3 py-1.5"
              >
                <span class="min-w-0 flex-1 truncate text-xs text-ink" :title="rule.pattern">
                  {{ rule.pattern }}
                </span>
                <ToggleSwitch :on="rule.enabled" @toggle="toggleKeyword(rule.ruleId, !rule.enabled)" />
                <button
                  type="button"
                  class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-card hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                  :disabled="keywordRemoving === rule.ruleId"
                  aria-label="删除关键字"
                  title="删除关键字"
                  @click="removeKeyword(rule.ruleId)"
                >
                  <LoaderCircle v-if="keywordRemoving === rule.ruleId" class="size-3.5 animate-spin" />
                  <X v-else class="size-3.5" />
                </button>
              </div>
            </div>
            <p
              v-else-if="!keywordBusy"
              class="mt-2 font-hand text-[11px] text-ink-soft/70"
            >
              还没有关键字，添加后命中即可提醒
            </p>
          </div>

          <p class="px-1 font-hand text-[11px] leading-relaxed text-ink-soft/80">
            单个房间的免打扰在房间信息里设置；以上偏好通过服务器 push rules 同步到你的所有设备
          </p>
        </section>

        <!-- 账号安全 -->
        <section v-else-if="tab === 'security'" class="flex flex-col gap-3.5">
          <p class="font-hand text-xs text-ink-soft">
            修改密码后其它已登录设备不会被登出（新密码下次登录生效）
          </p>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">当前密码（认证登录的账号可留空）</span>
            <input
              v-model="oldPw"
              type="password"
              autocomplete="current-password"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
            />
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">新密码（至少 8 位）</span>
            <input
              v-model="newPw"
              type="password"
              autocomplete="new-password"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
            />
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">确认新密码</span>
            <input
              v-model="confirmPw"
              type="password"
              autocomplete="new-password"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3.5 py-2 text-sm text-ink outline-none transition-colors focus:border-accent/60"
            />
          </label>
          <p v-if="pwError" class="text-xs text-red-400">{{ pwError }}</p>
          <button
            type="button"
            class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
            :disabled="pwSaving || ssoVerifying"
            @click="changePassword()"
          >
            <LoaderCircle v-if="pwSaving" class="size-3.5 animate-spin" />
            <Check v-else-if="pwSaved" class="size-3.5" />
            {{ pwSaved ? '修改成功' : '修改密码' }}
          </button>

          <!-- SSO 二次验证进行中：认证登录的账号设置密码 -->
          <div
            v-if="ssoVerifying"
            class="rounded-2xl border border-accent/40 bg-washi-yellow/20 p-3.5"
          >
            <p class="font-hand text-xs text-ink">
              已在新标签页打开认证中心，完成验证后回来点「我已完成验证」
            </p>
            <div class="mt-2.5 flex gap-2">
              <button
                type="button"
                class="inline-flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="pwSaving"
                @click="confirmSsoVerified()"
              >
                <LoaderCircle v-if="pwSaving" class="size-3.5 animate-spin" />
                <ShieldCheck v-else class="size-3.5" />
                我已完成验证
              </button>
              <button
                type="button"
                class="rounded-full border border-line/70 px-4 py-2 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark"
                @click="cancelSsoVerify"
              >
                取消
              </button>
            </div>
          </div>

          <!-- 扫码登录新设备（MSC4108） -->
          <div class="mt-2 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <div class="flex items-center justify-between gap-3">
              <div>
                <p class="flex items-center gap-1.5 font-hand text-xs text-ink-soft">
                  <QrCode class="size-3.5" />
                  扫码登录新设备
                </p>
                <p class="mt-1 text-[11px] leading-relaxed text-ink-soft/70">
                  新设备打开登录页点「扫码登录」后，扫它的二维码即可免密授权登录
                </p>
              </div>
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95"
                @click="qrScannerOpen = true"
              >
                <QrCode class="size-3.5" />
                扫一扫
              </button>
            </div>
          </div>

          <!-- 绑定邮箱 -->
          <div class="mt-2 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="flex items-center gap-1.5 font-hand text-xs text-ink-soft">
              <Mail class="size-3.5" />
              绑定的邮箱（{{ emails.length }}）
            </p>
            <p
              v-if="emailsLoading"
              class="mt-1.5 flex items-center gap-1.5 text-[11px] text-ink-soft/70"
            >
              <LoaderCircle class="size-3 animate-spin" />
              正在读取…
            </p>
            <template v-else>
              <div
                v-for="t in emails"
                :key="t.address"
                class="mt-2 flex items-center gap-2"
              >
                <p class="min-w-0 flex-1 truncate text-[11px] text-ink">{{ t.address }}</p>
                <button
                  type="button"
                  class="shrink-0 rounded-full border border-line/70 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
                  :disabled="removingEmail !== null"
                  @click="removeEmail(t.address)"
                >
                  <LoaderCircle v-if="removingEmail === t.address" class="inline size-3 animate-spin" />
                  解绑
                </button>
              </div>
              <p v-if="emails.length === 0" class="mt-1.5 text-[11px] leading-relaxed text-ink-soft/70">
                还没有绑定邮箱。绑定后忘记密码时可以用邮箱一键找回（登录页「忘记密码」），建议尽早绑定，避免账号丢失。
              </p>

              <!-- 添加邮箱：输入 → 发验证邮件 → 点链接后输密码绑定 -->
              <template v-if="emailStage === 'input'">
                <div class="mt-2.5 flex items-center gap-2">
                  <input
                    v-model="emailInput"
                    type="email"
                    placeholder="you@example.com"
                    class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                    @keydown.enter="sendEmailToken()"
                  />
                  <button
                    type="button"
                    class="flex shrink-0 items-center gap-1 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60 disabled:hover:scale-100"
                    :disabled="emailBusy || !emailInput.trim()"
                    @click="sendEmailToken()"
                  >
                    <LoaderCircle v-if="emailBusy" class="size-3 animate-spin" />
                    <MailPlus v-else class="size-3" />
                    发验证邮件
                  </button>
                </div>
              </template>
              <div v-else class="mt-2.5 rounded-xl bg-washi-yellow/20 p-2.5">
                <p class="text-[11px] leading-relaxed text-ink">
                  验证邮件已发到
                  <span class="font-medium">{{ emailPending?.email }}</span>
                  ，去邮箱里点一下验证链接，回来确认绑定。
                </p>
                <div class="mt-2 flex items-center gap-2">
                  <input
                    v-model="emailPw"
                    type="password"
                    placeholder="当前密码（认证登录的账号可留空）…"
                    autocomplete="current-password"
                    class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                    @keydown.enter="confirmEmailBind()"
                  />
                  <button
                    type="button"
                    class="shrink-0 rounded-full bg-accent px-3.5 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60 disabled:hover:scale-100"
                    :disabled="emailBusy"
                    @click="confirmEmailBind()"
                  >
                    <LoaderCircle v-if="emailBusy" class="size-3 animate-spin" />
                    绑定
                  </button>
                </div>
                <!-- SSO 二次验证进行中：认证登录的账号绑定邮箱 -->
                <div
                  v-if="emailSsoVerifying"
                  class="mt-2 rounded-xl border border-accent/40 bg-paper-card/70 p-2.5"
                >
                  <p class="font-hand text-[11px] leading-relaxed text-ink">
                    已在新标签页打开认证中心，完成验证后回来点「我已完成验证」
                  </p>
                  <div class="mt-2 flex gap-2">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                      :disabled="emailBusy"
                      @click="confirmEmailSsoVerified()"
                    >
                      <LoaderCircle v-if="emailBusy" class="size-3 animate-spin" />
                      <ShieldCheck v-else class="size-3" />
                      我已完成验证
                    </button>
                    <button
                      type="button"
                      class="rounded-full border border-line/70 px-3.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                      @click="cancelEmailSsoVerify()"
                    >
                      取消
                    </button>
                  </div>
                </div>
                <button
                  type="button"
                  class="mt-1.5 text-[10px] text-ink-soft underline underline-offset-2 transition-colors hover:text-ink"
                  @click="resetEmailFlow()"
                >
                  换个邮箱 / 取消
                </button>
              </div>
              <p v-if="emailError" class="mt-1.5 text-[11px] leading-relaxed text-red-400">
                {{ emailError }}
              </p>
            </template>
          </div>

          <!-- 已忽略用户 -->
          <div class="mt-2 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
            <p class="font-hand text-xs text-ink-soft">已忽略的用户（{{ ignoredList.length }}）</p>
            <p v-if="ignoredList.length === 0" class="mt-1.5 text-[11px] leading-relaxed text-ink-soft/70">
              还没有忽略任何人。在房间信息 → 成员列表里可以忽略骚扰你的用户，忽略后 TA 的新消息不会再推送给你。
            </p>
            <div
              v-for="id in ignoredList"
              :key="id"
              class="mt-2 flex items-center gap-2"
            >
              <p class="min-w-0 flex-1 truncate text-[11px] text-ink">{{ id }}</p>
              <button
                type="button"
                class="shrink-0 rounded-full border border-line/70 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
                :disabled="unignoring !== null"
                @click="unignore(id)"
              >
                <LoaderCircle v-if="unignoring === id" class="inline size-3 animate-spin" />
                取消忽略
              </button>
            </div>
          </div>

          <!-- 危险区 -->
          <div class="mt-4 rounded-2xl border border-red-400/40 bg-red-400/5 p-3.5">
            <p class="flex items-center gap-1.5 font-hand text-xs text-red-400">
              <Bomb class="size-3.5" />
              危险区
            </p>

            <!-- 退出所有设备 -->
            <div class="mt-2.5 flex items-center justify-between gap-3">
              <p class="text-[11px] leading-relaxed text-ink-soft">
                把所有设备（包括这一台）都踢下线，之后需要重新登录
              </p>
              <button
                v-if="!logoutAllArmed"
                type="button"
                class="shrink-0 rounded-full border border-red-400/50 px-3 py-1.5 font-hand text-[11px] text-red-400 transition-colors hover:bg-red-400/10"
                @click="logoutAllArmed = true"
              >
                退出所有设备
              </button>
              <span v-else class="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  class="rounded-full border border-line/70 px-2.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="logoutAllArmed = false"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="rounded-full bg-red-400 px-2.5 py-1.5 font-hand text-[11px] text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                  :disabled="logoutAllBusy"
                  @click="doLogoutAll()"
                >
                  <LoaderCircle v-if="logoutAllBusy" class="inline size-3 animate-spin" />
                  确认全部退出
                </button>
              </span>
            </div>

            <hr class="my-3 border-line/40" />

            <!-- 注销账号 -->
            <p class="text-[11px] leading-relaxed text-ink-soft">
              注销后账号无法恢复，房间成员身份与内容将被移除
            </p>
            <div v-if="deactArmed" class="mt-2 flex flex-col gap-2">
              <input
                v-model="deactPw"
                type="password"
                placeholder="输入密码确认注销…"
                autocomplete="current-password"
                class="rounded-xl border border-red-400/50 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-red-400"
                @keydown.enter="doDeactivate()"
              />
              <p v-if="deactError" class="text-[11px] text-red-400">{{ deactError }}</p>
              <div class="flex gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="cancelDeactivate()"
                >
                  再想想
                </button>
                <button
                  type="button"
                  class="flex-1 rounded-full bg-red-400 px-3 py-1.5 font-hand text-[11px] text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                  :disabled="deactBusy || !deactPw"
                  @click="doDeactivate()"
                >
                  <LoaderCircle v-if="deactBusy" class="inline size-3 animate-spin" />
                  确认注销（不可恢复）
                </button>
              </div>
            </div>
            <button
              v-else
              type="button"
              class="mt-2 w-full rounded-full border border-red-400/50 px-3 py-1.5 font-hand text-[11px] text-red-400 transition-colors hover:bg-red-400/10"
              @click="deactArmed = true"
            >
              注销这个账号
            </button>
          </div>
        </section>

        <!-- 会话 -->
        <section v-else-if="tab === 'sessions'" class="flex flex-col gap-2">
          <div v-if="devicesLoading" class="flex items-center justify-center gap-2 py-8 font-hand text-sm text-ink-soft">
            <LoaderCircle class="size-4 animate-spin" />
            正在清点登录的设备…
          </div>
          <template v-else>
            <div
              v-for="device in devices"
              :key="device.device_id"
              class="flex items-center gap-3 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-2.5"
            >
              <span
                class="grid size-9 shrink-0 place-items-center rounded-xl text-white"
                :class="device.device_id === matrix.session.value?.deviceId ? 'bg-emerald-400' : 'bg-ink-soft/70'"
              >
                <ShieldCheck class="size-4" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-sm text-ink">
                  {{ device.display_name || '未命名设备' }}
                  <span
                    v-if="device.device_id === matrix.session.value?.deviceId"
                    class="ml-1 rounded-full bg-emerald-400/20 px-1.5 py-0.5 text-[10px] text-emerald-500"
                  >当前设备</span>
                </p>
                <p class="truncate text-[11px] text-ink-soft">
                  {{ device.device_id }}<template v-if="device.last_seen_ip"> · {{ device.last_seen_ip }}</template>
                </p>
              </div>
              <button
                type="button"
                class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:cursor-wait disabled:opacity-60"
                :aria-label="`重命名设备 ${device.display_name || device.device_id}`"
                title="重命名此设备"
                :disabled="renamingId !== null"
                @click="startRename(device)"
              >
                <Pencil class="size-4" />
              </button>
              <button
                v-if="device.device_id !== matrix.session.value?.deviceId"
                type="button"
                class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400"
                :aria-label="`下线设备 ${device.display_name || device.device_id}`"
                title="下线此设备"
                @click="startRemove(device.device_id)"
              >
                <LogOut class="size-4" />
              </button>
            </div>
            <!-- 设备改名 -->
            <div
              v-if="renamingId"
              class="flex items-center gap-2 rounded-2xl border border-accent/50 bg-washi-yellow/20 px-3.5 py-2.5"
            >
              <input
                v-model="renameInput"
                type="text"
                maxlength="100"
                placeholder="给这台设备起个好认的名字…"
                class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                @keydown.enter="confirmRename()"
              />
              <button
                type="button"
                class="shrink-0 rounded-full bg-accent px-3 py-1.5 font-hand text-xs text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="renaming || !renameInput.trim()"
                @click="confirmRename()"
              >
                <LoaderCircle v-if="renaming" class="inline size-3 animate-spin" />
                保存
              </button>
              <button
                type="button"
                class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="取消改名"
                title="取消改名"
                @click="cancelRename()"
              >
                <X class="size-4" />
              </button>
            </div>
            <!-- 下线密码确认 -->
            <div
              v-if="removingId"
              class="flex items-center gap-2 rounded-2xl border border-accent/50 bg-washi-yellow/20 px-3.5 py-2.5"
            >
              <input
                v-model="removePw"
                type="password"
                placeholder="输入密码确认下线…"
                autocomplete="current-password"
                class="min-w-0 flex-1 rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                @keydown.enter="confirmRemove()"
              />
              <button
                type="button"
                class="shrink-0 rounded-full bg-red-400 px-3 py-1.5 font-hand text-xs text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="removing || !removePw"
                @click="confirmRemove()"
              >
                确认下线
              </button>
            </div>
            <p v-if="devices.length === 0" class="py-4 text-center font-hand text-xs text-ink-soft">
              没有查询到其它设备
            </p>
          </template>
        </section>

        <!-- 关于 -->
        <section v-else class="flex flex-col gap-3 text-sm text-ink">
          <div class="flex items-center gap-5 pt-4 pb-6">
            <img
              :src="theme === 'dark' ? '/dark.webp' : '/light.webp'"
              alt="SomoeChat LOGO"
              class="size-20 shrink-0 rounded-2xl border border-line object-cover shadow-page"
              decoding="async"
            />
            <div class="min-w-0">
              <p class="font-hand text-base text-ink">
                {{ chatConfig.brandStart }}<span class="text-accent">{{ chatConfig.brandAccent }}</span>
              </p>
              <p class="mt-1 text-xs text-ink-soft">手账风 Matrix 聊天客户端</p>
              <p class="mt-1.5 inline-flex items-center gap-1.5 rounded-full bg-accent/10 px-2.5 py-0.5 text-[10px] font-semibold text-accent">
                v{{ appVersion }}
              </p>
            </div>
          </div>

          <!-- 基本信息 -->
          <div class="flex flex-col gap-1 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3 text-xs text-ink-soft">
            <p class="pb-0.5 font-hand text-xs text-ink-soft/80">基本信息</p>
            <p class="flex items-center gap-2">
              <Server class="size-3.5 shrink-0" />
              服务器：<span class="break-all text-ink">{{ homeserver }}</span>
            </p>
            <p v-if="serverVersionText">
              后端版本：<span class="text-ink">{{ serverVersionText }}</span>
            </p>
            <p v-if="matrix.localUserCount.value !== null">
              注册用户：<span class="text-ink">{{ matrix.localUserCount.value }}</span> 人
            </p>
            <p>协议版本：{{ matrix.serverVersions.value.length > 0 ? matrix.serverVersions.value.join('、') : '加载中…' }}</p>
            <p v-if="roomVersionsText">房间版本：{{ roomVersionsText }}</p>
            <p>我的账号：<span class="break-all">{{ myId }}</span></p>
          </div>

          <!-- 链接与主理人（条目来自 instance 配置，空则隐藏整卡） -->
          <div
            v-if="chatConfig.aboutLinks.length > 0 || chatConfig.aboutOwner"
            class="flex flex-col gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3 text-xs text-ink-soft"
          >
            <p class="font-hand text-xs text-ink-soft/80">链接</p>
            <a
              v-for="l in chatConfig.aboutLinks"
              :key="l.url"
              :href="l.url"
              target="_blank"
              rel="noreferrer"
              class="group flex items-center gap-2.5 rounded-xl border border-line/50 bg-paper/60 px-2.5 py-2 transition-colors hover:border-accent/50"
            >
              <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-accent/10 text-accent">
                <component :is="aboutLinkIcons[l.icon]" class="size-4" />
              </span>
              <span class="min-w-0 flex-1">
                <span class="block text-ink">{{ l.title }}<span v-if="l.note" class="ml-1.5 text-[10px] text-ink-soft">{{ l.note }}</span></span>
                <span class="block truncate text-[11px] text-ink-soft">{{ l.subtitle }}</span>
              </span>
              <ExternalLink class="size-3.5 shrink-0 text-ink-soft/50 transition-colors group-hover:text-accent" />
            </a>
            <!-- 主理人：与互联联邦卡片同款样式 -->
            <div
              v-if="chatConfig.aboutOwner"
              class="flex items-center gap-2.5 rounded-xl border border-line/50 bg-paper/60 px-2.5 py-2 transition-colors hover:border-accent/50"
            >
              <div
                class="grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg text-sm font-bold text-white"
                :style="{ backgroundColor: chatConfig.aboutOwner.color || '#8a8a8a' }"
              >
                <img
                  v-if="chatConfig.aboutOwner.avatar && !brokenFedIcons['about-owner']"
                  :src="chatConfig.aboutOwner.avatar"
                  alt=""
                  class="size-full object-cover"
                  loading="lazy"
                  @error="brokenFedIcons['about-owner'] = true"
                />
                <span v-else class="uppercase">{{ chatConfig.aboutOwner.name.charAt(0) }}</span>
              </div>
              <div class="min-w-0 flex-1">
                <p class="flex items-baseline gap-1.5">
                  <span class="shrink-0 text-ink">{{ chatConfig.aboutOwner.name }}</span>
                  <span class="truncate font-mono text-[10px] text-ink-soft/80">{{ chatConfig.aboutOwner.server }}</span>
                </p>
                <p class="truncate text-[11px] leading-relaxed text-ink-soft">{{ chatConfig.aboutOwner.description ?? chatConfig.aboutOwner.name }}</p>
              </div>
              <div class="flex shrink-0 flex-col items-end gap-0.5 text-[11px] leading-tight">
                <a
                  v-if="chatConfig.aboutOwner.blogUrl"
                  :href="chatConfig.aboutOwner.blogUrl"
                  target="_blank"
                  rel="noreferrer"
                  class="text-accent transition-colors hover:underline"
                  >博客 ↗</a
                >
                <a
                  v-if="chatConfig.aboutOwner.chatUrl"
                  :href="chatConfig.aboutOwner.chatUrl"
                  target="_blank"
                  rel="noreferrer"
                  class="text-accent transition-colors hover:underline"
                  >聊天室 ↗</a
                >
              </div>
            </div>
          </div>

          <!-- 互联联邦：朋友们的聊天室 -->
          <div
            v-if="chatConfig.federatedHomeservers.length > 0"
            class="flex flex-col gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3 text-xs text-ink-soft"
          >
            <p class="font-hand text-xs text-ink-soft/80">
              互联联邦 · 朋友们的聊天室（{{ chatConfig.federatedHomeservers.length }} 个站点）
            </p>
            <div class="flex flex-col gap-1.5">
              <div
                v-for="f in chatConfig.federatedHomeservers"
                :key="f.url + '|' + f.label"
                class="flex items-center gap-2.5 rounded-xl border border-line/50 bg-paper/60 px-2.5 py-2 transition-colors hover:border-accent/50"
              >
                <div
                  class="grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg text-sm font-bold text-white"
                  :style="{ backgroundColor: f.color || '#8a8a8a' }"
                >
                  <img
                    v-if="f.icon && !brokenFedIcons[f.label]"
                    :src="f.icon"
                    alt=""
                    class="size-full object-cover"
                    loading="lazy"
                    @error="brokenFedIcons[f.label] = true"
                  />
                  <span v-else class="uppercase">{{ (f.siteName ?? f.label).charAt(0) }}</span>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="flex items-baseline gap-1.5">
                    <span class="shrink-0 text-ink">{{ f.siteName ?? f.label }}</span>
                    <span class="truncate font-mono text-[10px] text-ink-soft/80">{{ f.url.replace('https://', '') }}</span>
                  </p>
                  <p class="truncate text-[11px] leading-relaxed text-ink-soft">{{ f.description ?? f.label }}</p>
                </div>
                <div class="flex shrink-0 flex-col items-end gap-0.5 text-[11px] leading-tight">
                  <a
                    v-if="f.blog"
                    :href="f.blog"
                    target="_blank"
                    rel="noreferrer"
                    class="text-accent transition-colors hover:underline"
                    >博客 ↗</a
                  >
                  <a
                    :href="f.site"
                    target="_blank"
                    rel="noreferrer"
                    class="text-accent transition-colors hover:underline"
                    >聊天室 ↗</a
                  >
                </div>
              </div>
            </div>
            <p class="text-[11px] leading-relaxed text-ink-soft/80">
              以上站点与本站同属一个 Matrix 联邦网络；在登录页服务器下拉的「互联联邦」分组中选择对方服务器，即可用对方账号登录。
            </p>
          </div>

          <!-- 服务器实验特性（unstable features） -->
          <div
            v-if="unstableFeatures.length > 0"
            class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3 text-xs text-ink-soft"
          >
            <button
              type="button"
              class="flex w-full items-center gap-1.5 text-left font-hand text-xs text-ink-soft transition-colors hover:text-ink"
              @click="showUnstableList = !showUnstableList"
            >
              实验特性旗标（{{ unstableFeatures.length }}）
              <component :is="showUnstableList ? ChevronUp : ChevronDown" class="ml-auto size-3.5" />
            </button>
            <p v-if="!showUnstableList" class="mt-1 text-[11px] leading-relaxed text-ink-soft/70">
              服务器声明支持 {{ unstableFeatures.length }} 项 Matrix 提案 / 实验能力。
            </p>
            <div v-else class="mt-2 flex flex-wrap gap-1.5">
              <span
                v-for="f in unstableFeatures"
                :key="f"
                class="rounded-full bg-paper-dark px-2 py-0.5 font-mono text-[10px] text-ink-soft"
              >{{ f }}</span>
            </div>
          </div>
          <p class="text-xs leading-relaxed text-ink-soft">
            基于 Matrix 协议（Tuwunel 后端）构建。奶油纸色、和纸胶带与手写字体，
            像在手账本上和朋友聊天一样温柔。由
            <a :href="appAuthor.blog" target="_blank" rel="noreferrer" class="text-accent transition-colors hover:underline">{{
              appAuthor.name
            }}</a>
            开发维护。
          </p>
          </section>
      </form>
        </div>
      </div>
    </div>

    <!-- 扫码登录新设备：相机扫描器（Teleport 全屏浮层） -->
    <RendezvousScannerModal v-if="qrScannerOpen" @close="qrScannerOpen = false" />
  </div>
</template>
