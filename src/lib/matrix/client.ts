/**
 * MatrixClient：响应式客户端单例
 * - 会话持久化（localStorage）
 * - /sync 长轮询循环：房间列表（含邀请）、消息时间线、回应、编辑、撤回、
 *   正在输入、未读数、在线状态实时更新；pokeSync 即时刷新
 * - 消息收发（本地回显 + transaction_id 去重）、回复、编辑、撤回、表情回应、文件
 * - 房间/成员管理、用户资料、设备会话、目录搜索、历史分页、媒体解析
 */
import { computed, reactive, ref, shallowRef } from 'vue'
import {
  SESSION_STORAGE_KEY,
  SYNC_TOKEN_KEY_PREFIX,
  chatConfig,
} from '../../config/chat.config'
import { escapeHtml, markdownToHtml, stripRelayPrefix, stripReplyFallback } from '../../utils/format'
import {
  MatrixApiError,
  apiAddThreepidChallenge,
  apiAddThreepidConfirmSession,
  apiAddThreepidWithPassword,
  apiBanUser,
  apiChangePasswordChallenge,
  apiChangePasswordConfirmSession,
  apiChangePasswordWithPassword,
  apiCreateAlias,
  apiCreateRoom,
  apiDeactivate,
  apiDeleteAlias,
  apiDeleteKeywordPushRule,
  apiDeleteRoomAccountData,
  apiDeleteRoomPushRule,
  apiDeleteTag,
  apiDeleteThreepid,
  apiDeleteProfileField,
  apiForgetRoom,
  apiWhoami,
  apiFullProfile,
  apiGetCapabilities,
  apiGetEvent,
  apiGetEventContext,
  apiGetLoginFlows,
  apiGetMediaConfig,
  apiGetMutualRooms,
  apiGetPresence,
  apiGetRoomAliases,
  apiGetRoomVisibility,
  apiInviteUser,
  apiJoinRoom,
  apiKickUser,
  apiKnockRoom,
  apiLeaveRoom,
  apiListDelayedEvents,
  apiListDevices,
  apiListThreepids,
  apiLogin,
  apiLoginWithToken,
  apiLogout,
  apiLogoutAll,
  apiLogoutDevice,
  apiLocalUserCount,
  apiManageDelayedEvent,
  apiMarkFullyRead,
  apiMarkRead,
  apiProfile,
  apiPublicRooms,
  apiUrlPreview,
  apiRoomSummary,
  apiRedactEvent,
  apiRegister,
  apiRegisterAvailable,
  apiRegisterEmailRequestToken,
  apiRegisterGate,
  type RegisterCreds,
  type RegisterGate,
  apiRefreshToken,
  apiReportEvent,
  apiReportRoom,
  apiReportUser,
  apiRequestEmailToken,
  apiRequestLoginToken,
  apiRequestPasswordResetToken,
  apiResetPassword,
  apiRoomMessages,
  apiRoomHierarchy,
  apiScheduleMessage,
  apiSearchEvents,
  apiSearchUsers,
  apiSendEvent,
  apiTimestampToEvent,
  apiGetThreadRelations,
  apiGetEditHistory,
  apiGetPollRelations,
  apiGetThreads,
  apiSetAccountData,
  apiSetAvatarUrl,
  apiSetDisplayName,
  apiSetKeywordPushRule,
  apiSetPresence,
  apiSetProfileField,
  apiSetPushRuleEnabled,
  apiSetRoomAccountData,
  apiSetRoomPushRule,
  apiSetRoomVisibility,
  apiSetStateEvent,
  apiSetTag,
  apiSetTyping,
  apiSync,
  apiUnbanUser,
  apiUpdateDevice,
  apiUploadMedia,
  apiVersions,
  buildSyncFilter,
  fetchMediaDownload,
  fetchMediaThumbnail,
  fetchWellKnown,
  normalizeHomeserver,
} from './api'
import type {
  CapabilitiesResponse,
  ChatRoom,
  DeviceInfo,
  DirectoryUser,
  IdentityProvider,
  KeywordPushRule,
  LoginResult,
  MatrixEvent,
  MatrixSession,
  MentionDraft,
  MutualRoomsResponse,
  PresenceInfo,
  PublicRoom,
  RoomMessagesResponse,
  RoomSummaryInfo,
  UrlPreview,
  RequestTokenResult,
  RoomMember,
  RoomImagePack,
  RoomImagePackImage,
  ScheduledMessageInfo,
  SpaceChild,
  SpaceHierarchyRoom,
  SyncInvitedRoom,
  SyncKnockedRoom,
  SyncResponse,
  ThreepidInfo,
  TimestampToEventResult,
  UiaaChallenge,
  VersionsResponse,
} from './types'
import { isRecord, readNumber, readString, readStringArray } from './types'

export type ConnectionState = 'offline' | 'connecting' | 'syncing'

/** 快捷表情回应 */
export const QUICK_REACTIONS: readonly string[] = ['👍', '❤️', '😂', '🎉', '😮', '😢']

/** 纯 emoji 回应 key：至少一个 emoji 图形字符，仅允许 emoji / 变体选择符 / ZWJ / keycap 组合；
 *  图片回应（mxc://）、自定义表情（:shortcode:）、颜文字、普通文本一律不算（不入「最近使用」快捷行） */
function isPlainEmojiKey(key: string): boolean {
  if (key.length === 0 || key.length > 16) return false
  if (!/\p{Extended_Pictographic}/u.test(key)) return false
  return /^(?:\p{Extended_Pictographic}|\uFE0F|\u200D|\u20E3|[#*0-9])+$/u.test(key)
}

const TYPING_TIMEOUT_MS = 20000
/** 隐身模式标记（localStorage：offline = /sync 上报 offline，不在线给别人看） */
const PRESENCE_MODE_KEY = 'somoe-chat-presence-mode'
/** 服务器慢时轻量同步的每房间时间条数 */
const LIGHT_SYNC_TIMELINE_LIMIT = 12
/** 云端草稿的房间级账号数据类型（im.somoe.draft：{ draft, updated_at }） */
const DRAFT_ACCOUNT_DATA_TYPE = 'im.somoe.draft'
/** 房间私有备注的房间级账号数据类型（im.somoe.room_note：{ note, updated_at }；仅自己可见） */
const NOTE_ACCOUNT_DATA_TYPE = 'im.somoe.room_note'
/** 最近使用表情反应的账号数据类型与上限（im.somoe.recent_reacts：{ reactions: [...] }） */
const RECENT_REACTIONS_MAX = 8
/** 收藏消息的账号数据类型与上限（im.somoe.bookmarks：{ items: BookmarkEntry[] }） */
const BOOKMARKS_ACCOUNT_DATA_TYPE = 'im.somoe.bookmarks'
const BOOKMARKS_MAX = 200
/** 个人自定义贴纸的账号数据类型与上限（im.somoe.my_stickers：{ stickers: MyStickerEntry[] }） */
const MY_STICKERS_ACCOUNT_DATA_TYPE = 'im.somoe.my_stickers'
const MY_STICKERS_MAX = 60
/** 快捷常用语的账号数据类型与上限（im.somoe.quick_phrases：{ phrases: [...] }） */
const QUICK_PHRASES_ACCOUNT_DATA_TYPE = 'im.somoe.quick_phrases'
const QUICK_PHRASES_MAX = 30
/** 通知历史持久化键与上限（本机记录桌面通知触发，localStorage） */
const NOTIFY_HISTORY_KEY = 'somoe-chat-notify-history'
const NOTIFY_HISTORY_MAX = 50
/** 草稿远端写入防抖（ms）：输入停止一段时间后才 PUT，避免每键一请求 */
const DRAFT_SAVE_DEBOUNCE_MS = 1500
/** 桌面通知偏好持久化键（localStorage） */
const DESKTOP_NOTIFY_KEY = 'somoe-chat-desktop-notify'
/** 通知提示音偏好持久化键（localStorage） */
const NOTIFY_SOUND_KEY = 'somoe-chat-notify-sound'
/** 通知提示音音色偏好持久化键（localStorage；见 NotifySoundStyle） */
const NOTIFY_SOUND_STYLE_KEY = 'somoe-chat-notify-sound-style'

/** 通知提示音音色（Web Audio 合成）：叮咚 / 水泡 / 风铃 / 鸟鸣 */
export type NotifySoundStyle = 'ding' | 'bubble' | 'bell' | 'chirp'
/** 通知隐私模式持久化键（localStorage；开启后通知不显示消息内容） */
const NOTIFY_PRIVACY_KEY = 'somoe-chat-notify-privacy'
/** 隐私开关持久化键：不发「正在输入」状态 */
const TYPING_PRIVACY_KEY = 'somoe-chat-typing-privacy'
/** 隐私开关持久化键：不发公开已读回执（m.read） */
const READ_PRIVACY_KEY = 'somoe-chat-read-privacy'
/** 暂停提醒（勿扰快捷档）到期时间戳持久化键（ms epoch；空/过期 = 未在暂停） */
const SNOOZE_UNTIL_KEY = 'somoe-chat-snooze-until'
/** 定时勿扰时段（JSON：{ enabled, start, end }，HH:mm） */
const DND_SCHEDULE_KEY = 'somoe-chat-dnd-schedule'

/** 从 localStorage 恢复定时勿扰配置（坏数据视为未配置） */
function readDndScheduleFromStorage(): DndSchedule | null {
  try {
    const s = JSON.parse(localStorage.getItem(DND_SCHEDULE_KEY) ?? 'null') as Partial<DndSchedule> | null
    if (
      s &&
      typeof s.enabled === 'boolean' &&
      typeof s.start === 'string' &&
      typeof s.end === 'string'
    ) {
      return { enabled: s.enabled, start: s.start, end: s.end }
    }
    return null
  } catch {
    return null
  }
}
/** 心跳间隔（ms）：刷新倒计时时钟并检查暂停提醒是否到期 */
const SNOOZE_TICK_MS = 30_000

/** 临时房间静音到期表持久化键（JSON：[[roomId, untilMs], ...]） */
const ROOM_MUTE_UNTIL_KEY = 'somoe-chat-room-mute-until'

/** 从 localStorage 恢复临时静音到期表（坏数据视为空） */
function loadRoomMuteUntil(): Map<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(ROOM_MUTE_UNTIL_KEY) ?? '[]') as unknown
    if (!Array.isArray(raw)) return new Map()
    const out = new Map<string, number>()
    for (const pair of raw) {
      if (
        Array.isArray(pair) &&
        typeof pair[0] === 'string' &&
        typeof pair[1] === 'number' &&
        pair[1] > Date.now()
      ) {
        out.set(pair[0], pair[1])
      }
    }
    return out
  } catch {
    return new Map()
  }
}

/** 全文搜索命中条目 */
export interface SearchHit {
  roomId: string
  event: MatrixEvent
}

/** 定时勿扰时段（每天自动进入/退出勿扰；HH:mm，支持跨午夜如 23:00-08:00） */
export interface DndSchedule {
  enabled: boolean
  start: string
  end: string
}

/** 收藏的消息条目（im.somoe.bookmarks 账号数据，多端云同步；新收藏在前） */
export interface BookmarkEntry {
  roomId: string
  eventId: string
  /** 收藏时间（ms） */
  addedAt: number
  /** 摘要：文本前 80 字 / 媒体按类型标注 */
  preview: string
  /** 收藏时发送者显示名（房间内可能改名，快照仅列表预览用） */
  senderName: string
}

/** 个人自定义贴纸条目（im.somoe.my_stickers 账号数据，多端云同步；图片存 Matrix 媒体库 mxc） */
export interface MyStickerEntry {
  /** 媒体库地址 mxc://… */
  mxc: string
  /** 文件名（发送时作为 m.sticker 的 body） */
  name: string
  /** 像素宽高（缺省 256） */
  w: number
  h: number
  /** 字节大小 */
  size: number
  mimetype: string
  /** 添加时间（ms） */
  addedAt: number
}

/** 通知历史条目（本机 localStorage，最多 50 条；桌面通知触发时记录，新在前） */
export interface NotifyHistoryEntry {
  /** 触发时间（ms） */
  ts: number
  roomId: string
  eventId: string
  /** 房间名快照（列表预览用） */
  roomName: string
  /** 发送者 userId（UserAvatar seed） */
  senderId: string
  /** 发送者显示名快照 */
  senderName: string
  /** 通知正文（已按通知隐私模式脱敏） */
  body: string
  /** 发送者头像 mxc（可能缺省） */
  avatarMxc?: string
}

/** SSO 认证登录信息（GET /login 的 m.login.sso 流） */
export interface SsoLoginInfo {
  /** 服务器是否启用了 m.login.sso 流 */
  available: boolean
  /** 认证源列表（多个 provider = 多个入口按钮；空数组 = 服务器开了 SSO 但没列 provider，走默认跳转） */
  providers: IdentityProvider[]
}

/** 话题串列表条目（/threads + 本地 sync 聚合合并后的视图） */
export interface ThreadListItem {
  rootId: string
  rootEvent: MatrixEvent
  replyCount: number
  latestTs: number
  latestSender: string
}

/** 会在时间线里展示的事件类型（其余忽略） */
export function isDisplayable(ev: MatrixEvent): boolean {
  switch (ev.type) {
    case 'm.room.message':
    case 'm.sticker':
    case 'm.room.member':
    case 'm.room.name':
    case 'm.room.topic':
    case 'm.room.avatar':
    case 'm.room.canonical_alias':
    case 'm.room.encryption':
    case 'm.poll.start':
      return true
    default:
      return false
  }
}

/** 系统事件（非消息类，渲染成居中小字） */
export function isSystemEvent(ev: MatrixEvent): boolean {
  return ev.type !== 'm.room.message' && ev.type !== 'm.sticker'
}

/** 投票截止时间（content.im.somoe.poll_deadline，ms 时间戳；无则 null） */
export function pollDeadlineOf(ev: MatrixEvent): number | null {
  const d = ev.content['im.somoe.poll_deadline']
  return typeof d === 'number' ? d : null
}

/** 投票是否已结束：收到 m.poll.end（pollEvents / 时间线本地回显）或截止时间已过 */
export function isPollEnded(room: ChatRoom, ev: MatrixEvent, now = Date.now()): boolean {
  if (ev.type !== 'm.poll.start') return false
  const hasEnd = (e: MatrixEvent): boolean =>
    e.type === 'm.poll.end' &&
    isRecord(e.content['m.relates_to']) &&
    readString(e.content['m.relates_to']['event_id']) === ev.event_id
  if (room.pollEvents.some(hasEnd) || room.timeline.some(hasEnd)) return true
  const deadline = pollDeadlineOf(ev)
  return deadline !== null && now >= deadline
}

/** 事件的话题串根 id（m.thread 关系），无则 null */
export function threadRootIdOf(ev: MatrixEvent): string | null {
  const relates = ev.content['m.relates_to']
  if (!isRecord(relates)) return null
  if (relates['rel_type'] !== 'm.thread') return null
  return readString(relates['event_id']) ?? null
}

/** 消息的最新生效文本（编辑后的 m.new_content 优先；剥离回复 fallback 与中继转发前缀） */
export function messageBodyOf(ev: MatrixEvent): string {
  const newContent = ev.content['m.new_content']
  let raw: string | undefined
  if (isRecord(newContent)) raw = readString(newContent['body'])
  if (raw === undefined) raw = readString(ev.content['body'])
  return stripRelayPrefix(raw ?? '').text
}

/** 系统事件的可读文案 */
export function eventSystemText(room: ChatRoom, ev: MatrixEvent): string {
  switch (ev.type) {
    case 'm.room.member': {
      const targetId = ev.state_key ?? ''
      const targetName =
        readString(ev.content['displayname']) ??
        room.members.get(targetId)?.displayName ??
        targetId
      const membership = readString(ev.content['membership'])
      // 前一版 membership（v11+ 在 unsigned.prev_content，旧版本在事件顶层 prev_content）
      const prevRaw = ev.unsigned?.['prev_content']
      const prevContent = isRecord(prevRaw) ? prevRaw : ev.prev_content
      const prevMembership = prevContent ? readString(prevContent['membership']) : undefined
      // 前后 membership 不变（join→join）：改名/换头像触发的 member 事件，只算资料更新
      if (membership && membership === prevMembership) return `${targetName} 更新了资料`
      if (membership === 'join') return `${targetName} 加入了房间`
      if (membership === 'leave') {
        if (prevMembership === 'invite') {
          return ev.sender === targetId
            ? `${targetName} 拒绝了邀请`
            : `取消了对 ${targetName} 的邀请`
        }
        if (ev.sender !== targetId && prevMembership === 'join') {
          return `${targetName} 被 ${room.members.get(ev.sender)?.displayName ?? ev.sender} 移出了房间`
        }
        return `${targetName} 离开了房间`
      }
      if (membership === 'invite')
        return `${room.members.get(ev.sender)?.displayName ?? ev.sender} 邀请了 ${targetName}`
      if (membership === 'ban') return `${targetName} 已被移出房间`
      return `${targetName} 更新了资料`
    }
    case 'm.room.name': {
      const name = readString(ev.content['name'])
      return name ? `房间命名为「${name}」` : '移除了房间名称'
    }
    case 'm.room.topic': {
      const topic = readString(ev.content['topic'])
      return topic ? `房间话题：${topic}` : '移除了房间话题'
    }
    case 'm.room.avatar':
      return '更换了房间头像'
    case 'm.room.canonical_alias':
      return '设置了房间别名'
    case 'm.room.encryption':
      return '此房间启用了端到端加密，当前客户端暂不支持解密消息'
    default:
      return ''
  }
}

