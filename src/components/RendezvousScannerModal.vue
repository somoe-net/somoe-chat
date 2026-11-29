<script setup lang="ts">
/**
 * 扫码登录 · 已登录设备侧（MSC4108）：
 * 相机扫新设备二维码 → 校验通道 → 广播本机身份 → 用户确认（UIA：密码 / SSO）→
 * 申请一次性登录票据（MSC3882）送入通道 → 轮询新设备上报登录成功。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue'
import {
  CameraOff,
  Check,
  ExternalLink,
  KeyRound,
  LoaderCircle,
  ScanLine,
  ShieldCheck,
  X,
} from '@lucide/vue'
import jsQR from 'jsqr'
import { matrix } from '../lib/matrix/client'
import { MatrixApiError, apiGetRendezvous, apiPutRendezvous } from '../lib/matrix/api'
import type { LoginTokenResult, RendezvousQrPayload } from '../lib/matrix/types'
import { chatConfig } from '../config/chat.config'

const emit = defineEmits<{ (e: 'close'): void }>()

type Phase =
  | 'scanning'
  | 'connecting'
  | 'confirm'
  | 'auth-password'
  | 'auth-sso'
  | 'sending'
  | 'done'
  | 'expired'
  | 'error'

const PROTOCOL = 'org.matrix.msc4108.login.token.v1'

const phase = ref<Phase>('scanning')
const errorText = ref('')
const password = ref('')
const authBusy = ref(false)
const cameraReady = ref(false)

const videoRef = ref<HTMLVideoElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)

let mediaStream: MediaStream | null = null
let scanTimer: ReturnType<typeof setInterval> | null = null
let rafId = 0
let stopped = false

let channelUrl = ''
let channelKey = ''
let etag = ''
let uiaaSession = ''

// ---------- 相机与扫描 ----------

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<Array<{ rawValue: string }>>
}

async function startCamera(): Promise<void> {
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'environment' },
      audio: false,
    })
  } catch {
    phase.value = 'error'
    errorText.value = '无法访问摄像头：请允许相机权限，或换一台有摄像头的设备'
    return
  }
  const video = videoRef.value
  if (!video) return
  video.srcObject = mediaStream
  await video.play()
  cameraReady.value = true
  startScanLoop()
}

/** 启动/重启扫描循环（重新扫码时复用既有摄像头流） */
function startScanLoop(): void {
  if (!cameraReady.value || !mediaStream) return
  if (rafId) {
    cancelAnimationFrame(rafId)
    rafId = 0
  }
  if (scanTimer) {
    clearInterval(scanTimer)
    scanTimer = null
  }
  const ctor = (window as unknown as Record<string, unknown>)['BarcodeDetector'] as
    | ((opts: { formats: string[] }) => BarcodeDetectorLike)
    | undefined
  if (ctor) {
    const detector = ctor({ formats: ['qr_code'] })
    const tick = (): void => {
      if (stopped || phase.value !== 'scanning') return
      rafId = requestAnimationFrame(async () => {
        if (stopped || phase.value !== 'scanning' || !videoRef.value) return
        try {
          const codes = await detector.detect(videoRef.value)
          const hit = codes.find((c) => c.rawValue)
          if (hit) void onScanned(hit.rawValue)
          else rafId = requestAnimationFrame(tick)
        } catch {
          rafId = requestAnimationFrame(tick)
        }
      })
    }
    rafId = requestAnimationFrame(tick)
  } else {
    scanTimer = setInterval(() => {
      if (stopped || phase.value !== 'scanning') return
      const video = videoRef.value
      const canvas = canvasRef.value
      if (!video || !canvas || video.videoWidth === 0) return
      const w = 400
      const h = Math.round((video.videoHeight / video.videoWidth) * w)
      canvas.width = w
      canvas.height = h
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return
      ctx.drawImage(video, 0, 0, w, h)
      const image = ctx.getImageData(0, 0, w, h)
      const code = jsQR(image.data, w, h)
      if (code?.data) void onScanned(code.data)
    }, 250)
  }
}

