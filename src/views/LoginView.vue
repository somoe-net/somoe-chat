<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import {
  Check,
  ChevronDown,
  Copy,
  Fingerprint,
  KeyRound,
  LoaderCircle,
  LogIn,
  Mail,
  MessageCircle,
  QrCode,
  ShieldCheck,
  Ticket,
  User,
  UserCheck,
  UserX,
  X,
} from '@lucide/vue'
import { matrix } from '../lib/matrix/client'
import type { SsoLoginInfo } from '../lib/matrix/client'
import { MatrixApiError } from '../lib/matrix/api'
import { chatConfig } from '../config/chat.config'
import ThemeToggle from '../components/ThemeToggle.vue'
import RendezvousLoginPanel from '../components/RendezvousLoginPanel.vue'

const router = useRouter()
const route = useRoute()

/** 登录成功后的去向：优先回跳路由守卫记录的深链接（仅接受站内路径，防开放重定向） */
function goChat(): void {
  const target = typeof route.query.redirect === 'string' ? route.query.redirect : ''
  if (target.startsWith('/') && !target.startsWith('//')) {
    void router.replace(target)
  } else {
    void router.replace({ name: 'chat' })
  }
}

const mode = ref<'login' | 'register' | 'forgot' | 'qr'>('login')
const homeserver = ref(chatConfig.defaultHomeserver)
const username = ref('')
const password = ref('')
/** 注册确认密码（两次一致才提交，防手滑输错） */
const confirmPassword = ref('')
/** 注册昵称（聊天里展示的名字，支持中文；注册成功后自动设为「昵称 · SOMOE」） */
const nickname = ref('')
/** 注册邀请码（服务器配了注册 token 门禁时填写） */
const inviteCode = ref('')
/** 注册绑定邮箱（服务器要求邮箱验证时填写；注册完成自动绑定为账号 3pid） */
const regEmail = ref('')
/** 验证邮件已发出（sid 已拿到，等用户去邮箱点链接） */
const regEmailSent = ref(false)
/** 注册邮箱验证的 client secret（发信时生成，注册时原样带上配对 sid） */
const regEmailSecret = ref('')
let regEmailSid = ''
/** 发信尝试序号（同 secret 下递增，服务器据此去重/重发） */
let regEmailAttempt = 0
const error = ref('')
const busy = ref(false)

// ---------- 服务器选择（预设下拉 + 手动输入双模式） ----------

/** 下拉预设列表（配置在 chatConfig.knownHomeservers，手动输入不受限） */
const homeserverPresets = chatConfig.knownHomeservers
/** 下拉菜单开合 */
const serverMenuOpen = ref(false)

// ---------- GitHub 仓库胶囊（右上角） ----------

/** GitHub 仓库 star 数（拉取失败保持 null，胶囊仅显示图标） */
const githubStars = ref<number | null>(null)

/** star 数展示格式：>=1000 缩写为 1.2k */
function formatStars(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n)
}

/** 拉取 GitHub 仓库 star 数（离线 / API 限流时静默失败） */
async function loadGithubStars(): Promise<void> {
  try {
    const res = await fetch('https://api.github.com/repos/somoe-net/somoe-chat')
    if (!res.ok) return
    const data = (await res.json()) as { stargazers_count?: number }
    if (typeof data.stargazers_count === 'number') githubStars.value = data.stargazers_count
  } catch {
    /* ignore: 拉取失败保持 null */
  }
}

function pickServer(server: string): void {
  homeserver.value = server
  serverMenuOpen.value = false
}

/** 归一化服务器地址（去协议头/斜杠、转小写）再比较 */
function normalizeHost(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/+$/, '')
}

/** 当前选中的是否默认服务器（决定统一认证入口是否显示） */
const isDefaultServer = computed(
  () => normalizeHost(homeserver.value) === normalizeHost(chatConfig.defaultHomeserver),
)

// ---------- 忘记密码（邮箱找回） ----------

/** email = 填邮箱发信；reset = 已发信，点完链接设新密码；done = 完成 */
const forgotStage = ref<'email' | 'reset' | 'done'>('email')
const forgotEmail = ref('')
const forgotPassword = ref('')
const forgotBusy = ref(false)
const forgotError = ref('')
/** client secret：发信时生成，设新密码时原样带上（服务器配对 sid 校验） */
const forgotClientSecret = ref('')
let forgotSid = ''

function switchToForgot(): void {
  mode.value = 'forgot'
  forgotStage.value = 'email'
  forgotError.value = ''
  error.value = ''
}

/** 忘记密码各阶段的错误文案（M_THREEPID_DENIED = 服务器未配置邮件服务） */
function forgotFriendlyError(e: MatrixApiError): string {
  if (e.errcode === 'M_THREEPID_DENIED') return '服务器还没有开通邮件服务，暂时没法找回密码'
  if (e.errcode === 'M_THREEPID_NOT_FOUND') return '这个邮箱没有绑定任何账号哦'
  if (e.status === 403 || e.errcode === 'M_FORBIDDEN') {
    return '还没验证邮箱？先去邮件里点一下验证链接再回来'
  }
  return friendlyError(e)
}

