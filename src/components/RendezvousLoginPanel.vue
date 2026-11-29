<script setup lang="ts">
/**
 * 扫码登录 · 新设备侧（MSC4108）：
 * 创建 rendezvous 通道 → 展示二维码 → 轮询等已登录设备送来一次性登录票据
 * → m.login.token 兑换会话 → 上报成功并清理通道。
 */
import { onBeforeUnmount, ref } from 'vue'
import {
  ArrowLeft,
  CircleCheck,
  LoaderCircle,
  QrCode,
  RefreshCw,
  ScanLine,
} from '@lucide/vue'
import QRCode from 'qrcode'
import {
  apiCreateRendezvous,
  apiDeleteRendezvous,
  apiGetRendezvous,
  apiPutRendezvous,
} from '../lib/matrix/api'
import type { RendezvousQrPayload } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'

const props = defineProps<{ homeserver: string }>()
const emit = defineEmits<{ (e: 'done'): void; (e: 'cancel'): void }>()

type Phase = 'creating' | 'waiting' | 'connecting' | 'logging-in' | 'done' | 'declined' | 'expired' | 'error'

const phase = ref<Phase>('creating')
const qrDataUrl = ref('')
const peerUserId = ref('')
const errorText = ref('')

/** 支持的登录协议（MSC4108 login_token 流） */
const PROTOCOL = 'org.matrix.msc4108.login.token.v1'

let channelUrl = ''
let channelKey = ''
let etag = ''
let stopped = false

