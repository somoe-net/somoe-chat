/**
 * Matrix client-server API v3 HTTP 层
 * 全部走 https://chat.gbk.ink（可换），经 nginx 反代到 Tuwunel 2.0.0
 * 覆盖：登录/注册、同步、消息收发、房间与成员管理、账号、目录、在线状态、媒体
 */
import { chatConfig } from '../../config/chat.config'
import type {
  CapabilitiesResponse,
  DeviceInfo,
  DirectoryUser,
  EventContextResponse,
  LoginFlowsResponse,
  LoginResult,
  LoginTokenOutcome,
  LoginTokenResult,
  MatrixEvent,
  MutualRoomsResponse,
  PresenceInfo,
  PublicRoomsResponse,
  RoomSummaryInfo,
  UrlPreview,
  PushRulesResponse,
  RefreshResult,
  RelationsResponse,
  RequestTokenResult,
  RoomMessagesResponse,
  SearchResponse,
  SpaceHierarchyResponse,
  SyncResponse,
  ThreadsListResponse,
  ThreepidInfo,
  TimestampToEventResult,
  UiaaChallenge,
  VersionsResponse,
} from './types'
import { isRecord, readString } from './types'

export class MatrixApiError extends Error {
  status: number
  errcode: string
  /** 原始响应体（UIA 流程需要读取 session） */
  data: Record<string, unknown>

  constructor(status: number, errcode: string, message: string, data: Record<string, unknown>) {
    super(message)
    this.name = 'MatrixApiError'
    this.status = status
    this.errcode = errcode
    this.data = data
  }
}

/** 用户输入 → 规范 homeserver baseUrl（补 https://、去尾部斜杠） */
export function normalizeHomeserver(input: string): string {
  let s = input.trim()
  if (!s) return chatConfig.defaultHomeserver
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  return s.replace(/\/+$/, '')
}

interface RequestOptions {
  method?: string
  query?: Record<string, string | number | boolean | undefined>
  body?: unknown
  /** 二进制体（媒体上传） */
  rawBody?: Blob
  contentType?: string
  token?: string
  signal?: AbortSignal
}

