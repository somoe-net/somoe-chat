<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import QRCode from 'qrcode'
import {
  dateTag,
  endOfDayTs,
  parseDateInput,
  roomExport,
  runRoomExport,
  startOfDayTs,
} from '../lib/roomExport'
import {
  ArrowDownToLine,
  ArrowLeft,
  AtSign,
  Ban,
  BarChart3,
  Bell,
  BellOff,
  Boxes,
  CalendarClock,
  Camera,
  Check,
  ChevronDown,
  Clock,
  Crosshair,
  Crown,
  DoorOpen,
  FileDown,
  FileText,
  Flag,
  Globe,
  Images,
  LoaderCircle,
  MessageCircle,
  MessagesSquare,
  Pencil,
  Play,
  Plus,
  QrCode,
  Search,
  Share2,
  ShieldCheck,
  StickyNote,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
  Users,
  X,
} from '@lucide/vue'
import type {
  ChatRoom,
  DirectoryUser,
  MatrixEvent,
  RoomMember,
  ScheduledMessageInfo,
} from '../lib/matrix/types'
import { readString } from '../lib/matrix/types'
import { isRecord, readNumber } from '../lib/matrix/types'
import { MatrixApiError } from '../lib/matrix/api'
import type { ThreadListItem } from '../lib/matrix/client'
import { matrix } from '../lib/matrix/client'
import { formatBytes, formatClock, formatDay, relativeTime, stripReplyFallback } from '../utils/format'
import UserAvatar from './UserAvatar.vue'
import RoomStatsPanel from './RoomStatsPanel.vue'

const props = defineProps<{
  room: ChatRoom
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-room', roomId: string): void
  (e: 'thread', rootId: string): void
  (e: 'view-media', ev: MatrixEvent): void
  (e: 'locate', eventId: string): void
}>()

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    // 详情卡打开时先关卡，再关抽屉
    if (memberDetail.value) {
      closeMemberDetail()
      return
    }
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
})

const me = matrix.me.value

// ---------- 房间资料编辑 ----------

const canEditProfile = computed(
  () => matrix.canSendState(props.room, 'm.room.name') && matrix.canSendState(props.room, 'm.room.topic'),
)
const canEditAvatar = computed(() => matrix.canSendState(props.room, 'm.room.avatar'))
const canInvite = computed(() => matrix.canInvite(props.room))

const nameInput = ref(props.room.nameOverride ?? '')
const topicInput = ref(props.room.topic ?? '')
const profileSaving = ref(false)
const profileSaved = ref(false)
const avatarInput = ref<HTMLInputElement | null>(null)
const avatarUploading = ref(false)

// ---------- 我的备注（房间级账号数据 im.somoe.room_note；仅自己可见，多设备云同步） ----------

const noteInput = ref(props.room.noteText ?? '')

/** 聊天统计（数据手账）弹窗 */
const showStats = ref(false)
/** 防抖保存句柄（输入停顿后写远端；清空即删） */
let noteSaveTimer: ReturnType<typeof setTimeout> | null = null

watch(
  () => [props.room.roomId, props.room.noteText] as const,
  () => {
    // 本地正在编辑（防抖未落盘）时不覆盖，避免打字被远端回显/他端更新打断
    if (noteSaveTimer) return
    noteInput.value = props.room.noteText ?? ''
  },
  { immediate: true },
)

watch(noteInput, (v) => {
  if (noteSaveTimer) clearTimeout(noteSaveTimer)
  noteSaveTimer = setTimeout(() => {
    noteSaveTimer = null
    matrix.saveRoomNote(props.room.roomId, v)
  }, 1000)
})

onBeforeUnmount(() => {
  if (noteSaveTimer) {
    clearTimeout(noteSaveTimer)
    matrix.saveRoomNote(props.room.roomId, noteInput.value)
  }
})

watch(
  () => [props.room.roomId, props.room.nameOverride, props.room.topic] as const,
  ([, name, topic]) => {
    nameInput.value = name ?? ''
    topicInput.value = topic ?? ''
  },
  { immediate: true },
)

async function saveProfile(): Promise<void> {
  if (profileSaving.value) return
  profileSaving.value = true
  profileSaved.value = false
  try {
    const newName = nameInput.value.trim()
    const newTopic = topicInput.value.trim()
    if (newName && newName !== props.room.nameOverride) {
      await matrix.setRoomName(props.room.roomId, newName)
    }
    if (newTopic !== (props.room.topic ?? '')) {
      await matrix.setRoomTopic(props.room.roomId, newTopic)
    }
    profileSaved.value = true
    setTimeout(() => (profileSaved.value = false), 2000)
  } catch {
    /* ignore */
  } finally {
    profileSaving.value = false
  }
}

async function onAvatarChosen(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  avatarUploading.value = true
  try {
    await matrix.setRoomAvatarFromFile(props.room.roomId, file)
  } catch {
    /* ignore */
  } finally {
    avatarUploading.value = false
  }
}

// ---------- 成员列表 ----------

interface MemberRow {
  userId: string
  displayName: string
  avatarMxc?: string
  membership: string
  power: number
  invited: boolean
  knocked: boolean
  isMe: boolean
  ignored: boolean
}

const members = computed<MemberRow[]>(() => {
  const list: MemberRow[] = []
  const seen = new Set<string>()
  const push = (m: RoomMember): void => {
    if (seen.has(m.userId)) return
    seen.add(m.userId)
    list.push({
      userId: m.userId,
      displayName: m.displayName,
      avatarMxc: m.avatarMxc,
      membership: m.membership,
      power: matrix.powerLevelOf(props.room, m.userId),
      invited: m.membership === 'invite',
      knocked: m.membership === 'knock',
      isMe: m.userId === me,
      ignored: matrix.ignoredUsers.has(m.userId),
    })
  }
  // 先推自己，再按等级降序（含敲门中的成员）
  const all = Array.from(props.room.members.values()).filter(
    (m) =>
      m.membership === 'join' ||
      m.membership === 'invite' ||
      m.membership === 'knock',
  )
  const mine = all.find((m) => m.userId === me)
  if (mine) push(mine)
  for (const m of all.sort((a, b) => matrix.powerLevelOf(props.room, b.userId) - matrix.powerLevelOf(props.room, a.userId))) {
    push(m)
  }
  // 在线优先：自己固定最前，其余按 在线 → 离开 → 其他 稳定重排（组内维持等级降序；
  // presence 随 UserAvatar 挂载逐个拉取，数据到位后重算）
  if (list.length > 1) {
    const self = list[0]
    const rest = list.slice(1).sort((a, b) => presenceRankOf(a) - presenceRankOf(b))
    return [self, ...rest]
  }
  return list
})

/** 在线状态排序权重：在线 0 / 离开 1 / 其他（离线、未知、未加入）2 */
function presenceRankOf(m: MemberRow): number {
  if (m.membership !== 'join' || m.isMe) return m.isMe ? 0 : 2
  const p = matrix.presences.get(m.userId)?.presence
  if (p === 'online') return 0
  if (p === 'unavailable') return 1
  return 2
}

/** 在线成员数（头像状态点亮即计入，含我） */
const onlineMemberCount = computed(
  () =>
    members.value.filter(
      (m) => m.membership === 'join' && matrix.presences.get(m.userId)?.presence === 'online',
    ).length,
)

const memberKeyword = ref('')

const filteredMembers = computed(() => {
  const kw = memberKeyword.value.trim().toLowerCase()
  if (!kw) return members.value
  return members.value.filter(
    (m) => m.displayName.toLowerCase().includes(kw) || m.userId.toLowerCase().includes(kw),
  )
})

// ---------- 成员详情卡（MSC4133 扩展资料 + MSC2666 共同房间） ----------

const memberDetail = ref<MemberRow | null>(null)
const detailProfile = ref<Record<string, string>>({})
const detailLoading = ref(false)
const mutualRoomIds = ref<string[]>([])
const mutualCount = ref(0)
/** 服务器不支持 mutual_rooms（404 / M_UNRECOGNIZED）时隐藏共同房间列表 */
const mutualSupported = ref(true)

/** 打开成员详情卡：并行拉取完整资料、共同房间与在线状态 */
async function openMemberDetail(m: MemberRow): Promise<void> {
  memberDetail.value = m
  detailProfile.value = {}
  mutualRoomIds.value = []
  mutualCount.value = 0
  mutualSupported.value = true
  detailLoading.value = true
  void matrix.fetchPresence(m.userId)
  const [profile, mutual] = await Promise.all([
    matrix.getUserProfile(m.userId),
    matrix.getMutualRooms(m.userId).catch(() => null),
  ])
  // 用户已关卡 / 切换到别人时丢弃过期结果
  if (memberDetail.value?.userId !== m.userId) return
  detailProfile.value = profile
  if (mutual === null) {
    mutualSupported.value = false
  } else {
    mutualRoomIds.value = mutual.joined
    mutualCount.value = mutual.count
  }
  detailLoading.value = false
}

function closeMemberDetail(): void {
  memberDetail.value = null
}

/** 详情卡的展示名：资料昵称 → 房内昵称 → userId */
const detailName = computed(
  () =>
    detailProfile.value['displayname'] ||
    memberDetail.value?.displayName ||
    memberDetail.value?.userId ||
    '',
)

/** 详情卡头像（资料优先，取不到用房内头像） */
const detailAvatarMxc = computed(
  () => detailProfile.value['avatar_url'] || memberDetail.value?.avatarMxc,
)

/** 详情卡在线状态文案（联邦用户无联邦化状态时如实显示「状态未知」，不误报离线） */
const detailPresenceText = computed(() => {
  const info = matrix.presences.get(memberDetail.value?.userId ?? '')
  if (info && info.statusMsg) return info.statusMsg
  const presence = info?.presence ?? 'unknown'
  if (presence === 'online') return '在线'
  if (presence === 'unavailable') return '离开'
  if (presence === 'unknown') return '状态未知'
  return '离线'
})

/** 内置资料键：详情卡里这些进头部，不算自定义字段 */
const BLOG_FIELD = 'blog.site.link'
const DETAIL_RESERVED_KEYS = new Set([
  'displayname',
  'avatar_url',
  'blurhash',
  'tz',
  'us.cloke.msc4175.tz',
  BLOG_FIELD,
])

/** 详情卡的自定义资料字段列表（MSC4133；博客地址走专用链接行） */
const detailFields = computed(() =>
  Object.entries(detailProfile.value)
    .filter(([key, value]) => !DETAIL_RESERVED_KEYS.has(key) && typeof value === 'string' && value !== '')
    .map(([key, value]) => ({ key, value }))
    .sort((a, b) => a.key.localeCompare(b.key)),
)

/** 详情卡的博客地址（blog.site.link），有则展示可点击链接行 */
const detailBlogUrl = computed(() => (detailProfile.value[BLOG_FIELD] ?? '').trim())

function openDetailBlog(): void {
  const raw = detailBlogUrl.value
  if (!raw) return
  const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
  window.open(href, '_blank', 'noopener,noreferrer')
}

/** 共同房间展示列表：本地房间表解析名字，查不到的（理论上不会）退回 roomId */
const mutualRooms = computed(() => {
  const list: Array<{ roomId: string; name: string }> = []
  for (const roomId of mutualRoomIds.value) {
    const room = matrix.rooms.get(roomId)
    list.push({ roomId, name: room ? matrix.roomDisplayName(room) : roomId })
  }
  return list
})

/** 点击共同房间：切过去并收起抽屉层叠 */
function openMutualRoom(roomId: string): void {
  closeMemberDetail()
  emit('open-room', roomId)
}

const busyMember = ref<string | null>(null)

async function startDm(userId: string): Promise<void> {
  if (busyMember.value) return
  busyMember.value = userId
  try {
    const roomId = await matrix.createDirectChat(userId)
    emit('open-room', roomId)
  } catch {
    /* ignore */
  } finally {
    busyMember.value = null
  }
}

async function kickMember(userId: string): Promise<void> {
  if (busyMember.value) return
  busyMember.value = userId
  try {
    await matrix.kickUser(props.room.roomId, userId)
  } catch {
    /* ignore */
  } finally {
    busyMember.value = null
  }
}

async function banMember(userId: string): Promise<void> {
  if (busyMember.value) return
  busyMember.value = userId
  try {
    await matrix.banUser(props.room.roomId, userId)
  } catch {
    /* ignore */
  } finally {
    busyMember.value = null
  }
}

