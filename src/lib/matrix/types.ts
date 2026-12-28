/**
 * Matrix client-server API 事件与同步模型
 * 只声明本客户端用到的字段，内容统一以 Record<string, unknown> 保存，按需读取
 */

export interface MatrixEventUnsigned {
  transaction_id?: string
  age?: number
  /** 本客户端本地回显标记（服务端不会下发） */
  local?: boolean
  /** 本地发送失败标记 */
  failed?: boolean
  [key: string]: unknown
}

export interface MatrixEvent {
  event_id: string
  type: string
  sender: string
  origin_server_ts: number
  state_key?: string
  content: Record<string, unknown>
  /** room versions < 11：撤回目标事件 id（v11+ 改在 content.redacts） */
  redacts?: string
  /** room versions < 11：前一版 state 内容（改名/换头像判断用；v11+ 改在 unsigned.prev_content） */
  prev_content?: Record<string, unknown>
  /** 上下文/搜索等接口返回的事件会带房间 id（sync 事件没有） */
  room_id?: string
  unsigned?: MatrixEventUnsigned
}

export interface SyncRoomSummary {
  'm.heroes'?: string[]
  'm.joined_member_count'?: number
}

export interface SyncTimeline {
  events: MatrixEvent[]
  limited?: boolean
  prev_batch?: string
}

export interface SyncRoomUnread {
  notification_count?: number
  highlight_count?: number
}

export interface SyncJoinedRoom {
  state?: { events: MatrixEvent[] }
  timeline?: SyncTimeline
  ephemeral?: { events: MatrixEvent[] }
  account_data?: { events: MatrixEvent[] }
  unread_notifications?: SyncRoomUnread
  summary?: SyncRoomSummary
}

export interface SyncInvitedRoom {
  invite_state?: { events: MatrixEvent[] }
}

/** sync rooms.knock 分区（MSC2403 敲门中的房间） */
export interface SyncKnockedRoom {
  knock_state?: { events: MatrixEvent[] }
}

export interface SyncResponse {
  next_batch: string
  rooms?: {
    join?: Record<string, SyncJoinedRoom>
    invite?: Record<string, SyncInvitedRoom>
    knock?: Record<string, SyncKnockedRoom>
    leave?: Record<string, unknown>
  }
  presence?: { events?: MatrixEvent[] }
  account_data?: { events: MatrixEvent[] }
}

export interface LoginResult {
  user_id: string
  access_token: string
  device_id: string
  /** MSC2918：请求 refresh_token: true 时返回，用于 access token 过期后换新 */
  refresh_token?: string
  /** access token 有效期（毫秒）；无 refresh token 的会话为空 = 永不过期 */
  expires_in?: number
}

/** POST /refresh 响应（MSC2918） */
export interface RefreshResult {
  access_token: string
  /** 轮换后的新 refresh token（服务器可能不轮换则省略） */
  refresh_token?: string
  expires_in_ms?: number
}

/** SSO 认证源（GET /login 的 m.login.sso 流里携带，MSC2858） */
export interface IdentityProvider {
  id: string
  name?: string
  brand?: string
}

/** 登录方式列表（GET /_matrix/client/v3/login） */
export interface LoginFlowsResponse {
  flows: Array<{
    type: string
    identity_providers?: IdentityProvider[]
  }>
}

/** 扫码登录二维码内容（MSC4108：rendezvous 通道地址 + 通道密钥） */
export interface RendezvousQrPayload {
  algorithm: string
  url: string
  key: string
}

/** POST /login/get_token 响应（MSC3882：一次性登录票据） */
export interface LoginTokenResult {
  login_token: string
  /** 票据有效毫秒数（新版 spec 字段名 expires_in_ms；旧字段 expires_in 兜底） */
  expires_in_ms?: number
  expires_in?: number
}

/** 申请登录票据结果：直接拿到票据，或需要先过 UIA 验证 */
export type LoginTokenOutcome =
  | { kind: 'token'; result: LoginTokenResult }
  | { kind: 'challenge'; challenge: UiaaChallenge }


/** GET /versions 的 server 块（MSC4383：CS 侧对齐 federation /version） */
export interface ServerVersionInfo {
  name?: string
  version?: string
  compiler?: string
}

/** GET /versions 完整响应：规范版本 + 不稳定特性旗标 + 服务器信息 */
export interface VersionsResponse {
  versions: string[]
  unstable_features?: Record<string, boolean>
  server?: ServerVersionInfo
}

/** GET /_matrix/client/v1/mutual_rooms 响应（MSC2666：与某用户共同的房间） */
export interface MutualRoomsResponse {
  joined: string[]
  count: number
  next_batch?: string
}