async function matrixRequest<T>(
  baseUrl: string,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const url = new URL(`${baseUrl}${path}`)
  if (opts.query) {
    for (const [k, v] of Object.entries(opts.query)) {
      if (v !== undefined) url.searchParams.set(k, String(v))
    }
  }
  const headers: Record<string, string> = {}
  if (opts.rawBody !== undefined && opts.contentType) headers['Content-Type'] = opts.contentType
  else if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`
  const resp = await fetch(url, {
    method: opts.method ?? 'GET',
    headers,
    body:
      opts.rawBody !== undefined
        ? opts.rawBody
        : opts.body !== undefined
          ? JSON.stringify(opts.body)
          : undefined,
    signal: opts.signal,
  })
  const text = await resp.text()
  let data: Record<string, unknown> = {}
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      data = {}
    }
  }
  if (!resp.ok) {
    throw new MatrixApiError(
      resp.status,
      typeof data['errcode'] === 'string' ? data['errcode'] : '',
      typeof data['error'] === 'string' ? data['error'] : `HTTP ${resp.status}`,
      data,
    )
  }
  return data as T
}

/** UIA 交互式认证：先带 auth 尝试，401 时取 session 重试一次 */
async function matrixRequestUia<T>(
  baseUrl: string,
  path: string,
  opts: RequestOptions & {
    body: Record<string, unknown>
    buildAuth: (session?: string) => Record<string, unknown>
  },
): Promise<T> {
  const { buildAuth, body, ...rest } = opts
  try {
    return await matrixRequest<T>(baseUrl, path, {
      ...rest,
      body: { ...body, auth: buildAuth() },
    })
  } catch (error) {
    if (error instanceof MatrixApiError && error.status === 401) {
      const session = typeof error.data['session'] === 'string' ? error.data['session'] : undefined
      return matrixRequest<T>(baseUrl, path, {
        ...rest,
        body: { ...body, auth: buildAuth(session) },
      })
    }
    throw error
  }
}

// ---------- 认证与账号 ----------

/** 密码登录 */
export async function apiLogin(
  homeserver: string,
  username: string,
  password: string,
): Promise<LoginResult> {
  return matrixRequest<LoginResult>(homeserver, '/_matrix/client/v3/login', {
    method: 'POST',
    body: {
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: username },
      password,
      initial_device_display_name: chatConfig.deviceName,
      // MSC2918：请求 refresh token，access token 过期后可静默续期
      refresh_token: true,
    },
  })
}

/** MSC2918：用 refresh token 换新的 access token（refresh token 轮换） */
export async function apiRefreshToken(
  homeserver: string,
  refreshToken: string,
): Promise<RefreshResult> {
  return matrixRequest<RefreshResult>(homeserver, '/_matrix/client/v3/refresh', {
    method: 'POST',
    body: { refresh_token: refreshToken },
  })
}

/** 服务器支持的登录方式列表（GET /login；m.login.sso 流里带 SSO 认证源清单） */
export async function apiGetLoginFlows(homeserver: string): Promise<LoginFlowsResponse> {
  return matrixRequest<LoginFlowsResponse>(homeserver, '/_matrix/client/v3/login')
}

/** SSO 登录收尾：用回跳携带的一次性 loginToken 换正式会话（m.login.token） */
export async function apiLoginWithToken(
  homeserver: string,
  loginToken: string,
): Promise<LoginResult> {
  return matrixRequest<LoginResult>(homeserver, '/_matrix/client/v3/login', {
    method: 'POST',
    body: {
      type: 'm.login.token',
      token: loginToken,
      initial_device_display_name: chatConfig.deviceName,
      // MSC2918：SSO 会话同样请求 refresh token，过期后静默续期
      refresh_token: true,
    },
  })
}

// ---------- 扫码登录（MSC4108 rendezvous 传输层 + MSC3882 登录票据） ----------

/** rendezvous 条件请求结果（ETag 驱动） */
export interface RendezvousFetch {
  status: number
  text: string
  etag: string
}

/**
 * 归一化 rendezvous ETag：部分反向代理 gzip 压缩响应时会把强 ETag 弱化成
 * `W/"..."`，而服务端 If-Match/If-None-Match 按原始强格式严格比较，故剥离 W/ 前缀。
 */
function normalizeRendezvousEtag(value: string): string {
  return value.startsWith('W/') ? value.slice(2) : value
}

/**
 * 创建 rendezvous 通道（POST，text/plain，新设备侧）。
 * body = 新设备支持的协议清单；返回通道绝对地址 + 初始 ETag。
 */
export async function apiCreateRendezvous(
  homeserver: string,
  payload: string,
): Promise<{ url: string; etag: string }> {
  const resp = await fetch(
    `${homeserver}/_matrix/client/unstable/org.matrix.msc4108/rendezvous`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: payload,
    },
  )
  const text = await resp.text()
  if (!resp.ok) {
    let data: Record<string, unknown> = {}
    try {
      data = JSON.parse(text) as Record<string, unknown>
    } catch {
      data = {}
    }
    throw new MatrixApiError(
      resp.status,
      typeof data['errcode'] === 'string' ? data['errcode'] : '',
      typeof data['error'] === 'string' ? data['error'] : `HTTP ${resp.status}`,
      data,
    )
  }
  const data = JSON.parse(text) as Record<string, unknown>
  return {
    url: typeof data['url'] === 'string' ? data['url'] : '',
    etag: normalizeRendezvousEtag(resp.headers.get('ETag') ?? ''),
  }
}

/** 轮询 rendezvous 通道（If-None-Match → 200 新数据 / 304 未变 / 404 过期） */
export async function apiGetRendezvous(
  url: string,
  ifNoneMatch: string,
  signal?: AbortSignal,
): Promise<RendezvousFetch> {
  const resp = await fetch(url, {
    headers: ifNoneMatch ? { 'If-None-Match': ifNoneMatch } : {},
    cache: 'no-store',
    signal,
  })
  return {
    status: resp.status,
    text: resp.status === 200 || resp.status === 412 ? await resp.text() : '',
    etag: normalizeRendezvousEtag(resp.headers.get('ETag') ?? ''),
  }
}

/** 条件写 rendezvous 通道（If-Match → 202 接受 / 412 冲突 / 404 过期） */
export async function apiPutRendezvous(
  url: string,
  ifMatch: string,
  payload: string,
): Promise<{ status: number; etag: string }> {
  const resp = await fetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain', 'If-Match': ifMatch },
    body: payload,
  })
  return {
    status: resp.status,
    etag: normalizeRendezvousEtag(resp.headers.get('ETag') ?? ''),
  }
}

/** 删除 rendezvous 通道（流程结束清理） */
export async function apiDeleteRendezvous(url: string): Promise<void> {
  await fetch(url, { method: 'DELETE' })
}

/**
 * 已登录会话申请一次性登录票据（MSC3882 POST /login/get_token，UIA）。
 * 不带 auth：成功直接返回票据，或 401 返回 UIA 挑战；
 * 带 auth（m.login.password / m.login.sso session）：完成验证换票据。
 */
export async function apiRequestLoginToken(
  homeserver: string,
  accessToken: string,
  auth?: Record<string, unknown>,
): Promise<LoginTokenOutcome> {
  try {
    const result = await matrixRequest<LoginTokenResult>(
      homeserver,
      '/_matrix/client/v1/login/get_token',
      {
        method: 'POST',
        token: accessToken,
        body: auth ? { auth } : {},
      },
    )
    return { kind: 'token', result }
  } catch (error) {
    if (error instanceof MatrixApiError && error.status === 401) {
      return {
        kind: 'challenge',
        challenge: {
          flows: Array.isArray(error.data['flows'])
            ? (error.data['flows'] as Array<{ stages: string[] }>)
            : [],
          session: typeof error.data['session'] === 'string' ? error.data['session'] : undefined,
          completed: Array.isArray(error.data['completed'])
            ? (error.data['completed'] as string[])
            : [],
          params: isRecord(error.data['params']) ? error.data['params'] : undefined,
        },
      }
    }
    throw error
  }
}

/** 注册凭证：邀请码（registration_token 门禁）/ 已验证邮箱（m.login.email.identity 阶段） */
export interface RegisterCreds {
  registrationToken?: string
  emailSid?: string
  emailClientSecret?: string
}

/** 客户端支持的注册 UIA 阶段 */
const REGISTER_SUPPORTED_STAGES = new Set([
  'm.login.dummy',
  'm.login.registration_token',
  'm.login.email.identity',
])

/** 按阶段名构造 UIA auth 载荷；凭证缺失或阶段不支持返回 null */
function buildRegisterStageAuth(
  stage: string,
  creds: RegisterCreds,
  session: string | undefined,
): Record<string, unknown> | null {
  const sessionField = session ? { session } : {}
  switch (stage) {
    case 'm.login.dummy':
      return { type: stage, ...sessionField }
    case 'm.login.registration_token':
      if (!creds.registrationToken) return null
      // spec：注册令牌放在 auth.token（字段名是 token 不是 registration_token）
      return { type: stage, token: creds.registrationToken, ...sessionField }
    case 'm.login.email.identity':
      if (!creds.emailSid || !creds.emailClientSecret) return null
      return {
        type: stage,
        threepid_creds: { sid: creds.emailSid, client_secret: creds.emailClientSecret },
        ...sessionField,
      }
    default:
      return null
  }
}

/** 从 401 响应体读 UIA 状态（flows / session / completed） */
function readUiaaState(
  error: MatrixApiError,
): { flows: Array<{ stages: string[] }>; session?: string; completed: Set<string> } {
  return {
    flows: Array.isArray(error.data['flows'])
      ? (error.data['flows'] as Array<{ stages: string[] }>)
      : [],
    session: typeof error.data['session'] === 'string' ? error.data['session'] : undefined,
    completed: new Set(
      Array.isArray(error.data['completed']) ? (error.data['completed'] as string[]) : [],
    ),
  }
}

/**
 * 注册（多阶段 UIA 交互式认证）：
 * 先不带 auth 探测——200 = 无门禁直接成功；401 = 拿 flows+session。
 * 之后逐阶段提交（邀请码 token / dummy / 邮箱 sid+clientSecret），
 * 每通过一个阶段服务器回 401 更新 completed，全部通过回 200 完成注册。
 * 401 且带 errcode（如 M_FORBIDDEN「Invalid registration token」）= 凭证被拒，原样抛出。
 */
export async function apiRegister(
  homeserver: string,
  username: string,
  password: string,
  creds: RegisterCreds = {},
): Promise<LoginResult> {
  const path = '/_matrix/client/v3/register'
  const base = {
    username,
    password,
    inhibit_login: false,
    initial_device_display_name: chatConfig.deviceName,
    // MSC2918：与登录一致，请求 refresh token
    refresh_token: true,
  }
  // 探测：不带 auth，预期 401 拿 flows+session（拿 200 说明服务器无门禁）
  let flows: Array<{ stages: string[] }> = []
  let session: string | undefined
  let completed = new Set<string>()
  try {
    return await matrixRequest<LoginResult>(homeserver, path, {
      method: 'POST',
      query: { kind: 'user' },
      body: base,
    })
  } catch (error) {
    if (!(error instanceof MatrixApiError) || error.status !== 401) throw error
    const state = readUiaaState(error)
    flows = state.flows
    session = state.session
    completed = state.completed
  }
  // 逐阶段提交；上限防御异常服务器无限循环
  for (let round = 0; round < 10; round++) {
    // 选一条所有阶段都能构造出 auth 的 flow（凭证齐备），按序补全未完成的阶段
    const flow = flows.find((f) => f.stages.every((s) => buildRegisterStageAuth(s, creds, session) !== null))
    if (!flow) {
      throw new MatrixApiError(400, 'M_UNKNOWN', '该服务器的注册验证方式暂不支持', {
        errcode: 'M_UNKNOWN',
      })
    }
    const nextStage = flow.stages.find((s) => !completed.has(s))
    if (!nextStage) {
      // flow 所有阶段都标记完成却没拿到 200：服务器状态异常
      throw new MatrixApiError(400, 'M_UNKNOWN', '注册验证未能完成，请稍后再试', {
        errcode: 'M_UNKNOWN',
      })
    }
    const auth = buildRegisterStageAuth(nextStage, creds, session)
    if (!auth) {
      throw new MatrixApiError(400, 'M_UNKNOWN', '该服务器的注册验证方式暂不支持', {
        errcode: 'M_UNKNOWN',
      })
    }
    try {
      return await matrixRequest<LoginResult>(homeserver, path, {
        method: 'POST',
        query: { kind: 'user' },
        body: { ...base, auth },
      })
    } catch (error) {
      if (!(error instanceof MatrixApiError) || error.status !== 401) throw error
      // 401 带 errcode = 凭证被拒（邀请码错误 / 邮箱未验证等），不是流程挑战
      if (typeof error.data['errcode'] === 'string' && error.data['errcode'] !== '') throw error
      const state = readUiaaState(error)
      if (state.session) session = state.session
      completed = state.completed.size > 0 ? state.completed : completed
      flows = state.flows.length > 0 ? state.flows : flows
    }
  }
  throw new MatrixApiError(400, 'M_UNKNOWN', '注册验证轮次超出预期，请稍后再试', {
    errcode: 'M_UNKNOWN',
  })
}

/** 注册门禁探测结果（供注册表单决定显示哪些输入框） */
export interface RegisterGate {
  needsToken: boolean
  needsEmail: boolean
  supported: boolean
}

/**
 * 探测服务器的注册门禁方式（供注册表单动态显隐）：
 * POST /register 空 auth → 200 = 无门禁；401 = 读 flows。
 * 网络错误原样抛出，由调用方降级（视作无门禁，提交时再暴露真实错误）。
 */
export async function apiRegisterGate(homeserver: string): Promise<RegisterGate> {
  let flows: Array<{ stages: string[] }> = []
  try {
    await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/register', {
      method: 'POST',
      query: { kind: 'user' },
      body: {},
    })
    // 200：无门禁，直接注册
    return { needsToken: false, needsEmail: false, supported: true }
  } catch (error) {
    if (!(error instanceof MatrixApiError) || error.status !== 401) throw error
    flows = Array.isArray(error.data['flows'])
      ? (error.data['flows'] as Array<{ stages: string[] }>)
      : []
  }
  const stages = new Set(flows.flatMap((f) => f.stages))
  return {
    needsToken: stages.has('m.login.registration_token'),
    needsEmail: stages.has('m.login.email.identity'),
    supported: flows.some((f) => f.stages.every((s) => REGISTER_SUPPORTED_STAGES.has(s))),
  }
}

/**
 * 注册邮箱验证第一步：请求验证邮件（返回 sid）。
 * clientSecret 由调用方随机生成并保留到注册完成；用户点完邮件里的 magic link
 * 后，携带 sid+clientSecret 走 m.login.email.identity 阶段完成注册并自动绑定邮箱
 */
export async function apiRegisterEmailRequestToken(
  homeserver: string,
  email: string,
  clientSecret: string,
  sendAttempt: number,
): Promise<RequestTokenResult> {
  return matrixRequest<RequestTokenResult>(
    homeserver,
    '/_matrix/client/v3/register/email/requestToken',
    {
      method: 'POST',
      body: { email, client_secret: clientSecret, send_attempt: sendAttempt },
    },
  )
}

/** 当前 token 属于谁（会话校验） */
export async function apiWhoami(
  homeserver: string,
  token: string,
): Promise<{ user_id: string; device_id?: string }> {
  return matrixRequest<{ user_id: string; device_id?: string }>(
    homeserver,
    '/_matrix/client/v3/account/whoami',
    { token },
  )
}

/**
 * 修改密码第一步：提交新密码拿 UIA 挑战（401 响应体 = 可用认证方式 + session）。
 * 返回 null = 服务器未要求验证直接成功（罕见）。
 * flows 含 m.login.password = 账号有密码；含 m.login.sso = 账号绑定了认证源（SSO 账号）
 */
export async function apiChangePasswordChallenge(
  homeserver: string,
  token: string,
  newPassword: string,
): Promise<UiaaChallenge | null> {
  try {
    await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/password', {
      method: 'POST',
      token,
      body: { new_password: newPassword, logout_devices: false },
    })
  } catch (error) {
    if (error instanceof MatrixApiError && error.status === 401) {
      const challenge = error.data as unknown as UiaaChallenge
      if (Array.isArray(challenge.flows)) return challenge
    }
    throw error
  }
  return null
}

/** 修改密码（密码验证路径）：旧密码完成 UIA，不登出其它设备 */
export async function apiChangePasswordWithPassword(
  homeserver: string,
  token: string,
  userId: string,
  challengeSession: string,
  oldPassword: string,
  newPassword: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/password', {
    method: 'POST',
    token,
    body: {
      new_password: newPassword,
      logout_devices: false,
      auth: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: userId },
        password: oldPassword,
        session: challengeSession,
      },
    },
  })
}

/** 修改密码（SSO 验证路径）：fallback 页完成二次认证后，带 session 确认提交（FallbackAcknowledgement） */
export async function apiChangePasswordConfirmSession(
  homeserver: string,
  token: string,
  challengeSession: string,
  newPassword: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/password', {
    method: 'POST',
    token,
    body: {
      new_password: newPassword,
      logout_devices: false,
      auth: { session: challengeSession },
    },
  })
}

/**
 * 登出态邮箱找回密码第一步：请求验证邮件（返回 sid）。
 * clientSecret 由调用方随机生成并保留到重置完成；邮件里的 magic link 由服务器侧校验
 */
export async function apiRequestPasswordResetToken(
  homeserver: string,
  email: string,
  clientSecret: string,
  sendAttempt: number,
): Promise<RequestTokenResult> {
  return matrixRequest<RequestTokenResult>(
    homeserver,
    '/_matrix/client/v3/account/password/email/requestToken',
    {
      method: 'POST',
      body: { email, client_secret: clientSecret, send_attempt: sendAttempt },
    },
  )
}

/**
 * 登出态邮箱找回密码第二步：设置新密码（点完邮件链接后调用）。
 * 服务器校验 sid + clientSecret（m.login.email.identity），并登出该账号全部设备
 */
export async function apiResetPassword(
  homeserver: string,
  newPassword: string,
  sid: string,
  clientSecret: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/password', {
    method: 'POST',
    body: {
      new_password: newPassword,
      logout_devices: true,
      auth: {
        type: 'm.login.email.identity',
        threepid_creds: { sid, client_secret: clientSecret },
      },
    },
  })
}

/** 已登录设备列表 */
export async function apiListDevices(
  homeserver: string,
  token: string,
): Promise<{ devices: DeviceInfo[] }> {
  return matrixRequest<{ devices: DeviceInfo[] }>(homeserver, '/_matrix/client/v3/devices', {
    token,
  })
}

/** 下线指定设备（UIA m.login.password） */
export async function apiLogoutDevice(
  homeserver: string,
  token: string,
  userId: string,
  password: string,
  deviceId: string,
): Promise<void> {
  await matrixRequestUia<unknown>(
    homeserver,
    `/_matrix/client/v3/devices/${encodeURIComponent(deviceId)}`,
    {
      method: 'DELETE',
      token,
      body: {},
      buildAuth: (session) => ({
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: userId },
        password,
        ...(session ? { session } : {}),
      }),
    },
  )
}

/** 修改设备显示名（无需 UIA） */
export async function apiUpdateDevice(
  homeserver: string,
  token: string,
  deviceId: string,
  displayName: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/devices/${encodeURIComponent(deviceId)}`,
    { method: 'PUT', body: { display_name: displayName }, token },
  )
}