function loadSession(): MatrixSession | null {
  try {
    const raw = localStorage.getItem(SESSION_STORAGE_KEY)
    if (!raw) return null
    const obj = JSON.parse(raw) as Partial<MatrixSession>
    if (
      typeof obj.homeserver === 'string' &&
      typeof obj.userId === 'string' &&
      typeof obj.accessToken === 'string' &&
      typeof obj.deviceId === 'string'
    ) {
      return {
        homeserver: obj.homeserver,
        userId: obj.userId,
        accessToken: obj.accessToken,
        deviceId: obj.deviceId,
        ...(typeof obj.refreshToken === 'string' ? { refreshToken: obj.refreshToken } : {}),
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/** 读通知历史（localStorage 容错解析：字段不全的条目丢弃） */
function loadNotifyHistory(): NotifyHistoryEntry[] {
  try {
    const raw = localStorage.getItem(NOTIFY_HISTORY_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: NotifyHistoryEntry[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const r = item as Record<string, unknown>
      const ts = readNumber(r['ts'])
      const roomId = readString(r['roomId'])
      const eventId = readString(r['eventId'])
      const roomName = readString(r['roomName'])
      const senderId = readString(r['senderId'])
      const senderName = readString(r['senderName'])
      const body = readString(r['body'])
      if (ts === undefined || !roomId || !eventId || !senderId || body === undefined) continue
      const avatarMxc = readString(r['avatarMxc'])
      out.push({
        ts,
        roomId,
        eventId,
        roomName: roomName ?? '',
        senderId,
        senderName: senderName ?? '',
        body,
        ...(avatarMxc ? { avatarMxc } : {}),
      })
    }
    return out.slice(0, NOTIFY_HISTORY_MAX)
  } catch {
    return []
  }
}

export class MatrixClient {
  /** 当前会话（null = 未登录） */
  readonly session = shallowRef<MatrixSession | null>(loadSession())
  /** 连接状态 */
  readonly connection = ref<ConnectionState>('offline')
  /** 首次同步是否完成（决定空态/加载态展示） */
  readonly initialSyncDone = ref(false)
  /** 最近一次同步错误信息（空 = 无错误） */
  readonly syncError = ref('')
  /** 我的资料 */
  readonly displayName = ref('')
  readonly avatarMxc = ref<string | undefined>(undefined)
  /** 全部房间（join + invite） */
  readonly rooms = reactive(new Map<string, ChatRoom>())
  /** 当前打开的房间 */
  readonly activeRoomId = ref<string | null>(null)
  /** 用户在线状态 */
  readonly presences = reactive(new Map<string, PresenceInfo>())
  /** 在线状态按需查询的去重表（userId → 在途 Promise） */
  private presenceInflight = new Map<string, Promise<void>>()
  /** 在线状态按需查询的冷却表（userId → 上次查询时间戳） */
  private presenceCheckedAt = new Map<string, number>()
  /** 服务器支持的规范版本 */
  readonly serverVersions = ref<string[]>([])
  /** /versions 完整响应（含 unstable_features 旗标与 MSC4383 server 块） */
  readonly serverInfo = ref<VersionsResponse | null>(null)
  /** 本服务器注册用户数（/_tuwunel/local_user_count；null = 未加载/未开放） */
  readonly localUserCount = ref<number | null>(null)
  /** 已忽略的用户（m.ignored_user_list，服务器会过滤他们的新事件） */
  readonly ignoredUsers = reactive(new Set<string>())
  /** 免打扰的房间（room 级 push rule 且 actions 无 notify） */
  readonly mutedRooms = reactive(new Set<string>())
  /** 临时静音到期表（roomId → 到期 ms；到点心跳自动解除静音） */
  readonly roomMuteUntil = reactive(new Map<string, number>(loadRoomMuteUntil()))
  /** 勿扰模式（.m.rule.master 启用 = 全局静音） */
  readonly dndEnabled = ref(false)
  /** 暂停提醒到期时间戳（ms；null = 未在暂停中）。到期自动关闭勿扰 */
  readonly snoozeUntil = ref<number | null>(
    (() => {
      const raw = Number(localStorage.getItem(SNOOZE_UNTIL_KEY))
      return Number.isFinite(raw) && raw > Date.now() ? raw : null
    })(),
  )
  /** 定时勿扰时段（每天自动进入/退出勿扰；null = 未配置） */
  readonly dndSchedule = ref<DndSchedule | null>(readDndScheduleFromStorage())
  /** 心跳时钟（每 SNOOZE_TICK_MS 更新一次，倒计时 UI 消费） */
  readonly nowTick = ref(Date.now())
  /** @我 提醒（.m.rule.is_user_mention，MSC3952） */
  readonly userMentionNotifyEnabled = ref(true)
  /** @全体成员 提醒（.m.rule.is_room_mention，MSC3952） */
  readonly roomMentionNotifyEnabled = ref(true)
  /** 新房间邀请提醒（.m.rule.invite_for_me） */
  readonly inviteNotifyEnabled = ref(true)
  /** invite_for_me 实际所在的规则分组（规范 underride；Tuwunel 放 override） */
  private inviteRuleKind: 'override' | 'underride' = 'underride'
  /** 自定义关键字提醒（content push rules） */
  readonly keywordRules = ref<KeywordPushRule[]>([])
  /** 最近使用的表情反应（im.somoe.recent_reacts 账号数据，多端云同步） */
  readonly recentReactions = ref<string[]>([])
  /** 收藏的消息（im.somoe.bookmarks 账号数据，多端云同步；新收藏在前） */
  readonly bookmarks = ref<BookmarkEntry[]>([])
  /** 个人自定义贴纸（im.somoe.my_stickers 账号数据，多端云同步；图片存媒体库 mxc） */
  readonly myStickers = ref<MyStickerEntry[]>([])
  /** 快捷常用语（im.somoe.quick_phrases 账号数据，多端云同步） */
  readonly quickPhrases = ref<string[]>([])
  /** 通知历史（桌面通知触发时记录；本机 localStorage，新在前，上限 50） */
  readonly notifyHistory = ref<NotifyHistoryEntry[]>(loadNotifyHistory())
  /** 服务器允许的最大上传字节数（media config m.upload.size；null = 未加载） */
  readonly maxUploadSize = ref<number | null>(null)
  /** 浏览器桌面通知是否可用（Notification API 存在且已授权） */
  readonly desktopNotifySupported =
    typeof Notification !== 'undefined' &&
    (Notification.permission === 'granted' || Notification.permission === 'default')
  /** 桌面通知开关（偏好持久化 + 需浏览器授权；触发条件见 maybeNotify） */
  readonly desktopNotifyEnabled = ref(
    typeof Notification !== 'undefined' &&
      Notification.permission === 'granted' &&
      localStorage.getItem(DESKTOP_NOTIFY_KEY) === '1',
  )
  /** 浏览器通知权限状态（denied 时 UI 提示去浏览器设置开启） */
  readonly desktopNotifyPermission = ref(
    typeof Notification === 'undefined' ? 'unsupported' : Notification.permission,
  )
  /** 通知提示音开关（Web Audio 合成「叮咚」，偏好持久化；触发条件见 maybePlayNotifySound） */
  readonly notifySoundEnabled = ref(localStorage.getItem(NOTIFY_SOUND_KEY) === '1')
  /** 通知提示音音色（偏好持久化；坏数据回退默认「叮咚」） */
  readonly notifySoundStyle = ref<NotifySoundStyle>(
    (() => {
      const raw = localStorage.getItem(NOTIFY_SOUND_STYLE_KEY)
      return raw === 'bubble' || raw === 'bell' || raw === 'chirp' ? raw : 'ding'
    })(),
  )
  /** 通知隐私模式（开启后桌面通知正文只显示「收到了一条新消息」） */
  readonly notifyPrivacyEnabled = ref(localStorage.getItem(NOTIFY_PRIVACY_KEY) === '1')
  /** 隐私开关：不发「正在输入」状态（notifyTyping 直接跳过） */
  readonly typingPrivacyEnabled = ref(localStorage.getItem(TYPING_PRIVACY_KEY) === '1')
  /** 隐私开关：不发公开已读回执（m.read；自己的已读标记 m.fully_read 照发，未读分隔不受影响） */
  readonly readReceiptsHidden = ref(localStorage.getItem(READ_PRIVACY_KEY) === '1')
  /** 服务器能力集（/capabilities，null = 未加载） */
  readonly serverCapabilities = ref<CapabilitiesResponse | null>(null)

  /** 按置顶优先、最近活跃排序的房间列表 */
  readonly sortedRooms = computed(() =>
    Array.from(this.rooms.values()).sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.lastActivityTs - a.lastActivityTs
    }),
  )
  /** 我的完整 user id */
  readonly me = computed(() => this.session.value?.userId ?? '')
  /** 未读总数（标题角标用；正打开的房间不计入——人在里面看着，不算未读） */
  readonly totalUnread = computed(() =>
    Array.from(this.rooms.values()).reduce(
      (n, r) => n + (r.roomId === this.activeRoomId.value ? 0 : r.notificationCount),
      0,
    ),
  )
  /** 当前房间对象 */
  readonly activeRoom = computed(() =>
    this.activeRoomId.value ? (this.rooms.get(this.activeRoomId.value) ?? null) : null,
  )
  /** 服务器是否支持定时消息（MSC4140 capability；未加载/缺失视为不支持） */
  readonly scheduledMessagesEnabled = computed(() => {
    const caps = this.serverCapabilities.value?.capabilities
    return caps !== undefined && caps['m.delayed_events'] !== undefined
  })
  /** 定时消息最大延迟（ms；capability 未声明时按后端默认 24 小时） */
  readonly maxScheduleDelayMs = computed(
    () =>
      this.serverCapabilities.value?.capabilities?.['m.delayed_events']?.max_delay_ms ??
      24 * 60 * 60 * 1000,
  )

  private abort: AbortController | null = null
  /** 心跳是否已启动（幂等标记） */
  private heartbeatRunning = false
  /** 当前挂起中的 sync 请求（pokeSync 用） */
  private requestAbort: AbortController | null = null
  private sinceToken: string | null = null
  /** 服务器拒绝 filter 时降级为无 filter 同步 */
  private filterEnabled = true
  /** 初始同步连续失败后启用轻量过滤器（更小的 timeline limit） */
  private lightSync = false
  private initialFailures = 0
  private mediaCache = new Map<string, string>()
  private mediaPromises = new Map<string, Promise<string>>()
  /** URL 预览缓存（url → og 数据；null = 失败/无数据，避免反复请求） */
  private urlPreviewCache = new Map<string, UrlPreview | null>()
  private urlPreviewInflight = new Map<string, Promise<UrlPreview | null>>()
  /** 服务器明确不支持 URL 预览（未编译/未开启）后全局停试 */
  private urlPreviewSupported = true
  private typingActive = false
  private typingLastSent = 0
  /** 提示音 AudioContext（首次播放/开启时创建；用户手势内 resume 解锁自动播放策略） */
  private notifyAudioCtx: AudioContext | null = null
  /** 草稿远端写入防抖计时器（roomId → 定时器；输入停顿后统一 PUT） */
  private draftTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** 房间私有备注远端写入防抖计时器（roomId → 定时器） */
  private noteTimers = new Map<string, ReturnType<typeof setTimeout>>()
  /** m.direct 账号数据缓存 */
  private lastDirectMap: Record<string, string[]> = {}
  /** well-known 自动发现缓存（输入 baseUrl → 实际 baseUrl；null = 无发现结果） */
  private wellKnownCache = new Map<string, string | null>()

  // ---------- 登录 / 注册 / 登出 ----------

  /**
   * 用户输入 → 实际 homeserver：先走 well-known 自动发现
   * （/.well-known/matrix/client → m.homeserver.base_url），失败回退直连
   */
  async resolveHomeserver(input: string): Promise<string> {
    const normalized = normalizeHomeserver(input)
    if (this.wellKnownCache.has(normalized)) {
      return this.wellKnownCache.get(normalized) ?? normalized
    }
    const resolved = await fetchWellKnown(normalized)
    this.wellKnownCache.set(normalized, resolved)
    return resolved ?? normalized
  }

  async login(homeserverInput: string, username: string, password: string): Promise<void> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    const result = await apiLogin(homeserver, username, password)
    this.applyLogin(homeserver, result)
  }

  async register(
    homeserverInput: string,
    username: string,
    password: string,
    creds: RegisterCreds = {},
  ): Promise<void> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    const result = await apiRegister(homeserver, username, password, creds)
    this.applyLogin(homeserver, result)
  }

  /** 探测服务器注册门禁（邀请码 / 邮箱验证 / 方式是否支持），供注册表单动态显隐 */
  async getRegisterGate(homeserverInput: string): Promise<RegisterGate> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    return apiRegisterGate(homeserver)
  }

  /** 注册邮箱验证第一步：请求验证邮件（返回 sid），点完邮件链接后带 sid+clientSecret 完成注册 */
  async requestRegisterEmailToken(
    homeserverInput: string,
    email: string,
    clientSecret: string,
    sendAttempt: number,
  ): Promise<RequestTokenResult> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    return apiRegisterEmailRequestToken(homeserver, email, clientSecret, sendAttempt)
  }

  /** 查询服务器是否开通 SSO 认证登录（GET /login 的 m.login.sso 流） */
  async getSsoLoginInfo(homeserverInput: string): Promise<SsoLoginInfo> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    const flows = await apiGetLoginFlows(homeserver)
    const sso = flows.flows.find((flow) => flow.type === 'm.login.sso')
    return {
      available: sso !== undefined,
      providers: sso?.identity_providers ?? [],
    }
  }

  /**
   * 构建 SSO 登录跳转地址（整页跳到服务器的 login/sso/redirect，MSC2858）。
   * providerId 缺省 = 服务器默认认证源；登录完成后服务器会追加 loginToken
   * 参数并回跳到本站 /login
   */
  async buildSsoRedirect(homeserverInput: string, providerId?: string): Promise<string> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    const path = providerId
      ? `/_matrix/client/v3/login/sso/redirect/${encodeURIComponent(providerId)}`
      : '/_matrix/client/v3/login/sso/redirect'
    const redirectUrl = `${window.location.origin}/login`
    return `${homeserver}${path}?redirectUrl=${encodeURIComponent(redirectUrl)}`
  }

  /** SSO 回跳收尾：用一次性 loginToken 换正式会话（m.login.token） */
  async loginWithToken(homeserverInput: string, loginToken: string): Promise<void> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    const result = await apiLoginWithToken(homeserver, loginToken)
    this.applyLogin(homeserver, result)
  }

  /**
   * 登出态邮箱找回密码第一步：请求验证邮件（返回 sid）。
   * clientSecret 由 UI 随机生成并保存到重置完成；邮件内的 magic link 由服务器侧校验
   */
  async requestPasswordResetToken(
    homeserverInput: string,
    email: string,
    clientSecret: string,
    sendAttempt: number,
  ): Promise<RequestTokenResult> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    return apiRequestPasswordResetToken(homeserver, email, clientSecret, sendAttempt)
  }

  /** 登出态邮箱找回密码第二步：设置新密码（需已点邮件链接，完成后该账号全部设备被登出） */
  async completePasswordReset(
    homeserverInput: string,
    newPassword: string,
    sid: string,
    clientSecret: string,
  ): Promise<void> {
    const homeserver = await this.resolveHomeserver(homeserverInput)
    await apiResetPassword(homeserver, newPassword, sid, clientSecret)
  }

  private applyLogin(homeserver: string, result: LoginResult): void {
    const session: MatrixSession = {
      homeserver,
      userId: result.user_id,
      accessToken: result.access_token,
      deviceId: result.device_id,
      ...(result.refresh_token ? { refreshToken: result.refresh_token } : {}),
    }
    this.session.value = session
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
    this.clearRooms()
    void this.loadProfile()
    void this.loadServerVersions()
    void this.loadServerCapabilities()
    void this.autoJoinConfiguredRooms()
  }

  /**
   * 登录成功后自动加入配置的房间（lobby 等社区房间）。
   * Matrix join 幂等：已在房间时服务器返回成功，不产生重复操作；
   * 加入失败（邀请制/别名不存在/联邦不可达）静默跳过，不阻塞登录。
   * 仅在 applyLogin（密码/注册/SSO 登录）时执行，刷新恢复会话不重跑。
   */
  private async autoJoinConfiguredRooms(): Promise<void> {
    if (chatConfig.autoJoinRooms.length === 0) return
    for (const target of chatConfig.autoJoinRooms) {
      try {
        await this.joinRoom(target)
      } catch {
        /* 静默跳过：不影响登录主流程 */
      }
    }
  }

  private async loadProfile(): Promise<void> {
    if (!this.session.value) return
    try {
      const p = await apiProfile(
        this.session.value.homeserver,
        this.session.value.accessToken,
        this.me.value,
      )
      this.displayName.value = p.displayname ?? ''
      this.avatarMxc.value = p.avatar_url
    } catch {
      /* ignore */
    }
  }

  /** 刷新服务器支持的规范版本与能力旗标（/versions 完整响应） */
  async loadServerVersions(): Promise<void> {
    if (!this.session.value) return
    try {
      const res = await apiVersions(this.session.value.homeserver)
      this.serverInfo.value = res
      this.serverVersions.value = res.versions ?? []
    } catch {
      /* ignore */
    }
  }

  /** 加载本服务器注册用户数（Tuwunel 专有；federation 关闭时 404 静默） */
  async loadLocalUserCount(): Promise<void> {
    if (!this.session.value || this.localUserCount.value !== null) return
    try {
      const res = await apiLocalUserCount(this.session.value.homeserver)
      this.localUserCount.value = res.count
    } catch {
      /* ignore：接口未开放时保持 null，UI 隐藏 */
    }
  }

  /** 加载服务器能力集（/capabilities，已加载则跳过） */
  async loadServerCapabilities(): Promise<void> {
    const session = this.session.value
    if (!session || this.serverCapabilities.value) return
    try {
      this.serverCapabilities.value = await apiGetCapabilities(
        session.homeserver,
        session.accessToken,
      )
    } catch {
      /* ignore */
    }
  }

  /** 加载媒体上传配置（m.upload.size = 最大上传字节；已加载则跳过） */
  async loadMediaConfig(): Promise<void> {
    const session = this.session.value
    if (!session || this.maxUploadSize.value !== null) return
    try {
      const res = await apiGetMediaConfig(session.homeserver, session.accessToken)
      const size = res['m.upload.size']
      if (typeof size === 'number' && size > 0) this.maxUploadSize.value = size
    } catch {
      /* ignore：拉不到就不做前端拦截，交给上传报错兜底 */
    }
  }

  /** 本地登出清理（logout / logoutAll / deactivate 共用） */
  private clearSessionLocal(): void {
    this.stop()
    localStorage.removeItem(SESSION_STORAGE_KEY)
    this.clearRooms()
    this.session.value = null
    this.displayName.value = ''
    this.avatarMxc.value = undefined
    this.serverVersions.value = []
    this.serverInfo.value = null
    this.localUserCount.value = null
    this.serverCapabilities.value = null
    this.dndEnabled.value = false
    this.clearSnooze()
    this.userMentionNotifyEnabled.value = true
    this.roomMentionNotifyEnabled.value = true
    this.inviteNotifyEnabled.value = true
    this.keywordRules.value = []
    this.recentReactions.value = []
    this.bookmarks.value = []
    this.quickPhrases.value = []
    this.maxUploadSize.value = null
    // 通知历史是本账号的本地记录：登出清空（防下个账号看到）
    this.notifyHistory.value = []
    try {
      localStorage.removeItem(NOTIFY_HISTORY_KEY)
    } catch {
      /* ignore */
    }
    // 临时静音到期表同为本账号本地记录：登出清空
    this.roomMuteUntil.clear()
    try {
      localStorage.removeItem(ROOM_MUTE_UNTIL_KEY)
    } catch {
      /* ignore */
    }
  }

  async logout(): Promise<void> {
    if (this.session.value) {
      try {
        await apiLogout(this.session.value.homeserver, this.session.value.accessToken)
      } catch {
        /* ignore */
      }
    }
    this.clearSessionLocal()
  }

  /** 退出所有设备（吊销该账号全部 access token，含当前设备） */
  async logoutAll(): Promise<void> {
    if (this.session.value) {
      try {
        await apiLogoutAll(this.session.value.homeserver, this.session.value.accessToken)
      } catch {
        /* ignore */
      }
    }
    this.clearSessionLocal()
  }

  /** 注销账号（UIA 密码确认；erase = 同时抹除内容，不可恢复） */
  async deactivateAccount(password: string, erase = true): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiDeactivate(
      session.homeserver,
      session.accessToken,
      session.userId,
      password,
      erase,
    )
    this.clearSessionLocal()
  }

  /** 注册用户名是否可用（登录页注册模式实时校验） */
  async checkUsernameAvailable(homeserverInput: string, username: string): Promise<boolean> {
    try {
      const homeserver = await this.resolveHomeserver(homeserverInput)
      await apiRegisterAvailable(homeserver, username)
      return true
    } catch {
      return false
    }
  }

  private clearRooms(): void {
    const session = this.session.value
    if (session) {
      // 清理旧版本遗留的持久化 sync token（token 跨页面保留会导致增量同步拉不到房间）
      try {
        localStorage.removeItem(SYNC_TOKEN_KEY_PREFIX + session.userId)
      } catch {
        /* ignore */
      }
    }
    this.rooms.clear()
    this.activeRoomId.value = null
    this.sinceToken = null
    this.initialSyncDone.value = false
    this.syncError.value = ''
    this.filterEnabled = true
    this.lightSync = false
    this.initialFailures = 0
    this.presences.clear()
    this.presenceInflight.clear()
    this.presenceCheckedAt.clear()
    this.lastDirectMap = {}
    this.ignoredUsers.clear()
    this.mutedRooms.clear()
    for (const timer of this.draftTimers.values()) clearTimeout(timer)
    this.draftTimers.clear()
    for (const timer of this.noteTimers.values()) clearTimeout(timer)
    this.noteTimers.clear()
    this.mediaCache.clear()
    this.mediaPromises.clear()
    this.urlPreviewCache.clear()
    this.urlPreviewInflight.clear()
  }

  // ---------- 用户资料 / 账号安全 ----------

  /** 修改昵称 */
  async setDisplayName(name: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetDisplayName(session.homeserver, session.accessToken, session.userId, name)
    this.displayName.value = name
    this.pokeSync()
  }

  /** 上传新头像文件并设置 */
  async setAvatarFromFile(file: File): Promise<void> {
    const session = this.session.value
    if (!session) return
    const up = await apiUploadMedia(
      session.homeserver,
      session.accessToken,
      file,
      file.name,
      file.type || 'application/octet-stream',
    )
    await apiSetAvatarUrl(session.homeserver, session.accessToken, session.userId, up.content_uri)
    this.avatarMxc.value = up.content_uri
    this.pokeSync()
  }

  // ---------- 扩展资料字段（MSC4133） / 成员详情（MSC2666） ----------

  /**
   * 拉取某用户完整资料（含自定义字段）。
   * 失败（远端不可达 / 服务器禁查）返回空对象，UI 按无资料渲染
   */
  async getUserProfile(userId: string): Promise<Record<string, string>> {
    const session = this.session.value
    if (!session) return {}
    try {
      return await apiFullProfile(session.homeserver, session.accessToken, userId)
    } catch {
      return {}
    }
  }

  /** 设置我的自定义资料字段 */
  async setProfileField(field: string, value: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetProfileField(session.homeserver, session.accessToken, session.userId, field, value)
    this.pokeSync()
  }

  /** 删除我的自定义资料字段 */
  async deleteProfileField(field: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiDeleteProfileField(session.homeserver, session.accessToken, session.userId, field)
    this.pokeSync()
  }

  /**
   * 与某用户共同的房间（MSC2666）：自动翻页聚合全部房间 id。
   * 查询自己会被服务器拒绝（M_INVALID_PARAM），调用方需排除
   */
  async getMutualRooms(userId: string): Promise<MutualRoomsResponse> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    let joined: string[] = []
    let count = 0
    let from: string | undefined
    // 每页最多 1000 间，5 页保险上限足够任何真实账号
    for (let page = 0; page < 5; page++) {
      const res = await apiGetMutualRooms(
        session.homeserver,
        session.accessToken,
        userId,
        from,
      )
      joined = joined.concat(res.joined)
      count = res.count
      if (!res.next_batch) break
      from = res.next_batch
    }
    return { joined, count }
  }

  /**
   * 修改密码第一步：提交新密码拿 UIA 挑战。
   * flows 含 m.login.password = 有密码账号；含 m.login.sso = 绑定了认证源。
   * 返回 null = 服务器未要求验证直接成功（罕见）
   */
  async getChangePasswordChallenge(newPassword: string): Promise<UiaaChallenge | null> {
    const session = this.session.value
    if (!session) return null
    return apiChangePasswordChallenge(session.homeserver, session.accessToken, newPassword)
  }

  /** 修改密码（密码验证路径）：旧密码完成 UIA，不登出其它设备 */
  async changePasswordWithPassword(
    challengeSession: string,
    oldPassword: string,
    newPassword: string,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiChangePasswordWithPassword(
      session.homeserver,
      session.accessToken,
      session.userId,
      challengeSession,
      oldPassword,
      newPassword,
    )
  }

  /** 修改密码（SSO 验证路径）：fallback 页完成二次认证后带 session 确认提交 */
  async changePasswordConfirmSession(
    challengeSession: string,
    newPassword: string,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiChangePasswordConfirmSession(
      session.homeserver,
      session.accessToken,
      challengeSession,
      newPassword,
    )
  }

  /** UIA SSO 二次认证 fallback 页地址（新标签页打开，完成后回来确认） */
  buildUiaaSsoFallbackUrl(challengeSession: string): string {
    const session = this.session.value
    if (!session) return ''
    return `${session.homeserver}/_matrix/client/v3/auth/m.login.sso/fallback/web?session=${encodeURIComponent(challengeSession)}`
  }

  /**
   * 扫码登录（MSC4108）：已登录会话申请一次性登录票据（MSC3882，UIA）。
   * 不带 auth：直接拿票据，或返回 UIA 挑战（密码 / SSO 路径由 flows 判定）；
   * 带 auth：完成验证换票据。
   */
  async requestLoginToken(
    auth?: Record<string, unknown>,
  ): Promise<import('./types').LoginTokenOutcome> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    return apiRequestLoginToken(session.homeserver, session.accessToken, auth)
  }

  /** 已登录设备列表 */
  async listDevices(): Promise<DeviceInfo[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiListDevices(session.homeserver, session.accessToken)
    return res.devices ?? []
  }

  /** 下线指定设备 */
  async logoutDevice(deviceId: string, password: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiLogoutDevice(
      session.homeserver,
      session.accessToken,
      session.userId,
      password,
      deviceId,
    )
  }

  /** 给设备改显示名（无需 UIA） */
  async renameDevice(deviceId: string, displayName: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiUpdateDevice(session.homeserver, session.accessToken, deviceId, displayName)
  }

  // ---------- 邮箱绑定（3pid） ----------

  /** 已绑定的邮箱列表 */
  async listEmails(): Promise<ThreepidInfo[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiListThreepids(session.homeserver, session.accessToken)
    return (res.threepids ?? []).filter((t) => t.medium === 'email')
  }

  /**
   * 给邮箱发验证邮件，返回 { sid, clientSecret }：
   * 验证是邮件里的 magic link（服务器侧完成），客户端持有 secret 等 sid 兑现
   */
  async requestEmailToken(email: string): Promise<{ sid: string; clientSecret: string }> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const clientSecret = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
    const res = await apiRequestEmailToken(
      session.homeserver,
      session.accessToken,
      email,
      clientSecret,
      1,
    )
    return { sid: res.sid, clientSecret }
  }

  /**
   * 绑定邮箱第一步：拿 UIA 挑战（flows 判定密码 / SSO 路径）。
   * 返回 null = 未要求验证直接成功（罕见）
   */
  async getEmailBindChallenge(sid: string, clientSecret: string): Promise<UiaaChallenge | null> {
    const session = this.session.value
    if (!session) return null
    return apiAddThreepidChallenge(session.homeserver, session.accessToken, sid, clientSecret)
  }

  /** 绑定邮箱（密码验证路径）：m.login.password 完成 UIA */
  async confirmEmailWithPassword(
    challengeSession: string,
    password: string,
    sid: string,
    clientSecret: string,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiAddThreepidWithPassword(
      session.homeserver,
      session.accessToken,
      session.userId,
      challengeSession,
      password,
      sid,
      clientSecret,
    )
  }

  /** 绑定邮箱（SSO 验证路径）：fallback 页完成二次认证后带 session 确认提交 */
  async confirmEmailSsoSession(
    challengeSession: string,
    sid: string,
    clientSecret: string,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiAddThreepidConfirmSession(
      session.homeserver,
      session.accessToken,
      challengeSession,
      sid,
      clientSecret,
    )
  }

  /** 解绑邮箱（无需 UIA） */
  async removeEmail(address: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiDeleteThreepid(session.homeserver, session.accessToken, 'email', address)
  }

  // ---------- 同步循环 ----------

  start(): void {
    if (this.abort || !this.session.value) return
    this.startHeartbeat()
    this.abort = new AbortController()
    // 会话恢复（页面刷新）路径也补拉版本、能力集与个人资料（昵称/头像）
    void this.loadServerVersions()
    void this.loadServerCapabilities()
    void this.loadProfile()
    // 先做 whoami 会话校验（token 失效/归属不符时刷新或登出），通过后再进同步循环，
    // 避免与 sync 首个 401 的 tryRefreshToken 并发造成 refresh token 二次轮换失败
    void this.validateSession().then(() => {
      const signal = this.abort?.signal
      if (signal && !signal.aborted && this.session.value) this.syncLoop(signal)
    })
  }

  stop(): void {
    this.abort?.abort()
    this.abort = null
    this.requestAbort = null
    this.connection.value = 'offline'
  }

  /**
   * 心跳（常驻，幂等）：每 SNOOZE_TICK_MS 刷新倒计时时钟；
   * 暂停提醒到期自动关闭勿扰（.m.rule.master），网络失败保留下次重试
   */
  private startHeartbeat(): void {
    if (this.heartbeatRunning) return
    this.heartbeatRunning = true
    setInterval(() => {
      this.nowTick.value = Date.now()
      this.expireRoomMutes()
      const until = this.snoozeUntil.value
      if (until !== null && this.nowTick.value >= until) {
        // 暂停到期：处于定时勿扰时段时只清暂停标记（勿扰由时段接管），否则自动关勿扰
        if (this.inDndScheduleWindow()) this.clearSnooze()
        else {
          void this.setDndEnabled(false).catch(() => {
            /* ignore */
          })
        }
        return
      }
      this.evaluateDndSchedule()
    }, SNOOZE_TICK_MS)
  }

  /** 中断挂起中的 sync 长轮询，让循环立即重拉（join/invite/leave 等操作即时生效） */
  pokeSync(): void {
    this.requestAbort?.abort()
  }

  /** 手动重新同步：清空本地房间与同步位点，从头全量拉取 */
  resync(): void {
    if (!this.session.value) return
    this.stop()
    this.clearRooms()
    this.connection.value = 'connecting'
    this.start()
  }

  /**
   * MSC2918：用 refresh token 换新 access token
   * 原地更新会话字段（syncLoop 循环条件依赖同一对象引用）并重新持久化
   */
  private async tryRefreshToken(): Promise<boolean> {
    const session = this.session.value
    if (!session?.refreshToken) return false
    try {
      const res = await apiRefreshToken(session.homeserver, session.refreshToken)
      session.accessToken = res.access_token
      if (res.refresh_token) session.refreshToken = res.refresh_token
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session))
      return true
    } catch {
      return false
    }
  }

  /**
   * 会话校验：whoami 验证 access token 仍然有效且归属本地会话的用户。
   * - 401（token 失效）→ 尝试 refresh（MSC2918），换不回来登出回登录页
   * - 归属不符（本地残留了别的账号 token）→ 同样按失效处理
   * - 其他错误（网络抖动等）→ 不处理，交给 sync 循环既有的重试/401 逻辑
   */
  private async validateSession(): Promise<void> {
    const session = this.session.value
    if (!session) return
    let stale = false
    try {
      const res = await apiWhoami(session.homeserver, session.accessToken)
      stale = res.user_id !== session.userId
    } catch (error) {
      stale = error instanceof MatrixApiError && error.status === 401
    }
    if (!stale) return
    const refreshed = await this.tryRefreshToken()
    if (!refreshed) await this.logout()
  }

  private async syncLoop(signal: AbortSignal): Promise<void> {
    const session = this.session.value
    if (!session) return
    let backoff = 2000
    while (!signal.aborted && this.session.value === session) {
      const reqCtrl = new AbortController()
      this.requestAbort = reqCtrl
      const onOuterAbort = (): void => reqCtrl.abort()
      signal.addEventListener('abort', onOuterAbort, { once: true })
      const hadSince = this.sinceToken !== null
      try {
        this.connection.value = hadSince ? 'syncing' : 'connecting'
        const filter = this.filterEnabled
          ? buildSyncFilter(this.lightSync ? LIGHT_SYNC_TIMELINE_LIMIT : chatConfig.timelineLimit)
          : null
        const res = await apiSync(
          session.homeserver,
          session.accessToken,
          this.sinceToken ?? undefined,
          filter,
          chatConfig.syncTimeoutMs,
          reqCtrl.signal,
          this.syncSetPresence(),
        )
        this.sinceToken = res.next_batch
        this.processSync(res, hadSince)
        this.initialSyncDone.value = true
        this.connection.value = 'syncing'
        this.syncError.value = ''
        this.initialFailures = 0
        backoff = 2000
      } catch (error) {
        if (signal.aborted) break
        // access token 失效：持 refresh token 时静默换新（MSC2918），换不回来才登出
        if (error instanceof MatrixApiError && error.status === 401) {
          const refreshed = await this.tryRefreshToken()
          if (refreshed) continue
          await this.logout()
          return
        }
        // pokeSync 打断的请求：立即重试
        if (reqCtrl.signal.aborted) continue
        // 增量同步位点失效（服务器重启/数据重置）：丢弃 since，回退全量同步
        if (
          hadSince &&
          error instanceof MatrixApiError &&
          (error.status === 400 || error.status === 404)
        ) {
          this.sinceToken = null
          this.syncError.value = '同步进度已过期，正在重新拉取…'
          continue
        }
        // 初始同步被服务器拒绝：可能是 filter 不兼容，降级去掉 filter 重试
        if (
          !hadSince &&
          error instanceof MatrixApiError &&
          error.status === 400 &&
          this.filterEnabled
        ) {
          this.filterEnabled = false
          continue
        }
        // 服务器响应慢：初始同步连续失败时切换轻量过滤器（更小的 timeline limit）
        if (!hadSince) {
          this.initialFailures += 1
          if (this.initialFailures >= 2) this.lightSync = true
        }
        this.syncError.value = error instanceof MatrixApiError ? error.message : '连接服务器失败'
        this.connection.value = 'offline'
        await delay(backoff, signal)
        backoff = Math.min(backoff * 2, 15000)
      } finally {
        signal.removeEventListener('abort', onOuterAbort)
        if (this.requestAbort === reqCtrl) this.requestAbort = null
      }
    }
  }

  private processSync(res: SyncResponse, notifyIncoming = false): void {
    // 账号数据：m.direct 私聊标记、m.ignored_user_list 忽略列表、m.push_rules 免打扰
    for (const ev of res.account_data?.events ?? []) {
      if (ev.type === 'm.direct') this.applyDirectData(ev.content)
      if (ev.type === 'm.ignored_user_list') this.applyIgnoredUserList(ev.content)
      if (ev.type === 'm.push_rules') this.applyPushRules(ev.content)
      if (ev.type === 'im.somoe.recent_reacts') this.applyRecentReactions(ev.content)
      if (ev.type === BOOKMARKS_ACCOUNT_DATA_TYPE) this.applyBookmarks(ev.content)
      if (ev.type === MY_STICKERS_ACCOUNT_DATA_TYPE) this.applyMyStickers(ev.content)
      if (ev.type === QUICK_PHRASES_ACCOUNT_DATA_TYPE) this.applyQuickPhrases(ev.content)
    }
    // 在线状态
    for (const ev of res.presence?.events ?? []) {
      const presence = readString(ev.content['presence'])
      if (presence !== 'online' && presence !== 'offline' && presence !== 'unavailable') continue
      this.presences.set(ev.sender, {
        presence,
        lastActiveAgo: readNumber(ev.content['last_active_ago']),
        statusMsg: readString(ev.content['status_msg']),
        currentlyActive: ev.content['currently_active'] === true,
      })
    }
    const joined = res.rooms?.join ?? {}
    for (const [roomId, data] of Object.entries(joined)) {
      const room = this.ensureRoom(roomId)
      // 邀请被接受后：房间进入 join 分区（敲门被直接通过后同样）
      if (room.membershipState === 'invite' || room.membershipState === 'knock') {
        room.membershipState = 'join'
      }
      for (const ev of data.state?.events ?? []) this.applyStateEvent(room, ev)
      if (data.summary) {
        room.heroIds = data.summary['m.heroes'] ?? room.heroIds
        room.joinedCount = data.summary['m.joined_member_count'] ?? room.joinedCount
      }
      if (data.timeline?.prev_batch && !room.prevBatch) {
        room.prevBatch = data.timeline.prev_batch
      }
      for (const ev of data.timeline?.events ?? []) {
        this.applyTimelineEvent(room, ev)
        // 增量同步的新消息：满足条件时弹浏览器桌面通知 / 播放提示音
        if (notifyIncoming) {
          this.maybeNotify(room, ev)
          this.maybePlayNotifySound(room, ev)
        }
      }
      // 正在看这个房间且页面可见：新到事件视为已看，立即上报已读，
      // 避免人还在房里（如翻历史未到底部）未读却越积越多、切走后列表与标题冒出 99+
      if (
        data.timeline?.events?.length &&
        this.activeRoomId.value === roomId &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible'
      ) {
        this.acknowledgeRoom(roomId)
      }
      for (const ev of data.ephemeral?.events ?? []) this.applyEphemeral(room, ev)
      // 房间级账号数据：m.favourite 置顶标签、m.fully_read 已读位置、云端草稿等
      for (const ev of data.account_data?.events ?? []) {
        if (ev.type === 'm.tag') {
          const tags = ev.content['tags']
          room.pinned = isRecord(tags) && tags['m.favourite'] !== undefined
          room.lowPriority = isRecord(tags) && tags['m.lowpriority'] !== undefined
          room.userTags = isRecord(tags)
            ? Object.keys(tags).filter((k) => k.startsWith('u.')).sort()
            : []
        }
        if (ev.type === 'm.fully_read') {
          const markerId = readString(ev.content['event_id'])
          if (markerId) room.fullyReadEventId = markerId
        }
        if (ev.type === DRAFT_ACCOUNT_DATA_TYPE) {
          room.draftText = readString(ev.content['draft']) ?? ''
        }
        if (ev.type === NOTE_ACCOUNT_DATA_TYPE) {
          room.noteText = readString(ev.content['note']) ?? ''
        }
      }
      // 防回写守卫：刚上报已读后的短时间内忽略服务端回传的旧计数（回执还没处理完的竞态）
      if (data.unread_notifications && Date.now() >= room.ackGuardUntil) {
        room.notificationCount =
          data.unread_notifications.notification_count ?? room.notificationCount
        room.highlightCount = data.unread_notifications.highlight_count ?? room.highlightCount
      }
    }
    const invited = res.rooms?.invite ?? {}
    for (const [roomId, data] of Object.entries(invited)) {
      this.applyInviteRoom(roomId, data)
    }
    // 敲门中的房间（MSC2403）
    const knocked = res.rooms?.knock ?? {}
    for (const [roomId, data] of Object.entries(knocked)) {
      this.applyKnockRoom(roomId, data)
    }
    const left = res.rooms?.leave ?? {}
    for (const roomId of Object.keys(left)) {
      this.removeRoom(roomId)
    }
    // 房间可能在 m.direct 之后才创建：补打一次私聊标记
    this.applyDirectToRooms()
  }

  private removeRoom(roomId: string): void {
    this.rooms.delete(roomId)
    if (this.activeRoomId.value === roomId) this.activeRoomId.value = null
  }

  private applyInviteRoom(roomId: string, data: SyncInvitedRoom): void {
    const room = this.ensureRoom(roomId)
    room.membershipState = 'invite'
    const events = data.invite_state?.events ?? []
    if (!room.inviterId) {
      for (const ev of events) {
        if (ev.type === 'm.room.member' && ev.state_key === this.me.value) {
          if (readString(ev.content['membership']) === 'invite') room.inviterId = ev.sender
          if (ev.content['is_direct'] === true) {
            room.isDirect = true
            if (!room.directPeerId) room.directPeerId = ev.sender
          }
        }
      }
    }
    for (const ev of events) {
      if (ev.state_key === undefined) continue
      this.applyStateEvent(room, ev)
    }
    if (!room.lastActivityTs) room.lastActivityTs = Date.now()
  }

  /** 敲门中的房间：knock_state 是裁剪过的状态事件（含敲门者自己的 member 事件） */
  private applyKnockRoom(roomId: string, data: SyncKnockedRoom): void {
    const room = this.ensureRoom(roomId)
    room.membershipState = 'knock'
    for (const ev of data.knock_state?.events ?? []) {
      if (ev.state_key === undefined) continue
      this.applyStateEvent(room, ev)
    }
    if (!room.lastActivityTs) room.lastActivityTs = Date.now()
  }

  private applyDirectData(content: Record<string, unknown>): void {
    const map: Record<string, string[]> = {}
    for (const [peerId, roomIds] of Object.entries(content)) {
      if (!Array.isArray(roomIds)) continue
      map[peerId] = roomIds.filter((r): r is string => typeof r === 'string')
    }
    this.lastDirectMap = map
    this.applyDirectToRooms()
  }

  private applyDirectToRooms(): void {
    for (const [peerId, roomIds] of Object.entries(this.lastDirectMap)) {
      for (const roomId of roomIds) {
        const room = this.rooms.get(roomId)
        if (room) {
          room.isDirect = true
          if (!room.directPeerId) room.directPeerId = peerId
        }
      }
    }
  }

  /** 解析 m.ignored_user_list 账号数据（content.ignored 是 map，键为被忽略的用户） */
  private applyIgnoredUserList(content: Record<string, unknown>): void {
    const ignored = content['ignored']
    this.ignoredUsers.clear()
    if (isRecord(ignored)) {
      for (const userId of Object.keys(ignored)) this.ignoredUsers.add(userId)
    }
  }

  /** 忽略 / 取消忽略某用户（乐观更新，失败回滚；忽略后服务器会过滤对方的新事件） */
  async toggleIgnoreUser(userId: string, ignore: boolean): Promise<void> {
    const session = this.session.value
    if (!session || userId === this.me.value) return
    if (this.ignoredUsers.has(userId) === ignore) return
    if (ignore) this.ignoredUsers.add(userId)
    else this.ignoredUsers.delete(userId)
    const ignored: Record<string, Record<string, never>> = {}
    for (const id of this.ignoredUsers) ignored[id] = {}
    try {
      await apiSetAccountData(
        session.homeserver,
        session.accessToken,
        session.userId,
        'm.ignored_user_list',
        { ignored },
      )
    } catch {
      if (ignore) this.ignoredUsers.delete(userId)
      else this.ignoredUsers.add(userId)
    }
  }

  /**
   * 解析 im.somoe.recent_reacts 账号数据（{ reactions: string[] }）：
   * 最近使用的表情反应，多端经 sync 云同步。
   * 只保留纯 emoji——图片回应（mxc://）、自定义表情（:shortcode:）、颜文字不入快捷行。
   */
  private applyRecentReactions(content: Record<string, unknown>): void {
    const list = readStringArray(content['reactions'])
    this.recentReactions.value = list.filter(isPlainEmojiKey).slice(0, RECENT_REACTIONS_MAX)
  }

  /** 表情回应后记录「最近使用」（unshift 去重、截断、乐观写账号数据；仅纯 emoji） */
  private recordRecentReaction(key: string): void {
    if (!key || !isPlainEmojiKey(key)) return
    const next = [key, ...this.recentReactions.value.filter((k) => k !== key)].slice(
      0,
      RECENT_REACTIONS_MAX,
    )
    if (next.join('\n') === this.recentReactions.value.join('\n')) return
    this.recentReactions.value = next
    const session = this.session.value
    if (!session) return
    void apiSetAccountData(
      session.homeserver,
      session.accessToken,
      session.userId,
      'im.somoe.recent_reacts',
      { reactions: next },
    ).catch(() => {})
  }

  /**
   * 解析 im.somoe.quick_phrases 账号数据（{ phrases: string[] }）：
   * 输入框快捷常用语，多端经 sync 云同步。
   */
  private applyQuickPhrases(content: Record<string, unknown>): void {
    const list = readStringArray(content['phrases'])
    this.quickPhrases.value = list.slice(0, QUICK_PHRASES_MAX)
  }

  /** 增删快捷常用语：更新本地 + 乐观写账号数据（多端 sync 同步） */
  saveQuickPhrases(phrases: string[]): void {
    const next = phrases
      .map((p) => p.trim())
      .filter((p) => p.length > 0)
      .slice(0, QUICK_PHRASES_MAX)
    if (next.join('\n') === this.quickPhrases.value.join('\n')) return
    this.quickPhrases.value = next
    const session = this.session.value
    if (!session) return
    void apiSetAccountData(
      session.homeserver,
      session.accessToken,
      session.userId,
      QUICK_PHRASES_ACCOUNT_DATA_TYPE,
      { phrases: next },
    ).catch(() => {})
  }

  /**
   * 解析 im.somoe.bookmarks 账号数据（{ items: BookmarkEntry[] }）：
   * 收藏的消息，多端经 sync 云同步。
   */
  private applyBookmarks(content: Record<string, unknown>): void {
    const raw = content['items']
    if (!Array.isArray(raw)) return
    const items: BookmarkEntry[] = []
    for (const r of raw) {
      if (!isRecord(r)) continue
      const roomId = readString(r['roomId'])
      const eventId = readString(r['eventId'])
      if (!roomId || !eventId) continue
      items.push({
        roomId,
        eventId,
        addedAt: typeof r['addedAt'] === 'number' ? r['addedAt'] : 0,
        preview: readString(r['preview']) ?? '',
        senderName: readString(r['senderName']) ?? '',
      })
    }
    this.bookmarks.value = items.slice(0, BOOKMARKS_MAX)
  }

  /**
   * 解析 im.somoe.my_stickers 账号数据（{ stickers: MyStickerEntry[] }）：
   * 个人自定义贴纸，多端经 sync 云同步。
   */
  private applyMyStickers(content: Record<string, unknown>): void {
    const raw = content['stickers']
    if (!Array.isArray(raw)) return
    const items: MyStickerEntry[] = []
    for (const r of raw) {
      if (!isRecord(r)) continue
      const mxc = readString(r['mxc'])
      const name = readString(r['name'])
      if (!mxc || !name) continue
      items.push({
        mxc,
        name,
        w: readNumber(r['w']) ?? 256,
        h: readNumber(r['h']) ?? 256,
        size: readNumber(r['size']) ?? 0,
        mimetype: readString(r['mimetype']) ?? 'image/png',
        addedAt: readNumber(r['addedAt']) ?? 0,
      })
    }
    this.myStickers.value = items.slice(0, MY_STICKERS_MAX)
  }

  /**
   * 解析 m.push_rules 账号数据，重建通知偏好状态：
   * - mutedRooms：room 级规则（rule_id = 房间 id）actions 不含 notify 即视为静音
   * - dnd（.m.rule.master）、@我（.m.rule.is_user_mention）、@room（.m.rule.is_room_mention）、
   *   邀请（.m.rule.invite_for_me）、关键字（content 规则）
   * - 旧版提及规则（contains_display_name/roomnotif 等）已被服务器按 MSC4210 隐藏，不解析
   */
  private applyPushRules(content: Record<string, unknown>): void {
    const global = content['global']
    this.mutedRooms.clear()
    this.keywordRules.value = []
    if (!isRecord(global)) return
    const parseRules = (kind: string): Record<string, unknown>[] => {
      const list = global[kind]
      if (!Array.isArray(list)) return []
      return list.filter((r): r is Record<string, unknown> => isRecord(r))
    }
    for (const rule of parseRules('room')) {
      const ruleId = readString(rule['rule_id'])
      if (!ruleId) continue
      const actions = rule['actions']
      const hasNotify = Array.isArray(actions) && actions.some((a) => a === 'notify')
      if (!hasNotify) this.mutedRooms.add(ruleId)
    }
    const findRule = (
      kind: string,
      ruleId: string,
    ): Record<string, unknown> | undefined =>
      parseRules(kind).find((r) => readString(r['rule_id']) === ruleId)
    this.dndEnabled.value = findRule('override', '.m.rule.master')?.['enabled'] === true
    this.userMentionNotifyEnabled.value =
      findRule('override', '.m.rule.is_user_mention')?.['enabled'] !== false
    this.roomMentionNotifyEnabled.value =
      findRule('override', '.m.rule.is_room_mention')?.['enabled'] !== false
    // invite_for_me：规范归 underride，Tuwunel/ruma 实际放 override —— 按实际位置记录 kind
    const inviteRule =
      findRule('underride', '.m.rule.invite_for_me') ?? findRule('override', '.m.rule.invite_for_me')
    this.inviteRuleKind = findRule('underride', '.m.rule.invite_for_me') ? 'underride' : 'override'
    this.inviteNotifyEnabled.value = inviteRule?.['enabled'] !== false
    const keywords: KeywordPushRule[] = []
    for (const rule of parseRules('content')) {
      const ruleId = readString(rule['rule_id'])
      const pattern = readString(rule['pattern'])
      if (!ruleId || !pattern) continue
      keywords.push({ ruleId, pattern, enabled: rule['enabled'] !== false })
    }
    this.keywordRules.value = keywords
  }

  /** 修改单条通知规则启停（乐观更新，失败回滚） */
  private async setRuleEnabled(
    kind: 'override' | 'underride' | 'content' | 'room' | 'sender',
    ruleId: string,
    enabled: boolean,
    rollback: () => void,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    try {
      await apiSetPushRuleEnabled(session.homeserver, session.accessToken, kind, ruleId, enabled)
    } catch (error) {
      rollback()
      throw error
    }
  }

  /** 勿扰模式总开关（.m.rule.master；开启后所有提醒静音）。手动关闭 = 放弃暂停中的快捷档 */
  async setDndEnabled(enabled: boolean): Promise<void> {
    if (this.dndEnabled.value === enabled) return
    const old = this.dndEnabled.value
    this.dndEnabled.value = enabled
    await this.setRuleEnabled('override', '.m.rule.master', enabled, () => {
      this.dndEnabled.value = old
    })
    if (!enabled) this.clearSnooze()
  }

  /** 暂停提醒一段时间（快捷勿扰：记录到期时间戳并开启勿扰） */
  async setSnooze(ms: number): Promise<void> {
    const until = Date.now() + ms
    this.snoozeUntil.value = until
    localStorage.setItem(SNOOZE_UNTIL_KEY, String(until))
    await this.setDndEnabled(true)
  }

  /** 取消暂停提醒（清除到期时间；勿扰开关状态本身不动） */
  clearSnooze(): void {
    if (this.snoozeUntil.value === null && localStorage.getItem(SNOOZE_UNTIL_KEY) === null) return
    this.snoozeUntil.value = null
    localStorage.removeItem(SNOOZE_UNTIL_KEY)
  }

  /** 是否处于定时勿扰时段内（未配置/未启用/起止相同 = 恒 false；支持跨午夜） */
  private inDndScheduleWindow(): boolean {
    const s = this.dndSchedule.value
    if (!s || !s.enabled || s.start === s.end) return false
    const now = new Date()
    const cur = now.getHours() * 60 + now.getMinutes()
    const toMin = (t: string): number => {
      const [h, m] = t.split(':').map(Number)
      return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
    }
    const startMin = toMin(s.start)
    const endMin = toMin(s.end)
    return startMin < endMin ? cur >= startMin && cur < endMin : cur >= startMin || cur < endMin
  }

  /** 上个心跳是否在定时勿扰时段内（跨越边界才触发动作，时段内手动关勿扰不重开） */
  private lastInDndWindow = false

  /**
   * 定时勿扰评估（心跳驱动）：进入时段自动开勿扰；退出时段自动关
   * （暂停提醒未到期时不关，由暂停到期逻辑接管；用户已手动关闭则不动）
   */
  private evaluateDndSchedule(): void {
    const inWindow = this.inDndScheduleWindow()
    const wasIn = this.lastInDndWindow
    this.lastInDndWindow = inWindow
    if (inWindow && !wasIn && !this.dndEnabled.value) {
      void this.setDndEnabled(true).catch(() => {
        this.lastInDndWindow = false
      })
    } else if (!inWindow && wasIn && this.dndEnabled.value && this.snoozeUntil.value === null) {
      void this.setDndEnabled(false).catch(() => {
        this.lastInDndWindow = true
      })
    }
  }

  /** 保存/更新定时勿扰时段（null = 清除配置） */
  setDndSchedule(schedule: DndSchedule | null): void {
    this.dndSchedule.value = schedule
    if (schedule) localStorage.setItem(DND_SCHEDULE_KEY, JSON.stringify(schedule))
    else localStorage.removeItem(DND_SCHEDULE_KEY)
    this.lastInDndWindow = false
    this.evaluateDndSchedule()
  }

  /** @我 提醒开关（.m.rule.is_user_mention，MSC3952） */
  async setUserMentionNotify(enabled: boolean): Promise<void> {
    if (this.userMentionNotifyEnabled.value === enabled) return
    const old = this.userMentionNotifyEnabled.value
    this.userMentionNotifyEnabled.value = enabled
    await this.setRuleEnabled('override', '.m.rule.is_user_mention', enabled, () => {
      this.userMentionNotifyEnabled.value = old
    })
  }

  /** @全体成员 提醒开关（.m.rule.is_room_mention，MSC3952） */
  async setRoomMentionNotify(enabled: boolean): Promise<void> {
    if (this.roomMentionNotifyEnabled.value === enabled) return
    const old = this.roomMentionNotifyEnabled.value
    this.roomMentionNotifyEnabled.value = enabled
    await this.setRuleEnabled('override', '.m.rule.is_room_mention', enabled, () => {
      this.roomMentionNotifyEnabled.value = old
    })
  }

  /** 新邀请提醒开关（.m.rule.invite_for_me；kind 依服务器实际位置而定） */
  async setInviteNotify(enabled: boolean): Promise<void> {
    if (this.inviteNotifyEnabled.value === enabled) return
    const old = this.inviteNotifyEnabled.value
    this.inviteNotifyEnabled.value = enabled
    await this.setRuleEnabled(this.inviteRuleKind, '.m.rule.invite_for_me', enabled, () => {
      this.inviteNotifyEnabled.value = old
    })
  }

  /** 新增关键字提醒（content 规则，命中消息正文即提醒；乐观更新，失败回滚） */
  async addKeywordRule(pattern: string): Promise<void> {
    const session = this.session.value
    const trimmed = pattern.trim()
    if (!session || !trimmed) return
    if (this.keywordRules.value.some((r) => r.pattern === trimmed)) return
    // 规则 id 只允许安全字符：非法字符折叠为 -，加短哈希防碰撞
    const slug = trimmed.replace(/[^a-zA-Z0-9_.-]+/g, '-').slice(0, 48)
    let hash = 5381
    for (let i = 0; i < trimmed.length; i += 1) hash = ((hash * 33) ^ trimmed.charCodeAt(i)) >>> 0
    const ruleId = `word_${slug}_${hash.toString(36)}`
    const optimistic: KeywordPushRule = { ruleId, pattern: trimmed, enabled: true }
    this.keywordRules.value = [...this.keywordRules.value, optimistic]
    try {
      await apiSetKeywordPushRule(session.homeserver, session.accessToken, ruleId, trimmed)
    } catch (error) {
      this.keywordRules.value = this.keywordRules.value.filter((r) => r.ruleId !== ruleId)
      throw error
    }
  }

  /** 删除关键字提醒 */
  async removeKeywordRule(ruleId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    const old = this.keywordRules.value
    if (!old.some((r) => r.ruleId === ruleId)) return
    this.keywordRules.value = old.filter((r) => r.ruleId !== ruleId)
    try {
      await apiDeleteKeywordPushRule(session.homeserver, session.accessToken, ruleId)
    } catch (error) {
      this.keywordRules.value = old
      throw error
    }
  }

  /** 启停单条关键字提醒 */
  async toggleKeywordRule(ruleId: string, enabled: boolean): Promise<void> {
    const target = this.keywordRules.value.find((r) => r.ruleId === ruleId)
    if (!target || target.enabled === enabled) return
    const old = this.keywordRules.value
    this.keywordRules.value = old.map((r) => (r.ruleId === ruleId ? { ...r, enabled } : r))
    await this.setRuleEnabled('content', ruleId, enabled, () => {
      this.keywordRules.value = old
    })
  }

  /**
   * 免打扰 / 取消免打扰（room 级 push rule，乐观更新失败回滚；服务端不再为新消息计数）。
   * until 传入时为临时静音：到点由心跳自动解除（本地到期表持久化，重载不丢）。
   */
  async toggleMuteRoom(roomId: string, mute: boolean, until?: number): Promise<void> {
    const session = this.session.value
    if (!session) return
    if (this.mutedRooms.has(roomId) === mute) {
      // 已是目标状态：临时静音续期（重选时长）也要更新到期表
      if (mute && until !== undefined) this.setRoomMuteUntil(roomId, until)
      return
    }
    if (mute) this.mutedRooms.add(roomId)
    else this.mutedRooms.delete(roomId)
    try {
      if (mute) {
        await apiSetRoomPushRule(session.homeserver, session.accessToken, roomId, [])
      } else {
        await apiDeleteRoomPushRule(session.homeserver, session.accessToken, roomId)
      }
    } catch (error) {
      if (mute) this.mutedRooms.delete(roomId)
      else this.mutedRooms.add(roomId)
      throw error
    }
    // 服务器侧成功后再落到期表：临时静音记录 / 取消静音清记录
    if (mute) this.setRoomMuteUntil(roomId, until ?? null)
    else this.setRoomMuteUntil(roomId, null)
  }

  /** 写/清单房临时静音到期时间并持久化（null = 清除） */
  private setRoomMuteUntil(roomId: string, until: number | null): void {
    if (until === null) this.roomMuteUntil.delete(roomId)
    else this.roomMuteUntil.set(roomId, until)
    localStorage.setItem(
      ROOM_MUTE_UNTIL_KEY,
      JSON.stringify([...this.roomMuteUntil.entries()]),
    )
  }

  /** 心跳里检查临时静音到期：到点自动解除（网络失败保留下次重试） */
  private expireRoomMutes(): void {
    const now = Date.now()
    for (const [roomId, until] of [...this.roomMuteUntil.entries()]) {
      if (now >= until) {
        this.setRoomMuteUntil(roomId, null)
        void this.toggleMuteRoom(roomId, false).catch(() => {
          /* ignore：下次心跳重试前先把到期标记清掉，失败则重新静音由用户手动处理 */
        })
      }
    }
  }

  private ensureRoom(roomId: string): ChatRoom {
    let room = this.rooms.get(roomId)
    if (!room) {
      room = {
        roomId,
        membershipState: 'join',
        isDirect: false,
        encrypted: false,
        pinned: false,
        lowPriority: false,
        userTags: [],
        members: new Map(),
        heroIds: [],
        joinedCount: 0,
        timeline: [],
        pollEvents: [],
        reactions: new Map(),
        roomEmotePacks: new Map(),
        imagePackStates: new Map(),
        reactionIndex: new Map(),
        redactedIds: new Set(),
        redactedBy: new Map(),
        redactReasons: new Map(),
        edits: new Map(),
        orphanEvents: new Map(),
        threads: new Map(),
        threadMessages: new Map(),
        readReceipts: new Map(),
        fullyReadEventId: null,
        draftText: null,
        noteText: null,
        unreadMarkerEventId: null,
        lastPreviewEvent: null,
        spaceChildren: new Map(),
        pinnedEventIds: [],
        prevBatch: undefined,
        historyExhausted: false,
        contextJumped: false,
        notificationCount: 0,
        highlightCount: 0,
        ackGuardUntil: 0,
        typingUsers: [],
        lastActivityTs: 0,
      }
      this.rooms.set(roomId, room)
    }
    return room
  }

  private applyStateEvent(room: ChatRoom, ev: MatrixEvent): void {
    switch (ev.type) {
      case 'm.room.name':
        room.nameOverride = readString(ev.content['name']) ?? room.nameOverride
        break
      case 'm.room.avatar':
        room.avatarMxc = readString(ev.content['url']) ?? room.avatarMxc
        break
      case 'm.room.canonical_alias':
        room.canonicalAlias = readString(ev.content['alias']) ?? room.canonicalAlias
        break
      case 'm.room.topic':
        room.topic = readString(ev.content['topic']) ?? room.topic
        break
      case 'm.room.encryption':
        room.encrypted = true
        break
      case 'm.room.join_rules':
        room.joinRule = readString(ev.content['join_rule']) ?? room.joinRule
        break
      case 'm.room.create':
        room.roomType = readString(ev.content['type'])
        room.creator = readString(ev.content['creator']) ?? ev.sender
        room.roomVersion = readString(ev.content['room_version'])
        break
      case 'm.space.child': {
        if (ev.state_key === undefined) break
        const via = readStringArray(ev.content['via'])
        if (via.length === 0) {
          // 空 content = 移除子房间
          room.spaceChildren.delete(ev.state_key)
        } else {
          const child: SpaceChild = {
            childRoomId: ev.state_key,
            via,
            order: readString(ev.content['order']),
            suggested: ev.content['suggested'] === true,
          }
          room.spaceChildren.set(ev.state_key, child)
        }
        break
      }
      case 'm.room.pinned_events':
        room.pinnedEventIds = readStringArray(ev.content['pinned'])
        break
      case 'im.ponies.room_emotes': {
        // 房间表情包（MSC2545）：{ images: { shortcode: { url, body?, info? } }, pack?: { display_name?, usage? } }
        // url 为 mxc 字符串或 { mxc, sha256 }；同时写入 imagePackStates（带包名），供表情面板显示
        const key = ev.state_key ?? ''
        const imagesRaw = ev.content['images']
        const pack = new Map<string, string>()
        const packImages = new Map<string, RoomImagePackImage>()
        if (isRecord(imagesRaw)) {
          for (const code of Object.keys(imagesRaw)) {
            const item = imagesRaw[code]
            if (!isRecord(item)) continue
            const raw = item['url']
            let mxc: string | undefined
            if (typeof raw === 'string') mxc = raw
            else if (isRecord(raw)) mxc = readString(raw['mxc'])
            if (!mxc || !mxc.startsWith('mxc://')) continue
            pack.set(code, mxc)
            const img: RoomImagePackImage = { url: mxc }
            const body = readString(item['body'])
            if (body !== undefined) img.body = body
            if (isRecord(item['info'])) img.info = item['info']
            packImages.set(code, img)
          }
        }
        if (pack.size > 0) {
          room.roomEmotePacks.set(key, pack)
          const meta = isRecord(ev.content['pack']) ? ev.content['pack'] : {}
          const usageRaw = meta['usage']
          room.imagePackStates.set(`im.ponies:${key}`, {
            packId: `im.ponies:${key}`,
            name: readString(meta['display_name']) ?? '',
            usage: Array.isArray(usageRaw)
              ? usageRaw.filter((u): u is string => typeof u === 'string')
              : [],
            images: packImages,
          })
        } else {
          room.roomEmotePacks.delete(key)
          room.imagePackStates.delete(`im.ponies:${key}`)
        }
        break
      }
      case 'm.room.image_pack':
      case 'm.image_packs': {
        // 共享表情包：正式规范 m.room.image_pack / 旧版 m.image_packs（Sorunome）
        // content: { images: { shortcode: { url, body?, info? } }, pack: { display_name?, usage? } }
        // 本站发布的大包按 im.somoe.pack_id 分包（多个 state_key），读取时按 packId 合并；
        // 规范允许空 state_key（只是普通唯一标识），这里同样接受
        const key = ev.state_key ?? ''
        const images = ev.content['images']
        const packMeta = isRecord(ev.content['pack']) ? ev.content['pack'] : {}
        const parsed = new Map<string, RoomImagePackImage>()
        if (isRecord(images)) {
          for (const code of Object.keys(images)) {
            const item = images[code]
            if (!isRecord(item)) continue
            const raw = item['url']
            let url: string | undefined
            if (typeof raw === 'string') url = raw
            else if (isRecord(raw)) url = readString(raw['mxc'])
            if (!url || !url.startsWith('mxc://')) continue
            const img: RoomImagePackImage = { url }
            const body = readString(item['body'])
            if (body !== undefined) img.body = body
            if (isRecord(item['info'])) img.info = item['info']
            parsed.set(code, img)
          }
        }
        const packId = readString(packMeta['im.somoe.pack_id']) ?? key
        if (parsed.size > 0) {
          const usageRaw = packMeta['usage']
          room.imagePackStates.set(key, {
            packId,
            name: readString(packMeta['display_name']) ?? '',
            usage: Array.isArray(usageRaw)
              ? usageRaw.filter((u): u is string => typeof u === 'string')
              : [],
            images: parsed,
          })
        } else {
          room.imagePackStates.delete(key)
        }
        break
      }
      case 'm.room.power_levels':
        room.powerLevels = ev.content
        break
      case 'm.room.member': {
        if (ev.state_key === undefined) break
        const membership = readString(ev.content['membership']) ?? 'leave'
        const member: RoomMember = {
          userId: ev.state_key,
          displayName: readString(ev.content['displayname']) ?? ev.state_key,
          avatarMxc: readString(ev.content['avatar_url']),
          membership,
        }
        room.members.set(ev.state_key, member)
        break
      }
      default:
        break
    }
  }

  /** 表情回应聚合 */
  private applyReaction(room: ChatRoom, ev: MatrixEvent): void {
    const relates = ev.content['m.relates_to']
    if (!isRecord(relates)) return
    const targetId = readString(relates['event_id'])
    const key = readString(relates['key'])
    if (!targetId || !key) return
    let byKey = room.reactions.get(targetId)
    if (!byKey) {
      byKey = new Map()
      room.reactions.set(targetId, byKey)
    }
    let entry = byKey.get(key)
    if (!entry) {
      entry = { key, senders: [], eventIds: [] }
      byKey.set(key, entry)
    }
    if (!entry.eventIds.includes(ev.event_id)) {
      entry.senders.push(ev.sender)
      entry.eventIds.push(ev.event_id)
    }
    room.reactionIndex.set(ev.event_id, { targetId, key })
  }

  /** 撤回处理：标记目标、记录操作者与理由、清理编辑与回应 */
  private applyRedaction(room: ChatRoom, ev: MatrixEvent): void {
    const targetId = readString(ev.content['redacts']) ?? ev.redacts
    if (!targetId) return
    room.redactedIds.add(targetId)
    room.redactedBy.set(targetId, ev.sender)
    const reason = readString(ev.content['reason'])
    if (reason) room.redactReasons.set(targetId, reason)
    room.edits.delete(targetId)
    // 撤回的是一条回应 → 从聚合中移除
    const pos = room.reactionIndex.get(targetId)
    if (pos) {
      room.reactionIndex.delete(targetId)
      const byKey = room.reactions.get(pos.targetId)
      const entry = byKey?.get(pos.key)
      if (byKey && entry) {
        const idx = entry.eventIds.indexOf(targetId)
        if (idx >= 0) {
          entry.eventIds.splice(idx, 1)
          entry.senders.splice(idx, 1)
        }
        if (entry.eventIds.length === 0) byKey.delete(pos.key)
      }
    }
  }

  /** 消息编辑（m.replace）：记录到 edits，返回是否为编辑事件 */
  private applyEdit(room: ChatRoom, ev: MatrixEvent): boolean {
    const relates = ev.content['m.relates_to']
    if (!isRecord(relates)) return false
    if (readString(relates['rel_type']) !== 'm.replace') return false
    const targetId = readString(relates['event_id'])
    if (!targetId) return false
    room.edits.set(targetId, ev)
    return true
  }

  /** 话题串消息入库：维护 threadMessages 缓存与 threads 聚合信息（txnId 去重本地回显） */
  private applyThreadMessage(room: ChatRoom, ev: MatrixEvent, rootId: string): void {
    if (ev.event_id === rootId) return
    const txnId = ev.unsigned?.transaction_id
    const list = room.threadMessages.get(rootId) ?? []
    if (typeof txnId === 'string') {
      const idx = list.findIndex((e) => e.unsigned?.transaction_id === txnId)
      if (idx >= 0) list.splice(idx, 1)
    }
    if (!list.some((e) => e.event_id === ev.event_id)) {
      list.push(ev)
      list.sort((a, b) => a.origin_server_ts - b.origin_server_ts)
    }
    room.threadMessages.set(rootId, list)
    const prev = room.threads.get(rootId)
    const last = list[list.length - 1]
    room.threads.set(rootId, {
      rootId,
      replyCount: list.length,
      latestEventId: last ? last.event_id : ev.event_id,
      latestTs: last ? last.origin_server_ts : ev.origin_server_ts,
      latestSender: last ? last.sender : ev.sender,
      participated: (prev?.participated ?? false) || ev.sender === this.me.value,
    })
  }

  private applyTimelineEvent(room: ChatRoom, ev: MatrixEvent, fromHistory = false, prepend = false): void {
    // 历史分页不回放状态事件，避免旧状态覆盖当前状态
    if (!fromHistory && ev.state_key !== undefined) this.applyStateEvent(room, ev)
    // 本地回显落地：同一 transaction_id 的本地事件已被服务端确认
    const txnId = ev.unsigned?.transaction_id
    if (typeof txnId === 'string') {
      const idx = room.timeline.findIndex((e) => e.unsigned?.transaction_id === txnId)
      if (idx >= 0) room.timeline.splice(idx, 1)
    }
    // 话题串记账：m.thread 关系的消息进串缓存（编辑/回应是别的 rel_type，不会命中）
    if (ev.type === 'm.room.message') {
      const threadRoot = threadRootIdOf(ev)
      if (threadRoot) this.applyThreadMessage(room, ev, threadRoot)
    }
    if (ev.type === 'm.reaction') {
      this.applyReaction(room, ev)
    } else if (ev.type === 'm.room.redaction') {
      this.applyRedaction(room, ev)
    } else if (ev.type === 'm.room.message' && this.applyEdit(room, ev)) {
      // 编辑事件不进时间线
    } else if (ev.type === 'm.poll.response' || ev.type === 'm.poll.end') {
      // 投票响应/结束：不进时间线，进 pollEvents 供 PollCard 增量聚合
      if (!room.pollEvents.some((e) => e.event_id === ev.event_id)) {
        room.pollEvents.push(ev)
      }
    } else {
      if (room.timeline.some((e) => e.event_id === ev.event_id)) return
      if (isDisplayable(ev)) {
        if (prepend) {
          // 历史分页：插到时间线头部；不裁剪（头部裁剪会立刻删掉刚插入的旧消息，尾部是实时端不能动）
          room.timeline.unshift(ev)
        } else {
          room.timeline.push(ev)
          if (room.timeline.length > chatConfig.maxRoomTimeline) {
            room.timeline.splice(0, room.timeline.length - chatConfig.maxRoomTimeline)
          }
        }
      }
    }
    if (!fromHistory) {
      if (ev.origin_server_ts > room.lastActivityTs) {
        room.lastActivityTs = ev.origin_server_ts
      }
      if (this.isPreviewable(ev)) room.lastPreviewEvent = ev
    }
  }

  /** 事件是否值得作为房间列表预览 */
  private isPreviewable(ev: MatrixEvent): boolean {
    if (ev.type === 'm.reaction' || ev.type === 'm.room.redaction') return true
    if (ev.type === 'm.room.message') return true
    return isDisplayable(ev)
  }

  private applyEphemeral(room: ChatRoom, ev: MatrixEvent): void {
    if (ev.type === 'm.typing') {
      const ids = ev.content['user_ids']
      room.typingUsers = Array.isArray(ids)
        ? ids.filter((u): u is string => typeof u === 'string')
        : []
      return
    }
    if (ev.type === 'm.receipt') {
      // content: { [eventId]: { 'm.read': { [userId]: { ts } } } }
      const me = this.me.value
      for (const [eventId, byType] of Object.entries(ev.content)) {
        if (!isRecord(byType)) continue
        const reads = byType['m.read']
        if (!isRecord(reads)) continue
        for (const [userId, info] of Object.entries(reads)) {
          if (userId === me) continue
          if (!isRecord(info)) continue
          const ts = readNumber(info['ts'])
          if (ts === undefined) continue
          room.readReceipts.set(userId, { eventId, ts })
        }
      }
    }
  }

  // ---------- 房间操作 ----------

  setActiveRoom(roomId: string | null): void {
    if (roomId) {
      // 在清未读前快照未读分隔线锚点（fully_read 位置），供 MessageList 渲染分隔线
      const room = this.rooms.get(roomId)
      if (room) {
        room.unreadMarkerEventId =
          room.notificationCount > 0 ? room.fullyReadEventId : null
      }
    }
    this.activeRoomId.value = roomId
    if (roomId) this.acknowledgeRoom(roomId)
  }

  /** 置顶 / 取消置顶房间（m.favourite 标签，乐观更新，失败回滚） */
  async togglePinRoom(roomId: string): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room || room.membershipState === 'invite') return
    const next = !room.pinned
    room.pinned = next
    try {
      if (next) {
        await apiSetTag(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          'm.favourite',
        )
      } else {
        await apiDeleteTag(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          'm.favourite',
        )
      }
    } catch {
      room.pinned = !next
    }
  }

  /** 设为低优先级 / 取消（m.lowpriority 标签，乐观更新，失败回滚；列表沉底分组） */
  async toggleLowPriority(roomId: string): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room || room.membershipState === 'invite') return
    const next = !room.lowPriority
    room.lowPriority = next
    try {
      if (next) {
        await apiSetTag(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          'm.lowpriority',
        )
      } else {
        await apiDeleteTag(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          'm.lowpriority',
        )
      }
    } catch {
      room.lowPriority = !next
    }
  }

  /** 全部房间用到的自定义分组名（u.* 标签去前缀，中文拼音序） */
  readonly allRoomTags = computed<string[]>(() => {
    const names = new Set<string>()
    for (const room of this.rooms.values()) {
      for (const t of room.userTags) names.add(t.slice(2))
    }
    return [...names].sort((a, b) => a.localeCompare(b, 'zh'))
  })

  /** 添加/移除房间自定义分组（m.tag 的 u.<name> 标签，乐观更新失败回滚） */
  async toggleRoomTag(roomId: string, name: string): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room || room.membershipState === 'invite' || name === '') return
    const tag = `u.${name}`
    const has = room.userTags.includes(tag)
    room.userTags = has
      ? room.userTags.filter((t) => t !== tag)
      : [...room.userTags, tag].sort()
    try {
      if (has) {
        await apiDeleteTag(session.homeserver, session.accessToken, session.userId, roomId, tag)
      } else {
        await apiSetTag(session.homeserver, session.accessToken, session.userId, roomId, tag)
      }
    } catch {
      room.userTags = has
        ? [...room.userTags, tag].sort()
        : room.userTags.filter((t) => t !== tag)
    }
  }

  /** 清零未读并上报已读回执 */
  acknowledgeRoom(roomId: string): void {
    const room = this.rooms.get(roomId)
    if (!room) return
    // 短期防回写窗口：期间忽略 sync 回传的旧服务端计数（回执尚在处理中的竞态）
    room.ackGuardUntil = Date.now() + 5000
    if (room.notificationCount > 0) {
      room.notificationCount = 0
      room.highlightCount = 0
    }
    const last = room.timeline[room.timeline.length - 1]
    if (!last || last.event_id.startsWith('~local.')) return
    if (!this.session.value) return
    // 隐私开关：不发已读回执时只更新私有已读标记（m.fully_read），未读分隔不受影响
    void (this.readReceiptsHidden.value
      ? apiMarkFullyRead(
          this.session.value.homeserver,
          this.session.value.accessToken,
          roomId,
          last.event_id,
        )
      : apiMarkRead(
          this.session.value.homeserver,
          this.session.value.accessToken,
          roomId,
          last.event_id,
        )
    ).catch(() => {})
  }

  /** 一键全部已读：清零所有有未读房间的计数并批量上报回执 */
  markAllRoomsRead(): void {
    for (const room of this.rooms.values()) {
      if (room.notificationCount > 0 || room.highlightCount > 0) {
        this.acknowledgeRoom(room.roomId)
      }
    }
  }

  /** 创建群聊房间 */
  async createRoom(opts: {
    name?: string
    topic?: string
    isPublic?: boolean
    /** m.room.create 的 type（如 'm.space'） */
    roomType?: string
  }): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const body: Record<string, unknown> = {
      preset: opts.isPublic ? 'public_chat' : 'private_chat',
      visibility: opts.isPublic ? 'public' : 'private',
    }
    if (opts.roomType) body.creation_content = { type: opts.roomType }
    if (opts.name) body.name = opts.name
    if (opts.topic) body.topic = opts.topic
    const res = await apiCreateRoom(session.homeserver, session.accessToken, body)
    this.pokeSync()
    return res.room_id
  }

  /** 创建空间（type = m.space 的房间，用于组织子房间树） */
  async createSpace(opts: { name: string; topic?: string; isPublic?: boolean }): Promise<string> {
    return this.createRoom({
      name: opts.name,
      topic: opts.topic,
      isPublic: opts.isPublic ?? true,
      roomType: 'm.space',
    })
  }

  /**
   * MSC2946 空间层级浏览：别名先经摘要解析成房间 ID，
   * 分页拉全层级（limit 100/页，最多 300 间防失控），返回根房间 + 平铺列表。
   */
  async getSpaceHierarchy(roomIdOrAlias: string): Promise<{
    root: SpaceHierarchyRoom
    rooms: SpaceHierarchyRoom[]
  }> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    let roomId = roomIdOrAlias.trim()
    if (roomId.startsWith('#')) {
      const summary = await apiRoomSummary(session.homeserver, session.accessToken, roomId)
      roomId = summary.room_id
    }
    const all: SpaceHierarchyRoom[] = []
    let from: string | undefined
    do {
      const page = await apiRoomHierarchy(session.homeserver, session.accessToken, roomId, {
        limit: 100,
        maxDepth: 10,
        from,
      })
      all.push(...page.rooms)
      from = page.next_batch
    } while (from && all.length < 300)
    const root = all.find((r) => r.room_id === roomId)
    if (!root) throw new MatrixApiError(404, 'M_NOT_FOUND', '空间不存在或无权浏览', {})
    return { root, rooms: all }
  }

  /** 把子房间挂进空间（m.space.child；子房间侧的 m.space.parent 尽力补发） */
  async addSpaceChild(spaceRoomId: string, childRoomIdOrAlias: string): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    let childId = childRoomIdOrAlias.trim()
    if (childId.startsWith('#')) {
      const summary = await apiRoomSummary(session.homeserver, session.accessToken, childId)
      childId = summary.room_id
    }
    const via = [this.serverNameOfSession()]
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      spaceRoomId,
      'm.space.child',
      childId,
      { via, suggested: false },
    )
    const space = this.rooms.get(spaceRoomId)
    if (space) {
      const child: SpaceChild = { childRoomId: childId, via, suggested: false }
      space.spaceChildren.set(childId, child)
    }
    // 子房间侧反向声明（非管理员/未加入会失败，不影响主链接）
    if (this.rooms.has(childId)) {
      void apiSetStateEvent(
        session.homeserver,
        session.accessToken,
        childId,
        'm.space.parent',
        spaceRoomId,
        { via },
      ).catch(() => {})
    }
    return childId
  }

  /** 把子房间移出空间（m.space.child 置空 content = 解除链接） */
  async removeSpaceChild(spaceRoomId: string, childRoomId: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      spaceRoomId,
      'm.space.child',
      childRoomId,
      {},
    )
    const space = this.rooms.get(spaceRoomId)
    if (space) space.spaceChildren.delete(childRoomId)
  }

  /** 本账号所属服务器名（userId 冒号后段），m.space.child 的 via 用 */
  private serverNameOfSession(): string {
    const userId = this.session.value?.userId ?? ''
    const idx = userId.indexOf(':')
    return idx >= 0 ? userId.slice(idx + 1) : chatConfig.defaultHomeserver
  }

  /** 发起私聊（已有私聊则复用） */
  async createDirectChat(userId: string): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const existing = (this.lastDirectMap[userId] ?? []).find((rid) => this.rooms.has(rid))
    if (existing) return existing
    const res = await apiCreateRoom(session.homeserver, session.accessToken, {
      is_direct: true,
      preset: 'trusted_private_chat',
      invite: [userId],
    })
    await this.mergeDirectAccountData(userId, res.room_id)
    const room = this.ensureRoom(res.room_id)
    room.isDirect = true
    room.directPeerId = userId
    this.pokeSync()
    return res.room_id
  }

  private async mergeDirectAccountData(peerId: string, roomId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    const map: Record<string, string[]> = {}
    for (const [k, v] of Object.entries(this.lastDirectMap)) map[k] = [...v]
    const list = map[peerId] ?? []
    if (!list.includes(roomId)) list.push(roomId)
    map[peerId] = list
    try {
      await apiSetAccountData(
        session.homeserver,
        session.accessToken,
        session.userId,
        'm.direct',
        map,
      )
      this.lastDirectMap = map
    } catch {
      /* m.direct 记录失败不影响聊天 */
    }
  }

  /** 加入房间（ID/别名），返回 roomId */
  async joinRoom(roomIdOrAlias: string): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const res = await apiJoinRoom(session.homeserver, session.accessToken, roomIdOrAlias)
    const room = this.ensureRoom(res.room_id)
    if (room.membershipState === 'invite') room.membershipState = 'join'
    this.pokeSync()
    return res.room_id
  }

  /** 接受邀请 */
  async acceptInvite(roomId: string): Promise<void> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || room.membershipState !== 'invite' || !session) return
    await apiJoinRoom(session.homeserver, session.accessToken, roomId)
    room.membershipState = 'join'
    this.pokeSync()
  }

  /** 拒绝邀请 */
  async declineInvite(roomId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiLeaveRoom(session.homeserver, session.accessToken, roomId)
    this.removeRoom(roomId)
    this.pokeSync()
  }

  /** 敲门（房间 id/别名均可，可附理由），返回 roomId */
  async knockRoom(roomIdOrAlias: string, reason?: string): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const res = await apiKnockRoom(
      session.homeserver,
      session.accessToken,
      roomIdOrAlias,
      reason,
    )
    const room = this.ensureRoom(res.room_id)
    room.membershipState = 'knock'
    this.pokeSync()
    return res.room_id
  }

  /** 取消敲门（leave + forget；敲门中的房间必须先离开才能遗忘） */
  async cancelKnock(roomId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiLeaveRoom(session.homeserver, session.accessToken, roomId)
    try {
      await apiForgetRoom(session.homeserver, session.accessToken, roomId)
    } catch {
      /* forget 失败不影响本地移除 */
    }
    this.removeRoom(roomId)
    this.pokeSync()
  }

  /** 离开房间 */
  async leaveRoom(roomId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiLeaveRoom(session.homeserver, session.accessToken, roomId)
    this.removeRoom(roomId)
    this.pokeSync()
  }

  async inviteUser(roomId: string, userId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiInviteUser(session.homeserver, session.accessToken, roomId, userId)
    this.pokeSync()
  }

  async kickUser(roomId: string, userId: string, reason?: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiKickUser(session.homeserver, session.accessToken, roomId, userId, reason)
    this.pokeSync()
  }

  async banUser(roomId: string, userId: string, reason?: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiBanUser(session.homeserver, session.accessToken, roomId, userId, reason)
    this.pokeSync()
  }

  async unbanUser(roomId: string, userId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiUnbanUser(session.homeserver, session.accessToken, roomId, userId)
    this.pokeSync()
  }

  /** 设置房间名 */
  async setRoomName(roomId: string, name: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.name',
      '',
      { name },
    )
    this.pokeSync()
  }

  /** 设置房间话题 */
  async setRoomTopic(roomId: string, topic: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.topic',
      '',
      { topic },
    )
    this.pokeSync()
  }

  /** 设置加入规则（invite 仅邀请 | knock 敲门 | public 公开） */
  async setJoinRule(roomId: string, joinRule: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.join_rules',
      '',
      { join_rule: joinRule },
    )
    this.pokeSync()
  }

  /** 本地服务器上的房间别名列表 */
  async listRoomAliases(roomId: string): Promise<string[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiGetRoomAliases(session.homeserver, session.accessToken, roomId)
    return res.aliases ?? []
  }

  /** 创建别名指向房间（完整形式 #local:server） */
  async createRoomAlias(roomId: string, alias: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiCreateAlias(session.homeserver, session.accessToken, alias, roomId)
  }

  /** 删除别名 */
  async deleteRoomAlias(alias: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiDeleteAlias(session.homeserver, session.accessToken, alias)
  }

  /** 设置通用别名（m.room.canonical_alias；alias 传 null 清除） */
  async setCanonicalAlias(roomId: string, alias: string | null): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.canonical_alias',
      '',
      alias ? { alias } : {},
    )
    this.pokeSync()
  }

  /** 房间在公开目录中的可见性 */
  async getRoomVisibility(roomId: string): Promise<'public' | 'private'> {
    const session = this.session.value
    if (!session) return 'private'
    const res = await apiGetRoomVisibility(session.homeserver, session.accessToken, roomId)
    return res.visibility === 'public' ? 'public' : 'private'
  }

  /** 设置房间在公开目录中的可见性 */
  async setRoomVisibility(roomId: string, visibility: 'public' | 'private'): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetRoomVisibility(session.homeserver, session.accessToken, roomId, visibility)
  }

  /** 设置房间头像 */
  async setRoomAvatar(roomId: string, mxc: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetStateEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.avatar',
      '',
      { url: mxc },
    )
    this.pokeSync()
  }

  /** 上传文件并设置为房间头像 */
  async setRoomAvatarFromFile(roomId: string, file: File): Promise<void> {
    const session = this.session.value
    if (!session) return
    const up = await apiUploadMedia(
      session.homeserver,
      session.accessToken,
      file,
      file.name,
      file.type || 'application/octet-stream',
    )
    await this.setRoomAvatar(roomId, up.content_uri)
  }

  // ---------- 权限模型（m.room.power_levels） ----------

  /** 某用户的权力等级 */
  powerLevelOf(room: ChatRoom, userId: string): number {
    const pl = room.powerLevels
    if (!pl) return 0
    const users = pl['users']
    if (isRecord(users)) {
      const lvl = users[userId]
      if (typeof lvl === 'number') return lvl
    }
    // v1-v10 与 Tuwunel 的 hydra 版本：创建者不进 users 表，由认证规则隐式授予
    // PL100（服务器还禁止把创建者写进 power_level_content_override.users）
    if (room.creator === userId && room.roomVersion !== '11') return 100
    const def = pl['users_default']
    return typeof def === 'number' ? def : 0
  }

  /** 我的权力等级 */
  myPowerLevel(room: ChatRoom): number {
    return this.powerLevelOf(room, this.me.value)
  }

  /** 指定动作（invite/kick/ban/redact…）所需等级 */
  requiredPowerLevel(room: ChatRoom, action: string, fallback: number): number {
    const pl = room.powerLevels
    if (!pl) return fallback
    const v = pl[action]
    return typeof v === 'number' ? v : fallback
  }

  /** 是否可发送指定状态事件（房间名/话题等） */
  canSendState(room: ChatRoom, eventType: string): boolean {
    const pl = room.powerLevels
    let required = 50
    if (pl) {
      const events = pl['events']
      if (isRecord(events) && typeof events[eventType] === 'number') {
        required = events[eventType] as number
      } else {
        const def = pl['state_default']
        required = typeof def === 'number' ? def : 50
      }
    }
    return this.myPowerLevel(room) >= required
  }

  /** 是否可邀请 */
  canInvite(room: ChatRoom): boolean {
    return this.myPowerLevel(room) >= this.requiredPowerLevel(room, 'invite', 0)
  }

  /** 是否可踢出某人（等级须高于对方） */
  canKick(room: ChatRoom, targetUserId: string): boolean {
    const mine = this.myPowerLevel(room)
    return (
      mine >= this.requiredPowerLevel(room, 'kick', 50) &&
      mine > this.powerLevelOf(room, targetUserId)
    )
  }

  /** 是否可封禁某人 */
  canBan(room: ChatRoom, targetUserId: string): boolean {
    const mine = this.myPowerLevel(room)
    return (
      mine >= this.requiredPowerLevel(room, 'ban', 50) &&
      mine > this.powerLevelOf(room, targetUserId)
    )
  }

  /** 是否可撤回某条消息（本人消息，或我的等级 ≥ power_levels.redact，默认 50） */
  canRedact(room: ChatRoom, targetSenderId: string): boolean {
    if (targetSenderId === this.me.value) return true
    return this.myPowerLevel(room) >= this.requiredPowerLevel(room, 'redact', 50)
  }

  /** 是否可解封某人 */
  canUnban(room: ChatRoom): boolean {
    return this.myPowerLevel(room) >= this.requiredPowerLevel(room, 'ban', 50)
  }

  /** 是否可修改某成员的权力等级：能发 power_levels state、等级须严格高于对方、新等级不能超过自己 */
  canEditPower(room: ChatRoom, targetUserId: string, newPower: number): boolean {
    const mine = this.myPowerLevel(room)
    if (targetUserId === this.me.value) return false
    if (!this.canSendState(room, 'm.room.power_levels')) return false
    return mine > this.powerLevelOf(room, targetUserId) && newPower <= mine
  }

  /** 修改成员权力等级：合并进现有 power_levels 后 PUT（乐观更新失败回滚）
   *  注：v10 及以下 Tuwunel 创建者由认证规则隐式授予 PL100 且不可改，操作对其无效 */
  async setMemberPower(roomId: string, userId: string, power: number): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room || !room.powerLevels) return
    const prev = room.powerLevels
    const prevUsers = isRecord(prev['users']) ? { ...prev['users'] } : {}
    prevUsers[userId] = power
    const next: Record<string, unknown> = { ...prev, users: prevUsers }
    room.powerLevels = next
    try {
      await apiSetStateEvent(
        session.homeserver,
        session.accessToken,
        roomId,
        'm.room.power_levels',
        '',
        next,
      )
    } catch (error) {
      room.powerLevels = prev
      throw error
    }
    this.pokeSync()
  }

  /** 是否可置顶/取消置顶消息（m.room.pinned_events state 权限） */
  canPinMessages(room: ChatRoom): boolean {
    return this.canSendState(room, 'm.room.pinned_events')
  }

  /** 是否可 @room 整房提醒（power_levels.notifications.room，默认 50） */
  canMentionRoom(room: ChatRoom): boolean {
    let required = 50
    const pl = room.powerLevels
    if (pl) {
      const notifications = pl['notifications']
      if (isRecord(notifications) && typeof notifications['room'] === 'number') {
        required = notifications['room']
      }
    }
    return this.myPowerLevel(room) >= required
  }

  /**
   * @ 提及 content 附加字段：m.mentions（通知命中者）+ formatted_body
   * （pill 渲染用 matrix.to 锚点）。正文里已删掉的 pill 不计入；
   * 无有效提及时返回 null。
   */
  private mentionContentFields(
    body: string,
    draft: MentionDraft | null,
  ): Record<string, unknown> | null {
    if (!draft) return null
    const users = draft.pills.filter((p) => body.includes(p.label))
    const atRoom = draft.atRoom && body.includes('@room')
    if (users.length === 0 && !atRoom) return null
    const mentions: Record<string, unknown> = {}
    if (users.length > 0) mentions['user_ids'] = users.map((p) => p.userId)
    if (atRoom) mentions['room'] = true
    let html = escapeHtml(body).replace(/\n/g, '<br>')
    for (const p of users) {
      const label = escapeHtml(p.label)
      const anchor = `<a href="https://matrix.to/#/${p.userId}">${label}</a>`
      html = html.split(label).join(anchor)
    }
    return {
      format: 'org.matrix.custom.html',
      formatted_body: html,
      'm.mentions': mentions,
    }
  }

  /** 置顶/取消置顶消息（乐观更新，失败回滚） */
  async togglePinMessage(room: ChatRoom, eventId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    const prev = room.pinnedEventIds
    const next = prev.includes(eventId)
      ? prev.filter((id) => id !== eventId)
      : [...prev, eventId]
    room.pinnedEventIds = next
    try {
      await apiSetStateEvent(session.homeserver, session.accessToken, room.roomId, 'm.room.pinned_events', '', {
        pinned: next,
      })
    } catch (error) {
      room.pinnedEventIds = prev
      throw error
    }
  }

  // ---------- 消息收发 ----------

  private genTxnId(): string {
    return `m${Date.now()}.${Math.random().toString(36).slice(2, 10)}`
  }

  /** 发送事件并本地回显（默认 m.room.message；m.sticker 表情包 / m.poll.* 投票） */
  private async sendAndEcho(
    room: ChatRoom,
    content: Record<string, unknown>,
    eventType: string = 'm.room.message',
  ): Promise<MatrixEvent | null> {
    const session = this.session.value
    if (!session) return null
    const txnId = this.genTxnId()
    const localEvent: MatrixEvent = {
      event_id: `~local.${txnId}`,
      type: eventType,
      sender: this.me.value,
      origin_server_ts: Date.now(),
      content,
      unsigned: { transaction_id: txnId, local: true },
    }
    room.timeline.push(localEvent)
    if (localEvent.origin_server_ts > room.lastActivityTs) {
      room.lastActivityTs = localEvent.origin_server_ts
    }
    room.lastPreviewEvent = localEvent
    try {
      const res = await apiSendEvent(
        session.homeserver,
        session.accessToken,
        room.roomId,
        eventType,
        content,
        txnId,
      )
      localEvent.event_id = res.event_id
      return localEvent
    } catch {
      localEvent.unsigned = { ...localEvent.unsigned, failed: true }
      return null
    }
  }

  /** 发送普通文本消息（draft = @ 提及） */
  async sendMessage(roomId: string, body: string, draft?: MentionDraft): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const content: Record<string, unknown> = { msgtype: 'm.text', body }
    const formatted = this.formattedBodyFields(body)
    if (formatted) Object.assign(content, formatted)
    const mentionFields = this.mentionContentFields(body, draft ?? null)
    if (mentionFields) Object.assign(content, mentionFields)
    await this.sendAndEcho(room, content)
  }

  /** 发送动作消息（msgtype=m.emote，/me 命令）：以第三人称展示「* xx 做了什么」 */
  async sendEmote(roomId: string, body: string, draft?: MentionDraft): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const content: Record<string, unknown> = { msgtype: 'm.emote', body }
    const formatted = this.formattedBodyFields(body)
    if (formatted) Object.assign(content, formatted)
    const mentionFields = this.mentionContentFields(body, draft ?? null)
    if (mentionFields) Object.assign(content, mentionFields)
    await this.sendAndEcho(room, content)
  }

  /**
   * 发送发送端兜底重建的 LX 分享结构化消息：content 预制（body /
   * formatted_body blockquote / com.lengxiqwq.music_share），仅补 @ 提及
   * 字段后原样发出——粘进输入框的分享文本不再走 Markdown 管线退化。
   */
  async sendLxShareContent(roomId: string, content: Record<string, unknown>, draft?: MentionDraft): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const body = content['body']
    if (typeof body !== 'string') return
    const mentionFields = this.mentionContentFields(body, draft ?? null)
    if (mentionFields) Object.assign(content, mentionFields)
    await this.sendAndEcho(room, content)
  }

  /** Markdown 正文 → formatted_body 字段（无 Markdown 标记时返回 null，保持纯文本消息） */
  private formattedBodyFields(body: string): Record<string, unknown> | null {
    const html = markdownToHtml(body)
    return html === null ? null : { format: 'org.matrix.custom.html', formatted_body: html }
  }

  /**
   * 发送表情包（贴纸）：图片上传为 Matrix 媒体后以 m.sticker 事件发出——
   * 其他客户端（Element 等）直接显示图片；body 带 `[sticker:id]` 文本标记，
   * 本站客户端解析标记渲染贴纸原图。
   * 先本地回显（body 标记可立即按本地贴纸资源渲染，无需等上传），
   * 媒体上传完成后再回填 url 并发事件（url 供点开灯箱/其他客户端显示）
   */
  async sendStickerEvent(
    roomId: string,
    opts: {
      body: string
      blob: Blob
      filename: string
      mimetype: string
      width?: number
      height?: number
    },
  ): Promise<void> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return
    const info: Record<string, unknown> = { mimetype: opts.mimetype, size: opts.blob.size }
    if (opts.width !== undefined) info['w'] = opts.width
    if (opts.height !== undefined) info['h'] = opts.height
    const content: Record<string, unknown> = { body: opts.body, info }
    const txnId = this.genTxnId()
    const localEvent: MatrixEvent = {
      event_id: `~local.${txnId}`,
      type: 'm.sticker',
      sender: this.me.value,
      origin_server_ts: Date.now(),
      content,
      unsigned: { transaction_id: txnId, local: true },
    }
    room.timeline.push(localEvent)
    if (localEvent.origin_server_ts > room.lastActivityTs) {
      room.lastActivityTs = localEvent.origin_server_ts
    }
    room.lastPreviewEvent = localEvent
    try {
      const up = await apiUploadMedia(
        session.homeserver,
        session.accessToken,
        opts.blob,
        opts.filename,
        opts.mimetype,
      )
      // 经响应式代理回填 url（raw 引用直改不触发视图更新）：回显消息立即可点开灯箱
      const proxied = room.timeline[room.timeline.length - 1]
      if (proxied && proxied.unsigned?.transaction_id === txnId) {
        proxied.content['url'] = up.content_uri
      } else {
        content['url'] = up.content_uri
      }
      const res = await apiSendEvent(
        session.homeserver,
        session.accessToken,
        room.roomId,
        'm.sticker',
        content,
        txnId,
      )
      localEvent.event_id = res.event_id
    } catch {
      localEvent.unsigned = { ...localEvent.unsigned, failed: true }
    }
  }

  /** 定时发送文本消息（MSC4140）：不本地回显，到期由服务器写入时间线、sync 收到 */
  async scheduleMessage(roomId: string, body: string, delayMs: number): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiScheduleMessage(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.message',
      { msgtype: 'm.text', body },
      this.genTxnId(),
      delayMs,
    )
  }

  /** 我的进行中定时消息（MSC4140；只保留消息事件，按预计发送时间升序） */
  async listScheduledMessages(): Promise<ScheduledMessageInfo[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiListDelayedEvents(session.homeserver, session.accessToken)
    const list: ScheduledMessageInfo[] = []
    for (const raw of res.delayed_events ?? []) {
      const delayId = readString(raw['delay_id'])
      const roomId = readString(raw['room_id'])
      const eventType = readString(raw['type'])
      const delay = readNumber(raw['delay'])
      const runningSince = readNumber(raw['running_since'])
      if (
        !delayId ||
        !roomId ||
        eventType !== 'm.room.message' ||
        delay === undefined ||
        runningSince === undefined
      ) {
        continue
      }
      list.push({
        delayId,
        roomId,
        eventType,
        content: isRecord(raw['content']) ? raw['content'] : {},
        delay,
        runningSince,
      })
    }
    return list.sort((a, b) => a.runningSince + a.delay - (b.runningSince + b.delay))
  }

  /** 取消定时消息（MSC4140） */
  async cancelScheduledMessage(delayId: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiManageDelayedEvent(session.homeserver, session.accessToken, delayId, 'cancel')
  }

  /**
   * 重试发送失败的消息：换新 transaction_id 重发。
   * 目标事件必须经 reactive proxy 写（room.timeline.find 返回 proxy），raw 引用不触发视图更新
   */
  async retrySend(roomId: string, localEventId: string): Promise<boolean> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room) return false
    const target = room.timeline.find((e) => e.event_id === localEventId)
    const unsigned = target?.unsigned
    if (!target || !unsigned?.failed) return false
    const txnId = this.genTxnId()
    unsigned.transaction_id = txnId
    unsigned.failed = false
    try {
      const res = await apiSendEvent(
        session.homeserver,
        session.accessToken,
        roomId,
        target.type,
        target.content,
        txnId,
      )
      target.event_id = res.event_id
      return true
    } catch {
      unsigned.failed = true
      return false
    }
  }

  /** 回复引用的一句话摘要（去掉 fallback 行、压成一行、截断） */
  replySnippetOf(ev: MatrixEvent): string {
    const body = stripReplyFallback(messageBodyOf(ev))
    const oneLine = body.replace(/\s+/g, ' ').trim()
    return oneLine.length > 60 ? `${oneLine.slice(0, 60)}…` : oneLine
  }

  /** 回复消息（m.in_reply_to 关联；body 纯正文，不再拼旧式 `> <@sender>` fallback 行——MSC2767 已废弃 rich replies；
   *  quote = 划词引用的选中文本，经 im.somoe.quote 字段传递（旧客户端忽略）；draft = @ 提及） */
  async sendReply(
    roomId: string,
    replyTo: MatrixEvent,
    body: string,
    draft?: MentionDraft,
    quote?: string,
  ): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const quoted = quote?.trim()
    const content: Record<string, unknown> = {
      msgtype: 'm.text',
      body,
      'm.relates_to': { 'm.in_reply_to': { event_id: replyTo.event_id } },
    }
    // 划词引用：选中文本放自定义字段传递（不再借旧协议 fallback 行）
    if (quoted && quoted.length > 0) content['im.somoe.quote'] = quoted
    const formatted = this.formattedBodyFields(body)
    if (formatted) Object.assign(content, formatted)
    const mentionFields = this.mentionContentFields(body, draft ?? null)
    if (mentionFields) Object.assign(content, mentionFields)
    await this.sendAndEcho(room, content)
  }

  /** 在话题串内回复（m.thread 关系 + 串内最新消息 in_reply_to fallback；draft = @ 提及） */
  async sendThreadReply(
    roomId: string,
    rootId: string,
    body: string,
    draft?: MentionDraft,
    emote = false,
  ): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const latestId = room.threads.get(rootId)?.latestEventId
    const relates: Record<string, unknown> = {
      rel_type: 'm.thread',
      event_id: rootId,
      is_falling_back: true,
    }
    if (latestId) relates['m.in_reply_to'] = { event_id: latestId }
    const content: Record<string, unknown> = {
      msgtype: emote ? 'm.emote' : 'm.text',
      body,
      'm.relates_to': relates,
    }
    const formatted = this.formattedBodyFields(body)
    if (formatted) Object.assign(content, formatted)
    const mentionFields = this.mentionContentFields(body, draft ?? null)
    if (mentionFields) Object.assign(content, mentionFields)
    const sent = await this.sendAndEcho(room, content)
    if (sent) this.applyThreadMessage(room, sent, rootId)
  }

  /** 编辑自己的消息（m.replace；draft = @ 提及，随 m.new_content 一起生效） */
  async editMessage(
    roomId: string,
    target: MatrixEvent,
    newBody: string,
    draft?: MentionDraft,
  ): Promise<void> {
    const session = this.session.value
    if (!session) return
    const newContent: Record<string, unknown> = { msgtype: 'm.text', body: newBody }
    const formatted = this.formattedBodyFields(newBody)
    if (formatted) Object.assign(newContent, formatted)
    const mentionFields = this.mentionContentFields(newBody, draft ?? null)
    if (mentionFields) Object.assign(newContent, mentionFields)
    const content: Record<string, unknown> = {
      msgtype: 'm.text',
      body: `* ${newBody}`,
      'm.new_content': newContent,
      'm.relates_to': { rel_type: 'm.replace', event_id: target.event_id },
    }
    if (formatted) {
      content['format'] = formatted['format']
      content['formatted_body'] = `* ${readString(formatted['formatted_body']) ?? ''}`
    }
    if (mentionFields) {
      const mentions = mentionFields['m.mentions']
      if (isRecord(mentions)) content['m.mentions'] = mentions
    }
    await apiSendEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.room.message',
      content,
      this.genTxnId(),
    )
  }

  /** 撤回消息（自己的或管理员撤回他人；乐观更新，失败回滚） */
  async redactEvent(roomId: string, target: MatrixEvent, reason?: string): Promise<boolean> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return false
    room.redactedIds.add(target.event_id)
    room.redactedBy.set(target.event_id, this.me.value)
    try {
      await apiRedactEvent(
        session.homeserver,
        session.accessToken,
        roomId,
        target.event_id,
        this.genTxnId(),
        reason,
      )
      return true
    } catch {
      room.redactedIds.delete(target.event_id)
      room.redactedBy.delete(target.event_id)
      return false
    }
  }

  /** 举报消息内容（报告给服务器管理员，score 负值代表严重程度） */
  async reportMessage(roomId: string, target: MatrixEvent, reason: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiReportEvent(
      session.homeserver,
      session.accessToken,
      roomId,
      target.event_id,
      -100,
      reason,
    )
  }

  /** 举报整个房间（报告给服务器管理员，reason ≤2000 字符） */
  async reportRoom(roomId: string, reason: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiReportRoom(session.homeserver, session.accessToken, roomId, reason)
  }

  /** 举报用户（MSC4260：服务器恒成功防枚举，reason ≤2000 字符） */
  async reportUser(userId: string, reason: string): Promise<void> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    await apiReportUser(session.homeserver, session.accessToken, userId, reason)
  }

  /** 房间表情包 shortcode → mxc（:shortcode: 回应解析用；多包遍历，找不到返回 null） */
  roomEmoteMxcOf(room: ChatRoom, shortcode: string): string | null {
    for (const pack of room.roomEmotePacks.values()) {
      const mxc = pack.get(shortcode)
      if (mxc) return mxc
    }
    return null
  }

  // ---------- 房间共享表情包（m.room.image_pack，正式规范） ----------

  /**
   * 读取房间共享表情包（按 packId 合并分包，按名称排序）。
   * 依赖 applyStateEvent 对 m.room.image_pack 的增量解析；
   * 联邦房间里的包随房间状态事件天然同步，无需额外网络请求。
   */
  roomImagePacks(roomId: string): RoomImagePack[] {
    const room = this.rooms.get(roomId)
    if (!room) return []
    const merged = new Map<string, RoomImagePack>()
    for (const part of room.imagePackStates.values()) {
      const cur = merged.get(part.packId)
      if (cur) {
        for (const [code, img] of part.images) {
          if (!cur.images.has(code)) cur.images.set(code, img)
        }
        if (!cur.name && part.name) cur.name = part.name
        if (cur.usage.length === 0 && part.usage.length > 0) cur.usage = [...part.usage]
      } else {
        merged.set(part.packId, {
          packId: part.packId,
          name: part.name,
          usage: [...part.usage],
          images: new Map(part.images),
        })
      }
    }
    // 兜底兼容：未写入 imagePackStates 的旧式 emote 包（仅有 shortcode → mxc）
    for (const [stateKey, map] of room.roomEmotePacks) {
      if (merged.has(`im.ponies:${stateKey}`) || merged.has(stateKey) || map.size === 0) continue
      const images = new Map<string, RoomImagePackImage>()
      for (const [code, mxc] of map) images.set(code, { url: mxc })
      merged.set(`im.ponies:${stateKey}`, {
        packId: `im.ponies:${stateKey}`,
        name: '',
        usage: ['sticker', 'emoticon'],
        images,
      })
    }
    return [...merged.values()].sort((a, b) =>
      (a.name || a.packId).localeCompare(b.name || b.packId, 'zh-Hans-CN'),
    )
  }

  /** 用房间共享表情包的图片直接发 m.sticker（mxc 直发，不重新上传） */
  async sendRoomPackSticker(
    roomId: string,
    shortcode: string,
    img: RoomImagePackImage,
  ): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    await this.sendAndEcho(
      room,
      { body: img.body ?? shortcode, url: img.url, info: img.info ?? {} },
      'm.sticker',
    )
  }

  /** 切换表情回应（已回应则撤回该回应） */
  async toggleReaction(roomId: string, target: MatrixEvent, key: string): Promise<void> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return
    const entry = room.reactions.get(target.event_id)?.get(key)
    const mineIdx = entry ? entry.senders.indexOf(this.me.value) : -1
    try {
      if (entry && mineIdx >= 0) {
        // 已回应：撤回我的回应事件
        await apiRedactEvent(
          session.homeserver,
          session.accessToken,
          roomId,
          entry.eventIds[mineIdx],
          this.genTxnId(),
        )
      } else {
        const content = {
          'm.relates_to': {
            rel_type: 'm.annotation',
            event_id: target.event_id,
            key,
          },
        }
        await apiSendEvent(
          session.homeserver,
          session.accessToken,
          roomId,
          'm.reaction',
          content,
          this.genTxnId(),
        )
        // 新回应记录「最近使用」（多端云同步）
        this.recordRecentReaction(key)
      }
    } catch {
      /* 失败静默，等待下次重试 */
    }
  }

  /** 收藏消息（im.somoe.bookmarks 账号数据，多端云同步；乐观更新失败回滚） */
  async addBookmark(room: ChatRoom, ev: MatrixEvent): Promise<void> {
    if (this.bookmarks.value.some((b) => b.eventId === ev.event_id)) return
    const entry: BookmarkEntry = {
      roomId: room.roomId,
      eventId: ev.event_id,
      addedAt: Date.now(),
      preview: this.bookmarkPreviewOf(ev),
      senderName: this.memberName(room, ev.sender),
    }
    await this.writeBookmarks([entry, ...this.bookmarks.value].slice(0, BOOKMARKS_MAX))
  }

  /** 取消收藏（按事件 id） */
  async removeBookmark(eventId: string): Promise<void> {
    await this.writeBookmarks(this.bookmarks.value.filter((b) => b.eventId !== eventId))
  }

  /** 收藏列表写入账号数据（乐观更新，失败回滚） */
  private async writeBookmarks(next: BookmarkEntry[]): Promise<void> {
    const session = this.session.value
    if (!session) return
    const prev = this.bookmarks.value
    this.bookmarks.value = next
    try {
      await apiSetAccountData(
        session.homeserver,
        session.accessToken,
        session.userId,
        BOOKMARKS_ACCOUNT_DATA_TYPE,
        { items: next },
      )
    } catch {
      this.bookmarks.value = prev
    }
  }

  /** 个人贴纸列表写入账号数据（乐观更新，失败回滚） */
  private async writeMyStickers(next: MyStickerEntry[]): Promise<void> {
    const session = this.session.value
    if (!session) return
    const prev = this.myStickers.value
    this.myStickers.value = next
    try {
      await apiSetAccountData(
        session.homeserver,
        session.accessToken,
        session.userId,
        MY_STICKERS_ACCOUNT_DATA_TYPE,
        { stickers: next },
      )
    } catch {
      this.myStickers.value = prev
      throw new Error('save my stickers failed')
    }
  }

  /**
   * 添加个人自定义贴纸：图片上传为 Matrix 媒体（mxc）后记入账号数据，
   * 多端云同步；超过 MY_STICKERS_MAX 时拒绝新增。
   */
  async addMySticker(file: File, width: number, height: number): Promise<void> {
    if (this.myStickers.value.length >= MY_STICKERS_MAX) {
      throw new Error('my stickers full')
    }
    const session = this.session.value
    if (!session) return
    const mimetype = file.type || 'image/png'
    const up = await apiUploadMedia(
      session.homeserver,
      session.accessToken,
      file,
      file.name,
      mimetype,
    )
    const entry: MyStickerEntry = {
      mxc: up.content_uri,
      name: file.name,
      w: width,
      h: height,
      size: file.size,
      mimetype,
      addedAt: Date.now(),
    }
    await this.writeMyStickers([entry, ...this.myStickers.value])
  }

  /** 删除个人自定义贴纸（按 mxc；媒体文件保留在媒体库，仅从面板移除） */
  async removeMySticker(mxc: string): Promise<void> {
    await this.writeMyStickers(this.myStickers.value.filter((s) => s.mxc !== mxc))
  }

  /** 发送个人自定义贴纸：媒体库 mxc 直接以 m.sticker 事件发出（不重新上传） */
  async sendMySticker(roomId: string, entry: MyStickerEntry): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    await this.sendAndEcho(
      room,
      {
        body: entry.name,
        url: entry.mxc,
        info: { mimetype: entry.mimetype, size: entry.size, w: entry.w, h: entry.h },
      },
      'm.sticker',
    )
  }

  // ---------- 投票（m.poll，MSC3381） ----------

  /** 发起投票（m.poll.start）：answers 2-10 个选项；disclosed = 投票过程可见票数；
   * deadline = 截止时间戳（ms，可选）：写入 im.somoe.poll_deadline 供各端冻结/倒计时，
   * 配合 schedulePollEnd 由服务器到点发出 m.poll.end */
  async sendPollStart(
    roomId: string,
    question: string,
    answers: string[],
    disclosed: boolean,
    deadline?: number,
  ): Promise<MatrixEvent | null> {
    const room = this.rooms.get(roomId)
    if (!room || answers.length < 2) return null
    const content: Record<string, unknown> = {
      question: { 'org.matrix.msc1767.text': question },
      answers: answers.map((text, i) => ({ id: `a${i}`, 'org.matrix.msc1767.text': text })),
      kind: disclosed ? 'm.poll.disclosed' : 'm.poll.undisclosed',
      max_selections: 1,
    }
    if (deadline !== undefined) content['im.somoe.poll_deadline'] = deadline
    return this.sendAndEcho(room, content, 'm.poll.start')
  }

  /** 定时结束投票（MSC4140 延迟事件）：到点由服务器发出 m.poll.end（发起人不在线也生效），
   * 返回 delay_id；超过服务器最大延迟（maxScheduleDelayMs）会抛错，调用方自行降级 */
  async schedulePollEnd(roomId: string, pollStartId: string, delayMs: number): Promise<string> {
    const session = this.session.value
    if (!session) throw new Error('not logged in')
    const res = await apiScheduleMessage(
      session.homeserver,
      session.accessToken,
      roomId,
      'm.poll.end',
      { 'm.relates_to': { rel_type: 'm.reference', event_id: pollStartId } },
      this.genTxnId(),
      Math.max(1000, delayMs),
    )
    return res.delay_id
  }

  /** 投票（m.poll.response）：rel m.reference 指向投票发起事件；同一个人后投覆盖先投 */
  async sendPollResponse(roomId: string, pollStartId: string, answerIds: string[]): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room || answerIds.length === 0) return
    const content: Record<string, unknown> = {
      'm.poll.response': { answers: answerIds },
      'm.relates_to': { rel_type: 'm.reference', event_id: pollStartId },
    }
    await this.sendAndEcho(room, content, 'm.poll.response')
  }

  /** 结束投票（m.poll.end）：发起人操作，之后所有人不能再投票 */
  async endPoll(roomId: string, pollStartId: string): Promise<void> {
    const room = this.rooms.get(roomId)
    if (!room) return
    const content: Record<string, unknown> = {
      'm.relates_to': { rel_type: 'm.reference', event_id: pollStartId },
    }
    await this.sendAndEcho(room, content, 'm.poll.end')
  }

  /** 拉取投票的全部 m.reference 关联事件（响应 + 结束；分页拉全后由调用方分类） */
  async fetchPollRelations(roomId: string, pollStartId: string): Promise<MatrixEvent[]> {
    const session = this.session.value
    if (!session) return []
    const out: MatrixEvent[] = []
    let from: string | undefined
    for (;;) {
      const res = await apiGetPollRelations(
        session.homeserver,
        session.accessToken,
        roomId,
        pollStartId,
        200,
        from,
      )
      out.push(...(res.chunk ?? []))
      from = res.next_batch
      if (!from) break
    }
    return out
  }

  /** 收藏摘要：文本取正文前 80 字（剥回复引用），媒体 / 贴纸按类型标注 */
  private bookmarkPreviewOf(ev: MatrixEvent): string {
    const body = readString(ev.content['body'])
    if (!body) return ''
    if (ev.type === 'm.sticker') return `[贴纸] ${body}`
    const msgtype = readString(ev.content['msgtype'])
    if (msgtype === 'm.image') return `[图片] ${body}`
    if (msgtype === 'm.video') return `[视频] ${body}`
    if (msgtype === 'm.audio') return `[音频] ${body}`
    if (msgtype === 'm.file') return `[文件] ${body}`
    const text = stripReplyFallback(body).replace(/\s+/g, ' ').trim()
    return text.length > 80 ? `${text.slice(0, 80)}…` : text
  }

  /** 上传并发送文件/图片/视频/音频（msgtype 按 MIME 推断）；视频可带首帧海报（info.thumbnail_url）；onProgress 0..1 上传进度 */
  async sendFile(
    roomId: string,
    file: File,
    posterFile?: File | null,
    audioMeta?: { peaks: number[]; duration: number } | null,
    onProgress?: (fraction: number) => void,
  ): Promise<void> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return
    const contentType = file.type || 'application/octet-stream'
    const up = await apiUploadMedia(
      session.homeserver,
      session.accessToken,
      file,
      file.name,
      contentType,
      onProgress,
    )
    const msgtype = contentType.startsWith('image/')
      ? 'm.image'
      : contentType.startsWith('video/')
        ? 'm.video'
        : contentType.startsWith('audio/')
          ? 'm.audio'
          : 'm.file'
    const content: Record<string, unknown> = {
      msgtype,
      body: file.name,
      url: up.content_uri,
      filename: file.name,
      info: { mimetype: contentType, size: file.size },
    }
    // 视频首帧海报：上传后挂 info.thumbnail_url（失败静默，不影响视频本身）
    if (msgtype === 'm.video' && posterFile) {
      try {
        const posterUp = await apiUploadMedia(
          session.homeserver,
          session.accessToken,
          posterFile,
          posterFile.name,
          posterFile.type || 'image/webp',
        )
        content.info = {
          mimetype: contentType,
          size: file.size,
          thumbnail_url: posterUp.content_uri,
          thumbnail_info: { mimetype: posterFile.type || 'image/webp', size: posterFile.size },
        }
      } catch {
        /* 海报失败不影响发送 */
      }
    }
    // 音频波形（语音条渲染）：自定义字段 im.somoe.waveform + 标准时长 info.duration
    if (msgtype === 'm.audio' && audioMeta) {
      content['im.somoe.waveform'] = audioMeta.peaks
      content.info = {
        mimetype: contentType,
        size: file.size,
        duration: Math.round(audioMeta.duration),
      }
    }
    await this.sendAndEcho(room, content)
  }

  /** 消息编辑历史（/relations m.replace）：拉全部历史版本（进入房间前的编辑也在此补全） */
  async getEditHistory(roomId: string, eventId: string): Promise<MatrixEvent[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiGetEditHistory(
      session.homeserver,
      session.accessToken,
      roomId,
      eventId,
      50,
    )
    const room = this.rooms.get(roomId)
    return (res.chunk ?? []).filter((e) => !room?.redactedIds.has(e.event_id))
  }

  /**
   * 转发消息到另一房间：文本 / 媒体 / 贴纸事件原样重发——
   * 媒体直接复用原 mxc 地址不重新上传；编辑过的消息展开为最新内容；
   * 去掉回复 / 话题关系与 @ 提及字段，转发保持一条独立消息（不误触发提醒）。
   */
  async forwardEvent(targetRoomId: string, ev: MatrixEvent): Promise<void> {
    const room = this.rooms.get(targetRoomId)
    if (!room) return
    const source = isRecord(ev.content) ? { ...ev.content } : null
    if (!source) return
    const type = ev.type === 'm.sticker' ? 'm.sticker' : ev.type === 'm.room.message' ? ev.type : null
    if (!type) return
    if (type === 'm.room.message' && typeof source['msgtype'] !== 'string') return
    // 编辑过的消息取最新内容展开
    const newContent = source['m.new_content']
    if (isRecord(newContent)) {
      for (const [key, value] of Object.entries(newContent)) {
        source[key] = value
      }
      delete source['m.new_content']
    }
    delete source['m.relates_to']
    delete source['m.mentions']
    await this.sendAndEcho(room, source, type)
  }

  /** 输入状态变化：节流上报「正在输入」（隐私开关开启时完全不上报） */
  notifyTyping(roomId: string, isTyping: boolean): void {
    const session = this.session.value
    if (!session) return
    if (this.typingPrivacyEnabled.value) return
    if (!isTyping) {
      if (this.typingActive) {
        this.typingActive = false
        this.typingLastSent = 0
        void apiSetTyping(
          session.homeserver,
          session.accessToken,
          roomId,
          this.me.value,
          false,
          0,
        ).catch(() => {})
      }
      return
    }
    const now = Date.now()
    if (this.typingActive && now - this.typingLastSent < TYPING_TIMEOUT_MS / 2) return
    this.typingActive = true
    this.typingLastSent = now
    void apiSetTyping(
      session.homeserver,
      session.accessToken,
      roomId,
      this.me.value,
      true,
      TYPING_TIMEOUT_MS,
    ).catch(() => {})
  }

  // ---------- 云端草稿（房间级账号数据 im.somoe.draft） ----------

  /**
   * 保存草稿：本地立即生效，远端防抖 DRAFT_SAVE_DEBOUNCE_MS 后写入
   * （空草稿 → DELETE；多设备通过 sync 的 account_data 事件互见）
   */
  saveRoomDraft(roomId: string, text: string): void {
    const room = this.rooms.get(roomId)
    if (room) room.draftText = text
    const session = this.session.value
    if (!session) return
    const existing = this.draftTimers.get(roomId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.draftTimers.delete(roomId)
      const current = this.rooms.get(roomId)?.draftText ?? ''
      if (current !== text) return
      if (text) {
        void apiSetRoomAccountData(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          DRAFT_ACCOUNT_DATA_TYPE,
          { draft: text, updated_at: Date.now() },
        ).catch(() => {})
      } else {
        void apiDeleteRoomAccountData(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          DRAFT_ACCOUNT_DATA_TYPE,
        ).catch(() => {})
      }
    }, DRAFT_SAVE_DEBOUNCE_MS)
    this.draftTimers.set(roomId, timer)
  }

  /** 立即清除草稿（发送成功后调用）：取消挂起写入，同步删本地 + 远端 */
  clearRoomDraft(roomId: string): void {
    const room = this.rooms.get(roomId)
    if (room) room.draftText = null
    const pending = this.draftTimers.get(roomId)
    if (pending) {
      clearTimeout(pending)
      this.draftTimers.delete(roomId)
    }
    const session = this.session.value
    if (!session) return
    void apiDeleteRoomAccountData(
      session.homeserver,
      session.accessToken,
      session.userId,
      roomId,
      DRAFT_ACCOUNT_DATA_TYPE,
    ).catch(() => {})
  }

  // ---------- 房间私有备注（房间级账号数据 im.somoe.room_note） ----------

  /**
   * 保存房间私有备注：本地立即生效，远端防抖写入
   * （空备注 → DELETE；多设备通过 sync 的 account_data 事件互见；仅自己可见）
   */
  saveRoomNote(roomId: string, note: string): void {
    const room = this.rooms.get(roomId)
    if (room) room.noteText = note
    const session = this.session.value
    if (!session) return
    const existing = this.noteTimers.get(roomId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.noteTimers.delete(roomId)
      const current = this.rooms.get(roomId)?.noteText ?? ''
      if (current !== note) return
      if (note) {
        void apiSetRoomAccountData(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          NOTE_ACCOUNT_DATA_TYPE,
          { note, updated_at: Date.now() },
        ).catch(() => {})
      } else {
        void apiDeleteRoomAccountData(
          session.homeserver,
          session.accessToken,
          session.userId,
          roomId,
          NOTE_ACCOUNT_DATA_TYPE,
        ).catch(() => {})
      }
    }, DRAFT_SAVE_DEBOUNCE_MS)
    this.noteTimers.set(roomId, timer)
  }

  // ---------- 浏览器桌面通知 ----------

  /** 开启桌面通知（请求浏览器授权；偏好持久化）。返回是否成功开启 */
  async requestDesktopNotify(): Promise<boolean> {
    if (!this.desktopNotifySupported) return false
    let permission = Notification.permission
    if (permission === 'default') {
      permission = await Notification.requestPermission()
    }
    this.desktopNotifyPermission.value = permission
    const ok = permission === 'granted'
    this.desktopNotifyEnabled.value = ok
    localStorage.setItem(DESKTOP_NOTIFY_KEY, ok ? '1' : '0')
    return ok
  }

  /** 关闭桌面通知（仅本站偏好，不动浏览器授权） */
  disableDesktopNotify(): void {
    this.desktopNotifyEnabled.value = false
    localStorage.setItem(DESKTOP_NOTIFY_KEY, '0')
  }

  // ---------- 通知提示音（Web Audio 合成，无音频资源依赖） ----------

  /** 开 / 关通知提示音（偏好持久化；开启时借用户手势解锁 AudioContext） */
  setNotifySound(enabled: boolean): void {
    this.notifySoundEnabled.value = enabled
    localStorage.setItem(NOTIFY_SOUND_KEY, enabled ? '1' : '0')
    if (enabled) this.ensureNotifyAudioCtx()
  }

  /** 切换通知提示音音色（偏好持久化） */
  setNotifySoundStyle(style: NotifySoundStyle): void {
    this.notifySoundStyle.value = style
    localStorage.setItem(NOTIFY_SOUND_STYLE_KEY, style)
  }

  /** 试听提示音（设置页「试听」按钮） */
  previewNotifySound(): void {
    this.ensureNotifyAudioCtx()
    this.playNotifyDing()
  }

  /** 开 / 关通知隐私模式（偏好持久化：通知不显示消息内容） */
  setNotifyPrivacy(enabled: boolean): void {
    this.notifyPrivacyEnabled.value = enabled
    localStorage.setItem(NOTIFY_PRIVACY_KEY, enabled ? '1' : '0')
  }

  /** 开 / 关「不发正在输入」隐私开关（偏好持久化） */
  setTypingPrivacy(enabled: boolean): void {
    this.typingPrivacyEnabled.value = enabled
    localStorage.setItem(TYPING_PRIVACY_KEY, enabled ? '1' : '0')
  }

  /** 开 / 关「不发已读回执」隐私开关（偏好持久化；m.fully_read 私有标记仍上报） */
  setReadPrivacy(enabled: boolean): void {
    this.readReceiptsHidden.value = enabled
    localStorage.setItem(READ_PRIVACY_KEY, enabled ? '1' : '0')
  }

  /** 懒创建并解锁 AudioContext（需在用户手势内调用一次，否则被自动播放策略静音） */
  private ensureNotifyAudioCtx(): AudioContext | null {
    if (typeof AudioContext === 'undefined') return null
    if (!this.notifyAudioCtx) this.notifyAudioCtx = new AudioContext()
    if (this.notifyAudioCtx.state === 'suspended') void this.notifyAudioCtx.resume()
    return this.notifyAudioCtx
  }

  /** 按所选音色合成提示音；失败静默 */
  private playNotifyDing(): void {
    const ctx = this.ensureNotifyAudioCtx()
    if (!ctx || ctx.state !== 'running') return
    try {
      const now = ctx.currentTime
      const master = ctx.createGain()
      master.gain.value = 0.18
      master.connect(ctx.destination)
      switch (this.notifySoundStyle.value) {
        case 'bubble':
          // 水泡：两声短促上扬滑音
          this.synthTone(ctx, master, { type: 'sine', freq: 360, freqEnd: 760, at: now, dur: 0.1, peak: 0.9, attack: 0.008 })
          this.synthTone(ctx, master, { type: 'sine', freq: 300, freqEnd: 640, at: now + 0.13, dur: 0.1, peak: 0.7, attack: 0.008 })
          break
        case 'bell':
          // 风铃：基音 + 两个泛音，长衰减
          this.synthTone(ctx, master, { type: 'triangle', freq: 1318, at: now, dur: 0.9, peak: 0.9 })
          this.synthTone(ctx, master, { type: 'sine', freq: 1975, at: now + 0.01, dur: 0.7, peak: 0.4 })
          this.synthTone(ctx, master, { type: 'sine', freq: 2637, at: now + 0.02, dur: 0.5, peak: 0.25 })
          break
        case 'chirp':
          // 鸟鸣：两声短促上扬啁啾
          this.synthTone(ctx, master, { type: 'sine', freq: 1500, freqEnd: 2300, at: now, dur: 0.07, peak: 0.9, attack: 0.005 })
          this.synthTone(ctx, master, { type: 'sine', freq: 1700, freqEnd: 2600, at: now + 0.11, dur: 0.07, peak: 0.8, attack: 0.005 })
          break
        default:
          // 叮咚：880Hz → 660Hz 双音
          this.synthTone(ctx, master, { type: 'sine', freq: 880, at: now, dur: 0.14 })
          this.synthTone(ctx, master, { type: 'sine', freq: 660, at: now + 0.1, dur: 0.22 })
      }
    } catch {
      /* ignore */
    }
  }

  /** 单音合成：可滑频（freq → freqEnd），指数包络（attack 起音 → 衰减到 0.0001） */
  private synthTone(
    ctx: AudioContext,
    master: GainNode,
    o: {
      type: OscillatorType
      freq: number
      freqEnd?: number
      at: number
      dur: number
      peak?: number
      attack?: number
    },
  ): void {
    const osc = ctx.createOscillator()
    osc.type = o.type
    osc.frequency.setValueAtTime(o.freq, o.at)
    if (o.freqEnd !== undefined) osc.frequency.exponentialRampToValueAtTime(o.freqEnd, o.at + o.dur)
    const gain = ctx.createGain()
    const peak = o.peak ?? 1
    const attack = o.attack ?? 0.015
    gain.gain.setValueAtTime(0.0001, o.at)
    gain.gain.exponentialRampToValueAtTime(peak, o.at + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, o.at + o.dur)
    osc.connect(gain)
    gain.connect(master)
    osc.start(o.at)
    osc.stop(o.at + o.dur + 0.02)
  }

  /**
   * 增量同步收到的新消息播放提示音。触发条件（与桌面通知独立，不要求页面后台）：
   * - 偏好开启；非自己发的消息；非勿扰；房间未静音
   * - 消息类型 m.room.message / m.sticker
   * - 命中其一：私聊 / @我 / @room / 关键字
   * - 正在看的房间（当前活跃房间）不响，避免当面还叮
   */
  private maybePlayNotifySound(room: ChatRoom, ev: MatrixEvent): void {
    if (!this.notifySoundEnabled.value) return
    if (ev.sender === this.me.value) return
    if (this.dndEnabled.value) return
    if (this.mutedRooms.has(room.roomId)) return
    if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') return
    if (ev.unsigned?.redacted_because !== undefined) return
    if (room.roomId === this.activeRoomId.value) return
    const body = stripReplyFallback(readString(ev.content['body']) ?? '')
    const mentions = ev.content['m.mentions']
    const mentionedMe =
      isRecord(mentions) &&
      Array.isArray(mentions['user_ids']) &&
      mentions['user_ids'].includes(this.me.value)
    const atRoom = isRecord(mentions) && mentions['room'] === true
    const keywordHit = this.keywordRules.value.some(
      (r) => r.enabled && r.pattern !== '' && body.includes(r.pattern),
    )
    if (!mentionedMe && !atRoom && !keywordHit && !room.isDirect) return
    this.playNotifyDing()
  }

  /**
   * 增量同步收到的新消息触发桌面通知。触发条件：
   * - 偏好开启且浏览器已授权；页面在后台（document.hidden）
   * - 非自己发的消息；未开勿扰（.m.rule.master）；房间未静音
   * - 命中其一：私聊消息 / @我（m.mentions.user_ids）/ @room / 关键字
   * 通知点击：聚焦窗口并切到对应房间。
   */
  private maybeNotify(room: ChatRoom, ev: MatrixEvent): void {
    if (!this.desktopNotifyEnabled.value) return
    if (typeof document !== 'undefined' && !document.hidden) return
    if (ev.sender === this.me.value) return
    if (this.dndEnabled.value) return
    if (this.mutedRooms.has(room.roomId)) return
    if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') return
    if (ev.unsigned?.redacted_because !== undefined) return
    const body = stripReplyFallback(readString(ev.content['body']) ?? '')
    const mentions = ev.content['m.mentions']
    const mentionedMe =
      isRecord(mentions) &&
      Array.isArray(mentions['user_ids']) &&
      mentions['user_ids'].includes(this.me.value)
    const atRoom = isRecord(mentions) && mentions['room'] === true
    const keywordHit = this.keywordRules.value.some(
      (r) => r.enabled && r.pattern !== '' && body.includes(r.pattern),
    )
    const isHighlight = mentionedMe || atRoom || keywordHit
    if (!isHighlight && !room.isDirect) return
    const title = `${this.senderDisplayNameOf(room, ev)} · ${this.roomDisplayName(room)}`
    const roomId = room.roomId
    const notifyBody = this.notifyPrivacyEnabled.value
      ? '收到了一条新消息'
      : ev.type === 'm.sticker'
        ? '[表情/贴纸]'
        : body
    // 通知历史：记录本次触发（隐私模式存脱敏文案，正文不落本机）
    this.recordNotifyHistory(room, ev, notifyBody)
    void this.showDesktopNotify(room, ev, title, notifyBody, roomId)
  }

  /** 记录一条通知历史（新在前、截断 50、持久化） */
  private recordNotifyHistory(room: ChatRoom, ev: MatrixEvent, body: string): void {
    const entry: NotifyHistoryEntry = {
      ts: Date.now(),
      roomId: room.roomId,
      eventId: ev.event_id,
      roomName: this.roomDisplayName(room),
      senderId: ev.sender,
      senderName: this.senderDisplayNameOf(room, ev),
      body: body.slice(0, 120),
      ...(room.members.get(ev.sender)?.avatarMxc
        ? { avatarMxc: room.members.get(ev.sender)?.avatarMxc }
        : {}),
    }
    this.notifyHistory.value = [entry, ...this.notifyHistory.value].slice(0, NOTIFY_HISTORY_MAX)
    try {
      localStorage.setItem(NOTIFY_HISTORY_KEY, JSON.stringify(this.notifyHistory.value))
    } catch {
      /* 存储满：静默 */
    }
  }

  /** 清空通知历史 */
  clearNotifyHistory(): void {
    this.notifyHistory.value = []
    try {
      localStorage.removeItem(NOTIFY_HISTORY_KEY)
    } catch {
      /* ignore */
    }
  }

  /** 删掉单条通知历史（按触发时间戳定位） */
  removeNotifyHistoryEntry(ts: number): void {
    if (!this.notifyHistory.value.some((r) => r.ts === ts)) return
    this.notifyHistory.value = this.notifyHistory.value.filter((r) => r.ts !== ts)
    try {
      localStorage.setItem(NOTIFY_HISTORY_KEY, JSON.stringify(this.notifyHistory.value))
    } catch {
      /* ignore */
    }
  }

  /** 弹桌面通知：尽力带上发送者头像缩略图（128 与 UserAvatar 共用缓存），拿不到退默认图标 */
  private async showDesktopNotify(
    room: ChatRoom,
    ev: MatrixEvent,
    title: string,
    body: string,
    roomId: string,
  ): Promise<void> {
    let icon: string | undefined
    try {
      const mxc = room.members.get(ev.sender)?.avatarMxc
      if (mxc) icon = await this.resolveMedia(mxc, 128, 128)
    } catch {
      icon = undefined
    }
    try {
      const notification = new Notification(title, {
        body,
        tag: roomId,
        icon,
      })
      notification.onclick = (): void => {
        window.focus()
        this.setActiveRoom(roomId)
        void this.jumpToEvent(roomId, ev.event_id)
        notification.close()
      }
    } catch {
      /* 部分环境（无 Service Worker 的移动浏览器）构造即抛错：静默忽略 */
    }
  }

  // ---------- 历史 / 事件查询 ----------

  /** 加载一页更早的历史，返回新加入的事件数 */
  async loadHistory(roomId: string): Promise<number> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session || !room.prevBatch || room.historyExhausted) return 0
    const res = await apiRoomMessages(
      session.homeserver,
      session.accessToken,
      roomId,
      room.prevBatch,
      'b',
      chatConfig.historyPageSize,
    )
    room.prevBatch = res.end ?? room.prevBatch
    // dir=b 返回的 chunk 由新到旧：逐条 unshift 到时间线头部，恰好得到旧 → 新正序
    const events = res.chunk ?? []
    let added = 0
    for (const ev of events) {
      const before = room.timeline.length
      this.applyTimelineEvent(room, ev, true, true)
      if (room.timeline.length > before) added += 1
    }
    if (!res.end || events.length === 0) room.historyExhausted = true
    return added
  }

  /**
   * 导出用历史拉取：独立分页管道（不进本地时间线、不受已加载窗口限制），
   * 按 [startTs, endTs] 窗口过滤（null = 不限），拉到早于窗口起点或历史尽头为止；
   * 只拉 m.room.message / m.sticker / m.room.redaction（含编辑版本与撤回标记）。
   * onProgress 每页回报已收集的事件数；上限 300 页（约 3 万条）防失控。
   * 健壮性：单页 20s 超时 + 429 限流按 retry_after_ms 退避重试（最多 5 次）、
   * 页间 120ms 节流（防连续快速请求触发限流）、end token 不前进即停（防死循环）、
   * shouldStop 返回 true 时随时取消（导出面板「取消」按钮）。
   */
  async exportRoomHistory(
    roomId: string,
    range: { startTs: number | null; endTs: number | null },
    onProgress?: (loaded: number) => void,
    shouldStop?: () => boolean,
  ): Promise<MatrixEvent[]> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    let from = room?.prevBatch
    if (!room || !session || !from) return []
    const out: MatrixEvent[] = []
    const seen = new Set<string>()
    const MAX_PAGES = 300
    const MAX_ATTEMPTS = 5
    const PAGE_SIZE = 100
    // 上一页是否为「短页」（返回数 < PAGE_SIZE）：部分服务器（Tuwunel）翻到历史尽头时
    // 仍返回 end token，且该 token（负数计数 token）会让服务器带 filter 请求死循环挂死。
    // 短页后的下一页改用短超时探测，失败则视为到达尽头、以已收集数据宽容收尾。
    let shortPage = false
    for (let page = 0; page < MAX_PAGES && from; page++) {
      if (shouldStop?.()) throw new DOMException('导出已取消', 'AbortError')
      let res: RoomMessagesResponse | null = null
      let lastError: unknown = null
      for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
        if (shouldStop?.()) throw new DOMException('导出已取消', 'AbortError')
        try {
          res = await apiRoomMessages(
            session.homeserver,
            session.accessToken,
            roomId,
            from,
            'b',
            PAGE_SIZE,
            { types: ['m.room.message', 'm.sticker', 'm.room.redaction'] },
            AbortSignal.timeout(shortPage ? 8_000 : 20_000),
          )
          break
        } catch (error) {
          lastError = error
          // 429 限流：按服务器 retry_after_ms 退避后重试本页
          if (error instanceof MatrixApiError && error.status === 429) {
            const raw = error.data['retry_after_ms']
            const waitMs =
              typeof raw === 'number' && raw > 0
                ? Math.min(15_000, raw)
                : Math.min(15_000, 1500 * (attempt + 1))
            await delay(waitMs)
            continue
          }
          // 短页后的超时/网络错误：大概率是尽头 token 让服务器挂死，不再重试
          if (shortPage) break
          // 网络抖动 / 超时：短暂退避后重试
          await delay(800 * (attempt + 1))
        }
      }
      if (res === null) {
        // 短页后拉取失败：视为到达服务器历史尽头，以已收集数据正常完成导出
        if (shortPage) break
        throw lastError ?? new Error('拉取历史失败')
      }
      const chunk = res.chunk ?? []
      let oldest = Number.POSITIVE_INFINITY
      for (const ev of chunk) {
        if (!seen.has(ev.event_id)) {
          seen.add(ev.event_id)
          out.push(ev)
        }
        if (ev.origin_server_ts < oldest) oldest = ev.origin_server_ts
      }
      onProgress?.(out.length)
      const next = res.end
      // 历史尽头 / 服务器不再返回更多
      if (chunk.length === 0 || !next) break
      // end token 不再前进（部分服务器到达尽头的行为）：再翻无意义
      if (next === from && chunk.length > 0 && page > 0) break
      from = next
      // 记录本页是否为短页，供下一页的超时/宽容策略参考
      shortPage = chunk.length < PAGE_SIZE
      // 本页已出现早于窗口起点的事件：窗口外历史不再翻（窗口内的都已收集）
      if (range.startTs !== null && oldest < range.startTs) break
      // 页间节流，避免连续快速请求触发服务器限流
      await delay(120)
    }
    // 合并本地 timeline：翻页起点是 prevBatch（上次 sync 窗口起点），
    // 之后经 sync 增量收到的最新消息（还在 timeline 里）不在翻页范围内，
    // 不合并会缺失最近一段的聊天数据；未确认的本地回显（~local.*）不导出
    for (const ev of room.timeline) {
      if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') continue
      if (ev.unsigned?.local === true || ev.event_id.startsWith('~')) continue
      if (!seen.has(ev.event_id)) {
        seen.add(ev.event_id)
        out.push(ev)
      }
    }
    return out
      .filter((ev) => {
        const ts = ev.origin_server_ts
        if (range.startTs !== null && ts < range.startTs) return false
        if (range.endTs !== null && ts > range.endTs) return false
        return true
      })
      .sort((a, b) => a.origin_server_ts - b.origin_server_ts)
  }

  /** 加载话题串历史消息（/relations，打开话题串时拉取一次，之后靠 sync 增量） */
  async loadThread(roomId: string, rootId: string): Promise<void> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return
    // 已有缓存（含上次拉取结果）不重复拉
    if (room.threadMessages.has(rootId)) return
    room.threadMessages.set(rootId, [])
    try {
      const res = await apiGetThreadRelations(
        session.homeserver,
        session.accessToken,
        roomId,
        rootId,
        200,
      )
      for (const ev of res.chunk ?? []) {
        if (ev.type !== 'm.room.message') continue
        if (threadRootIdOf(ev) !== rootId) continue
        this.applyThreadMessage(room, ev, rootId)
      }
    } catch {
      // 拉取失败：清掉空缓存以便下次重试，面板仍显示 sync 已知的消息
      const list = room.threadMessages.get(rootId)
      if (list && list.length === 0) room.threadMessages.delete(rootId)
    }
  }

  /**
   * 话题串列表（v1 /threads，MSC3856）：服务端根事件 chunk（含 bundled 聚合）
   * 与本地 sync 已知的 threads 聚合合并，按最近活跃排序
   */
  async listThreads(roomId: string): Promise<ThreadListItem[]> {
    const room = this.rooms.get(roomId)
    const session = this.session.value
    if (!room || !session) return []
    const res = await apiGetThreads(
      session.homeserver,
      session.accessToken,
      roomId,
      'all',
      100,
    )
    const items: ThreadListItem[] = []
    const seen = new Set<string>()
    for (const root of res.chunk ?? []) {
      if (seen.has(root.event_id)) continue
      seen.add(root.event_id)
      // 根事件缓存进 orphanEvents：ThreadPanel / 回复引用可复用
      room.orphanEvents.set(root.event_id, root)
      const local = room.threads.get(root.event_id)
      const bundle = this.parseThreadBundle(root)
      items.push({
        rootId: root.event_id,
        rootEvent: root,
        replyCount: local?.replyCount ?? bundle.count ?? 0,
        latestTs: Math.max(
          local?.latestTs ?? 0,
          bundle.latestTs ?? 0,
          root.origin_server_ts,
        ),
        latestSender: local?.latestSender ?? bundle.latestSender ?? root.sender,
      })
    }
    // 本地 sync 已知、但不在服务端 chunk 里的串（如刚发还没入库的）
    for (const [rootId, info] of room.threads) {
      if (seen.has(rootId)) continue
      const rootEvent =
        room.timeline.find((e) => e.event_id === rootId) ?? room.orphanEvents.get(rootId)
      if (!rootEvent) continue
      seen.add(rootId)
      items.push({
        rootId,
        rootEvent,
        replyCount: info.replyCount,
        latestTs: info.latestTs,
        latestSender: info.latestSender,
      })
    }
    items.sort((a, b) => b.latestTs - a.latestTs)
    return items
  }

  /** 解析根事件 bundled 聚合：unsigned["m.relations"]["m.thread"] */
  private parseThreadBundle(root: MatrixEvent): {
    count?: number
    latestTs?: number
    latestSender?: string
  } {
    const unsigned = root.unsigned
    if (!unsigned) return {}
    const relations = unsigned['m.relations']
    if (!isRecord(relations)) return {}
    const bundle = relations['m.thread']
    if (!isRecord(bundle)) return {}
    const latest = bundle['latest_event']
    return {
      count: readNumber(bundle['count']),
      latestTs: isRecord(latest) ? readNumber(latest['origin_server_ts']) : undefined,
      latestSender: isRecord(latest) ? readString(latest['sender']) : undefined,
    }
  }

  /** 把事件拉进 orphanEvents 缓存（回复引用兜底），返回事件 */
  async fetchEventInto(roomId: string, eventId: string): Promise<MatrixEvent | null> {
    const room = this.rooms.get(roomId)
    if (!room) return null
    const local =
      room.timeline.find((e) => e.event_id === eventId) ?? room.orphanEvents.get(eventId)
    if (local) return local
    const session = this.session.value
    if (!session) return null
    try {
      const ev = await apiGetEvent(session.homeserver, session.accessToken, roomId, eventId)
      room.orphanEvents.set(eventId, ev)
      return ev
    } catch {
      return null
    }
  }

  /** 消息跳转请求（MessageList 滚动定位 + 高亮用，nonce 保证同事件可重复触发） */
  readonly jumpRequest = ref<{ eventId: string; nonce: number } | null>(null)
  private jumpNonce = 0

  /** 跳转到房间内某条消息：不在当前时间线时用 /context 窗口替换时间线 */
  async jumpToEvent(roomId: string, eventId: string): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room) return
    // 未读分隔线锚点在跳转窗口里无意义，先清掉
    room.unreadMarkerEventId = null
    if (room.timeline.some((e) => e.event_id === eventId)) {
      this.jumpRequest.value = { eventId, nonce: ++this.jumpNonce }
      return
    }
    try {
      const ctx = await apiGetEventContext(
        session.homeserver,
        session.accessToken,
        roomId,
        eventId,
        20,
      )
      // 用上下文窗口替换时间线（旧 → 新，去重保序）；标记为历史窗口（回到最新浮条消费）
      const windowEvents = [
        ...(ctx.events_before ?? []),
        ctx.event,
        ...(ctx.events_after ?? []),
      ]
      const seen = new Set<string>()
      room.timeline.splice(0, room.timeline.length)
      for (const ev of windowEvents) {
        if (seen.has(ev.event_id)) continue
        seen.add(ev.event_id)
        this.applyTimelineEvent(room, ev, true)
      }
      if (ctx.start) {
        room.prevBatch = ctx.start
        room.historyExhausted = false
      }
      room.contextJumped = true
      this.jumpRequest.value = { eventId, nonce: ++this.jumpNonce }
    } catch {
      /* 上下文拉取失败：保持已切换房间的现状 */
    }
  }

  /**
   * 跳转查看历史后回到最新：拉取最新一页消息替换时间线窗口
   * （dir=b 不带 from = 从最新往回取），滚动定位到最新一条
   */
  async backToLatest(roomId: string): Promise<void> {
    const session = this.session.value
    const room = this.rooms.get(roomId)
    if (!session || !room) return
    try {
      const res = await apiRoomMessages(
        session.homeserver,
        session.accessToken,
        roomId,
        undefined,
        'b',
        60,
      )
      // dir=b 的 chunk 由新到旧：反转为旧 → 新后去重保序回填
      const events = [...(res.chunk ?? [])].reverse()
      const seen = new Set<string>()
      room.timeline.splice(0, room.timeline.length)
      for (const ev of events) {
        if (seen.has(ev.event_id)) continue
        seen.add(ev.event_id)
        this.applyTimelineEvent(room, ev, true)
      }
      if (res.end) {
        room.prevBatch = res.end
        room.historyExhausted = false
      }
      room.contextJumped = false
      // 回到最新后旧的未读锚点已无意义，清掉避免窗口顶部出现残留分隔线
      room.unreadMarkerEventId = null
      const last = events[events.length - 1]
      if (last) this.jumpRequest.value = { eventId: last.event_id, nonce: ++this.jumpNonce }
    } catch {
      /* 拉取失败：保持当前历史窗口 */
    }
  }

  /**
   * 跳到某日期（MSC3030）：按时间戳定位最接近的事件后复用 jumpToEvent。
   * dir=f 早于房间首条消息无结果时回退 dir=b；两个方向都 404 返回 false
   */
  async jumpToDate(roomId: string, ts: number): Promise<boolean> {
    const session = this.session.value
    if (!session) return false
    let hit: TimestampToEventResult | null = null
    try {
      hit = await apiTimestampToEvent(session.homeserver, session.accessToken, roomId, ts, 'f')
    } catch {
      try {
        hit = await apiTimestampToEvent(session.homeserver, session.accessToken, roomId, ts, 'b')
      } catch {
        return false
      }
    }
    await this.jumpToEvent(roomId, hit.event_id)
    return true
  }

  // ---------- 目录搜索 / 在线状态 ----------

  /** 用户目录搜索（term 为空 = 列出全部可见用户；服务器上限 500） */
  async searchUsers(term: string, limit = 20): Promise<DirectoryUser[]> {
    const session = this.session.value
    if (!session) return []
    const res = await apiSearchUsers(session.homeserver, session.accessToken, term, limit)
    return res.results ?? []
  }

  /** 全文搜索已加入房间的消息（服务端搜索；传 batch 翻下一页；roomId 限定在单房间内搜） */
  async searchMessages(
    term: string,
    batch?: string,
    limit = 20,
    roomId?: string,
  ): Promise<{ hits: SearchHit[]; nextBatch: string | null; total: number }> {
    const session = this.session.value
    if (!session) return { hits: [], nextBatch: null, total: 0 }
    const res = await apiSearchEvents(
      session.homeserver,
      session.accessToken,
      term,
      limit,
      batch,
      roomId ? [roomId] : undefined,
    )
    const hits: SearchHit[] = []
    for (const item of res.search_categories.room_events.results ?? []) {
      const ev = item.result
      if (!ev || !ev.room_id) continue
      // 只展示当前已加入（本地可见）的房间
      if (!this.rooms.has(ev.room_id)) continue
      hits.push({ roomId: ev.room_id, event: ev })
    }
    return {
      hits,
      nextBatch: res.search_categories.room_events.next_batch ?? null,
      total: res.search_categories.room_events.count ?? hits.length,
    }
  }

  /** 公开房间目录（传 since = 上一页 next_batch 翻下一页；nextBatch 为 null 表示翻完） */
  async listPublicRooms(
    limit = 60,
    since?: string,
  ): Promise<{ rooms: PublicRoom[]; nextBatch: string | null }> {
    const session = this.session.value
    if (!session) return { rooms: [], nextBatch: null }
    const res = await apiPublicRooms(session.homeserver, session.accessToken, limit, since)
    return { rooms: res.chunk ?? [], nextBatch: res.next_batch ?? null }
  }

  /**
   * 房间摘要（MSC3266，加入前预览）。
   * 支持房间 ID 或 #别名；别名时自动带 via=别名服务器，服务器未知房间会走 federation 拉取。
   */
  async getRoomSummary(roomIdOrAlias: string): Promise<RoomSummaryInfo> {
    const session = this.session.value
    if (!session) throw new Error('未登录')
    const target = roomIdOrAlias.trim()
    const via = /^#.+:(.+)$/.exec(target)?.[1]
    return apiRoomSummary(session.homeserver, session.accessToken, target, via)
  }

  /**
   * URL 预览（og 标签，消息内链接卡片）。
   * 失败/无 og 数据返回 null 并缓存该 URL；服务器不支持（M_FEATURE_DISABLED /
   * M_FORBIDDEN）时全局停试，其余错误（目标页不可达等）仅按 URL 缓存。
   */
  async getUrlPreview(url: string): Promise<UrlPreview | null> {
    if (!this.urlPreviewSupported) return null
    if (this.urlPreviewCache.has(url)) {
      return this.urlPreviewCache.get(url) ?? null
    }
    let pending = this.urlPreviewInflight.get(url)
    if (!pending) {
      const session = this.session.value
      if (!session) return null
      pending = (async () => {
        try {
          const res = await apiUrlPreview(
            session.homeserver,
            session.accessToken,
            url,
            Date.now(),
          )
          const useful =
            res['og:title'] || res['og:description'] || res['og:image']
          const preview: UrlPreview | null = useful ? res : null
          this.urlPreviewCache.set(url, preview)
          return preview
        } catch (error) {
          if (
            error instanceof MatrixApiError &&
            error.errcode === 'M_FEATURE_DISABLED'
          ) {
            // 服务器未编译 url_preview：全局停试
            this.urlPreviewSupported = false
          }
          // M_FORBIDDEN = 该 URL 不在白名单（按 URL 拒绝，白名单内域名仍可用）；
          // 其余失败（目标页不可达等）同样仅按 URL 缓存
          this.urlPreviewCache.set(url, null)
          return null
        } finally {
          this.urlPreviewInflight.delete(url)
        }
      })()
      this.urlPreviewInflight.set(url, pending)
    }
    return pending
  }

  /**
   * 设置我的在线状态并持久化（之后每次 /sync 按该状态上报：
   * online / unavailable 正常在线，offline 隐身不在线给别人看）
   */
  async setPresence(presence: PresenceInfo['presence'], statusMsg?: string): Promise<void> {
    const session = this.session.value
    if (!session) return
    await apiSetPresence(session.homeserver, session.accessToken, session.userId, {
      presence,
      ...(statusMsg !== undefined ? { statusMsg } : {}),
    })
    const mode = presence === 'unknown' ? 'online' : presence
    localStorage.setItem(PRESENCE_MODE_KEY, mode)
    // 本地立即生效（自己的状态不依赖 presence 同步事件）
    this.presences.set(session.userId, {
      presence: mode,
      ...(statusMsg !== undefined ? { statusMsg } : {}),
      currentlyActive: mode === 'online',
    })
  }

  /** 我的在线状态（含状态文案；未设置过时 online 兜底） */
  myPresence(): PresenceInfo {
    const session = this.session.value
    return this.presences.get(session?.userId ?? '') ?? { presence: 'online' }
  }

  /** /sync 长轮询应上报的状态（持久化的在线状态偏好） */
  private syncSetPresence(): 'online' | 'offline' | 'unavailable' {
    const mode = localStorage.getItem(PRESENCE_MODE_KEY)
    return mode === 'offline' || mode === 'unavailable' ? mode : 'online'
  }

  /** 某用户当前在线状态（无记录视为 unknown：联邦用户的状态常不经 sync 下发） */
  presenceOf(userId: string): PresenceInfo['presence'] {
    return this.presences.get(userId)?.presence ?? 'unknown'
  }

  /**
   * 按需拉取某用户在线状态（GET /presence/{userId}/status，需共享房间）。
   * 联邦用户由服务器返回已联邦化的状态；无记录 / 不可见时 404，保持 unknown 不误报离线。
   * 60 秒冷却 + 在途去重，失败静默（下次挂载/开卡再试）。
   */
  async fetchPresence(userId: string): Promise<void> {
    const session = this.session.value
    if (!session || userId === session.userId) return
    const inflight = this.presenceInflight.get(userId)
    if (inflight) {
      await inflight
      return
    }
    if (Date.now() - (this.presenceCheckedAt.get(userId) ?? 0) < 60_000) return
    this.presenceCheckedAt.set(userId, Date.now())
    const pending = (async () => {
      try {
        const info = await apiGetPresence(session.homeserver, session.accessToken, userId)
        // unknown 查询结果不落缓存，避免把「查不到」钉死；其余覆盖更新
        if (info.presence !== 'unknown') this.presences.set(userId, info)
      } catch {
        /* 无共享房间 / 服务器无该联邦用户状态：保持现状 */
      } finally {
        this.presenceInflight.delete(userId)
      }
    })()
    this.presenceInflight.set(userId, pending)
    await pending
  }

  // ---------- 媒体 ----------

  /** mxc:// → 缩略图 blob URL（带缓存与并发去重） */
  resolveMedia(mxc: string, width: number, height: number): Promise<string> {
    const key = `${mxc}@${width}`
    const cached = this.mediaCache.get(key)
    if (cached) return Promise.resolve(cached)
    let pending = this.mediaPromises.get(key)
    if (!pending) {
      const session = this.session.value
      if (!session) return Promise.reject(new Error('not logged in'))
      pending = fetchMediaThumbnail(
        session.homeserver,
        session.accessToken,
        mxc,
        width,
        height,
      ).then((blob) => {
        const url = URL.createObjectURL(blob)
        this.mediaCache.set(key, url)
        this.mediaPromises.delete(key)
        return url
      })
      this.mediaPromises.set(key, pending)
    }
    return pending
  }

  /** mxc:// → 原始媒体 blob URL（带缓存） */
  resolveMediaDownload(mxc: string): Promise<string> {
    const key = `dl:${mxc}`
    const cached = this.mediaCache.get(key)
    if (cached) return Promise.resolve(cached)
    let pending = this.mediaPromises.get(key)
    if (!pending) {
      const session = this.session.value
      if (!session) return Promise.reject(new Error('not logged in'))
      pending = fetchMediaDownload(session.homeserver, session.accessToken, mxc).then((blob) => {
        const url = URL.createObjectURL(blob)
        this.mediaCache.set(key, url)
        this.mediaPromises.delete(key)
        return url
      })
      this.mediaPromises.set(key, pending)
    }
    return pending
  }

  /** 图片：缩略图失败时回退原图 */
  resolveImage(mxc: string, width: number): Promise<string> {
    return this.resolveMedia(mxc, width, width).catch(() => this.resolveMediaDownload(mxc))
  }

  /**
   * mxc → 原始媒体 Blob（批量导出用）：不走缓存，
   * 带超时与取消轮询，单个媒体挂死不会卡住整个导出流程
   */
  downloadMediaBlob(mxc: string, timeoutMs: number, isCancelled: () => boolean): Promise<Blob> {
    const session = this.session.value
    if (!session) return Promise.reject(new Error('not logged in'))
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    const poll = setInterval(() => {
      if (isCancelled()) ctrl.abort()
    }, 250)
    return fetchMediaDownload(session.homeserver, session.accessToken, mxc, ctrl.signal)
      .finally(() => {
        clearTimeout(timer)
        clearInterval(poll)
      })
  }

  // ---------- 展示辅助 ----------

  /** 房间显示名：名称 > 成员昵称 > 别名 > roomId */
  roomDisplayName(room: ChatRoom): string {
    if (room.nameOverride) return room.nameOverride
    const others = this.otherMembers(room)
    if (others.length > 0) {
      const names = others.slice(0, 3).map((m) => m.displayName)
      const suffix = others.length > 3 ? ` 等${others.length}人` : ''
      return `${names.join('、')}${suffix}`
    }
    if (room.canonicalAlias) return room.canonicalAlias
    return room.roomId
  }

  /** 房间头像：房间头像 > 对端/第一个成员头像 */
  roomAvatarMxc(room: ChatRoom): string | undefined {
    if (room.avatarMxc) return room.avatarMxc
    return this.otherMembers(room)[0]?.avatarMxc
  }

  /** 除我以外的成员（成员缺失时用 heroes 兜底） */
  otherMembers(room: ChatRoom): RoomMember[] {
    const me = this.me.value
    const joined = Array.from(room.members.values()).filter(
      (m) => m.userId !== me && (m.membership === 'join' || m.membership === 'invite'),
    )
    if (joined.length > 0) return joined
    return room.heroIds
      .filter((id) => id !== me)
      .map((id) => ({ userId: id, displayName: id, membership: 'join' }))
  }

  memberName(room: ChatRoom, userId: string): string {
    return room.members.get(userId)?.displayName ?? userId
  }

  /** 展示用发送者名：中继转发消息优先用转发者昵称，否则成员昵称 */
  senderDisplayNameOf(room: ChatRoom, ev: MatrixEvent): string {
    const relay = stripRelayPrefix(readString(ev.content['body']) ?? '').relay
    return relay?.name ?? this.memberName(room, ev.sender)
  }

  /** 房间列表/预览用：最后一条事件的一句话摘要 */
  roomPreview(room: ChatRoom): string {
    const last = room.lastPreviewEvent ?? room.timeline[room.timeline.length - 1]
    return last ? this.eventPreview(room, last) : '还没有消息，来打个招呼吧'
  }

  /** 事件的一句话摘要（含回应/撤回/编辑） */
  eventPreview(room: ChatRoom, ev: MatrixEvent): string {
    const sender = this.senderDisplayNameOf(room, ev)
    if (ev.type === 'm.reaction') {
      const relates = ev.content['m.relates_to']
      const key = isRecord(relates) ? readString(relates['key']) : undefined
      return `${sender} ${key ?? '回应了消息'}`
    }
    if (ev.type === 'm.room.redaction') {
      return `${sender} 撤回了一条消息`
    }
    if (ev.type === 'm.sticker') {
      const body = messageBodyOf(ev)
      return `${sender}: [表情包]${body ? ` ${body}` : ''}`
    }
    if (ev.type === 'm.poll.start') {
      const q = isRecord(ev.content['question'])
        ? readString(ev.content['question']['org.matrix.msc1767.text'])
        : undefined
      return `${sender}: [投票]${q ? ` ${q}` : ''}`
    }
    if (ev.type === 'm.poll.response') return `${sender} 投了票`
    if (ev.type === 'm.poll.end') return `${sender} 结束了投票`
    if (ev.type === 'm.room.message') {
      if (room.redactedIds.has(ev.event_id)) return `${sender} 撤回了一条消息`
      const edit = room.edits.get(ev.event_id)
      const effective = edit ?? ev
      const msgtype = readString(effective.content['msgtype']) ?? 'm.text'
      const body = stripReplyFallback(messageBodyOf(effective)).replace(/\s+/g, ' ').trim()
      const suffix = edit ? '（已编辑）' : ''
      if (msgtype === 'm.image') return `${sender}: [图片]${suffix}`
      if (msgtype === 'm.audio') return `${sender}: [语音]${suffix}`
      if (msgtype === 'm.video') return `${sender}: [视频]${suffix}`
      if (msgtype === 'm.file') return `${sender}: [文件]${suffix}`
      if (msgtype === 'm.emote') return `* ${sender} ${body}${suffix}`
      return `${sender}: ${body}${suffix}`
    }
    return eventSystemText(room, ev) || '…'
  }
}

export const matrix = new MatrixClient()

export function useMatrix(): MatrixClient {
  return matrix
}