// ---------- 成员角色（power levels） ----------

/** 快捷角色档位：成员 0 / 管理员 50 / 房主 100（写进 power_levels.users） */
const roleOptions: { label: string; power: number }[] = [
  { label: '成员', power: 0 },
  { label: '管理员', power: 50 },
  { label: '房主', power: 100 },
]

const roleBusy = ref(false)

/** 详情卡当前用户的实时等级（power_levels 变更后即时反映） */
const detailPower = computed(() => {
  const d = memberDetail.value
  return d ? matrix.powerLevelOf(props.room, d.userId) : -1
})

/** 详情卡里我实际可设置的角色档位（等级须高于对方、不超自己） */
const detailEditableRoles = computed(() => {
  const d = memberDetail.value
  if (!d || d.isMe) return []
  return roleOptions.filter((o) => matrix.canEditPower(props.room, d.userId, o.power))
})

/** 详情卡改角色入口（roleBusy 防重入见 setRole） */
async function setRoleDetail(power: number): Promise<void> {
  const d = memberDetail.value
  if (!d) return
  await setRole(d.userId, power)
}

/** 成员详情卡里改角色（power_levels 乐观更新，失败回滚由 client 处理） */
async function setRole(userId: string, power: number): Promise<void> {
  if (roleBusy.value) return
  roleBusy.value = true
  try {
    await matrix.setMemberPower(props.room.roomId, userId, power)
  } catch {
    /* ignore */
  } finally {
    roleBusy.value = false
  }
}

// ---------- 封禁名单 ----------

/** 被封禁的成员（m.room.member membership = ban；解封后变 leave 自动移出） */
const bannedMembers = computed(() =>
  Array.from(props.room.members.values()).filter((m) => m.membership === 'ban'),
)

const unbanBusy = ref<string | null>(null)

async function unbanMember(userId: string): Promise<void> {
  if (unbanBusy.value) return
  unbanBusy.value = userId
  try {
    await matrix.unbanUser(props.room.roomId, userId)
  } catch {
    /* ignore */
  } finally {
    unbanBusy.value = null
  }
}

/** 开门：接受敲门者（invite 会把 knock 变成 invite） */
async function acceptKnock(userId: string): Promise<void> {
  if (busyMember.value) return
  busyMember.value = userId
  try {
    await matrix.inviteUser(props.room.roomId, userId)
  } catch {
    /* ignore */
  } finally {
    busyMember.value = null
  }
}

// ---------- 加入规则（管理员） ----------

const canEditJoinRule = computed(() => matrix.canSendState(props.room, 'm.room.join_rules'))
const joinRuleBusy = ref(false)

const JOIN_RULE_OPTIONS = [
  { key: 'invite', label: '仅邀请' },
  { key: 'knock', label: '敲门' },
  { key: 'public', label: '公开' },
] as const

const joinRuleHint = computed(() => {
  switch (props.room.joinRule) {
    case 'knock':
      return '新成员需要敲门，等里面的人开门后才能进入'
    case 'public':
      return '任何人看到房间都可以直接加入'
    case 'restricted':
      return '受限房间（仅允许名单里的用户加入）'
    default:
      return '新成员必须被邀请才能加入'
  }
})

async function setJoinRule(rule: string): Promise<void> {
  if (joinRuleBusy.value || props.room.joinRule === rule) return
  joinRuleBusy.value = true
  try {
    await matrix.setJoinRule(props.room.roomId, rule)
  } catch {
    /* ignore */
  } finally {
    joinRuleBusy.value = false
  }
}

// ---------- 免打扰 ----------

const muted = computed(() => matrix.mutedRooms.has(props.room.roomId))
const muteBusy = ref(false)

async function toggleMute(): Promise<void> {
  if (muteBusy.value) return
  muteBusy.value = true
  try {
    await matrix.toggleMuteRoom(props.room.roomId, !muted.value)
  } catch {
    /* ignore */
  } finally {
    muteBusy.value = false
  }
}

/** 临时静音到期时刻（null = 未临时静音） */
const muteUntil = computed(() => matrix.roomMuteUntil.get(props.room.roomId) ?? null)

