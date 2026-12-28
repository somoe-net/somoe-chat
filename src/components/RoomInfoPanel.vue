<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Component } from 'vue'
import QRCode from 'qrcode'
import {
  AtSign,
  Ban,
  BarChart3,
  Boxes,
  Camera,
  Check,
  Clock,
  Copy,
  Crown,
  Download,
  FileText,
  Film,
  Flag,
  Globe,
  Hash,
  Images,
  Image as ImageIcon,
  Info,
  LoaderCircle,
  LogOut,
  MessagesSquare,
  Pencil,
  QrCode,
  Search,
  Share2,
  ShieldCheck,
  User,
  UserMinus,
  UserPlus,
  Users,
  X,
} from '@lucide/vue'
import type { ChatRoom, MatrixEvent, ScheduledMessageInfo } from '../lib/matrix/types'
import { isRecord, readNumber, readString } from '../lib/matrix/types'
import type { ThreadListItem } from '../lib/matrix/client'
import { matrix } from '../lib/matrix/client'
import {
  dateTag,
  endOfDayTs,
  parseDateInput,
  roomExport,
  runRoomExport,
  startOfDayTs,
} from '../lib/roomExport'
import { formatBytes, relativeTime } from '../utils/format'
import { useAppSettings } from '../composables/useAppSettings'
import UserAvatar from './UserAvatar.vue'
import RoomStatsPanel from './RoomStatsPanel.vue'

const props = defineProps<{
  room: ChatRoom
}>()

const { federatedStickersEnabled } = useAppSettings()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'view-media', ev: MatrixEvent): void
  (e: 'thread', rootId: string): void
  (e: 'open-room', roomId: string): void
}>()

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    if (memberDetailUserId.value) {
      memberDetailUserId.value = null
      return
    }
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void loadThreads()
  void loadScheduled()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  if (leaveArmTimer) clearTimeout(leaveArmTimer)
})

// ---------- 菜单分类 ----------

type PanelTab =
  | 'overview'
  | 'profile'
  | 'members'
  | 'space'
  | 'threads'
  | 'media'
  | 'scheduled'
  | 'features'
  | 'admin'
  | 'share'
  | 'stats'
  | 'export'
  | 'more'

interface TabDef {
  key: PanelTab
  label: string
  description: string
  icon: Component
}

const isSpace = computed(() => props.room.roomType === 'm.space')

const tabs = computed<TabDef[]>(() => {
  const list: TabDef[] = [
    { key: 'overview', label: '概况', description: '房间身份与基本信息', icon: Info },
    { key: 'profile', label: '资料', description: '房间名称、主题与头像', icon: Pencil },
    { key: 'members', label: '成员', description: '成员列表、邀请与管理', icon: Users },
  ]
  if (isSpace.value) {
    list.push({ key: 'space', label: '空间', description: '子房间目录', icon: Boxes })
  }
  list.push(
    { key: 'threads', label: '话题', description: '房间里的话题串', icon: MessagesSquare },
    { key: 'media', label: '媒体', description: '图片、视频与文件', icon: Images },
    { key: 'scheduled', label: '定时', description: '待发出的定时消息', icon: Clock },
    { key: 'features', label: '功能', description: '免打扰、表情包与我的备注', icon: Globe },
    { key: 'admin', label: '管理', description: '加入方式、别名与公开目录', icon: ShieldCheck },
    { key: 'share', label: '分享', description: '邀请链接与二维码', icon: Share2 },
    { key: 'stats', label: '统计', description: '消息量、活跃成员与时段分布', icon: BarChart3 },
    { key: 'export', label: '导出', description: '导出聊天记录到本地文件', icon: Download },
    { key: 'more', label: '更多', description: '权限、举报与离开房间', icon: Hash },
  )
  return list
})

const tab = ref<PanelTab>('overview')
const activeTab = computed(() => tabs.value.find((t) => t.key === tab.value) ?? tabs.value[0]!)

// ---------- 基础信息 ----------

const me = matrix.me.value
const roomName = computed(() => matrix.roomDisplayName(props.room))
const roomAvatar = computed(() => matrix.roomAvatarMxc(props.room))

const members = computed(() => {
  const all = Array.from(props.room.members.values()).filter((m) => m.membership === 'join')
  const mine = all.find((m) => m.userId === me)
  const rest = all
    .filter((m) => m.userId !== me)
    .sort((a, b) => matrix.powerLevelOf(props.room, b.userId) - matrix.powerLevelOf(props.room, a.userId))
  return [...(mine ? [mine] : []), ...rest].map((m) => ({
    userId: m.userId,
    displayName: m.displayName,
    avatarMxc: m.avatarMxc,
    power: matrix.powerLevelOf(props.room, m.userId),
    isMe: m.userId === me,
    online: matrix.presences.get(m.userId)?.presence === 'online',
    ignored: matrix.ignoredUsers.has(m.userId),
    owner: m.userId === props.room.creator || matrix.powerLevelOf(props.room, m.userId) >= 100,
    admin: m.userId !== props.room.creator && matrix.powerLevelOf(props.room, m.userId) >= 50,
  }))
})

const onlineCount = computed(() => members.value.filter((m) => m.online).length)

const memberKeyword = ref('')
const filteredMembers = computed(() => {
  const kw = memberKeyword.value.trim().toLowerCase()
  if (!kw) return members.value
  return members.value.filter(
    (m) => m.displayName.toLowerCase().includes(kw) || m.userId.toLowerCase().includes(kw),
  )
})

const creatorName = computed(() => {
  const creator = props.room.creator
  if (!creator) return '未知'
  return props.room.members.get(creator)?.displayName ?? creator
})

const JOIN_RULE_LABELS: Record<string, string> = {
  public: '任何人可加入',
  invite: '仅邀请',
  knock: '可敲门申请',
  restricted: '空间成员可加入',
  knock_restricted: '空间成员可敲门',
  private: '仅邀请',
}

const joinRuleLabel = computed(() => {
  const rule = props.room.joinRule ?? 'invite'
  return JOIN_RULE_LABELS[rule] ?? rule
})

const copiedId = ref(false)

async function copyRoomId(): Promise<void> {
  try {
    await navigator.clipboard.writeText(props.room.roomId)
    copiedId.value = true
    setTimeout(() => (copiedId.value = false), 2000)
  } catch {
    /* 剪贴板不可用：静默 */
  }
}

// ---------- 资料编辑（名称 / 主题 / 头像） ----------

const canEditProfile = computed(
  () => matrix.canSendState(props.room, 'm.room.name') || matrix.canSendState(props.room, 'm.room.topic'),
)
const canEditAvatar = computed(() => matrix.canSendState(props.room, 'm.room.avatar'))

const nameInput = ref(props.room.nameOverride ?? '')
const topicInput = ref(props.room.topic ?? '')

watch(
  () => [props.room.roomId, props.room.nameOverride, props.room.topic] as const,
  ([, name, topic]) => {
    nameInput.value = name ?? ''
    topicInput.value = topic ?? ''
  },
  { immediate: true },
)

const profileSaving = ref(false)
const profileSaved = ref(false)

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
    /* 失败静默 */
  } finally {
    profileSaving.value = false
  }
}

const avatarInput = ref<HTMLInputElement | null>(null)
const avatarUploading = ref(false)

async function onAvatarChosen(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  avatarUploading.value = true
  try {
    await matrix.setRoomAvatarFromFile(props.room.roomId, file)
  } catch {
    /* 失败静默 */
  } finally {
    avatarUploading.value = false
  }
}

// ---------- 成员管理：邀请 / 批量邀请 / 角色 / 踢出 / 封禁 / 解封 ----------

const canInvite = computed(() => matrix.canInvite(props.room))

const inviteId = ref('')
const inviteBusy = ref(false)
const inviteFeedback = ref('')

async function inviteMember(): Promise<void> {
  const target = inviteId.value.trim()
  if (!target || inviteBusy.value) return
  inviteBusy.value = true
  inviteFeedback.value = ''
  try {
    await matrix.inviteUser(props.room.roomId, target)
    inviteId.value = ''
    inviteFeedback.value = '邀请已发出'
    setTimeout(() => (inviteFeedback.value = ''), 3000)
  } catch {
    inviteFeedback.value = '邀请失败，请检查用户 ID'
  } finally {
    inviteBusy.value = false
  }
}

// 批量邀请（粘贴多行 userId / matrix.to 链接）
const batchOpen = ref(false)
const batchText = ref('')
const batchBusy = ref(false)
const batchResult = ref<{ ok: number; fail: number; skipped: number } | null>(null)