/** 注册用户名是否可用（200 = 可用；占用/非法抛 MatrixApiError） */
export async function apiRegisterAvailable(
  homeserver: string,
  username: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/register/available', {
    query: { username },
  })
}

/** 服务器支持的 Matrix 规范版本 + 不稳定特性 + 服务器信息（MSC4383） */
export async function apiVersions(homeserver: string): Promise<VersionsResponse> {
  return matrixRequest<VersionsResponse>(homeserver, '/_matrix/client/versions')
}

/** Tuwunel 专有：本服务器注册用户数（未开启 federation 时 404，需容错） */
export async function apiLocalUserCount(homeserver: string): Promise<{ count: number }> {
  return matrixRequest<{ count: number }>(homeserver, '/_tuwunel/local_user_count')
}

/**
 * well-known 自动发现（/.well-known/matrix/client）：
 * 返回 m.homeserver.base_url（https 校验、去尾斜杠），缺失/失败返回 null
 */
export async function fetchWellKnown(
  baseUrl: string,
  timeoutMs = 4000,
): Promise<string | null> {
  try {
    const resp = await fetch(`${baseUrl}/.well-known/matrix/client`, {
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!resp.ok) return null
    const data: unknown = await resp.json()
    if (!isRecord(data)) return null
    const hs = data['m.homeserver']
    if (!isRecord(hs)) return null
    const base = readString(hs['base_url'])
    if (!base || !base.startsWith('https://')) return null
    return base.replace(/\/+$/, '')
  } catch {
    return null
  }
}

/** 服务器能力集（改密码/改昵称/改头像开关、房间版本支持表） */
export async function apiGetCapabilities(
  homeserver: string,
  token: string,
): Promise<CapabilitiesResponse> {
  return matrixRequest<CapabilitiesResponse>(homeserver, '/_matrix/client/v3/capabilities', {
    token,
  })
}

/** 退出登录（吊毁 access token） */
export async function apiLogout(homeserver: string, token: string): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/logout', {
    method: 'POST',
    token,
  })
}