async function sendResetEmail(): Promise<void> {
  const email = forgotEmail.value.trim()
  if (!email) {
    forgotError.value = '先填上绑定的邮箱呀'
    return
  }
  if (forgotBusy.value) return
  forgotBusy.value = true
  forgotError.value = ''
  forgotClientSecret.value = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`
  try {
    const res = await matrix.requestPasswordResetToken(
      homeserver.value,
      email,
      forgotClientSecret.value,
      1,
    )
    forgotSid = res.sid
    forgotStage.value = 'reset'
  } catch (e) {
    forgotError.value =
      e instanceof MatrixApiError
        ? forgotFriendlyError(e)
        : '连不上服务器，请检查网络或服务器地址'
  } finally {
    forgotBusy.value = false
  }
}

async function confirmReset(): Promise<void> {
  if (!forgotPassword.value) {
    forgotError.value = '要设置一个新密码呀'
    return
  }
  if (forgotBusy.value) return
  forgotBusy.value = true
  forgotError.value = ''
  try {
    await matrix.completePasswordReset(
      homeserver.value,
      forgotPassword.value,
      forgotSid,
      forgotClientSecret.value,
    )
    forgotStage.value = 'done'
  } catch (e) {
    forgotError.value =
      e instanceof MatrixApiError
        ? forgotFriendlyError(e)
        : '连不上服务器，请检查网络或服务器地址'
  } finally {
    forgotBusy.value = false
  }
}

function backToLogin(): void {
  forgotError.value = ''
  forgotPassword.value = ''
  switchMode('login')
}

// ---------- 注册用户名实时可用性检查 ----------

const availability = ref<'idle' | 'checking' | 'ok' | 'taken'>('idle')
let availTimer: ReturnType<typeof setTimeout> | null = null

const availabilityText = computed(() =>
  availability.value === 'checking'
    ? '检查名字中…'
    : availability.value === 'ok'
      ? '这个名字可以用'
      : '这个名字被占用或不可用哦',
)

watch([username, homeserver, mode], ([u, , m]) => {
  if (availTimer) clearTimeout(availTimer)
  if (m !== 'register') {
    availability.value = 'idle'
    return
  }
  const name = String(u).trim()
  if (!name) {
    availability.value = 'idle'
    return
  }
  availability.value = 'checking'
  availTimer = setTimeout(async () => {
    availability.value = (await matrix.checkUsernameAvailable(homeserver.value, name))
      ? 'ok'
      : 'taken'
  }, 400)
})

// ---------- 注册门禁探测（决定邀请码/邮箱输入框是否显示） ----------

/** null = 未知（未进入注册模式 / 探测中 / 探测失败） */
const regGate = ref<{ needsToken: boolean; needsEmail: boolean; supported: boolean } | null>(null)
let regGateTimer: ReturnType<typeof setTimeout> | null = null

watch([homeserver, mode], ([, m]) => {
  if (regGateTimer) clearTimeout(regGateTimer)
  // 换服务器/离开注册模式：邮箱验证会话作废（sid 与服务器绑定）
  regEmailSent.value = false
  regEmailSid = ''
  if (m !== 'register') {
    regGate.value = null
    return
  }
  regGateTimer = setTimeout(async () => {
    try {
      regGate.value = await matrix.getRegisterGate(homeserver.value)
    } catch {
      // 探测失败不阻塞：当作未知处理，提交时再补探测
      regGate.value = null
    }
  }, 300)
})

// 改邮箱后重置「已发验证邮件」状态（旧 sid 对应旧地址）
watch(regEmail, () => {
  regEmailSent.value = false
})

/** 注册提交按钮文案：邮箱验证未发起时是「发送验证邮件」，之后是「注册并进入」 */
const registerSubmitLabel = computed(() =>
  regGate.value?.needsEmail && !regEmailSent.value ? '发送验证邮件' : '注册并进入',
)

// ---------- 申请邀请码联系弹窗 ----------

const contactOpen = ref(false)
const contactCopied = ref(false)
let contactCopyTimer: ReturnType<typeof setTimeout> | null = null

async function copyContactEmail(): Promise<void> {
  try {
    await navigator.clipboard.writeText(chatConfig.registerContactEmail)
    contactCopied.value = true
    if (contactCopyTimer) clearTimeout(contactCopyTimer)
    contactCopyTimer = setTimeout(() => {
      contactCopied.value = false
    }, 1500)
  } catch {
    // 剪贴板不可用（非安全上下文等）：用户可手动选中文本复制
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') contactOpen.value = false
}

// ---------- 注册 ID 自动生成（用户不填 Matrix ID 时） + 注册成功卡片 ----------

/** sn_ 随机部分字符集：小写字母 + 数字去掉易混淆的 0 o 1 l i */
const SN_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'

/** 生成 sn_ + 6 位随机 localpart（如 sn_k7x2m9），就是日后的密码登录账号名 */
function generateSnLocalpart(): string {
  let rand = ''
  for (let i = 0; i < 6; i++) {
    rand += SN_ALPHABET[Math.floor(Math.random() * SN_ALPHABET.length)]
  }
  return `sn_${rand}`
}

/** 注册成功卡片（展示完整 Matrix ID，用户确认后才进小屋） */
const regSuccess = ref<{ userId: string; displayName: string } | null>(null)
const regIdCopied = ref(false)
let regIdCopyTimer: ReturnType<typeof setTimeout> | null = null

async function copyRegUserId(): Promise<void> {
  if (!regSuccess.value) return
  try {
    await navigator.clipboard.writeText(regSuccess.value.userId)
    regIdCopied.value = true
    if (regIdCopyTimer) clearTimeout(regIdCopyTimer)
    regIdCopyTimer = setTimeout(() => {
      regIdCopied.value = false
    }, 1500)
  } catch {
    // 剪贴板不可用：用户可手动选中文本复制
  }
}

function enterChatAfterRegister(): void {
  regSuccess.value = null
  goChat()
}

/** 拼接注册后的完整昵称：「昵称 后缀」（后缀为空 = 只用昵称） */
function buildRegisterDisplayName(nick: string): string {
  const suffix = chatConfig.registerNameSuffix.trim()
  return suffix ? `${nick} ${suffix}` : nick
}

onBeforeUnmount(() => {
  if (availTimer) clearTimeout(availTimer)
  if (ssoTimer) clearTimeout(ssoTimer)
  if (regGateTimer) clearTimeout(regGateTimer)
  if (contactCopyTimer) clearTimeout(contactCopyTimer)
  if (regIdCopyTimer) clearTimeout(regIdCopyTimer)
  window.removeEventListener('keydown', onKeydown)
})

// ---------- SSO 认证登录（m.login.sso → loginToken 回跳） ----------

/** SSO 跳转前暂存 homeserver（回跳 URL 里只有 loginToken，不带服务器信息） */
const SSO_HOMESERVER_KEY = 'somoe-chat-sso-hs'

const ssoInfo = ref<SsoLoginInfo | null>(null)
let ssoTimer: ReturnType<typeof setTimeout> | null = null

/** 登录模式下探测服务器的 SSO 认证源（默认服务器探测到 SSO 才显示入口，provider 取第一个） */
watch(
  [homeserver, mode],
  ([, m]) => {
    if (ssoTimer) clearTimeout(ssoTimer)
    if (m !== 'login') {
      ssoInfo.value = null
      return
    }
    ssoTimer = setTimeout(async () => {
      try {
        ssoInfo.value = await matrix.getSsoLoginInfo(homeserver.value)
      } catch {
        ssoInfo.value = null
      }
    }, 300)
  },
  { immediate: true },
)

/** SSO 提供方 ID：探测到就用第一个 provider，没探测到走服务器默认跳转 */
const ssoProviderId = computed(() =>
  ssoInfo.value && ssoInfo.value.providers.length > 0 ? ssoInfo.value.providers[0].id : undefined,
)

/** SSO 回跳收尾：URL 带 loginToken → 换正式会话后进小屋 */
async function pickupSsoLogin(): Promise<void> {
  const params = new URLSearchParams(window.location.search)
  const loginToken = params.get('loginToken')
  if (!loginToken) return
  // 清掉 URL 上的 loginToken，避免刷新/分享时重放
  params.delete('loginToken')
  const rest = params.toString()
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}`)
  const hs = localStorage.getItem(SSO_HOMESERVER_KEY) ?? chatConfig.defaultHomeserver
  localStorage.removeItem(SSO_HOMESERVER_KEY)
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await matrix.loginWithToken(hs, loginToken)
    goChat()
  } catch (e) {
    error.value =
      e instanceof MatrixApiError
      ? '登录票据失效了，请重新点一次认证登录'
      : '连不上服务器，请检查网络或服务器地址'
  } finally {
    busy.value = false
  }
}