// ---------- 协议流程 ----------

/** 扫到二维码：解析 → 校验通道初始载荷 → 广播本机身份 → 请用户确认 */
async function onScanned(raw: string): Promise<void> {
  if (phase.value !== 'scanning') return
  phase.value = 'connecting'
  let qr: RendezvousQrPayload | null = null
  try {
    qr = JSON.parse(raw) as RendezvousQrPayload
  } catch {
    qr = null
  }
  if (!qr || typeof qr.url !== 'string' || typeof qr.key !== 'string' || !qr.url || !qr.key) {
    phase.value = 'error'
    errorText.value = '这不是一枚有效的登录二维码'
    return
  }
  channelUrl = qr.url
  channelKey = qr.key
  try {
    const res = await apiGetRendezvous(channelUrl, '')
    if (res.status === 404) {
      phase.value = 'expired'
      return
    }
    if (res.status !== 200) throw new Error('bad status')
    etag = res.etag
    // 初始载荷 = 新设备支持的协议清单
    let protocols: string[] = []
    try {
      const parsed = JSON.parse(res.text) as unknown
      protocols = Array.isArray(parsed) ? (parsed as string[]) : []
    } catch {
      protocols = []
    }
    if (!protocols.includes(PROTOCOL)) {
      phase.value = 'error'
      errorText.value = '对端不兼容这台服务器的扫码登录协议'
      return
    }
    // 广播本机身份（key 回带，向新设备证明扫过码）
    const put = await apiPutRendezvous(
      channelUrl,
      etag,
      JSON.stringify({
        type: 'm.existing_device',
        user_id: matrix.session.value?.userId ?? '',
        device_label: chatConfig.deviceName,
        key: channelKey,
      }),
    )
    if (put.status !== 202) {
      phase.value = 'error'
      errorText.value = '登录通道被占用，请让新设备刷新二维码后再扫'
      return
    }
    etag = put.etag
    phase.value = 'confirm'
  } catch {
    phase.value = 'error'
    errorText.value = '连不上这台服务器的登录通道'
  }
}

/** 用户点「允许登录」：申请一次性登录票据（UIA 分流） */
async function allow(): Promise<void> {
  authBusy.value = true
  try {
    const outcome = await matrix.requestLoginToken()
    if (outcome.kind === 'token') {
      await deliverToken(outcome.result)
      return
    }
    // UIA 挑战：按 flows 分流（密码 / SSO fallback）
    uiaaSession = outcome.challenge.session ?? ''
    const stages = outcome.challenge.flows.flatMap((f) => f.stages)
    if (stages.includes('m.login.password')) {
      phase.value = 'auth-password'
    } else if (stages.includes('m.login.sso')) {
      openSsoFallback()
    } else {
      phase.value = 'error'
      errorText.value = '这台服务器要求一种不支持的验证方式'
    }
  } catch {
    phase.value = 'error'
    errorText.value = '申请登录票据失败，稍后再试'
  } finally {
    authBusy.value = false
  }
}

/** 密码路径：完成 UIA 换票据 */
async function submitPassword(): Promise<void> {
  if (!password.value || authBusy.value) return
  authBusy.value = true
  try {
    const outcome = await matrix.requestLoginToken({
      type: 'm.login.password',
      identifier: { type: 'm.id.user', user: matrix.session.value?.userId ?? '' },
      password: password.value,
      session: uiaaSession,
    })
    if (outcome.kind === 'token') {
      await deliverToken(outcome.result)
    } else {
      uiaaSession = outcome.challenge.session ?? uiaaSession
      errorText.value = '密码不对哦，再检查一下'
    }
  } catch (e) {
    errorText.value =
      e instanceof MatrixApiError && e.errcode === 'M_FORBIDDEN'
        ? '密码不对哦，再检查一下'
        : '验证失败，稍后再试'
  } finally {
    authBusy.value = false
  }
}