/** UIA 交互式认证挑战（401 响应体：可用认证方式 + 会话 id） */
export interface UiaaChallenge {
  flows: Array<{ stages: string[] }>
  session?: string
  completed?: string[]
  params?: Record<string, unknown>
}

export interface RoomMember {
  userId: string
  displayName: string
  avatarMxc?: string
  membership: string
}

/** 表情回应聚合条目 */
export interface ReactionEntry {
  key: string
  senders: string[]
  eventIds: string[]
}

/** 已读回执（谁读到了哪条事件） */
export interface ReadReceipt {
  eventId: string
  ts: number
}

/** 话题串（thread）聚合信息 */
export interface ThreadInfo {
  rootId: string
  /** 串内消息数 */
  replyCount: number
  latestEventId: string
  latestTs: number
  latestSender: string
  /** 我是否参与过（发过串内消息） */
  participated: boolean
}

/** @ 提及草稿：发送时由输入框组装，写入 m.mentions + formatted_body pill */
export interface MentionDraft {
  /** 已选中的成员 pill：显示文本（含 @ 前缀）→ 用户 ID */
  pills: { label: string; userId: string }[]
  /** 是否包含 @room 整房提醒 */
  atRoom: boolean
}

/** 房间共享表情包的图片条目（m.room.image_pack 的 images[shortcode]） */
export interface RoomImagePackImage {
  /** mxc 媒体地址 */
  url: string
  /** 文本描述/替代文本（发贴纸时作为 body） */
  body?: string
  /** 图片信息（m.sticker 同款 ImageInfo） */
  info?: Record<string, unknown>
}

/** 房间共享表情包（m.room.image_pack 正式规范；分包状态按 packId 合并后对外呈现） */
export interface RoomImagePack {
  /** 包唯一 id（状态事件 state_key 或分包元数据中的 pack_id） */
  packId: string
  /** 展示名（pack.display_name；缺省空串） */
  name: string
  /** usage：emoticon / sticker（缺省视为两者皆可） */
  usage: string[]
  /** shortcode → 图片 */
  images: Map<string, RoomImagePackImage>
}

export interface ChatRoom {
  roomId: string
  /** join | invite | knock（敲门等待通过；leave 的房间直接移除） */
  membershipState: 'join' | 'invite' | 'knock'
  /** m.room.name 设置的房间名 */
  nameOverride?: string
  canonicalAlias?: string
  avatarMxc?: string
  /** m.room.topic */
  topic?: string
  /** 是否为私聊（m.direct / is_direct 标记） */
  isDirect: boolean
  directPeerId?: string
  /** 邀请我的人（membershipState === 'invite' 时有值） */
  inviterId?: string
  /** m.room.encryption 存在即视为已加密房间 */
  encrypted: boolean
  /** m.room.join_rules（invite | knock | public | restricted…），未知则 undefined */
  joinRule?: string
  /** 置顶（m.favourite 标签） */
  pinned: boolean
  /** 低优先级（m.lowpriority 标签；列表沉底分组，其余功能不受影响） */
  lowPriority: boolean
  /** 自定义分组标签（m.tag 的 u.* 命名空间，存原始键如 'u.工作'） */
  userTags: string[]
  members: Map<string, RoomMember>
  heroIds: string[]
  joinedCount: number
  /** m.room.power_levels 原始内容 */
  powerLevels?: Record<string, unknown>
  /** m.room.create 的 type（m.space = 空间；undefined = 普通房间） */
  roomType?: string
  /** 房间创建者（content.creator；v11+ 无该字段时取 create 事件 sender） */
  creator?: string
  /** 房间版本（m.room.create content.room_version，如 '11'） */
  roomVersion?: string
  /** 空间子房间：m.space.child state_key（子房间 ID）→ 条目（空 content = 已移除） */
  spaceChildren: Map<string, SpaceChild>
  /** 置顶消息 id 列表（m.room.pinned_events content.pinned，旧 → 新） */
  pinnedEventIds: string[]  /** 气泡事件（消息/系统事件），旧 → 新 */
  timeline: MatrixEvent[]
  /** 回应：目标事件 id → emoji → 聚合条目 */
  reactions: Map<string, Map<string, ReactionEntry>>
  /** 房间表情包（im.ponies.room_emotes，MSC2545）：state_key → shortcode → mxc */
  roomEmotePacks: Map<string, Map<string, string>>
  /** 房间共享表情包（m.room.image_pack 正式规范）：state_key → 解析结果（读取时按 packId 合并分包） */
  imagePackStates: Map<string, RoomImagePack>
  /** 回应事件 id → 位置（撤回清理用） */
  reactionIndex: Map<string, { targetId: string; key: string }>
  /** 被撤回的事件 id */
  redactedIds: Set<string>
  /** 被撤回事件 id → 撤回操作者（管理员撤回他人消息时 ≠ 原作者） */
  redactedBy: Map<string, string>
  /** 被撤回事件 id → 撤回理由（redaction content.reason，无理由则无条目） */
  redactReasons: Map<string, string>
  /** 消息编辑：原事件 id → 最新编辑事件 */
  edits: Map<string, MatrixEvent>
  /** 不在时间线内、被引用兜底缓存的事件（回复引用等） */
  orphanEvents: Map<string, MatrixEvent>
  /** 话题串：根事件 id → 聚合信息（有串内消息才有条目） */
  threads: Map<string, ThreadInfo>
  /** 话题串消息缓存：根事件 id → 串内消息（旧 → 新；打开话题串或 sync 增量时填充） */
  threadMessages: Map<string, MatrixEvent[]>
  /** 投票响应/结束事件（m.poll.response / m.poll.end，不进时间线；PollCard 增量聚合用） */
  pollEvents: MatrixEvent[]
  /** 其它用户的已读回执：userId → 回执 */
  readReceipts: Map<string, ReadReceipt>
  /** m.fully_read 账号数据：我已读到的位置 */
  fullyReadEventId: string | null
  /** 云端草稿（房间级账号数据 im.somoe.draft；null = 无草稿） */
  draftText: string | null
  /** 房间私有备注（房间级账号数据 im.somoe.room_note；仅自己可见，多设备同步；null = 无备注） */
  noteText: string | null
  /** 未读分隔线锚点（进入房间/离开底部时快照，仅展示用） */
  unreadMarkerEventId: string | null
  /** 列表预览用最后一个事件（含 reaction / redaction / edit） */
  lastPreviewEvent: MatrixEvent | null
  prevBatch?: string
  historyExhausted: boolean
  /** 时间线当前是「跳转拉取的历史窗口」而非最新消息（jumpToEvent 上下文替换后置 true） */
  contextJumped: boolean
  notificationCount: number
  highlightCount: number
  /** acknowledgeRoom 后的短期防回写窗口（ms 时间戳）：窗口内忽略 sync 回传的旧服务端未读计数，避免竞态把已清零的未读又改回 99+ */
  ackGuardUntil: number
  typingUsers: string[]
  lastActivityTs: number
}