function parseInviteTargets(raw: string): string[] {
  const ids: string[] = []
  for (const line of raw.split(/\r?\n|,|;/)) {
    let s = line.trim()
    if (!s) continue
    const m = s.match(/matrix\.to\/#\/(@[^?\s]+)/)
    if (m) s = decodeURIComponent(m[1]!)
    if (!s.startsWith('@')) continue
    ids.push(s)
  }
  return [...new Set(ids)]
}

async function batchInvite(): Promise<void> {
  if (batchBusy.value) return
  const ids = parseInviteTargets(batchText.value)
  if (ids.length === 0) {
    batchResult.value = { ok: 0, fail: 0, skipped: 0 }
    return
  }
  batchBusy.value = true
  batchResult.value = null
  let ok = 0
  let fail = 0
  let skipped = 0
  for (const id of ids) {
    if (props.room.members.get(id)?.membership === 'join') {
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
  if (ok > 0) batchText.value = ''
  batchBusy.value = false
}

/** 悬停操作按钮：按我的权限过滤（设为房主 / 管理员 / 成员） */
const ROLE_ACTIONS = [
  { power: 100, label: '设为房主', icon: Crown },
  { power: 50, label: '设为管理员', icon: ShieldCheck },
  { power: 0, label: '设为成员', icon: User },
] as const

function roleActionsFor (m: { userId: string; isMe: boolean; power: number }): Array<{ power: number; label: string; icon: Component }> {
  if (m.isMe) return []
  return ROLE_ACTIONS.filter(
    (a) => a.power !== m.power && matrix.canEditPower(props.room, m.userId, a.power),
  ).map((a) => ({ power: a.power, label: a.label, icon: a.icon as Component }))
}

function canKickOf(m: { userId: string; isMe: boolean }): boolean {
  return !m.isMe && matrix.canKick(props.room, m.userId)
}

function canBanOf(m: { userId: string; isMe: boolean }): boolean {
  return !m.isMe && matrix.canBan(props.room, m.userId)
}

const busyMember = ref<string | null>(null)

async function changeRole(userId: string, power: number): Promise<void> {
  if (busyMember.value) return
  busyMember.value = userId
  try {
    await matrix.setMemberPower(props.room.roomId, userId, power)
  } catch {
    /* 失败静默 */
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
    /* 失败静默 */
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
    /* 失败静默 */
  } finally {
    busyMember.value = null
  }
}

/** 被封禁的成员（membership = ban；解封后自动移出列表） */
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
    /* 失败静默 */
  } finally {
    unbanBusy.value = null
  }
}

// 成员详情卡（点头像/名字打开）
const memberDetailUserId = ref<string | null>(null)
const memberDetail = computed(() => members.value.find((m) => m.userId === memberDetailUserId.value) ?? null)

const ignoreBusy = ref(false)

async function toggleIgnore(userId: string): Promise<void> {
  if (ignoreBusy.value) return
  ignoreBusy.value = true
  try {
    await matrix.toggleIgnoreUser(userId, !matrix.ignoredUsers.has(userId))
  } catch {
    /* 失败静默 */
  } finally {
    ignoreBusy.value = false
  }
}

const detailIdCopied = ref(false)

async function copyUserId(): Promise<void> {
  const id = memberDetailUserId.value
  if (!id) return
  try {
    await navigator.clipboard.writeText(id)
    detailIdCopied.value = true
    setTimeout(() => (detailIdCopied.value = false), 2000)
  } catch {
    /* 剪贴板不可用：静默 */
  }
}

// ---------- 空间：子房间 ----------

const spaceChildren = computed(() => {
  const list: Array<{ roomId: string; name: string; avatarMxc?: string }> = []
  for (const childId of props.room.spaceChildren.keys()) {
    const child = matrix.rooms.get(childId)
    list.push({
      roomId: childId,
      name: child ? matrix.roomDisplayName(child) : childId,
      avatarMxc: child ? (matrix.roomAvatarMxc(child) ?? undefined) : undefined,
    })
  }
  return list
})

// ---------- 话题串 ----------

const threads = ref<ThreadListItem[]>([])
const threadsLoading = ref(false)

async function loadThreads(): Promise<void> {
  threadsLoading.value = true
  try {
    threads.value = await matrix.listThreads(props.room.roomId)
  } catch {
    threads.value = []
  } finally {
    threadsLoading.value = false
  }
}

function threadSnippet(t: ThreadListItem): string {
  const body = readString(t.rootEvent.content['body']) ?? '（无文本）'
  return body.replace(/\s+/g, ' ').slice(0, 80)
}

// ---------- 媒体库 ----------

interface MediaEntry {
  ev: MatrixEvent
  kind: 'image' | 'video' | 'file'
  mxc: string
  thumbMxc: string
  filename: string
  size?: number
}

const mediaEntries = computed<MediaEntry[]>(() => {
  const out: MediaEntry[] = []
  for (const ev of props.room.timeline) {
    if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') continue
    if (props.room.redactedIds.has(ev.event_id)) continue
    const content = ev.content
    const msgtype = readString(content['msgtype']) ?? (ev.type === 'm.sticker' ? 'm.sticker' : '')
    const mxc = readString(content['url'])
    if (!mxc) continue
    const info = isRecord(content['info']) ? content['info'] : {}
    const thumb = readString(info['thumbnail_url']) ?? mxc
    const filename = readString(content['body']) ?? '媒体'
    const size = readNumber(info['size'])
    if (msgtype === 'm.image' || msgtype === 'm.sticker') {
      out.push({ ev, kind: 'image', mxc, thumbMxc: thumb, filename, size })
    } else if (msgtype === 'm.video') {
      out.push({ ev, kind: 'video', mxc, thumbMxc: thumb, filename, size })
    } else if (msgtype === 'm.file' || msgtype === 'm.audio') {
      out.push({ ev, kind: 'file', mxc, thumbMxc: '', filename, size })
    }
  }
  return out
})

const mediaTab = ref<'image' | 'video' | 'file'>('image')
const mediaShown = computed(() => mediaEntries.value.filter((e) => e.kind === mediaTab.value))
const mediaCounts = computed(() => ({
  image: mediaEntries.value.filter((e) => e.kind === 'image').length,
  video: mediaEntries.value.filter((e) => e.kind === 'video').length,
  file: mediaEntries.value.filter((e) => e.kind === 'file').length,
}))

const mediaThumbs = ref(new Map<string, string>())
/** 缩略图加载失败的事件（模板显示占位图标，避免一直转圈） */
const mediaFailed = ref(new Set<string>())

watch(
  mediaEntries,
  (list) => {
    for (const e of list) {
      if (mediaThumbs.value.has(e.ev.event_id) || mediaFailed.value.has(e.ev.event_id)) continue
      const key = e.thumbMxc || e.mxc
      void matrix
        .resolveImage(key, 480)
        .then((url) => {
          mediaThumbs.value = new Map(mediaThumbs.value).set(e.ev.event_id, url)
        })
        .catch(() => {
          mediaFailed.value = new Set(mediaFailed.value).add(e.ev.event_id)
        })
    }
  },
  { immediate: true },
)

function openMedia(entry: MediaEntry): void {
  if (entry.kind === 'file') return
  emit('view-media', entry.ev)
}

// ---------- 定时消息 ----------

const scheduled = ref<ScheduledMessageInfo[]>([])
const scheduledLoading = ref(false)
const scheduledBusy = ref<string | null>(null)

async function loadScheduled(): Promise<void> {
  if (!matrix.scheduledMessagesEnabled.value) return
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

function scheduledDue(s: ScheduledMessageInfo): number {
  return s.runningSince + s.delay
}

async function cancelScheduled(delayId: string): Promise<void> {
  if (scheduledBusy.value) return
  scheduledBusy.value = delayId
  try {
    await matrix.cancelScheduledMessage(delayId)
    scheduled.value = scheduled.value.filter((s) => s.delayId !== delayId)
  } catch {
    /* 失败静默 */
  } finally {
    scheduledBusy.value = null
  }
}

// ---------- 功能：免打扰 / 低优先级 ----------

const packs = computed(() => matrix.roomImagePacks(props.room.roomId))

const muted = computed(() => matrix.mutedRooms.has(props.room.roomId))
const muteBusy = ref(false)

async function toggleMute(): Promise<void> {
  if (muteBusy.value) return
  muteBusy.value = true
  try {
    await matrix.toggleMuteRoom(props.room.roomId, !muted.value)
  } catch {
    /* 失败静默 */
  } finally {
    muteBusy.value = false
  }
}

async function muteFor(ms: number): Promise<void> {
  if (muteBusy.value) return
  muteBusy.value = true
  try {
    await matrix.toggleMuteRoom(props.room.roomId, true, Date.now() + ms)
  } catch {
    /* 失败静默 */
  } finally {
    muteBusy.value = false
  }
}

function nextNineAm(): number {
  const d = new Date()
  d.setHours(9, 0, 0, 0)
  if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1)
  return d.getTime()
}

const muteUntil = computed(() => matrix.roomMuteUntil.get(props.room.roomId) ?? null)
const muteUntilLabel = computed(() => {
  const ts = muteUntil.value
  if (ts === null) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

const lowBusy = ref(false)

async function toggleLow(): Promise<void> {
  if (lowBusy.value) return
  lowBusy.value = true
  try {
    await matrix.toggleLowPriority(props.room.roomId)
  } catch {
    /* 失败静默 */
  } finally {
    lowBusy.value = false
  }
}

// ---------- 功能：我的备注 ----------

const noteInput = ref(props.room.noteText ?? '')

watch(
  () => [props.room.roomId, props.room.noteText] as const,
  ([, note]) => {
    noteInput.value = note ?? ''
  },
  { immediate: true },
)

const noteSaving = ref(false)
const noteSaved = ref(false)

async function saveNote(): Promise<void> {
  if (noteSaving.value) return
  noteSaving.value = true
  noteSaved.value = false
  try {
    await matrix.saveRoomNote(props.room.roomId, noteInput.value)
    noteSaved.value = true
    setTimeout(() => (noteSaved.value = false), 2000)
  } catch {
    /* 失败静默 */
  } finally {
    noteSaving.value = false
  }
}

// ---------- 管理：加入方式 / 别名 / 公开目录 ----------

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
    /* 失败静默 */
  } finally {
    joinRuleBusy.value = false
  }
}

const canManageAliases = computed(() => matrix.canSendState(props.room, 'm.room.canonical_alias'))
const canPublish = computed(() => matrix.canSendState(props.room, 'm.room.history_visibility'))

const aliases = ref<string[]>([])
const aliasesLoading = ref(false)
const aliasInput = ref('')
const aliasError = ref('')
const aliasBusy = ref(false)
const visibility = ref<'public' | 'private' | null>(null)
const visibilityBusy = ref(false)

const serverName = computed(() => {
  try {
    return new URL(matrix.session.value?.homeserver ?? '').host
  } catch {
    return ''
  }
})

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
    /* 失败静默 */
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
    /* 失败静默 */
  } finally {
    aliasBusy.value = false
  }
}

