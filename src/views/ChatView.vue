<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  AtSign,
  Bell,
  BellOff,
  BellRing,
  Bookmark,
  CalendarDays,
  Check,
  ChevronDown,
  Copy,
  Forward,
  History,
  Info,
  Keyboard,
  LoaderCircle,
  Lock,
  LogIn,
  LogOut,
  Menu,
  MessageCircle,
  MessageSquarePlus,
  Paperclip,
  Pin,
  RotateCw,
  Search,
  Settings,
  Trash,
  Users,
  X,
} from '@lucide/vue'
import type { MatrixEvent } from '../lib/matrix/types'
import { isRecord, readString } from '../lib/matrix/types'
import { formatClock } from '../utils/format'
import type { BookmarkEntry } from '../lib/matrix/client'
import { matrix, messageBodyOf } from '../lib/matrix/client'
import { chatConfig } from '../config/chat.config'
import { useAppSettings } from '../composables/useAppSettings'
import { useTheme } from '../composables/useTheme'
import { useReminders } from '../composables/useReminders'
import RoomList from '../components/RoomList.vue'
import MessageList from '../components/MessageList.vue'
import MessageComposer from '../components/MessageComposer.vue'
import ThreadPanel from '../components/ThreadPanel.vue'
import ThemeToggle from '../components/ThemeToggle.vue'
import UserAvatar from '../components/UserAvatar.vue'
import SettingsModal from '../components/SettingsModal.vue'
import ForwardModal from '../components/ForwardModal.vue'
import MentionsModal from '../components/MentionsModal.vue'
import NotifyHistoryPanel from '../components/NotifyHistoryPanel.vue'
import RoomSearchModal from '../components/RoomSearchModal.vue'
import QuickSwitcher from '../components/QuickSwitcher.vue'
import UserCard from '../components/UserCard.vue'
import AppLock from '../components/AppLock.vue'
import BookmarksModal from '../components/BookmarksModal.vue'
import CreateRoomModal from '../components/CreateRoomModal.vue'
import RoomInfoDrawer from '../components/RoomInfoDrawer.vue'
import RoomInfoPanel from '../components/RoomInfoPanel.vue'
import Lightbox from '../components/Lightbox.vue'
import { roomExport } from '../lib/roomExport'

const router = useRouter()
const route = useRoute()

// ---------- 页面路由：房间 ↔ URL 双向同步 + 刷新恢复上次房间 ----------

/** 最后一次打开的房间 id（刷新/重新登录后恢复到同一会话） */
const LAST_ROOM_KEY = 'somoe-chat-last-room'

/** 地址栏中的房间 id（/chat/:roomId?；数组/空串归一为 null） */
const routeRoomId = computed(() => {
  const v = route.params.roomId
  const id = Array.isArray(v) ? v[0] : v
  return typeof id === 'string' && id !== '' ? id : null
})

// URL → 状态：前进/后退/刷新/直达链接都按地址栏切换房间
watch(
  routeRoomId,
  (id) => {
    if (id && id !== matrix.activeRoomId.value) matrix.setActiveRoom(id)
  },
  { immediate: true },
)

// 状态 → URL：列表点击/快捷键/通知跳转切房后回写地址栏，并记住最后房间
watch(
  () => matrix.activeRoomId.value,
  (id) => {
    if (id) {
      localStorage.setItem(LAST_ROOM_KEY, id)
      if (routeRoomId.value !== id) void router.replace({ name: 'chat', params: { roomId: id } })
    } else if (routeRoomId.value) {
      void router.replace({ name: 'chat' })
    }
  },
)

// 无房间参数的冷启动：全量同步完成后恢复上次房间（仍存在且已加入才算）
watch(
  () => matrix.initialSyncDone.value,
  (done) => {
    if (!done || matrix.activeRoomId.value) return
    const last = localStorage.getItem(LAST_ROOM_KEY)
    if (last && matrix.rooms.get(last)?.membershipState === 'join') {
      void router.replace({ name: 'chat', params: { roomId: last } })
    }
  },
  { immediate: true },
)

const drawerOpen = ref(false)
const showSettings = ref(false)

/** 应用版本号（chat.config.ts 的 appVersion，侧栏标题角标用） */
const appVersion = chatConfig.appVersion

const showCreate = ref(false)
const showRoomInfo = ref(false)
const replyTo = ref<MatrixEvent | null>(null)
/** 划词引用的选中文本（随回复一起发出、进引用块；普通回复为 null） */
const replyQuote = ref<string | null>(null)
const editing = ref<MatrixEvent | null>(null)
/** 图片查看器：相册模式（房间时间线内的图片/贴纸可 ←→ 翻看）或单张（URL 配图） */
interface LightboxState {
  /** 相册事件列表（按时间线顺序；单张模式为空数组） */
  events: MatrixEvent[]
  index: number
  url: string
  name: string
}
const lightbox = ref<LightboxState | null>(null)
/** 收藏夹弹窗 */
const showBookmarks = ref(false)
/** 用户名片：待展示的用户 id（null = 关闭；点击消息头像 / 昵称弹出） */
const memberCard = ref<string | null>(null)
/** 转发弹窗：待转发的源消息（空数组 = 关闭） */
const forwardSources = ref<MatrixEvent[]>([])
/** 打开中的话题串根事件 id */
const threadRootId = ref<string | null>(null)

// ---------- 消息多选批量操作 ----------

/** 多选模式：点击消息切换选中，底部换批量操作栏 */
const selectionMode = ref(false)
/** 已选中的事件 id 集合 */
const selectedIds = ref(new Set<string>())
/** 撤回按钮两步确认 */
const redactArmed = ref(false)
/** 批量操作进行中（复制提示） */
const copiedAll = ref(false)

/** 已选事件（按时间线顺序） */
const selectedEvents = computed<MatrixEvent[]>(() => {
  const r = room.value
  if (!r) return []
  return r.timeline.filter((e) => selectedIds.value.has(e.event_id))
})

/** 已选中且可撤回的自己的消息（本地回显 ~local. 除外） */
const ownSelectedEvents = computed(() =>
  selectedEvents.value.filter(
    (e) => e.sender === matrix.me.value && !e.event_id.startsWith('~local.'),
  ),
)

/** 点击消息（操作栏「多选」= 进入选择并选中；选中模式内 = 切换选中） */
function onToggleSelect(ev: MatrixEvent): void {
  redactArmed.value = false
  if (!selectionMode.value) {
    selectionMode.value = true
    selectedIds.value = new Set([ev.event_id])
    return
  }
  const next = new Set(selectedIds.value)
  if (next.has(ev.event_id)) next.delete(ev.event_id)
  else next.add(ev.event_id)
  selectedIds.value = next
}

function exitSelection(): void {
  selectionMode.value = false
  selectedIds.value = new Set()
  redactArmed.value = false
}

/** 批量复制文本：每行「昵称： 内容」按时间顺序拼接 */
async function copySelected(): Promise<void> {
  if (selectedEvents.value.length === 0) return
  const r = room.value
  if (!r) return
  const lines = selectedEvents.value.map(
    (ev) => `${matrix.memberName(r, ev.sender)}： ${messageBodyOf(ev)}`,
  )
  try {
    await navigator.clipboard.writeText(lines.join('\n'))
    copiedAll.value = true
    window.setTimeout(() => (copiedAll.value = false), 1500)
  } catch {
    /* 剪贴板不可用：静默 */
  }
}

/** 批量撤回自己的消息：两步确认，逐条撤回（失败不中断，结束后退出） */
async function redactSelected(): Promise<void> {
  if (ownSelectedEvents.value.length === 0) return
  if (!redactArmed.value) {
    redactArmed.value = true
    return
  }
  const r = room.value
  if (!r) return
  const targets = [...ownSelectedEvents.value]
  for (const ev of targets) {
    await matrix.redactEvent(r.roomId, ev, '批量撤回')
    selectedIds.value = new Set(
      Array.from(selectedIds.value).filter((id) => id !== ev.event_id),
    )
  }
  exitSelection()
}

/** 批量转发：按时间顺序打开发送弹窗 */
function forwardSelected(): void {
  if (selectedEvents.value.length === 0) return
  forwardSources.value = [...selectedEvents.value]
}

/** 换房间退出多选模式 */
watch(
  () => matrix.activeRoom.value?.roomId,
  () => {
    if (selectionMode.value) exitSelection()
  },
)