export interface MatrixSession {
  homeserver: string
  userId: string
  accessToken: string
  deviceId: string
  /** MSC2918 refresh token（可选；旧会话无此字段） */
  refreshToken?: string
}

export interface RoomMessagesResponse {
  chunk: MatrixEvent[]
  start?: string
  end?: string
}

/** GET /context 响应（围绕目标事件的事件窗口） */
export interface EventContextResponse {
  event: MatrixEvent
  events_before?: MatrixEvent[]
  events_after?: MatrixEvent[]
  start?: string
  end?: string
  state?: MatrixEvent[]
}

/** GET /relations/{eventId}/m.thread 响应（话题串消息） */
export interface RelationsResponse {
  chunk?: MatrixEvent[]
  next_batch?: string
  prev_batch?: string
}

/** GET /threads 响应（房间话题串根事件列表，MSC3856） */
export interface ThreadsListResponse {
  chunk?: MatrixEvent[]
  next_batch?: string
}

/** 已登录设备（会话管理） */
export interface DeviceInfo {
  device_id: string
  display_name?: string
  last_seen_ip?: string
  last_seen_ts?: number
}

/** 用户目录搜索结果 */
export interface DirectoryUser {
  user_id: string
  display_name?: string
  avatar_url?: string
}

/** 房间目录（公开房间）条目 */
export interface PublicRoom {
  room_id: string
  name?: string
  topic?: string
  canonical_alias?: string
  num_joined_members?: number
  avatar_url?: string
  join_rule?: string
  world_readable?: boolean
  guest_can_join?: boolean
  /** m.space / m.custom…（null = 普通房间） */
  room_type?: string | null
}

/** 空间子房间条目（m.space.child state event） */
export interface SpaceChild {
  childRoomId: string
  /** 可经哪些服务器到达该子房间（联邦路由用） */
  via: string[]
  /** 排序键（可选） */
  order?: string
  /** 是否为空间推荐房间 */
  suggested?: boolean
}

/** MSC2946 空间层级条目（/hierarchy 返回的房间摘要） */
export interface SpaceHierarchyRoom {
  room_id: string
  name?: string
  topic?: string
  canonical_alias?: string
  avatar_url?: string
  num_joined_members?: number
  join_rule?: string
  world_readable?: boolean
  guest_can_join?: boolean
  room_type?: string | null
  /** 该房间的 m.space.child state（列直接子房间；根房间视角遍历用） */
  children_state?: SpaceChildStateEvent[]
}