/** SSO 路径：新标签页打开 fallback 完成二次认证 */
function openSsoFallback(): void {
  const url = matrix.buildUiaaSsoFallbackUrl(uiaaSession)
  if (url) window.open(url, '_blank', 'noopener')
  phase.value = 'auth-sso'
  errorText.value = ''
}

/** SSO 验证完成回来确认：带 session 兑票据 */
async function confirmSso(): Promise<void> {
  if (authBusy.value) return
  authBusy.value = true
  errorText.value = ''
  try {
    const outcome = await matrix.requestLoginToken({ type: 'm.login.sso', session: uiaaSession })
    if (outcome.kind === 'token') {
      await deliverToken(outcome.result)
    } else {
      uiaaSession = outcome.challenge.session ?? uiaaSession
      errorText.value = '好像还没有完成验证，去新标签页再确认一下'
    }
  } catch {
    errorText.value = '好像还没有完成验证，去新标签页再确认一下'
  } finally {
    authBusy.value = false
  }
}

/** 票据写入通道 → 轮询等新设备登录成功 */
async function deliverToken(result: LoginTokenResult): Promise<void> {
  const put = await apiPutRendezvous(
    channelUrl,
    etag,
    JSON.stringify({
      type: 'm.login_token',
      login_token: result.login_token,
      expires_in_ms: result.expires_in_ms ?? result.expires_in ?? 120000,
      homeserver: matrix.session.value?.homeserver ?? '',
      key: channelKey,
    }),
  )
  if (put.status !== 202) {
    phase.value = 'error'
    errorText.value = '登录通道已失效，请让新设备刷新二维码后再扫'
    return
  }
  etag = put.etag
  phase.value = 'sending'
  void waitForSuccess()
}

interface ChannelMessage {
  type?: string
  key?: string
  device_id?: string
}

async function waitForSuccess(): Promise<void> {
  while (!stopped && (phase.value === 'sending' || phase.value === 'done')) {
    await new Promise((r) => setTimeout(r, 1500))
    if (stopped) return
    let res
    try {
      res = await apiGetRendezvous(channelUrl, etag)
    } catch {
      continue
    }
    if (res.status === 404) {
      // 新设备登录成功后自行清理了通道 → 视为成功
      if (phase.value === 'sending') phase.value = 'done'
      return
    }
    if (res.status !== 200) continue
    etag = res.etag
    let msg: ChannelMessage | null = null
    try {
      msg = JSON.parse(res.text) as ChannelMessage
    } catch {
      msg = null
    }
    if (msg && msg.key === channelKey && msg.type === 'm.success') {
      phase.value = 'done'
      return
    }
  }
}

/** 拒绝：写入 declined 让新设备停下来 */
async function deny(): Promise<void> {
  if (channelUrl) {
    await apiPutRendezvous(
      channelUrl,
      etag,
      JSON.stringify({ type: 'm.declined', key: channelKey }),
    ).catch(() => undefined)
  }
  emit('close')
}

function backToScan(): void {
  phase.value = 'scanning'
  errorText.value = ''
  password.value = ''
  channelUrl = ''
  channelKey = ''
  etag = ''
  uiaaSession = ''
  startScanLoop()
}

function teardown(): void {
  stopped = true
  if (rafId) cancelAnimationFrame(rafId)
  if (scanTimer) clearInterval(scanTimer)
  mediaStream?.getTracks().forEach((t) => t.stop())
  mediaStream = null
}

onMounted(() => {
  void startCamera()
})

onBeforeUnmount(teardown)
</script>