function randomKey(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

async function start(): Promise<void> {
  stopped = false
  phase.value = 'creating'
  qrDataUrl.value = ''
  peerUserId.value = ''
  errorText.value = ''
  try {
    const created = await apiCreateRendezvous(props.homeserver, JSON.stringify([PROTOCOL]))
    channelUrl = created.url
    etag = created.etag
    channelKey = randomKey()
    const payload: RendezvousQrPayload = {
      algorithm: 'org.matrix.msc4108.rendezvous.v1',
      url: channelUrl,
      key: channelKey,
    }
    qrDataUrl.value = await QRCode.toDataURL(JSON.stringify(payload), {
      margin: 1,
      width: 232,
      color: { dark: '#2f3a48', light: '#ffffff' },
    })
    phase.value = 'waiting'
    void poll()
  } catch (e) {
    phase.value = 'error'
    errorText.value =
      e instanceof Error && e.message.includes('rendezvous')
        ? '这台服务器没有开启扫码登录，先试试密码或统一认证登录吧'
        : '创建登录通道失败，请检查服务器地址后重试'
  }
}

interface ChannelMessage {
  type?: string
  key?: string
  user_id?: string
  login_token?: string
  homeserver?: string
}

/** 校验消息来自自己二维码对应的通道（key 必须一致） */
function parseMessage(text: string): ChannelMessage | null {
  try {
    const obj = JSON.parse(text) as ChannelMessage
    return obj && typeof obj === 'object' ? obj : null
  } catch {
    return null
  }
}

async function poll(): Promise<void> {
  while (!stopped) {
    await new Promise((r) => setTimeout(r, 1500))
    if (stopped) return
    let res
    try {
      res = await apiGetRendezvous(channelUrl, etag)
    } catch {
      continue
    }
    if (res.status === 404) {
      phase.value = 'expired'
      return
    }
    if (res.status !== 200) continue
    etag = res.etag
    const msg = parseMessage(res.text)
    if (!msg || msg.key !== channelKey) continue
    if (msg.type === 'm.existing_device' && typeof msg.user_id === 'string') {
      peerUserId.value = msg.user_id
      if (phase.value === 'waiting') phase.value = 'connecting'
    } else if (msg.type === 'm.login_token' && typeof msg.login_token === 'string') {
      phase.value = 'logging-in'
      try {
        const homeserver =
          typeof msg.homeserver === 'string' && msg.homeserver
            ? msg.homeserver
            : new URL(channelUrl).origin
        await matrix.loginWithToken(homeserver, msg.login_token)
        // 上报成功（尽力而为），随后清理通道
        await apiPutRendezvous(
          channelUrl,
          etag,
          JSON.stringify({ type: 'm.success', device_id: matrix.session.value?.deviceId, key: channelKey }),
        ).catch(() => undefined)
        await apiDeleteRendezvous(channelUrl).catch(() => undefined)
        phase.value = 'done'
        emit('done')
      } catch {
        phase.value = 'error'
        errorText.value = '登录票据兑换失败，可能刚过期了，刷新再试一次'
      }
      return
    } else if (msg.type === 'm.declined') {
      phase.value = 'declined'
      return
    }
  }
}

function back(): void {
  stop()
  emit('cancel')
}

function stop(): void {
  stopped = true
  if (channelUrl && phase.value !== 'done') {
    void apiDeleteRendezvous(channelUrl).catch(() => undefined)
  }
}

onBeforeUnmount(stop)

void start()
</script>

<template>
  <div class="flex flex-col items-center gap-4">
    <!-- 二维码 -->
    <div
      class="relative grid place-items-center overflow-hidden rounded-3xl border border-line/70 bg-white p-3 shadow-tape"
      :class="phase === 'expired' || phase === 'declined' || phase === 'error' ? 'opacity-40' : ''"
    >
      <img v-if="qrDataUrl" :src="qrDataUrl" alt="扫码登录二维码" class="size-[232px]" />
      <div
        v-else
        class="grid size-[232px] place-items-center text-ink-soft"
      >
        <LoaderCircle class="size-8 animate-spin" />
      </div>
      <!-- 过期遮罩 -->
      <div
        v-if="phase === 'expired' || phase === 'declined' || phase === 'error'"
        class="absolute inset-0 grid place-items-center bg-paper/70 p-4 text-center"
      >
        <p class="font-hand text-sm text-ink">
          {{ phase === 'expired' ? '二维码过期啦' : phase === 'declined' ? '对方拒绝了这次登录' : errorText }}
        </p>
      </div>
    </div>

    <!-- 状态文案 -->
    <div class="flex min-h-10 flex-col items-center gap-1 text-center">
      <template v-if="phase === 'creating'">
        <p class="flex items-center gap-1.5 font-hand text-sm text-ink-soft">
          <LoaderCircle class="size-4 animate-spin" /> 正在创建登录通道…
        </p>
      </template>
      <template v-else-if="phase === 'waiting'">
        <p class="flex items-center gap-1.5 font-hand text-sm text-ink">
          <QrCode class="size-4 text-accent" /> 打开已登录设备的 somoe-chat
        </p>
        <p class="font-hand text-xs text-ink-soft">
          设置 → 账号安全 → 扫码登录新设备，扫这枚二维码即可免密登录
        </p>
      </template>
      <template v-else-if="phase === 'connecting'">
        <p class="flex items-center gap-1.5 font-hand text-sm text-ink">
          <ScanLine class="size-4 text-accent" /> 已被 {{ peerUserId || '对方' }} 扫码
        </p>
        <p class="font-hand text-xs text-ink-soft">等 TA 在设备上确认授权…</p>
      </template>
      <template v-else-if="phase === 'logging-in' || phase === 'done'">
        <p class="flex items-center gap-1.5 font-hand text-sm text-emerald-600">
          <CircleCheck class="size-4" /> 已授权，正在进入小屋…
        </p>
      </template>
    </div>

    <!-- 底部操作 -->
    <div class="flex w-full gap-2">
      <button
        type="button"
        class="inline-flex flex-1 items-center justify-center gap-1.5 rounded-full border border-line/70 px-4 py-2.5 font-hand text-sm text-ink-soft transition-colors hover:bg-paper-dark"
        @click="back"
      >
        <ArrowLeft class="size-4" /> 返回
      </button>
      <button
        v-if="phase === 'expired' || phase === 'declined' || phase === 'error'"
        type="button"
        class="inline-flex flex-[2] items-center justify-center gap-1.5 rounded-full bg-gradient-to-r from-accent to-washi-pink px-6 py-2.5 font-hand text-sm text-white shadow-sticker transition-transform hover:scale-[1.02] active:scale-95"
        @click="start()"
      >
        <RefreshCw class="size-4" /> 刷新二维码
      </button>
    </div>
  </div>
</template>