/** m.space.child state event（children_state 数组元素） */
export interface SpaceChildStateEvent {
  type: 'm.space.child'
  state_key: string
  sender: string
  content: {
    via?: string[]
    order?: string
    suggested?: boolean
  }
}

/** MSC2946 /hierarchy 分页响应 */
export interface SpaceHierarchyResponse {
  rooms: SpaceHierarchyRoom[]
  next_batch?: string
}

/** 公开房间目录分页响应 */
export interface PublicRoomsResponse {
  chunk?: PublicRoom[]
  /** 下一页游标（无 = 已翻完） */
  next_batch?: string
  total_room_count_estimate?: number
}

/** MSC3266 房间摘要（加入前预览；联邦房间由服务器经 federation 拉取） */
export interface RoomSummaryInfo {
  room_id: string
  canonical_alias?: string
  avatar_url?: string
  guest_can_join?: boolean
  name?: string
  num_joined_members?: number
  topic?: string
  world_readable?: boolean
  /** public / knock / invite / restricted / private */
  join_rule?: string
  /** m.space / m.custom…（null = 普通房间） */
  room_type?: string | null
  room_version?: string
  /** 已加密时的算法（如 m.megolm.v1.aes-sha2），null = 未加密 */
  encryption?: string | null
  /** 我在房内的成员状态（join / invite / knock / leave / ban） */
  membership?: string
}

/** URL 预览（GET /v1/media/preview_url；og 标签，键名保持 JSON 原样） */
export interface UrlPreview {
  'og:title'?: string
  'og:description'?: string
  'og:image'?: string
  'og:image:width'?: number
  'og:image:height'?: number
  'og:type'?: string
  'og:url'?: string
}

/** 全文搜索结果条目 */
export interface SearchResultItem {
  rank?: number
  result?: MatrixEvent
  context?: {
    start?: string
    end?: string
    events_before?: MatrixEvent[]
    events_after?: MatrixEvent[]
  }
}

/** POST /search 响应 */
export interface SearchResponse {
  search_categories: {
    room_events: {
      count?: number
      next_batch?: string
      highlights?: string[]
      results?: SearchResultItem[]
    }
  }
}

/** GET /capabilities 响应（服务器能力，只声明用到的字段） */
export interface CapabilitiesResponse {
  capabilities?: {
    'm.change_password'?: { enabled?: boolean }
    'm.set_displayname'?: { enabled?: boolean }
    'm.set_avatar_url'?: { enabled?: boolean }
    /** default = 默认房间版本；available = 版本 → 状态 */
    'm.room_versions'?: {
      default?: string
      available?: Record<string, string>
    }
    /** MSC4140 定时事件（缺失 = 服务器不支持） */
    'm.delayed_events'?: {
      max_delay_ms?: number
      max_scheduled?: number
    }
    [key: string]: unknown
  }
}

/** 定时消息（MSC4140 delayed_events 列表条目，已归一化） */
export interface ScheduledMessageInfo {
  delayId: string
  roomId: string
  eventType: string
  content: Record<string, unknown>
  /** 延迟毫秒数 */
  delay: number
  /** 开始计时的时间戳（ms）；预计发送时刻 = runningSince + delay */
  runningSince: number
}

/** GET timestamp_to_event 响应（MSC3030） */
export interface TimestampToEventResult {
  event_id: string
  origin_server_ts: number
}

/** POST /account/password/email/requestToken 响应 */
export interface RequestTokenResult {
  sid: string
}

/** 在线状态（unknown = 暂无数据：联邦用户的状态常不经 sync 下发，需按需查询） */
export interface PresenceInfo {
  presence: 'online' | 'offline' | 'unavailable' | 'unknown'
  lastActiveAgo?: number
  statusMsg?: string
  currentlyActive?: boolean
}

/** push rule（只声明用到的字段） */
export interface PushRule {
  rule_id: string
  default?: boolean
  enabled?: boolean
  actions?: unknown[]
  conditions?: unknown[]
  pattern?: string
}

/** GET /pushrules/ 响应 */
export interface PushRulesResponse {
  global?: {
    content?: PushRule[]
    override?: PushRule[]
    room?: PushRule[]
    sender?: PushRule[]
    underride?: PushRule[]
  }
}

/** 自定义关键字提醒规则（content push rule） */
export interface KeywordPushRule {
  ruleId: string
  pattern: string
  enabled: boolean
}

/** 已绑定的第三方账号（邮箱等） */
export interface ThreepidInfo {
  medium: string
  address: string
  added_at?: number
}

/** 判断是否为普通对象（非数组、非 null） */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 读取字符串字段，类型不符返回 undefined */
export function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** 读取数字字段，类型不符返回 undefined */
export function readNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

/** 读取字符串数组字段（m.space.child 的 via 等），类型不符返回空数组 */
export function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.filter((v): v is string => typeof v === 'string')
}
