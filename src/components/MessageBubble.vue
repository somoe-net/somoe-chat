<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  Bookmark,
  BellRing,
  Braces,
  Check,
  Copy,
  FaceSlightlySmilingPlus,
  FileText,
  Film,
  Flag,
  Forward,
  Image as ImageIcon,
  ListChecks,
  LoaderCircle,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Reply,
  RotateCw,
  Speech,
  Square,
  Trash,
  Volume2,
} from '@lucide/vue'
import type { ChatRoom, MatrixEvent, UrlPreview } from '../lib/matrix/types'
import AudioPlayer from './AudioPlayer.vue'
import MessageSourceModal from './MessageSourceModal.vue'
import { isRecord, readNumber, readString } from '../lib/matrix/types'
import {
  QUICK_REACTIONS,
  eventSystemText,
  isSystemEvent,
  matrix,
  threadRootIdOf,
} from '../lib/matrix/client'
import { sanitizeMatrixHtml, renderMentionPills } from '../lib/safeHtml'
import { dotLottieNameOf, lottieNameOf } from '../config/lottie'
import { EMOJI_CATEGORIES } from '../config/emoji'
import { isBigSticker, stickerIdOf, stickerUrl } from '../config/stickers'
  import { formatBytes, formatClock, linkify, replyFallbackSnippet, stripRelayPrefix, stripReplyFallback } from '../utils/format'
import type { RelayIdentity, TextSegment } from '../utils/format'
  import { parseLxArticleShare, parseLxFriendShare, parseLxMusicShare, parseLxMusicShareJson, parseLxDynamicShare } from '../utils/lxshare'
import { highlightCodeBlocks } from '../utils/highlight'
import LottieFace from './LottieFace.vue'
import UserAvatar from './UserAvatar.vue'
import PollCard from './PollCard.vue'
import LxMusicCard from './LxMusicCard.vue'
import LxArticleCard from './LxArticleCard.vue'
import LxDynamicCard from './LxDynamicCard.vue'
import LxFriendCard from './LxFriendCard.vue'
import { useAppSettings } from '../composables/useAppSettings'
import { useReminders } from '../composables/useReminders'
import { copyBlobAsFile, copyBlobPromiseAsPng, copyUrlAsPng } from '../utils/mediaClipboard'

const props = defineProps<{
  room: ChatRoom
  ev: MatrixEvent
  showHeader: boolean
  /** 纯展示模式（话题串面板内）：隐藏 hover 操作栏与话题串入口 */
  plain?: boolean
  /** 多选模式：点击气泡切换选中，隐藏 hover 操作栏 */
  selectionMode?: boolean
  /** 多选模式下该消息已选中 */
  selected?: boolean
  /** 入场动画：底部新到的消息淡入上浮（MessageList 追踪） */
  enterAnimate?: boolean
}>()

const emit = defineEmits<{
  (e: 'reply', ev: MatrixEvent): void
  (e: 'edit', ev: MatrixEvent): void
  (e: 'view', ev: MatrixEvent): void
  (e: 'thread', rootId: string): void
  (e: 'forward', ev: MatrixEvent): void
  (e: 'view-url', url: string, name: string): void
  (e: 'toggle-select', ev: MatrixEvent): void
  (e: 'mention', userId: string): void
  (e: 'member', userId: string): void
}>()

/** 单击头像 → 用户名片（延迟 260ms 触发，让双击 @ 优先）；双击头像 = 快捷 @ 该成员 */
let avatarClickTimer: ReturnType<typeof setTimeout> | null = null

function onAvatarClick(): void {
  if (avatarClickTimer !== null) clearTimeout(avatarClickTimer)
  avatarClickTimer = setTimeout(() => {
    avatarClickTimer = null
    emit('member', props.ev.sender)
  }, 260)
}

function clearAvatarClickTimer(): void {
  if (avatarClickTimer !== null) {
    clearTimeout(avatarClickTimer)
    avatarClickTimer = null
  }
}

/** 双击头像：快捷 @ 该成员（自己 / 中继消息除外） */
function onAvatarDblClick(): void {
  clearAvatarClickTimer()
  if (!canQuickMention.value) return
  emit('mention', props.ev.sender)
}

/** 多选模式：capture 阶段吞掉气泡内所有点击，整行只做选中切换 */
function onCaptureClick(e: MouseEvent): void {
  // 触屏长按唤出操作栏后紧跟着的这次 click 吞掉（防误开图片/链接）
  if (suppressClick) {
    suppressClick = false
    e.preventDefault()
    e.stopPropagation()
    return
  }
  if (!props.selectionMode) return
  e.preventDefault()
  e.stopPropagation()
  emit('toggle-select', props.ev)
}

// ---------- 触屏长按唤出操作栏（移动端没有 hover） ----------

/** 长按唤出的操作栏是否显示（桌面 hover 显示逻辑之外叠加） */
const touchActionsOpen = ref(false)
let touchHoldTimer: ReturnType<typeof setTimeout> | null = null
let touchStartX = 0
let touchStartY = 0
/** 长按结束后的首次 click 需吞掉（见 onCaptureClick） */
let suppressClick = false
/** 触屏活跃窗口（contextmenu 防系统长按菜单只对触屏生效） */
let touchActiveUntil = 0

// ---------- 触屏左滑回复 ----------

/** 左滑跟随手指的横向位移（0 = 未滑动；负值 = 左滑露出回复指示） */
const swipeX = ref(0)
/** 横向滑动已锁定（正在跟随手指；松手后弹回期间保持 true 以维持布局） */
const swipeHorizontal = ref(false)
/** 本次 touch 是否具备滑动资格（单指 + 非多选 + 可操作） */
let swipeArmed = false

function clearTouchHold(): void {
  if (touchHoldTimer !== null) {
    clearTimeout(touchHoldTimer)
    touchHoldTimer = null
  }
}

function onBubbleTouchStart(e: TouchEvent): void {
  touchActiveUntil = Date.now() + 800
  if (e.touches.length !== 1) return
  if (props.selectionMode || !actionable.value) return
  const t = e.touches[0]
  touchStartX = t.clientX
  touchStartY = t.clientY
  swipeArmed = true
  swipeHorizontal.value = false
  clearTouchHold()
  touchHoldTimer = setTimeout(() => {
    touchHoldTimer = null
    suppressClick = true
    touchActionsOpen.value = true
    navigator.vibrate?.(30)
  }, 500)
}

function onBubbleTouchMove(e: TouchEvent): void {
  const t = e.touches[0]
  const dx = t.clientX - touchStartX
  const dy = t.clientY - touchStartY
  // 左滑回复：横向位移明显大于纵向时锁定，跟随手指平移（上限 64px）
  if (swipeArmed && !swipeHorizontal.value && dx < -12 && Math.abs(dx) > Math.abs(dy) * 1.2) {
    swipeHorizontal.value = true
    clearTouchHold()
  }
  if (swipeHorizontal.value) {
    swipeX.value = Math.max(-64, Math.min(0, dx))
    return
  }
  if (touchHoldTimer === null) return
  // 滚动/滑动取消长按
  if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
    clearTouchHold()
  }
}

function onBubbleTouchEnd(): void {
  if (swipeHorizontal.value) {
    // 滑过阈值（-40px）→ 回复该消息；否则弹回
    if (swipeX.value <= -40) {
      suppressClick = true
      navigator.vibrate?.(15)
      emit('reply', props.ev)
    } else if (swipeX.value < -8) {
      suppressClick = true
    }
    swipeX.value = 0
    swipeArmed = false
    // 等回弹动画结束后再摘掉滑动态，松手即恢复 transition
    setTimeout(() => {
      swipeHorizontal.value = false
    }, 200)
  }
  clearTouchHold()
}

/** 触屏长按会触发系统 contextmenu（图片保存菜单等），触屏活跃期内拦掉；桌面右键弹自定义上下文菜单 */
function onBubbleContextMenu(e: MouseEvent): void {
  if (Date.now() < touchActiveUntil) {
    e.preventDefault()
    return
  }
  // 桌面右键：可操作消息弹右键菜单（替代浏览器默认菜单），多选/系统事件放行默认
  if (props.selectionMode || !actionable.value || isRedacted.value) return
  e.preventDefault()
  reactPopOpen.value = false
  const menuW = 224
  const menuH = 372
  ctxMenu.value = {
    x: Math.max(8, Math.min(e.clientX, window.innerWidth - menuW - 8)),
    y: Math.max(8, Math.min(e.clientY, window.innerHeight - menuH - 8)),
  }
}

/** 点击气泡行外任意处收起长按唤出的操作栏 */
function onDocPointerDownCloseTouchActions(e: PointerEvent): void {
  if (!touchActionsOpen.value) return
  const t = e.target as HTMLElement
  // 操作栏内部点击（按钮/表情弹层）不收起，由按钮自身行为接管
  if (t.closest('[data-actions-bar]')) return
  touchActionsOpen.value = false
}

// ---------- 桌面 hover 操作栏（作用域收窄到本条消息列，防遮住相邻消息） ----------

/**
 * 桌面 hover 操作栏显隐：mouseenter/mouseleave 绑在消息列（含悬浮操作栏本身，它是列的 DOM 子孙）。
 * 旧行为是 group-hover 整行 + 栏浮在气泡上方：单行消息密集时，下方消息的操作栏
 * 会盖住上方消息的内容（点防剧透/链接被拦）；且指针停在栏上时 hover 永不离开，
 * 形成死锁。改为离开本条消息列（栏含在内）即隐藏——栏不会挡住别的消息的交互。
 */
const hoverActions = ref(false)
let hoverHideTimer: ReturnType<typeof setTimeout> | null = null

function onMsgColumnEnter(): void {
  // 仅 hover 模式浮出操作栏；contextmenu 模式（默认）靠右键菜单，悬停不打扰
  if (messageActionsMode.value !== 'hover') return
  if (hoverHideTimer !== null) {
    clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
  hoverActions.value = true
}

function onMsgColumnLeave(): void {
  // 160ms 缓冲：指针快速掠过时不出闪；真正离开本条消息（含悬浮栏）才隐藏
  if (hoverHideTimer !== null) clearTimeout(hoverHideTimer)
  hoverHideTimer = setTimeout(() => {
    hoverHideTimer = null
    hoverActions.value = false
  }, 160)
}

function clearHoverHideTimer(): void {
  if (hoverHideTimer !== null) {
    clearTimeout(hoverHideTimer)
    hoverHideTimer = null
  }
}

onMounted(() => document.addEventListener('pointerdown', onDocPointerDownCloseTouchActions))
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDownCloseTouchActions)
  clearTouchHold()
  clearAvatarClickTimer()
})

// ---------- 桌面右键上下文菜单（复用 hover 操作栏的全部动作） ----------

/** 右键菜单位置（null = 关闭）；fixed 定位跟随鼠标，已夹在视口内 */
const ctxMenu = ref<{ x: number; y: number } | null>(null)

function closeCtxMenu(): void {
  ctxMenu.value = null
}

// ---------- 消息源码查看器（右键菜单「查看源码」） ----------

const showSource = ref(false)

/** 菜单里的撤回：两步确认（撤回他人消息）时保持菜单开着等二次点击 */
async function onCtxRedact(): Promise<void> {
  // 即将真正执行撤回（自己的消息，或已武装的二次确认）：先收菜单，不等网络回包
  if (isOwn.value || redactArmed.value) ctxMenu.value = null
  await onRedact()
}

/** 点菜单外任意处收起 */
function onCtxGlobalDown(e: PointerEvent): void {
  if (!ctxMenu.value) return
  const t = e.target as HTMLElement
  if (t.closest('[data-ctx-menu]')) return
  ctxMenu.value = null
}