const room = computed(() => matrix.activeRoom.value)

/** 未读总数 → 浏览器标签页标题前缀「(n)」+ favicon 红点角标；卸载还原 */
const BASE_TITLE = 'somoe chat · 实时聊天小屋'
const iconLink = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
const ICON_HREF_BASE = iconLink?.href ?? ''

/** 生成带未读数角标的 favicon（内联 SVG data URL，红色圆点 + 计数） */
function iconHrefWithBadge(count: number): string {
  const label = count > 99 ? '99+' : String(count)
  const fs = label.length >= 3 ? 22 : 28
  const svg =
    `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'>` +
    `<text y='.9em' font-size='90'>💬</text>` +
    `<circle cx='76' cy='22' r='22' fill='#ef4444'/>` +
    `<text x='76' y='${(22 + Math.round(fs * 0.36)).toString()}' font-size='${fs}' fill='#fff' text-anchor='middle' font-family='sans-serif' font-weight='bold'>${label}</text>` +
    `</svg>`
  return 'data:image/svg+xml,' + encodeURIComponent(svg)
}

watch(
  () => matrix.totalUnread.value,
  (n) => {
    document.title = n > 0 ? `(${n > 99 ? '99+' : n}) ${BASE_TITLE}` : BASE_TITLE
    if (iconLink) iconLink.href = n > 0 ? iconHrefWithBadge(n) : ICON_HREF_BASE
  },
  { immediate: true },
)
onBeforeUnmount(() => {
  document.title = BASE_TITLE
  if (iconLink) iconLink.href = ICON_HREF_BASE
})

/** 首次同步未完成时的整屏加载态（同步完成前不显示空态，避免误导） */
const booting = computed(() => !matrix.initialSyncDone.value)

/** boot 面板的状态文案 */
const bootStatusText = computed(() => {
  if (matrix.connection.value === 'offline') return '连不上服务器…检查一下网络吧'
  if (matrix.connection.value === 'connecting') return '正在连接服务器…'
  return '正在收拾聊天小屋…'
})

const roomName = computed(() => (room.value ? matrix.roomDisplayName(room.value) : ''))

const memberCount = computed(() => {
  if (!room.value) return 0
  const joined = Array.from(room.value.members.values()).filter(
    (m) => m.membership === 'join',
  ).length
  return joined || room.value.joinedCount
})

/** 房间头成员头像堆叠条目 */
interface HeaderMember {
  userId: string
  name: string
  mxc?: string
}

/** 前 5 位 joined 成员（含自己）做头像堆叠；DM 不堆叠（头像本体就是对方） */
const headerMembers = computed<HeaderMember[]>(() => {
  const r = room.value
  if (!r || r.isDirect) return []
  const list: HeaderMember[] = []
  for (const m of r.members.values()) {
    if (m.membership !== 'join') continue
    list.push({ userId: m.userId, name: matrix.memberName(r, m.userId), mxc: m.avatarMxc })
    if (list.length >= 5) break
  }
  return list
})

const myName = computed(() => matrix.displayName.value || matrix.me.value)

/** 系统设置：无边距展示 */
const { edgeToEdge, roomInfoStyle } = useAppSettings()
const { theme } = useTheme()

// ---------- 侧栏 / 聊天区分割线拖拽（宽度持久化） ----------

const SIDEBAR_WIDTH_KEY = 'somoe-chat-sidebar-width'

function loadSidebarWidth(): number {
  const saved = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY))
  return Number.isFinite(saved) && saved > 0 ? saved : chatConfig.sidebarDefaultWidth
}

/** 左侧房间栏宽度（px，桌面端生效；移动端抽屉固定宽度不受影响） */
const sidebarWidth = ref(loadSidebarWidth())

watch(sidebarWidth, (w) => localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w)))

/** 主容器元素：拖拽时用它算总宽，配合 chatMinWidth 得出侧栏宽度上限 */
const shellEl = ref<HTMLElement | null>(null)

/** 右侧聊天区的最小宽度：配置值与「视窗一半」取大者，保证聊天区至少占视窗 50% */
function chatMinWidth(): number {
  return Math.max(chatConfig.chatMinWidth, window.innerWidth / 2)
}

/** 把宽度夹在 [sidebarMinWidth, 总宽 - 聊天区最小宽度] 区间内 */
function clampSidebarWidth(w: number): number {
  const total = shellEl.value?.clientWidth ?? window.innerWidth
  const max = Math.max(chatConfig.sidebarMinWidth, total - chatMinWidth())
  return Math.min(Math.max(w, chatConfig.sidebarMinWidth), max)
}

const dragging = ref(false)
let dragStartX = 0
let dragStartWidth = 0

function onDividerMouseMove(e: MouseEvent): void {
  sidebarWidth.value = clampSidebarWidth(dragStartWidth + e.clientX - dragStartX)
}

function onDividerMouseUp(): void {
  dragging.value = false
  window.removeEventListener('mousemove', onDividerMouseMove)
  window.removeEventListener('mouseup', onDividerMouseUp)
}

/** 按下分割线开始拖拽 */
function onDividerMouseDown(e: MouseEvent): void {
  dragging.value = true
  dragStartX = e.clientX
  dragStartWidth = sidebarWidth.value
  window.addEventListener('mousemove', onDividerMouseMove)
  window.addEventListener('mouseup', onDividerMouseUp)
  e.preventDefault()
}

/** 双击分割线复位到默认宽度 */
function resetSidebarWidth(): void {
  sidebarWidth.value = chatConfig.sidebarDefaultWidth
}

/** 窗口缩小时把超限的宽度收回来 */
function onWindowResize(): void {
  sidebarWidth.value = clampSidebarWidth(sidebarWidth.value)
}

function selectRoom(roomId: string, eventId?: string): void {
  matrix.setActiveRoom(roomId)
  drawerOpen.value = false
  if (eventId) void matrix.jumpToEvent(roomId, eventId)
}

// 切换房间时清掉回复/编辑/话题串状态
watch(
  () => matrix.activeRoomId.value,
  () => {
    replyTo.value = null
    replyQuote.value = null
    editing.value = null
    showRoomInfo.value = false
    threadRootId.value = null
    dateJumpOpen.value = false
    pinnedListOpen.value = false
    pinnedPreviews.value = new Map()
  },
)

// ---------- 置顶消息条（m.room.pinned_events） ----------

// ---------- 到期提醒条（稍后提醒我到点；全局，跨房间） ----------
const { dueReminders, goDue, dismissDue } = useReminders()
const dueListOpen = ref(false)

/** 置顶条展示项 */
interface PinnedEntry {
  eventId: string
  sender: string
  text: string
  ts: number
}

const pinnedListOpen = ref(false)
const pinnedPreviews = ref(new Map<string, PinnedEntry>())
const unpinningId = ref<string | null>(null)

/** 补拉置顶消息预览：时间线/事件缓存里没有的走 /context 兜底 */
async function loadPinnedPreviews(): Promise<void> {
  const r = room.value
  if (!r) return
  for (const id of r.pinnedEventIds) {
    if (pinnedPreviews.value.has(id)) continue
    // fetchEventInto 内部先查时间线和 orphanEvents 缓存，未命中再走 /context 拉取
    const ev = await matrix.fetchEventInto(r.roomId, id).catch(() => null)
    if (!ev) continue
    pinnedPreviews.value.set(id, {
      eventId: id,
      sender: matrix.senderDisplayNameOf(r, ev),
      text: matrix.replySnippetOf(ev),
      ts: ev.origin_server_ts,
    })
    pinnedPreviews.value = new Map(pinnedPreviews.value)
  }
}

watch(
  () => room.value?.pinnedEventIds,
  () => void loadPinnedPreviews(),
  { immediate: true, deep: true },
)

const pinnedEntries = computed<PinnedEntry[]>(() => {
  const r = room.value
  if (!r) return []
  return r.pinnedEventIds.map(
    (id) =>
      pinnedPreviews.value.get(id) ?? { eventId: id, sender: '', text: '正在载入…', ts: 0 },
  )
})

const latestPinned = computed(() => pinnedEntries.value[pinnedEntries.value.length - 1] ?? null)

async function jumpToPinned(eventId: string): Promise<void> {
  const r = room.value
  if (!r) return
  pinnedListOpen.value = false
  await matrix.jumpToEvent(r.roomId, eventId)
}