/** 到期时刻 HH:mm */
const muteUntilLabel = computed(() => {
  const ts = muteUntil.value
  if (ts === null) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

/** 下一个早上 9 点（已过今天 9 点则明天） */
function nextNineAm(): number {
  const d = new Date()
  d.setHours(9, 0, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

/** 临时静音一段时间（到期由心跳自动恢复提醒） */
async function muteFor(ms: number): Promise<void> {
  if (muteBusy.value) return
  muteBusy.value = true
  try {
    await matrix.toggleMuteRoom(props.room.roomId, true, Date.now() + ms)
  } catch {
    /* ignore */
  } finally {
    muteBusy.value = false
  }
}

// ---------- 低优先级（m.lowpriority，列表沉底） ----------

const lowBusy = ref(false)

async function toggleLow(): Promise<void> {
  if (lowBusy.value) return
  lowBusy.value = true
  try {
    await matrix.toggleLowPriority(props.room.roomId)
  } catch {
    /* ignore */
  } finally {
    lowBusy.value = false
  }
}

// ---------- 媒体库（当前已加载时间线里的图片 / 视频 / 文件） ----------

/** 媒体库条目 */
interface MediaEntry {
  ev: MatrixEvent
  kind: 'image' | 'video' | 'file'
  mxc: string
  /** 缩略图源 mxc（图片 = 原图；视频优先 info.thumbnail_url） */
  thumbMxc: string
  filename: string
  size?: number
}

/** 当前已加载消息里的媒体（新 → 旧；跳转历史窗口时仅含窗口内容） */
const mediaEntries = computed<MediaEntry[]>(() => {
  const out: MediaEntry[] = []
  for (const ev of props.room.timeline) {
    if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') continue
    if (props.room.redactedIds.has(ev.event_id)) continue
    const content = ev.content
    const msgtype = readString(content['msgtype']) ?? (ev.type === 'm.sticker' ? 'm.sticker' : '')
    const mxc = readString(content['url'])
    if (!mxc) continue
    const info = content['info']
    const size = isRecord(info) ? readNumber(info['size']) : undefined
    const filename = readString(content['body']) ?? '未命名'
    if (msgtype === 'm.image' || msgtype === 'm.sticker') {
      out.push({ ev, kind: 'image', mxc, thumbMxc: mxc, filename, size })
    } else if (msgtype === 'm.video') {
      const thumb =
        isRecord(info) ? (readString(info['thumbnail_url']) ?? mxc) : mxc
      out.push({ ev, kind: 'video', mxc, thumbMxc: thumb, filename, size })
    } else if (msgtype === 'm.file' || msgtype === 'm.audio') {
      out.push({ ev, kind: 'file', mxc, thumbMxc: mxc, filename, size })
    }
  }
  return out.reverse()
})

/** 图片 / 视频网格条目 */
const mediaGrid = computed(() => mediaEntries.value.filter((e) => e.kind !== 'file'))
/** 文件条目（含音频，列表展示） */
const mediaFiles = computed(() => mediaEntries.value.filter((e) => e.kind === 'file'))

/** 缩略图缓存：event_id → URL（图片 / 视频取事件 mxc 的服务器缩略图） */
const mediaThumbs = ref(new Map<string, string>())

watch(
  mediaGrid,
  (entries) => {
    for (const e of entries) {
      if (mediaThumbs.value.has(e.ev.event_id)) continue
      void matrix
        .resolveMedia(e.thumbMxc, 256, 256)
        .then((url) => {
          mediaThumbs.value.set(e.ev.event_id, url)
        })
        .catch(() => {
          /* 缩略图失败：网格显示占位图标 */
        })
    }
  },
  { immediate: true },
)

/** 下载文件条目（签名直链 + a[download]，浏览器接管） */
async function downloadMediaEntry(e: MediaEntry): Promise<void> {
  try {
    const url = await matrix.resolveMediaDownload(e.mxc)
    const a = document.createElement('a')
    a.href = url
    a.download = e.filename
    a.rel = 'noopener'
    a.click()
  } catch {
    /* ignore */
  }
}

// ---------- 自定义分组（m.tag 的 u.* 标签） ----------

const TAG_NAME_MAX = 12
const tagNameInput = ref('')

/** 这个房间已加入的分组名（去 u. 前缀） */
const roomTagNames = computed(() => props.room.userTags.map((t) => t.slice(2)))

/** 其它房间用过、本房间还没加的分组（点击快速加入） */
const tagSuggestions = computed(() =>
  matrix.allRoomTags.value.filter((n) => !roomTagNames.value.includes(n)).slice(0, 6),
)

async function addRoomTag(name: string): Promise<void> {
  const n = name.trim().slice(0, TAG_NAME_MAX)
  tagNameInput.value = ''
  if (!n || roomTagNames.value.includes(n)) return
  await matrix.toggleRoomTag(props.room.roomId, n)
}

async function removeRoomTag(name: string): Promise<void> {
  await matrix.toggleRoomTag(props.room.roomId, name)
}

// ---------- 导出聊天记录（Markdown，可选范围：全部 / 最近 N 天 / 指定日期） ----------

const exporting = roomExport.active
/** 导出选项面板展开态（点「导出聊天记录」展开） */
const exportOpen = ref(false)
/** 范围模式 */
type ExportMode = 'all' | 'recent' | 'range'
const exportMode = ref<ExportMode>('all')
/** 最近 N 天（recent 模式） */
const exportDays = ref(7)
/** recent 模式当前选中的预设（昨天 / N 天 / 自定义） */
type ExportPreset = 'yesterday' | number | 'custom'
const exportPreset = ref<ExportPreset>(7)
/** 快捷预设按钮（昨天 = 仅昨天当天，不含今天） */
const EXPORT_PRESETS: ReadonlyArray<{ key: 'yesterday' | number; label: string }> = [
  { key: 'yesterday', label: '昨天' },
  { key: 3, label: '3 天' },
  { key: 7, label: '7 天' },
  { key: 30, label: '30 天' },
  { key: 90, label: '90 天' },
]
/** 指定日期（range 模式，YYYY-MM-DD；起必填，止可空 = 同一天） */
const exportDateFrom = ref('')
const exportDateTo = ref('')
/** 导出任务运行态（模块单例绑定：关抽屉不中断，重开实时可见） */
const exportProgress = roomExport.progress
const exportDone = roomExport.result
const exportCancel = roomExport.cancelRequested
const exportStage = roomExport.stage
const exportMedia = roomExport.withMedia
const exportFormat = roomExport.format

/** 由模式计算导出窗口（null = 输入不完整，导出按钮禁用） */
const exportRange = computed<{ startTs: number | null; endTs: number | null; label: string } | null>(() => {
  if (exportMode.value === 'all') return { startTs: null, endTs: null, label: '全部' }
  if (exportMode.value === 'recent') {
    // 昨天 = 仅昨天当天（不含今天）
    if (exportPreset.value === 'yesterday') {
      const now = new Date()
      const yst = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      return { startTs: startOfDayTs(yst), endTs: endOfDayTs(yst), label: '昨天' }
    }
    const n = Math.floor(exportDays.value)
    if (!Number.isFinite(n) || n < 1) return null
    const days = Math.min(3650, n)
    const today = new Date()
    const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1))
    return { startTs: start.getTime(), endTs: endOfDayTs(today), label: `最近${days}天` }
  }
  const from = parseDateInput(exportDateFrom.value)
  const to = parseDateInput(exportDateTo.value)
  if (!from) return null
  const [a, b] = to !== null && to.getTime() < from.getTime() ? [to, from] : [from, to ?? from]
  const same = a.getTime() === b.getTime()
  return {
    startTs: a.getTime(),
    endTs: endOfDayTs(b),
    label: same ? dateTag(a) : `${dateTag(a)}~${dateTag(b)}`,
  }
})

/**
 * 导出房间消息：范围由本组件表单计算，任务执行在模块级单例
 * （runRoomExport）——关闭抽屉组件卸载后任务继续，重开可见进度。
 */
async function exportChat(): Promise<void> {
  const range = exportRange.value
  if (range === null) return
  await runRoomExport(props.room.roomId, range)
}

// ---------- 别名与目录（管理员） ----------

const canManageAliases = computed(() =>
  matrix.canSendState(props.room, 'm.room.canonical_alias'),
)
const canPublish = computed(() =>
  matrix.canSendState(props.room, 'm.room.history_visibility'),
)
const serverName = computed(() => {
  try {
    return new URL(matrix.session.value?.homeserver ?? '').host
  } catch {
    return ''
  }
})

const aliases = ref<string[]>([])
const aliasesLoading = ref(false)
const aliasInput = ref('')
const aliasError = ref('')
const aliasBusy = ref(false)
const visibility = ref<'public' | 'private' | null>(null)
const visibilityBusy = ref(false)

async function loadAliases(): Promise<void> {
  if (!canManageAliases.value) return
  aliasesLoading.value = true
  try {
    aliases.value = await matrix.listRoomAliases(props.room.roomId)
  } catch {
    aliases.value = []
  } finally {
    aliasesLoading.value = false
  }
}

async function loadVisibility(): Promise<void> {
  if (!canPublish.value) return
  try {
    visibility.value = await matrix.getRoomVisibility(props.room.roomId)
  } catch {
    visibility.value = null
  }
}

/** 别名输入 → 完整 #alias:server（可输入完整形式或仅 localpart） */
function buildAlias(input: string): string | null {
  const s = input.trim().replace(/^#/, '')
  if (!s) return null
  if (s.includes(':')) return /^#[^:\s]+:[^:\s]+$/.test(`#${s}`) ? `#${s}` : null
  return serverName.value && /^[\w.-]+$/.test(s) ? `#${s}:${serverName.value}` : null
}

async function addAlias(): Promise<void> {
  const alias = buildAlias(aliasInput.value)
  if (!alias) {
    aliasError.value = '别名格式：名称（字母数字-_）或 #名称:服务器'
    return
  }
  if (aliasBusy.value) return
  aliasBusy.value = true
  aliasError.value = ''
  try {
    await matrix.createRoomAlias(props.room.roomId, alias)
    if (!aliases.value.includes(alias)) aliases.value.push(alias)
    aliasInput.value = ''
  } catch {
    aliasError.value = '创建失败：别名可能已被占用或无权创建'
  } finally {
    aliasBusy.value = false
  }
}

async function makeCanonical(alias: string): Promise<void> {
  if (aliasBusy.value) return
  aliasBusy.value = true
  try {
    await matrix.setCanonicalAlias(props.room.roomId, alias)
  } catch {
    /* ignore */
  } finally {
    aliasBusy.value = false
  }
}

async function removeAlias(alias: string): Promise<void> {
  if (aliasBusy.value) return
  aliasBusy.value = true
  try {
    await matrix.deleteRoomAlias(alias)
    aliases.value = aliases.value.filter((a) => a !== alias)
  } catch {
    /* ignore */
  } finally {
    aliasBusy.value = false
  }
}

async function toggleVisibility(): Promise<void> {
  if (visibilityBusy.value || visibility.value === null) return
  const next = visibility.value === 'public' ? 'private' : 'public'
  const prev = visibility.value
  visibilityBusy.value = true
  visibility.value = next
  try {
    await matrix.setRoomVisibility(props.room.roomId, next)
  } catch {
    visibility.value = prev
  } finally {
    visibilityBusy.value = false
  }
}

onMounted(() => {
  void loadThreads()
  void loadAliases()
  void loadVisibility()
})

// ---------- 定时消息（MSC4140） ----------

const scheduled = ref<ScheduledMessageInfo[]>([])
const scheduledLoading = ref(false)
const scheduledBusy = ref<string | null>(null)

/** 预计发出时刻 = 开始计时 + 延迟 */
function scheduledDue(s: ScheduledMessageInfo): number {
  return s.runningSince + s.delay
}

async function loadScheduled(): Promise<void> {
  scheduledLoading.value = true
  try {
    scheduled.value = (await matrix.listScheduledMessages()).filter(
      (s) => s.roomId === props.room.roomId,
    )
  } catch {
    scheduled.value = []
  } finally {
    scheduledLoading.value = false
  }
}

async function cancelScheduled(delayId: string): Promise<void> {
  if (scheduledBusy.value) return
  scheduledBusy.value = delayId
  try {
    await matrix.cancelScheduledMessage(delayId)
    scheduled.value = scheduled.value.filter((s) => s.delayId !== delayId)
  } catch {
    /* ignore */
  } finally {
    scheduledBusy.value = null
  }
}

// capability 由 start() 异步加载：开关就绪或切换房间时拉取本房间的定时消息
watch(
  () => [matrix.scheduledMessagesEnabled.value, props.room.roomId] as const,
  ([enabled]) => {
    if (enabled) void loadScheduled()
  },
  { immediate: true },
)

// ---------- 分享房间（matrix.to 链接） ----------

/** 房间分享链接：优先 #别名（好认），没有别名用房间 ID */
const shareLink = computed(() => {
  const target = props.room.canonicalAlias || props.room.roomId
  return `https://matrix.to/#/${encodeURIComponent(target)}`
})

const linkCopied = ref(false)

async function copyShareLink(): Promise<void> {
  try {
    await navigator.clipboard.writeText(shareLink.value)
    linkCopied.value = true
    setTimeout(() => (linkCopied.value = false), 2000)
  } catch {
    /* 剪贴板不可用（非安全上下文等）：静默 */
  }
}

/** 移动端系统分享面板（navigator.share），不可用时只显示复制按钮 */
const canNativeShare = typeof navigator.share === 'function'

async function nativeShare(): Promise<void> {
  try {
    await navigator.share({
      title: matrix.roomDisplayName(props.room),
      url: shareLink.value,
    })
  } catch {
    /* 用户取消或分享失败：静默 */
  }
}

// ---------- 分享二维码（matrix.to 链接 → 白底 QR） ----------

const qrOpen = ref(false)
const qrDataUrl = ref('')

/** 打开二维码弹层：懒生成，弹层内转圈直到出图 */
async function openShareQr(): Promise<void> {
  qrOpen.value = true
  qrDataUrl.value = ''
  try {
    qrDataUrl.value = await QRCode.toDataURL(shareLink.value, {
      margin: 1,
      width: 448,
      errorCorrectionLevel: 'M',
      color: { dark: '#2c2620', light: '#ffffff' },
    })
  } catch {
    /* 编码失败：保持转圈，用户可关闭重试 */
  }
}

// ---------- 空间管理（本房间是 m.space 时展示子房间树） ----------

const isSpace = computed(() => props.room.roomType === 'm.space')
/** 有权增删 m.space.child state（空间管理员） */
const canManageSpace = computed(() => isSpace.value && matrix.canSendState(props.room, 'm.space.child'))
/** 添加子房间：手动输入（外部房间 ID / 别名） */
const spaceAddInput = ref('')
const spaceAdding = ref(false)
const spaceBusyId = ref<string | null>(null)
const spaceError = ref('')

/** 子房间列表：已知房间取名，未知房间只显示 ID */
const spaceChildrenList = computed(() =>
  [...props.room.spaceChildren.values()].map((child) => ({
    child,
    known: matrix.rooms.get(child.childRoomId) ?? null,
  })),
)

/** 我的已加入房间（排除本空间、私聊、已挂进来的），快捷添加用 */
const myRoomsForSpace = computed(() =>
  [...matrix.rooms.values()].filter(
    (r) =>
      r.roomId !== props.room.roomId &&
      r.membershipState === 'join' &&
      !r.isDirect &&
      !props.room.spaceChildren.has(r.roomId),
  ),
)

/** 子房间显示名：已知房间用名字，未知房间用 ID */
function spaceChildName(childRoomId: string, known: ChatRoom | null): string {
  return known?.nameOverride || known?.canonicalAlias || childRoomId
}

async function addSpaceChild(target: string): Promise<void> {
  const t = target.trim()
  if (!t || spaceAdding.value) return
  spaceAdding.value = true
  spaceError.value = ''
  try {
    await matrix.addSpaceChild(props.room.roomId, t)
    spaceAddInput.value = ''
  } catch (error) {
    spaceError.value =
      error instanceof MatrixApiError ? `添加失败：${error.message}` : '添加失败，请检查房间 ID 或权限'
  } finally {
    spaceAdding.value = false
  }
}

async function removeSpaceChild(childRoomId: string): Promise<void> {
  if (spaceBusyId.value) return
  spaceBusyId.value = childRoomId
  spaceError.value = ''
  try {
    await matrix.removeSpaceChild(props.room.roomId, childRoomId)
  } catch (error) {
    spaceError.value = error instanceof MatrixApiError ? `移除失败：${error.message}` : '移除失败'
  } finally {
    spaceBusyId.value = null
  }
}

/** 在空间里新建子房间：createRoom 后立刻挂进空间（一步完成） */
const childName = ref('')
const childPublic = ref(true)
const childCreating = ref(false)

async function createChildRoom(): Promise<void> {
  const name = childName.value.trim()
  if (!name || childCreating.value) return
  childCreating.value = true
  spaceError.value = ''
  try {
    const roomId = await matrix.createRoom({ name, isPublic: childPublic.value })
    await matrix.addSpaceChild(props.room.roomId, roomId)
    childName.value = ''
  } catch (error) {
    spaceError.value =
      error instanceof MatrixApiError ? `创建失败：${error.message}` : '创建失败，请重试'
  } finally {
    childCreating.value = false
  }
}

// ---------- 忽略用户 ----------

const ignoringUser = ref<string | null>(null)

/** 忽略 / 取消忽略（m.ignored_user_list，全局生效） */
async function toggleIgnore(userId: string): Promise<void> {
  if (ignoringUser.value) return
  ignoringUser.value = userId
  try {
    await matrix.toggleIgnoreUser(userId, !matrix.ignoredUsers.has(userId))
  } catch {
    /* ignore */
  } finally {
    ignoringUser.value = null
  }
}

// ---------- 邀请成员 ----------

/** 用户是否实际在房间中（join/invite）；被踢/主动离开的 leave 记录不算在房间 */
const isUserInRoom = (userId: string): boolean => {
  const m = props.room.members.get(userId)
  return m?.membership === 'join' || m?.membership === 'invite'
}

const inviteTerm = ref('')
const inviteResults = ref<DirectoryUser[]>([])
const inviteSearching = ref(false)
const inviting = ref<string | null>(null)
let inviteTimer: ReturnType<typeof setTimeout> | null = null

watch(
  inviteTerm,
  (term) => {
    if (inviteTimer) clearTimeout(inviteTimer)
    const kw = term.trim()
    if (!kw) {
      inviteResults.value = []
      inviteSearching.value = false
      return
    }
    inviteSearching.value = true
    inviteTimer = setTimeout(async () => {
      try {
        inviteResults.value = (await matrix.searchUsers(kw)).filter(
          (u) => !isUserInRoom(u.user_id),
        )
      } catch {
        inviteResults.value = []
      } finally {
        inviteSearching.value = false
      }
    }, 300)
  },
  { immediate: true },
)

/**
 * 输入内容本身是合法 Matrix 用户 ID（或 matrix.to 用户链接）时，
 * 不依赖用户目录搜索结果，直接给出可邀请行——目录搜索对完整 ID 常无结果。
 * 已在房间里的也显示（按钮置灰提示），保证任何合法输入都有可见反馈
 */
const directInvite = computed<{ userId: string; inRoom: boolean } | null>(() => {
  let kw = inviteTerm.value.trim()
  if (!kw) return null
  const link = /matrix\.to\/#\/([^/?\s]+)/.exec(kw)
  if (link) kw = decodeURIComponent(link[1])
  if (!/^@[^@\s:]+:\S+$/.test(kw)) return null
  const inRoom = isUserInRoom(kw)
  if (!inRoom && inviteResults.value.some((u) => u.user_id === kw)) return null
  return { userId: kw, inRoom }
})

async function invite(userId: string): Promise<void> {
  if (inviting.value) return
  inviting.value = userId
  try {
    await matrix.inviteUser(props.room.roomId, userId)
    inviteTerm.value = ''
    inviteResults.value = []
  } catch {
    /* ignore */
  } finally {
    inviting.value = null
  }
}

// ---------- 批量邀请（粘贴多行 userId / matrix.to 链接） ----------

const batchInviteOpen = ref(false)
const batchInviteText = ref('')
const batchInviting = ref(false)
/** 批量邀请结果（null = 未执行） */
const batchResult = ref<{ ok: number; fail: number; skipped: number } | null>(null)

/** 解析批量邀请输入：按行/空白切段，matrix.to 链接提取用户 id，去重、过滤非 @ 用户 */
function parseBatchInvitees(): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const rawLine of batchInviteText.value.split(/\s+/)) {
    const line = rawLine.trim()
    if (!line) continue
    // matrix.to / matrix.to/#/ 链接：取路径段里编码的 id
    let id = line
    if (line.includes('matrix.to')) {
      const m = /matrix\.to\/#\/([^/?]+)/.exec(line)
      if (m) {
        try {
          id = decodeURIComponent(m[1]!)
        } catch {
          id = m[1]!
        }
      } else {
        continue
      }
    }
    // 只邀请用户（@ 开头），房间别名/事件 id 不走这里
    if (!id.startsWith('@') || !id.includes(':')) continue
    if (seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

async function doBatchInvite(): Promise<void> {
  if (batchInviting.value) return
  const ids = parseBatchInvitees()
  if (ids.length === 0) return
  batchInviting.value = true
  batchResult.value = null
  let ok = 0
  let fail = 0
  let skipped = 0
  for (const id of ids) {
    if (isUserInRoom(id)) {
      skipped++
      continue
    }
    try {
      await matrix.inviteUser(props.room.roomId, id)
      ok++
    } catch {
      fail++
    }
  }
  batchResult.value = { ok, fail, skipped }
  batchInviting.value = false
  if (ok > 0) {
    batchInviteText.value = ''
    setTimeout(() => {
      if (batchResult.value?.ok === ok) batchResult.value = null
    }, 5000)
  }
}

// ---------- 话题串列表 ----------

const threads = ref<ThreadListItem[]>([])
const threadsLoading = ref(false)
let threadsToken: symbol | null = null

/** 话题串根消息预览文本 */
function threadPreview(ev: MatrixEvent): string {
  const msgtype = readString(ev.content['msgtype'])
  if (msgtype === 'm.image') return '[图片]'
  if (msgtype === 'm.video') return '[视频]'
  if (msgtype === 'm.audio') return '[语音]'
  if (msgtype === 'm.file') return '[文件]'
  return stripReplyFallback(readString(ev.content['body']) ?? '') || '（话题串）'
}

async function loadThreads(): Promise<void> {
  const token = Symbol()
  threadsToken = token
  threadsLoading.value = true
  try {
    const list = await matrix.listThreads(props.room.roomId)
    if (threadsToken === token) threads.value = list
  } catch {
    if (threadsToken === token) threads.value = []
  } finally {
    if (threadsToken === token) threadsLoading.value = false
  }
}

// ---------- 离开房间 / 举报房间 ----------

const leaving = ref(false)

async function leave(): Promise<void> {
  if (leaving.value) return
  leaving.value = true
  try {
    await matrix.leaveRoom(props.room.roomId)
    emit('close')
  } catch {
    /* ignore */
  } finally {
    leaving.value = false
  }
}

const reportArmed = ref(false)
const reportReason = ref('')
const reporting = ref(false)
const reportDone = ref(false)

function cancelReport(): void {
  reportArmed.value = false
  reportReason.value = ''
}

async function doReport(): Promise<void> {
  if (reporting.value) return
  reporting.value = true
  try {
    await matrix.reportRoom(props.room.roomId, reportReason.value.trim() || '不合适的房间')
    reportDone.value = true
    cancelReport()
    setTimeout(() => (reportDone.value = false), 2500)
  } catch {
    cancelReport()
  } finally {
    reporting.value = false
  }
}

// ---------- 举报用户（MSC4260） ----------

const reportUserId = ref<string | null>(null)
const reportUserReason = ref('')
const reportUserBusy = ref(false)
const reportUserDone = ref(false)

function cancelReportUser(): void {
  reportUserId.value = null
  reportUserReason.value = ''
}

function startReportUser(userId: string): void {
  reportUserId.value = userId
  reportUserReason.value = ''
}

async function doReportUser(): Promise<void> {
  const userId = reportUserId.value
  if (!userId || reportUserBusy.value) return
  reportUserBusy.value = true
  try {
    await matrix.reportUser(userId, reportUserReason.value.trim() || '不合适的用户')
    reportUserDone.value = true
    cancelReportUser()
    setTimeout(() => (reportUserDone.value = false), 2500)
  } catch {
    cancelReportUser()
  } finally {
    reportUserBusy.value = false
  }
}

const roomName = computed(() => matrix.roomDisplayName(props.room))
const roomAvatar = computed(() => matrix.roomAvatarMxc(props.room))
</script>

<template>
  <div class="absolute inset-0 z-30" role="dialog" aria-label="房间信息">
    <button
      type="button"
      class="absolute inset-0 bg-black/25 backdrop-blur-[2px]"
      aria-label="关闭房间信息"
      @click="emit('close')"
    ></button>
    <aside
      class="drawer-target absolute inset-y-0 right-0 flex w-full max-w-md flex-col border-l border-line/60 bg-paper-card/95 shadow-page"
    >
      <!-- 头部 -->
      <header class="flex items-center gap-2 px-4 pb-2 pt-4">
        <h2 class="font-hand text-base text-ink">{{ isSpace ? '空间信息' : '房间信息' }}</h2>
        <button
          type="button"
          class="ml-auto grid size-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="数据手账（聊天统计）"
          title="数据手账"
          @click="showStats = true"
        >
          <BarChart3 class="size-5" />
        </button>
        <button
          type="button"
          class="grid size-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-5" />
        </button>
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-5">
        <!-- 房间卡片 -->
        <div class="flex items-center gap-3 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
          <div class="relative">
            <UserAvatar :name="roomName" :seed="room.directPeerId ?? room.roomId" :mxc="roomAvatar" :size="54" />
            <input
              ref="avatarInput"
              type="file"
              accept="image/*"
              class="hidden"
              aria-label="更换房间头像"
              @change="onAvatarChosen"
            />
            <button
              v-if="canEditAvatar"
              type="button"
              class="absolute -bottom-1 -right-1 grid size-6 place-items-center rounded-full border-2 border-paper-card bg-accent text-white shadow-sticker transition-transform hover:scale-110 active:scale-95 disabled:cursor-wait disabled:opacity-60"
              :disabled="avatarUploading"
              aria-label="更换房间头像"
              title="更换房间头像"
              @click="avatarInput?.click()"
            >
              <LoaderCircle v-if="avatarUploading" class="size-3 animate-spin" />
              <Camera v-else class="size-3" />
            </button>
          </div>
          <div class="min-w-0 flex-1">
            <p class="flex items-center gap-1.5 truncate font-hand text-sm text-ink">
              {{ roomName }}
              <ShieldCheck v-if="room.encrypted" class="size-3.5 shrink-0 text-ink-soft" aria-label="加密房间" />
            </p>
            <p class="flex items-center gap-1 truncate text-[11px] text-ink-soft">
              <Users class="size-3" />
              {{ room.joinedCount || members.length }} 位成员
              <template v-if="room.canonicalAlias">
                <AtSign class="ml-1 size-3" />
                {{ room.canonicalAlias.replace(/^#/, '') }}
              </template>
            </p>
            <p v-if="room.encrypted" class="mt-1 rounded-lg bg-washi-yellow/25 px-2 py-0.5 text-[10px] text-ink">
              端到端加密房间（本客户端暂不解密）
            </p>
          </div>
        </div>

        <!-- 我的备注（仅自己可见，云端跟随账号多设备同步） -->
        <section class="mt-4">
          <h3 class="mb-1.5 flex items-center gap-1 font-hand text-xs text-ink-soft">
            <StickyNote class="size-3.5" />
            我的备注
            <span class="font-normal text-[10px]">（仅自己可见，自动保存）</span>
          </h3>
          <textarea
            v-model="noteInput"
            rows="3"
            class="resize-none rounded-2xl border border-line/70 bg-paper/60 px-3 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
            placeholder="给这个房间写点只有自己看的备忘（比如：工作群，少水）"
          ></textarea>
        </section>

        <!-- 名称 / 话题编辑 -->
        <section v-if="canEditProfile" class="mt-4 flex flex-col gap-2.5">
          <label class="flex flex-col gap-1">
            <span class="flex items-center gap-1 font-hand text-xs text-ink-soft">
              <Pencil class="size-3" />
              房间名称
            </span>
            <input
              v-model="nameInput"
              type="text"
              class="rounded-2xl border border-line/70 bg-paper/60 px-3 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="房间名称"
            />
          </label>
          <label class="flex flex-col gap-1">
            <span class="flex items-center gap-1 font-hand text-xs text-ink-soft">
              <Pencil class="size-3" />
              房间话题
            </span>
            <textarea
              v-model="topicInput"
              rows="5"
              class="resize-none rounded-2xl border border-line/70 bg-paper/60 px-3 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
              placeholder="房间话题（可选）"
            ></textarea>
          </label>
          <button
            type="button"
            class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
            :disabled="profileSaving"
            @click="saveProfile()"
          >
            <LoaderCircle v-if="profileSaving" class="size-3.5 animate-spin" />
            <Check v-else-if="profileSaved" class="size-3.5" />
            {{ profileSaved ? '已保存' : '保存修改' }}
          </button>
        </section>

        <!-- 加入方式（管理员） -->
        <section v-if="canEditJoinRule" class="mt-4">
          <h3 class="mb-2 font-hand text-xs text-ink-soft">加入方式</h3>
          <div class="flex gap-1.5">
            <button
              v-for="opt in JOIN_RULE_OPTIONS"
              :key="opt.key"
              type="button"
              class="rounded-full px-3 py-1.5 font-hand text-xs transition-colors disabled:cursor-wait disabled:opacity-60"
              :class="(room.joinRule ?? 'invite') === opt.key
                ? 'bg-accent text-white shadow-sticker'
                : 'border border-line/70 bg-paper/50 text-ink-soft hover:bg-paper-dark hover:text-ink'"
              :disabled="joinRuleBusy"
              @click="setJoinRule(opt.key)"
            >
              {{ opt.label }}
            </button>
          </div>
          <p class="mt-1.5 text-[11px] leading-relaxed text-ink-soft">{{ joinRuleHint }}</p>
        </section>

        <!-- 空间管理：子房间树（本房间是 m.space 时展示） -->
        <section v-if="isSpace" class="mt-4">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <Boxes class="size-3.5" />
            子房间（{{ spaceChildrenList.length }}）
          </h3>
          <p v-if="spaceChildrenList.length === 0" class="font-hand text-[11px] text-ink-soft">
            还没有子房间{{ canManageSpace ? '，从下面把房间挂进来' : '' }}
          </p>
          <div
            v-for="{ child, known } in spaceChildrenList"
            :key="child.childRoomId"
            class="flex items-center gap-2.5 rounded-2xl px-2.5 py-1.5 transition-colors hover:bg-paper-dark/70"
          >
            <UserAvatar
              :name="spaceChildName(child.childRoomId, known)"
              :seed="child.childRoomId"
              :mxc="known?.avatarMxc"
              :size="32"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-hand text-xs text-ink">
                {{ spaceChildName(child.childRoomId, known) }}
              </span>
              <span v-if="known?.roomType === 'm.space'" class="block text-[10px] text-ink-soft">
                子空间
              </span>
            </span>
            <button
              v-if="known"
              type="button"
              class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
              title="打开房间"
              aria-label="打开房间"
              @click="emit('open-room', child.childRoomId)"
            >
              <ArrowLeft class="size-3.5 rotate-180" />
            </button>
            <button
              v-if="canManageSpace"
              type="button"
              class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:cursor-wait disabled:opacity-60"
              title="移出空间"
              aria-label="移出空间"
              :disabled="spaceBusyId !== null"
              @click="removeSpaceChild(child.childRoomId)"
            >
              <LoaderCircle v-if="spaceBusyId === child.childRoomId" class="size-3.5 animate-spin" />
              <X v-else class="size-3.5" />
            </button>
          </div>

          <!-- 管理员：添加子房间 -->
          <template v-if="canManageSpace">
            <!-- 在空间里新建子房间（一步创建 + 挂载） -->
            <div class="mt-2.5 flex flex-col gap-2 rounded-2xl border border-accent/40 bg-accent/5 p-2.5">
              <p class="font-hand text-[11px] text-ink-soft">在空间里新建子房间</p>
              <div class="flex items-center gap-2">
                <input
                  v-model="childName"
                  type="text"
                  placeholder="子房间名称…"
                  class="min-w-0 flex-1 rounded-full border border-line/60 bg-paper/60 px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                  :disabled="childCreating"
                  @keydown.enter="createChildRoom()"
                />
                <button
                  type="button"
                  class="shrink-0 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                  :disabled="!childName.trim() || childCreating || spaceBusyId !== null"
                  @click="createChildRoom()"
                >
                  <LoaderCircle v-if="childCreating" class="mr-0.5 inline size-3 animate-spin" />
                  建好挂进来
                </button>
              </div>
              <label class="flex items-center gap-2 text-[11px] text-ink">
                <input
                  v-model="childPublic"
                  type="checkbox"
                  class="size-3.5 accent-[var(--color-accent)]"
                  :disabled="childCreating"
                />
                公开房间（进房间目录，空间访客可见可加入）
              </label>
            </div>
            <!-- 快捷添加：我已加入的房间 -->
            <div v-if="myRoomsForSpace.length > 0" class="mt-2 flex flex-wrap gap-1.5">
              <button
                v-for="r in myRoomsForSpace"
                :key="r.roomId"
                type="button"
                class="rounded-full border border-line/60 bg-paper/50 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
                :disabled="spaceAdding || spaceBusyId !== null"
                @click="addSpaceChild(r.roomId)"
              >
                <LoaderCircle v-if="spaceAdding" class="mr-0.5 inline size-2.5 animate-spin" />
                {{ r.nameOverride || r.canonicalAlias || r.roomId }}
                <Plus class="ml-0.5 inline size-2.5" />
              </button>
            </div>
            <!-- 手动添加：外部房间 ID 或 #别名 -->
            <div class="mt-2 flex items-center gap-2">
              <input
                v-model="spaceAddInput"
                type="text"
                placeholder="房间 ID 或 #别名:server…"
                class="min-w-0 flex-1 rounded-full border border-line/60 bg-paper/60 px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                @keydown.enter="addSpaceChild(spaceAddInput)"
              />
              <button
                type="button"
                class="shrink-0 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="!spaceAddInput.trim() || spaceAdding || spaceBusyId !== null"
                @click="addSpaceChild(spaceAddInput)"
              >
                挂进来
              </button>
            </div>
            <p v-if="spaceError" class="mt-1.5 font-hand text-[11px] text-red-400">{{ spaceError }}</p>
          </template>
        </section>

        <!-- 免打扰 -->
        <!-- 媒体库（当前已加载消息里的图片 / 视频 / 文件） -->
        <section
          v-if="room.roomType !== 'm.space' && mediaEntries.length > 0"
          class="mt-5"
        >
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <Images class="size-3.5" />
            媒体库（{{ mediaEntries.length }}）
          </h3>
          <p class="mb-2 text-[10px] text-ink-soft">
            当前已加载消息里的图片 / 视频 / 文件；「定位」跳回原消息
          </p>

          <!-- 图片 / 视频网格 -->
          <div v-if="mediaGrid.length > 0" class="grid grid-cols-3 gap-1.5">
            <div
              v-for="e in mediaGrid"
              :key="e.ev.event_id"
              class="group relative aspect-square overflow-hidden rounded-xl border border-line/50 bg-paper/60"
            >
              <img
                v-if="mediaThumbs.get(e.ev.event_id)"
                :src="mediaThumbs.get(e.ev.event_id)"
                class="size-full cursor-zoom-in object-cover transition-transform group-hover:scale-105"
                loading="lazy"
                alt=""
                @click="e.kind === 'image' ? emit('view-media', e.ev) : emit('locate', e.ev.event_id)"
              />
              <span
                v-else
                class="grid size-full cursor-pointer place-items-center text-ink-soft/40"
                @click="emit('locate', e.ev.event_id)"
              >
                <Play v-if="e.kind === 'video'" class="size-6" />
                <Images v-else class="size-6" />
              </span>
              <!-- 视频角标 -->
              <span
                v-if="e.kind === 'video'"
                class="pointer-events-none absolute bottom-1 left-1 grid size-5 place-items-center rounded-full bg-black/50 text-white"
              >
                <Play class="size-3" />
              </span>
              <!-- hover 定位按钮 -->
              <button
                type="button"
                class="absolute right-1 top-1 hidden size-5 place-items-center rounded-full bg-black/45 text-white opacity-0 transition-opacity hover:bg-black/70 group-hover:grid group-hover:opacity-100"
                aria-label="定位到这条消息"
                title="定位到这条消息"
                @click.stop="emit('locate', e.ev.event_id)"
              >
                <Crosshair class="size-3" />
              </button>
            </div>
          </div>

          <!-- 文件列表（含音频） -->
          <ul v-if="mediaFiles.length > 0" class="mt-2 flex flex-col gap-1">
            <li
              v-for="e in mediaFiles"
              :key="e.ev.event_id"
              class="flex items-center gap-2 rounded-xl border border-line/50 bg-paper/50 px-2.5 py-1.5"
            >
              <FileText class="size-4 shrink-0 text-ink-soft" />
              <span class="min-w-0 flex-1 truncate text-[11px] text-ink" :title="e.filename">
                {{ e.filename }}
              </span>
              <span v-if="e.size" class="shrink-0 text-[10px] text-ink-soft">
                {{ formatBytes(e.size) }}
              </span>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
                aria-label="下载文件"
                title="下载"
                @click="downloadMediaEntry(e)"
              >
                <FileDown class="size-3.5" />
              </button>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
                aria-label="定位到这条消息"
                title="定位到这条消息"
                @click="emit('locate', e.ev.event_id)"
              >
                <Crosshair class="size-3.5" />
              </button>
            </li>
          </ul>
        </section>

        <section class="mt-4">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 transition-colors disabled:cursor-wait disabled:opacity-60"
            :class="muted
              ? 'border-accent/50 bg-accent/10'
              : 'border-line/60 bg-paper/50 hover:bg-paper-dark/60'"
            :disabled="muteBusy"
            @click="toggleMute()"
          >
            <LoaderCircle v-if="muteBusy" class="size-4 animate-spin text-ink-soft" />
            <BellOff v-else-if="muted" class="size-4 text-accent" />
            <Bell v-else class="size-4 text-ink-soft" />
            <span class="min-w-0 flex-1 text-left">
              <span class="block font-hand text-xs text-ink">免打扰</span>
              <span class="block text-[10px] text-ink-soft">
                {{ muted ? '已静音，这个房间的新消息不再提醒' : '开启后这个房间的新消息不再提醒' }}
              </span>
            </span>
            <span
              class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
              :class="muted ? 'bg-accent' : 'bg-ink-soft/25'"
            >
              <span
                class="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform"
                :class="muted ? 'translate-x-4' : ''"
              ></span>
            </span>
          </button>
          <!-- 临时静音：未静音时可选时长；临时静音中显示恢复时刻 -->
          <div
            v-if="!muted"
            class="mt-1.5 flex items-center gap-1.5 rounded-2xl border border-line/50 bg-paper/40 px-2.5 py-1.5"
          >
            <span class="shrink-0 font-hand text-[10px] text-ink-soft">临时静音</span>
            <button
              type="button"
              class="rounded-full border border-line/60 bg-paper/60 px-2 py-0.5 font-hand text-[10px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
              :disabled="muteBusy"
              @click="muteFor(3_600_000)"
            >
              1 小时
            </button>
            <button
              type="button"
              class="rounded-full border border-line/60 bg-paper/60 px-2 py-0.5 font-hand text-[10px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
              :disabled="muteBusy"
              @click="muteFor(28_800_000)"
            >
              8 小时
            </button>
            <button
              type="button"
              class="rounded-full border border-line/60 bg-paper/60 px-2 py-0.5 font-hand text-[10px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
              :disabled="muteBusy"
              @click="muteFor(nextNineAm() - Date.now())"
            >
              明早 9 点
            </button>
          </div>
          <p v-else-if="muteUntil" class="mt-1.5 px-1 font-hand text-[10px] text-ink-soft">
            临时静音中 · {{ muteUntilLabel }} 自动恢复提醒
          </p>
        </section>

        <!-- 低优先级 -->
        <section v-if="room.roomType !== 'm.space'" class="mt-2.5">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 transition-colors disabled:cursor-wait disabled:opacity-60"
            :class="room.lowPriority
              ? 'border-washi-blue/50 bg-washi-blue/10'
              : 'border-line/60 bg-paper/50 hover:bg-paper-dark/60'"
            :disabled="lowBusy"
            @click="toggleLow()"
          >
            <LoaderCircle v-if="lowBusy" class="size-4 animate-spin text-ink-soft" />
            <ArrowDownToLine v-else class="size-4 text-ink-soft" />
            <span class="min-w-0 flex-1 text-left">
              <span class="block font-hand text-xs text-ink">低优先级</span>
              <span class="block text-[10px] text-ink-soft">
                {{ room.lowPriority ? '已沉底：列表分到「低优先级」小节，消息提醒不受影响' : '把房间挪到列表底部的「低优先级」小节，消息提醒不受影响' }}
              </span>
            </span>
            <span
              class="relative h-5 w-9 shrink-0 rounded-full transition-colors"
              :class="room.lowPriority ? 'bg-washi-blue' : 'bg-ink-soft/25'"
            >
              <span
                class="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform"
                :class="room.lowPriority ? 'translate-x-4' : ''"
              ></span>
            </span>
          </button>
        </section>

        <!-- 自定义分组（u.* 标签） -->
        <section v-if="room.roomType !== 'm.space'" class="mt-2.5 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
          <p class="font-hand text-xs text-ink">分组</p>
          <p class="mt-0.5 text-[10px] leading-relaxed text-ink-soft">
            把房间收进侧栏的自定义小节（云端同步，多端一致）
          </p>
          <!-- 已加入的分组 -->
          <div v-if="roomTagNames.length > 0" class="mt-2 flex flex-wrap gap-1.5">
            <span
              v-for="name in roomTagNames"
              :key="name"
              class="group/tag flex items-center gap-1 rounded-full border border-washi-purple/50 bg-washi-purple/15 px-2.5 py-0.5 font-hand text-[11px] text-ink"
            >
              {{ name }}
              <button
                type="button"
                class="grid size-4 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/20 hover:text-red-400"
                :aria-label="`移出分组「${name}」`"
                :title="`移出「${name}」`"
                @click="removeRoomTag(name)"
              >
                <X class="size-3" />
              </button>
            </span>
          </div>
          <!-- 新建 / 添加 -->
          <form class="mt-2 flex items-center gap-1.5" @submit.prevent="addRoomTag(tagNameInput)">
            <input
              v-model="tagNameInput"
              type="text"
              :maxlength="TAG_NAME_MAX"
              placeholder="新分组名，回车添加"
              class="min-w-0 flex-1 rounded-xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 font-hand text-xs text-ink outline-none transition-colors focus:border-accent/60"
            />
            <button
              type="submit"
              class="flex shrink-0 items-center gap-1 rounded-full border border-line/70 px-2.5 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:opacity-40"
              :disabled="tagNameInput.trim() === ''"
            >
              <Plus class="size-3" />
              加入
            </button>
          </form>
          <!-- 其它房间用过的分组：点击快速加入 -->
          <div v-if="tagSuggestions.length > 0" class="mt-1.5 flex flex-wrap gap-1.5">
            <button
              v-for="name in tagSuggestions"
              :key="name"
              type="button"
              class="rounded-full border border-dashed border-line/70 px-2 py-0.5 font-hand text-[10px] text-ink-soft transition-colors hover:border-accent/50 hover:text-accent"
              @click="addRoomTag(name)"
            >
              + {{ name }}
            </button>
          </div>
        </section>

        <!-- 导出聊天记录（范围可选：全部 / 最近 N 天 / 指定日期） -->
        <section class="mt-2.5">
          <button
            type="button"
            class="flex w-full items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 transition-colors disabled:cursor-wait disabled:opacity-60"
            :class="exportOpen ? 'border-accent/50 bg-accent/10' : 'border-line/60 bg-paper/50 hover:bg-paper-dark/60'"
            :disabled="exporting"
            :aria-expanded="exportOpen"
            @click="exportOpen = !exportOpen"
          >
            <LoaderCircle v-if="exporting" class="size-4 animate-spin text-ink-soft" />
            <FileDown v-else class="size-4 text-ink-soft" />
            <span class="min-w-0 flex-1 text-left">
              <span class="block font-hand text-xs text-ink">导出聊天记录</span>
              <span class="block text-[10px] text-ink-soft">
                {{ exporting
                  ? `正在翻页拉取…已收集 ${exportProgress} 条事件`
                  : exportDone !== '' ? exportDone : '选范围导出为 Markdown 文件' }}
              </span>
            </span>
            <ChevronDown
              class="size-4 shrink-0 text-ink-soft transition-transform"
              :class="exportOpen ? 'rotate-180' : ''"
            />
          </button>

          <!-- 范围选择面板 -->
          <div v-if="exportOpen" class="mt-2 rounded-2xl border border-line/50 bg-paper/40 p-3">
            <!-- 模式切换 -->
            <div class="flex items-center gap-1">
              <button
                v-for="m in ([
                  { key: 'all', label: '全部' },
                  { key: 'recent', label: '最近 N 天' },
                  { key: 'range', label: '指定日期' },
                ] as const)"
                :key="m.key"
                type="button"
                class="rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                :class="exportMode === m.key
                  ? 'bg-accent text-white shadow-sticker'
                  : 'text-ink-soft hover:text-accent'"
                :aria-pressed="exportMode === m.key"
                @click="exportMode = m.key"
              >
                {{ m.label }}
              </button>
            </div>

            <!-- 最近 N 天 -->
            <div v-if="exportMode === 'recent'" class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <button
                v-for="p in EXPORT_PRESETS"
                :key="p.key"
                type="button"
                class="rounded-full border px-2.5 py-0.5 font-hand text-[11px] transition-colors"
                :class="exportPreset === p.key
                  ? 'border-accent/60 bg-accent/10 text-accent'
                  : 'border-line/60 text-ink-soft hover:border-accent/40 hover:text-accent'"
                @click="exportPreset = p.key; if (typeof p.key === 'number') exportDays = p.key"
              >
                {{ p.label }}
              </button>
              <label class="flex items-center gap-1 font-hand text-[11px] text-ink-soft">
                自定义
                <input
                  v-model.number="exportDays"
                  type="number"
                  min="1"
                  max="3650"
                  class="w-16 rounded-full border px-2 py-0.5 text-center text-[11px] outline-none"
                  :class="exportPreset === 'custom' ? 'border-accent/60 bg-accent/10 text-accent' : 'border-line/60 bg-paper/70 text-ink focus:border-accent/60'"
                  @input="exportPreset = 'custom'"
                />
                天
              </label>
            </div>

            <!-- 指定日期 -->
            <div v-else-if="exportMode === 'range'" class="mt-2.5 flex flex-wrap items-center gap-1.5">
              <label class="flex items-center gap-1 font-hand text-[11px] text-ink-soft">
                从
                <input
                  v-model="exportDateFrom"
                  type="date"
                  class="rounded-xl border border-line/60 bg-paper/70 px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                />
              </label>
              <label class="flex items-center gap-1 font-hand text-[11px] text-ink-soft">
                到
                <input
                  v-model="exportDateTo"
                  type="date"
                  :min="exportDateFrom || undefined"
                  class="rounded-xl border border-line/60 bg-paper/70 px-2 py-1 text-[11px] text-ink outline-none focus:border-accent/60"
                />
              </label>
              <p class="w-full text-[10px] text-ink-soft/80">
                起止同一天 = 只导那一天；只填起点则导出从那天至今
              </p>
            </div>
            <p v-else class="mt-2 text-[10px] text-ink-soft/80">
              从最新一路翻到房间创建（上限约 3 万条事件）
            </p>

            <!-- 导出格式 -->
            <div class="mt-2.5 flex items-center gap-1.5">
              <span class="font-hand text-[11px] text-ink-soft">格式</span>
              <button
                v-for="f in (['md', 'html'] as const)"
                :key="f"
                type="button"
                class="rounded-full border px-2.5 py-0.5 font-hand text-[11px] transition-colors"
                :class="exportFormat === f
                  ? 'border-accent/60 bg-accent/10 text-accent'
                  : 'border-line/60 text-ink-soft hover:border-accent/40 hover:text-accent'"
                @click="exportFormat = f"
              >
                {{ f === 'md' ? 'Markdown' : 'HTML' }}
              </button>
            </div>

            <!-- 同时下载媒体（打包 ZIP） -->
            <label class="mt-2.5 flex cursor-pointer items-center gap-1.5 font-hand text-[11px] text-ink-soft">
              <input
                v-model="exportMedia"
                type="checkbox"
                class="size-3 accent-accent"
              />
              同时下载媒体文件（打包为 ZIP 压缩包）
            </label>
            <p v-if="exportMedia" class="mt-1 text-[10px] text-ink-soft/80">
              图片/表情包在文档中直接展示（相对路径引用，解压后同目录打开即可显示）；
              视频/语音/文件以元素/链接内嵌；单个文件超 200MB 跳过
            </p>

            <!-- 开始导出 / 导出中变取消 -->
            <button
              v-if="!exporting"
              type="button"
              class="mt-3 flex w-full items-center justify-center gap-1.5 rounded-2xl bg-accent px-3 py-2 font-hand text-xs text-white shadow-sticker transition-colors hover:bg-accent/85 disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="exportRange === null"
              @click="exportChat()"
            >
              <FileDown class="size-3.5" />
              开始导出
            </button>
            <button
              v-else
              type="button"
              class="mt-3 flex w-full items-center justify-center gap-1.5 rounded-2xl border border-red-300/60 bg-red-400/10 px-3 py-2 font-hand text-xs text-red-400 transition-colors hover:bg-red-400/20"
              @click="exportCancel = true"
            >
              <LoaderCircle class="size-3.5 animate-spin" />
              {{ exportStage || `拉取中…${exportProgress} 条` }}（点此取消）
            </button>
            <p
              v-if="exportRange !== null"
              class="mt-1.5 text-center font-hand text-[10px] text-ink-soft"
            >
              导出范围：{{ exportRange.label }}{{ exportMode !== 'all' ? ` · 窗口 [${exportRange.startTs !== null ? formatDay(exportRange.startTs) : '最早'} ~ ${exportRange.endTs !== null ? formatDay(exportRange.endTs) : '现在'}]` : '' }}
            </p>
          </div>
        </section>

        <!-- 定时消息（MSC4140） -->
        <section v-if="matrix.scheduledMessagesEnabled.value" class="mt-5">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <Clock class="size-3.5" />
            定时消息（{{ scheduled.length }}）
          </h3>
          <p v-if="scheduledLoading" class="flex items-center gap-2 py-2 font-hand text-xs text-ink-soft">
            <LoaderCircle class="size-3.5 animate-spin" />
            正在查看定时消息…
          </p>
          <template v-else-if="scheduled.length > 0">
            <div
              v-for="s in scheduled"
              :key="s.delayId"
              class="mb-1.5 flex items-start gap-2 rounded-2xl border border-washi-blue/40 bg-paper/50 px-3 py-2"
            >
              <CalendarClock class="mt-0.5 size-3.5 shrink-0 text-accent" />
              <span class="min-w-0 flex-1">
                <span class="block truncate text-xs text-ink">
                  {{ readString(s.content['body']) ?? '（定时消息）' }}
                </span>
                <span class="block text-[10px] text-ink-soft">
                  {{ formatDay(scheduledDue(s)) }} {{ formatClock(scheduledDue(s)) }} 自动发出
                </span>
              </span>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:cursor-wait disabled:opacity-60"
                aria-label="取消定时"
                title="取消这条定时消息"
                :disabled="scheduledBusy !== null"
                @click="cancelScheduled(s.delayId)"
              >
                <LoaderCircle v-if="scheduledBusy === s.delayId" class="size-3.5 animate-spin" />
                <X v-else class="size-3.5" />
              </button>
            </div>
          </template>
          <p v-else class="py-2 text-center font-hand text-xs text-ink-soft">
            还没有定时消息，在输入框旁的时钟按钮里设置
          </p>
        </section>

        <!-- 分享房间（matrix.to 链接） -->
        <section class="mt-5">
          <h3 class="mb-2 font-hand text-xs text-ink-soft">分享房间</h3>
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3 py-1.5 text-left transition-colors hover:border-accent/60"
              :title="shareLink"
              @click="copyShareLink()"
            >
              <Check v-if="linkCopied" class="size-3.5 shrink-0 text-accent" />
              <MessageCircle v-else class="size-3.5 shrink-0 text-ink-soft" />
              <span class="truncate font-hand text-[11px] text-ink-soft">
                {{ linkCopied ? '复制好啦' : shareLink }}
              </span>
            </button>
            <button
              v-if="canNativeShare"
              type="button"
              class="flex shrink-0 items-center gap-1 rounded-full border border-accent/60 px-3 py-1.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white"
              aria-label="系统分享"
              @click="nativeShare()"
            >
              <Share2 class="size-3.5" />
              分享
            </button>
            <button
              type="button"
              class="flex shrink-0 items-center gap-1 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
              aria-label="显示房间二维码"
              title="显示房间二维码"
              @click="openShareQr()"
            >
              <QrCode class="size-3.5" />
              二维码
            </button>
          </div>
        </section>

        <!-- 邀请成员 -->
        <section v-if="canInvite" class="mt-5">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            邀请成员
            <button
              type="button"
              class="ml-auto flex items-center gap-1 rounded-full border border-line/70 px-2.5 py-0.5 font-hand text-[10px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
              :class="batchInviteOpen ? 'border-accent/60 text-accent' : ''"
              :aria-pressed="batchInviteOpen"
              @click="batchInviteOpen = !batchInviteOpen"
            >
              <UserPlus class="size-3" />
              批量邀请
            </button>
          </h3>
          <!-- 批量邀请：粘贴多行 userId / matrix.to 链接 -->
          <div v-if="batchInviteOpen" class="mb-2">
            <textarea
              v-model="batchInviteText"
              rows="4"
              class="w-full resize-y rounded-2xl border border-line/60 bg-paper/70 px-3 py-2 text-xs text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/60"
              placeholder="每行一个用户 ID（@名字:服务器），也支持粘贴 matrix.to 链接；已在房间里的自动跳过"
            ></textarea>
            <div class="mt-1.5 flex items-center gap-2">
              <button
                type="button"
                class="flex shrink-0 items-center gap-1.5 rounded-full bg-accent px-3 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-colors hover:bg-accent/85 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="batchInviting || batchInviteText.trim() === ''"
                @click="doBatchInvite()"
              >
                <LoaderCircle v-if="batchInviting" class="size-3 animate-spin" />
                <UserPlus v-else class="size-3" />
                {{ batchInviting ? '邀请中…' : '邀请全部' }}
              </button>
              <p
                v-if="batchResult"
                class="min-w-0 flex-1 truncate font-hand text-[11px]"
                :class="batchResult.fail > 0 ? 'text-red-400' : 'text-accent'"
              >
                成功 {{ batchResult.ok }} · 失败 {{ batchResult.fail }} · 已在房间 {{ batchResult.skipped }}
              </p>
            </div>
          </div>
          <div
            class="flex items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3 py-1.5 transition-colors focus-within:border-accent/60"
          >
            <Search class="size-3.5 shrink-0 text-ink-soft" />
            <input
              v-model="inviteTerm"
              type="search"
              placeholder="搜索用户…（可直接粘贴用户 ID 或 matrix.to 链接）"
              class="w-full bg-transparent text-xs text-ink outline-none placeholder:text-ink-soft/60"
            />
          </div>
          <!-- 直接输入的完整用户 ID：无需目录搜索即可邀请；已在房间的也给出反馈 -->
          <div
            v-if="directInvite"
            class="mt-1.5 flex items-center gap-2.5 rounded-2xl px-2 py-1.5 transition-colors hover:bg-paper-dark/70"
          >
            <UserAvatar
              :name="directInvite.userId"
              :seed="directInvite.userId"
              :size="30"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-hand text-xs text-ink">{{ directInvite.userId }}</span>
              <span class="block text-[10px] text-ink-soft">
                {{ directInvite.inRoom ? '已在房间中' : '按用户 ID 直接邀请' }}
              </span>
            </span>
            <button
              v-if="!directInvite.inRoom"
              type="button"
              class="shrink-0 rounded-full border border-accent/60 px-2.5 py-0.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
              :disabled="inviting !== null"
              @click="invite(directInvite.userId)"
            >
              <LoaderCircle v-if="inviting === directInvite.userId" class="inline size-3 animate-spin" />
              邀请
            </button>
            <span v-else class="shrink-0 rounded-full bg-paper-dark px-2.5 py-0.5 font-hand text-[11px] text-ink-soft">已在房间</span>
          </div>
          <div
            v-for="user in inviteResults"
            :key="user.user_id"
            class="mt-1.5 flex items-center gap-2.5 rounded-2xl px-2 py-1.5 transition-colors hover:bg-paper-dark/70"
          >
            <UserAvatar
              :name="user.display_name || user.user_id"
              :seed="user.user_id"
              :mxc="user.avatar_url"
              :size="30"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate font-hand text-xs text-ink">
                {{ user.display_name || user.user_id }}
              </span>
            </span>
            <button
              type="button"
              class="shrink-0 rounded-full border border-accent/60 px-2.5 py-0.5 font-hand text-[11px] text-accent transition-colors hover:bg-accent hover:text-white disabled:cursor-wait disabled:opacity-60"
              :disabled="inviting !== null"
              @click="invite(user.user_id)"
            >
              <LoaderCircle v-if="inviting === user.user_id" class="inline size-3 animate-spin" />
              邀请
            </button>
          </div>
        </section>

        <!-- 成员列表 -->
        <section class="mt-5">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <Users class="size-3.5" />
            成员（{{ members.length }}）
            <span
              v-if="onlineMemberCount > 0"
              class="flex items-center gap-1 rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-600 dark:text-emerald-400"
            >
              <span class="size-1.5 rounded-full bg-emerald-500"></span>
              {{ onlineMemberCount }} 在线
            </span>
          </h3>
          <div
            v-if="members.length > 12"
            class="mb-2 flex items-center gap-2 rounded-full border border-line/60 bg-paper/70 px-3 py-1.5"
          >
            <Search class="size-3.5 shrink-0 text-ink-soft" />
            <input
              v-model="memberKeyword"
              type="search"
              placeholder="找成员…"
              class="w-full bg-transparent text-xs text-ink outline-none placeholder:text-ink-soft/60"
            />
          </div>
          <div
            v-for="m in filteredMembers"
            :key="m.userId"
            class="group flex cursor-pointer items-center gap-2.5 rounded-2xl px-2 py-1.5 transition-colors hover:bg-paper-dark/60"
            @click="openMemberDetail(m)"
          >
            <UserAvatar
              :name="m.displayName"
              :seed="m.userId"
              :mxc="m.avatarMxc"
              :size="34"
              :show-presence="true"
            />
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-1 truncate font-hand text-xs text-ink">
                {{ m.displayName }}
                <Crown v-if="m.power >= 100" class="size-3 shrink-0 text-washi-yellow" aria-label="房主" />
                <ShieldCheck v-else-if="m.power >= 50" class="size-3 shrink-0 text-ink-soft" aria-label="管理员" />
                <span
                  v-if="m.invited"
                  class="shrink-0 rounded-full bg-washi-blue/30 px-1.5 text-[10px] text-ink-soft"
                >已邀请</span>
                <span
                  v-if="m.knocked"
                  class="shrink-0 rounded-full bg-accent/20 px-1.5 text-[10px] text-accent"
                >敲门中</span>
                <span
                  v-if="m.ignored"
                  class="shrink-0 rounded-full bg-ink-soft/15 px-1.5 text-[10px] text-ink-soft"
                >已忽略</span>
                <span v-if="m.isMe" class="shrink-0 text-[10px] text-accent">（我）</span>
              </span>
              <span class="block truncate text-[10px] text-ink-soft">{{ m.userId }}</span>
            </span>
            <!-- 敲门者操作：开门 / 拒绝 / 封禁 -->
            <span
              v-if="!m.isMe && m.knocked"
              class="flex shrink-0 items-center gap-0.5"
              @click.stop
            >
              <button
                v-if="canInvite"
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-emerald-400/10 hover:text-emerald-500 disabled:opacity-50"
                aria-label="开门让 TA 进入"
                title="开门让 TA 进入"
                :disabled="busyMember !== null"
                @click="acceptKnock(m.userId)"
              >
                <LoaderCircle v-if="busyMember === m.userId" class="size-3.5 animate-spin" />
                <Check v-else class="size-3.5" />
              </button>
              <button
                v-if="matrix.canKick(room, m.userId)"
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                aria-label="拒绝敲门"
                title="拒绝敲门"
                :disabled="busyMember !== null"
                @click="kickMember(m.userId)"
              >
                <X class="size-3.5" />
              </button>
              <button
                v-if="matrix.canBan(room, m.userId)"
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                aria-label="封禁"
                title="封禁"
                :disabled="busyMember !== null"
                @click="banMember(m.userId)"
              >
                <Ban class="size-3.5" />
              </button>
            </span>
            <!-- 成员操作 -->
            <span
              v-else-if="!m.isMe"
              class="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100"
              @click.stop
            >
              <button
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:opacity-50"
                aria-label="发私聊"
                title="发私聊"
                :disabled="busyMember !== null"
                @click="startDm(m.userId)"
              >
                <LoaderCircle v-if="busyMember === m.userId" class="size-3.5 animate-spin" />
                <MessageCircle v-else class="size-3.5" />
              </button>
              <button
                type="button"
                class="grid size-7 place-items-center rounded-full transition-colors disabled:opacity-50"
                :class="m.ignored
                  ? 'text-ink-soft hover:bg-emerald-400/10 hover:text-emerald-500'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-ink'"
                :aria-label="m.ignored ? '取消忽略' : '忽略该用户'"
                :title="m.ignored ? '取消忽略' : '忽略该用户（隐藏 TA 的消息）'"
                :disabled="ignoringUser !== null"
                @click="toggleIgnore(m.userId)"
              >
                <LoaderCircle v-if="ignoringUser === m.userId" class="size-3.5 animate-spin" />
                <UserCheck v-else-if="m.ignored" class="size-3.5" />
                <UserX v-else class="size-3.5" />
              </button>
              <button
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                aria-label="举报该用户"
                title="举报该用户"
                :disabled="busyMember !== null || reportUserId !== null"
                @click="startReportUser(m.userId)"
              >
                <Flag class="size-3.5" />
              </button>
              <button
                v-if="matrix.canKick(room, m.userId)"
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                aria-label="移出房间"
                title="移出房间"
                :disabled="busyMember !== null"
                @click="kickMember(m.userId)"
              >
                <UserMinus class="size-3.5" />
              </button>
              <button
                v-if="matrix.canBan(room, m.userId)"
                type="button"
                class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
                aria-label="封禁"
                title="封禁"
                :disabled="busyMember !== null"
                @click="banMember(m.userId)"
              >
                <Ban class="size-3.5" />
              </button>
            </span>
          </div>
          <p v-if="filteredMembers.length === 0" class="py-3 text-center font-hand text-xs text-ink-soft">
            没有找到这位成员
          </p>
          <!-- 举报用户确认（MSC4260） -->
          <p
            v-if="reportUserDone"
            class="flex items-center gap-1.5 rounded-2xl border border-emerald-400/50 bg-emerald-400/10 px-3 py-2 font-hand text-xs text-emerald-500"
          >
            <Check class="size-3.5 shrink-0" />
            举报已提交，谢谢你让这里更安全
          </p>
          <div
            v-if="reportUserId"
            class="flex flex-col gap-2 rounded-2xl border border-red-400/40 bg-red-400/5 p-3"
          >
            <p class="flex items-center gap-1.5 font-hand text-xs text-red-400">
              <Flag class="size-3.5 shrink-0" />
              向服务器管理员举报 <span class="break-all">{{ reportUserId }}</span>
            </p>
            <input
              v-model="reportUserReason"
              type="text"
              maxlength="2000"
              placeholder="举报理由（可留空）…"
              class="rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-red-400/60"
              @keydown.enter="doReportUser()"
            />
            <div class="flex gap-2">
              <button
                type="button"
                class="flex-1 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                @click="cancelReportUser()"
              >
                再想想
              </button>
              <button
                type="button"
                class="flex-1 rounded-full bg-red-400 px-3 py-1.5 font-hand text-[11px] text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="reportUserBusy"
                @click="doReportUser()"
              >
                <LoaderCircle v-if="reportUserBusy" class="inline size-3 animate-spin" />
                确认举报
              </button>
            </div>
          </div>
        </section>

          <!-- 封禁名单 -->
          <section v-if="bannedMembers.length > 0" class="mt-5">
            <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
              <Ban class="size-3.5" />
              封禁名单（{{ bannedMembers.length }}）
            </h3>
            <div
              v-for="m in bannedMembers"
              :key="m.userId"
              class="flex items-center gap-2.5 rounded-2xl border border-red-400/25 bg-red-400/5 px-2.5 py-1.5"
            >
              <UserAvatar :name="m.displayName" :seed="m.userId" :mxc="m.avatarMxc" :size="30" />
              <span class="min-w-0 flex-1">
                <span class="block truncate font-hand text-xs text-ink">{{ m.displayName }}</span>
                <span class="block truncate text-[10px] text-ink-soft">{{ m.userId }}</span>
              </span>
              <button
                v-if="matrix.canUnban(room)"
                type="button"
                class="shrink-0 rounded-full border border-line/60 px-2.5 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
                :disabled="unbanBusy !== null"
                @click="unbanMember(m.userId)"
              >
                <LoaderCircle v-if="unbanBusy === m.userId" class="inline size-3 animate-spin" />
                解除封禁
              </button>
            </div>
            <p class="mt-1.5 text-[10px] leading-relaxed text-ink-soft/70">
              解除封禁后 TA 不再被拦在门外，可重新邀请进房间
            </p>
          </section>

          <!-- 话题串列表 -->
        <section class="mt-5">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <MessagesSquare class="size-3.5" />
            话题串（{{ threads.length }}）
          </h3>
          <p v-if="threadsLoading" class="flex items-center gap-2 py-3 font-hand text-xs text-ink-soft">
            <LoaderCircle class="size-3.5 animate-spin" />
            正在整理话题串…
          </p>
          <template v-else-if="threads.length > 0">
            <button
              v-for="t in threads"
              :key="t.rootId"
              type="button"
              class="mb-1.5 flex w-full flex-col gap-0.5 rounded-2xl border border-line/50 bg-paper/50 px-3 py-2 text-left transition-colors hover:border-accent/50 hover:bg-paper"
              @click="emit('thread', t.rootId)"
            >
              <span class="truncate text-xs text-ink">{{ threadPreview(t.rootEvent) }}</span>
              <span class="flex items-center gap-1.5 text-[10px] text-ink-soft">
                <span>{{ t.replyCount }} 条回复</span>
                <span>·</span>
                <span>最近活跃 {{ relativeTime(t.latestTs) }}</span>
              </span>
            </button>
          </template>
          <p v-else class="py-3 text-center font-hand text-xs text-ink-soft">
            还没有话题串，在消息上「发起话题串」即可开始
          </p>
        </section>

        <!-- 别名与目录（管理员） -->
        <section v-if="canManageAliases" class="mt-5">
          <h3 class="mb-2 flex items-center gap-1.5 font-hand text-xs text-ink-soft">
            <AtSign class="size-3.5" />
            别名与目录
          </h3>
          <div class="flex flex-col gap-2.5 rounded-2xl border border-line/60 bg-paper/50 p-3">
            <p v-if="aliasesLoading" class="flex items-center justify-center gap-1.5 py-1 font-hand text-xs text-ink-soft">
              <LoaderCircle class="size-3.5 animate-spin" />
              正在读取别名…
            </p>
            <template v-else>
              <div v-for="alias in aliases" :key="alias" class="flex items-center gap-2">
                <p
                  class="min-w-0 flex-1 truncate text-[11px]"
                  :class="alias === room.canonicalAlias ? 'font-medium text-accent' : 'text-ink'"
                >
                  {{ alias }}{{ alias === room.canonicalAlias ? '（通用）' : '' }}
                </p>
                <button
                  v-if="alias !== room.canonicalAlias"
                  type="button"
                  class="shrink-0 rounded-full border border-line/70 px-2.5 py-0.5 font-hand text-[10px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-60"
                  :disabled="aliasBusy"
                  @click="makeCanonical(alias)"
                >
                  设为通用
                </button>
                <button
                  type="button"
                  class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:cursor-wait disabled:opacity-60"
                  aria-label="删除别名"
                  title="删除别名"
                  :disabled="aliasBusy"
                  @click="removeAlias(alias)"
                >
                  <X class="size-3.5" />
                </button>
              </div>
              <p v-if="aliases.length === 0" class="text-[11px] text-ink-soft/70">
                还没有别名，起一个好记的～
              </p>
              <div class="flex items-center gap-2">
                <input
                  v-model="aliasInput"
                  type="text"
                  placeholder="别名（如 tea-time）"
                  class="min-w-0 flex-1 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                  @keydown.enter="addAlias()"
                />
                <button
                  type="button"
                  class="shrink-0 rounded-full bg-accent px-3.5 py-1.5 font-hand text-[11px] text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:scale-100"
                  :disabled="aliasBusy || !aliasInput.trim()"
                  @click="addAlias()"
                >
                  <LoaderCircle v-if="aliasBusy" class="inline size-3 animate-spin" />
                  新建
                </button>
              </div>
              <p v-if="aliasError" class="text-[11px] text-red-400">{{ aliasError }}</p>
            </template>

            <!-- 公开目录可见性 -->
            <template v-if="canPublish">
              <hr class="border-line/40" />
              <button
                type="button"
                class="flex w-full items-center gap-2.5 rounded-xl px-1 py-1 text-left transition-colors hover:bg-paper-dark/60 disabled:cursor-wait disabled:opacity-60"
                :disabled="visibilityBusy || visibility === null"
                @click="toggleVisibility()"
              >
                <LoaderCircle v-if="visibilityBusy" class="size-4 shrink-0 animate-spin text-ink-soft" />
                <Globe v-else class="size-4 shrink-0" :class="visibility === 'public' ? 'text-accent' : 'text-ink-soft'" />
                <span class="min-w-0 flex-1">
                  <span class="block font-hand text-xs text-ink">公开到房间目录</span>
                  <span class="block text-[10px] text-ink-soft">
                    {{ visibility === 'public' ? '任何人都能在目录里翻到这个房间' : '只有拿到邀请或链接的人能找到' }}
                  </span>
                </span>
                <span
                  class="shrink-0 rounded-full px-2.5 py-0.5 font-hand text-[10px]"
                  :class="visibility === 'public'
                    ? 'bg-accent/15 text-accent'
                    : 'bg-ink-soft/10 text-ink-soft'"
                >
                  {{ visibility === 'public' ? '已公开' : '未公开' }}
                </span>
              </button>
            </template>
          </div>
        </section>

        <!-- 离开房间 / 举报房间 -->
        <section class="mt-6 flex flex-col gap-2.5 border-t border-line/60 pt-4">
          <button
            type="button"
            class="flex w-full items-center justify-center gap-2 rounded-2xl border border-red-400/40 bg-red-400/5 px-4 py-2.5 font-hand text-xs text-red-400 transition-colors hover:bg-red-400/15 disabled:cursor-wait disabled:opacity-60"
            :disabled="leaving"
            @click="leave()"
          >
            <LoaderCircle v-if="leaving" class="size-4 animate-spin" />
            <DoorOpen v-else class="size-4" />
            离开这个房间
          </button>

          <!-- 举报房间（成功后短暂显示反馈） -->
          <button
            v-if="reportDone"
            type="button"
            class="flex w-full items-center justify-center gap-2 rounded-2xl border border-emerald-400/50 bg-emerald-400/10 px-4 py-2.5 font-hand text-xs text-emerald-500"
            disabled
          >
            <Check class="size-4" />
            已举报，感谢你的反馈
          </button>
          <div v-else-if="reportArmed" class="flex flex-col gap-2 rounded-2xl border border-red-400/40 bg-red-400/5 p-3">
            <p class="flex items-center gap-1.5 font-hand text-xs text-red-400">
              <Flag class="size-3.5" />
              向服务器管理员举报这个房间
            </p>
            <input
              v-model="reportReason"
              type="text"
              maxlength="2000"
              placeholder="举报理由（可留空）…"
              class="rounded-xl border border-line/70 bg-paper-card px-3 py-1.5 text-xs text-ink outline-none focus:border-red-400/60"
              @keydown.enter="doReport()"
            />
            <div class="flex gap-2">
              <button
                type="button"
                class="flex-1 rounded-full border border-line/70 px-3 py-1.5 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark"
                @click="cancelReport()"
              >
                再想想
              </button>
              <button
                type="button"
                class="flex-1 rounded-full bg-red-400 px-3 py-1.5 font-hand text-[11px] text-white shadow-tape transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="reporting"
                @click="doReport()"
              >
                <LoaderCircle v-if="reporting" class="inline size-3 animate-spin" />
                确认举报
              </button>
            </div>
          </div>
          <button
            v-else
            type="button"
            class="flex w-full items-center justify-center gap-2 rounded-2xl px-4 py-2 font-hand text-[11px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
            @click="reportArmed = true"
          >
            <Flag class="size-3.5" />
            举报这个房间
          </button>
        </section>
      </div>

      <!-- 成员详情卡：覆盖抽屉内容（MSC4133 资料 + MSC2666 共同房间） -->
      <div
        v-if="memberDetail"
        class="absolute inset-0 z-10 flex flex-col bg-paper-card"
        role="dialog"
        aria-label="成员详情"
      >
        <header class="flex items-center gap-2 border-b border-line/60 px-3 py-3">
          <button
            type="button"
            class="grid size-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
            aria-label="返回"
            @click="closeMemberDetail()"
          >
            <ArrowLeft class="size-5" />
          </button>
          <h3 class="font-hand text-sm text-ink">成员详情</h3>
          <button
            type="button"
            class="ml-auto grid size-9 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
            aria-label="关闭"
            @click="closeMemberDetail()"
          >
            <X class="size-5" />
          </button>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
          <!-- 用户头部 -->
          <div class="flex flex-col items-center gap-2 text-center">
            <UserAvatar
              :name="detailName"
              :seed="memberDetail.userId"
              :mxc="detailAvatarMxc"
              :size="76"
              :show-presence="true"
            />
            <p class="font-hand text-base text-ink">{{ detailName }}</p>
            <p class="break-all text-[11px] text-ink-soft">{{ memberDetail.userId }}</p>
            <p class="text-[11px] text-ink-soft">
              {{ detailPresenceText }}<template v-if="memberDetail.power >= 100"> · 房主</template><template v-else-if="memberDetail.power >= 50"> · 管理员</template>
            </p>
          </div>

          <!-- 房间角色（power levels）：我的等级高于对方且有 state 权限时可改 -->
          <section v-if="detailEditableRoles.length > 0" class="mt-5">
            <h4 class="mb-2 font-hand text-xs text-ink-soft">房间角色</h4>
            <div class="flex flex-wrap justify-center gap-1.5">
              <button
                v-for="o in detailEditableRoles"
                :key="o.power"
                type="button"
                class="rounded-full border px-3.5 py-1.5 font-hand text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-40"
                :class="
                  detailPower === o.power
                    ? 'border-accent/70 bg-accent/15 text-ink shadow-tape'
                    : 'border-line/60 text-ink-soft hover:bg-paper-dark hover:text-ink'
                "
                :disabled="roleBusy"
                @click="setRoleDetail(o.power)"
              >
                <LoaderCircle v-if="roleBusy" class="mr-1 inline size-3 animate-spin" />
                {{ o.label }}
              </button>
            </div>
            <p class="mt-1.5 text-center text-[10px] leading-relaxed text-ink-soft/70">
              管理员可改房间名 / 邀请 / 踢人，房主拥有全部权限；
              角色写进房间 power levels，多端同步
            </p>
          </section>

          <!-- 加载中 -->
          <p
            v-if="detailLoading"
            class="mt-6 flex items-center justify-center gap-2 font-hand text-xs text-ink-soft"
          >
            <LoaderCircle class="size-4 animate-spin" />
            正在翻 TA 的手账…
          </p>

          <template v-else>
            <!-- 博客地址（blog.site.link）：专用链接行 -->
            <button
              v-if="detailBlogUrl"
              type="button"
              class="mt-5 flex w-full items-center gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3 py-2 text-left transition-colors hover:bg-paper-dark/60"
              :title="detailBlogUrl"
              @click="openDetailBlog()"
            >
              <Globe class="size-4 shrink-0 text-accent" />
              <span class="min-w-0 flex-1 truncate text-[11px] text-accent">{{ detailBlogUrl }}</span>
            </button>

            <!-- 自定义资料（MSC4133） -->
            <section v-if="detailFields.length > 0" class="mt-5">
              <h4 class="mb-2 font-hand text-xs text-ink-soft">资料</h4>
              <div class="flex flex-col gap-1.5">
                <p
                  v-for="f in detailFields"
                  :key="f.key"
                  class="rounded-2xl border border-line/60 bg-paper/50 px-3 py-2 text-[11px] text-ink"
                >
                  <span class="font-medium text-ink-soft">{{ f.key }}</span>
                  <span class="ml-1 break-all">{{ f.value }}</span>
                </p>
              </div>
            </section>

            <!-- 共同房间（MSC2666） -->
            <section class="mt-5">
              <h4 class="mb-2 font-hand text-xs text-ink-soft">
                共同的房间（{{ mutualCount }}）
              </h4>
              <p v-if="!mutualSupported" class="text-[11px] leading-relaxed text-ink-soft/70">
                这台服务器暂不支持查询共同房间
              </p>
              <template v-else>
                <div class="flex flex-col gap-1">
                  <button
                    v-for="r in mutualRooms"
                    :key="r.roomId"
                    type="button"
                    class="flex items-center gap-2 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-paper-dark/60"
                    @click="openMutualRoom(r.roomId)"
                  >
                    <MessagesSquare class="size-4 shrink-0 text-ink-soft" />
                    <span class="min-w-0 flex-1 truncate font-hand text-xs text-ink">
                      {{ r.name }}
                    </span>
                  </button>
                </div>
                <p v-if="mutualRooms.length === 0" class="text-[11px] leading-relaxed text-ink-soft/70">
                  只在这个房间遇到 TA
                </p>
              </template>
            </section>

            <!-- 快捷操作 -->
            <section v-if="!memberDetail.isMe" class="mt-5 flex flex-wrap justify-center gap-2">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-full bg-accent px-4 py-2 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-wait disabled:opacity-60"
                :disabled="busyMember !== null"
                @click="startDm(memberDetail.userId)"
              >
                <LoaderCircle v-if="busyMember === memberDetail.userId" class="size-3.5 animate-spin" />
                <MessageCircle v-else class="size-3.5" />
                发私聊
              </button>
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-full border border-line/70 px-4 py-2 font-hand text-xs text-ink-soft transition-colors hover:bg-paper-dark disabled:cursor-wait disabled:opacity-60"
                :disabled="ignoringUser !== null"
                @click="toggleIgnore(memberDetail.userId)"
              >
                <LoaderCircle v-if="ignoringUser === memberDetail.userId" class="size-3.5 animate-spin" />
                <UserCheck v-else-if="memberDetail.ignored" class="size-3.5" />
                <UserX v-else class="size-3.5" />
                {{ memberDetail.ignored ? '取消忽略' : '忽略' }}
              </button>
            </section>
          </template>
        </div>
      </div>

      <!-- 分享二维码弹层：白卡 + matrix.to 码，点遮罩关闭 -->
      <div
        v-if="qrOpen"
        class="absolute inset-0 z-20 flex items-center justify-center bg-black/40 p-6 backdrop-blur-[2px]"
        role="dialog"
        aria-label="房间二维码"
        @click="qrOpen = false"
      >
        <div
          class="relative flex flex-col items-center gap-3 rounded-3xl bg-white p-5 shadow-tape"
          @click.stop
        >
          <button
            type="button"
            class="absolute right-2 top-2 grid size-8 place-items-center rounded-full text-ink-soft/70 transition-colors hover:bg-paper-dark hover:text-ink"
            aria-label="关闭"
            @click="qrOpen = false"
          >
            <X class="size-4" />
          </button>
          <img
            v-if="qrDataUrl"
            :src="qrDataUrl"
            alt="房间二维码"
            class="size-56 rounded-xl"
          />
          <LoaderCircle v-else class="size-56 animate-spin text-ink-soft/40" />
          <div class="max-w-56 text-center">
            <p class="truncate font-hand text-sm text-ink">{{ matrix.roomDisplayName(room) }}</p>
            <p class="mt-1 text-[11px] leading-relaxed text-ink-soft">
              扫码加入房间（matrix.to 链接，需房间允许）
            </p>
          </div>
        </div>
      </div>
    </aside>

    <!-- 聊天统计（数据手账） -->
    <RoomStatsPanel v-if="showStats" :room="room" @close="showStats = false" />
  </div>
</template>