/** Esc 收起 */
function onCtxKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') ctxMenu.value = null
}

onMounted(() => {
  document.addEventListener('pointerdown', onCtxGlobalDown)
  window.addEventListener('keydown', onCtxKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onCtxGlobalDown)
  window.removeEventListener('keydown', onCtxKeydown)
})

const isOwn = computed(() => props.ev.sender === matrix.me.value)

const { compactMode, urlPreviews, lxShareRender, confirmLinks, messageActionsMode } = useAppSettings()

/** 待确认打开的外部链接（confirmLinks 开启时点链接先暂存，确认条展示完整地址） */
const pendingLink = ref<string | null>(null)

/** 富文本区点击委托：剧透揭示/收起 → 提及 pill 开名片 → 外链确认拦截 */
function onRichTextClick(e: MouseEvent): void {
  const target = e.target as HTMLElement
  // 防剧透：点一下揭示，再点收起
  const spoiler = target.closest('.mx-spoiler')
  if (spoiler) {
    spoiler.classList.toggle('revealed')
    return
  }
  // @ 提及 pill：打开该成员名片
  const pill = target.closest<HTMLElement>('.mention-pill[data-userid]')
  const uid = pill?.dataset.userid
  if (pill && uid) {
    e.preventDefault()
    emit('member', uid)
    return
  }
  // 外链确认：先弹确认条再打开
  const anchor = target.closest('a')
  if (anchor && confirmLinks.value) {
    e.preventDefault()
    pendingLink.value = anchor.getAttribute('href')
  }
}

/** 纯文本链接段点击：confirmLinks 开启时拦截到确认条 */
function onSegmentLinkClick(e: MouseEvent, url: string): void {
  if (!confirmLinks.value) return
  e.preventDefault()
  pendingLink.value = url
}

/** 确认后打开暂存链接 */
function openPendingLink(): void {
  const url = pendingLink.value
  pendingLink.value = null
  if (url) window.open(url, '_blank', 'noopener,noreferrer')
}

/** 事件是否带 m.mentions.room（@room 整房提醒） */
function mentionsRoom(content: Record<string, unknown>): boolean {
  const mentions = content['m.mentions']
  return isRecord(mentions) && mentions['room'] === true
}

const systemText = computed(() =>
  props.ev.type === 'm.poll.start'
    ? null
    : isSystemEvent(props.ev)
      ? eventSystemText(props.room, props.ev)
      : null,
)

const senderName = computed(() => matrix.memberName(props.room, props.ev.sender))
const senderMxc = computed(() => props.room.members.get(props.ev.sender)?.avatarMxc)

/** 本地回显：等待服务端确认 */
const pending = computed(
  () => props.ev.event_id.startsWith('~local.') && props.ev.unsigned?.failed !== true,
)
const failed = computed(() => props.ev.unsigned?.failed === true)

/** 已被撤回 */
const isRedacted = computed(() => props.room.redactedIds.has(props.ev.event_id))

/** 撤回理由（redaction 事件 content.reason，无则空串） */
const redactReason = computed(() => props.room.redactReasons.get(props.ev.event_id) ?? '')

/** 是否有编辑记录 */
const hasEdit = computed(() => props.room.edits.has(props.ev.event_id))

/** 生效内容：编辑后的 m.new_content 优先 */
const effectiveContent = computed<Record<string, unknown>>(() => {
  const edit = props.room.edits.get(props.ev.event_id)
  const newContent = edit ? edit.content['m.new_content'] : undefined
  return isRecord(newContent) ? newContent : props.ev.content
})

/** 语音消息自带波形（im.somoe.waveform，64 桶 0-100；校验失败返回 null 走懒解码） */
const audioWaveform = computed<number[] | null>(() => {
  const raw = effectiveContent.value['im.somoe.waveform']
  if (!Array.isArray(raw) || raw.length === 0) return null
  const peaks: number[] = []
  for (const v of raw) {
    if (typeof v !== 'number' || !Number.isFinite(v)) return null
    peaks.push(Math.min(100, Math.max(0, v)))
  }
  return peaks
})

/** 回复引用（读原始事件，编辑不影响引用关联） */
const replyTargetId = computed<string | null>(() => {
  const relates = props.ev.content['m.relates_to']
  if (!isRecord(relates)) return null
  const inReplyTo = relates['m.in_reply_to']
  if (!isRecord(inReplyTo)) return null
  const id = readString(inReplyTo['event_id'])
  if (!id || id === props.ev.event_id) return null
  return id
})

const replyQuote = ref<{ sender: string; text: string; partial: boolean } | null>(null)

watch(
  replyTargetId,
  async (id) => {
    replyQuote.value = null
    if (!id) return
    // 划词引用：优先 im.somoe.quote 字段（新协议）；旧式 `> <@sender>` fallback 行仅兼容历史消息/旧客户端
    const quotedText = readString(props.ev.content['im.somoe.quote'])
    const fallback = replyFallbackSnippet(stripRelayPrefix(readString(props.ev.content['body']) ?? '').text)
    const target = await matrix.fetchEventInto(props.room.roomId, id)
    if (!target) return
    const full = matrix.replySnippetOf(target)
    const snippet = quotedText ?? fallback ?? full
    const partial =
      quotedText !== undefined ? quotedText !== full : fallback !== null && fallback !== full
    replyQuote.value = {
      sender: matrix.senderDisplayNameOf(props.room, target),
      text: snippet,
      partial,
    }
  },
  { immediate: true },
)

/** 消息体解析结果 */
interface MessageBody {
  kind: 'text' | 'emote' | 'notice' | 'image' | 'video' | 'audio' | 'file'
  body: string
  mxc?: string
  size?: number
  mimetype?: string
  relay: RelayIdentity | null
  segments: TextSegment[]
  safeHtml: string | null
}

const message = computed<MessageBody | null>(() => {
  if (props.ev.type !== 'm.room.message' && props.ev.type !== 'm.sticker') return null
  const content = effectiveContent.value
  // m.sticker 无 msgtype：视作图片类（表情包与图片同渲染管线，仅 alt 不同）
  const msgtype =
    readString(content['msgtype']) ?? (props.ev.type === 'm.sticker' ? 'm.sticker' : 'm.text')
  const stripped = stripRelayPrefix(readString(content['body']) ?? '')
  // 回复消息：正文去掉 `> <@sender>` fallback 行（引用已由 replyQuote 块单独展示）
  const body = replyTargetId.value ? stripReplyFallback(stripped.text) : stripped.text
  const relay = stripped.relay
  const url = readString(content['url'])
  const info = content['info']
  const size = isRecord(info) ? readNumber(info['size']) : undefined
  const format = readString(content['format'])
  let formatted = readString(content['formatted_body'])
  if (formatted && relay) {
    const match = /^\[ID:[^\]\n]{1,64}\];\[URL:[^\s\]]{1,512}\](?:\r?\n|<br\s*\/?>|$)/.exec(formatted)
    if (match) formatted = formatted.slice(match[0].length)
  }
  const kind: MessageBody['kind'] =
    msgtype === 'm.image' || msgtype === 'm.sticker'
      ? 'image'
      : msgtype === 'm.video'
        ? 'video'
        : msgtype === 'm.audio'
          ? 'audio'
          : msgtype === 'm.emote'
            ? 'emote'
            : msgtype === 'm.notice'
              ? 'notice'
              : msgtype === 'm.file'
                ? 'file'
                : 'text'
  return {
    kind,
    body,
    mxc: url,
    size,
    mimetype: isRecord(info) ? readString(info['mimetype']) : undefined,
    relay,
    segments: linkify(body),
    safeHtml:
      format === 'org.matrix.custom.html' && formatted
        ? renderMentionPills(
            sanitizeMatrixHtml(formatted),
            matrix.me.value,
            mentionsRoom(effectiveContent.value),
          )
        : null,
  }
})

/** 动态表情：整条消息 body 为 `[lottie:名称]` 或 `[dl:名称]` 标记时按 Lottie 动画渲染
 *  （历史 `[dl:]` 兼容；渲染统一走 dotlottie 优先管线） */
const lottieName = computed(() => {
  const msg = message.value
  if (!msg || msg.safeHtml) return null
  return lottieNameOf(msg.body) ?? dotLottieNameOf(msg.body)
})

/** 静态贴纸：整条消息 body 为 `[sticker:id]` 标记时按图片渲染（游客同样可看） */
const stickerId = computed(() => {
  const msg = message.value
  if (!msg || msg.safeHtml) return null
  return stickerIdOf(msg.body)
})

const stickerSrc = computed(() => {
  const id = stickerId.value
  return id ? stickerUrl(id) : null
})

/** 贴纸事件是否带 mxc 媒体（有则点开大图灯箱；无媒体的标记消息保持纯展示） */
const stickerMxc = computed(() => readString(props.ev.content['url']))

// ---------- LX 分享卡片（[LX:音乐分享] → 播放卡；[LX:文章分享] → 文章卡） ----------

const lxMusic = computed(() => {
  const msg = message.value
  if (!msg) return null
  if (msg.kind !== 'text' && msg.kind !== 'notice') return null
  // Lengxi 客户端的自定义 JSON 字段优先（这类消息带 formatted_body 但 body 无标记）
  const json = parseLxMusicShareJson(effectiveContent.value)
  if (json) return json
  // body 解析兜底：新版 LX 消息带 formatted_body（富文本优先渲染），卡片仅在无 formatted_body 时使用
  return parseLxMusicShare(msg.body)
})

const lxArticle = computed(() => {
  const msg = message.value
  if (!msg) return null
  if (msg.kind !== 'text' && msg.kind !== 'notice') return null
  // 带 formatted_body 的文章分享富文本优先，卡片仅在无 formatted_body 时兜底
  return parseLxArticleShare(msg.body)
})

/** LX 动态分享：[LX:动态分享] 标记（引用行 = 日期标题 / 内容 / 链接 / 配图） */
const lxDynamic = computed(() => {
  const msg = message.value
  if (!msg) return null
  if (msg.kind !== 'text' && msg.kind !== 'notice') return null
  return parseLxDynamicShare(msg.body)
})

/** LX 友链分享：[LX:友链分享] 标记（lx-friend 注释 JSON：name / desc / url / avatar） */
const lxFriend = computed(() => {
  const msg = message.value
  if (!msg) return null
  if (msg.kind !== 'text' && msg.kind !== 'notice') return null
  return parseLxFriendShare(msg.body)
})

/** LX 分享卡片模式（设置「LX 分享渲染 = 卡片」）：四类解析命中时卡片优先于 formatted_body 富文本；
 *  原版富文本模式（默认）则富文本优先、卡片仅在无 formatted_body 时兜底。
 *  两种模式下无 formatted_body 的消息都落卡片。 */
const lxCardHit = computed(
  () => !!(lxMusic.value || lxArticle.value || lxDynamic.value || lxFriend.value),
)

const lxCardMode = computed(() => lxShareRender.value === 'card')

// ---------- 媒体加载 ----------

// ---------- URL 预览卡（服务器 preview_url，og 标签） ----------

/** 文本消息中的第一个链接（剥尾部标点），有则尝试生成预览卡（设置里可整体关闭） */
const previewUrl = computed<string | null>(() => {
  if (!urlPreviews.value) return null
  const msg = message.value
  if (!msg || msg.safeHtml) return null
  if (msg.kind !== 'text' && msg.kind !== 'notice' && msg.kind !== 'emote') return null
  if (lottieName.value || stickerSrc.value) return null
  if (lxMusic.value || lxArticle.value || lxDynamic.value || lxFriend.value) return null
  if (msg.relay) return null
  const m = /(https?:\/\/[^\s<>"]+)/i.exec(msg.body)
  return m ? m[1].replace(/[.,;:!?)\]】]+$/, '') : null
})