/** 退出所有设备（吊销该账号全部 access token） */
export async function apiLogoutAll(homeserver: string, token: string): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/logout/all', {
    method: 'POST',
    token,
  })
}

/** 注销账号（UIA m.login.password；erase = 同时抹除用户内容） */
export async function apiDeactivate(
  homeserver: string,
  token: string,
  userId: string,
  password: string,
  erase: boolean,
): Promise<void> {
  await matrixRequestUia<unknown>(homeserver, '/_matrix/client/v3/account/deactivate', {
    method: 'POST',
    token,
    body: { erase, id_server_unbind: 'msc2418' },
    buildAuth: (session) => ({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: userId },
      password,
      ...(session ? { session } : {}),
    }),
  })
}

/** 全量 push rules（免打扰检测用） */
export async function apiGetPushRules(
  homeserver: string,
  token: string,
): Promise<PushRulesResponse> {
  return matrixRequest<PushRulesResponse>(homeserver, '/_matrix/client/v3/pushrules/', { token })
}

/** 设置房间级 push rule（actions: [] 即静音） */
export async function apiSetRoomPushRule(
  homeserver: string,
  token: string,
  roomId: string,
  actions: unknown[],
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/pushrules/global/room/${encodeURIComponent(roomId)}`,
    { method: 'PUT', body: { actions }, token },
  )
}

/** 删除房间级 push rule（取消静音） */
export async function apiDeleteRoomPushRule(
  homeserver: string,
  token: string,
  roomId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/pushrules/global/room/${encodeURIComponent(roomId)}`,
    { method: 'DELETE', token },
  )
}

/**
 * 设置单条 push rule 的启停（MSC3952 新提及规则 / master / 邀请 / 关键字等）：
 * kind ∈ override | underride | content | room | sender
 */
export async function apiSetPushRuleEnabled(
  homeserver: string,
  token: string,
  kind: 'override' | 'underride' | 'content' | 'room' | 'sender',
  ruleId: string,
  enabled: boolean,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/pushrules/global/${kind}/${encodeURIComponent(ruleId)}/enabled`,
    { method: 'PUT', body: { enabled }, token },
  )
}

/** 新增自定义关键字 push rule（content 规则，命中消息正文即提醒） */
export async function apiSetKeywordPushRule(
  homeserver: string,
  token: string,
  ruleId: string,
  pattern: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/pushrules/global/content/${encodeURIComponent(ruleId)}`,
    { method: 'PUT', body: { pattern, actions: ['notify'] }, token },
  )
}

/** 删除自定义关键字 push rule */
export async function apiDeleteKeywordPushRule(
  homeserver: string,
  token: string,
  ruleId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/pushrules/global/content/${encodeURIComponent(ruleId)}`,
    { method: 'DELETE', token },
  )
}

/** 已绑定的第三方账号（邮箱等） */
export async function apiListThreepids(
  homeserver: string,
  token: string,
): Promise<{ threepids: ThreepidInfo[] }> {
  return matrixRequest<{ threepids: ThreepidInfo[] }>(
    homeserver,
    '/_matrix/client/v3/account/3pid',
    { token },
  )
}

/** 请求邮箱验证码邮件（返回 sid；clientSecret 由调用方随机生成并保留到绑定完成） */
export async function apiRequestEmailToken(
  homeserver: string,
  token: string,
  email: string,
  clientSecret: string,
  sendAttempt: number,
): Promise<{ sid: string }> {
  return matrixRequest<{ sid: string }>(
    homeserver,
    '/_matrix/client/v3/account/3pid/email/requestToken',
    { method: 'POST', body: { email, client_secret: clientSecret, send_attempt: sendAttempt }, token },
  )
}

/**
 * 绑定邮箱第一步：提交已验证的 sid 拿 UIA 挑战（401 响应体 = 可用认证方式 + session）。
 * 返回 null = 服务器未要求验证直接成功（罕见）。
 * flows 含 m.login.password = 账号有密码；含 m.login.sso = 账号绑定了认证源（SSO 账号）
 */
export async function apiAddThreepidChallenge(
  homeserver: string,
  token: string,
  sid: string,
  clientSecret: string,
): Promise<UiaaChallenge | null> {
  try {
    await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/3pid/add', {
      method: 'POST',
      token,
      body: { sid, client_secret: clientSecret },
    })
  } catch (error) {
    if (error instanceof MatrixApiError && error.status === 401) {
      const challenge = error.data as unknown as UiaaChallenge
      if (Array.isArray(challenge.flows)) return challenge
    }
    throw error
  }
  return null
}

/** 绑定邮箱（密码验证路径）：m.login.password 完成 UIA */
export async function apiAddThreepidWithPassword(
  homeserver: string,
  token: string,
  userId: string,
  challengeSession: string,
  password: string,
  sid: string,
  clientSecret: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/3pid/add', {
    method: 'POST',
    token,
    body: {
      sid,
      client_secret: clientSecret,
      auth: {
        type: 'm.login.password',
        identifier: { type: 'm.id.user', user: userId },
        password,
        session: challengeSession,
      },
    },
  })
}

/** 绑定邮箱（SSO 验证路径）：fallback 页完成二次认证后，带 session 确认提交（FallbackAcknowledgement） */
export async function apiAddThreepidConfirmSession(
  homeserver: string,
  token: string,
  challengeSession: string,
  sid: string,
  clientSecret: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/3pid/add', {
    method: 'POST',
    token,
    body: {
      sid,
      client_secret: clientSecret,
      auth: { session: challengeSession },
    },
  })
}

/** 解绑第三方账号（无需 UIA） */
export async function apiDeleteThreepid(
  homeserver: string,
  token: string,
  medium: string,
  address: string,
): Promise<void> {
  await matrixRequest<unknown>(homeserver, '/_matrix/client/v3/account/3pid/delete', {
    method: 'POST',
    body: { medium, address },
    token,
  })
}

// ---------- 用户资料 ----------

/** 用户资料 */
export async function apiProfile(
  homeserver: string,
  token: string,
  userId: string,
): Promise<{ displayname?: string; avatar_url?: string }> {
  return matrixRequest<{ displayname?: string; avatar_url?: string }>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}`,
    { token },
  )
}