async function toggleVisibility(): Promise<void> {
  if (visibilityBusy.value || visibility.value === null) return
  visibilityBusy.value = true
  try {
    const next = visibility.value === 'public' ? 'private' : 'public'
    await matrix.setRoomVisibility(props.room.roomId, next)
    visibility.value = next
  } catch {
    /* 失败静默 */
  } finally {
    visibilityBusy.value = false
  }
}

// ---------- 分享 ----------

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
    /* 剪贴板不可用：静默 */
  }
}

const qrOpen = ref(false)
const qrDataUrl = ref('')

async function toggleQr(): Promise<void> {
  if (qrOpen.value) {
    qrOpen.value = false
    return
  }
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
    /* 编码失败：保持占位 */
  }
}

const canNativeShare = typeof navigator.share === 'function'

async function nativeShare(): Promise<void> {
  try {
    await navigator.share({ title: roomName.value, url: shareLink.value })
  } catch {
    /* 用户取消或分享失败：静默 */
  }
}

// ---------- 导出（完整移植抽屉：全部 / 昨天 / 最近 N 天 / 指定日期） ----------

type ExportMode = 'all' | 'recent' | 'range'
type ExportPreset = 'yesterday' | number

const exportMode = ref<ExportMode>('all')
const exportPreset = ref<ExportPreset>(7)
const exportDateFrom = ref('')
const exportDateTo = ref('')

const EXPORT_PRESETS: ReadonlyArray<{ key: ExportPreset; label: string }> = [
  { key: 'yesterday', label: '昨天' },
  { key: 3, label: '3 天' },
  { key: 7, label: '7 天' },
  { key: 30, label: '30 天' },
  { key: 90, label: '90 天' },
]

const exporting = roomExport.active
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
    if (exportPreset.value === 'yesterday') {
      const now = new Date()
      const yst = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
      return { startTs: startOfDayTs(yst), endTs: endOfDayTs(yst), label: '昨天' }
    }
    const days = Math.min(3650, Math.floor(exportPreset.value) || 7)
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

async function exportChat(): Promise<void> {
  if (exporting.value) {
    exportCancel.value = true
    return
  }
  const range = exportRange.value
  if (range === null) return
  await runRoomExport(props.room.roomId, range)
}

// ---------- 更多：权限摘要 / 举报 / 离开房间 ----------

const myPower = computed(() => matrix.powerLevelOf(props.room, me))

const canManage = computed(() => ({
  profile: canEditProfile.value,
  avatar: canEditAvatar.value,
  invite: canInvite.value,
  joinRule: canEditJoinRule.value,
}))

const permissionList = computed(() => {
  const c = canManage.value
  return [
    { label: '资料编辑', ok: c.profile },
    { label: '头像管理', ok: c.avatar },
    { label: '邀请成员', ok: c.invite },
    { label: '加入方式', ok: c.joinRule },
  ]
})

const reportArmed = ref(false)
const reportReason = ref('')
const reportBusy = ref(false)
const reportDone = ref(false)

async function reportRoom(): Promise<void> {
  if (reportBusy.value || reportDone.value) return
  if (!reportArmed.value) {
    reportArmed.value = true
    return
  }
  reportBusy.value = true
  try {
    await matrix.reportRoom(props.room.roomId, reportReason.value.trim() || '不合适的房间')
    reportDone.value = true
    reportArmed.value = false
  } catch {
    /* 失败静默 */
  } finally {
    reportBusy.value = false
  }
}

const leaveArmed = ref(false)
const leaving = ref(false)
const leaveError = ref('')
let leaveArmTimer: ReturnType<typeof setTimeout> | null = null

async function leaveRoom(): Promise<void> {
  if (leaving.value) return
  if (!leaveArmed.value) {
    leaveArmed.value = true
    leaveError.value = ''
    if (leaveArmTimer) clearTimeout(leaveArmTimer)
    leaveArmTimer = setTimeout(() => (leaveArmed.value = false), 4000)
    return
  }
  if (leaveArmTimer) clearTimeout(leaveArmTimer)
  leaveArmed.value = false
  leaving.value = true
  try {
    await matrix.leaveRoom(props.room.roomId)
    emit('close')
  } catch (err) {
    leaveError.value = err instanceof Error ? err.message : '离开失败，请重试'
  } finally {
    leaving.value = false
  }
}

// 进入相关菜单时懒加载
watch(
  () => tab.value,
  (t) => {
    if (t === 'threads') void loadThreads()
    if (t === 'scheduled') void loadScheduled()
    if (t === 'admin') {
      void loadAliases()
      void loadVisibility()
    }
  },
)
</script>