const urlPreview = ref<UrlPreview | null>(null)

watch(
  previewUrl,
  async (url) => {
    urlPreview.value = null
    if (!url) return
    urlPreview.value = await matrix.getUrlPreview(url)
  },
  { immediate: true },
)

const previewHost = computed(() => {
  const url = previewUrl.value
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
})

/** 预览卡配图（og:image：mxc:// 走媒体缩略图，http(s) 直链直接用） */
const previewImage = ref<string | null>(null)

watch(
  () => urlPreview.value?.['og:image'],
  async (img) => {
    previewImage.value = null
    if (!img) return
    if (img.startsWith('mxc://')) {
      try {
        previewImage.value = await matrix.resolveMedia(img, 320, 240)
      } catch {
        previewImage.value = null
      }
    } else if (/^https?:\/\//i.test(img)) {
      previewImage.value = img
    }
  },
  { immediate: true },
)

/** 预览卡配图放大查看：mxc 解原图，http(s) 直链直接开灯箱 */
async function openPreviewImage(): Promise<void> {
  const img = urlPreview.value?.['og:image']
  if (!img) return
  try {
    const url = img.startsWith('mxc://')
      ? await matrix.resolveMediaDownload(img)
      : img
    if (/^https?:\/\//i.test(url)) {
      emit('view-url', url, urlPreview.value?.['og:title'] || previewHost.value || '预览图')
    }
  } catch {
    /* ignore */
  }
}

/** 中继转发者身份：[ID:..];[URL:..] 前缀，或 org.tea-room.bridge 的 actor 昵称 */
const relayIdentity = computed<RelayIdentity | null>(() => {
  const prefixRelay = message.value?.relay ?? null
  if (prefixRelay) return prefixRelay
  const bridge = effectiveContent.value['org.tea-room.bridge']
  if (!isRecord(bridge)) return null
  const actor = bridge['actor']
  if (!isRecord(actor)) return null
  const nick = readString(actor['nick'])
  return nick ? { name: nick, avatar: '' } : null
})
const showIdentity = computed(
  () => !isOwn.value && (props.showHeader || relayIdentity.value !== null),
)
const displayName = computed(() => relayIdentity.value?.name ?? senderName.value)

/** 该消息可双击头像快捷 @（非自己、非中继转发） */
const canQuickMention = computed(
  () => props.ev.sender !== matrix.me.value && relayIdentity.value === null,
)

/** 富文本容器：解析其中 data-mxc 图片为媒体 URL */
const richTextEl = ref<HTMLElement | null>(null)
watch(
  () => message.value?.safeHtml,
  async () => {
    await nextTick()
    const el = richTextEl.value
    if (!el) return
    for (const img of Array.from(el.querySelectorAll<HTMLImageElement>('img[data-mxc]'))) {
      const mxc = img.getAttribute('data-mxc')
      if (!mxc) continue
      try {
        const url = await matrix.resolveMediaDownload(mxc)
        if (img.isConnected && img.getAttribute('data-mxc') === mxc) {
          img.src = url
          img.removeAttribute('data-mxc')
        }
      } catch {
        if (img.isConnected) img.remove()
      }
    }
    // 代码块：语法高亮（自研轻量 tokenizer，按 language-xxx 类分语言）
    highlightCodeBlocks(el)
    // 代码块：右上角注入「复制」按钮（hover 显现）
    for (const pre of Array.from(el.querySelectorAll<HTMLElement>('pre'))) {
      if (pre.querySelector('.code-copy-btn')) continue
      pre.classList.add('has-copy-btn')
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'code-copy-btn'
      btn.textContent = '复制'
      btn.title = '复制代码'
      btn.addEventListener('click', () => {
        void navigator.clipboard.writeText(pre.textContent ?? '').then(() => {
          btn.textContent = '已复制 ✓'
          window.setTimeout(() => {
            if (btn.isConnected) btn.textContent = '复制'
          }, 1500)
        })
      })
      pre.appendChild(btn)
    }
  },
  { immediate: true },
)

const imageUrl = ref<string | null>(null)
const mediaUrl = ref<string | null>(null)
const mediaLoading = ref(false)

watch(
  () => message.value?.mxc,
  async (mxc) => {
    imageUrl.value = null
    mediaUrl.value = null
    const kind = message.value?.kind
    if (!mxc || !kind) return
    if (kind === 'image') {
      try {
        // GIF 与表情包（m.sticker）必须直接拉原图：缩略图会被服务器压成静态帧，动画丢失；
        // 表情包体积小，原图直取无流量负担（GIF / 动画 webp 面板内即可播放动效）
        const isGif =
          message.value?.mimetype === 'image/gif' || /\.gif$/i.test(message.value?.body ?? '')
        const isSticker = props.ev.type === 'm.sticker'
        imageUrl.value =
          isGif || isSticker
            ? await matrix.resolveMediaDownload(mxc)
            : await matrix.resolveImage(mxc, 720)
      } catch {
        imageUrl.value = null
      }
      return
    }
    if (kind === 'video' || kind === 'audio') {
      mediaLoading.value = true
      try {
        mediaUrl.value = await matrix.resolveMediaDownload(mxc)
      } catch {
        mediaUrl.value = null
      } finally {
        mediaLoading.value = false
      }
    }
  },
  { immediate: true },
)

/** 视频首帧海报（发送端自动截帧上传的 info.thumbnail_url，480px 缩略图） */
const posterUrl = ref<string | null>(null)

watch(
  () => {
    if (message.value?.kind !== 'video') return null
    const info = props.ev.content['info']
    return isRecord(info) ? readString(info['thumbnail_url']) : null
  },
  async (mxc) => {
    posterUrl.value = null
    if (!mxc) return
    try {
      posterUrl.value = await matrix.resolveImage(mxc, 480)
    } catch {
      posterUrl.value = null
    }
  },
  { immediate: true },
)

/** 文件消息下载 */
async function downloadFile(): Promise<void> {
  const mxc = message.value?.mxc
  if (!mxc) return
  try {
    const url = await matrix.resolveMediaDownload(mxc)
    const a = document.createElement('a')
    a.href = url
    a.download = message.value?.body || 'file'
    document.body.appendChild(a)
    a.click()
    a.remove()
  } catch {
    /* ignore */
  }
}

// ---------- 表情回应 ----------

const reactionEntries = computed(() => {
  if (isRedacted.value) return []
  const byKey = props.room.reactions.get(props.ev.event_id)
  if (!byKey) return []
  const me = matrix.me.value
  const list: { key: string; count: number; mine: boolean }[] = []
  for (const entry of byKey.values()) {
    if (entry.senders.length === 0) continue
    list.push({ key: entry.key, count: entry.senders.length, mine: entry.senders.includes(me) })
  }
  return list
})

function toggleReaction(key: string): void {
  void matrix.toggleReaction(props.room.roomId, props.ev, key)
}

/** 双击气泡 = 快捷回应 ❤️（已回应过则取消；清除双击选词，避免误选文本） */
function onBubbleDblClick(): void {
  if (props.selectionMode || pending.value || failed.value) return
  window.getSelection()?.removeAllRanges()
  toggleReaction('❤️')
}

// ---------- 回应详情（长按 / 右键 chip 查看谁回应过） ----------

const reactionDetailKey = ref<string | null>(null)
const reactionDetailEl = ref<HTMLElement | null>(null)
let chipPressTimer: number | null = null
let chipLongPressed = false

/** 详情弹层里的回应者（去重保序） */
const reactionDetailSenders = computed<string[]>(() => {
  const key = reactionDetailKey.value
  if (key === null) return []
  const entry = props.room.reactions.get(props.ev.event_id)?.get(key)
  return entry ? [...new Set(entry.senders)] : []
})

function closeReactionDetail(): void {
  reactionDetailKey.value = null
}

/** 短按 = 回应/取消；长按 550ms = 弹出详情（不触发回应） */
function onChipPointerDown(key: string): void {
  chipLongPressed = false
  if (chipPressTimer !== null) window.clearTimeout(chipPressTimer)
  chipPressTimer = window.setTimeout(() => {
    chipPressTimer = null
    chipLongPressed = true
    reactionDetailKey.value = key
  }, 550)
}

function onChipPointerUp(key: string): void {
  if (chipPressTimer !== null) {
    window.clearTimeout(chipPressTimer)
    chipPressTimer = null
    if (!chipLongPressed) toggleReaction(key)
  }
}

function onChipPointerCancel(): void {
  if (chipPressTimer !== null) {
    window.clearTimeout(chipPressTimer)
    chipPressTimer = null
  }
}

/** 桌面右键直接开详情 */
function onChipContextMenu(e: MouseEvent, key: string): void {
  e.preventDefault()
  reactionDetailKey.value = key
}

/** chip 悬停提示：回应者名单 + 操作说明（图片回应不显示原始 mxc） */
function chipTitle(key: string): string {
  const entry = props.room.reactions.get(props.ev.event_id)?.get(key)
  const names = entry
    ? [...new Set(entry.senders)]
        .map((s) => matrix.memberName(props.room, s))
        .join('、')
    : ''
  const label = isImageReactionKey(key)
    ? '图片回应'
    : isEmoteReactionKey(key)
      ? `自定义表情 ${key.slice(1, -1)}`
      : key
  return `${names || label} · 长按看详情`
}

/** 图片回应：key 为 mxc://（其他客户端的 QQ 式表情回应），不把 mxc 当文本显示 */
function isImageReactionKey(key: string): boolean {
  return key.startsWith('mxc://')
}

/** 自定义表情回应：key 为 :shortcode:（房间表情包 / 个人贴纸包的引用） */
function isEmoteReactionKey(key: string): boolean {
  return key.length > 2 && key.startsWith(':') && key.endsWith(':')
}

/** 需按图片渲染的回应 key（mxc 图片或 :shortcode: 自定义表情） */
function isImgLikeReactionKey(key: string): boolean {
  return isImageReactionKey(key) || isEmoteReactionKey(key)
}

/** :shortcode: → mxc：房间表情包（im.ponies.room_emotes）优先；时间线同名贴纸兜底
 *  （如 :snow-03: 命中雪发过的 body=snow-03 贴纸；:pack_snow-03: 取下划线后的短名再试一次） */
function emoteMxcOfKey(key: string): string | null {
  const code = key.slice(1, -1)
  const fromPack = matrix.roomEmoteMxcOf(props.room, code)
  if (fromPack) return fromPack
  const shortCode = code.includes('_') ? (code.split('_').pop() ?? code) : code
  const timeline = props.room.timeline
  for (let i = timeline.length - 1; i >= 0; i--) {
    const e = timeline[i]
    if (e.type !== 'm.sticker' && e.type !== 'm.room.message') continue
    const body = readString(e.content['body'])
    if (body !== code && body !== shortCode) continue
    const mxc = readString(e.content['url'])
    if (mxc) return mxc
  }
  return null
}

/** 图片/自定义表情回应缩略图（key → blob URL；媒体缓存去重，逐个失败不互相影响） */
const reactionImgUrls = ref(new Map<string, string>())

function resolveReactionImage(key: string): void {
  if (reactionImgUrls.value.has(key)) return
  const mxc = isImageReactionKey(key) ? key : isEmoteReactionKey(key) ? emoteMxcOfKey(key) : null
  if (!mxc) return
  void matrix
    .resolveImage(mxc, 64)
    .then((url) => {
      const next = new Map(reactionImgUrls.value)
      next.set(key, url)
      reactionImgUrls.value = next
    })
    .catch(() => {
      /* 缩略图拉不到时保持占位图标 */
    })
}