/** 修改显示昵称 */
export async function apiSetDisplayName(
  homeserver: string,
  token: string,
  userId: string,
  name: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/displayname`,
    { method: 'PUT', body: { displayname: name }, token },
  )
}

/** 修改头像（mxc） */
export async function apiSetAvatarUrl(
  homeserver: string,
  token: string,
  userId: string,
  mxc: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/avatar_url`,
    { method: 'PUT', body: { avatar_url: mxc }, token },
  )
}

/**
 * 完整资料（MSC4133）：GET /profile 返回该用户全部资料键值对，
 * 除 displayname/avatar_url 外还包含自定义字段（Tuwunel 会经 federation 拉取远端用户）
 */
export async function apiFullProfile(
  homeserver: string,
  token: string,
  userId: string,
): Promise<Record<string, string>> {
  return matrixRequest<Record<string, string>>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}`,
    { token },
  )
}

/**
 * 设置单个资料字段（MSC4133，Matrix 1.16 稳定）：
 * PUT /profile/{userId}/{field}，请求体为 { 字段名: 新值 }
 */
export async function apiSetProfileField(
  homeserver: string,
  token: string,
  userId: string,
  field: string,
  value: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/${encodeURIComponent(field)}`,
    { method: 'PUT', body: { [field]: value }, token },
  )
}

/** 删除单个资料字段（MSC4133）：DELETE /profile/{userId}/{field} */
export async function apiDeleteProfileField(
  homeserver: string,
  token: string,
  userId: string,
  field: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/profile/${encodeURIComponent(userId)}/${encodeURIComponent(field)}`,
    { method: 'DELETE', token },
  )
}

/**
 * 与某用户共同的房间（MSC2666）：GET /_matrix/client/v1/mutual_rooms。
 * Tuwunel 分页上限 1000 间/页；from 传上页 next_batch 续拉
 */
export async function apiGetMutualRooms(
  homeserver: string,
  token: string,
  userId: string,
  from?: string,
): Promise<MutualRoomsResponse> {
  return matrixRequest<MutualRoomsResponse>(homeserver, '/_matrix/client/v1/mutual_rooms', {
    query: { user_id: userId, from },
    token,
  })
}

// ---------- 同步与消息 ----------

/** /sync 长轮询过滤器构建：限定状态事件类型，减少流量；timelineLimit 控制拉取的时间线条数 */
export function buildSyncFilter(timelineLimit: number): Record<string, unknown> {
  return {
    room: {
      state: {
        types: [
          'm.room.create',
          'm.room.name',
          'm.room.avatar',
          'm.room.member',
          'm.room.canonical_alias',
          'm.room.topic',
          'm.room.encryption',
          'm.room.power_levels',
          'm.room.join_rules',
          'm.room.pinned_events',
          'm.space.child',
          // 共享表情包：正式规范 m.room.image_pack、旧版 m.image_packs（Sorunome）、
          // FluffyChat im.ponies.room_emotes——必须在白名单内，否则联邦房间的包不下发
          'm.room.image_pack',
          'm.image_packs',
          'im.ponies.room_emotes',
        ],
      },
      timeline: { limit: timelineLimit },
      ephemeral: { types: ['m.typing', 'm.receipt'] },
    },
    presence: { types: ['m.presence'] },
  }
}

/** /sync：初始同步（无 since）或增量长轮询；filter 传 null 表示不带过滤器（降级兼容）；
 * setPresence = 本次长轮询向服务器上报的在线状态（隐身传 offline、离开传 unavailable） */
export async function apiSync(
  homeserver: string,
  token: string,
  since: string | undefined,
  filter: Record<string, unknown> | null,
  timeout: number,
  signal: AbortSignal,
  setPresence: 'online' | 'offline' | 'unavailable' = 'online',
): Promise<SyncResponse> {
  return matrixRequest<SyncResponse>(homeserver, '/_matrix/client/v3/sync', {
    query: {
      since,
      timeout,
      filter: filter === null ? undefined : JSON.stringify(filter),
      set_presence: setPresence,
    },
    token,
    signal,
  })
}

/** 通用事件发送（txnId 去重），替代旧的 apiSendMessage */
export async function apiSendEvent(
  homeserver: string,
  token: string,
  roomId: string,
  eventType: string,
  content: Record<string, unknown>,
  txnId: string,
): Promise<{ event_id: string }> {
  return matrixRequest<{ event_id: string }>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(eventType)}/${encodeURIComponent(txnId)}`,
    { method: 'PUT', body: content, token },
  )
}

/**
 * 定时消息（MSC4140）：普通 v3 发送路径 + org.matrix.msc4140.delay 查询参数。
 * delayMs = 距现在的毫秒数；返回 delay_id（非 event_id），到期后才真正写入时间线
 */