async function unpinPinned(eventId: string): Promise<void> {
  const r = room.value
  if (!r || unpinningId.value) return
  unpinningId.value = eventId
  try {
    await matrix.togglePinMessage(r, eventId)
  } catch {
    /* 乐观更新失败已回滚 */
  } finally {
    unpinningId.value = null
  }
}

// ---------- 跳到日期（MSC3030） ----------

const dateJumpOpen = ref(false)
const jumpDateValue = ref('')
const jumpingDate = ref(false)
const jumpDateError = ref('')

function toggleDateJump(): void {
  dateJumpOpen.value = !dateJumpOpen.value
  if (dateJumpOpen.value) {
    jumpDateValue.value = ''
    jumpDateError.value = ''
  }
}

async function doJumpToDate(): Promise<void> {
  if (!room.value || jumpingDate.value) return
  if (!jumpDateValue.value) {
    jumpDateError.value = '先选一个日期'
    return
  }
  const [y, m, d] = jumpDateValue.value.split('-').map(Number)
  const ts = new Date(y, m - 1, d).getTime()
  jumpingDate.value = true
  jumpDateError.value = ''
  try {
    const ok = await matrix.jumpToDate(room.value.roomId, ts)
    if (!ok) {
      jumpDateError.value = '这天前后都没有找到消息'
      return
    }
    dateJumpOpen.value = false
  } catch {
    jumpDateError.value = '跳转失败，稍后再试'
  } finally {
    jumpingDate.value = false
  }
}

function startReply(ev: MatrixEvent, quote?: string): void {
  editing.value = null
  replyTo.value = ev
  const q = quote?.trim()
  replyQuote.value = q && q.length > 0 ? q : null
}

function startEdit(ev: MatrixEvent): void {
  replyTo.value = null
  replyQuote.value = null
  editing.value = ev
}

/** 输入框空按 ↑：编辑自己最近一条可编辑消息（文本类、未撤回、跳过本地回显，从时间线尾部向前找） */
function editLastOwnMessage(): void {
  const r = room.value
  if (!r) return
  for (let i = r.timeline.length - 1; i >= 0; i--) {
    const ev = r.timeline[i]
    if (ev.sender !== matrix.me.value || ev.type !== 'm.room.message') continue
    if (ev.event_id.startsWith('~local.') && ev.unsigned?.failed !== true) continue
    if (r.redactedIds.has(ev.event_id)) continue
    const msgtype = readString(ev.content['msgtype']) ?? 'm.text'
    if (msgtype !== 'm.text' && msgtype !== 'm.emote' && msgtype !== 'm.notice') continue
    startEdit(ev)
    return
  }
}

function openThread(rootId: string): void {
  threadRootId.value = rootId
  if (room.value) void matrix.loadThread(room.value.roomId, rootId)
}

/** 从房间信息抽屉打开话题串：先关抽屉再开侧板 */
function onDrawerThread(rootId: string): void {
  showRoomInfo.value = false
  openThread(rootId)
}

/** GIF / 贴纸：缩略图会被服务器压成静态帧，必须走原图管线 */
function isAnimatedImage(ev: MatrixEvent): boolean {
  if (ev.type === 'm.sticker') return true
  const info = ev.content['info']
  const mime = isRecord(info) ? readString(info['mimetype']) : null
  return mime === 'image/gif' || /\.gif$/i.test(readString(ev.content['body']) ?? '')
}

/**
 * 取能立刻显示的图片 URL（优先缓存命中，点击即开不等待）：
 * GIF / 贴纸 → 原图（气泡已在用，缓存命中）；普通图 → 气泡同款 720px 缩略图（缓存命中）。
 */
async function quickImageUrl(ev: MatrixEvent, mxc: string): Promise<string | null> {
  const anim = isAnimatedImage(ev)
  const first = anim
    ? await matrix.resolveMediaDownload(mxc).catch(() => null)
    : await matrix.resolveImage(mxc, 720).catch(() => null)
  if (first !== null) return first
  // 首选管线失败（如窗口外图片缩略图未生成）：换另一条管线兜底
  return anim
    ? matrix.resolveImage(mxc, 720).catch(() => null)
    : matrix.resolveMediaDownload(mxc).catch(() => null)
}

/** 原图到位后升级 Lightbox（翻页/关闭了就不动） */
async function upgradeToFull(events: MatrixEvent[], index: number, mxc: string): Promise<void> {
  try {
    const full = await matrix.resolveMediaDownload(mxc)
    const lb = lightbox.value
    if (lb && lb.events === events && lb.index === index) lb.url = full
  } catch {
    /* 原图拉不到就保持缩略图 */
  }
}

async function openMedia(ev: MatrixEvent): Promise<void> {
  const r = room.value
  const mxc = readString(ev.content['url'])
  if (!mxc || !r) return
  // 相册：当前房间时间线里未撤回的图片 / 贴纸，按序排列
  const events = r.timeline.filter(
    (e) =>
      !r.redactedIds.has(e.event_id) &&
      (e.type === 'm.sticker' ||
        (e.type === 'm.room.message' && readString(e.content['msgtype']) === 'm.image')),
  )
  let index = events.findIndex((e) => e.event_id === ev.event_id)
  if (index < 0) {
    events.push(ev)
    index = events.length - 1
  }
  // 先用缓存里的 URL 立即打开（不等原图全量下载，消除点击后 3-4 秒黑等）
  const url = await quickImageUrl(ev, mxc)
  if (!url) return
  lightbox.value = {
    events,
    index,
    url,
    name: readString(ev.content['body']) ?? '图片',
  }
  // 普通图后台升级原图（更多细节）；GIF / 贴纸已是原图
  if (!isAnimatedImage(ev)) void upgradeToFull(events, index, mxc)
}

/** 相册跳到指定序号（缩略图条直达；← → 翻页的底层实现）：先用缓存缩略图即时切换，再后台升级原图 */
async function gotoLightbox(index: number): Promise<void> {
  const lb = lightbox.value
  if (!lb || index < 0 || index >= lb.events.length || index === lb.index) return
  const ev = lb.events[index]!
  const mxc = readString(ev.content['url'])
  if (!mxc) return
  lb.index = index
  lb.name = readString(ev.content['body']) ?? '图片'
  // 先用缓存里的 URL 即时切图，再后台升级原图
  const url = await quickImageUrl(ev, mxc)
  if (url && lightbox.value === lb && lb.index === index) lb.url = url
  if (url && !isAnimatedImage(ev)) void upgradeToFull(lb.events, index, mxc)
}

/** 相册翻页（← →） */
async function stepLightbox(delta: number): Promise<void> {
  const lb = lightbox.value
  if (!lb || lb.events.length < 2) return
  await gotoLightbox((lb.index + delta + lb.events.length) % lb.events.length)
}

/** 顶栏一键静音当前房间（乐观更新，失败自动回滚） */
const muteBusy = ref(false)
const roomMuted = computed(() => (room.value ? matrix.mutedRooms.has(room.value.roomId) : false))

async function toggleRoomMute(): Promise<void> {
  if (!room.value || muteBusy.value) return
  muteBusy.value = true
  try {
    await matrix.toggleMuteRoom(room.value.roomId, !roomMuted.value)
  } catch {
    /* 乐观更新已在 client 内回滚 */
  } finally {
    muteBusy.value = false
  }
}

/** 媒体库「定位」：关抽屉并跳到原消息（高亮闪烁） */
function locateEvent(eventId: string): void {
  const r = room.value
  if (!r) return
  showRoomInfo.value = false
  void matrix.jumpToEvent(r.roomId, eventId)
}

/** 收藏夹跳转：切到目标房间并定位原消息 */
function onBookmarkJump(entry: BookmarkEntry): void {
  showBookmarks.value = false
  void matrix.jumpToEvent(entry.roomId, entry.eventId)
}

// ---------- 提及收件箱 ----------

/** 提及收件箱弹窗 */
const showMentions = ref(false)

/** 未读提及角标（各房间服务器 highlight_count 之和，含关键字命中） */
const totalHighlight = computed(() =>
  Array.from(matrix.rooms.values())
    .filter((r) => r.membershipState === 'join')
    .reduce((sum, r) => sum + r.highlightCount, 0),
)

/** 提及收件箱跳转：关弹窗 → 切房 → 定位原消息 */
function onMentionJump(roomId: string, eventId: string): void {
  showMentions.value = false
  void matrix.jumpToEvent(roomId, eventId)
}