/** 点击弹层外部关闭 */
function onDocPointerDown(e: PointerEvent): void {
  if (reactionDetailKey.value === null) return
  if (reactionDetailEl.value?.contains(e.target as Node)) return
  reactionDetailKey.value = null
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocPointerDown)
  window.addEventListener('keydown', onDetailEscape)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointerDown)
  window.removeEventListener('keydown', onDetailEscape)
})

function onDetailEscape(e: KeyboardEvent): void {
  if (e.key === 'Escape') reactionDetailKey.value = null
}

/** 投票发起事件（m.poll.start，渲染 PollCard 投票卡） */
const isPollStart = computed(() => props.ev.type === 'm.poll.start')

/** 是否显示 hover 操作栏（本地回显与服务事件之外不显示；纯展示模式隐藏；投票卡也可操作） */
const actionable = computed(
  () => !pending.value && !failed.value && (!isSystemEvent(props.ev) || isPollStart.value) && !props.plain,
)
/** 可编辑：自己的文本类消息（未被撤回） */
const editable = computed(
  () =>
    isOwn.value &&
    !isRedacted.value &&
    message.value !== null &&
    (message.value.kind === 'text' || message.value.kind === 'emote' || message.value.kind === 'notice'),
)
/** 可转发：未被撤回的文本 / 媒体消息与贴纸（媒体复用原 mxc 不重传） */
const forwardable = computed(
  () =>
    !isRedacted.value &&
    !failed.value &&
    (props.ev.type === 'm.room.message' || props.ev.type === 'm.sticker'),
)

const reactPopOpen = ref(false)

/** 反应弹窗候选：最近使用（云端同步）在前 + 默认快捷去重补充 */
const reactChoices = computed(() => {
  const recent = matrix.recentReactions.value
  return [...recent, ...QUICK_REACTIONS.filter((k) => !recent.includes(k))].slice(0, 10)
})

// 消息上的图片回应 / 自定义表情回应 chips（快捷行只留纯 emoji，无需解析图片）
watch(
  reactionEntries,
  (entries) => {
    for (const entry of entries) resolveReactionImage(entry.key)
  },
  { immediate: true },
)

/** 反应扩展选择器：分类面板（更多表情） */
const reactExtended = ref(false)
const reactTab = ref(EMOJI_CATEGORIES[0].id)
const activeReactEmojis = computed(
  () => EMOJI_CATEGORIES.find((c) => c.id === reactTab.value)?.emojis ?? [],
)

function closeReactPop(): void {
  reactPopOpen.value = false
  reactExtended.value = false
}

function onReactPopGlobalClick(e: MouseEvent): void {
  const t = e.target as HTMLElement
  if (t.closest('[data-react-pop]')) return
  closeReactPop()
}

watch(reactPopOpen, (open) => {
  if (open) window.addEventListener('click', onReactPopGlobalClick)
  else window.removeEventListener('click', onReactPopGlobalClick)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', onReactPopGlobalClick)
})

// ---------- 收藏（im.somoe.bookmarks 云同步） ----------

const isBookmarked = computed(() =>
  matrix.bookmarks.value.some((b) => b.eventId === props.ev.event_id),
)
const bookmarkBusy = ref(false)

async function onBookmark(): Promise<void> {
  if (bookmarkBusy.value) return
  bookmarkBusy.value = true
  try {
    if (isBookmarked.value) await matrix.removeBookmark(props.ev.event_id)
    else await matrix.addBookmark(props.room, props.ev)
  } finally {
    bookmarkBusy.value = false
  }
}

// ---------- 稍后提醒我（本地提醒，到点桌面通知 + 应用内横幅） ----------

const { getReminder, addReminder, removeReminder } = useReminders()

/** 本条消息已设的提醒（null = 未设） */
const myReminder = computed(() => getReminder(props.room.roomId, props.ev.event_id))

/** 提醒弹层开合 */
const remindPopOpen = ref(false)

/** 预设档位（相对延时 ms；「明天 9 点」动态算） */
const remindPresets: { label: string; delayMs: number }[] = [
  { label: '30 分钟后', delayMs: 30 * 60 * 1000 },
  { label: '1 小时后', delayMs: 60 * 60 * 1000 },
  { label: '3 小时后', delayMs: 3 * 60 * 60 * 1000 },
]

function remindAt(delayMs: number): void {
  addReminder({
    roomId: props.room.roomId,
    eventId: props.ev.event_id,
    roomName: matrix.roomDisplayName(props.room),
    text: remindSummary(),
    ts: Date.now() + delayMs,
  })
  remindPopOpen.value = false
}

/** 明天上午 9 点（字面意义的「明天」，最早今夜 0 点后设也至少等到明早） */
function remindTomorrowNine(): void {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  addReminder({
    roomId: props.room.roomId,
    eventId: props.ev.event_id,
    roomName: matrix.roomDisplayName(props.room),
    text: remindSummary(),
    ts: d.getTime(),
  })
  remindPopOpen.value = false
}