<template>
  <Teleport to="body">
    <div class="fixed inset-0 z-50 flex flex-col bg-ink/95 backdrop-blur-sm">
      <!-- 顶栏 -->
      <div class="flex items-center justify-between px-5 py-4">
        <p class="flex items-center gap-2 font-hand text-base text-white">
          <ScanLine class="size-4 text-washi-yellow" /> 扫码登录新设备
        </p>
        <button
          type="button"
          class="grid size-9 place-items-center rounded-full text-white/80 transition-colors hover:bg-white/10 hover:text-white"
          aria-label="关闭"
          @click="emit('close')"
        >
          <X class="size-5" />
        </button>
      </div>

      <!-- 内容区 -->
      <div class="flex flex-1 items-center justify-center overflow-y-auto px-5 pb-8">
        <div class="w-full max-w-sm rounded-[2rem] border border-white/15 bg-paper-card p-6 shadow-page">
          <!-- 相机扫描 -->
          <template v-if="phase === 'scanning'">
            <div
              class="relative aspect-square w-full overflow-hidden rounded-3xl bg-ink"
              :class="cameraReady ? '' : 'grid place-items-center'"
            >
              <video
                ref="videoRef"
                class="size-full object-cover"
                autoplay
                muted
                playsinline
              ></video>
              <canvas ref="canvasRef" class="hidden"></canvas>
              <div
                v-if="!cameraReady"
                class="absolute inset-0 grid place-items-center text-white/70"
              >
                <LoaderCircle class="size-8 animate-spin" />
              </div>
              <!-- 取景框 -->
              <div
                v-if="cameraReady"
                class="pointer-events-none absolute inset-x-[15%] top-1/2 aspect-square -translate-y-1/2 rounded-3xl border-2 border-washi-yellow/90 shadow-[0_0_0_9999px_rgba(20,26,34,0.45)]"
              >
                <span
                  class="absolute left-0 right-0 top-1/2 h-0.5 animate-[scanline_2s_ease-in-out_infinite] bg-washi-yellow/70"
                ></span>
              </div>
            </div>
            <p class="mt-4 text-center font-hand text-sm text-ink-soft">
              对准登录页上的二维码，扫一下就好
            </p>
          </template>

          <!-- 连接中 -->
          <template v-else-if="phase === 'connecting'">
            <div class="flex flex-col items-center gap-3 py-10">
              <LoaderCircle class="size-8 animate-spin text-accent" />
              <p class="font-hand text-sm text-ink-soft">正在连接登录通道…</p>
            </div>
          </template>

          <!-- 确认授权 -->
          <template v-else-if="phase === 'confirm'">
            <div class="flex flex-col items-center gap-3 text-center">
              <span class="grid size-14 place-items-center rounded-3xl bg-washi-yellow/30 text-ink">
                <ShieldCheck class="size-7" />
              </span>
              <p class="font-hand text-lg text-ink">要允许新设备登录吗？</p>
              <p class="font-hand text-xs text-ink-soft">
                允许后，扫这枚二维码的设备将以
                {{ matrix.session.value?.userId ?? '当前账号' }}
                的身份登录 somoe-chat
              </p>
              <div class="mt-2 flex w-full gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="deny()"
                >
                  拒绝
                </button>
                <button
                  type="button"
                  class="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-accent to-washi-pink px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                  :disabled="authBusy"
                  @click="allow()"
                >
                  <LoaderCircle v-if="authBusy" class="size-4 animate-spin" />
                  <Check v-else class="size-4" />
                  允许登录
                </button>
              </div>
            </div>
          </template>

          <!-- UIA：密码 -->
          <template v-else-if="phase === 'auth-password'">
            <div class="flex flex-col gap-3">
              <p class="text-center font-hand text-sm text-ink">为了安全，先确认一下是你本人</p>
              <div class="relative">
                <KeyRound
                  class="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-ink-soft"
                />
                <input
                  v-model="password"
                  type="password"
                  autocomplete="current-password"
                  placeholder="当前账号的密码"
                  class="w-full rounded-2xl border border-line/70 bg-paper/70 py-2.5 pl-10 pr-4 text-sm text-ink outline-none transition-colors placeholder:text-ink-soft/60 focus:border-accent/70"
                  @keydown.enter="submitPassword()"
                />
              </div>
              <p v-if="errorText" class="text-center font-hand text-xs text-red-400" role="alert">
                {{ errorText }}
              </p>
              <div class="flex gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="deny()"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-accent to-washi-pink px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                  :disabled="authBusy || !password"
                  @click="submitPassword()"
                >
                  <LoaderCircle v-if="authBusy" class="size-4 animate-spin" />
                  <Check v-else class="size-4" />
                  确认授权
                </button>
              </div>
            </div>
          </template>

          <!-- UIA：SSO -->
          <template v-else-if="phase === 'auth-sso'">
            <div class="flex flex-col items-center gap-3 text-center">
              <span class="grid size-14 place-items-center rounded-3xl bg-washi-blue/30 text-ink">
                <ExternalLink class="size-6" />
              </span>
              <p class="font-hand text-sm text-ink">
                已在新标签页打开认证中心，完成二次验证后回来
              </p>
              <p v-if="errorText" class="font-hand text-xs text-red-400" role="alert">
                {{ errorText }}
              </p>
              <div class="mt-1 flex w-full gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="deny()"
                >
                  取消
                </button>
                <button
                  type="button"
                  class="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-accent to-washi-pink px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95 disabled:cursor-not-allowed disabled:opacity-60"
                  :disabled="authBusy"
                  @click="confirmSso()"
                >
                  <LoaderCircle v-if="authBusy" class="size-4 animate-spin" />
                  <Check v-else class="size-4" />
                  我已完成验证
                </button>
              </div>
            </div>
          </template>

          <!-- 已送出票据，等新设备完成登录 -->
          <template v-else-if="phase === 'sending'">
            <div class="flex flex-col items-center gap-3 py-10">
              <LoaderCircle class="size-8 animate-spin text-accent" />
              <p class="font-hand text-sm text-ink">授权完成</p>
              <p class="font-hand text-xs text-ink-soft">正在等新设备完成登录…</p>
            </div>
          </template>

          <!-- 成功 -->
          <template v-else-if="phase === 'done'">
            <div class="flex flex-col items-center gap-3 py-8 text-center">
              <span
                class="grid size-14 place-items-center rounded-3xl bg-emerald-400/20 text-emerald-600"
              >
                <Check class="size-7" />
              </span>
              <p class="font-hand text-lg text-ink">新设备登录成功</p>
              <button
                type="button"
                class="mt-1 rounded-full bg-gradient-to-r from-accent to-washi-pink px-8 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95"
                @click="emit('close')"
              >
                好的
              </button>
            </div>
          </template>

          <!-- 过期 / 出错 -->
          <template v-else>
            <div class="flex flex-col items-center gap-3 py-8 text-center">
              <span class="grid size-14 place-items-center rounded-3xl bg-washi-pink/25 text-ink">
                <CameraOff v-if="phase === 'error'" class="size-7" />
                <ScanLine v-else class="size-7" />
              </span>
              <p class="font-hand text-sm text-ink">
                {{ phase === 'expired' ? '二维码过期了，让新设备刷新后再扫' : errorText }}
              </p>
              <div class="flex w-full gap-2">
                <button
                  type="button"
                  class="flex-1 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark"
                  @click="emit('close')"
                >
                  关闭
                </button>
                <button
                  v-if="channelUrl || phase === 'expired'"
                  type="button"
                  class="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-accent to-washi-pink px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95"
                  @click="backToScan()"
                >
                  重新扫码
                </button>
              </div>
            </div>
          </template>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
@keyframes scanline {
  0%,
  100% {
    transform: translateY(-45%);
  }
  50% {
    transform: translateY(45%);
  }
}
</style>