/** 点「认证登录」：记下 homeserver，整页跳去服务器的 SSO 入口 */
async function startSsoLogin(providerId?: string): Promise<void> {
  try {
    const url = await matrix.buildSsoRedirect(homeserver.value, providerId)
    localStorage.setItem(SSO_HOMESERVER_KEY, homeserver.value)
    window.location.href = url
  } catch {
    error.value = '连不上服务器，请检查网络或服务器地址'
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  void pickupSsoLogin()
  void loadGithubStars()
})

/** 把 Matrix 错误翻译成手账口吻的提示 */
function friendlyError(e: MatrixApiError): string {
  if (mode.value === 'login') {
    if (e.errcode === 'M_FORBIDDEN') return '用户名或密码不对哦，再检查一下吧'
    if (e.errcode === 'M_USER_DEACTIVATED') return '这个账号已被停用'
  } else {
    // 401 + M_FORBIDDEN = 邀请码被服务器拒绝（Tuwunel「Invalid registration token」）
    if (e.errcode === 'M_FORBIDDEN' && e.status === 401) return '邀请码不对哦，再检查一下'
    if (e.errcode === 'M_FORBIDDEN') return '服务器暂时没有开放注册呢'
    if (e.errcode === 'M_USER_IN_USE') return '这个名字已经被别人用啦，换一个试试'
    if (e.errcode === 'M_INVALID_USERNAME') return '用户名只能包含字母、数字和 . _ = - / +'
    if (e.errcode === 'M_THREEPID_AUTH_FAILED')
      return '邮箱还没验证好——去邮箱点一下验证链接，点完再回来注册'
    if (e.errcode === 'M_THREEPID_IN_USE') return '这个邮箱已经被别的账号绑定啦，换一个试试'
    if (e.errcode === 'M_THREEPID_DENIED') return '服务器还没有开通邮件服务，暂时发不出验证邮件'
  }
  if (e.errcode === 'M_LIMIT_EXCEEDED') return '操作太频繁啦，休息一下再试'
  return e.message || '服务器开小差了，稍后再试'
}