/** 提醒摘要：正文剥 Markdown 标记、截 60 字（无正文用事件类型兜底） */
function remindSummary(): string {
  const body = stripReplyFallback(readString(props.ev.content['body']) ?? '').trim()
  const plain = body
    .replace(/```[\s\S]*?```/g, '[代码]')
    .replace(/[*_~|>#\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (plain || '[这条消息]').slice(0, 60)
}

function cancelMyReminder(): void {
  removeReminder(props.room.roomId, props.ev.event_id)
  remindPopOpen.value = false
}

function toggleRemindPop(): void {
  remindPopOpen.value = !remindPopOpen.value
}

/** 右键菜单入口：唤出 hover 操作栏并打开提醒弹层（弹层锚在操作栏里） */
function remindFromCtxMenu(): void {
  hoverActions.value = true
  remindPopOpen.value = true
}

function closeRemindPop(): void {
  remindPopOpen.value = false
}

watch(remindPopOpen, (open) => {
  if (open) window.addEventListener('click', closeRemindPop)
  else window.removeEventListener('click', closeRemindPop)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', closeRemindPop)
})

/** 读过这条消息的成员（回执时间 ≥ 消息时间；排除发送者本人）——每条消息下方头像堆叠展示 */
const readers = computed(() => {
  if (pending.value || failed.value) return []
  const out: { userId: string; name: string }[] = []
  for (const [userId, r] of props.room.readReceipts) {
    if (userId === props.ev.sender) continue
    if (r.ts >= props.ev.origin_server_ts) {
      out.push({ userId, name: matrix.memberName(props.room, userId) })
    }
  }
  return out
})

/** tooltip 文案：已读：昵称1、昵称2 */
const readerNames = computed(() => readers.value.map((r) => r.name).join('、'))

/** 已读名单弹层（读过的人超过 5 个时点 +N 查看完整列表） */
const readPopOpen = ref(false)

function toggleReadPop(): void {
  readPopOpen.value = !readPopOpen.value
}

function closeReadPop(): void {
  readPopOpen.value = false
}

watch(readPopOpen, (open) => {
  if (open) window.addEventListener('click', closeReadPop)
  else window.removeEventListener('click', closeReadPop)
})

/** 重试发送失败的消息（换新 transaction_id 重发；成功后回填 event_id） */
const retrying = ref(false)

async function retry(): Promise<void> {
  if (retrying.value) return
  retrying.value = true
  try {
    await matrix.retrySend(props.room.roomId, props.ev.event_id)
  } finally {
    retrying.value = false
  }
}

// ---------- 编辑历史（m.replace relations） ----------

/** 编辑历史行：时间 + 该版本内容（最后一行为当前版本） */
interface EditHistoryRow {
  ts: number
  body: string
  current: boolean
}

const editHistoryOpen = ref(false)
const editHistoryLoading = ref(false)
const editHistoryRows = ref<EditHistoryRow[]>([])

/** 打开/关闭编辑历史：拉取 /relations m.replace 全部历史版本 + 原始版本 */
async function toggleEditHistory(): Promise<void> {
  if (editHistoryOpen.value) {
    editHistoryOpen.value = false
    return
  }
  if (editHistoryLoading.value) return
  editHistoryOpen.value = true
  editHistoryLoading.value = true
  try {
    const rows: EditHistoryRow[] = []
    // 原始版本：原事件 content 保留编辑前的 body
    const originalBody = readString(props.ev.content['body'])
    if (originalBody && !originalBody.startsWith('* ')) {
      rows.push({ ts: props.ev.origin_server_ts, body: originalBody, current: false })
    }
    const edits = await matrix.getEditHistory(props.room.roomId, props.ev.event_id)
    for (const e of edits) {
      const nc = e.content['m.new_content']
      const body = isRecord(nc) ? readString(nc['body']) : null
      const fallback = readString(e.content['body']) ?? ''
      rows.push({
        ts: e.origin_server_ts,
        body: body ?? fallback.replace(/^\* /, ''),
        current: false,
      })
    }
    rows.sort((a, b) => a.ts - b.ts)
    if (rows.length > 0) rows[rows.length - 1]!.current = true
    editHistoryRows.value = rows
  } catch {
    editHistoryRows.value = []
  } finally {
    editHistoryLoading.value = false
  }
}

function closeEditHistory(): void {
  editHistoryOpen.value = false
}

watch(editHistoryOpen, (open) => {
  if (open) window.addEventListener('click', closeEditHistory)
  else window.removeEventListener('click', closeEditHistory)
})

onBeforeUnmount(() => {
  window.removeEventListener('click', closeEditHistory)
})

/** 气泡外观：自己的一律贴纸渐变，别人的是纸片卡片；own-bubble 类供 pill/剧透等内部元素配色作用域 */
const bubbleClass = computed(() =>
  isOwn.value
    ? 'own-bubble text-white shadow-sticker'
    : 'border border-line/60 bg-paper-card text-ink shadow-tape',
)

/**
 * 提及我（或 @room）：别人的消息整条气泡淡黄高亮 + 左侧胶带条——密集聊天里扫一眼就能定位谁 @ 了我。
 * 判定四路：formatted_body 消毒后含 mention-me pill / 纯文本 body 含完整 userId /
 * m.mentions.user_ids 含我 / m.mentions.room @room 整房提醒。
 */
const mentionsMe = computed(() => {
  if (isOwn.value) return false
  if (props.ev.type !== 'm.room.message') return false
  const content = effectiveContent.value
  if (mentionsRoom(content)) return true
  const me = matrix.me.value
  if (!me) return false
  const mentions = content['m.mentions']
  if (isRecord(mentions)) {
    const users = mentions['user_ids']
    if (Array.isArray(users) && users.includes(me)) return true
  }
  const msg = message.value
  if (!msg) return false
  if (msg.safeHtml !== null && msg.safeHtml.includes('mention-me')) return true
  return msg.body.includes(me)
})

// ---------- 超长文本折叠 ----------

const FOLD_MAX_CHARS = 1200
const FOLD_MAX_LINES = 16

/** 正文超 1200 字符或超 16 行：默认折叠（渐隐遮罩 + 「展开全文」），防刷屏撑爆视口 */
const textFoldable = computed(() => {
  const msg = message.value
  if (!msg) return false
  if (msg.kind !== 'text' && msg.kind !== 'emote' && msg.kind !== 'notice') return false
  return msg.body.length > FOLD_MAX_CHARS || msg.body.split('\n').length > FOLD_MAX_LINES
})

const textExpanded = ref(false)

/** 折叠态容器类：限高 + 渐隐到气泡底色 */
const foldClass = computed(() => (textFoldable.value && !textExpanded.value ? 'max-h-60 overflow-hidden' : ''))

/** 折叠态底部渐隐遮罩类（自己的气泡渐变到 own-bubble 渐变近似色，别人的渐变到纸卡色） */
const foldFadeClass = computed(() =>
  isOwn.value ? 'from-(--own-bubble-fade) to-transparent' : 'from-paper-card to-transparent',
)

watch(
  () => props.ev.event_id,
  () => {
    textExpanded.value = false
    pendingLink.value = null
    hoverActions.value = false
    ctxMenu.value = null
    readPopOpen.value = false
    clearHoverHideTimer()
  },
)

onBeforeUnmount(() => {
  clearHoverHideTimer()
})

function onReply(): void {
  emit('reply', props.ev)
}

// ---------- 话题串 ----------

/** 此消息作为话题串根的聚合信息（有串内回复才有） */
const threadInfo = computed(() => props.room.threads.get(props.ev.event_id) ?? null)
/** 此消息所属话题串的根 id（自己作为串内回复时） */
const inThreadRootId = computed(() => threadRootIdOf(props.ev))

function onThread(): void {
  emit('thread', inThreadRootId.value ?? props.ev.event_id)
}

// ---------- 置顶 ----------

const pinnable = computed(() => matrix.canPinMessages(props.room))
const isPinned = computed(() => props.room.pinnedEventIds.includes(props.ev.event_id))
const pinBusy = ref(false)

async function onPin(): Promise<void> {
  if (pinBusy.value) return
  pinBusy.value = true
  try {
    await matrix.togglePinMessage(props.room, props.ev.event_id)
  } catch {
    /* 乐观更新失败已回滚，按钮状态随之恢复 */
  } finally {
    pinBusy.value = false
  }
}

// ---------- 举报 ----------

const reportArmed = ref(false)
const reported = ref(false)
let reportTimer: ReturnType<typeof setTimeout> | null = null

async function onReport(): Promise<void> {
  if (reported.value) return
  if (reportArmed.value) {
    if (reportTimer) clearTimeout(reportTimer)
    reportArmed.value = false
    try {
      await matrix.reportMessage(props.room.roomId, props.ev, '不合适的内容')
      reported.value = true
      window.setTimeout(() => (reported.value = false), 2000)
    } catch {
      /* 举报失败：保持初始态，可重试 */
    }
  } else {
    reportArmed.value = true
    reportTimer = setTimeout(() => (reportArmed.value = false), 3000)
  }
}

onBeforeUnmount(() => {
  if (reportTimer) clearTimeout(reportTimer)
  if (redactTimer) clearTimeout(redactTimer)
  window.removeEventListener('click', closeReadPop)
})

function onEdit(): void {
  emit('edit', props.ev)
}

/** 可撤回：本人的消息，或管理员（PL ≥ power_levels.redact） */
const redactable = computed(() => matrix.canRedact(props.room, props.ev.sender))

/** 撤回操作者不是原作者时，显示「已被 xx 撤回」 */
const redactedByName = computed(() => {
  const by = props.room.redactedBy.get(props.ev.event_id)
  if (!by || by === props.ev.sender) return ''
  return matrix.memberName(props.room, by)
})

/** 撤回他人消息：二次确认防误触（3 秒内再点一次生效） */
const redactArmed = ref(false)
let redactTimer: ReturnType<typeof setTimeout> | null = null

async function onRedact(): Promise<void> {
  if (isOwn.value) {
    await matrix.redactEvent(props.room.roomId, props.ev)
    return
  }
  if (redactArmed.value) {
    if (redactTimer) clearTimeout(redactTimer)
    redactArmed.value = false
    await matrix.redactEvent(props.room.roomId, props.ev)
  } else {
    redactArmed.value = true
    redactTimer = setTimeout(() => (redactArmed.value = false), 3000)
  }
}

// ---------- 复制：文本 / 图片位图 / 文件本体 ----------

const copied = ref(false)
/** 复制结果提示（hover title 里反馈回退情况） */
const copiedLabel = ref('已复制')

function flashCopied(label: string): void {
  copiedLabel.value = label
  copied.value = true
  window.setTimeout(() => (copied.value = false), 1500)
}

/** 复制按钮文案 */
const copyTitle = computed(() => {
  if (copied.value) return copiedLabel.value
  if (stickerSrc.value && message.value?.kind !== 'image') return '复制贴纸（位图，可直接粘贴）'
  const kind = message.value?.kind
  if (kind === 'image') return '复制图片（位图，可直接粘贴）'
  if (kind === 'video' || kind === 'audio' || kind === 'file') return '复制文件'
  return '复制文本'
})

/** 按 mxc 取已下载的媒体 blob（blob URL 再 fetch 回 blob，本地操作） */
async function mediaBlobByMxc(mxc: string): Promise<Blob | null> {
  try {
    const url = await matrix.resolveMediaDownload(mxc)
    return await (await fetch(url)).blob()
  } catch {
    return null
  }
}

/** 复制消息：文本类复制正文；图片复制 PNG 位图；视频/音频/文件复制文件本体（不支持时回退文件名） */
async function copyMessage(): Promise<void> {
  const msg = message.value
  if (!msg) return
  // 静态标记贴纸（[sticker:id]，无媒体）：复制贴纸图片本体而非 [sticker:id] 文本
  if (stickerSrc.value && msg.kind !== 'image') {
    if (await copyUrlAsPng(stickerSrc.value)) flashCopied('已复制贴纸，可直接粘贴')
    return
  }
  if (msg.kind === 'image') {
    if (!msg.mxc) return
    // ClipboardItem 传 Promise 在点击手势内先占位：慢速原图下载不耗尽用户激活，照样能写入
    if (await copyBlobPromiseAsPng(mediaBlobByMxc(msg.mxc))) flashCopied('已复制图片，可直接粘贴')
    return
  }
  if (msg.kind === 'video' || msg.kind === 'audio' || msg.kind === 'file') {
    const blob = await mediaBlobByMxc(msg.mxc ?? '')
    if (!blob) return
    const result = await copyBlobAsFile(blob, msg.body || 'file')
    if (result === 'file') flashCopied('已复制文件本体')
    else if (result === 'text') flashCopied('已复制文件名（浏览器不支持复制文件本体）')
    return
  }
  if (!msg.body) return
  try {
    await navigator.clipboard.writeText(msg.body)
    flashCopied('已复制')
  } catch {
    /* 剪贴板不可用（非安全上下文等）：静默 */
  }
}

// ---------- 朗读（浏览器 SpeechSynthesis，本地合成不出网） ----------

const ttsSupported = typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined'
const ttsSpeaking = ref(false)

/** 可朗读的正文：剥掉 Markdown 标记（``` 反引号 / 加粗斜体符号），其余原样 */
const speakableText = computed(() => {
  const msg = message.value
  if (!msg || !msg.body) return ''
  if (msg.kind !== 'text' && msg.kind !== 'notice' && msg.kind !== 'emote') return ''
  return msg.body.replace(/```/g, '').replace(/[*_~]{1,2}/g, '').trim()
})

/** 朗读 / 停止朗读本条消息 */
function toggleSpeak(): void {
  if (!ttsSupported) return
  if (ttsSpeaking.value) {
    speechSynthesis.cancel()
    ttsSpeaking.value = false
    return
  }
  const text = speakableText.value
  if (!text) return
  const utter = new SpeechSynthesisUtterance(text)
  // 含中文按 zh-CN 朗读，否则英文音
  utter.lang = /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US'
  utter.onend = () => {
    ttsSpeaking.value = false
  }
  utter.onerror = () => {
    ttsSpeaking.value = false
  }
  speechSynthesis.cancel()
  speechSynthesis.speak(utter)
  ttsSpeaking.value = true
}

onBeforeUnmount(() => {
  if (ttsSpeaking.value) speechSynthesis.cancel()
})
</script>

<template>
  <!-- 系统事件：居中一行小字 -->
  <p
    v-if="systemText"
    class="msg-in my-1.5 text-center font-hand text-xs text-ink-soft/80"
  >
    {{ systemText }}
  </p>

  <!-- 消息行 -->
  <div
    v-else
    class="msg-in relative w-full"
    :class="[
      props.enterAnimate ? 'msg-enter-anim' : '',
      isOwn ? 'flex flex-row-reverse gap-2.5' : 'flex flex-row gap-2.5',
      selectionMode ? 'cursor-pointer' : '',
      swipeHorizontal ? '' : 'transition-transform duration-200',
    ]"
    :style="swipeX !== 0 ? { transform: `translateX(${swipeX}px)` } : undefined"
    @click.capture="onCaptureClick"
    @touchstart.passive="onBubbleTouchStart"
    @touchmove.passive="onBubbleTouchMove"
    @touchend.passive="onBubbleTouchEnd"
    @touchcancel.passive="onBubbleTouchEnd"
    @contextmenu="onBubbleContextMenu"
  >
    <!-- 左滑回复指示（滑出时右缘浮现） -->
    <span
      v-if="swipeHorizontal || swipeX !== 0"
      class="pointer-events-none absolute right-0 top-1/2 -translate-y-1/2 text-accent"
      :style="{ opacity: Math.min(1, -swipeX / 36) }"
      aria-hidden="true"
    >
      <Reply class="size-5" />
    </span>
    <!-- 多选模式：选中勾选框 -->
    <span
      v-if="selectionMode"
      class="grid size-5 shrink-0 place-items-center self-center rounded-full border transition-colors"
      :class="
        selected
          ? 'border-accent bg-accent text-white'
          : 'border-line/80 bg-paper-card text-transparent'
      "
    >
      <Check class="size-3.5" />
    </span>

    <!-- 头像 / 占位（单击 = 用户名片；双击 = 快捷 @） -->
    <UserAvatar
      v-if="showIdentity"
      :name="displayName"
      :seed="relayIdentity ? displayName : ev.sender"
      :mxc="relayIdentity?.avatar ? undefined : senderMxc"
      :url="relayIdentity?.avatar"
      :size="34"
      class="cursor-pointer self-start"
      :title="canQuickMention ? '双击 @TA' : undefined"
      @click.stop="onAvatarClick"
      @dblclick.stop="onAvatarDblClick"
    />
    <span v-else class="w-[34px] shrink-0" aria-hidden="true"></span>

    <div
      class="flex min-w-0 max-w-[78%] flex-col rounded-2xl transition-shadow"
      :class="[
        isOwn ? 'items-end' : 'items-start',
        selectionMode && selected ? 'ring-2 ring-accent/70' : '',
      ]"
      @mouseenter="onMsgColumnEnter"
      @mouseleave="onMsgColumnLeave"
    >
      <!-- 发送者昵称（中继消息显示转发者昵称；单击 = 用户名片） -->
      <p
        v-if="showIdentity"
        class="mb-0.5 cursor-pointer px-1 font-hand text-xs text-ink-soft hover:text-ink"
        title="查看名片"
        @click.stop="onAvatarClick"
      >
        {{ displayName }}
      </p>

      <!-- 被撤回的占位 -->
      <div
        v-if="isRedacted"
        class="rounded-2xl border border-dashed border-line px-3.5 py-2 text-xs italic text-ink-soft/70"
      >
        {{ redactedByName ? `已被 ${redactedByName} 撤回` : '消息已撤回' }}<template
          v-if="redactReason"
          >：{{ redactReason }}</template
        >
      </div>

      <!-- 气泡（min-w-0 + max-w-full：气泡容器是列向 flex 的伸缩项，items-start/items-end 下宽度按内容收缩；
           不约束时代码块等不可断行内容会以最长行为宽撑爆 78% 气泡与消息列） -->
      <div v-else class="relative min-w-0 max-w-full" @dblclick="onBubbleDblClick">
        <!-- hover 操作栏（多选模式隐藏；触屏长按 500ms 也可唤出） -->
        <!-- 隐藏时必须 pointer-events-none：栏浮在气泡上方 16~48px，若保留指针事件，
             下方消息的隐形栏会截住上一条消息气泡下半部的悬停，误触弹出别人的菜单 -->
        <div
          v-if="actionable && !selectionMode"
          data-actions-bar
          class="absolute -top-1 z-10 flex items-center gap-0.5 rounded-full border border-line/60 bg-paper-card/95 px-1 py-0.5 opacity-0 shadow-tape backdrop-blur transition-opacity focus-within:opacity-100 focus-within:pointer-events-auto"
          :class="[
            // 二选一：v4 里 .pointer-events-none 排在 .pointer-events-auto 之后，
            // 两个类并存时 none 必胜，栏会变得不可悬停
            hoverActions || touchActionsOpen ? 'opacity-100 pointer-events-auto' : 'pointer-events-none',
            isOwn ? 'left-0 -translate-y-full flex-row-reverse' : 'right-0 -translate-y-full',
          ]"
        >
          <!-- 快捷回应 -->
          <div class="relative">
            <button
              type="button"
              data-react-pop
              class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
              aria-label="添加表情回应"
              title="表情回应"
              @click="reactPopOpen = !reactPopOpen"
            >
              <FaceSlightlySmilingPlus class="size-4" />
            </button>
            <div
              v-if="reactPopOpen"
              data-react-pop
              class="absolute bottom-full left-1/2 z-20 mb-1.5 -translate-x-1/2 rounded-2xl border border-line/60 bg-paper-card p-1.5 shadow-card"
            >
              <!-- 快捷行：最近使用 + 默认快捷 -->
              <div class="flex gap-0.5">
                <button
                  v-for="key in reactChoices"
                  :key="key"
                  type="button"
                  class="grid size-7 place-items-center rounded-full text-base transition-transform hover:scale-125"
                  @click="toggleReaction(key); closeReactPop()"
                >
                  {{ key }}
                </button>
                <button
                  type="button"
                  class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
                  :aria-label="reactExtended ? '收起更多表情' : '更多表情'"
                  :title="reactExtended ? '收起' : '更多表情'"
                  @click="reactExtended = !reactExtended"
                >
                  <MoreHorizontal class="size-4" />
                </button>
              </div>
              <!-- 扩展面板：分类标签 + emoji 网格 -->
              <div v-if="reactExtended" class="mt-1 w-64 border-t border-line/50 pt-1">
                <div class="flex gap-0.5 overflow-x-auto pb-0.5">
                  <button
                    v-for="cat in EMOJI_CATEGORIES"
                    :key="cat.id"
                    type="button"
                    class="shrink-0 rounded-full px-2 py-0.5 font-hand text-[10px] transition-colors"
                    :class="
                      reactTab === cat.id
                        ? 'bg-accent/15 text-accent'
                        : 'text-ink-soft hover:bg-paper-dark'
                    "
                    @click="reactTab = cat.id"
                  >
                    {{ cat.label }}
                  </button>
                </div>
                <div class="mt-1 grid max-h-44 grid-cols-8 gap-0.5 overflow-y-auto pr-0.5">
                  <button
                    v-for="emoji in activeReactEmojis"
                    :key="emoji"
                    type="button"
                    class="grid size-7 place-items-center rounded-lg text-base transition-transform hover:scale-125 hover:bg-paper-dark"
                    @click="toggleReaction(emoji); closeReactPop()"
                  >
                    {{ emoji }}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            aria-label="回复"
            title="回复"
            @click="onReply()"
          >
            <Reply class="size-3.5" />
          </button>
          <button
            v-if="forwardable"
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            aria-label="转发"
            title="转发到其它房间"
            @click="emit('forward', props.ev)"
          >
            <Forward class="size-3.5" />
          </button>
          <button
            v-if="message"
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            :aria-label="copyTitle"
            :title="copyTitle"
            @click="copyMessage()"
          >
            <Check v-if="copied" class="size-3.5 text-accent" />
            <Copy v-else class="size-3.5" />
          </button>
          <!-- 朗读（浏览器语音合成） -->
          <button
            v-if="ttsSupported && speakableText"
            type="button"
            class="grid size-7 place-items-center rounded-full transition-colors hover:bg-paper-dark hover:text-accent"
            :class="ttsSpeaking ? 'text-accent' : 'text-ink-soft'"
            :aria-label="ttsSpeaking ? '停止朗读' : '朗读这条消息'"
            :title="ttsSpeaking ? '停止朗读' : '朗读这条消息'"
            @click="toggleSpeak()"
          >
            <Square v-if="ttsSpeaking" class="size-3.5" />
            <Speech v-else class="size-3.5" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            :aria-label="threadInfo || inThreadRootId ? '查看话题串' : '发起话题串'"
            :title="threadInfo || inThreadRootId ? '查看话题串' : '发起话题串'"
            @click="onThread()"
          >
            <MessagesSquare class="size-3.5" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            aria-label="多选"
            title="多选消息"
            @click="emit('toggle-select', props.ev)"
          >
            <ListChecks class="size-3.5" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            aria-label="查看源码"
            title="查看消息源码"
            @click="showSource = true"
          >
            <Braces class="size-3.5" />
          </button>
          <button
            v-if="pinnable"
            type="button"
            class="grid size-7 place-items-center rounded-full transition-colors"
            :class="isPinned ? 'text-washi-yellow' : 'text-ink-soft hover:bg-paper-dark hover:text-accent'"
            :aria-label="isPinned ? '取消置顶' : '置顶'"
            :title="isPinned ? '取消置顶' : '置顶到房间顶部'"
            @click="onPin()"
          >
            <PinOff v-if="isPinned" class="size-3.5" />
            <Pin v-else class="size-3.5" />
          </button>
          <button
            type="button"
            class="grid size-7 place-items-center rounded-full transition-colors"
            :class="
              isBookmarked
                ? 'text-washi-yellow'
                : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
            "
            :aria-label="isBookmarked ? '取消收藏' : '收藏'"
            :title="isBookmarked ? '取消收藏' : '收藏到收藏夹'"
            :disabled="bookmarkBusy"
            @click="onBookmark()"
          >
            <Bookmark class="size-3.5" :class="isBookmarked ? 'fill-current' : ''" />
          </button>
          <!-- 稍后提醒我：铃铛 + 预设档弹层 -->
          <div class="relative">
            <button
              type="button"
              class="grid size-7 place-items-center rounded-full transition-colors"
              :class="
                myReminder
                  ? 'text-washi-yellow'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
              "
              :aria-label="myReminder ? '修改或取消提醒' : '稍后提醒我'"
              :title="myReminder ? `已设提醒：${formatClock(myReminder.ts)}` : '稍后提醒我'"
              @click.stop="toggleRemindPop()"
            >
              <BellRing class="size-3.5" :class="myReminder ? 'fill-current' : ''" />
            </button>
            <div
              v-if="remindPopOpen"
              class="absolute bottom-full left-1/2 z-20 mb-1.5 w-40 -translate-x-1/2 rounded-2xl border border-line/60 bg-paper-card p-1.5 shadow-card"
            >
              <p class="px-1.5 pb-1 font-hand text-[10px] text-ink-soft">到点提醒我看这条</p>
              <button
                v-for="p in remindPresets"
                :key="p.label"
                type="button"
                class="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
                @click.stop="remindAt(p.delayMs)"
              >
                <BellRing class="size-3 text-ink-soft" />
                {{ p.label }}
              </button>
              <button
                type="button"
                class="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
                @click.stop="remindTomorrowNine()"
              >
                <BellRing class="size-3 text-ink-soft" />
                明天 9 点
              </button>
              <button
                v-if="myReminder"
                type="button"
                class="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left text-xs text-red-400 transition-colors hover:bg-red-400/10"
                @click.stop="cancelMyReminder()"
              >
                <Square class="size-3" />
                取消提醒
              </button>
            </div>
          </div>
          <button
            v-if="editable"
            type="button"
            class="grid size-7 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
            aria-label="编辑"
            title="编辑"
            @click="onEdit()"
          >
            <Pencil class="size-3.5" />
          </button>
          <button
            v-if="redactable"
            type="button"
            class="grid size-7 place-items-center rounded-full transition-colors"
            :class="
              redactArmed
                ? 'bg-red-400/15 text-red-400'
                : 'text-ink-soft hover:bg-paper-dark hover:text-red-400'
            "
            :aria-label="redactArmed ? '确认撤回' : '撤回'"
            :title="redactArmed ? '再点一次确认撤回' : isOwn ? '撤回' : '撤回该消息（管理员）'"
            @click="onRedact()"
          >
            <Trash class="size-3.5" />
          </button>
          <button
            v-else
            type="button"
            class="grid size-7 place-items-center rounded-full transition-colors"
            :class="
              reportArmed
                ? 'bg-red-400/20 text-red-400'
                : 'text-ink-soft hover:bg-paper-dark hover:text-red-400'
            "
            :aria-label="reportArmed ? '再次点击确认举报' : '举报'"
            :title="reportArmed ? '再次点击确认举报' : '举报'"
            @click="onReport()"
          >
            <Check v-if="reported" class="size-3.5 text-accent" />
            <Flag v-else class="size-3.5" />
          </button>
        </div>

        <div
          class="rounded-2xl px-3.5 py-2"
          :class="isPollStart ? '' : [bubbleClass, mentionsMe ? 'mention-row' : '']"
        >
          <!-- 投票卡（m.poll.start） -->
          <PollCard v-if="isPollStart" :room="room" :ev="ev" />

          <!-- 回复引用（点击跳到原消息） -->
          <div
            v-else-if="replyQuote"
            class="mb-1.5 cursor-pointer rounded-lg border-l-2 px-2 py-1 text-xs transition-opacity hover:opacity-80"
            :class="isOwn ? 'border-white/70 bg-white/15' : 'border-accent/60 bg-paper-dark/60'"
            title="跳到原消息"
            @click="matrix.jumpToEvent(props.room.roomId, replyTargetId!)"
          >
            <p class="flex items-center gap-1.5 font-hand" :class="isOwn ? 'text-white/90' : 'text-accent'">
              {{ replyQuote.sender }}
              <span
                v-if="replyQuote.partial"
                class="rounded-full bg-washi-yellow/60 px-1.5 py-px text-[10px] leading-tight text-ink"
              >
                划选片段
              </span>
            </p>
            <p
              class="line-clamp-2 break-words opacity-75"
              :class="replyQuote.partial ? 'rounded-md bg-washi-yellow/25 px-1 py-0.5' : ''"
            >
              {{ replyQuote.text }}
            </p>
          </div>

          <!-- 富文本（formatted_body 消毒后；字号跟随 --msg-font-size 设置；超长折叠；
               LX 分享两种渲染模式：原版富文本（默认）优先渲染富文本，卡片模式四类解析命中时卡片优先、
               此处让路；无 formatted_body 时两模式都落卡片兜底） -->
          <div v-if="message && message.safeHtml && !(lxCardMode && lxCardHit)" class="relative min-w-0">
            <div
              ref="richTextEl"
              class="rich-text break-anywhere text-sm leading-relaxed"
              :class="foldClass"
              style="font-size: var(--msg-font-size, 0.875rem)"
              v-html="message.safeHtml"
              @click="onRichTextClick"
            ></div>
            <template v-if="textFoldable">
              <div
                v-if="!textExpanded"
                class="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t"
                :class="foldFadeClass"
                aria-hidden="true"
              ></div>
              <button
                type="button"
                class="relative z-10 mt-1 font-hand text-xs underline underline-offset-2 transition-opacity hover:opacity-80"
                :class="isOwn ? 'text-white/90' : 'text-accent'"
                @click="textExpanded = !textExpanded"
              >
                {{ textExpanded ? '收起' : '展开全文' }}
              </button>
            </template>
          </div>

          <!-- 动态表情：[lottie:名称] / [dl:名称] 标记消息 → Lottie 动画渲染（统一管线） -->
          <div v-else-if="lottieName" class="py-0.5">
            <LottieFace :name="lottieName" :size="96" />
          </div>

          <!-- 静态贴纸：[sticker:id] 标记消息 → 图片渲染（带媒体时可点开大图；大图分类按近图片尺寸展示） -->
          <div v-else-if="stickerSrc" class="py-0.5">
            <button
              v-if="stickerMxc"
              type="button"
              class="block cursor-zoom-in"
              aria-label="查看大图"
              @click="emit('view', ev)"
            >
              <img
                :src="stickerSrc"
                alt="贴纸"
                :class="stickerId && isBigSticker(stickerId) ? 'max-h-64 max-w-64' : 'max-h-32 max-w-32'"
                class="rounded-xl object-contain"
                loading="lazy"
                draggable="false"
              />
            </button>
            <img
              v-else
              :src="stickerSrc"
              alt="贴纸"
              :class="stickerId && isBigSticker(stickerId) ? 'max-h-64 max-w-64' : 'max-h-32 max-w-32'"
              class="rounded-xl object-contain"
              loading="lazy"
              draggable="false"
            />
          </div>

          <!-- LX 音乐分享：卡片模式或无 formatted_body 时 → 音乐播放卡片 -->
          <div v-else-if="lxMusic" class="py-0.5">
            <LxMusicCard :share="lxMusic" :own="isOwn" />
          </div>

          <!-- LX 文章分享：卡片模式或无 formatted_body 时 → 文章卡片 -->
          <div v-else-if="lxArticle" class="py-0.5">
            <LxArticleCard :share="lxArticle" :own="isOwn" />
          </div>

          <!-- LX 动态分享：卡片模式或无 formatted_body 时 → 动态卡片 -->
          <div v-else-if="lxDynamic" class="py-0.5">
            <LxDynamicCard :share="lxDynamic" :own="isOwn" />
          </div>

          <!-- LX 友链分享：卡片模式或无 formatted_body 时 → 友链卡片 -->
          <div v-else-if="lxFriend" class="py-0.5">
            <LxFriendCard :share="lxFriend" :own="isOwn" />
          </div>

          <!-- 纯文本类（超长折叠） -->
          <div
            v-else-if="message && (message.kind === 'text' || message.kind === 'emote' || message.kind === 'notice')"
            class="relative min-w-0"
          >
            <p
              class="whitespace-pre-wrap break-anywhere text-sm leading-relaxed"
              :class="[foldClass, message.kind === 'text' ? '' : 'italic']"
              style="font-size: var(--msg-font-size, 0.875rem)"
            >
              <template v-if="message.kind === 'emote'">* {{ displayName }} </template>
              <template
                v-for="(seg, i) in message.segments"
                :key="i"
              >
                <a
                  v-if="seg.type === 'link'"
                  :href="seg.value"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="underline underline-offset-2"
                  :class="isOwn ? 'text-white' : 'text-accent'"
                  @click="onSegmentLinkClick($event, seg.value)"
                >{{ seg.value }}</a>
                <template v-else>{{ seg.value }}</template>
              </template>
            </p>
            <template v-if="textFoldable">
              <div
                v-if="!textExpanded"
                class="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t"
                :class="foldFadeClass"
                aria-hidden="true"
              ></div>
              <button
                type="button"
                class="relative z-10 mt-1 font-hand text-xs underline underline-offset-2 transition-opacity hover:opacity-80"
                :class="isOwn ? 'text-white/90' : 'text-accent'"
                @click="textExpanded = !textExpanded"
              >
                {{ textExpanded ? '收起' : '展开全文' }}
              </button>
            </template>
          </div>

          <!-- 自定义贴纸（我的贴纸直传 / 其他客户端 m.sticker）：与静态贴纸同款展示 -->
          <button
            v-else-if="message && message.kind === 'image' && ev.type === 'm.sticker' && imageUrl"
            type="button"
            class="block cursor-zoom-in"
            aria-label="查看大图"
            @click="emit('view', ev)"
          >
            <img
              :src="imageUrl"
              :alt="message.body"
              class="max-h-64 max-w-64 rounded-xl object-contain"
              loading="lazy"
            />
          </button>

          <!-- 图片（m.sticker 走上方贴纸分支，此处仅普通图片消息） -->
          <button
            v-else-if="message && message.kind === 'image' && imageUrl"
            type="button"
            class="block cursor-zoom-in"
            aria-label="查看大图"
            @click="emit('view', ev)"
          >
            <img
              :src="imageUrl"
              :alt="message.body"
              class="msg-image max-h-72 max-w-full rounded-xl object-contain"
              loading="lazy"
            />
          </button>

          <!-- 图片占位（加载中） -->
          <span
            v-else-if="message && message.kind === 'image'"
            class="grid h-32 w-44 place-items-center rounded-xl bg-paper-dark/60 text-ink-soft"
          >
            <ImageIcon class="size-5" />
          </span>

          <!-- 视频 -->
          <div v-else-if="message && message.kind === 'video'" class="py-0.5">
            <video
              v-if="mediaUrl"
              :src="mediaUrl"
              :poster="posterUrl ?? undefined"
              controls
              preload="metadata"
              class="max-h-72 max-w-full rounded-xl"
            ></video>
            <p v-else class="flex items-center gap-2 text-sm">
              <LoaderCircle v-if="mediaLoading" class="size-4 animate-spin" />
              <Film class="size-4 shrink-0" :class="isOwn ? 'text-white' : 'text-accent'" />
              {{ message.body }}
            </p>
          </div>

          <!-- 音频（语音条：波形 + 进度定位 + 倍速） -->
          <div v-else-if="message && message.kind === 'audio'" class="py-0.5">
            <AudioPlayer v-if="mediaUrl" :src="mediaUrl" :peaks="audioWaveform" :own="isOwn" />
            <p v-else class="flex items-center gap-2 break-all text-sm">
              <LoaderCircle v-if="mediaLoading" class="size-4 animate-spin" />
              <Volume2 class="size-4 shrink-0" :class="isOwn ? 'text-white' : 'text-accent'" />
              {{ message.body }}
            </p>
          </div>

          <!-- 文件类 -->
          <div v-else-if="message && message.kind === 'file'" class="py-0.5">
            <button
              type="button"
              class="flex items-center gap-2.5"
              @click="downloadFile()"
            >
              <span
                class="grid size-10 shrink-0 place-items-center rounded-xl"
                :class="isOwn ? 'bg-white/20 text-white' : 'bg-washi-blue/40 text-ink'"
              >
                <FileText class="size-5" />
              </span>
              <span class="min-w-0 text-left">
                <span class="block max-w-48 truncate text-sm">{{ message.body }}</span>
                <span v-if="message.size" class="block text-[11px] opacity-70">
                  {{ formatBytes(message.size) }}
                </span>
              </span>
            </button>
          </div>

          <!-- 未知类型兜底（投票卡走 PollCard 分支，不进这条链） -->
          <p v-else-if="!isPollStart" class="text-sm italic opacity-70">（暂不支持的消息类型）</p>

          <!-- 外链确认条（confirmLinks 开启时点链接弹出，展示完整目标地址防钓鱼） -->
          <div
            v-if="pendingLink"
            class="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-washi-yellow/60 bg-washi-yellow/15 px-2.5 py-1.5 text-[11px] text-ink"
            role="alertdialog"
            aria-label="确认打开外部链接"
          >
            <span class="min-w-0 flex-1 break-all">
              即将打开外部链接：<span class="font-medium">{{ pendingLink }}</span>
            </span>
            <button
              type="button"
              class="shrink-0 rounded-full bg-accent px-2.5 py-0.5 font-hand text-white shadow-sticker transition-transform hover:scale-105 active:scale-95"
              @click="openPendingLink"
            >
              打开
            </button>
            <button
              type="button"
              class="shrink-0 rounded-full border border-line/70 px-2.5 py-0.5 font-hand transition-colors hover:bg-paper-dark"
              @click="pendingLink = null"
            >
              取消
            </button>
          </div>

          <!-- URL 预览卡（服务器 preview_url，og 标签；独立分支，不参与上方 v-else-if 链） -->
          <a
            v-if="urlPreview"
            :href="previewUrl ?? undefined"
            target="_blank"
            rel="noopener noreferrer"
            class="mt-2 flex max-w-[300px] gap-2.5 overflow-hidden rounded-xl border p-2 transition-colors"
            :class="isOwn
              ? 'border-white/40 bg-white/10 hover:bg-white/20'
              : 'border-line/60 bg-paper/70 hover:border-accent/50'"
          >
            <img
              v-if="previewImage"
              :src="previewImage"
              alt=""
              class="size-14 shrink-0 cursor-zoom-in rounded-lg object-cover transition-transform hover:scale-105"
              loading="lazy"
              referrerpolicy="no-referrer"
              title="点击放大查看"
              @click.stop.prevent="openPreviewImage"
            />
            <span class="min-w-0 flex-1">
              <span class="line-clamp-2 font-hand text-xs">
                {{ urlPreview['og:title'] || previewHost }}
              </span>
              <span
                v-if="urlPreview['og:description']"
                class="mt-0.5 line-clamp-2 block text-[10px] leading-snug opacity-70"
              >{{ urlPreview['og:description'] }}</span>
              <span class="mt-0.5 block truncate text-[10px] opacity-60">{{ previewHost }}</span>
            </span>
          </a>
        </div>

        <!-- 话题串入口 chip -->
        <button
          v-if="threadInfo && !plain"
          type="button"
          class="mt-1 flex items-center gap-1 rounded-full border border-washi-blue/70 bg-washi-blue/15 px-2 py-0.5 font-hand text-[11px] text-ink-soft shadow-tape transition-transform hover:scale-105 active:scale-95"
          @click="emit('thread', ev.event_id)"
        >
          <MessagesSquare class="size-3 text-accent" />
          {{ threadInfo.replyCount }} 条回复
          <span class="text-ink-soft/60">· 查看话题串</span>
        </button>

        <!-- 表情回应 chips（短按回应/取消，长按或右键看谁回应过） -->
        <div
          v-if="reactionEntries.length > 0"
          class="relative mt-1 flex flex-wrap gap-1"
          :class="isOwn ? 'justify-end' : 'justify-start'"
        >
          <button
            v-for="entry in reactionEntries"
            :key="entry.key"
            type="button"
            class="flex touch-none select-none items-center gap-1 rounded-full border px-1.5 py-0.5 text-xs transition-transform hover:scale-105 active:scale-95"
            :class="
              entry.mine
                ? 'border-accent/70 bg-accent/20 text-ink'
                : 'border-line/70 bg-paper-card text-ink-soft shadow-tape'
            "
            :title="chipTitle(entry.key)"
            @pointerdown="onChipPointerDown(entry.key)"
            @pointerup="onChipPointerUp(entry.key)"
            @pointerleave="onChipPointerCancel()"
            @pointercancel="onChipPointerCancel()"
            @contextmenu="onChipContextMenu($event, entry.key)"
            @keydown.enter="toggleReaction(entry.key)"
          >
            <img
              v-if="isImgLikeReactionKey(entry.key) && reactionImgUrls.get(entry.key)"
              :src="reactionImgUrls.get(entry.key)"
              alt="图片回应"
              class="h-5 w-5 rounded-sm object-contain"
              draggable="false"
            />
            <ImageIcon
              v-else-if="isImgLikeReactionKey(entry.key)"
              class="size-4 opacity-60"
              aria-hidden="true"
            />
            <span v-else class="max-w-24 truncate">{{ entry.key }}</span>
            <span v-if="entry.count > 1" class="font-hand text-[11px]">{{ entry.count }}</span>
          </button>

          <!-- 回应详情弹层（长按 / 右键打开） -->
          <span
            v-if="reactionDetailKey !== null"
            ref="reactionDetailEl"
            class="absolute bottom-full left-0 z-20 mb-1 block max-h-48 w-max max-w-[240px] overflow-y-auto rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5 shadow-card"
            :class="isOwn ? 'right-0 left-auto' : 'left-0'"
          >
            <span class="sticky top-0 block bg-paper-card pb-0.5 font-hand text-[10px] text-ink-soft">
              <img
                v-if="isImgLikeReactionKey(reactionDetailKey) && reactionImgUrls.get(reactionDetailKey)"
                :src="reactionImgUrls.get(reactionDetailKey)"
                alt="图片回应"
                class="mr-0.5 inline-block h-4 w-5 rounded-sm object-contain align-[-3px]"
              />
              {{
                isImageReactionKey(reactionDetailKey)
                  ? '图片回应'
                  : isEmoteReactionKey(reactionDetailKey)
                    ? `自定义表情「${reactionDetailKey.slice(1, -1)}」`
                    : `「${reactionDetailKey}」`
              }}的回应者
            </span>
            <span
              v-for="sender in reactionDetailSenders"
              :key="sender"
              class="flex items-center gap-1.5 py-0.5"
            >
              <UserAvatar
                :name="matrix.memberName(room, sender)"
                :seed="sender"
                :mxc="room.members.get(sender)?.avatarMxc"
                :size="18"
              />
              <span
                class="truncate text-[10px]"
                :class="sender === matrix.me.value ? 'text-accent' : 'text-ink'"
              >
                {{ matrix.memberName(room, sender) }}{{ sender === matrix.me.value ? '（我）' : '' }}
              </span>
            </span>
            <button
              type="button"
              class="mt-1 w-full rounded-full border border-line/60 py-0.5 font-hand text-[9px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              @click="closeReactionDetail()"
            >
              收起
            </button>
          </span>
        </div>
      </div>

      <!-- 时间 + 发送状态 -->
      <p
        class="relative mt-1.5 flex items-center gap-1.5 px-1 text-[10px] text-ink-soft/70"
        :class="isOwn ? 'flex-row-reverse' : ''"
      >
        <span v-if="!compactMode" :title="new Date(ev.origin_server_ts).toLocaleString()">
          {{ formatClock(ev.origin_server_ts) }}
        </span>
        <!-- 已读：读过这条消息的成员头像堆叠（最多 5 个；点击头像开名片；超 5 人点 +N 看名单） -->
        <span
          v-if="readers.length > 0"
          class="relative flex items-center"
          :title="`已读：${readerNames}`"
        >
          <button
            v-for="r in readers.slice(0, 5)"
            :key="r.userId"
            type="button"
            class="-ml-1 transition-transform duration-200 ease-out first:ml-0 hover:z-10 hover:-translate-y-1"
            :aria-label="`${r.name} 已读`"
            @click.stop="emit('member', r.userId)"
          >
            <UserAvatar
              :name="r.name"
              :seed="r.userId"
              :mxc="room.members.get(r.userId)?.avatarMxc"
              :size="16"
              class="rounded-full ring-2 ring-paper-card"
            />
          </button>
          <!-- 溢出：超过 5 人可点开完整名单 -->
          <button
            v-if="readers.length > 5"
            type="button"
            class="ml-1 rounded-full bg-paper-dark/70 px-1.5 py-px text-[9px] text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
            aria-label="查看已读名单"
            @click.stop="toggleReadPop()"
          >
            +{{ readers.length - 5 }}
          </button>
          <!-- 已读名单弹层 -->
          <span
            v-if="readPopOpen"
            class="absolute bottom-full z-20 mb-1.5 max-h-44 w-44 overflow-y-auto rounded-xl border border-line/70 bg-paper-card px-2 py-1.5 text-left shadow-card"
            :class="isOwn ? 'right-0' : 'left-0'"
            @click.stop
          >
            <span class="block font-hand text-[10px] text-ink-soft">
              读过的人（{{ readers.length }}）
            </span>
            <button
              v-for="r in readers"
              :key="r.userId"
              type="button"
              class="flex w-full items-center gap-1.5 rounded-lg px-0.5 py-0.5 text-[10px] text-ink transition-colors hover:bg-paper-dark"
              @click.stop="emit('member', r.userId); closeReadPop()"
            >
              <UserAvatar
                :name="r.name"
                :seed="r.userId"
                :mxc="room.members.get(r.userId)?.avatarMxc"
                :size="16"
                class="shrink-0 rounded-full"
              />
              <span class="truncate">{{ r.name }}</span>
            </button>
          </span>
        </span>
        <!-- 已编辑：点击查看编辑历史 -->
        <button
          v-if="hasEdit"
          type="button"
          class="italic underline decoration-dotted decoration-line underline-offset-2 transition-colors hover:text-accent"
          title="看看改过什么"
          @click.stop="toggleEditHistory()"
        >
          已编辑
        </button>
        <!-- 编辑历史弹层（/relations m.replace） -->
        <span
          v-if="editHistoryOpen"
          class="absolute bottom-full z-20 mb-1 w-64 rounded-xl border border-line/70 bg-paper-card px-2.5 py-1.5 text-left shadow-card"
          :class="isOwn ? 'right-1' : 'left-1'"
          @click.stop
        >
          <span class="flex items-center gap-1 font-hand text-[10px] text-ink-soft">
            编辑历史（{{ editHistoryRows.length }} 版）
            <LoaderCircle v-if="editHistoryLoading" class="size-3 animate-spin" />
          </span>
          <span
            v-for="(row, i) in editHistoryRows"
            :key="i"
            class="mt-1 block border-t border-line/40 pt-1 first:mt-0.5 first:border-0 first:pt-0"
          >
            <span class="block text-[10px] text-ink-soft">
              {{ new Date(row.ts).toLocaleDateString() }} {{ formatClock(row.ts) }}
              <span v-if="row.current" class="text-accent">· 当前</span>
            </span>
            <span class="block line-clamp-3 whitespace-pre-wrap break-all text-[11px] text-ink">
              {{ row.body || '（无内容）' }}
            </span>
          </span>
        </span>
        <LoaderCircle v-if="pending" class="size-3 animate-spin" aria-label="发送中" />
        <template v-else-if="failed">
          <span class="text-red-400" role="alert">发送失败</span>
          <button
            type="button"
            class="flex items-center gap-0.5 text-ink-soft transition-colors hover:text-accent disabled:cursor-wait disabled:opacity-60"
            :disabled="retrying"
            aria-label="重试发送"
            title="重试发送"
            @click.stop="retry()"
          >
            <LoaderCircle v-if="retrying" class="size-3 animate-spin" />
            <RotateCw v-else class="size-3" />
            重试
          </button>
        </template>
      </p>
    </div>

    <!-- 桌面右键上下文菜单（fixed 跟随鼠标；Teleport 到 body——壳层 backdrop-filter 会给 fixed 建包含块导致定位偏移；点外部 / Esc 关闭） -->
    <Teleport to="body">
      <div
        v-if="ctxMenu"
        data-ctx-menu
      role="menu"
      class="fixed z-50 max-h-[82vh] w-56 overflow-y-auto overscroll-contain rounded-2xl border border-line/70 bg-paper-card py-1.5 shadow-card"
      :style="{ left: `${ctxMenu.x}px`, top: `${ctxMenu.y}px` }"
    >
      <!-- 快捷回应行（右键菜单只留默认快捷，完整功能在消息上浮回应弹层） -->
      <div class="flex gap-0.5 border-b border-line/40 px-2 pb-1.5 pt-0.5">
        <button
          v-for="key in QUICK_REACTIONS"
          :key="key"
          type="button"
          class="grid size-7 place-items-center rounded-full text-base transition-transform hover:scale-125 hover:bg-paper-dark"
          role="menuitem"
          :aria-label="`回应 ${key}`"
          @click="toggleReaction(key); closeCtxMenu()"
        >
          {{ key }}
        </button>
      </div>
      <!-- 动作项 -->
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="onReply(); closeCtxMenu()"
      >
        <Reply class="size-3.5 text-ink-soft" /> 回复
      </button>
      <button
        v-if="message"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="copyMessage(); closeCtxMenu()"
      >
        <Copy class="size-3.5 text-ink-soft" /> 复制
      </button>
      <button
        v-if="forwardable"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="emit('forward', props.ev); closeCtxMenu()"
      >
        <Forward class="size-3.5 text-ink-soft" /> 转发到其它房间
      </button>
      <button
        v-if="ttsSupported && speakableText"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="toggleSpeak(); closeCtxMenu()"
      >
        <Speech class="size-3.5 text-ink-soft" /> 朗读
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="onThread(); closeCtxMenu()"
      >
        <MessagesSquare class="size-3.5 text-ink-soft" />
        {{ threadInfo || inThreadRootId ? '查看话题串' : '发起话题串' }}
      </button>
      <button
        v-if="pinnable"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="onPin(); closeCtxMenu()"
      >
        <Pin v-if="!isPinned" class="size-3.5 text-ink-soft" />
        <PinOff v-else class="size-3.5 text-washi-yellow" />
        {{ isPinned ? '取消置顶' : '置顶到房间顶部' }}
      </button>
      <button
        type="button"
        role="menuitem"
        :disabled="bookmarkBusy"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark disabled:opacity-50"
        @click="onBookmark(); closeCtxMenu()"
      >
        <Bookmark class="size-3.5 text-ink-soft" :class="isBookmarked ? 'fill-current text-washi-yellow' : ''" />
        {{ isBookmarked ? '取消收藏' : '收藏到收藏夹' }}
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="remindFromCtxMenu(); closeCtxMenu()"
      >
        <BellRing class="size-3.5 text-ink-soft" :class="myReminder ? 'fill-current text-washi-yellow' : ''" />
        {{ myReminder ? `已设提醒 · ${formatClock(myReminder.ts)}` : '稍后提醒我' }}
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="emit('toggle-select', props.ev); closeCtxMenu()"
      >
        <ListChecks class="size-3.5 text-ink-soft" /> 多选消息
      </button>
      <button
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="showSource = true; closeCtxMenu()"
      >
        <Braces class="size-3.5 text-ink-soft" /> 查看源码
      </button>
      <button
        v-if="editable"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs text-ink transition-colors hover:bg-paper-dark"
        @click="onEdit(); closeCtxMenu()"
      >
        <Pencil class="size-3.5 text-ink-soft" /> 编辑
      </button>
      <button
        v-if="redactable"
        type="button"
        role="menuitem"
        class="flex w-full items-center gap-2.5 px-3 py-1.5 text-left text-xs transition-colors hover:bg-paper-dark"
        :class="redactArmed ? 'text-red-400' : 'hover:text-red-400'"
        @click="void onCtxRedact()"
      >
        <Trash class="size-3.5" :class="redactArmed ? 'text-red-400' : 'text-ink-soft'" />
        {{ redactArmed ? '再点一次确认撤回' : isOwn ? '撤回' : '撤回（管理员）' }}
      </button>
      </div>
    </Teleport>

    <!-- 消息源码查看器（Teleport 到 body：壳层 backdrop-filter 会给 fixed 建包含块） -->
    <Teleport to="body">
      <MessageSourceModal v-if="showSource" :ev="props.ev" @close="showSource = false" />
    </Teleport>
  </div>
</template>