<template>
  <div
    class="fixed inset-0 z-40 grid place-items-center bg-black/40 p-3 backdrop-blur-[3px] sm:p-4"
    role="dialog"
    aria-label="房间信息"
    @click.self="emit('close')"
  >
    <div
      class="rise-in flex h-[min(680px,calc(100vh-1.5rem))] w-full max-w-[920px] flex-col overflow-hidden rounded-[1.5rem] border border-line/70 bg-paper-card shadow-page"
    >
      <!-- 头部 -->
      <header class="flex shrink-0 items-center gap-2.5 border-b border-line/60 px-4 py-3 sm:px-5 sm:py-3.5">
        <div
          class="grid size-8 shrink-0 place-items-center rounded-xl bg-accent/15 font-hand text-sm font-semibold text-accent"
          aria-hidden="true"
        >
          房
        </div>
        <div class="min-w-0">
          <h2 class="font-hand text-base leading-tight text-ink">房间信息</h2>
          <p class="truncate text-[11px] text-ink-soft">资料、成员、内容与管理</p>
        </div>
        <button
          type="button"
          class="ml-auto grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
          aria-label="关闭房间信息"
          title="关闭"
          @click="emit('close')"
        >
          <X class="size-4.5" />
        </button>
      </header>

      <!-- 主体：左菜单 + 右内容 -->
      <div class="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav
          class="scrollbar-none flex shrink-0 gap-1 overflow-x-auto border-b border-line/60 bg-paper/40 p-2 sm:w-[168px] sm:flex-col sm:overflow-y-auto sm:border-b-0 sm:border-r"
          aria-label="房间信息分区"
        >
          <button
            v-for="t in tabs"
            :key="t.key"
            type="button"
            class="flex shrink-0 items-center gap-2.5 rounded-xl px-3 py-2.5 text-left font-hand text-[13px] transition-colors"
            :class="
              tab === t.key
                ? 'bg-accent/10 font-semibold text-accent'
                : 'text-ink-soft hover:bg-paper-dark hover:text-ink'
            "
            :aria-pressed="tab === t.key"
            @click="tab = t.key"
          >
            <component :is="t.icon" class="size-4 shrink-0" />
            {{ t.label }}
          </button>
        </nav>

        <div class="flex min-h-0 min-w-0 flex-1 flex-col">
          <div class="shrink-0 px-5 pb-2 pt-4 sm:px-6">
            <h3 class="font-hand text-sm font-semibold text-ink">{{ activeTab.label }}</h3>
            <p class="mt-0.5 text-xs text-ink-soft">{{ activeTab.description }}</p>
          </div>

          <!-- 统计：整块内嵌（数据手账，可滚动） -->
          <div v-if="tab === 'stats'" class="min-h-0 flex-1 overflow-hidden">
            <RoomStatsPanel :room="room" inline />
          </div>

          <div v-else class="min-h-0 flex-1 overflow-y-auto px-5 pb-5 sm:px-6">
            <!-- 概况 -->
            <section v-if="tab === 'overview'" class="flex flex-col gap-2">
              <div class="flex items-center gap-3 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
                <UserAvatar
                  :name="roomName"
                  :seed="room.directPeerId ?? room.roomId"
                  :mxc="roomAvatar"
                  :size="54"
                />
                <div class="min-w-0 flex-1">
                  <p class="flex items-center gap-1.5 truncate font-hand text-sm text-ink">
                    {{ roomName }}
                    <ShieldCheck v-if="room.encrypted" class="size-3.5 shrink-0 text-ink-soft" aria-label="加密房间" />
                  </p>
                  <p class="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-ink-soft">
                    <span class="flex items-center gap-1">
                      <Users class="size-3" />
                      {{ room.joinedCount || members.length }} 位成员
                    </span>
                    <span class="flex items-center gap-1">
                      <span class="size-1.5 rounded-full bg-emerald-500"></span>
                      {{ onlineCount }} 在线
                    </span>
                  </p>
                  <p v-if="room.canonicalAlias" class="mt-0.5 flex items-center gap-1 truncate text-[11px] text-ink-soft">
                    <AtSign class="size-3 shrink-0" />
                    {{ room.canonicalAlias.replace(/^#/, '') }}
                  </p>
                </div>
              </div>

              <div class="flex flex-col gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <div class="flex items-center justify-between gap-3">
                  <span class="shrink-0 text-xs text-ink-soft">房间 ID</span>
                  <button
                    type="button"
                    class="flex min-w-0 items-center gap-1 font-mono text-xs text-ink transition-colors hover:text-accent"
                    :title="room.roomId"
                    @click="copyRoomId()"
                  >
                    <span class="truncate">{{ room.roomId }}</span>
                    <Check v-if="copiedId" class="size-3 shrink-0 text-emerald-600" />
                    <Copy v-else class="size-3 shrink-0" />
                  </button>
                </div>
                <hr class="border-line/40" />
                <div class="flex items-center justify-between gap-3">
                  <span class="shrink-0 text-xs text-ink-soft">加入方式</span>
                  <span class="text-xs text-ink">{{ joinRuleLabel }}</span>
                </div>
                <hr class="border-line/40" />
                <div class="flex items-center justify-between gap-3">
                  <span class="shrink-0 text-xs text-ink-soft">消息加密</span>
                  <span class="flex items-center gap-1 text-xs" :class="room.encrypted ? 'text-emerald-600' : 'text-ink'">
                    <ShieldCheck v-if="room.encrypted" class="size-3" />
                    {{ room.encrypted ? '端到端加密' : '未加密' }}
                  </span>
                </div>
                <hr class="border-line/40" />
                <div class="flex items-center justify-between gap-3">
                  <span class="shrink-0 text-xs text-ink-soft">创建者</span>
                  <span class="truncate text-xs text-ink">{{ creatorName }}</span>
                </div>
                <template v-if="room.roomVersion">
                  <hr class="border-line/40" />
                  <div class="flex items-center justify-between gap-3">
                    <span class="shrink-0 text-xs text-ink-soft">房间版本</span>
                    <span class="text-xs text-ink">{{ room.roomVersion }}</span>
                  </div>
                </template>
                <hr class="border-line/40" />
                <div class="flex flex-col gap-1">
                  <span class="text-xs text-ink-soft">主题</span>
                  <span class="whitespace-pre-wrap break-words text-sm leading-relaxed text-ink">
                    {{ room.topic || '还没有设置主题' }}
                  </span>
                </div>
              </div>

            </section>

            <!-- 资料 -->
            <section v-else-if="tab === 'profile'" class="flex flex-col gap-2">
              <div class="flex items-center gap-3 rounded-2xl border border-line/60 bg-paper/50 p-3.5">
                <div class="relative">
                  <UserAvatar
                    :name="roomName"
                    :seed="room.directPeerId ?? room.roomId"
                    :mxc="roomAvatar"
                    :size="54"
                  />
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
                    class="absolute -bottom-1 -right-1 grid size-5 place-items-center rounded-full border-2 border-paper-card bg-accent text-white transition-transform hover:scale-110 disabled:cursor-wait disabled:opacity-60"
                    :disabled="avatarUploading"
                    title="更换房间头像"
                    aria-label="更换房间头像"
                    @click="avatarInput?.click()"
                  >
                    <LoaderCircle v-if="avatarUploading" class="size-3 animate-spin" />
                    <Camera v-else class="size-3" />
                  </button>
                </div>
                <div class="min-w-0 flex-1">
                  <p class="truncate font-hand text-sm text-ink">{{ roomName }}</p>
                  <p class="mt-0.5 text-xs text-ink-soft">
                    {{ canEditAvatar ? '点头像右下角可更换房间头像' : '没有更换房间头像的权限' }}
                  </p>
                </div>
              </div>

              <div v-if="canEditProfile" class="flex flex-col gap-2 rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">编辑房间资料</p>
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-ink-soft">房间名称</span>
                  <input
                    v-model="nameInput"
                    type="text"
                    class="rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                    placeholder="房间名称"
                  />
                </label>
                <label class="flex flex-col gap-1">
                  <span class="text-xs text-ink-soft">房间主题</span>
                  <textarea
                    v-model="topicInput"
                    rows="3"
                    class="resize-none rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                    placeholder="这个房间在聊什么"
                  ></textarea>
                </label>
                <button
                  type="button"
                  class="inline-flex w-fit items-center gap-1.5 rounded-full bg-accent px-3.5 py-1.5 font-hand text-xs text-white transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-60"
                  :disabled="profileSaving"
                  @click="saveProfile()"
                >
                  <LoaderCircle v-if="profileSaving" class="size-3 animate-spin" />
                  <Check v-else-if="profileSaved" class="size-3" />
                  {{ profileSaved ? '已保存' : '保存修改' }}
                </button>
              </div>
              <p v-else class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3 text-xs text-ink-soft">
                没有编辑房间资料的权限（需要管理员）
              </p>
            </section>

            <!-- 成员 -->
            <section v-else-if="tab === 'members'" class="flex flex-col gap-2">
              <div v-if="canInvite" class="flex items-center gap-2 rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5">
                <UserPlus class="size-4 shrink-0 text-ink-soft" />
                <input
                  v-model="inviteId"
                  type="text"
                  class="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
                  placeholder="输入用户 ID 邀请，如 @alice:chat.gbk.ink"
                  aria-label="邀请用户 ID"
                  @keydown.enter="inviteMember()"
                />
                <button
                  type="button"
                  class="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent px-2.5 py-1 font-hand text-xs text-white transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-50"
                  :disabled="inviteBusy || inviteId.trim() === ''"
                  @click="inviteMember()"
                >
                  <LoaderCircle v-if="inviteBusy" class="size-3 animate-spin" />
                  邀请
                </button>
              </div>
              <p v-if="inviteFeedback" class="px-1 font-hand text-xs" :class="inviteFeedback.startsWith('邀请已') ? 'text-emerald-600' : 'text-red-400'">
                {{ inviteFeedback }}
              </p>

              <!-- 批量邀请 -->
              <div v-if="canInvite" class="rounded-xl border border-line/60 bg-paper/50 px-2.5 py-2">
                <button
                  type="button"
                  class="flex w-full items-center justify-between gap-2 text-left"
                  :aria-expanded="batchOpen"
                  @click="batchOpen = !batchOpen"
                >
                  <span class="font-hand text-xs text-ink">批量邀请</span>
                  <span class="text-[11px] text-ink-soft">{{ batchOpen ? '收起' : '粘贴多行用户 ID / 链接' }}</span>
                </button>
                <div v-if="batchOpen" class="mt-1.5 flex flex-col gap-1.5">
                  <textarea
                    v-model="batchText"
                    rows="3"
                    class="resize-none rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                    placeholder="每行一个 @user:server 或 matrix.to 链接"
                  ></textarea>
                  <div class="flex items-center gap-2">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1 rounded-full bg-accent px-3 py-1 font-hand text-xs text-white disabled:cursor-wait disabled:opacity-50"
                      :disabled="batchBusy || !batchText.trim()"
                      @click="batchInvite()"
                    >
                      <LoaderCircle v-if="batchBusy" class="size-3 animate-spin" />
                      <UserPlus v-else class="size-3" />
                      邀请全部
                    </button>
                    <span v-if="batchResult" class="text-[11px] text-ink-soft">
                      成功 {{ batchResult.ok }} · 失败 {{ batchResult.fail }} · 跳过 {{ batchResult.skipped }}
                    </span>
                  </div>
                </div>
              </div>

              <label class="flex items-center gap-2 rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5">
                <Search class="size-4 shrink-0 text-ink-soft" />
                <input
                  v-model="memberKeyword"
                  type="text"
                  class="min-w-0 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-ink-soft/60"
                  placeholder="搜索昵称或用户 ID"
                  aria-label="搜索成员"
                />
                <span class="shrink-0 text-xs text-ink-soft">{{ filteredMembers.length }}</span>
              </label>

              <ul class="flex flex-col gap-1">
                <li
                  v-for="m in filteredMembers"
                  :key="m.userId"
                  class="group flex items-center gap-2.5 rounded-xl border border-line/60 bg-paper/50 px-2.5 py-2"
                >
                  <button
                    type="button"
                    class="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                    @click="memberDetailUserId = m.userId"
                  >
                    <UserAvatar :name="m.displayName" :seed="m.userId" :mxc="m.avatarMxc" :size="32" />
                    <div class="min-w-0 flex-1">
                      <p class="flex items-center gap-1.5 truncate text-sm text-ink">
                        {{ m.displayName }}
                        <span v-if="m.isMe" class="shrink-0 rounded-full bg-accent/15 px-1.5 py-0.5 font-hand text-[10px] text-accent">我</span>
                        <Crown v-if="m.owner" class="size-3 shrink-0 text-washi-yellow" aria-label="房主" />
                        <span v-else-if="m.admin" class="shrink-0 rounded-full bg-washi-blue/40 px-1.5 py-0.5 font-hand text-[10px] text-ink">管理员</span>
                        <span v-if="m.ignored" class="shrink-0 rounded-full bg-ink-soft/10 px-1.5 py-0.5 font-hand text-[10px] text-ink-soft">已忽略</span>
                      </p>
                      <p class="truncate text-[11px] text-ink-soft">{{ m.userId }}</p>
                    </div>
                    <span
                      class="size-1.5 shrink-0 rounded-full transition-opacity group-hover:opacity-0"
                      :class="m.online ? 'bg-emerald-500' : 'bg-ink-soft/30'"
                      :title="m.online ? '在线' : '离线'"
                    ></span>
                  </button>
                  <!-- 悬停浮现管理操作 -->
                  <div
                    class="flex shrink-0 items-center gap-1 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100"
                  >
                    <LoaderCircle v-if="busyMember === m.userId" class="size-4 animate-spin text-ink-soft" />
                    <template v-else-if="!m.isMe">
                      <button
                        v-for="action in roleActionsFor(m)"
                        :key="action.power"
                        type="button"
                        class="grid size-6 place-items-center rounded-full border border-line/60 bg-paper-card text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                        :title="action.label"
                        :aria-label="action.label"
                        :disabled="busyMember !== null"
                        @click.stop="changeRole(m.userId, action.power)"
                      >
                        <component :is="action.icon" class="size-3" />
                      </button>
                      <button
                        v-if="canKickOf(m)"
                        type="button"
                        class="grid size-6 place-items-center rounded-full border border-line/60 bg-paper-card text-ink-soft transition-colors hover:border-red-300 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                        title="踢出"
                        aria-label="踢出"
                        :disabled="busyMember !== null"
                        @click.stop="kickMember(m.userId)"
                      >
                        <UserMinus class="size-3" />
                      </button>
                      <button
                        v-if="canBanOf(m)"
                        type="button"
                        class="grid size-6 place-items-center rounded-full border border-line/60 bg-paper-card text-ink-soft transition-colors hover:border-red-300 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                        title="封禁"
                        aria-label="封禁"
                        :disabled="busyMember !== null"
                        @click.stop="banMember(m.userId)"
                      >
                        <Ban class="size-3" />
                      </button>
                    </template>
                  </div>
                </li>
              </ul>
              <p v-if="filteredMembers.length === 0" class="py-4 text-center font-hand text-sm text-ink-soft">
                没有匹配的成员
              </p>

              <div v-if="bannedMembers.length > 0" class="rounded-2xl border border-red-400/30 bg-red-400/5 px-3.5 py-3">
                <p class="text-sm text-ink">封禁名单（{{ bannedMembers.length }}）</p>
                <ul class="mt-1.5 flex flex-col gap-1">
                  <li
                    v-for="bm in bannedMembers"
                    :key="bm.userId"
                    class="flex items-center gap-2 rounded-lg bg-paper-card px-2.5 py-1.5"
                  >
                    <span class="min-w-0 flex-1 truncate text-[11px] text-ink-soft">{{ bm.userId }}</span>
                    <button
                      type="button"
                      class="shrink-0 rounded-full border border-line/60 px-2 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-emerald-500/60 hover:text-emerald-600 disabled:cursor-wait disabled:opacity-50"
                      :disabled="unbanBusy === bm.userId"
                      @click="unbanMember(bm.userId)"
                    >
                      解封
                    </button>
                  </li>
                </ul>
              </div>
            </section>

            <!-- 空间 -->
            <section v-else-if="tab === 'space'" class="flex flex-col gap-2">
              <ul v-if="spaceChildren.length > 0" class="flex flex-col gap-1">
                <li v-for="child in spaceChildren" :key="child.roomId">
                  <button
                    type="button"
                    class="flex w-full items-center gap-2.5 rounded-xl border border-line/60 bg-paper/50 px-2.5 py-2 text-left transition-colors hover:border-accent/50"
                    @click="emit('open-room', child.roomId)"
                  >
                    <UserAvatar :name="child.name" :seed="child.roomId" :mxc="child.avatarMxc" :size="30" />
                    <span class="min-w-0 flex-1 truncate text-sm text-ink">{{ child.name }}</span>
                  </button>
                </li>
              </ul>
              <p v-else class="py-4 text-center font-hand text-sm text-ink-soft">这个空间还没有子房间</p>
            </section>

            <!-- 话题 -->
            <section v-else-if="tab === 'threads'" class="flex flex-col gap-2">
              <div class="flex items-center justify-between gap-3">
                <p class="text-sm text-ink">话题串（{{ threads.length }}）</p>
                <button
                  type="button"
                  class="rounded-full border border-line/60 px-2.5 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                  :disabled="threadsLoading"
                  @click="loadThreads()"
                >
                  刷新
                </button>
              </div>
              <p v-if="threadsLoading" class="flex items-center gap-2 py-3 font-hand text-xs text-ink-soft">
                <LoaderCircle class="size-3.5 animate-spin" />
                正在读取话题…
              </p>
              <ul v-else-if="threads.length > 0" class="flex flex-col gap-1">
                <li v-for="t in threads" :key="t.rootId">
                  <button
                    type="button"
                    class="w-full rounded-xl border border-line/50 bg-paper-card px-3 py-2 text-left transition-colors hover:border-accent/50"
                    @click="emit('thread', t.rootId)"
                  >
                    <p class="truncate text-sm text-ink">{{ threadSnippet(t) }}</p>
                    <p class="mt-0.5 text-[11px] text-ink-soft">
                      {{ t.replyCount }} 条回复 · {{ relativeTime(t.latestTs) }}
                    </p>
                  </button>
                </li>
              </ul>
              <p v-else class="py-4 text-center font-hand text-sm text-ink-soft">还没有话题串</p>
            </section>

            <!-- 媒体 -->
            <section v-else-if="tab === 'media'" class="flex flex-col gap-2">
              <div class="flex items-center justify-between gap-3">
                <p class="text-sm text-ink">媒体库</p>
                <div class="flex shrink-0 items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                  <button
                    v-for="mt in ([{ key: 'image', label: '图片' }, { key: 'video', label: '视频' }, { key: 'file', label: '文件' }] as const)"
                    :key="mt.key"
                    type="button"
                    class="rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                    :class="mediaTab === mt.key
                      ? 'bg-accent text-white shadow-sticker'
                      : 'text-ink-soft hover:text-accent'"
                    :aria-pressed="mediaTab === mt.key"
                    @click="mediaTab = mt.key"
                  >
                    {{ mt.label }} {{ mediaCounts[mt.key] }}
                  </button>
                </div>
              </div>
              <!-- 图片/视频：完整显示（contain），点击开灯箱 -->
              <div v-if="mediaShown.length > 0 && mediaTab !== 'file'" class="grid grid-cols-2 gap-2 sm:grid-cols-3">
                <button
                  v-for="entry in mediaShown"
                  :key="entry.ev.event_id"
                  type="button"
                  class="group/m relative grid aspect-square w-full place-items-center overflow-hidden rounded-xl border border-line/50 bg-paper-dark/60 p-1 transition-colors hover:border-accent/50"
                  :title="entry.filename"
                  :aria-label="entry.filename"
                  @click="openMedia(entry)"
                >
                  <img
                    v-if="mediaThumbs.get(entry.ev.event_id)"
                    :src="mediaThumbs.get(entry.ev.event_id)"
                    :alt="entry.filename"
                    class="h-full w-full object-contain"
                    loading="lazy"
                    draggable="false"
                  />
                  <ImageIcon v-else-if="mediaFailed.has(entry.ev.event_id)" class="size-5 text-ink-soft" />
                  <LoaderCircle v-else class="size-4 animate-spin text-ink-soft" />
                  <Film v-if="entry.kind === 'video'" class="absolute size-5 text-white drop-shadow" />
                </button>
              </div>
              <!-- 文件列表 -->
              <ul v-else-if="mediaShown.length > 0" class="flex flex-col gap-1">
                <li
                  v-for="entry in mediaShown"
                  :key="entry.ev.event_id"
                  class="flex items-center gap-2 rounded-xl border border-line/50 bg-paper-card px-2.5 py-1.5"
                >
                  <FileText class="size-4 shrink-0 text-ink-soft" />
                  <span class="min-w-0 flex-1 truncate text-xs text-ink">{{ entry.filename }}</span>
                  <span v-if="entry.size" class="shrink-0 text-[11px] text-ink-soft">{{ formatBytes(entry.size) }}</span>
                </li>
              </ul>
              <p v-else class="py-4 text-center font-hand text-sm text-ink-soft">
                当前已加载的消息里没有{{ mediaTab === 'image' ? '图片' : mediaTab === 'video' ? '视频' : '文件' }}
              </p>
            </section>

            <!-- 定时 -->
            <section v-else-if="tab === 'scheduled'" class="flex flex-col gap-2">
              <template v-if="matrix.scheduledMessagesEnabled.value">
                <div class="flex items-center justify-between gap-3">
                  <p class="text-sm text-ink">定时消息（{{ scheduled.length }}）</p>
                  <button
                    type="button"
                    class="rounded-full border border-line/60 px-2.5 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                    :disabled="scheduledLoading"
                    @click="loadScheduled()"
                  >
                    刷新
                  </button>
                </div>
                <p v-if="scheduledLoading" class="flex items-center gap-2 py-3 font-hand text-xs text-ink-soft">
                  <LoaderCircle class="size-3.5 animate-spin" />
                  正在读取…
                </p>
                <ul v-else-if="scheduled.length > 0" class="flex flex-col gap-1">
                  <li
                    v-for="s in scheduled"
                    :key="s.delayId"
                    class="flex items-center gap-2 rounded-xl border border-line/50 bg-paper-card px-2.5 py-1.5"
                  >
                    <div class="min-w-0 flex-1">
                      <p class="truncate text-sm text-ink">{{ readString(s.content['body']) ?? '（无文本）' }}</p>
                      <p class="text-[11px] text-ink-soft">预计 {{ new Date(scheduledDue(s)).toLocaleString() }} 发出</p>
                    </div>
                    <button
                      type="button"
                      class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:cursor-wait disabled:opacity-60"
                      aria-label="取消定时消息"
                      title="取消"
                      :disabled="scheduledBusy === s.delayId"
                      @click="cancelScheduled(s.delayId)"
                    >
                      <LoaderCircle v-if="scheduledBusy === s.delayId" class="size-3 animate-spin" />
                      <X v-else class="size-3.5" />
                    </button>
                  </li>
                </ul>
                <p v-else class="py-4 text-center font-hand text-sm text-ink-soft">
                  这个房间没有待发出的定时消息
                </p>
              </template>
              <p v-else class="py-4 text-center font-hand text-sm text-ink-soft">
                当前服务器不支持定时消息
              </p>
            </section>

            <!-- 功能 -->
            <section v-else-if="tab === 'features'" class="flex flex-col gap-2">
              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <div class="flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <p class="text-sm text-ink">免打扰</p>
                    <p class="mt-0.5 text-xs text-ink-soft">开启后这个房间的新消息不再提醒</p>
                  </div>
                  <button
                    type="button"
                    class="relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-wait disabled:opacity-60"
                    :class="muted ? 'bg-accent' : 'bg-ink-soft/25'"
                    :disabled="muteBusy"
                    :aria-pressed="muted"
                    aria-label="免打扰开关"
                    @click="toggleMute()"
                  >
                    <span
                      class="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform"
                      :class="muted ? 'translate-x-4' : ''"
                    ></span>
                  </button>
                </div>
                <div v-if="!muted" class="mt-2 flex items-center gap-1.5">
                  <span class="shrink-0 font-hand text-[11px] text-ink-soft">临时静音</span>
                  <button
                    type="button"
                    class="rounded-full border border-line/60 bg-paper-card px-2 py-0.5 font-hand text-[11px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                    :disabled="muteBusy"
                    @click="muteFor(3_600_000)"
                  >
                    1 小时
                  </button>
                  <button
                    type="button"
                    class="rounded-full border border-line/60 bg-paper-card px-2 py-0.5 font-hand text-[11px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                    :disabled="muteBusy"
                    @click="muteFor(28_800_000)"
                  >
                    8 小时
                  </button>
                  <button
                    type="button"
                    class="rounded-full border border-line/60 bg-paper-card px-2 py-0.5 font-hand text-[11px] text-ink transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                    :disabled="muteBusy"
                    @click="muteFor(nextNineAm() - Date.now())"
                  >
                    明早 9 点
                  </button>
                </div>
                <p v-else-if="muteUntil" class="mt-1.5 font-hand text-[11px] text-ink-soft">
                  临时静音中 · {{ muteUntilLabel }} 自动恢复提醒
                </p>
                <hr class="my-2.5 border-line/40" />
                <div class="flex items-center justify-between gap-3">
                  <div class="min-w-0">
                    <p class="text-sm text-ink">低优先级</p>
                    <p class="mt-0.5 text-xs text-ink-soft">在会话列表里沉到底部分组</p>
                  </div>
                  <button
                    type="button"
                    class="relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-wait disabled:opacity-60"
                    :class="room.lowPriority ? 'bg-accent' : 'bg-ink-soft/25'"
                    :disabled="lowBusy"
                    :aria-pressed="room.lowPriority"
                    aria-label="低优先级开关"
                    @click="toggleLow()"
                  >
                    <span
                      class="absolute left-0.5 top-0.5 size-4 rounded-full bg-white shadow transition-transform"
                      :class="room.lowPriority ? 'translate-x-4' : ''"
                    ></span>
                  </button>
                </div>
              </div>

              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">我的备注</p>
                <p class="mt-0.5 text-xs text-ink-soft">只自己可见，多设备云同步</p>
                <textarea
                  v-model="noteInput"
                  rows="2"
                  class="mt-1.5 w-full resize-none rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-sm text-ink outline-none transition-colors focus:border-accent/60"
                  placeholder="给这个房间写点只有自己看的备忘"
                ></textarea>
                <button
                  type="button"
                  class="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-line/60 px-3 py-1 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-60"
                  :disabled="noteSaving"
                  @click="saveNote()"
                >
                  <LoaderCircle v-if="noteSaving" class="size-3 animate-spin" />
                  <Check v-else-if="noteSaved" class="size-3 text-emerald-600" />
                  {{ noteSaved ? '已保存' : '保存备注' }}
                </button>
              </div>

              <div v-if="federatedStickersEnabled" class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">共享表情包</p>
                <p class="mt-0.5 text-xs text-ink-soft">
                  房间成员共享的联邦表情包，可直接在输入框表情面板中使用
                </p>
                <ul v-if="packs.length > 0" class="mt-2 flex flex-col gap-1">
                  <li
                    v-for="p in packs"
                    :key="p.packId"
                    class="flex items-center gap-2 rounded-lg border border-line/50 bg-paper-card px-2.5 py-1.5"
                  >
                    <Images class="size-3.5 shrink-0 text-ink-soft" />
                    <span class="min-w-0 flex-1 truncate font-hand text-xs text-ink">
                      {{ p.name || '联邦表情' }}
                    </span>
                    <span class="shrink-0 text-[11px] text-ink-soft">{{ p.images.size }} 张</span>
                  </li>
                </ul>
                <p v-else class="mt-2 text-xs text-ink-soft">房间里还没有共享表情包</p>
              </div>
            </section>

            <!-- 管理 -->
            <section v-else-if="tab === 'admin'" class="flex flex-col gap-2">
              <div v-if="canEditJoinRule" class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">加入方式</p>
                <div class="mt-1.5 flex gap-1.5">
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
                <p class="mt-1.5 text-xs leading-relaxed text-ink-soft">{{ joinRuleHint }}</p>
              </div>

              <div v-if="canManageAliases" class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">房间别名</p>
                <p v-if="aliasesLoading" class="mt-2 flex items-center gap-2 font-hand text-xs text-ink-soft">
                  <LoaderCircle class="size-3.5 animate-spin" />
                  正在读取别名…
                </p>
                <ul v-else-if="aliases.length > 0" class="mt-2 flex flex-col gap-1">
                  <li
                    v-for="alias in aliases"
                    :key="alias"
                    class="flex items-center gap-2 rounded-lg border border-line/50 bg-paper-card px-2.5 py-1.5"
                  >
                    <span class="min-w-0 flex-1 truncate text-xs" :class="alias === room.canonicalAlias ? 'text-accent' : 'text-ink'">
                      {{ alias }}{{ alias === room.canonicalAlias ? '（主别名）' : '' }}
                    </span>
                    <button
                      v-if="alias !== room.canonicalAlias"
                      type="button"
                      class="shrink-0 rounded-full border border-line/60 px-2 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
                      :disabled="aliasBusy"
                      @click="makeCanonical(alias)"
                    >
                      设为主
                    </button>
                    <button
                      v-if="alias !== room.canonicalAlias"
                      type="button"
                      class="shrink-0 rounded-full border border-line/60 px-2 py-0.5 font-hand text-[11px] text-ink-soft transition-colors hover:border-red-300 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                      :disabled="aliasBusy"
                      @click="removeAlias(alias)"
                    >
                      删除
                    </button>
                  </li>
                </ul>
                <p v-else class="mt-2 text-xs text-ink-soft">还没有别名，起一个好记的吧</p>
                <div class="mt-1.5 flex items-center gap-1.5">
                  <input
                    v-model="aliasInput"
                    type="text"
                    class="min-w-0 flex-1 rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                    placeholder="别名（如 小屋，或 #小屋:server）"
                    aria-label="新别名"
                    @keydown.enter="addAlias()"
                  />
                  <button
                    type="button"
                    class="shrink-0 rounded-full bg-accent px-3 py-1.5 font-hand text-xs text-white transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="aliasBusy || !aliasInput.trim()"
                    @click="addAlias()"
                  >
                    <LoaderCircle v-if="aliasBusy" class="inline size-3 animate-spin" />
                    新建
                  </button>
                </div>
                <p v-if="aliasError" class="mt-1 text-xs text-red-400">{{ aliasError }}</p>
              </div>

              <div v-if="canPublish" class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">公开目录</p>
                <button
                  type="button"
                  class="mt-1.5 flex w-full items-center gap-2.5 rounded-xl border border-line/50 bg-paper-card px-2.5 py-1.5 text-left transition-colors hover:bg-paper-dark/60 disabled:cursor-wait disabled:opacity-60"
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
                    class="shrink-0 rounded-full px-2.5 py-0.5 font-hand text-[11px]"
                    :class="visibility === 'public'
                      ? 'bg-accent/15 text-accent'
                      : 'bg-ink-soft/10 text-ink-soft'"
                  >
                    {{ visibility === 'public' ? '已公开' : '未公开' }}
                  </span>
                </button>
              </div>

              <p v-if="!canEditJoinRule && !canManageAliases && !canPublish" class="py-4 text-center font-hand text-sm text-ink-soft">
                没有可管理的内容（需要管理员权限）
              </p>
            </section>

            <!-- 分享 -->
            <section v-else-if="tab === 'share'" class="flex flex-col gap-2">
              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">邀请链接</p>
                <p class="mt-0.5 break-all text-[11px] text-ink-soft">{{ shareLink }}</p>
                <div class="mt-2 flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
                    @click="copyShareLink()"
                  >
                    <Check v-if="linkCopied" class="size-3 text-emerald-600" />
                    <Copy v-else class="size-3" />
                    {{ linkCopied ? '已复制' : '复制链接' }}
                  </button>
                  <button
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
                    @click="toggleQr()"
                  >
                    <QrCode class="size-3" />
                    {{ qrOpen ? '收起二维码' : '二维码' }}
                  </button>
                  <button
                    v-if="canNativeShare"
                    type="button"
                    class="inline-flex items-center gap-1.5 rounded-full border border-line/70 bg-paper-card px-3 py-1.5 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:text-accent"
                    @click="nativeShare()"
                  >
                    系统分享
                  </button>
                </div>
                <div v-if="qrOpen" class="mt-2 grid place-items-center rounded-xl border border-line/50 bg-white p-2">
                  <img v-if="qrDataUrl" :src="qrDataUrl" alt="房间邀请二维码" class="size-44" />
                  <LoaderCircle v-else class="size-5 animate-spin text-ink-soft" />
                </div>
              </div>
            </section>

            <!-- 导出 -->
            <section v-else-if="tab === 'export'" class="flex flex-col gap-2">
              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">导出聊天记录</p>
                <p class="mt-0.5 text-xs text-ink-soft">
                  {{
                    exporting
                      ? `${exportStage || '正在翻页拉取…'} 已收集 ${exportProgress} 条事件（点下方按钮可取消）`
                      : exportDone !== ''
                        ? exportDone
                        : '选范围导出为 Markdown / HTML 文件'
                  }}
                </p>

                <div class="mt-2 flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    class="rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                    :class="exportMode === 'all' ? 'bg-accent text-white' : 'border border-line/60 text-ink-soft hover:text-accent'"
                    @click="exportMode = 'all'"
                  >
                    全部
                  </button>
                  <button
                    type="button"
                    class="rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                    :class="exportMode === 'recent' ? 'bg-accent text-white' : 'border border-line/60 text-ink-soft hover:text-accent'"
                    @click="exportMode = 'recent'"
                  >
                    最近
                  </button>
                  <button
                    type="button"
                    class="rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                    :class="exportMode === 'range' ? 'bg-accent text-white' : 'border border-line/60 text-ink-soft hover:text-accent'"
                    @click="exportMode = 'range'"
                  >
                    指定日期
                  </button>
                </div>

                <div v-if="exportMode === 'recent'" class="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <button
                    v-for="p in EXPORT_PRESETS"
                    :key="String(p.key)"
                    type="button"
                    class="rounded-full border px-2 py-0.5 font-hand text-[11px] transition-colors"
                    :class="exportPreset === p.key ? 'border-accent/60 bg-accent/15 text-accent' : 'border-line/60 text-ink-soft hover:text-accent'"
                    @click="exportPreset = p.key"
                  >
                    {{ p.label }}
                  </button>
                </div>

                <div v-if="exportMode === 'range'" class="mt-1.5 flex flex-col gap-1">
                  <div class="flex items-center gap-1.5">
                    <input
                      v-model="exportDateFrom"
                      type="date"
                      class="rounded-lg border border-line/70 bg-paper-card px-2 py-1 text-xs text-ink outline-none focus:border-accent/60"
                      aria-label="起始日期"
                    />
                    <span class="text-xs text-ink-soft">至</span>
                    <input
                      v-model="exportDateTo"
                      type="date"
                      class="rounded-lg border border-line/70 bg-paper-card px-2 py-1 text-xs text-ink outline-none focus:border-accent/60"
                      aria-label="结束日期"
                    />
                  </div>
                  <p class="text-[10px] text-ink-soft/80">起止同一天 = 只导那一天；只填起点则导出从那天至今</p>
                </div>

                <div class="mt-2 flex flex-wrap items-center gap-2">
                  <div class="flex items-center gap-1 rounded-full border border-line/60 bg-paper-dark/50 p-0.5">
                    <button
                      v-for="fmt in (['md', 'html'] as const)"
                      :key="fmt"
                      type="button"
                      class="rounded-full px-2.5 py-0.5 font-hand text-[11px] transition-colors"
                      :class="exportFormat === fmt ? 'bg-accent text-white' : 'text-ink-soft hover:text-accent'"
                      @click="exportFormat = fmt"
                    >
                      {{ fmt === 'md' ? 'Markdown' : 'HTML' }}
                    </button>
                  </div>
                  <label class="flex items-center gap-1.5 text-xs text-ink-soft">
                    <input v-model="exportMedia" type="checkbox" class="accent-[var(--color-accent)]" />
                    含媒体（打包 ZIP）
                  </label>
                </div>

                <button
                  type="button"
                  class="mt-2 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-hand text-xs transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-wait disabled:opacity-60"
                  :class="exporting ? 'border border-red-400/60 text-red-400 hover:bg-red-400 hover:text-white' : 'bg-accent text-white'"
                  :disabled="!exporting && exportRange === null"
                  @click="exportChat()"
                >
                  <LoaderCircle v-if="exporting" class="size-3 animate-spin" />
                  <Download v-else class="size-3" />
                  {{ exporting ? '取消导出' : '开始导出' }}
                </button>

                <p v-if="exportMode === 'range' && exportRange === null" class="mt-1 text-[11px] text-red-400">
                  请先选择起始日期
                </p>
                <p v-if="exportRange" class="mt-1 text-[11px] text-ink-soft/80">
                  导出范围：{{ exportRange.label }}
                </p>
              </div>
            </section>

            <!-- 更多 -->
            <section v-else class="flex flex-col gap-2">
              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">我的权限</p>
                <p class="mt-0.5 text-xs text-ink-soft">等级 {{ myPower }}</p>
                <div class="mt-2 flex flex-wrap gap-1.5">
                  <span
                    v-for="item in permissionList"
                    :key="item.label"
                    class="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px]"
                    :class="item.ok
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-600'
                      : 'border-line/60 text-ink-soft/70'"
                  >
                    <Check v-if="item.ok" class="size-2.5" />
                    {{ item.label }}
                  </span>
                </div>
              </div>

              <div class="rounded-2xl border border-line/60 bg-paper/50 px-3.5 py-3">
                <p class="text-sm text-ink">举报房间</p>
                <p class="mt-0.5 text-xs text-ink-soft">向服务器管理员举报这个房间</p>
                <button
                  v-if="reportDone"
                  type="button"
                  class="mt-2 inline-flex items-center gap-1.5 rounded-full border border-emerald-400/60 bg-emerald-400/10 px-3 py-1 font-hand text-xs text-emerald-500"
                  disabled
                >
                  <Check class="size-3" />
                  已举报，感谢你的反馈
                </button>
                <template v-else>
                  <div v-if="reportArmed" class="mt-1.5 flex flex-col gap-1.5">
                    <p class="flex items-center gap-1.5 font-hand text-[11px] text-red-400">
                      <Flag class="size-3" />
                      确认向服务器管理员举报这个房间？
                    </p>
                    <input
                      v-model="reportReason"
                      type="text"
                      class="rounded-lg border border-line/70 bg-paper-card px-2.5 py-1.5 text-xs text-ink outline-none focus:border-accent/60"
                      placeholder="原因（可选），如：垃圾广告"
                    />
                    <div class="flex items-center gap-1.5">
                      <button
                        type="button"
                        class="rounded-full border border-line/60 px-3 py-1 font-hand text-[11px] text-ink-soft hover:bg-paper-dark"
                        @click="reportArmed = false"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        class="inline-flex items-center gap-1 rounded-full border border-red-400/60 px-3 py-1 font-hand text-[11px] text-red-400 hover:bg-red-400 hover:text-white disabled:cursor-wait disabled:opacity-60"
                        :disabled="reportBusy"
                        @click="reportRoom()"
                      >
                        <LoaderCircle v-if="reportBusy" class="size-3 animate-spin" />
                        确认举报
                      </button>
                    </div>
                  </div>
                  <button
                    v-else
                    type="button"
                    class="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line/60 px-3 py-1 font-hand text-xs text-ink-soft transition-colors hover:border-red-300 hover:text-red-400"
                    @click="reportRoom()"
                  >
                    <Flag class="size-3" />
                    举报房间
                  </button>
                </template>
              </div>

              <div class="rounded-2xl border border-red-400/30 bg-red-400/5 px-3.5 py-3">
                <p class="text-sm text-ink">离开房间</p>
                <p class="mt-0.5 text-xs text-ink-soft">离开后不再接收这个房间的消息，需要重新加入才能回来</p>
                <button
                  type="button"
                  class="mt-2 inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 font-hand text-xs transition-colors disabled:cursor-wait disabled:opacity-60"
                  :class="leaveArmed
                    ? 'bg-red-400/90 text-white'
                    : 'border border-red-400/50 text-red-400 hover:bg-red-400 hover:text-white'"
                  :disabled="leaving"
                  @click="leaveRoom()"
                >
                  <LoaderCircle v-if="leaving" class="size-3 animate-spin" />
                  <LogOut v-else class="size-3" />
                  {{ leaveArmed ? '再点一次确认离开' : '离开房间' }}
                </button>
                <p v-if="leaveError" class="mt-1.5 text-xs text-red-400">{{ leaveError }}</p>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>

    <!-- 成员详情卡 -->
    <div
      v-if="memberDetail"
      class="fixed inset-0 z-50 grid place-items-center bg-black/50 p-4 backdrop-blur-[3px]"
      role="dialog"
      aria-label="成员详情"
      @click.self="memberDetailUserId = null"
    >
      <div class="rise-in w-full max-w-sm rounded-2xl border border-line/70 bg-paper-card p-4 shadow-page">
        <div class="flex items-center gap-3">
          <UserAvatar
            :name="memberDetail.displayName"
            :seed="memberDetail.userId"
            :mxc="memberDetail.avatarMxc"
            :size="48"
          />
          <div class="min-w-0 flex-1">
            <p class="flex items-center gap-1.5 truncate font-hand text-sm text-ink">
              {{ memberDetail.displayName }}
              <Crown v-if="memberDetail.owner" class="size-3.5 shrink-0 text-washi-yellow" aria-label="房主" />
              <span v-else-if="memberDetail.admin" class="shrink-0 rounded-full bg-washi-blue/40 px-1.5 py-0.5 font-hand text-[10px] text-ink">管理员</span>
            </p>
            <button
              type="button"
              class="mt-0.5 flex items-center gap-1 truncate text-[11px] text-ink-soft transition-colors hover:text-accent"
              :title="memberDetail.userId"
              @click="copyUserId()"
            >
              <span class="truncate">{{ memberDetail.userId }}</span>
              <Check v-if="detailIdCopied" class="size-3 shrink-0 text-emerald-600" />
              <Copy v-else class="size-3 shrink-0" />
            </button>
            <p class="mt-0.5 text-[11px] text-ink-soft">
              等级 {{ memberDetail.power }} · {{ memberDetail.online ? '在线' : '离线' }}
            </p>
          </div>
          <button
            type="button"
            class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
            aria-label="关闭成员详情"
            @click="memberDetailUserId = null"
          >
            <X class="size-4" />
          </button>
        </div>

        <div v-if="!memberDetail.isMe" class="mt-3 flex flex-wrap items-center gap-1.5">
          <button
            v-for="action in roleActionsFor(memberDetail)"
            :key="action.power"
            type="button"
            class="inline-flex items-center gap-1 rounded-full border border-line/60 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
            :disabled="busyMember !== null"
            @click="changeRole(memberDetail.userId, action.power)"
          >
            <component :is="action.icon" class="size-3" />
            {{ action.label }}
          </button>
          <button
            v-if="canKickOf(memberDetail)"
            type="button"
            class="inline-flex items-center gap-1 rounded-full border border-line/60 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-red-300 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
            :disabled="busyMember !== null"
            @click="kickMember(memberDetail.userId)"
          >
            <UserMinus class="size-3" />
            踢出
          </button>
          <button
            v-if="canBanOf(memberDetail)"
            type="button"
            class="inline-flex items-center gap-1 rounded-full border border-line/60 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-red-300 hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
            :disabled="busyMember !== null"
            @click="banMember(memberDetail.userId)"
          >
            <Ban class="size-3" />
            封禁
          </button>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-full border border-line/60 px-2.5 py-1 font-hand text-[11px] text-ink-soft transition-colors hover:border-accent/60 hover:text-accent disabled:cursor-wait disabled:opacity-50"
            :disabled="ignoreBusy"
            @click="toggleIgnore(memberDetail.userId)"
          >
            {{ memberDetail.ignored ? '取消忽略' : '忽略' }}
          </button>
        </div>
        <p v-else class="mt-3 text-xs text-ink-soft">这是你自己</p>
      </div>
    </div>

  </div>
</template>