export async function apiScheduleMessage(
  homeserver: string,
  token: string,
  roomId: string,
  eventType: string,
  content: Record<string, unknown>,
  txnId: string,
  delayMs: number,
): Promise<{ delay_id: string }> {
  return matrixRequest<{ delay_id: string }>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(eventType)}/${encodeURIComponent(txnId)}`,
    { method: 'PUT', body: content, query: { 'org.matrix.msc4140.delay': delayMs }, token },
  )
}

/** 定时事件列表（MSC4140，unstable 管理路径；只含未到期的进行中条目，按发送者过滤） */
export async function apiListDelayedEvents(
  homeserver: string,
  token: string,
): Promise<{ delayed_events?: Record<string, unknown>[] }> {
  return matrixRequest<{ delayed_events?: Record<string, unknown>[] }>(
    homeserver,
    '/_matrix/client/unstable/org.matrix.msc4140/delayed_events',
    { token },
  )
}

/** 管理定时事件（MSC4140：action = restart 重新计时 / cancel 取消 / send 立即发送） */
export async function apiManageDelayedEvent(
  homeserver: string,
  token: string,
  delayId: string,
  action: 'restart' | 'cancel' | 'send',
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/unstable/org.matrix.msc4140/delayed_events/${encodeURIComponent(delayId)}/${action}`,
    { method: 'POST', body: {}, token },
  )
}

/** 状态事件写入（房间名/话题/头像等） */
export async function apiSetStateEvent(
  homeserver: string,
  token: string,
  roomId: string,
  eventType: string,
  stateKey: string,
  content: Record<string, unknown>,
): Promise<{ event_id: string }> {
  const tail = stateKey ? `/${encodeURIComponent(stateKey)}` : ''
  return matrixRequest<{ event_id: string }>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/state/${encodeURIComponent(eventType)}${tail}`,
    { method: 'PUT', body: content, token },
  )
}

/** 撤回（redact）某事件 */
export async function apiRedactEvent(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
  txnId: string,
  reason?: string,
): Promise<{ event_id: string }> {
  return matrixRequest<{ event_id: string }>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/redact/${encodeURIComponent(eventId)}/${encodeURIComponent(txnId)}`,
    { method: 'PUT', body: reason ? { reason } : {}, token },
  )
}

/** 拉取房间内单个事件（回复引用兜底） */
export async function apiGetEvent(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
): Promise<MatrixEvent> {
  return matrixRequest<MatrixEvent>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`,
    { token },
  )
}

/** 拉取事件上下文窗口（跳转定位搜索结果用） */
export async function apiGetEventContext(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
  limit: number,
): Promise<EventContextResponse> {
  return matrixRequest<EventContextResponse>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/context/${encodeURIComponent(eventId)}`,
    { query: { limit }, token },
  )
}

/** 按时间戳定位最接近的事件（MSC3030，v1 接口；dir=f 向后 / b 向前） */
export async function apiTimestampToEvent(
  homeserver: string,
  token: string,
  roomId: string,
  ts: number,
  dir: 'f' | 'b',
): Promise<TimestampToEventResult> {
  return matrixRequest<TimestampToEventResult>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/timestamp_to_event`,
    { query: { ts, dir }, token },
  )
}

/** 拉取话题串消息（relType = m.thread，v1 接口） */
export async function apiGetThreadRelations(
  homeserver: string,
  token: string,
  roomId: string,
  rootId: string,
  limit: number,
): Promise<RelationsResponse> {
  return matrixRequest<RelationsResponse>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(rootId)}/m.thread`,
    { query: { limit }, token },
  )
}

/** 拉取消息编辑历史（relType = m.replace，v1 接口） */
export async function apiGetEditHistory(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
  limit: number,
): Promise<RelationsResponse> {
  return matrixRequest<RelationsResponse>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(eventId)}/m.replace`,
    { query: { limit }, token },
  )
}

/** 拉取投票的响应 / 结束事件（relType = m.reference，v1 接口；不带 event_type，本地分类） */
export async function apiGetPollRelations(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
  limit: number,
  from?: string,
): Promise<RelationsResponse> {
  return matrixRequest<RelationsResponse>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/relations/${encodeURIComponent(eventId)}/m.reference`,
    { query: { limit, ...(from ? { from } : {}) }, token },
  )
}

/** 房间话题串列表（v1 /threads，MSC3856；返回根事件 chunk，含 bundled 聚合） */
export async function apiGetThreads(
  homeserver: string,
  token: string,
  roomId: string,
  include: 'all' | 'participated',
  limit: number,
  from?: string,
): Promise<ThreadsListResponse> {
  return matrixRequest<ThreadsListResponse>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/threads`,
    { query: { include, limit, from }, token },
  )
}

/** 举报房间内某条内容（报告给服务器管理员） */
export async function apiReportEvent(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
  score: number,
  reason: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/report/${encodeURIComponent(eventId)}`,
    { method: 'POST', body: { score, reason }, token },
  )
}

/** 举报整个房间（报告给服务器管理员，reason 必填、≤2000 字符） */
export async function apiReportRoom(
  homeserver: string,
  token: string,
  roomId: string,
  reason: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/report`,
    { method: 'POST', body: { reason }, token },
  )
}

/** 举报用户（MSC4260：服务器记录并转交管理员；恒成功防枚举，reason ≤2000 字符） */
export async function apiReportUser(
  homeserver: string,
  token: string,
  userId: string,
  reason: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/users/${encodeURIComponent(userId)}/report`,
    { method: 'POST', body: { reason }, token },
  )
}

/** 分页拉取历史消息（dir=b 向过去翻页；from 省略 = 从最新一端开始；filter 可限定事件类型） */
export async function apiRoomMessages(
  homeserver: string,
  token: string,
  roomId: string,
  from: string | undefined,
  dir: 'b' | 'f',
  limit: number,
  filter?: { types: string[] },
  signal?: AbortSignal,
): Promise<RoomMessagesResponse> {
  return matrixRequest<RoomMessagesResponse>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/messages`,
    {
      query: {
        from,
        dir,
        limit,
        filter: filter === undefined ? undefined : JSON.stringify(filter),
      },
      token,
      signal,
    },
  )
}

/** 正在输入通知 */
export async function apiSetTyping(
  homeserver: string,
  token: string,
  roomId: string,
  userId: string,
  typing: boolean,
  timeoutMs: number,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(userId)}`,
    { method: 'PUT', body: { typing, timeout: timeoutMs }, token },
  )
}

/** 已读回执 */
export async function apiMarkRead(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/read_markers`,
    { method: 'POST', body: { 'm.fully_read': eventId, 'm.read': eventId }, token },
  )
}

/** 仅更新私有已读标记（m.fully_read），不发公开已读回执（m.read）——「不发已读回执」隐私开关用 */
export async function apiMarkFullyRead(
  homeserver: string,
  token: string,
  roomId: string,
  eventId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/read_markers`,
    { method: 'POST', body: { 'm.fully_read': eventId }, token },
  )
}

// ---------- 房间与成员管理 ----------

/** 创建房间 */
export async function apiCreateRoom(
  homeserver: string,
  token: string,
  options: Record<string, unknown>,
): Promise<{ room_id: string }> {
  return matrixRequest<{ room_id: string }>(homeserver, '/_matrix/client/v3/createRoom', {
    method: 'POST',
    body: options,
    token,
  })
}

/** 加入房间（roomId 或别名） */
export async function apiJoinRoom(
  homeserver: string,
  token: string,
  roomIdOrAlias: string,
): Promise<{ room_id: string }> {
  return matrixRequest<{ room_id: string }>(
    homeserver,
    `/_matrix/client/v3/join/${encodeURIComponent(roomIdOrAlias)}`,
    { method: 'POST', body: {}, token },
  )
}