// ---------- 通知历史 ----------

/** 通知历史弹窗 */
const showNotifyHistory = ref(false)

/** 通知历史跳转：关弹窗 → 切房 → 定位原消息 */
function onNotifyHistoryJump(roomId: string, eventId: string): void {
  showNotifyHistory.value = false
  void matrix.jumpToEvent(roomId, eventId)
}

/** 房间内搜索弹窗 */
const showRoomSearch = ref(false)

/** 全局（跨全部房间）消息搜索弹窗 */
const showGlobalSearch = ref(false)

/** 快速切换房间弹窗（Ctrl+K） */
const showQuickSwitch = ref(false)

/** 快速切换房间：切换并关闭面板（移动端同时收起房间抽屉） */
function onQuickSwitchSelect(roomId: string): void {
  showQuickSwitch.value = false
  drawerOpen.value = false
  matrix.setActiveRoom(roomId)
}

/** 搜索结果跳转：关弹窗 → 定位原消息（房间不变） */
function onRoomSearchJump(eventId: string): void {
  showRoomSearch.value = false
  const r = matrix.activeRoom.value
  if (r) void matrix.jumpToEvent(r.roomId, eventId)
}

/** 全局搜索结果跳转：关弹窗 → 切到结果所在房间并定位原消息 */
function onGlobalSearchJump(eventId: string, roomId?: string): void {
  showGlobalSearch.value = false
  if (!roomId) return
  void matrix.jumpToEvent(roomId, eventId)
}

/** URL 预览配图 / 外链图片放大查看（单张模式，无相册翻页） */
function openUrlMedia(url: string, name: string): void {
  lightbox.value = { events: [], index: -1, url, name }
}

function onRoomDone(roomId: string): void {
  showCreate.value = false
  drawerOpen.value = false
  matrix.setActiveRoom(roomId)
}

function onOpenRoom(roomId: string): void {
  showRoomInfo.value = false
  matrix.setActiveRoom(roomId)
}

async function logout(): Promise<void> {
  await matrix.logout()
  router.push({ name: 'login' })
}

/** 退出登录确认弹窗 */
const showLogoutConfirm = ref(false)

function onKeydownLogoutConfirm(e: KeyboardEvent): void {
  if (e.key === 'Escape') showLogoutConfirm.value = false
}

watch(showLogoutConfirm, (open) => {
  if (open) window.addEventListener('keydown', onKeydownLogoutConfirm)
  else window.removeEventListener('keydown', onKeydownLogoutConfirm)
})

// 会话被清除（退出所有设备 / 注销账号）时自动回到登录页
watch(
  () => matrix.session.value,
  (s) => {
    if (!s) void router.push({ name: 'login' })
  },
)

onMounted(() => {
  matrix.start()
  window.addEventListener('resize', onWindowResize)
  window.addEventListener('keydown', onGlobalKeydown)
  window.addEventListener('dragenter', onDragEnter)
  window.addEventListener('dragover', onDragOver)
  window.addEventListener('dragleave', onDragLeave)
  window.addEventListener('drop', onDrop)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', onWindowResize)
  window.removeEventListener('mousemove', onDividerMouseMove)
  window.removeEventListener('mouseup', onDividerMouseUp)
  window.removeEventListener('keydown', onGlobalKeydown)
  window.removeEventListener('dragenter', onDragEnter)
  window.removeEventListener('dragover', onDragOver)
  window.removeEventListener('dragleave', onDragLeave)
  window.removeEventListener('drop', onDrop)
})

// ---------- 拖拽文件上传（拖进窗口即显示遮罩，松手进附件暂存区） ----------

const composerRef = ref<{
  handleDroppedFiles: (files: File[]) => void
  mentionUser: (userId: string) => void
} | null>(null)
/** dragenter / dragleave 嵌套计数（子元素进出会成对触发） */
const dragDepth = ref(0)
const dragOver = computed(() => dragDepth.value > 0)

function onDragEnter(e: DragEvent): void {
  if (!e.dataTransfer?.types.includes('Files')) return
  dragDepth.value += 1
}

function onDragOver(e: DragEvent): void {
  if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
}

function onDragLeave(): void {
  if (dragDepth.value > 0) dragDepth.value -= 1
}

function onDrop(e: DragEvent): void {
  dragDepth.value = 0
  if (!e.dataTransfer) return
  const files = Array.from(e.dataTransfer.files)
  if (files.length === 0) return
  e.preventDefault()
  composerRef.value?.handleDroppedFiles(files)
}

/** 全局快捷键：Ctrl/Cmd+K 快速切换房间；? 弹快捷键速查；Alt+↑/↓ 切换房间 */
function onGlobalKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && showShortcuts.value) {
    showShortcuts.value = false
    return
  }
  // Esc 退出消息多选模式
  if (e.key === 'Escape' && selectionMode.value) {
    exitSelection()
    return
  }
  // Alt+↑ / Alt+↓：在已加入房间（非空间）里按列表顺序切换
  if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    if (isTypingTarget(e.target)) return
    e.preventDefault()
    stepRoom(e.key === 'ArrowUp' ? -1 : 1)
    return
  }
  // ?（Shift+/）打开快捷键速查——焦点在输入类元素里时不抢
  if (e.key === '?' && !isTypingTarget(e.target)) {
    e.preventDefault()
    showShortcuts.value = true
    return
  }
  // Ctrl/Cmd+Shift+F：跨全部房间的全局消息搜索（先于 Ctrl+F 判定，避免被吞）
  if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
    e.preventDefault()
    showGlobalSearch.value = true
    return
  }
  // Ctrl/Cmd+F：打开当前房间的消息搜索（抢过浏览器原生查找）
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
    if (!room.value) return
    e.preventDefault()
    showRoomSearch.value = true
    return
  }
  // Ctrl/Cmd+1..9：切换列表里第 n 个已加入房间（非空间；抢过浏览器标签页切换）
  if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key >= '1' && e.key <= '9') {
    const list = matrix.sortedRooms.value.filter(
      (r) => r.membershipState === 'join' && r.roomType !== 'm.space',
    )
    const target = list[Number(e.key) - 1]
    if (target) {
      e.preventDefault()
      matrix.setActiveRoom(target.roomId)
    }
    return
  }
  if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k') return
  e.preventDefault()
  showQuickSwitch.value = true
}

/** Alt+↑/↓ 逐个切换房间（沿 sortedRooms 顺序，跳过邀请/敲门/空间） */
function stepRoom(delta: number): void {
  const list = matrix.sortedRooms.value.filter(
    (r) => r.membershipState === 'join' && r.roomType !== 'm.space',
  )
  if (list.length === 0) return
  const currentId = matrix.activeRoomId.value
  const index = list.findIndex((r) => r.roomId === currentId)
  if (index === -1) {
    matrix.setActiveRoom(list[0]!.roomId)
    return
  }
  const next = (index + delta + list.length) % list.length
  matrix.setActiveRoom(list[next]!.roomId)
}

/** 焦点是否在输入类元素里（速查快捷键不干扰打字） */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null
  if (!el) return false
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable
}

// ---------- 快捷键速查面板 ----------

const showShortcuts = ref(false)

const shortcutRows: { desc: string; keys: string[] }[] = [
  { desc: '快速切换房间', keys: ['Ctrl', 'K'] },
  { desc: '搜索当前房间的消息', keys: ['Ctrl', 'F'] },
  { desc: '搜索所有房间的消息', keys: ['Ctrl', 'Shift', 'F'] },
  { desc: '快捷键速查（本面板）', keys: ['?'] },
  { desc: '上一个 / 下一个房间', keys: ['Alt', '↑ / ↓'] },
  { desc: '切换到列表第 1-9 个房间', keys: ['Ctrl', '1-9'] },
  { desc: '编辑自己最近一条消息（输入框空时）', keys: ['↑'] },
  { desc: '发送消息', keys: ['Enter'] },
  { desc: '发送消息（两种模式通用）', keys: ['Ctrl', 'Enter'] },
  { desc: '换行', keys: ['Shift', 'Enter'] },
  { desc: '粘贴截图 / 文件直接上传', keys: ['Ctrl', 'V'] },
  { desc: '提及成员 / @room', keys: ['@'] },
  { desc: '关闭浮层 / 弹窗 / 图片预览', keys: ['Esc'] },
  { desc: '侧栏宽度调节 / 复位', keys: ['拖拽分割线', '双击'] },
  { desc: '图片预览缩放 / 平移 / 旋转', keys: ['滚轮', '拖拽', '双击'] },
  { desc: '图片预览上一张 / 下一张', keys: ['←', '→'] },
]
</script>