async function submit(): Promise<void> {
  if (mode.value === 'forgot') {
    // 找回密码：Enter 在哪个阶段就提交哪一步
    if (forgotStage.value === 'email') await sendResetEmail()
    else if (forgotStage.value === 'reset') await confirmReset()
    return
  }
  if (busy.value) return
  const u = username.value.trim()
  const p = password.value
  const nick = nickname.value.trim()
  if (mode.value === 'register') {
    // 注册模式：昵称必填（Matrix ID 可留空自动生成），密码必填，两次密码一致
    if (!nick || !p) {
      error.value = '昵称和密码都要填上呀'
      return
    }
    if (p !== confirmPassword.value) {
      error.value = '两次输入的密码不一样哦'
      return
    }
  } else if (!u || !p) {
    error.value = '用户名和密码都要填上呀'
    return
  }
  busy.value = true
  error.value = ''
  try {
    if (mode.value === 'login') {
      await matrix.login(homeserver.value, u, p)
    } else {
      // 门禁未知（探测未完成/失败）时补探测一次，决定需要哪些凭证
      if (!regGate.value) {
        try {
          regGate.value = await matrix.getRegisterGate(homeserver.value)
        } catch {
          // 网络问题：继续走注册请求，让它报出真实错误
        }
      }
      const gate = regGate.value
      if (gate && !gate.supported) {
        error.value = '这个服务器的注册验证方式本站暂不支持'
        return
      }
      const code = inviteCode.value.trim()
      if (gate?.needsToken && !code) {
        error.value = '这个服务器注册需要邀请码，找管理员要一个吧'
        return
      }
      // Matrix ID 留空：自动生成 sn_ + 6 位随机（生成后可用性校验，撞了重试）
      let localpart = u
      if (!localpart) {
        for (let attempt = 0; attempt < 5; attempt++) {
          const candidate = generateSnLocalpart()
          if (await matrix.checkUsernameAvailable(homeserver.value, candidate)) {
            localpart = candidate
            break
          }
        }
        if (!localpart) {
          error.value = '暂时没生成出可用的 ID，稍后再试一次'
          return
        }
      }
      // 邮箱验证门禁：先发验证邮件，用户去邮箱点完链接回来再注册
      if (gate?.needsEmail) {
        const email = regEmail.value.trim()
        if (!email) {
          error.value = '填上要绑定的邮箱呀，注册要用它收验证邮件'
          return
        }
        if (!regEmailSent.value) {
          if (!regEmailSecret.value) {
            regEmailSecret.value = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 14)}`
          }
          regEmailAttempt += 1
          const res = await matrix.requestRegisterEmailToken(
            homeserver.value,
            email,
            regEmailSecret.value,
            regEmailAttempt,
          )
          regEmailSid = res.sid
          regEmailSent.value = true
          return
        }
        // 已发验证邮件：提交注册（m.login.email.identity 阶段校验 sid，没点链接会报 M_THREEPID_AUTH_FAILED）
        await matrix.register(homeserver.value, localpart, p, {
          registrationToken: code || undefined,
          emailSid: regEmailSid,
          emailClientSecret: regEmailSecret.value,
        })
      } else {
        await matrix.register(homeserver.value, localpart, p, {
          registrationToken: code || undefined,
        })
      }
      // 注册成功：按配置拼接昵称后缀（可为空），弹成功卡片展示完整 Matrix ID
      const displayName = buildRegisterDisplayName(nick)
      try {
        await matrix.setDisplayName(displayName)
      } catch {
        // 昵称设置失败不阻塞：进小屋后在「设置 → 资料」里可再改
      }
      regSuccess.value = { userId: matrix.me.value, displayName }
      return
    }
    goChat()
  } catch (e) {
    error.value =
      e instanceof MatrixApiError
        ? friendlyError(e)
        : '连不上服务器，请检查网络或服务器地址'
  } finally {
    busy.value = false
  }
}

function switchMode(next: 'login' | 'register'): void {
  mode.value = next
  error.value = ''
  forgotError.value = ''
}

/** 扫码登录完成：直接进小屋 */
function onQrDone(): void {
  goChat()
}
</script>

<template>
  <div class="relative grid h-full place-items-center overflow-y-auto px-4 py-8">
    <!-- 顶部右上角：GitHub 仓库胶囊（图标 + star 数）+ 亮/暗切换 -->
    <div class="absolute right-5 top-5 z-10 flex items-center gap-2">
      <a
        href="https://github.com/somoe-net/somoe-chat"
        target="_blank"
        rel="noreferrer"
        class="inline-flex h-10 items-center gap-1.5 rounded-full border border-line/70 bg-paper-card/90 pl-3 pr-3.5 text-xs text-ink shadow-sticker backdrop-blur-sm transition-colors hover:border-accent/50 hover:text-accent"
        title="GitHub 仓库"
        aria-label="GitHub 仓库"
      >
        <svg viewBox="0 0 16 16" fill="currentColor" class="size-5" aria-hidden="true">
          <path
            d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
          />
        </svg>
        <span v-if="githubStars !== null" class="font-mono text-xl tabular-nums leading-none">{{
          formatStars(githubStars)
        }}</span>
      </a>
      <ThemeToggle
        class="border border-line/70 bg-paper-card/90 shadow-sticker backdrop-blur-sm hover:bg-paper-dark"
      />
    </div>

    <div class="rise-in relative w-full max-w-md">
      <!-- 手账卡片 -->
      <div class="relative rounded-[2rem] border border-line/70 bg-paper-card/90 p-8 shadow-page backdrop-blur-sm">
        <!-- 品牌 -->
        <div class="mb-6 flex flex-col items-center gap-1.5 text-center">
          <h1 class="font-hand text-3xl text-ink">
            {{ chatConfig.brandStart }}<span class="text-accent">{{ chatConfig.brandAccent }}</span>
          </h1>
          <p class="font-hand text-sm text-ink-soft">一间清新治愈的实时聊天小屋</p>
        </div>

        <!-- 登录 / 注册 切换（注册入口由 chatConfig.allowRegister 控制，代码保留仅隐藏） -->
        <div
          v-if="chatConfig.allowRegister"
          class="mb-6 grid grid-cols-2 gap-1 rounded-full bg-paper-dark/70 p-1"
        >
          <button
            v-for="m in ['login', 'register'] as const"
            :key="m"
            type="button"
            class="rounded-full px-4 py-2 font-hand text-sm transition-all"
            :class="mode === m ? 'bg-accent/15 text-accent shadow-tape' : 'text-ink-soft hover:text-ink'"
            @click="switchMode(m)"
          >
            {{ m === 'login' ? '登录' : '注册' }}
          </button>
        </div>

        <form class="flex flex-col gap-4" @submit.prevent="submit()">
          <!-- 扫码登录（MSC4108）：整块替换表单 -->
          <template v-if="mode === 'qr'">
            <RendezvousLoginPanel :homeserver="homeserver" @done="onQrDone" @cancel="mode = 'login'" />
          </template>

          <template v-else>
          <!-- 服务器地址（预设下拉 + 手动输入双模式） -->
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">Matrix 服务器</span>
            <div class="relative">
              <input
                v-model="homeserver"
                type="text"
                autocomplete="url"
                spellcheck="false"
                placeholder="chat.gbk.ink"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-4 pr-12 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
                @focus="serverMenuOpen = false"
              />
              <button
                type="button"
                class="absolute right-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-xl text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="选择预设服务器"
                @click="serverMenuOpen = !serverMenuOpen"
              >
                <ChevronDown
                  class="size-4 transition-transform"
                  :class="serverMenuOpen ? 'rotate-180' : ''"
                />
              </button>
              <!-- 点空白处收起下拉 -->
              <div
                v-if="serverMenuOpen"
                class="fixed inset-0 z-10"
                aria-hidden="true"
                @click="serverMenuOpen = false"
              ></div>
                <transition name="fade-up">
                <div
                  v-if="serverMenuOpen"
                  class="absolute left-0 right-0 top-[calc(100%+0.4rem)] z-20 max-h-80 overflow-y-auto overscroll-contain rounded-2xl border border-line/70 bg-paper-card shadow-page"
                >
                  <button
                    v-for="s in homeserverPresets"
                    :key="s"
                    type="button"
                    class="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-sm text-ink transition-colors hover:bg-paper-dark"
                    @click="pickServer(s)"
                  >
                    <span>{{ s }}</span>
                    <Check v-if="homeserver === s" class="size-4 shrink-0 text-accent" />
                  </button>
                  <!-- 互联联邦：朋友博客的聊天室（同一联邦网络，外站账号选中即可登录；空列表隐藏分组） -->
                  <template v-if="chatConfig.federatedHomeservers.length > 0">
                    <p class="border-t border-line/60 px-4 pb-1 pt-2 font-hand text-[11px] text-ink-soft">
                      互联联邦 · 朋友们的聊天室
                    </p>
                    <button
                      v-for="f in chatConfig.federatedHomeservers"
                      :key="f.url + '|' + f.label"
                      type="button"
                      class="flex w-full items-center justify-between gap-2 px-4 py-2 text-left transition-colors hover:bg-paper-dark"
                      @click="pickServer(f.url)"
                    >
                      <span class="flex min-w-0 flex-col">
                        <span class="truncate text-sm text-ink">{{ f.label }}</span>
                        <span class="truncate text-[10px] text-ink-soft">{{ f.url }}</span>
                      </span>
                      <Check v-if="homeserver === f.url" class="size-4 shrink-0 text-accent" />
                    </button>
                  </template>
                  <p class="border-t border-line/60 px-4 py-2 font-hand text-[11px] text-ink-soft">
                    列表里没有？在上方输入框手动填写地址就好
                  </p>
                </div>
              </transition>
            </div>
          </label>

          <template v-if="mode !== 'forgot'">
          <!-- 昵称（注册模式）：聊天里展示的名字，可中文；注册成功自动设为「昵称 + 配置的后缀」 -->
          <label
            v-if="mode === 'register'"
            class="flex flex-col gap-1.5"
          >
            <span class="font-hand text-xs text-ink-soft">昵称（聊天里展示的名字）</span>
            <div class="relative">
              <MessageCircle
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="nickname"
                type="text"
                autocomplete="nickname"
                placeholder="给自己起个昵称"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
          </label>

          <!-- 用户名 -->
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">
              {{ mode === 'register' ? 'Matrix ID（推荐自定义，可登录时使用；留空自动生成）' : 'Matrix ID（用户名，非昵称）' }}
            </span>
            <div class="relative">
              <User
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="username"
                type="text"
                autocomplete="username"
                spellcheck="false"
                :placeholder="mode === 'register' ? '留空自动生成 sn_xxxxxx' : '如 alice'"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
            <!-- 注册模式：用户名可用性实时检查（留空 = 自动生成，不检查） -->
            <p
              v-if="mode === 'register' && availability !== 'idle'"
              class="flex items-center gap-1 px-1 font-hand text-[11px]"
              :class="
                availability === 'ok'
                  ? 'text-emerald-500'
                  : availability === 'taken'
                    ? 'text-red-400'
                    : 'text-ink-soft'
              "
            >
              <LoaderCircle v-if="availability === 'checking'" class="size-3 animate-spin" />
              <UserCheck v-else-if="availability === 'ok'" class="size-3" />
              <UserX v-else class="size-3" />
              {{ availabilityText }}
            </p>
          </label>

          <!-- 密码 -->
          <label class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">密码</span>
            <div class="relative">
              <KeyRound
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="password"
                type="password"
                :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
                placeholder="悄悄话暗号"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
          </label>

          <!-- 注册模式：确认密码（两次一致才提交） -->
          <label v-if="mode === 'register'" class="flex flex-col gap-1.5">
            <span class="font-hand text-xs text-ink-soft">确认密码</span>
            <div class="relative">
              <ShieldCheck
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="confirmPassword"
                type="password"
                autocomplete="new-password"
                placeholder="再输一次暗号"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
          </label>

          <!-- 注册模式：绑定邮箱（服务器要求邮箱验证时显示，注册完成自动绑定） -->
          <label
            v-if="mode === 'register' && regGate?.needsEmail"
            class="flex flex-col gap-1.5"
          >
            <span class="font-hand text-xs text-ink-soft">绑定邮箱（验证邮件发到这里）</span>
            <div class="relative">
              <Mail
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="regEmail"
                type="email"
                autocomplete="email"
                spellcheck="false"
                placeholder="you@example.com"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
          </label>

          <!-- 注册模式：邀请码（服务器配了注册 token 门禁时才显示） -->
          <label
            v-if="mode === 'register' && regGate?.needsToken"
            class="flex flex-col gap-1.5"
          >
            <span class="font-hand text-xs text-ink-soft">邀请码</span>
            <div class="relative">
              <Ticket
                class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
              />
              <input
                v-model="inviteCode"
                type="text"
                autocomplete="one-time-code"
                spellcheck="false"
                placeholder="找服务器管理员要邀请码"
                class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
              />
            </div>
          </label>

          <!-- 注册模式：验证邮件已发出，等用户去邮箱点链接 -->
          <p
            v-if="mode === 'register' && regGate?.needsEmail && regEmailSent"
            class="rounded-2xl bg-washi-blue/25 px-4 py-2.5 text-center font-hand text-xs text-ink"
          >
            验证邮件已发到 {{ regEmail }}，去邮箱点一下验证链接，回来再点「注册并进入」
          </p>

          <!-- 注册模式：服务器要求的验证方式本站不支持 -->
          <p
            v-if="mode === 'register' && regGate && !regGate.supported"
            class="-mt-1 rounded-2xl bg-washi-pink/40 px-4 py-2.5 text-center font-hand text-xs text-ink"
          >
            这个服务器的注册验证方式本站暂不支持
          </p>

          <!-- 忘记密码入口（登录模式） -->
          <button
            v-if="mode === 'login'"
            type="button"
            class="-mt-2 self-end font-hand text-xs text-ink-soft transition-colors hover:text-accent"
            @click="switchToForgot"
          >
            忘记密码？
          </button>

          <!-- 错误提示 -->
          <transition name="fade-up">
            <p
              v-if="error"
              class="rounded-2xl bg-washi-pink/40 px-4 py-2.5 text-center font-hand text-sm text-ink"
              role="alert"
            >
              {{ error }}
            </p>
          </transition>

          <button
            type="submit"
            :disabled="busy"
            class="mt-1 inline-flex items-center justify-center gap-2 rounded-full bg-accent px-6 py-3 font-hand text-base text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <LoaderCircle v-if="busy" class="size-4 animate-spin" />
            <LogIn v-else class="size-4" />
            {{ busy ? '正在开门…' : mode === 'login' ? '进入小屋' : registerSubmitLabel }}
          </button>

          <!-- 注册模式：申请邀请码入口（联系邮箱弹窗） -->
          <div
            v-if="mode === 'register' && chatConfig.registerContactEmail"
            class="-mt-1 flex items-center justify-center gap-1"
          >
            <span class="font-hand text-xs text-ink-soft">没有邀请码？</span>
            <button
              type="button"
              class="font-hand text-xs text-accent underline underline-offset-2 transition-colors hover:text-accent/80"
              @click="contactOpen = true"
            >
              发邮件申请一个
            </button>
          </div>

          <!-- SSO 统一认证登录（默认服务器且探测到 SSO 认证源时显示） -->
          <template v-if="mode === 'login' && isDefaultServer && ssoInfo">
            <div class="flex items-center gap-3" aria-hidden="true">
              <span class="h-px flex-1 bg-line/70"></span>
              <span class="font-hand text-xs text-ink-soft">或</span>
              <span class="h-px flex-1 bg-line/70"></span>
            </div>
            <button
              type="button"
              class="inline-flex w-full items-center justify-center gap-2 rounded-full border border-accent/40 bg-washi-yellow/25 px-6 py-3 font-hand text-base text-ink shadow-tape transition-transform hover:scale-[1.02] active:scale-95"
              @click="startSsoLogin(ssoProviderId)"
            >
              <Fingerprint class="size-4 text-accent" />
              统一认证登录
            </button>
          </template>

          <!-- 扫码登录入口（登录模式，任意服务器可用） -->
          <button
            v-if="mode === 'login'"
            type="button"
            class="inline-flex items-center justify-center gap-1.5 self-center font-hand text-xs text-ink-soft transition-colors hover:text-accent"
            @click="mode = 'qr'"
          >
            <QrCode class="size-3.5" />
            扫一扫，用已登录的设备授权登录
          </button>
          </template>

          <!-- 找回密码面板 -->
          <template v-else>
            <!-- 第一步：填邮箱发验证邮件 -->
            <template v-if="forgotStage === 'email'">
              <label class="flex flex-col gap-1.5">
                <span class="font-hand text-xs text-ink-soft">绑定邮箱</span>
                <div class="relative">
                  <Mail
                    class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
                  />
                  <input
                    v-model="forgotEmail"
                    type="email"
                    autocomplete="email"
                    placeholder="you@example.com"
                    class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
                  />
                </div>
              </label>
              <p class="-mt-1 font-hand text-[11px] text-ink-soft">
                我们会往这个邮箱发一封验证邮件，用来确认是你本人
              </p>
            </template>

            <!-- 第二步：点完邮件链接，设置新密码 -->
            <template v-else-if="forgotStage === 'reset'">
              <p class="rounded-2xl bg-washi-blue/25 px-4 py-2.5 text-center font-hand text-xs text-ink">
                邮件已发出！先去邮箱里点一下验证链接，再回来设置新密码
              </p>
              <label class="flex flex-col gap-1.5">
                <span class="font-hand text-xs text-ink-soft">新密码</span>
                <div class="relative">
                  <KeyRound
                    class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
                  />
                  <input
                    v-model="forgotPassword"
                    type="password"
                    autocomplete="new-password"
                    placeholder="新的悄悄话暗号"
                    class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
                  />
                </div>
              </label>
            </template>

            <!-- 完成 -->
            <p
              v-else
              class="rounded-2xl bg-emerald-400/15 px-4 py-3 text-center font-hand text-sm text-emerald-600"
            >
              密码改好啦，所有设备也已安全登出，用新密码登录吧
            </p>

            <!-- 错误提示 -->
            <transition name="fade-up">
              <p
                v-if="forgotError"
                class="rounded-2xl bg-washi-pink/40 px-4 py-2.5 text-center font-hand text-sm text-ink"
                role="alert"
              >
                {{ forgotError }}
              </p>
            </transition>

            <!-- 底部操作 -->
            <div class="flex gap-2">
              <button
                type="button"
                class="flex-1 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark disabled:cursor-not-allowed disabled:opacity-60"
                :disabled="forgotBusy"
                @click="backToLogin"
              >
                {{ forgotStage === 'done' ? '回登录' : '返回登录' }}
              </button>
              <button
                v-if="forgotStage === 'email'"
                type="button"
                class="inline-flex flex-[2] items-center justify-center gap-2 rounded-full bg-accent px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                :disabled="forgotBusy"
                @click="sendResetEmail()"
              >
                <LoaderCircle v-if="forgotBusy" class="size-4 animate-spin" />
                <Mail v-else class="size-4" />
                发送验证邮件
              </button>
              <button
                v-else-if="forgotStage === 'reset'"
                type="button"
                class="inline-flex flex-[2] items-center justify-center gap-2 rounded-full bg-accent px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                :disabled="forgotBusy"
                @click="confirmReset()"
              >
                <LoaderCircle v-if="forgotBusy" class="size-4 animate-spin" />
                <KeyRound v-else class="size-4" />
                设置新密码
              </button>
            </div>
          </template>
          </template>
        </form>
      </div>
    </div>

    <!-- 申请邀请码弹窗 -->
    <Teleport to="body">
      <transition name="fade-up">
        <div
          v-if="contactOpen"
          class="fixed inset-0 z-50 grid place-items-center bg-ink/40 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="申请邀请码"
          @click.self="contactOpen = false"
        >
          <div class="w-full max-w-sm rounded-3xl border border-line/70 bg-paper-card p-6 shadow-page">
            <div class="mb-2 flex items-start justify-between gap-2">
              <h2 class="font-hand text-lg text-ink">申请邀请码</h2>
              <button
                type="button"
                class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="关闭"
                @click="contactOpen = false"
              >
                <X class="size-4" />
              </button>
            </div>
            <p class="text-xs leading-relaxed text-ink-soft">
              没有邀请码的话，给站长发一封邮件说明来意，正文里写清这两样：
            </p>
            <ul class="mt-2.5 flex flex-col gap-1.5 text-xs text-ink">
              <li class="flex gap-2">
                <span class="text-accent">1.</span>
                <span>注册时要绑定的邮箱</span>
              </li>
              <li class="flex gap-2">
                <span class="text-accent">2.</span>
                <span>你自己的博客地址</span>
              </li>
            </ul>
            <p class="mt-2.5 text-xs leading-relaxed text-ink-soft">看到邮件后会尽快回复你邀请码。</p>
            <div class="mt-4 flex items-center gap-2">
              <code class="min-w-0 flex-1 truncate rounded-xl bg-paper-dark/70 px-3 py-2 text-xs text-ink">
                {{ chatConfig.registerContactEmail }}
              </code>
              <button
                type="button"
                class="grid size-9 shrink-0 place-items-center rounded-xl border border-line/70 text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                :aria-label="contactCopied ? '已复制' : '复制邮箱'"
                :title="contactCopied ? '已复制' : '复制邮箱'"
                @click="copyContactEmail()"
              >
                <Check v-if="contactCopied" class="size-4 text-accent" />
                <Copy v-else class="size-4" />
              </button>
            </div>
            <a
              :href="`mailto:${chatConfig.registerContactEmail}?subject=${encodeURIComponent('申请 somoe-chat 注册邀请码')}`"
              class="mt-3 flex w-full items-center justify-center gap-2 rounded-full bg-accent px-4 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95"
            >
              <Mail class="size-4" />
              打开邮件应用写信
            </a>
          </div>
        </div>
      </transition>
    </Teleport>

    <!-- 注册成功卡片：展示完整 Matrix ID（随机生成的 ID 不展示必丢），确认后进小屋 -->
    <Teleport to="body">
      <transition name="fade-up">
        <div
          v-if="regSuccess"
          class="fixed inset-0 z-50 grid place-items-center bg-ink/40 px-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label="注册成功"
        >
          <div class="w-full max-w-sm rounded-3xl border border-line/70 bg-paper-card p-6 shadow-page">
            <div class="mb-1 text-center">
              <div class="mx-auto grid size-14 place-items-center rounded-full bg-accent text-white shadow-sticker">
                <Check class="size-7" />
              </div>
              <h2 class="mt-3 font-hand text-lg text-ink">注册成功！</h2>
              <p class="mt-1 font-hand text-sm text-ink-soft">
                欢迎你，<span class="text-ink">{{ regSuccess.displayName }}</span>
              </p>
            </div>
            <div class="mt-4 flex flex-col gap-2">
              <span class="font-hand text-xs text-ink-soft">你的 Matrix ID（登录用的账号名，请记牢）</span>
              <div class="flex items-center gap-2">
                <code class="min-w-0 flex-1 truncate rounded-xl bg-paper-dark/70 px-3 py-2 text-xs text-ink">
                  {{ regSuccess.userId }}
                </code>
                <button
                  type="button"
                  class="grid size-9 shrink-0 place-items-center rounded-xl border border-line/70 text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                  :aria-label="regIdCopied ? '已复制' : '复制 Matrix ID'"
                  :title="regIdCopied ? '已复制' : '复制 Matrix ID'"
                  @click="copyRegUserId()"
                >
                  <Check v-if="regIdCopied" class="size-4 text-accent" />
                  <Copy v-else class="size-4" />
                </button>
              </div>
              <p class="rounded-2xl bg-washi-yellow/25 px-4 py-2.5 font-hand text-xs text-ink">
                以后登录就填这个 ID（@ 后面、: 前面那段）+ 你设置的密码。
                忘了的话可以用绑定邮箱找管理员查。
              </p>
            </div>
            <button
              type="button"
              class="mt-4 flex w-full items-center justify-center gap-2 rounded-full bg-accent px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95"
              @click="enterChatAfterRegister()"
            >
              <LogIn class="size-4" />
              进入小屋
            </button>
          </div>
        </div>
      </transition>
    </Teleport>
  </div>
</template>