/** 离开房间 / 拒绝邀请 / 取消敲门 */
export async function apiLeaveRoom(
  homeserver: string,
  token: string,
  roomId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/leave`,
    { method: 'POST', body: {}, token },
  )
}

/** 敲门（MSC2403；roomId 或别名均可，可附理由） */
export async function apiKnockRoom(
  homeserver: string,
  token: string,
  roomIdOrAlias: string,
  reason?: string,
): Promise<{ room_id: string }> {
  return matrixRequest<{ room_id: string }>(
    homeserver,
    `/_matrix/client/v3/knock/${encodeURIComponent(roomIdOrAlias)}`,
    { method: 'POST', body: reason ? { reason } : {}, token },
  )
}

/** 忘记房间（必须先 leave） */
export async function apiForgetRoom(
  homeserver: string,
  token: string,
  roomId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/forget`,
    { method: 'POST', body: {}, token },
  )
}

/** 邀请用户 */
export async function apiInviteUser(
  homeserver: string,
  token: string,
  roomId: string,
  userId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/invite`,
    { method: 'POST', body: { user_id: userId }, token },
  )
}

/** 踢出用户 */
export async function apiKickUser(
  homeserver: string,
  token: string,
  roomId: string,
  userId: string,
  reason?: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/kick`,
    { method: 'POST', body: { user_id: userId, ...(reason ? { reason } : {}) }, token },
  )
}

/** 封禁用户 */
export async function apiBanUser(
  homeserver: string,
  token: string,
  roomId: string,
  userId: string,
  reason?: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/ban`,
    { method: 'POST', body: { user_id: userId, ...(reason ? { reason } : {}) }, token },
  )
}

/** 解除封禁 */
export async function apiUnbanUser(
  homeserver: string,
  token: string,
  roomId: string,
  userId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/unban`,
    { method: 'POST', body: { user_id: userId }, token },
  )
}

// ---------- 目录与账号数据 ----------

/** 公开房间目录（since = 上一页返回的 next_batch，翻下一页） */
export async function apiPublicRooms(
  homeserver: string,
  token: string,
  limit: number,
  since?: string,
  server?: string,
): Promise<PublicRoomsResponse> {
  return matrixRequest<PublicRoomsResponse>(homeserver, '/_matrix/client/v3/publicRooms', {
    method: 'POST',
    query: { limit, since, server },
    body: { limit },
    token,
  })
}

/** 本地服务器上的房间别名列表 */
export async function apiGetRoomAliases(
  homeserver: string,
  token: string,
  roomId: string,
): Promise<{ aliases?: string[] }> {
  return matrixRequest<{ aliases?: string[] }>(
    homeserver,
    `/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/aliases`,
    { token },
  )
}

/**
 * MSC3266 房间摘要（加入前预览）。
 * 服务器未知房间时经 via 走 federation 拉取；需房间公开可加入或我有资格查看。
 */
export async function apiRoomSummary(
  homeserver: string,
  token: string,
  roomIdOrAlias: string,
  via?: string,
): Promise<RoomSummaryInfo> {
  return matrixRequest<RoomSummaryInfo>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomIdOrAlias)}/summary`,
    { query: { via }, token },
  )
}

/** MSC2946 空间层级（limit 上限 100、max_depth 上限 10；from 为分页游标） */
export async function apiRoomHierarchy(
  homeserver: string,
  token: string,
  roomId: string,
  opts: { limit?: number; maxDepth?: number; suggestedOnly?: boolean; from?: string } = {},
): Promise<SpaceHierarchyResponse> {
  return matrixRequest<SpaceHierarchyResponse>(
    homeserver,
    `/_matrix/client/v1/rooms/${encodeURIComponent(roomId)}/hierarchy`,
    {
      query: {
        limit: opts.limit,
        max_depth: opts.maxDepth,
        suggested_only: opts.suggestedOnly,
        from: opts.from,
      },
      token,
    },
  )
}

/** 创建别名指向房间 */
export async function apiCreateAlias(
  homeserver: string,
  token: string,
  alias: string,
  roomId: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
    { method: 'PUT', body: { room_id: roomId }, token },
  )
}

/** 删除别名 */
export async function apiDeleteAlias(
  homeserver: string,
  token: string,
  alias: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/directory/room/${encodeURIComponent(alias)}`,
    { method: 'DELETE', token },
  )
}

/** 房间在公开目录中的可见性（public | private） */
export async function apiGetRoomVisibility(
  homeserver: string,
  token: string,
  roomId: string,
): Promise<{ visibility: string }> {
  return matrixRequest<{ visibility: string }>(
    homeserver,
    `/_matrix/client/v3/directory/list/room/${encodeURIComponent(roomId)}`,
    { token },
  )
}

/** 设置房间在公开目录中的可见性 */
export async function apiSetRoomVisibility(
  homeserver: string,
  token: string,
  roomId: string,
  visibility: 'public' | 'private',
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/directory/list/room/${encodeURIComponent(roomId)}`,
    { method: 'PUT', body: { visibility }, token },
  )
}

/** 用户目录搜索 */
export async function apiSearchUsers(
  homeserver: string,
  token: string,
  term: string,
  limit: number,
): Promise<{ results: DirectoryUser[]; limited?: boolean }> {
  return matrixRequest<{ results: DirectoryUser[]; limited?: boolean }>(
    homeserver,
    '/_matrix/client/v3/user_directory/search',
    { method: 'POST', body: { search_term: term, limit }, token },
  )
}

/** 写账号数据（m.direct 等） */
export async function apiSetAccountData(
  homeserver: string,
  token: string,
  userId: string,
  type: string,
  content: Record<string, unknown>,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/user/${encodeURIComponent(userId)}/account_data/${encodeURIComponent(type)}`,
    { method: 'PUT', body: content, token },
  )
}

/** 写房间级账号数据（每房间独立命名空间，如草稿 im.somoe.draft） */
export async function apiSetRoomAccountData(
  homeserver: string,
  token: string,
  userId: string,
  roomId: string,
  type: string,
  content: Record<string, unknown>,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(roomId)}/account_data/${encodeURIComponent(type)}`,
    { method: 'PUT', body: content, token },
  )
}

/** 删除房间级账号数据（MSC3391：v3 无 DELETE，走 unstable 路径；对不存在的类型幂等成功） */
export async function apiDeleteRoomAccountData(
  homeserver: string,
  token: string,
  userId: string,
  roomId: string,
  type: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/unstable/org.matrix.msc3391/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(roomId)}/account_data/${encodeURIComponent(type)}`,
    { method: 'DELETE', token },
  )
}

/** 添加房间标签（如 m.favourite 置顶） */
export async function apiSetTag(
  homeserver: string,
  token: string,
  userId: string,
  roomId: string,
  tag: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(roomId)}/tags/${encodeURIComponent(tag)}`,
    { method: 'PUT', body: {}, token },
  )
}

/** 删除房间标签 */
export async function apiDeleteTag(
  homeserver: string,
  token: string,
  userId: string,
  roomId: string,
  tag: string,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/user/${encodeURIComponent(userId)}/rooms/${encodeURIComponent(roomId)}/tags/${encodeURIComponent(tag)}`,
    { method: 'DELETE', token },
  )
}