<template>
  <!-- 无边距展示时去掉四周留白，容器贴边铺满 -->
  <div class="h-full overflow-hidden" :class="edgeToEdge ? 'p-0' : 'p-2 sm:p-4'">
    <!-- 拖拽文件上传遮罩：拖进窗口显示，松手进当前房间附件暂存区 -->
    <div
      v-if="dragOver"
      class="pointer-events-none fixed inset-0 z-50 grid place-items-center bg-black/40 backdrop-blur-[2px]"
    >
      <div
        class="flex flex-col items-center gap-3 rounded-[2rem] border-4 border-dashed border-accent bg-paper/95 px-14 py-10 shadow-page"
      >
        <Paperclip class="size-12 text-accent" />
        <p class="font-hand text-lg text-ink">松手，把文件放进手账</p>
        <p class="font-hand text-xs text-ink-soft">文件会加入当前房间的附件暂存区，随下一条消息一起发出</p>
      </div>
    </div>
    <!-- 大手账卡：左侧房间栏 + 右侧聊天区 -->
    <div
      ref="shellEl"
      class="relative flex h-full min-h-0 overflow-hidden bg-paper-card/70 backdrop-blur-sm"
      :class="[edgeToEdge ? '' : 'rounded-[2rem] border border-line/70 shadow-page', dragging ? 'select-none' : '']"
    >
      <!-- 桌面侧栏（宽度可拖拽调节，双击分割线复位） -->
      <aside
        class="hidden shrink-0 flex-col border-r border-line/60 bg-paper-dark/30 md:flex"
        :style="{ width: `${sidebarWidth}px` }"
      >
        <!-- 应用头部：LOGO（随亮暗切换）+ 名称 + 版本号 + 快捷操作 -->
        <div class="flex shrink-0 items-center gap-3 px-5 pt-5 pb-4">
          <img
            :src="theme === 'dark' ? '/dark.webp' : '/light.webp'"
            alt="SomoeChat"
            class="size-10 shrink-0 rounded-xl object-cover"
            decoding="async"
          />
          <div class="min-w-0 flex-1">
            <p class="truncate select-none font-hand text-base leading-tight text-ink">
              Somoe<span class="text-accent">Chat</span>
            </p>
            <p class="font-mono text-[10px] text-ink-soft">v{{ appVersion }}</p>
          </div>
          <div class="flex shrink-0 items-center gap-1">
            <button
              type="button"
              class="grid size-9 shrink-0 place-items-center rounded-full border border-line/70 text-ink transition-colors hover:border-accent/60 hover:text-accent"
              aria-label="新建聊天"
              title="新建聊天 / 发起私聊 / 加入房间"
              @click="showCreate = true"
            >
              <MessageSquarePlus class="size-[18px]" />
            </button>
            <button
              type="button"
              class="grid size-9 shrink-0 place-items-center rounded-full border border-line/70 text-ink transition-colors hover:border-accent/60 hover:text-accent"
              aria-label="设置"
              title="设置"
              @click="showSettings = true"
            >
              <Settings class="size-[18px]" />
            </button>
            <ThemeToggle compact class="border border-line/70" />
          </div>
        </div>

        <!-- 房间列表 -->
        <RoomList
          :rooms="matrix.sortedRooms.value"
          :active-id="matrix.activeRoomId.value"
          @select="selectRoom"
        />

        <!-- 我的资料脚：用户信息 + 退出登录 -->
        <div class="flex shrink-0 items-center gap-1.5 border-t border-line/60 bg-paper-card/30 px-4 py-3">
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-3 rounded-2xl px-1 py-1 text-left transition-colors hover:bg-paper-dark/50"
            title="打开设置"
            @click="showSettings = true"
          >
            <UserAvatar
              :name="myName"
              :seed="matrix.me.value"
              :mxc="matrix.avatarMxc.value"
              :size="36"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-hand text-sm text-ink">{{ myName }}</span>
              <span class="block truncate text-[11px] text-ink-soft">{{ matrix.me.value }}</span>
            </span>
          </button>
          <button
            type="button"
            class="grid size-9 shrink-0 place-items-center rounded-full border border-line/70 text-ink-soft transition-colors hover:border-red-400/60 hover:bg-red-400/10 hover:text-red-400"
            aria-label="退出登录"
            title="退出登录"
            @click="showLogoutConfirm = true"
          >
            <LogOut class="size-4" />
          </button>
        </div>
      </aside>

      <!-- 侧栏 / 聊天区分割线：按住左右拖动调节侧栏宽度，双击复位 -->
      <div
        class="group relative hidden w-0 shrink-0 cursor-col-resize md:block"
        @mousedown="onDividerMouseDown"
        @dblclick="resetSidebarWidth"
      >
        <!-- 加宽的隐形命中区，方便抓住 -->
        <div class="absolute inset-y-0 -left-2 z-10 w-4" aria-hidden="true"></div>
        <!-- 可见的细线：悬停 / 拖拽时高亮 -->
        <div
          class="absolute inset-y-0 left-0 w-0.5 transition-colors"
          :class="dragging ? 'bg-accent' : 'bg-transparent group-hover:bg-accent/60'"
          aria-hidden="true"
        ></div>
      </div>

      <!-- 移动端抽屉 -->
      <transition name="drawer">
        <div v-if="drawerOpen" class="absolute inset-0 z-30 md:hidden">
          <button
            type="button"
            class="absolute inset-0 bg-black/30 backdrop-blur-[2px]"
            aria-label="关闭房间列表"
            @click="drawerOpen = false"
          ></button>
          <aside
            class="absolute inset-y-0 left-0 flex w-72 min-w-0 flex-col border-r border-line/60 bg-paper-card/95 shadow-page"
          >
            <div class="flex shrink-0 items-center gap-3 px-4 pt-4 pb-3">
              <img
                :src="theme === 'dark' ? '/dark.webp' : '/light.webp'"
                alt="SomoeChat"
                class="size-10 shrink-0 rounded-xl object-cover"
                decoding="async"
              />
              <div class="min-w-0 flex-1">
                <p class="truncate select-none font-hand text-base leading-tight text-ink">
                  Somoe<span class="text-accent">Chat</span>
                </p>
                <p class="font-mono text-[10px] text-ink-soft">v{{ appVersion }}</p>
              </div>
              <button
                type="button"
                class="grid size-9 shrink-0 place-items-center rounded-full border border-line/70 text-ink transition-colors hover:border-accent/60 hover:text-accent"
                aria-label="新建聊天"
                title="新建聊天"
                @click="showCreate = true"
              >
                <MessageSquarePlus class="size-[18px]" />
              </button>
              <button
                type="button"
                class="grid size-9 shrink-0 place-items-center rounded-full border border-line/70 text-ink transition-colors hover:border-accent/60 hover:text-accent"
                aria-label="关闭房间列表"
                @click="drawerOpen = false"
              >
                <X class="size-[18px]" />
              </button>
            </div>
            <RoomList
              :rooms="matrix.sortedRooms.value"
              :active-id="matrix.activeRoomId.value"
              @select="selectRoom"
            />
            <div class="flex items-center gap-2.5 border-t border-line/60 px-4 py-3">
              <UserAvatar
                :name="myName"
                :seed="matrix.me.value"
                :mxc="matrix.avatarMxc.value"
                :size="36"
              />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-hand text-sm text-ink">{{ myName }}</span>
                <span class="block truncate text-[11px] text-ink-soft">{{ matrix.me.value }}</span>
              </span>
              <button
                type="button"
                class="grid size-10 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-paper-dark"
                aria-label="设置"
                title="设置"
                @click="showSettings = true"
              >
                <Settings class="size-5" />
              </button>
              <button
                type="button"
                class="grid size-10 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-paper-dark"
                aria-label="退出登录"
                title="退出登录"
                @click="showLogoutConfirm = true"
              >
                <LogOut class="size-5" />
              </button>
            </div>
          </aside>
        </div>
      </transition>

      <!-- 首次同步加载态 -->
      <div
        v-if="booting"
        class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
      >
        <span
          class="float-slow grid size-16 place-items-center rounded-3xl bg-gradient-to-br from-washi-pink to-washi-yellow text-white shadow-sticker"
        >
          <MessageCircle class="size-8" />
        </span>
        <p class="font-hand text-sm text-ink-soft">{{ bootStatusText }}</p>
        <p v-if="matrix.syncError.value" class="max-w-xs font-hand text-xs text-red-500">
          {{ matrix.syncError.value }}
        </p>
        <button
          v-if="matrix.connection.value === 'offline'"
          type="button"
          class="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-105 active:scale-95"
          @click="matrix.resync()"
        >
          <RotateCw class="size-4" />
          重新同步
        </button>
      </div>

      <!-- 聊天主区 -->
      <main v-else-if="room" class="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <!-- 房间头 -->
        <header
          class="flex min-h-[3.5rem] items-center gap-2.5 border-b border-line/60 bg-paper-card/60 px-3 py-2 sm:px-4"
        >
          <button
            type="button"
            class="grid size-10 shrink-0 place-items-center rounded-full text-ink transition-colors hover:bg-paper-dark md:hidden"
            aria-label="打开房间列表"
            @click="drawerOpen = true"
          >
            <Menu class="size-5" />
          </button>

          <UserAvatar
            :name="roomName"
            :seed="room.directPeerId ?? room.roomId"
            :mxc="matrix.roomAvatarMxc(room)"
            :size="38"
            :show-presence="room.isDirect && room.directPeerId !== undefined"
          />

          <div class="min-w-0 flex-1">
            <h2 class="truncate font-hand text-base text-ink">
              {{ roomName }}
              <Lock v-if="room.encrypted" class="mb-0.5 inline size-3.5 text-ink-soft" aria-label="加密房间" />
            </h2>
            <p v-if="room.topic" class="truncate text-[11px] text-ink-soft" :title="room.topic">
              {{ room.topic }}
            </p>
            <!-- 成员行：非 DM 显示前 5 位成员头像堆叠 + 溢出 +N，点击头像开名片、点堆叠开房间信息 -->
            <div
              v-if="headerMembers.length > 0"
              class="flex cursor-pointer items-center gap-1.5 transition-opacity hover:opacity-80"
              role="button"
              tabindex="0"
              aria-label="查看房间成员"
              title="点击查看房间成员"
              @click="showRoomInfo = true"
              @keydown.enter="showRoomInfo = true"
            >
              <span class="flex -space-x-1">
                <button
                  v-for="m in headerMembers"
                  :key="m.userId"
                  type="button"
                  class="relative grid place-items-center rounded-full outline-none ring-2 ring-paper-card transition-transform duration-200 ease-out hover:z-10 hover:-translate-y-0.5 focus-visible:z-10 focus-visible:ring-accent"
                  :aria-label="`查看 ${m.name} 的名片`"
                  :title="m.name"
                  @click.stop="memberCard = m.userId"
                >
                  <UserAvatar :name="m.name" :seed="m.userId" :mxc="m.mxc" :size="22" />
                </button>
                <!-- 溢出角标：成员超过 5 人时显示剩余数 -->
                <span
                  v-if="memberCount > headerMembers.length"
                  class="grid h-[22px] min-w-[22px] place-items-center rounded-full bg-paper-dark px-1 text-[10px] font-medium text-ink-soft ring-2 ring-paper-card"
                >
                  +{{ memberCount - headerMembers.length }}
                </span>
              </span>
              <span class="truncate text-[11px] text-ink-soft">
                {{ memberCount > 0 ? `${memberCount} 位成员` : '私聊' }}
              </span>
            </div>
            <p v-else class="flex items-center gap-1.5 truncate text-[11px] text-ink-soft">
              <Users class="size-3" />
              {{ memberCount > 0 ? `${memberCount} 位成员` : '私聊' }}
            </p>
          </div>

          <!-- 右上角操作区：分离的圆形图标按钮 -->
          <div class="flex shrink-0 items-center gap-1.5">
            <!-- 房间内搜索 -->
            <button
              type="button"
              class="grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="房间内搜索"
              title="在这个房间里搜消息"
              @click="showRoomSearch = true"
            >
              <Search class="size-4.5" />
            </button>

            <!-- 跳到日期（MSC3030） -->
            <div class="relative shrink-0">
              <button
                type="button"
                class="grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="跳到日期"
                title="跳到某一天看看"
                @click="toggleDateJump"
              >
                <CalendarDays class="size-4.5" />
              </button>
              <div
                v-if="dateJumpOpen"
                class="absolute right-0 top-11 z-20 w-60 rounded-2xl border border-line/70 bg-paper-card p-3 shadow-card"
              >
                <p class="mb-2 font-hand text-xs text-ink">跳到某一天</p>
                <input
                  v-model="jumpDateValue"
                  type="date"
                  class="w-full rounded-xl border border-line/70 bg-paper/60 px-2.5 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                  :disabled="jumpingDate"
                />
                <p v-if="jumpDateError" class="mt-1.5 font-hand text-[11px] text-red-400">
                  {{ jumpDateError }}
                </p>
                <div class="mt-2 flex gap-2">
                  <button
                    type="button"
                    class="flex-1 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                    :disabled="jumpingDate"
                    @click="dateJumpOpen = false"
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    class="flex-1 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                    :disabled="jumpingDate"
                    @click="doJumpToDate()"
                  >
                    <LoaderCircle v-if="jumpingDate" class="inline size-3 animate-spin" />
                    跳过去
                  </button>
                </div>
              </div>
            </div>

            <!-- 一键静音当前房间 -->
            <button
              type="button"
              class="grid size-10 shrink-0 place-items-center rounded-full border bg-paper-card/90 shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark"
              :class="
                roomMuted
                  ? 'border-accent/70 text-accent'
                  : 'border-line/70 text-ink-soft hover:text-ink'
              "
              :aria-label="roomMuted ? '取消静音' : '静音此房间'"
              :title="roomMuted ? '已静音，点此恢复提醒' : '静音此房间（新消息不再提醒）'"
              :disabled="muteBusy"
              @click="toggleRoomMute()"
            >
              <LoaderCircle v-if="muteBusy" class="size-4.5 animate-spin" />
              <BellOff v-else-if="roomMuted" class="size-4.5" />
              <Bell v-else class="size-4.5" />
            </button>

            <!-- 通知历史（桌面通知触发过的消息记录，本机 50 条） -->
            <button
              type="button"
              class="grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="通知历史"
              title="通知历史（提醒过的消息）"
              @click="showNotifyHistory = true"
            >
              <History class="size-4.5" />
            </button>

            <!-- 提及收件箱（谁在 @ 我，角标为未读提及数） -->
            <button
              type="button"
              class="relative grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="提及收件箱"
              title="谁在 @ 我"
              @click="showMentions = true"
            >
              <AtSign class="size-4.5" />
              <span
                v-if="totalHighlight > 0"
                class="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-red-500 px-1 text-[9px] font-medium leading-4 text-white"
              >
                {{ totalHighlight > 99 ? '99+' : totalHighlight }}
              </span>
            </button>

            <!-- 收藏夹 -->
            <button
              type="button"
              class="relative grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="收藏夹"
              title="收藏的消息"
              @click="showBookmarks = true"
            >
              <Bookmark class="size-4.5" />
              <span
                v-if="matrix.bookmarks.value.length > 0"
                class="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[9px] font-medium leading-4 text-white"
              >
                {{ matrix.bookmarks.value.length > 99 ? '99+' : matrix.bookmarks.value.length }}
              </span>
            </button>

            <button
              type="button"
              class="grid size-10 shrink-0 place-items-center rounded-full border border-line/70 bg-paper-card/90 text-ink-soft shadow-sm backdrop-blur-sm transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="房间信息"
              :title="room.roomType === 'm.space' ? '空间信息 / 子房间' : '房间信息 / 成员'"
              @click="showRoomInfo = true"
            >
              <Info class="size-4.5" />
            </button>
            <div class="md:hidden">
              <ThemeToggle class="bg-transparent" />
            </div>
          </div>
        </header>

        <!-- 加密房间提示 -->
        <p
          v-if="room.encrypted"
          class="border-b border-line/50 bg-washi-yellow/30 px-4 py-1.5 text-center font-hand text-xs text-ink"
        >
          此房间启用了端到端加密，当前客户端暂不支持解密，部分消息可能无法阅读
        </p>

        <!-- 空间房间提示：空间没有消息流，引导到右侧管理子房间 -->
        <p
          v-else-if="room.roomType === 'm.space'"
          class="border-b border-line/50 bg-washi-purple/30 px-4 py-1.5 text-center font-hand text-xs text-ink"
        >
          这是一个空间（房间的集合），打开右上角的房间信息即可浏览和管理子房间
        </p>

        <!-- 到期提醒条（稍后提醒我到点；全局，跨房间） -->
        <div
          v-if="dueReminders.length > 0"
          class="border-b border-line/50 bg-washi-pink/20 px-3 py-1.5 sm:px-4"
        >
          <div class="flex items-center gap-2">
            <BellRing class="size-3.5 shrink-0 text-accent" aria-hidden="true" />
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left font-hand text-xs text-ink transition-colors hover:text-accent"
              :title="`${dueReminders[0]!.roomName}：${dueReminders[0]!.text}`"
              @click="goDue(dueReminders[0]!)"
            >
              到点提醒 · {{ dueReminders[0]!.roomName }}：{{ dueReminders[0]!.text }}
              <span
                v-if="dueReminders.length > 1"
                class="ml-1.5 inline-block translate-y-[-1px] rounded-full bg-washi-pink/50 px-1.5 py-0.5 text-[10px] leading-none text-ink-soft"
              >
                +{{ dueReminders.length - 1 }} 条
              </span>
            </button>
            <button
              type="button"
              class="shrink-0 rounded-full px-2 py-0.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent/10"
              @click="goDue(dueReminders[0]!)"
            >
              去看
            </button>
            <button
              type="button"
              class="shrink-0 rounded-full px-2 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              @click="dismissDue(dueReminders[0]!.key)"
            >
              知道了
            </button>
            <button
              type="button"
              class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              :aria-label="dueListOpen ? '收起到期提醒列表' : '展开到期提醒列表'"
              :title="dueListOpen ? '收起' : '查看全部到期提醒'"
              @click="dueListOpen = !dueListOpen"
            >
              <ChevronDown
                class="size-3.5 transition-transform"
                :class="dueListOpen ? 'rotate-180' : ''"
              />
            </button>
          </div>
          <!-- 展开的到期提醒列表（早→晚） -->
          <div v-if="dueListOpen" class="mt-1.5 flex flex-col gap-1">
            <div
              v-for="d in dueReminders"
              :key="d.key"
              class="flex items-center gap-2 rounded-xl bg-paper-card/70 px-2 py-1.5"
            >
              <BellRing class="size-3 shrink-0 text-accent" aria-hidden="true" />
              <button
                type="button"
                class="min-w-0 flex-1 truncate text-left text-xs text-ink transition-colors hover:text-accent"
                :title="`${d.roomName}：${d.text}`"
                @click="goDue(d)"
              >
                <span class="text-ink-soft">{{ formatClock(d.ts) }}</span>
                · {{ d.roomName }}：{{ d.text }}
              </button>
              <button
                type="button"
                class="shrink-0 rounded-full px-2 py-0.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent/10"
                @click="goDue(d)"
              >
                去看
              </button>
              <button
                type="button"
                class="shrink-0 rounded-full px-2 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                @click="dismissDue(d.key)"
              >
                知道了
              </button>
            </div>
          </div>
        </div>

        <!-- 置顶消息条（m.room.pinned_events） -->
        <div
          v-if="pinnedEntries.length > 0"
          class="border-b border-line/50 bg-washi-yellow/20 px-3 py-1.5 sm:px-4"
        >
          <div class="flex items-center gap-2">
            <Pin class="size-3.5 shrink-0 text-washi-yellow" aria-hidden="true" />
            <button
              type="button"
              class="min-w-0 flex-1 truncate text-left font-hand text-xs text-ink transition-colors hover:text-accent"
              :title="latestPinned ? `${latestPinned.sender}：${latestPinned.text}` : '置顶消息'"
              @click="latestPinned && jumpToPinned(latestPinned.eventId)"
            >
              <template v-if="latestPinned && latestPinned.ts > 0">
                置顶 · {{ latestPinned.sender }}：{{ latestPinned.text }}
              </template>
              <template v-else>置顶消息</template>
              <span
                v-if="pinnedEntries.length > 1"
                class="ml-1.5 inline-block translate-y-[-1px] rounded-full bg-washi-yellow/50 px-1.5 py-0.5 text-[10px] leading-none text-ink-soft"
              >
                {{ pinnedEntries.length }} 条
              </span>
            </button>
            <button
              type="button"
              class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              :aria-label="pinnedListOpen ? '收起置顶列表' : '展开置顶列表'"
              :title="pinnedListOpen ? '收起' : '查看全部置顶'"
              @click="pinnedListOpen = !pinnedListOpen"
            >
              <ChevronDown
                class="size-3.5 transition-transform"
                :class="pinnedListOpen ? 'rotate-180' : ''"
              />
            </button>
          </div>
          <!-- 展开的置顶列表（新→旧） -->
          <div v-if="pinnedListOpen" class="mt-1.5 flex flex-col gap-0.5">
            <div
              v-for="p in pinnedEntries.slice().reverse()"
              :key="p.eventId"
              class="group/pin flex items-center gap-2 rounded-xl px-2 py-1.5 transition-colors hover:bg-paper-dark/60"
            >
              <button
                type="button"
                class="min-w-0 flex-1 text-left"
                @click="jumpToPinned(p.eventId)"
              >
                <p class="truncate font-hand text-xs text-ink">
                  {{ p.ts > 0 ? `${p.sender}：` : '' }}<span class="text-ink-soft">{{ p.text }}</span>
                </p>
              </button>
              <button
                v-if="matrix.canPinMessages(room)"
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft opacity-0 transition-all hover:bg-paper-dark hover:text-red-400 focus-visible:opacity-100 group-hover/pin:opacity-100"
                aria-label="取消置顶"
                title="取消置顶"
                :disabled="unpinningId === p.eventId"
                @click="unpinPinned(p.eventId)"
              >
                <X class="size-3.5" />
              </button>
            </div>
          </div>
        </div>

        <!-- 消息流 -->
        <MessageList
          :room="room"
          :selection-mode="selectionMode"
          :selected-ids="selectedIds"
          @reply="startReply"
          @edit="startEdit"
          @view="openMedia"
          @thread="openThread"
          @forward="forwardSources = [$event]"
          @view-url="openUrlMedia"
          @toggle-select="onToggleSelect"
          @mention="composerRef?.mentionUser($event)"
          @member="memberCard = $event"
        />

        <!-- 话题串侧板 -->
        <transition name="drawer-right">
          <ThreadPanel
            v-if="threadRootId"
            :room="room"
            :root-id="threadRootId"
            @close="threadRootId = null"
            @view="openMedia"
            @view-url="openUrlMedia"
          />
        </transition>

        <!-- 多选模式：批量操作栏（替代输入区） -->
        <div
          v-if="selectionMode"
          class="shrink-0 border-t border-line/60 bg-paper-card/80 p-2.5 backdrop-blur"
        >
          <div
            class="flex items-center gap-2 rounded-3xl border border-accent/50 bg-paper-card px-3.5 py-2.5 shadow-tape"
          >
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="取消多选"
              title="取消多选（Esc）"
              @click="exitSelection()"
            >
              <X class="size-4" />
            </button>
            <p class="min-w-0 flex-1 font-hand text-sm text-ink">
              {{ copiedAll ? '已复制到剪贴板' : `已选 ${selectedIds.size} 条消息` }}
            </p>
            <button
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              :class="copiedAll ? 'bg-accent/15 text-accent' : 'bg-paper-dark text-ink hover:bg-paper-dark/70'"
              :disabled="selectedEvents.length === 0"
              @click="copySelected()"
            >
              <Check v-if="copiedAll" class="size-3.5" />
              <Copy v-else class="size-3.5" />
              复制
            </button>
            <button
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent/85 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="selectedEvents.length === 0"
              @click="forwardSelected()"
            >
              <Forward class="size-3.5" />
              转发
            </button>
            <button
              v-if="ownSelectedEvents.length > 0"
              type="button"
              class="flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs transition-colors"
              :class="
                redactArmed
                  ? 'bg-red-400 font-medium text-white hover:bg-red-400/85'
                  : 'bg-paper-dark text-ink hover:bg-red-400/15 hover:text-red-400'
              "
              @click="redactSelected()"
            >
              <Trash class="size-3.5" />
              {{ redactArmed ? '再点确认撤回' : `撤回 ${ownSelectedEvents.length}` }}
            </button>
          </div>
        </div>

        <!-- 输入区 -->
        <MessageComposer
          v-else
          ref="composerRef"
          :room="room"
          :reply-to="replyTo"
          :reply-quote="replyQuote"
          :editing="editing"
          @cancel-reply="replyTo = null; replyQuote = null"
          @cancel-edit="editing = null"
          @edit-last="editLastOwnMessage()"
        />
      </main>

      <!-- 未选中房间的空态 -->
      <div v-else class="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <span
          class="float-slow grid size-20 place-items-center rounded-[1.75rem] bg-gradient-to-br from-washi-blue to-washi-purple text-white shadow-sticker"
        >
          <MessageCircle class="size-10" />
        </span>
        <template v-if="matrix.sortedRooms.value.length === 0">
          <p class="font-hand text-base text-ink">还没有可以聊天的房间</p>
          <p class="max-w-xs font-hand text-sm text-ink-soft">
            点左上角的按钮，发起一场私聊或加入一个房间吧
          </p>
          <button
            type="button"
            class="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-105 active:scale-95"
            @click="showCreate = true"
          >
            <MessageSquarePlus class="size-4" />
            开始新聊天
          </button>
        </template>
        <template v-else>
          <p class="font-hand text-base text-ink">选一个房间，开始聊天吧</p>
          <button
            type="button"
            class="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 md:hidden"
            @click="drawerOpen = true"
          >
            <LogIn class="size-4" />
            打开房间列表
          </button>
        </template>
      </div>

      <!-- 房间信息：菜单信息面板（默认） / 右侧抽屉 -->
      <RoomInfoPanel
        v-if="showRoomInfo && room && roomInfoStyle === 'panel'"
        :room="room"
        @close="showRoomInfo = false"
        @open-room="onOpenRoom"
        @thread="onDrawerThread"
        @view-media="openMedia"
      />
      <transition name="drawer-right">
        <RoomInfoDrawer
          v-if="showRoomInfo && room && roomInfoStyle === 'drawer'"
          :room="room"
          @close="showRoomInfo = false"
          @open-room="onOpenRoom"
          @thread="onDrawerThread"
          @view-media="openMedia"
          @locate="locateEvent"
        />
      </transition>

      <!-- 导出任务浮标：抽屉关闭后进行中的导出仍可见、可取消 -->
      <div
        v-if="roomExport.active.value && !showRoomInfo"
        class="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-2xl border border-line/70 bg-paper-card px-3 py-2 shadow-card"
      >
        <LoaderCircle class="size-4 animate-spin text-accent" />
        <span class="font-hand text-xs text-ink">
          {{ roomExport.stage.value || `导出中…${roomExport.progress.value} 条` }}
        </span>
        <button
          type="button"
          class="rounded-full px-2 py-0.5 font-hand text-[11px] text-red-400 transition-colors hover:bg-red-400/10"
          @click="roomExport.cancelRequested.value = true"
        >
          取消
        </button>
      </div>
    </div>

    <!-- 设置 -->
    <SettingsModal v-if="showSettings" @close="showSettings = false" />
    <!-- 新建聊天 -->
    <CreateRoomModal v-if="showCreate" @close="showCreate = false" @done="onRoomDone" />
    <!-- 图片预览（相册模式支持 ← → 翻看房间内相邻图片） -->
    <Lightbox
      v-if="lightbox"
      :url="lightbox.url"
      :name="lightbox.name"
      :index="lightbox.events.length > 1 ? lightbox.index + 1 : undefined"
      :total="lightbox.events.length > 1 ? lightbox.events.length : undefined"
      :events="lightbox.events.length > 1 ? lightbox.events : undefined"
      @close="lightbox = null"
      @prev="stepLightbox(-1)"
      @next="stepLightbox(1)"
      @jump="gotoLightbox"
    />

    <!-- 转发消息（单条或批量多选） -->
    <ForwardModal
      v-if="forwardSources.length > 0"
      :sources="forwardSources"
      @close="forwardSources = []"
    />

    <!-- 快捷键速查（按 ? 唤出） -->
    <div
      v-if="showShortcuts"
      class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-label="快捷键速查"
      @click.self="showShortcuts = false"
    >
      <div
        class="rise-in relative flex max-h-[80vh] w-full max-w-sm flex-col rounded-[1.5rem] border border-line/70 bg-paper-card p-5 shadow-page"
      >
        <div class="mb-3 flex items-center gap-2">
          <span class="grid size-8 place-items-center rounded-xl bg-washi-purple/20 text-ink">
            <Keyboard class="size-4" />
          </span>
          <p class="flex-1 font-hand text-base text-ink">快捷键小抄 ✏️</p>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
            aria-label="关闭速查"
            @click="showShortcuts = false"
          >
            <X class="size-4" />
          </button>
        </div>
        <ul class="min-h-0 flex-1 space-y-2 overflow-y-auto pr-1">
          <li
            v-for="row in shortcutRows"
            :key="row.desc"
            class="flex items-center gap-3 text-xs"
          >
            <span class="min-w-0 flex-1 text-ink-soft">{{ row.desc }}</span>
            <span class="flex shrink-0 items-center gap-1">
              <kbd
                v-for="k in row.keys"
                :key="k"
                class="rounded-md border border-line bg-paper-dark/70 px-1.5 py-0.5 font-hand text-[10px] leading-4 text-ink"
              >{{ k }}</kbd>
            </span>
          </li>
        </ul>
      </div>
    </div>

    <!-- 退出登录确认弹窗 -->
    <div
      v-if="showLogoutConfirm"
      class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-label="退出登录确认"
      @click.self="showLogoutConfirm = false"
    >
      <div
        class="rise-in relative flex w-72 flex-col items-center gap-3 rounded-[1.5rem] border border-line/70 bg-paper-card p-5 shadow-page"
      >
        <span class="grid size-12 place-items-center rounded-2xl bg-red-400/15 text-red-400">
          <LogOut class="size-6" />
        </span>
        <p class="font-hand text-sm text-ink">要退出登录吗？</p>
        <p class="text-center text-[11px] leading-relaxed text-ink-soft">
          退出后需要重新登录才能继续聊天
        </p>
        <div class="mt-1 flex w-full gap-2">
          <button
            type="button"
            class="flex-1 rounded-full border border-line/70 px-4 py-2 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark"
            @click="showLogoutConfirm = false"
          >
            再想想
          </button>
          <button
            type="button"
            class="flex-1 rounded-full bg-red-400 px-4 py-2 font-hand text-xs text-white shadow-tape transition-transform hover:scale-105 active:scale-95"
            @click="showLogoutConfirm = false; logout()"
          >
            退出登录
          </button>
        </div>
      </div>
    </div>

    <!-- 收藏夹 -->
    <BookmarksModal
      v-if="showBookmarks"
      @close="showBookmarks = false"
      @jump="onBookmarkJump"
    />

    <!-- 提及收件箱 -->
    <MentionsModal
      v-if="showMentions"
      @close="showMentions = false"
      @jump="onMentionJump"
    />

    <!-- 通知历史 -->
    <NotifyHistoryPanel
      v-if="showNotifyHistory"
      @close="showNotifyHistory = false"
      @jump="onNotifyHistoryJump"
    />

    <!-- 房间内搜索 -->
    <RoomSearchModal
      v-if="showRoomSearch && room"
      :room="room"
      @close="showRoomSearch = false"
      @jump="onRoomSearchJump"
    />

    <!-- 全局消息搜索（跨全部已加入房间） -->
    <RoomSearchModal
      v-if="showGlobalSearch"
      @close="showGlobalSearch = false"
      @jump="onGlobalSearchJump"
    />

    <!-- 快速切换房间（Ctrl+K） -->
    <QuickSwitcher
      v-if="showQuickSwitch"
      @close="showQuickSwitch = false"
      @select="onQuickSwitchSelect"
    />

    <!-- 用户名片（点击消息头像 / 昵称） -->
    <UserCard
      v-if="memberCard"
      :user-id="memberCard"
      :room="room"
      @close="memberCard = null"
      @open-room="onOpenRoom"
      @mention="composerRef?.mentionUser($event)"
    />

    <!-- 应用锁：设置 PIN 后启动 / 刷新 / 手动锁定时全屏遮罩 -->
    <AppLock />
  </div>
</template>