/** 全文搜索已加入房间的消息（Tuwunel 服务端搜索；roomIds 限定搜索范围） */
export async function apiSearchEvents(
  homeserver: string,
  token: string,
  term: string,
  limit: number,
  batch?: string,
  roomIds?: string[],
): Promise<SearchResponse> {
  return matrixRequest<SearchResponse>(homeserver, '/_matrix/client/v3/search', {
    method: 'POST',
    body: {
      search_categories: {
        room_events: {
          search_term: term,
          filter: {
            limit,
            ...(roomIds && roomIds.length > 0 ? { rooms: roomIds } : {}),
          },
          ...(batch ? { next_batch: batch } : {}),
        },
      },
    },
    token,
  })
}

// ---------- 在线状态 ----------

/** 设置自己的在线状态 */
export async function apiSetPresence(
  homeserver: string,
  token: string,
  userId: string,
  info: PresenceInfo,
): Promise<void> {
  await matrixRequest<unknown>(
    homeserver,
    `/_matrix/client/v3/presence/${encodeURIComponent(userId)}/status`,
    {
      method: 'PUT',
      body: {
        presence: info.presence,
        ...(info.statusMsg ? { status_msg: info.statusMsg } : {}),
      },
      token,
    },
  )
}

/**
 * 查询某用户在线状态（GET /presence/{userId}/status）。
 * 需与对方共享房间；联邦用户返回服务器已知的联邦状态，无记录时 404（≠ 离线）。
 */
export async function apiGetPresence(
  homeserver: string,
  token: string,
  userId: string,
): Promise<PresenceInfo> {
  const res = await matrixRequest<{
    presence?: unknown
    last_active_ago?: unknown
    status_msg?: unknown
    currently_active?: unknown
  }>(
    homeserver,
    `/_matrix/client/v3/presence/${encodeURIComponent(userId)}/status`,
    { method: 'GET', token },
  )
  const presence = res.presence
  return {
    presence:
      presence === 'online' || presence === 'offline' || presence === 'unavailable'
        ? presence
        : 'unknown',
    lastActiveAgo: typeof res.last_active_ago === 'number' ? res.last_active_ago : undefined,
    statusMsg: typeof res.status_msg === 'string' ? res.status_msg : undefined,
    currentlyActive: res.currently_active === true,
  }
}

// ---------- 媒体 ----------

/** URL 预览（GET /v1/media/preview_url）：og 标签卡片；需服务器开启 url_preview */
export async function apiUrlPreview(
  homeserver: string,
  token: string,
  url: string,
  ts: number,
): Promise<UrlPreview> {
  return matrixRequest<UrlPreview>(
    homeserver,
    '/_matrix/client/v1/media/preview_url',
    { query: { url, ts }, token },
  )
}

/** 解析 mxc:// 媒体地址 */
export function parseMxc(mxc: string): { server: string; mediaId: string } {
  const rest = mxc.replace(/^mxc:\/\//, '')
  const idx = rest.indexOf('/')
  if (idx <= 0 || idx === rest.length - 1) {
    throw new Error(`invalid mxc uri: ${mxc}`)
  }
  return { server: rest.slice(0, idx), mediaId: rest.slice(idx + 1) }
}

/**
 * 拉取媒体缩略图：优先新版「已认证」接口（v1.11+），
 * 失败时回退旧版未认证接口（老版本 Conduit/Tuwunel 兼容）
 */
export async function fetchMediaThumbnail(
  homeserver: string,
  token: string,
  mxc: string,
  width: number,
  height: number,
): Promise<Blob> {
  const { server, mediaId } = parseMxc(mxc)
  const qs = `width=${width}&height=${height}&method=scale`
  const v1 = `${homeserver}/_matrix/client/v1/media/thumbnail/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}?${qs}`
  const resp = await fetch(v1, { headers: { Authorization: `Bearer ${token}` } })
  if (resp.ok) return resp.blob()
  const legacy = `${homeserver}/_matrix/media/v3/thumbnail/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}?${qs}`
  const resp2 = await fetch(legacy)
  if (resp2.ok) return resp2.blob()
  throw new MatrixApiError(resp2.status, '', '媒体加载失败', {})
}

/** 拉取原始媒体（v1 认证接口优先，回退旧版；可传 AbortSignal 实现超时/取消） */
export async function fetchMediaDownload(
  homeserver: string,
  token: string,
  mxc: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const { server, mediaId } = parseMxc(mxc)
  const v1 = `${homeserver}/_matrix/client/v1/media/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`
  const resp = await fetch(v1, { headers: { Authorization: `Bearer ${token}` }, signal })
  if (resp.ok) return resp.blob()
  if (signal?.aborted) throw new DOMException('媒体下载已取消', 'AbortError')
  const legacy = `${homeserver}/_matrix/media/v3/download/${encodeURIComponent(server)}/${encodeURIComponent(mediaId)}`
  const resp2 = await fetch(legacy, { signal })
  if (resp2.ok) return resp2.blob()
  throw new MatrixApiError(resp2.status, '', '媒体加载失败', {})
}

/** 媒体上传配置（m.upload.size = 服务器允许的最大上传字节数） */
export async function apiGetMediaConfig(
  homeserver: string,
  token: string,
): Promise<{ 'm.upload.size'?: number }> {
  return matrixRequest<{ 'm.upload.size'?: number }>(
    homeserver,
    '/_matrix/client/v1/media/config',
    { token },
  )
}

/** 上传媒体：旧版 v3 接口优先，失败回退 v1 认证接口；XHR 实现以获取上传进度回调（0..1） */
export function apiUploadMedia(
  homeserver: string,
  token: string,
  blob: Blob,
  filename: string,
  contentType: string,
  onProgress?: (fraction: number) => void,
): Promise<{ content_uri: string }> {
  const attempt = (path: string): Promise<{ content_uri: string }> =>
    new Promise<{ content_uri: string }>((resolve, reject) => {
      const url = new URL(`${homeserver}${path}`)
      url.searchParams.set('filename', filename)
      const xhr = new XMLHttpRequest()
      xhr.open('POST', url.toString())
      xhr.setRequestHeader('Content-Type', contentType)
      xhr.setRequestHeader('Authorization', `Bearer ${token}`)
      if (onProgress) {
        xhr.upload.onprogress = (e: ProgressEvent) => {
          if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total)
        }
      }
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            resolve(JSON.parse(xhr.responseText) as { content_uri: string })
          } catch {
            reject(new MatrixApiError(xhr.status, '', '上传响应解析失败', {}))
          }
        } else {
          reject(new MatrixApiError(xhr.status, '', `上传失败（HTTP ${xhr.status}）`, {}))
        }
      }
      xhr.onerror = () => reject(new MatrixApiError(0, '', '网络错误，上传失败', {}))
      xhr.send(blob)
    })
  return attempt('/_matrix/media/v3/upload').catch(() => attempt('/_matrix/client/v1/media/upload'))
}
