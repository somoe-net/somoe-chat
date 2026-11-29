<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Component } from 'vue'
import {
  AtSign,
  BarChart3,
  Bold,
  Braces,
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  Clock,
  Code,
  FileText,
  FileUp,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  LoaderCircle,
  Megaphone,
  Mic,
  Paperclip,
  Pencil,
  Plus,
  Quote,
  Reply,
  Send,
  Smile,
  Strikethrough,
  X,
  Zap,
} from '@lucide/vue'
import type { ChatRoom, MatrixEvent, MentionDraft } from '../lib/matrix/types'
import { matrix, messageBodyOf } from '../lib/matrix/client'
import type { MyStickerEntry } from '../lib/matrix/client'
import { useMentions } from '../composables/useMentions'
import { useSlashCommands } from '../composables/useSlashCommands'
import { useColonEmoji } from '../composables/useColonEmoji'
import { useAppSettings } from '../composables/useAppSettings'
import { EMOJI_CATEGORIES } from '../config/emoji'
import type { LottieFace as LottieFaceEntry } from '../config/lottie'
import { LOTTIE_PACK_FACES, lottieMark } from '../config/lottie'
import { STICKER_CATEGORIES, stickerMark, stickerUrl } from '../config/stickers'
import type { StickerFace } from '../config/stickers'
import { PACKS, packOf } from '../config/packs'
import { renderLottiePoster } from '../utils/lottiePoster'
import { computeWaveform } from '../utils/waveform'
import LottieThumb from './LottieThumb.vue'
import UserAvatar from './UserAvatar.vue'
import CreatePollModal from './CreatePollModal.vue'
import { formatBytes, stripReplyFallback } from '../utils/format'
import { buildLxShareContent } from '../utils/lxshare'

const props = defineProps<{
  room: ChatRoom
  /** 回复目标 */
  replyTo: MatrixEvent | null
  /** 划词引用的选中文本（非划词回复为 null/空） */
  replyQuote?: string | null
  /** 编辑目标 */
  editing: MatrixEvent | null
}>()

const emit = defineEmits<{
  (e: 'cancel-reply'): void
  (e: 'cancel-edit'): void
  /** 输入框空时按 ↑：请求编辑自己最近一条可编辑消息 */
  (e: 'edit-last'): void
}>()

/** 拖拽文件到窗口松手（ChatView 转发）：走附件暂存管线，编辑模式忽略 */
function handleDroppedFiles(files: File[]): void {
  if (props.editing || files.length === 0) return
  void addFiles(files.map(renamePastedFile), text.value.trim() === '')
}

const text = ref('')
const textareaRef = ref<HTMLTextAreaElement | null>(null)

// ---------- @ 提及 ----------

const {
  open: mentionOpen,
  index: mentionIndex,
  candidates: mentionCandidates,
  total: mentionTotal,
  detect: detectMention,
  pick: pickMention,
  insertUser: insertMentionUser,
  onKey: onMentionKey,
  buildDraft: buildMentionDraft,
  consumeDraft: consumeMentionDraft,
} = useMentions(computed(() => props.room), text)

/** 双击头像等外部入口：光标处插入 @昵称（记录 pill，发送时组装真实提及） */
function mentionUser(userId: string): void {
  void insertMentionUser(userId, textareaRef.value)
}

defineExpose({ handleDroppedFiles, mentionUser })

// ---------- 斜杠命令 ----------

const {
  open: slashOpen,
  index: slashIndex,
  candidates: slashCandidates,
  pick: pickSlash,
  onKey: onSlashKey,
  apply: applySlash,
} = useSlashCommands(text, computed(() => !props.editing))

// ---------- 冒号快捷表情（:name → emoji） ----------

const {
  open: colonOpen,
  index: colonIndex,
  candidates: colonCandidates,
  detect: detectColon,
  pick: pickColon,
  hover: hoverColon,
  onKey: onColonKey,
} = useColonEmoji(text)

/** 鼠标悬停同步键盘选中项 */
function hoverMention(i: number): void {
  mentionIndex.value = i
}

/** 发送键行为：开 = Enter 发送；关 = Enter 换行、Ctrl/Cmd+Enter 发送（设置 → 系统） */
const { enterToSend, chatWidth } = useAppSettings()

/** 浮层滚动容器：键盘导航时让高亮项滚进可视区 */
const mentionListEl = ref<HTMLElement | null>(null)
watch(mentionIndex, () => {
  void nextTick(() => {
    mentionListEl.value
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  })
})
const fileInput = ref<HTMLInputElement | null>(null)
const imageInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const uploadName = ref('')
const uploadError = ref('')
/** 单文件上传进度（0-100；-1 表示当前步骤无进度信息，如纯文字发送） */
const uploadProgress = ref(-1)

/** 待发送附件：选择后先暂存，随文字一起按书写顺序发出 */
interface Attachment {
  file: File
  /** 触发自动压缩时保留的原始文件（未压缩为 null），供「原图」开关切回 */
  originalFile: File | null
  /** 用户勾选发送原图（originalFile 存在时有效，发送时用 originalFile 替代压缩版） */
  asOriginal: boolean
  /** 图片类附件的本地预览 URL（非图片为 null） */
  previewUrl: string | null
  /** 视频首帧海报（暂存时截取，发送时随 info.thumbnail_url 一起上传；非视频为 null） */
  posterFile: File | null
  /** 音频附件的波形 + 时长（暂存时解码生成，发送时挂 im.somoe.waveform + info.duration；非音频为 null） */
  audioMeta: { peaks: number[]; duration: number } | null
  /** 附件加入时输入框还没有文字 → 该附件排在文字之前发送 */
  beforeText: boolean
}
const attachments = ref<Attachment[]>([])

/** 附件超出服务器上传上限时的提示（选择时立即拦截） */
const oversizeError = ref('')

// ---------- 大图自动压缩 ----------

/** 压缩阈值：最长边超过该像素、或体积超过该字节数才压 */
const IMAGE_MAX_SIDE = 2048
const IMAGE_COMPRESS_MIN_BYTES = 1.5 * 1024 * 1024

/** 大图自动压缩：最长边 > 2048px 或体积 > 1.5MB 的图片缩到 2048px、转 webp；
 *  无法解码（HEIC 等）/ 压完反而更大 → 原样返回 */
async function maybeCompressImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) return file
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const maxSide = Math.max(bitmap.width, bitmap.height)
    if (maxSide <= IMAGE_MAX_SIDE && file.size <= IMAGE_COMPRESS_MIN_BYTES) {
      bitmap.close()
      return file
    }
    const scale = Math.min(1, IMAGE_MAX_SIDE / maxSide)
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      bitmap.close()
      return file
    }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.85),
    )
    if (!blob || blob.size >= file.size) return file
    const base = file.name.replace(/\.[^.]+$/, '')
    return new File([blob], `${base}.webp`, { type: 'image/webp' })
  } catch {
    return file
  }
}

async function addFiles(files: File[], beforeText: boolean): Promise<void> {
  oversizeError.value = ''
  // 大图先自动压缩（>2048px 或 >1.5MB → 2048px webp），再进入暂存区；保留原文件供「原图」开关切回
  const pairs: { file: File; originalFile: File | null }[] = []
  for (const f of files) {
    const compressed = await maybeCompressImage(f)
    pairs.push({ file: compressed, originalFile: compressed === f ? null : f })
  }
  const maxBytes = matrix.maxUploadSize.value
  let accepted = pairs
  if (maxBytes !== null) {
    const oversized = pairs.filter((p) => p.file.size > maxBytes)
    accepted = pairs.filter((p) => p.file.size <= maxBytes)
    if (oversized.length > 0) {
      oversizeError.value = oversized
        .map((p) => `「${p.file.name}」（${formatBytes(p.file.size)}）`)
        .join('、') + `超过上传上限 ${formatBytes(maxBytes)}，未添加`
    }
  }
  for (const { file, originalFile } of accepted) {
    // 视频附件暂存时截取首帧海报（失败静默，无海报的视频照常发送）
    const posterFile = file.type.startsWith('video/') ? await captureVideoPoster(file) : null
    // 音频附件暂存时解码波形 + 时长（失败静默，语音条播放器兜底懒解码）
    const audioMeta = file.type.startsWith('audio/') ? await computeWaveform(file) : null
    attachments.value.push({
      file,
      originalFile,
      asOriginal: false,
      previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
      posterFile,
      audioMeta,
      beforeText,
    })
  }
}

/** 「原图」开关：被压缩过的附件可在发送前切回原图（受上传上限约束） */
function toggleOriginal(i: number): void {
  const att = attachments.value[i]
  if (!att || !att.originalFile) return
  if (!att.asOriginal) {
    const maxBytes = matrix.maxUploadSize.value
    if (maxBytes !== null && att.originalFile.size > maxBytes) {
      oversizeError.value = `原图「${att.originalFile.name}」（${formatBytes(att.originalFile.size)}）超过上传上限 ${formatBytes(maxBytes)}，已继续使用压缩版`
      return
    }
  }
  att.asOriginal = !att.asOriginal
  oversizeError.value = ''
}

/** 视频首帧海报：解码到 0.5s 处 canvas 截帧，缩到 480px 内转 webp（解码失败返回 null） */
async function captureVideoPoster(file: File): Promise<File | null> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.preload = 'auto'
  video.muted = true
  video.src = url
  try {
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve()
      video.onerror = () => reject(new Error('video decode failed'))
      setTimeout(() => reject(new Error('video decode timeout')), 8000)
    })
    video.currentTime = Math.min(0.5, (video.duration || 1) / 4)
    await new Promise<void>((resolve) => {
      video.onseeked = () => resolve()
      setTimeout(resolve, 3000)
    })
    const w = video.videoWidth
    const h = video.videoHeight
    if (!w || !h) return null
    const scale = Math.min(1, 480 / Math.max(w, h))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(w * scale))
    canvas.height = Math.max(1, Math.round(h * scale))
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/webp', 0.8),
    )
    if (!blob) return null
    const base = file.name.replace(/\.[^.]+$/, '')
    return new File([blob], `${base}-海报.webp`, { type: 'image/webp' })
  } catch {
    return null
  } finally {
    URL.revokeObjectURL(url)
  }
}

function removeAttachment(index: number): void {
  const removed = attachments.value.splice(index, 1)[0]
  if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl)
}

function clearAttachments(): void {
  for (const att of attachments.value) {
    if (att.previewUrl) URL.revokeObjectURL(att.previewUrl)
  }
  attachments.value = []
}

let idleTimer: ReturnType<typeof setTimeout> | null = null

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer)
    idleTimer = null
  }
}

/** 输入框高度自适应（最高 ~160px） */
function autoResize(): void {
  const el = textareaRef.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 160)}px`
}

async function focusInput(): Promise<void> {
  await nextTick()
  textareaRef.value?.focus()
}

function onInput(): void {
  autoResize()
  detectMention(textareaRef.value)
  detectColon(textareaRef.value)
  const typing = text.value.trim().length > 0
  matrix.notifyTyping(props.room.roomId, typing)
  // 云端草稿：编辑历史消息不算草稿，只在正常输入时保存
  if (!props.editing) matrix.saveRoomDraft(props.room.roomId, text.value)
  // 停止输入 4s 后自动取消「正在输入」
  clearIdleTimer()
  if (typing) {
    idleTimer = setTimeout(() => matrix.notifyTyping(props.room.roomId, false), 4000)
  }
}

function onBlur(): void {
  clearIdleTimer()
  matrix.notifyTyping(props.room.roomId, false)
}

// ---------- 格式化工具栏（markdown 快捷插入：包裹选中文本 / 插入占位） ----------

const formatOpen = ref(false)

type FormatKind = 'bold' | 'italic' | 'strike' | 'code' | 'codeblock' | 'link' | 'quote' | 'list'

const FORMAT_ACTIONS: { kind: FormatKind; icon: Component; title: string }[] = [
  { kind: 'bold', icon: Bold, title: '加粗' },
  { kind: 'italic', icon: Italic, title: '斜体' },
  { kind: 'strike', icon: Strikethrough, title: '删除线' },
  { kind: 'code', icon: Code, title: '行内代码' },
  { kind: 'codeblock', icon: Braces, title: '代码块' },
  { kind: 'link', icon: Link2, title: '链接' },
  { kind: 'quote', icon: Quote, title: '引用' },
  { kind: 'list', icon: List, title: '列表' },
]

/** 行内包裹：选中文本则包裹，否则插入占位词并选中 */
function wrapInline(start: number, end: number, mark: string, fallback: string): void {
  const value = text.value
  const sel = value.slice(start, end) || fallback
  text.value = value.slice(0, start) + mark + sel + mark + value.slice(end)
  void nextTick(() => {
    const ta = textareaRef.value
    if (!ta) return
    ta.focus()
    ta.setSelectionRange(start + mark.length, start + mark.length + sel.length)
  })
}

function applyFormat(kind: FormatKind): void {
  const ta = textareaRef.value
  if (!ta) return
  const start = ta.selectionStart
  const end = ta.selectionEnd
  const value = text.value
  const sel = value.slice(start, end)
  if (kind === 'bold') {
    wrapInline(start, end, '**', '粗体文本')
  } else if (kind === 'italic') {
    wrapInline(start, end, '*', '斜体文本')
  } else if (kind === 'strike') {
    wrapInline(start, end, '~~', '删除线文本')
  } else if (kind === 'code') {
    wrapInline(start, end, '`', '行内代码')
  } else if (kind === 'codeblock') {
    const body = sel || '代码'
    text.value = value.slice(0, start) + '```\n' + body + '\n```' + value.slice(end)
    void nextTick(() => {
      ta.focus()
      // 光标落到语言标注处（``` 后），方便补语言名
      ta.setSelectionRange(start + 3, start + 3)
    })
  } else if (kind === 'link') {
    const label = sel || '链接文字'
    text.value = value.slice(0, start) + `[${label}](https://)` + value.slice(end)
    void nextTick(() => {
      ta.focus()
      const urlStart = start + label.length + 3
      ta.setSelectionRange(urlStart, urlStart + 'https://'.length)
    })
  } else {
    // 引用 / 列表：选区所在各行行首加前缀（已有前缀的行跳过）
    const prefix = kind === 'quote' ? '> ' : '- '
    const lineStart = value.slice(0, start).lastIndexOf('\n') + 1
    const block = value.slice(lineStart, end)
    const prefixed = block
      .split('\n')
      .map((line) => (line.startsWith(prefix) ? line : prefix + line))
      .join('\n')
    text.value = value.slice(0, lineStart) + prefixed + value.slice(end)
    void nextTick(() => {
      ta.focus()
      ta.setSelectionRange(lineStart + prefixed.length, lineStart + prefixed.length)
    })
  }
  onInput()
}

// ---------- @room 全员提醒二次确认 ----------

/** 等待用户确认发送 @room（true = 已进入确认态，再次发送才真发） */
const atRoomConfirm = ref(false)

/** 房间内成员数（join 态，确认提示用） */
const joinedMemberCount = computed(() => {
  let n = 0
  for (const m of props.room.members.values()) {
    if (m.membership === 'join') n++
  }
  return n
})

/** 正文不再含 @room：确认态自动复位 */
watch(text, (t) => {
  if (atRoomConfirm.value && !t.includes('@room')) atRoomConfirm.value = false
})

/** 切房间：确认态复位 */
watch(
  () => props.room.roomId,
  () => {
    atRoomConfirm.value = false
  },
)

/** 开始编辑：先把当前输入存为草稿（编辑内容不覆盖草稿），再预填被编辑消息文本；
 *  结束编辑（发送/取消）后把输入框恢复为草稿内容 */
watch(
  () => props.editing,
  async (ev, oldEv) => {
    if (ev) {
      matrix.saveRoomDraft(props.room.roomId, text.value)
      text.value = stripReplyFallback(messageBodyOf(ev))
      await focusInput()
      autoResize()
    } else if (oldEv) {
      text.value = props.room.draftText ?? ''
      await nextTick(autoResize)
    }
  },
)

/** 开始回复：聚焦输入框 */
watch(
  () => props.replyTo,
  async (ev) => {
    if (ev) await focusInput()
  },
)

/**
 * 切换房间 / 首次进入：
 * - 离开的房间把输入框内容存为云端草稿
 * - 进入的房间载入其云端草稿（多设备经 sync 同步）
 */
watch(
  () => props.room.roomId,
  async (roomId, oldRoomId) => {
    if (oldRoomId !== undefined && oldRoomId !== roomId) {
      matrix.saveRoomDraft(oldRoomId, text.value)
    }
    text.value = props.room.draftText ?? ''
    await nextTick(autoResize)
  },
  { immediate: true },
)

onMounted(() => {
  void matrix.loadMediaConfig()
  migrateLegacyQuickPhrases()
})

function stopTyping(): void {
  clearIdleTimer()
  matrix.notifyTyping(props.room.roomId, false)
}

async function send(): Promise<void> {
  if (uploading.value) return
  const body = text.value.trim()
  if (!body && attachments.value.length === 0) return
  const draft: MentionDraft | null = buildMentionDraft()
  // @room 全员提醒二次确认：首次发送转入确认态（附件一并冻结），再次发送才真正发出
  if (!props.editing && draft?.atRoom && body.includes('@room') && !atRoomConfirm.value) {
    atRoomConfirm.value = true
    return
  }
  atRoomConfirm.value = false
  if (props.editing) {
    if (!body) return
    text.value = ''
    const target = props.editing
    emit('cancel-edit')
    stopTyping()
    await nextTick(autoResize)
    await matrix.editMessage(props.room.roomId, target, body, draft ?? undefined)
    consumeMentionDraft()
    return
  }
  uploading.value = true
  uploadError.value = ''
  uploadProgress.value = -1
  try {
    // 斜杠命令（编辑/回复模式不解析，原样发送）：/me → 动作消息，表情命令 → 追加表情
    let emoteBody: string | null = null
    let effectiveBody = body
    if (!props.editing && !props.replyTo) {
      const applied = applySlash(body)
      if (applied) {
        effectiveBody = applied.body
        if (applied.kind === 'emote') emoteBody = applied.body
      }
    }
    // 按书写顺序发送：早于文字的附件 → 文字 → 晚于文字的附件；
    // 每项成功即从暂存移除，中途失败则剩余内容原地保留，重试只补发剩余部分
    await flushAttachments(true)
    if (body) {
      uploadName.value = '文字消息'
      // 文字消息本地回显即时上屏：立即清空输入框再等发送回包，已发内容不再滞留输入框
      // （附件上传期间用户又输入了新内容则保留，只清掉已发出的部分）
      if (text.value.trim() === body) {
        text.value = ''
        stopTyping()
        matrix.clearRoomDraft(props.room.roomId)
      }
      if (props.replyTo) {
        const target = props.replyTo
        const quote = props.replyQuote?.trim()
        emit('cancel-reply')
        await matrix.sendReply(
          props.room.roomId,
          target,
          effectiveBody,
          draft ?? undefined,
          quote && quote.length > 0 ? quote : undefined,
        )
      } else if (emoteBody !== null) {
        await matrix.sendEmote(props.room.roomId, emoteBody, draft ?? undefined)
      } else {
        // LX 分享文本发送端兜底：符合 Lengxi 兜底 Markdown 格式（复制粘贴 /
        // 刷新后粘贴 / 手打 / 从别处复制的同格式文本）时按规范重建三层结构
        // （body + formatted_body + com.lengxiqwq.music_share），不退化为纯文本
        const lx = buildLxShareContent(effectiveBody)
        if (lx) {
          await matrix.sendLxShareContent(props.room.roomId, lx, draft ?? undefined)
        } else {
          await matrix.sendMessage(props.room.roomId, effectiveBody, draft ?? undefined)
        }
      }
      consumeMentionDraft()
    }
    await flushAttachments(false)
  } catch {
    uploadError.value = '发送失败，未发出的内容已保留，请重试'
  } finally {
    uploading.value = false
    await nextTick(autoResize)
  }
}

/** 依次发出某一组暂存附件，成功一个移除一个（视频随附件带首帧海报） */
async function flushAttachments(beforeText: boolean): Promise<void> {
  while (true) {
    const index = attachments.value.findIndex((att) => att.beforeText === beforeText)
    if (index === -1) return
    const att = attachments.value[index]!
    // 「原图」开启时发送原始文件（预览/暂存信息不变，仅上传源替换）
    const sendFile = att.asOriginal && att.originalFile ? att.originalFile : att.file
    uploadName.value = sendFile.name
    uploadProgress.value = 0
    await matrix.sendFile(props.room.roomId, sendFile, att.posterFile, att.audioMeta, (f) => {
      uploadProgress.value = Math.round(f * 100)
    })
    uploadProgress.value = -1
    removeAttachment(index)
  }
}

/** 选择附件：先暂存到输入框上方，随文字按顺序一起发送 */
function onFilesChosen(e: Event): void {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (props.editing || files.length === 0) return
  // 附件加入时已有文字 → 排在文字之后；输入框还空着 → 排在文字之前
  void addFiles(files, text.value.trim() === '')
  void focusInput()
}

/** 粘贴的截图/复制图默认名是 image.png，换成可读名 */
function renamePastedFile(file: File): File {
  if (!/^image\.png$/i.test(file.name)) return file
  const d = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  return new File([file], `截图-${hh}${mm}${ss}.png`, { type: file.type })
}

/** 粘贴：剪贴板里带文件（截图、复制的图片/文件）→ 走附件暂存管线；纯文本走默认行为 */
async function onPaste(e: ClipboardEvent): Promise<void> {
  const dt = e.clipboardData
  if (!dt) return
  let files = Array.from(dt.files)
  // 部分内核 clipboardData.files 为空、但 items 里有文件项
  // （DataTransferItemList 无迭代协议，不能 Array.from，须按索引遍历）
  if (files.length === 0) {
    for (let i = 0; i < dt.items.length; i += 1) {
      const item = dt.items[i]!
      const f = item.kind === 'file' ? item.getAsFile() : null
      if (f) files.push(f)
    }
  }
  files = files.filter((f) => f.size > 0)
  if (files.length === 0) {
    // Excel / WPS 等复制单元格粘贴的是 TSV 文本：多行且每行含制表符、
    // 列数一致时拦截并自动转 Markdown 表格（发送管线转 <table> 富文本）
    const plain = dt.getData('text/plain')
    if (isTsvTable(plain)) {
      e.preventDefault()
      insertTextAtCaret(tsvToMarkdownTable(plain))
    }
    return
  }
  // 粘贴文件一律拦截；编辑模式不收附件（避免默认行为把文件名插进文本）
  e.preventDefault()
  if (props.editing) return
  await addFiles(files.map(renamePastedFile), text.value.trim() === '')
  await focusInput()
}

// ---------- 表格粘贴（TSV → Markdown 表格） ----------

/** 粘贴文本是否像电子表格区域：≥2 行、每行含制表符、列数一致且 ≥2 列 */
function isTsvTable(plain: string): boolean {
  if (!plain.includes('\t')) return false
  const lines = plain.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop()
  if (lines.length < 2) return false
  const cols = lines[0]!.split('\t').length
  if (cols < 2) return false
  return lines.every((l) => l.split('\t').length === cols)
}

/** TSV 转 Markdown 表格：首行作表头，`|` 转义为 `\|`；空单元格保留空 */
function tsvToMarkdownTable(plain: string): string {
  const lines = plain.split(/\r?\n/)
  while (lines.length > 0 && lines[lines.length - 1]!.trim() === '') lines.pop()
  const rows = lines.map((l) => l.split('\t').map((c) => c.trim().replaceAll('|', '\\|')))
  const width = rows[0]!.length
  const body = rows.map((r) => `| ${r.join(' | ')} |`)
  const sep = `| ${Array.from({ length: width }, () => '---').join(' | ')} |`
  return [body[0]!, sep, ...body.slice(1)].join('\n')
}

/** 光标处插入文本（表格粘贴用）：自动补换行避免粘进上一行，插完聚焦回输入框 */
function insertTextAtCaret(str: string): void {
  const ta = textareaRef.value
  if (!ta) {
    text.value += str
    return
  }
  const start = ta.selectionStart
  const end = ta.selectionEnd
  const prefix = start > 0 && text.value[start - 1] !== '\n' ? '\n' : ''
  const ins = prefix + str
  text.value = text.value.slice(0, start) + ins + text.value.slice(end)
  void nextTick(() => {
    ta.focus()
    const pos = start + ins.length
    ta.setSelectionRange(pos, pos)
    autoResize()
    detectMention(ta)
    detectColon(ta)
  })
}

// ---------- 语音消息（麦克风录音 → m.audio 发送） ----------

/** 单条语音最长录音时长（秒），到点自动停止并发送 */
const RECORD_MAX_SECONDS = 180

const recording = ref(false)
const recordSeconds = ref(0)
const recordError = ref('')
let recorder: MediaRecorder | null = null
let recordStream: MediaStream | null = null
let recordTimer: ReturnType<typeof setInterval> | null = null
let recordChunks: Blob[] = []
let recordMime = ''
let recordDiscard = false

/** mm:ss 计时显示 */
const recordClock = computed(() => {
  const mm = String(Math.floor(recordSeconds.value / 60)).padStart(2, '0')
  const ss = String(recordSeconds.value % 60).padStart(2, '0')
  return `${mm}:${ss}`
})

/** 麦克风 / 录音能力 */
const micSupported = computed(
  () =>
    typeof navigator !== 'undefined' &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== 'undefined',
)

/** 开始录音：优先 webm;codecs=opus（Safari 回退 mp4） */
async function startRecording(): Promise<void> {
  if (recording.value || uploading.value || props.editing) return
  recordError.value = ''
  if (!micSupported.value) {
    recordError.value = '当前浏览器不支持录音'
    return
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch {
    recordError.value = '无法访问麦克风，请检查浏览器权限'
    return
  }
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
  recordMime = candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? ''
  let rec: MediaRecorder
  try {
    rec = new MediaRecorder(stream, recordMime ? { mimeType: recordMime } : undefined)
  } catch {
    stream.getTracks().forEach((t) => t.stop())
    recordError.value = '录音启动失败'
    return
  }
  recordStream = stream
  recorder = rec
  recordChunks = []
  recordDiscard = false
  recordSeconds.value = 0
  rec.ondataavailable = (e: BlobEvent): void => {
    if (e.data.size > 0) recordChunks.push(e.data)
  }
  rec.onstop = finishRecording
  rec.start(250)
  recording.value = true
  recordTimer = setInterval(() => {
    recordSeconds.value += 1
    if (recordSeconds.value >= RECORD_MAX_SECONDS) stopRecording(false)
  }, 1000)
}

/** 结束录音（discard = true 丢弃不发送） */
function stopRecording(discard: boolean): void {
  if (!recorder) return
  recordDiscard = discard
  if (recordTimer) {
    clearInterval(recordTimer)
    recordTimer = null
  }
  recorder.stop()
}

function cancelRecording(): void {
  stopRecording(true)
}

function sendRecording(): void {
  stopRecording(false)
}

/** 录音结束：停轨道；丢弃则清数据，否则打包成音频文件立即发送 */
function finishRecording(): void {
  const stream = recordStream
  const mime = recordMime || recorder?.mimeType || 'audio/webm'
  recording.value = false
  recordStream = null
  recorder = null
  stream?.getTracks().forEach((t) => t.stop())
  const chunks = recordChunks
  recordChunks = []
  if (recordDiscard) return
  const blob = new Blob(chunks, { type: mime })
  if (blob.size === 0) {
    recordError.value = '没有录到声音，再试一次？'
    return
  }
  const ext = mime.includes('mp4') ? 'm4a' : 'webm'
  const d = new Date()
  const hh = String(d.getHours()).padStart(2, '0')
  const mm = String(d.getMinutes()).padStart(2, '0')
  const ss = String(d.getSeconds()).padStart(2, '0')
  const file = new File([blob], `语音-${hh}${mm}${ss}.${ext}`, { type: mime })
  // 语音按「晚于文字」的附件发出：已有文字先发，语音随后
  void addFiles([file], false).then(() => send())
}

onBeforeUnmount(() => {
  if (recorder) stopRecording(true)
})

function onKeydown(e: KeyboardEvent): void {
  // Markdown 快捷键：Ctrl+B 粗体 / Ctrl+I 斜体 / Ctrl+Shift+X 删除线 / Ctrl+E 行内代码
  // （有选区 → 成对标记包裹；无选区 → 插入成对标记并把光标放中间）
  if (e.ctrlKey || e.metaKey) {
    const key = e.key.toLowerCase()
    if (key === 'b' && !e.shiftKey) {
      e.preventDefault()
      wrapSelection('**', '**')
      return
    }
    if (key === 'i' && !e.shiftKey) {
      e.preventDefault()
      wrapSelection('*', '*')
      return
    }
    if (key === 'x' && e.shiftKey) {
      e.preventDefault()
      wrapSelection('~~', '~~')
      return
    }
    if (key === 'e' && !e.shiftKey) {
      e.preventDefault()
      wrapSelection('`', '`')
      return
    }
  }
  // Esc 先取消进行中的录音
  if (e.key === 'Escape' && recording.value) {
    cancelRecording()
    return
  }
  // Esc 先收起表情面板
  if (e.key === 'Escape' && emojiOpen.value) {
    emojiOpen.value = false
    return
  }
  // 斜杠命令浮层：方向键 / Enter / Tab / Esc 已消费则不继续
  if (onSlashKey(e, textareaRef.value)) return
  // @ 提及浮层：方向键 / Enter / Tab / Esc 已消费则不继续
  if (onMentionKey(e, textareaRef.value)) return
  // 冒号表情浮层：方向键 / Enter / Tab / Esc 已消费则不继续
  if (onColonKey(e, textareaRef.value)) return
  // Esc 取消待确认的 @room 全员提醒
  if (e.key === 'Escape' && atRoomConfirm.value) {
    atRoomConfirm.value = false
    return
  }
  // 输入框空 + 非 @ 浮层 + 非编辑中：↑ 编辑自己最近一条消息
  if (e.key === 'ArrowUp' && text.value === '' && !props.editing && !mentionOpen.value) {
    e.preventDefault()
    emit('edit-last')
    return
  }
  // Enter 发送，Shift+Enter 换行；「Enter 换行」模式下改为 Ctrl/Cmd+Enter 发送；输入法组合中不触发
  if (e.key === 'Enter' && !e.isComposing) {
    const sendNow = enterToSend.value
      ? !e.shiftKey && !e.ctrlKey && !e.metaKey
      : e.ctrlKey || e.metaKey
    if (sendNow) {
      e.preventDefault()
      void send()
    }
  }
}

/** 用成对 Markdown 标记包裹输入框选区（无选区时插入成对标记，光标放中间） */
function wrapSelection(before: string, after: string): void {
  const ta = textareaRef.value
  if (!ta) return
  const start = ta.selectionStart
  const end = ta.selectionEnd
  const selected = text.value.slice(start, end)
  text.value = text.value.slice(0, start) + before + selected + after + text.value.slice(end)
  void nextTick(() => {
    ta.focus()
    const caret = start + before.length
    ta.setSelectionRange(caret, caret + selected.length)
    autoResize()
  })
}

// ---------- 表情面板 ----------

const emojiOpen = ref(false)
const emojiCategory = ref(0)

/** 面板页签：按 packs.ts 包注册表生成（visible 才展示，顺序即配置顺序） */
type PanelTab =
  | { kind: 'lottie'; id: string; label: string }
  | { kind: 'sticker'; id: string; label: string; stickers: StickerFace[]; dense: boolean }
  | { kind: 'emoji'; id: string; label: string }
  | { kind: 'my'; id: string; label: string }

const panelTabs: PanelTab[] = [
  { kind: 'my', id: 'my', label: '我的' },
  ...PACKS.filter((p) => p.visible).flatMap((p): PanelTab[] => {
    if (p.kind === 'lottie') return [{ kind: 'lottie', id: p.id, label: p.label }]
    if (p.kind === 'sticker') {
      const c = STICKER_CATEGORIES.find((s) => s.id === p.id)
      if (!c) return []
      return [{ kind: 'sticker', id: c.id, label: c.label, stickers: c.stickers, dense: c.dense ?? false }]
    }
    const c = EMOJI_CATEGORIES.find((s) => s.id === p.id)
    return c ? [{ kind: 'emoji', id: c.id, label: c.label }] : []
  }),
]

// ---------- 个人自定义贴纸（im.somoe.my_stickers 账号数据，云同步） ----------

/** 贴纸缩略图 blob URL 缓存（mxc → url；matrix 内部另有请求级缓存） */
const myThumbs = ref(new Map<string, string>())

watch(
  () => matrix.myStickers.value,
  (list) => {
    for (const s of list) {
      if (myThumbs.value.has(s.mxc)) continue
      void matrix
        .resolveImage(s.mxc, 128)
        .then((url) => {
          myThumbs.value = new Map(myThumbs.value).set(s.mxc, url)
        })
        .catch(() => {})
    }
  },
  { immediate: true, deep: true },
)

/** 上传新贴纸（仅图片；上传媒体 → 记入账号数据云同步） */
const myStickerInput = ref<HTMLInputElement | null>(null)
const myStickerBusy = ref(false)
const myStickerError = ref('')

async function onMyStickerPicked(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || myStickerBusy.value) return
  if (!file.type.startsWith('image/')) {
    myStickerError.value = '只能上传图片当贴纸哦'
    return
  }
  myStickerBusy.value = true
  myStickerError.value = ''
  try {
    const dims = await blobImageSize(file)
    await matrix.addMySticker(file, dims.width, dims.height)
  } catch {
    myStickerError.value = '贴纸上传失败，请重试'
  } finally {
    myStickerBusy.value = false
  }
}

/** 点击个人贴纸：立即以 m.sticker 发出（媒体库 mxc 直发，不重新上传） */
async function sendMyStickerAt(entry: MyStickerEntry): Promise<void> {
  if (uploading.value) return
  uploading.value = true
  // 点击即收面板，发送在后台继续（进度条在输入栏显示）
  emojiOpen.value = false
  uploadName.value = '贴纸'
  uploadError.value = ''
  uploadProgress.value = -1
  try {
    await matrix.sendMySticker(props.room.roomId, entry)
  } catch {
    uploadError.value = '贴纸发送失败，请重试'
  } finally {
    uploading.value = false
  }
}

/** 删除个人贴纸（仅从面板移除；已发消息不受影响） */
async function removeMyStickerAt(mxc: string): Promise<void> {
  if (myStickerBusy.value) return
  myStickerBusy.value = true
  myStickerError.value = ''
  try {
    await matrix.removeMySticker(mxc)
  } catch {
    myStickerError.value = '删除失败，请重试'
  } finally {
    myStickerBusy.value = false
  }
}

/** 配置全隐时的兜底页签，避免模板取值崩溃 */
const fallbackTab: PanelTab = { kind: 'emoji', id: 'smileys', label: '笑脸' }

const activeTab = computed(() => panelTabs[emojiCategory.value] ?? panelTabs[0] ?? fallbackTab)
/** 当前页签所在包是否可发送（enabled=false 时格子置灰禁点，config/packs.ts） */
const activeTabEnabled = computed(() => packOf(activeTab.value.id)?.enabled ?? true)
/** 当前页签的 emoji 列表（模板网格渲染用） */
const emojiList = computed(
  () => EMOJI_CATEGORIES.find((c) => c.id === activeTab.value.id)?.emojis ?? [],
)
/** 当前页签的动态表情列表（按包 id 取名录） */
const lottieList = computed(() =>
  activeTab.value.kind === 'lottie' ? (LOTTIE_PACK_FACES[activeTab.value.id] ?? []) : [],
)
/** 是否为动态表情页签 */
const isLottieTab = computed(() => activeTab.value.kind === 'lottie')

/** 动态表情滚动分页：一次只挂载一页，滚动到底部续挂，避免上百个动画同屏卡顿 */
const LOTTIE_PAGE_SIZE = 35
const lottieVisible = ref(LOTTIE_PAGE_SIZE)
const lottieShown = computed(() => lottieList.value.slice(0, lottieVisible.value))
const lottieGridRef = ref<HTMLElement | null>(null)

watch(emojiCategory, () => {
  lottieVisible.value = LOTTIE_PAGE_SIZE
})

function onLottieScroll(e: Event): void {
  const el = e.target as HTMLElement
  const total = lottieList.value.length
  if (lottieVisible.value >= total) return
  if (el.scrollTop + el.clientHeight >= el.scrollHeight - 60) {
    lottieVisible.value = Math.min(lottieVisible.value + LOTTIE_PAGE_SIZE, total)
  }
}

/** 首屏自填充：内容不足一屏时没有滚动条，@scroll 永远不触发（死锁），
 *  需在挂载后自动续挂直到出现滚动条或列表耗尽 */
watch(
  () => [emojiCategory.value, lottieVisible.value, emojiOpen.value] as const,
  () => {
    if (!isLottieTab.value) return
    void nextTick(() => {
      const el = lottieGridRef.value
      if (!el) return
      const total = lottieList.value.length
      if (lottieVisible.value < total && el.scrollHeight <= el.clientHeight + 4) {
        lottieVisible.value = Math.min(lottieVisible.value + LOTTIE_PAGE_SIZE, total)
      }
    })
  },
  { immediate: true },
)

/** 页签栏横向滚动：隐藏滚动条，用左右箭头按钮切换 */
const tabsRef = ref<HTMLElement | null>(null)
const tabsAtStart = ref(true)
const tabsAtEnd = ref(false)

function updateTabsScrollState(): void {
  const el = tabsRef.value
  if (!el) return
  tabsAtStart.value = el.scrollLeft <= 1
  tabsAtEnd.value = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1
}

function scrollTabs(dir: 1 | -1): void {
  tabsRef.value?.scrollBy({ left: dir * 160, behavior: 'smooth' })
}

watch(emojiOpen, (open) => {
  if (open) void nextTick(updateTabsScrollState)
})

/** 页签显示名 */
function tabLabel(tab: PanelTab): string {
  return tab.label
}

function toggleEmoji(): void {
  emojiOpen.value = !emojiOpen.value
  if (emojiOpen.value) phrasesOpen.value = false
}

// ---------- 随机输入提示语（手账风，切房间换一条） ----------

const PLACEHOLDER_HINTS = [
  '写点什么，Enter 发送…',
  '今天想聊点什么呢…',
  '把心里的想法写下来…',
  '落笔即是心意…',
  '想起什么就说什么…',
  '此刻的心情是…',
  '有什么开心的事吗…',
  '慢慢写，不着急…',
]

function pickPlaceholder(): string {
  return PLACEHOLDER_HINTS[Math.floor(Math.random() * PLACEHOLDER_HINTS.length)] ?? PLACEHOLDER_HINTS[0]!
}

const placeholderHint = ref(pickPlaceholder())
watch(
  () => props.room.roomId,
  () => {
    placeholderHint.value = pickPlaceholder()
  },
)

// ---------- 快捷常用语（⚡ 面板：云端账号数据保存，多设备同步，点击插入光标处） ----------

const QUICK_PHRASES_LEGACY_KEY = 'somoe-chat-quick-phrases'
const QUICK_PHRASES_MAX = 30

const phrasesOpen = ref(false)
const phraseInput = ref('')

/** 常用语数据源：matrix 账号数据（im.somoe.quick_phrases，多端云同步） */
const quickPhrases = computed(() => matrix.quickPhrases.value)

/** 旧版本地常用语一次性迁移：读到旧键即搬进云端（云端已有内容则丢弃本地，搬完删键） */
function migrateLegacyQuickPhrases(): void {
  try {
    const raw = localStorage.getItem(QUICK_PHRASES_LEGACY_KEY)
    if (raw === null) return
    localStorage.removeItem(QUICK_PHRASES_LEGACY_KEY)
    if (matrix.quickPhrases.value.length > 0) return
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return
    const local = parsed
      .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
      .slice(0, QUICK_PHRASES_MAX)
    if (local.length > 0) matrix.saveQuickPhrases(local)
  } catch {
    /* 坏数据：旧键已删，静默 */
  }
}

function togglePhrases(): void {
  phrasesOpen.value = !phrasesOpen.value
  if (phrasesOpen.value) {
    emojiOpen.value = false
    phraseInput.value = ''
  }
}

function addPhrase(): void {
  const v = phraseInput.value.trim()
  if (!v || quickPhrases.value.includes(v) || quickPhrases.value.length >= QUICK_PHRASES_MAX) return
  matrix.saveQuickPhrases([...quickPhrases.value, v])
  phraseInput.value = ''
}

function removePhrase(i: number): void {
  matrix.saveQuickPhrases(quickPhrases.value.filter((_, idx) => idx !== i))
}

/** 点击常用语：插入光标处并收起面板 */
function insertPhrase(phrase: string): void {
  const el = textareaRef.value
  if (!el) {
    text.value += phrase
  } else {
    const start = el.selectionStart ?? text.value.length
    const end = el.selectionEnd ?? start
    text.value = text.value.slice(0, start) + phrase + text.value.slice(end)
    void nextTick(() => {
      el.focus()
      const pos = start + phrase.length
      el.setSelectionRange(pos, pos)
    })
  }
  onInput()
  phrasesOpen.value = false
}

/** 在光标处插入 emoji；面板保持打开，便于连续选择 */
function insertEmoji(emoji: string): void {
  const el = textareaRef.value
  if (!el) {
    text.value += emoji
  } else {
    const start = el.selectionStart ?? text.value.length
    const end = el.selectionEnd ?? start
    text.value = text.value.slice(0, start) + emoji + text.value.slice(end)
    void nextTick(() => {
      el.focus()
      const pos = start + emoji.length
      el.setSelectionRange(pos, pos)
    })
  }
  onInput()
}

/** 读取图片 Blob 的原始尺寸（失败回退 256 方图） */
async function blobImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { width: img.naturalWidth, height: img.naturalHeight }
  } catch {
    return { width: 256, height: 256 }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 点击动态表情：首帧截图以 m.sticker 发出（其他客户端可见静态图），本站解析标记播放动画 */
async function sendLottie(face: LottieFaceEntry): Promise<void> {
  if (uploading.value) return
  uploading.value = true
  // 点击即收面板，上传/发送在后台继续（进度条在输入栏显示）
  emojiOpen.value = false
  uploadName.value = '动态表情'
  uploadError.value = ''
  uploadProgress.value = -1
  try {
    const marker = lottieMark(face.name)
    const poster = await renderLottiePoster(face.name)
    if (poster) {
      await matrix.sendStickerEvent(props.room.roomId, {
        body: marker,
        blob: poster,
        filename: `${face.name}.png`,
        mimetype: 'image/png',
        width: 256,
        height: 256,
      })
    } else {
      // 首帧截图失败：退回纯文本标记（仅本站可看）
      await matrix.sendMessage(props.room.roomId, marker)
    }
  } catch {
    uploadError.value = '表情发送失败，请重试'
  } finally {
    uploading.value = false
  }
}

/** 点击静态贴纸：原图以 m.sticker 发出（其他客户端直接显示图片），本站解析标记渲染 */
async function sendSticker(id: string): Promise<void> {
  if (uploading.value) return
  uploading.value = true
  // 点击即收面板，取图/上传/发送在后台继续（进度条在输入栏显示）
  emojiOpen.value = false
  uploadName.value = '贴纸'
  uploadError.value = ''
  uploadProgress.value = -1
  try {
    const url = stickerUrl(id)
    if (url) {
      const resp = await fetch(url)
      const blob = await resp.blob()
      const dims = await blobImageSize(blob)
      const ext = blob.type === 'image/gif' ? 'gif' : blob.type === 'image/png' ? 'png' : 'webp'
      await matrix.sendStickerEvent(props.room.roomId, {
        body: stickerMark(id),
        blob,
        filename: `${id.split('/').pop() ?? id}.${ext}`,
        mimetype: blob.type || 'image/webp',
        width: dims.width,
        height: dims.height,
      })
    } else {
      await matrix.sendMessage(props.room.roomId, stickerMark(id))
    }
  } catch {
    uploadError.value = '贴纸发送失败，请重试'
  } finally {
    uploading.value = false
  }
}

// ---------- 定时发送（MSC4140） ----------

/** 发起投票（m.poll.start） */
const pollOpen = ref(false)

const scheduleOpen = ref(false)
const scheduleAt = ref('')
const scheduleError = ref('')
const scheduling = ref(false)

/** 编辑/回复/带附件状态下不提供定时（定时只支持纯文本消息） */
const scheduleAvailable = computed(
  () =>
    matrix.scheduledMessagesEnabled.value &&
    !props.editing &&
    !props.replyTo &&
    attachments.value.length === 0,
)

/** datetime-local 输入框的 min/max（秒级精度即可） */
function toLocalInput(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function toggleSchedule(): void {
  scheduleOpen.value = !scheduleOpen.value
  if (scheduleOpen.value) {
    // 默认 1 小时后
    scheduleAt.value = toLocalInput(Date.now() + 60 * 60 * 1000)
    scheduleError.value = ''
  }
}

/** 快捷选项：1 分钟 / 10 分钟 / 半小时 / 1 小时 / 3 小时 / 明早 9 点 */
const schedulePresets: { label: string; delayMs: number }[] = [
  { label: '1 分钟后', delayMs: 60 * 1000 },
  { label: '10 分钟后', delayMs: 10 * 60 * 1000 },
  { label: '半小时后', delayMs: 30 * 60 * 1000 },
  { label: '1 小时后', delayMs: 60 * 60 * 1000 },
  { label: '3 小时后', delayMs: 3 * 60 * 60 * 1000 },
]

function pickTomorrowMorning(): void {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  scheduleAt.value = toLocalInput(d.getTime())
  scheduleError.value = ''
}

async function doSchedule(): Promise<void> {
  const body = text.value.trim()
  if (!body) return
  const ts = new Date(scheduleAt.value).getTime()
  if (!Number.isFinite(ts)) {
    scheduleError.value = '请选择一个发送时间'
    return
  }
  const delay = ts - Date.now()
  if (delay <= 0) {
    scheduleError.value = '发送时间已经过去了'
    return
  }
  if (delay > matrix.maxScheduleDelayMs.value) {
    scheduleError.value = `最多只能定时 ${Math.floor(matrix.maxScheduleDelayMs.value / 3600000)} 小时`
    return
  }
  scheduling.value = true
  scheduleError.value = ''
  try {
    await matrix.scheduleMessage(props.room.roomId, body, delay)
    text.value = ''
    stopTyping()
    matrix.clearRoomDraft(props.room.roomId)
    await nextTick(autoResize)
    scheduleOpen.value = false
  } catch {
    scheduleError.value = '定时失败，请稍后重试'
  } finally {
    scheduling.value = false
  }
}

onBeforeUnmount(() => {
  // 卸载前把未发送的文字存为云端草稿（编辑历史消息的内容不算草稿）
  if (!props.editing) matrix.saveRoomDraft(props.room.roomId, text.value)
  stopTyping()
  clearAttachments()
})
</script>

<template>
  <div class="border-t border-line/60 bg-paper-card/60 p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
    <!-- 宽度跟随「聊天区宽度」设置，与消息列表同宽 -->
    <div class="mx-auto w-full" :style="{ maxWidth: `${chatWidth}px` }">
      <!-- @room 全员提醒确认条：再次发送才真正发出 -->
      <div
        v-if="atRoomConfirm"
        class="mb-2 flex items-center gap-2 rounded-2xl border border-washi-yellow/70 bg-washi-yellow/20 px-3 py-1.5"
      >
        <Megaphone class="size-4 shrink-0 text-ink" />
        <span class="min-w-0 flex-1 text-xs leading-relaxed text-ink">
          这条消息将 @room 提醒全体 {{ joinedMemberCount }} 名成员，
          <span class="font-medium">再按一次 Enter（或点发送）确认发出</span>
        </span>
        <button
          type="button"
          class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark/60 hover:text-ink"
          aria-label="取消 @room 全员提醒"
          @click="atRoomConfirm = false"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 回复横幅 -->
      <div
        v-if="replyTo"
        class="mb-2 flex items-center gap-2 rounded-2xl border-l-4 border-accent bg-paper-dark/70 px-3 py-1.5"
      >
        <Reply class="size-4 shrink-0 text-accent" />
        <span class="min-w-0 flex-1">
          <span class="block font-hand text-xs text-accent">
            {{ replyQuote ? '引用' : '回复' }} {{ matrix.senderDisplayNameOf(room, replyTo) }}
          </span>
          <span v-if="replyQuote" class="mt-0.5 inline-block rounded bg-washi-yellow/50 px-1 py-px text-[10px] leading-tight text-ink">
            划选片段
          </span>
          <span class="block truncate text-xs text-ink-soft">
            {{ replyQuote ?? matrix.replySnippetOf(replyTo) }}
          </span>
        </span>
        <button
          type="button"
          class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
          aria-label="取消回复"
          @click="emit('cancel-reply')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 编辑横幅 -->
      <div
        v-if="editing"
        class="mb-2 flex items-center gap-2 rounded-2xl border-l-4 border-washi-blue bg-paper-dark/70 px-3 py-1.5"
      >
        <Pencil class="size-4 shrink-0 text-accent" />
        <span class="min-w-0 flex-1">
          <span class="block font-hand text-xs text-ink">正在编辑消息</span>
          <span class="block truncate text-xs text-ink-soft">
            {{ stripReplyFallback(messageBodyOf(editing)) }}
          </span>
        </span>
        <button
          type="button"
          class="grid size-7 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark"
          aria-label="取消编辑"
          @click="emit('cancel-edit')"
        >
          <X class="size-4" />
        </button>
      </div>

      <!-- 上传 / 录音状态 -->
      <div
        v-if="uploading || uploadError || oversizeError || recordError"
        class="mb-2 flex items-center gap-2 rounded-2xl bg-paper-dark/70 px-3 py-1.5 font-hand text-xs"
        :class="uploadError || oversizeError || recordError ? 'text-red-400' : 'text-ink-soft'"
      >
        <LoaderCircle v-if="uploading" class="size-4 shrink-0 animate-spin" />
        <FileUp v-else class="size-4 shrink-0" />
        <span class="min-w-0 flex-1 truncate">{{ uploadError || oversizeError || recordError || `正在发送「${uploadName}」${uploading && uploadProgress >= 0 ? `（${uploadProgress}%）` : ''}…` }}</span>
        <button
          v-if="!uploading && (uploadError || oversizeError || recordError)"
          type="button"
          class="grid size-6 shrink-0 place-items-center rounded-full transition-colors hover:bg-paper-card hover:text-ink"
          aria-label="关闭提示"
          @click="uploadError = ''; oversizeError = ''; recordError = ''"
        >
          <X class="size-3.5" />
        </button>
      </div>

      <!-- 上传进度条：仅文件上传阶段（uploadProgress >= 0）显示 -->
      <div v-if="uploading && uploadProgress >= 0" class="mb-2 flex items-center gap-2" aria-hidden="true">
        <div class="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-paper-dark">
          <div
            class="h-full rounded-full bg-gradient-to-r from-accent to-washi-pink transition-[width] duration-150"
            :style="{ width: `${uploadProgress}%` }"
          ></div>
        </div>
      </div>

      <!-- 待发附件预览：随文字一起发送 -->
      <div v-if="attachments.length > 0" class="mb-2 flex flex-wrap gap-2">
        <div
          v-for="(att, i) in attachments"
          :key="`${att.file.name}-${att.file.size}-${i}`"
          class="relative flex items-center gap-2 rounded-2xl border border-line/60 bg-paper-card px-2 py-1.5 shadow-tape"
        >
          <img
            v-if="att.previewUrl"
            :src="att.previewUrl"
            :alt="att.file.name"
            class="size-9 shrink-0 rounded-lg object-cover"
          />
          <span
            v-else
            class="grid size-9 shrink-0 place-items-center rounded-lg bg-paper-dark text-ink-soft"
          >
            <FileText class="size-4" />
          </span>
          <span class="min-w-0 max-w-36">
            <span class="block truncate text-xs text-ink">{{ att.file.name }}</span>
            <span class="block text-[10px] text-ink-soft">
              {{ formatBytes((att.asOriginal && att.originalFile ? att.originalFile : att.file).size) }}
            </span>
          </span>
          <button
            v-if="att.originalFile"
            type="button"
            class="shrink-0 rounded-full border px-2 py-0.5 font-hand text-[11px] transition-colors"
            :class="att.asOriginal
              ? 'border-washi-yellow/80 bg-washi-yellow/40 text-ink shadow-tape'
              : 'border-line/70 text-ink-soft hover:bg-paper-dark hover:text-ink'"
            :title="att.asOriginal
              ? '当前发送原图（不压缩），点回智能压缩'
              : `已智能压缩为 ${formatBytes(att.file.size)}，点击改发原图`"
            @click="toggleOriginal(i)"
          >
            原图
          </button>
          <button
            type="button"
            class="grid size-5 shrink-0 place-items-center rounded-full bg-paper-dark text-ink-soft transition-colors hover:text-red-400"
            aria-label="移除附件"
            title="移除附件"
            @click="removeAttachment(i)"
          >
            <X class="size-3" />
          </button>
        </div>
      </div>

      <!-- 输入区：多行输入框 + 底部工具行（左：附件/定时，右：字数 + 发送） -->
      <div class="relative">
        <!-- 斜杠命令浮层：/ 开头时提示可用命令 -->
        <div
          v-if="slashOpen && slashCandidates.length > 0"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-56 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in slashCandidates"
            :key="c.cmd"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === slashIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            @mousedown.prevent
            @click="pickSlash(c, textareaRef)"
          >
            <span
              class="shrink-0 rounded-lg bg-washi-blue/30 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink"
            >
              {{ c.cmd }}
            </span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs text-ink">{{ c.desc }}</span>
              <span class="block truncate text-[10px] text-ink-soft">{{ c.usage }}</span>
            </span>
          </button>
          <p class="border-t border-line/60 px-2.5 pb-0.5 pt-1.5 text-[10px] text-ink-soft">
            ↑↓ 选择 · Enter/Tab 补全 · Esc 关闭
          </p>
        </div>
        <!-- @ 提及浮层：@room + 成员列表 -->
        <div
          v-if="mentionOpen && mentionCandidates.length > 0"
          ref="mentionListEl"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-56 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in mentionCandidates"
            :key="c.kind === 'room' ? 'room' : c.userId"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === mentionIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            :data-active="i === mentionIndex"
            @mouseenter="hoverMention(i)"
            @mousedown.prevent
            @click="pickMention(c, textareaRef)"
          >
            <span
              v-if="c.kind === 'room'"
              class="grid size-7 shrink-0 place-items-center rounded-full bg-washi-yellow/40 text-ink"
            >
              <AtSign class="size-3.5" />
            </span>
            <UserAvatar
              v-else
              :name="c.name"
              :seed="c.userId"
              :mxc="room.members.get(c.userId)?.avatarMxc"
              :size="28"
            />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-xs font-medium text-ink">{{
                c.kind === 'room' ? '@room' : c.name
              }}</span>
              <span v-if="c.kind === 'user'" class="block truncate text-[10px] text-ink-soft">{{
                c.userId
              }}</span>
              <span v-else class="block text-[10px] text-ink-soft">提醒房间里的所有人</span>
            </span>
          </button>
          <p
            v-if="mentionTotal > mentionCandidates.length"
            class="border-t border-line/60 px-2.5 pb-0.5 pt-1.5 text-[11px] text-ink-soft"
          >
            已显示前 {{ mentionCandidates.length }} 项（共 {{ mentionTotal }} 项匹配），
            继续输入可精确过滤
          </p>
        </div>
        <!-- 冒号快捷表情浮层：:name → emoji -->
        <div
          v-if="colonOpen && colonCandidates.length > 0"
          class="absolute bottom-full left-0 right-0 z-30 mb-1 max-h-56 overflow-y-auto rounded-2xl border border-line/70 bg-paper-card p-1.5 shadow-tape"
        >
          <button
            v-for="(c, i) in colonCandidates"
            :key="c.name"
            type="button"
            class="flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors"
            :class="i === colonIndex ? 'bg-paper-dark' : 'hover:bg-paper-dark/60'"
            :data-active="i === colonIndex"
            @mouseenter="hoverColon(i)"
            @mousedown.prevent
            @click="pickColon(textareaRef)"
          >
            <span class="w-6 shrink-0 text-center text-xl leading-none">{{ c.emoji }}</span>
            <span class="min-w-0 flex-1 truncate font-mono text-[11px] text-ink">:{{ c.name }}:</span>
          </button>
          <p class="border-t border-line/60 px-2.5 pb-0.5 pt-1.5 text-[10px] text-ink-soft">
            ↑↓ 选择 · Enter/Tab 插入 · Esc 关闭
          </p>
        </div>
        <div
          class="relative rounded-3xl border border-line/70 bg-paper-card px-3.5 pb-2 pt-2.5 shadow-tape transition-colors focus-within:border-accent/60"
        >
          <!-- 格式化工具条：B / I / 删除线 / 代码 / 链接 / 引用 / 列表（包裹选中文本） -->
          <div
            v-if="formatOpen && !recording"
            class="mb-1.5 flex items-center gap-0.5 border-b border-line/40 pb-1.5"
            role="toolbar"
            aria-label="文字格式"
          >
            <button
              v-for="act in FORMAT_ACTIONS"
              :key="act.kind"
              type="button"
              class="grid size-7 place-items-center rounded-lg text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent"
              :title="act.title"
              :aria-label="act.title"
              @mousedown.prevent
              @click="applyFormat(act.kind)"
            >
              <component :is="act.icon" class="size-3.5" />
            </button>
            <span class="ml-1 font-hand text-[10px] text-ink-soft/70">选中文字再点效果更佳</span>
          </div>
          <!-- 录音中：覆盖输入区，取消 / 发送二选一 -->
          <div
            v-if="recording"
            class="absolute inset-0 z-10 flex items-center gap-2.5 rounded-3xl border border-red-300/50 bg-paper-card px-4 shadow-tape"
            role="status"
            aria-label="录音中"
          >
            <span class="size-2.5 shrink-0 animate-pulse rounded-full bg-red-500"></span>
            <span class="shrink-0 font-hand text-sm tabular-nums text-ink">{{ recordClock }}</span>
            <span class="min-w-0 flex-1 truncate text-xs text-ink-soft">
              录音中…最长 3 分钟，Esc 取消
            </span>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
              aria-label="取消录音"
              title="取消录音"
              @click="cancelRecording()"
            >
              <X class="size-4" />
            </button>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full bg-accent/90 text-white transition-transform hover:scale-105 active:scale-95"
              aria-label="发送语音"
              title="发送语音"
              @click="sendRecording()"
            >
              <Send class="size-3.5" />
            </button>
          </div>
          <textarea
            ref="textareaRef"
            v-model="text"
            rows="2"
            :placeholder="editing ? '修改内容，Enter 保存…' : replyTo ? '写下回复，Enter 发送…' : placeholderHint"
            class="max-h-40 w-full resize-none bg-transparent text-sm leading-relaxed text-ink outline-none placeholder:text-ink-soft/60"
            @input="onInput"
            @keydown="onKeydown"
            @paste="onPaste"
            @blur="onBlur"
          ></textarea>
          <!-- 底部工具行 -->
          <div class="mt-1 flex items-center gap-1">
            <input
              ref="fileInput"
              type="file"
              multiple
              class="hidden"
              aria-label="选择附件"
              @change="onFilesChosen"
            />
            <input
              ref="imageInput"
              type="file"
              accept="image/*"
              multiple
              class="hidden"
              aria-label="选择图片"
              @change="onFilesChosen"
            />
            <!-- 文字格式：展开 / 收起 markdown 快捷工具条 -->
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full transition-colors"
              :class="
                formatOpen
                  ? 'bg-paper-dark text-accent'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
              "
              :aria-pressed="formatOpen"
              aria-label="文字格式"
              title="文字格式"
              @click="formatOpen = !formatOpen"
            >
              <Bold class="size-4" />
            </button>
            <!-- 快捷常用语：弹面板管理并插入光标处 -->
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                phrasesOpen
                  ? 'bg-paper-dark text-accent'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
              "
              :disabled="!!editing"
              aria-label="常用语"
              title="快捷常用语"
              @click="togglePhrases"
            >
              <Zap class="size-4" />
            </button>
            <!-- 表情包：弹面板选择，插入光标处 -->
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full transition-colors"
              :class="
                emojiOpen
                  ? 'bg-paper-dark text-accent'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
              "
              aria-label="表情"
              title="选择表情"
              @click="toggleEmoji"
            >
              <Smile class="size-4" />
            </button>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="uploading || !!editing"
              aria-label="发送图片"
              title="发送图片"
              @click="imageInput?.click()"
            >
              <ImageIcon class="size-4" />
            </button>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="uploading || !!editing"
              aria-label="添加附件"
              title="添加附件（图片/视频/文件，随文字一起发送）"
              @click="fileInput?.click()"
            >
              <Paperclip class="size-4" />
            </button>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="!micSupported || uploading || !!editing"
              aria-label="录制语音"
              :title="micSupported ? '录一段语音发送' : '当前浏览器不支持录音'"
              @click="startRecording()"
            >
              <Mic class="size-4" />
            </button>
            <button
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-accent disabled:cursor-not-allowed disabled:opacity-40"
              :disabled="uploading || !!editing"
              aria-label="发起投票"
              title="发起投票"
              @click="pollOpen = true"
            >
              <BarChart3 class="size-4" />
            </button>
            <button
              v-if="scheduleAvailable"
              type="button"
              class="grid size-8 shrink-0 place-items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-40"
              :class="
                scheduleOpen
                  ? 'bg-paper-dark text-accent'
                  : 'text-ink-soft hover:bg-paper-dark hover:text-accent'
              "
              :disabled="uploading"
              aria-label="定时发送"
              title="定时发送"
              @click="toggleSchedule"
            >
              <Clock class="size-4" />
            </button>
            <!-- 字数统计 -->
            <span class="ml-auto font-hand text-[11px] tabular-nums text-ink-soft/70">
              {{ text.length }} 字
            </span>
            <!-- 发送：图标 + 文字 -->
            <button
              type="button"
              class="ml-1.5 inline-flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-accent to-washi-pink px-4 py-1.5 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
              :disabled="(!text.trim() && attachments.length === 0) || uploading"
              aria-label="发送"
              title="发送"
              @click="send()"
            >
              <Send class="size-3.5" />
              发送
            </button>
          </div>
        </div>

        <!-- 常用语面板：列表点击插入光标处；底部输入框管理（添加/删除） -->
        <transition name="fade-up">
          <div
            v-if="phrasesOpen"
            class="absolute bottom-full left-0 z-20 mb-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-line/70 bg-paper-card p-3 shadow-card"
          >
            <div class="mb-2 flex items-center gap-2 font-hand text-xs text-ink">
              <Zap class="size-4 shrink-0 text-accent" />
              <span class="min-w-0 flex-1">常用语：点击插入到光标处</span>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="关闭常用语面板"
                @click="phrasesOpen = false"
              >
                <X class="size-3.5" />
              </button>
            </div>
            <!-- 常用语列表 -->
            <div v-if="quickPhrases.length > 0" class="mb-2 flex max-h-40 flex-col gap-1 overflow-y-auto">
              <div
                v-for="(p, i) in quickPhrases"
                :key="`${i}-${p}`"
                class="group flex items-center gap-1.5 rounded-xl px-2 py-1.5 transition-colors hover:bg-paper-dark/70"
              >
                <button
                  type="button"
                  class="min-w-0 flex-1 truncate text-left text-xs text-ink"
                  :title="p"
                  @click="insertPhrase(p)"
                >
                  {{ p }}
                </button>
                <button
                  type="button"
                  class="grid size-5 shrink-0 place-items-center rounded-full text-ink-soft opacity-0 transition-all hover:bg-paper-card hover:text-red-400 group-hover:opacity-100"
                  :aria-label="`删除常用语：${p}`"
                  @click="removePhrase(i)"
                >
                  <X class="size-3" />
                </button>
              </div>
            </div>
            <p v-else class="mb-2 font-hand text-[11px] text-ink-soft">
              还没有常用语，在下面添加一句吧（最多 30 条，保存在本机）
            </p>
            <!-- 添加常用语 -->
            <div class="flex items-center gap-1.5">
              <input
                v-model="phraseInput"
                type="text"
                class="min-w-0 flex-1 rounded-full border border-line/70 bg-paper/60 px-3 py-1.5 text-xs text-ink outline-none transition-colors focus:border-accent/60"
                placeholder="输入常用语，回车添加"
                maxlength="200"
                @keydown.enter.prevent="addPhrase()"
              />
              <button
                type="button"
                class="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
                :disabled="!phraseInput.trim()"
                aria-label="添加常用语"
                @click="addPhrase()"
              >
                <Plus class="size-3.5" />
              </button>
            </div>
          </div>
        </transition>

        <!-- 表情面板：分类页签 + 网格，emoji 插入到光标处、贴纸点击立即发送 -->
        <transition name="fade-up">
          <div
            v-if="emojiOpen"
            class="absolute bottom-full left-0 z-20 mb-2 w-96 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-line/70 bg-paper-card p-3 shadow-card"
          >
            <div class="mb-2 flex items-center gap-2 font-hand text-xs text-ink">
              <Smile class="size-4 shrink-0 text-accent" />
              <span class="min-w-0 flex-1">
                {{
                  activeTab.kind === 'my'
                    ? '我的贴纸：点击发送，右上角管理'
                    : activeTab.kind === 'emoji'
                      ? '选择表情，插入到光标处'
                      : activeTab.kind === 'sticker'
                        ? '点击贴纸，立即发送'
                        : '点击动态表情，立即发送'
                }}
              </span>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink"
                aria-label="关闭表情面板"
                @click="emojiOpen = false"
              >
                <X class="size-3.5" />
              </button>
            </div>
            <!-- 分类页签：贴纸分类 + emoji 分类，隐藏滚动条，左右箭头常驻切换 -->
            <div class="mb-2 flex items-center gap-1">
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
                :disabled="tabsAtStart"
                aria-label="向左切换分类"
                @click="scrollTabs(-1)"
              >
                <ChevronLeft class="size-3.5" />
              </button>
              <div
                ref="tabsRef"
                class="tabs-scroll flex min-w-0 flex-1 gap-1 overflow-x-auto scroll-smooth"
                @scroll.passive="updateTabsScrollState"
              >
                <button
                  v-for="(tab, i) in panelTabs"
                  :key="`${tab.kind}-${i}`"
                  type="button"
                  class="shrink-0 rounded-full px-2.5 py-1 font-hand text-[11px] transition-colors"
                  :class="
                    emojiCategory === i ? 'bg-accent/20 text-ink' : 'text-ink-soft hover:bg-paper-dark'
                  "
                  @click="emojiCategory = i"
                >
                  {{ tabLabel(tab) }}
                </button>
              </div>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:opacity-30 disabled:hover:bg-transparent"
                :disabled="tabsAtEnd"
                aria-label="向右切换分类"
                @click="scrollTabs(1)"
              >
                <ChevronRight class="size-3.5" />
              </button>
            </div>
            <!-- emoji 网格：固定高度，点击插入，面板保持打开 -->
            <div
              v-if="activeTab.kind === 'emoji'"
              class="grid-scroll grid h-60 grid-cols-8 content-start gap-0.5 overflow-y-auto"
            >
              <button
                v-for="(e, i) in emojiList"
                :key="i"
                type="button"
                class="grid size-8 place-items-center rounded-lg text-lg leading-none transition-transform hover:scale-125 hover:bg-paper-dark disabled:pointer-events-none disabled:opacity-30 disabled:hover:scale-100"
                :disabled="!activeTabEnabled"
                @click="insertEmoji(e)"
              >
                {{ e }}
              </button>
            </div>
            <!-- 静态贴纸网格（QQ/微信等图片表情包）：图片直显，点击立即发送；dense 分类用 8 列小格 -->
            <div
              v-else-if="activeTab.kind === 'sticker'"
              class="grid-scroll grid h-60 content-start overflow-y-auto pr-0.5"
              :class="activeTab.dense ? 'grid-cols-8 gap-0.5' : 'grid-cols-4 gap-2'"
            >
              <button
                v-for="face in activeTab.stickers"
                :key="face.id"
                type="button"
                class="grid w-full place-items-center rounded-xl p-0.5 transition-transform hover:scale-110 hover:bg-paper-dark disabled:cursor-wait disabled:opacity-40 disabled:hover:scale-100"
                :aria-label="face.label"
                :title="face.label"
                :disabled="uploading || !activeTabEnabled"
                @click="sendSticker(face.id)"
              >
                <!-- 高度固定、宽度随列宽自适应（max-w-full）：格子不会超出容器宽，杜绝横向滚动条 -->
                <img
                  :src="stickerUrl(face.id) ?? ''"
                  :alt="face.label"
                  class="object-contain"
                  :class="activeTab.dense ? 'h-10 max-w-full' : 'h-20 max-w-full p-1'"
                  loading="lazy"
                  draggable="false"
                />
              </button>
            </div>
            <!-- 动态表情网格：Lottie 实时渲染，滚动分页挂载，点击立即发送 -->
            <div
              v-else-if="isLottieTab"
              ref="lottieGridRef"
              class="grid-scroll grid h-60 grid-cols-7 content-start gap-2 overflow-y-auto pr-0.5"
              @scroll="onLottieScroll"
            >
              <button
                v-for="face in lottieShown"
                :key="face.name"
                type="button"
                class="grid place-items-center rounded-xl transition-transform hover:scale-110 hover:bg-paper-dark disabled:cursor-wait disabled:opacity-40 disabled:hover:scale-100"
                :aria-label="face.label"
                :title="face.label"
                :disabled="uploading || !activeTabEnabled"
                @click="sendLottie(face)"
              >
                <LottieThumb :name="face.name" :size="44" />
              </button>
            </div>
            <!-- 我的贴纸：个人自定义贴纸（云同步），点击发送，悬浮删除，尾格虚线上传 -->
            <div v-else-if="activeTab.kind === 'my'" class="flex flex-col">
              <p v-if="myStickerError" class="mb-1.5 font-hand text-[11px] text-red-400">
                {{ myStickerError }}
              </p>
              <!-- 与其它分类同高（h-60）；pr-1.5 给悬浮删除按钮的 -right-1 外凸留位，不撑出横向滚动条 -->
              <div class="grid-scroll grid h-60 grid-cols-4 content-start gap-2 overflow-y-auto pr-1.5">
                <div
                  v-for="entry in matrix.myStickers.value"
                  :key="entry.mxc"
                  class="group/my relative"
                >
                  <button
                    type="button"
                    class="grid w-full place-items-center rounded-xl p-0.5 transition-transform hover:scale-110 hover:bg-paper-dark disabled:cursor-wait disabled:opacity-40 disabled:hover:scale-100"
                    :aria-label="entry.name"
                    :title="entry.name"
                    :disabled="uploading || myStickerBusy"
                    @click="sendMyStickerAt(entry)"
                  >
                    <img
                      :src="myThumbs.get(entry.mxc) ?? ''"
                      :alt="entry.name"
                      class="h-20 max-w-full p-1 object-contain"
                      loading="lazy"
                      draggable="false"
                    />
                  </button>
                  <button
                    type="button"
                    class="absolute -right-1 -top-1 grid size-5 place-items-center rounded-full border border-line/60 bg-paper-card text-ink-soft opacity-0 shadow-card transition-opacity hover:text-red-400 focus-visible:opacity-100 group-hover/my:opacity-100"
                    :aria-label="`删除贴纸 ${entry.name}`"
                    title="删除这个贴纸"
                    :disabled="myStickerBusy"
                    @click="removeMyStickerAt(entry.mxc)"
                  >
                    <X class="size-3" />
                  </button>
                </div>
                <!-- 上传格：虚线边框，+ 号与当前/上限张数，点开文件选择 -->
                <button
                  type="button"
                  class="grid w-full place-items-center rounded-xl border border-dashed border-line/80 p-0.5 transition-colors hover:border-accent/60 hover:bg-paper-dark hover:text-accent disabled:cursor-wait disabled:opacity-60"
                  :aria-label="`上传贴纸（已 ${matrix.myStickers.value.length}/60 张）`"
                  title="上传贴纸"
                  :disabled="myStickerBusy"
                  @click="myStickerInput?.click()"
                >
                  <span class="grid h-20 w-full place-items-center p-1">
                    <span class="flex flex-col items-center gap-1">
                      <LoaderCircle v-if="myStickerBusy" class="size-5 animate-spin" />
                      <Plus v-else class="size-5" />
                      <span class="font-hand text-[10px] leading-none text-ink-soft">
                        {{ matrix.myStickers.value.length }}/60
                      </span>
                    </span>
                  </span>
                </button>
              </div>
              <input
                ref="myStickerInput"
                type="file"
                accept="image/*"
                class="hidden"
                @change="onMyStickerPicked"
              />
            </div>
          </div>
        </transition>

        <!-- 定时发送弹出面板（MSC4140） -->
        <transition name="fade-up">
          <div
            v-if="scheduleOpen"
            class="absolute bottom-full left-0 z-20 mb-2 w-80 max-w-[calc(100vw-1.5rem)] rounded-2xl border border-line/70 bg-paper-card p-3 shadow-card"
          >
            <div class="mb-2 flex items-center gap-2 font-hand text-xs text-ink">
              <CalendarClock class="size-4 shrink-0 text-accent" />
              <span class="min-w-0 flex-1">定时发送：到点后由服务器自动发出</span>
              <button
                type="button"
                class="grid size-6 shrink-0 place-items-center rounded-full text-ink-soft transition-colors hover:bg-paper-dark hover:text-ink disabled:cursor-wait disabled:opacity-40"
                aria-label="关闭定时面板"
                :disabled="scheduling"
                @click="scheduleOpen = false"
              >
                <X class="size-3.5" />
              </button>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              <button
                v-for="preset in schedulePresets"
                :key="preset.label"
                type="button"
                class="rounded-full border border-line/60 bg-paper-dark/60 px-2.5 py-1 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:bg-paper-card hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="scheduling"
                @click="scheduleAt = toLocalInput(Date.now() + preset.delayMs); scheduleError = ''"
              >
                {{ preset.label }}
              </button>
              <button
                type="button"
                class="rounded-full border border-line/60 bg-paper-dark/60 px-2.5 py-1 font-hand text-xs text-ink-soft transition-colors hover:border-accent/60 hover:bg-paper-card hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="scheduling"
                @click="pickTomorrowMorning"
              >
                明早 9 点
              </button>
            </div>
            <div class="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                v-model="scheduleAt"
                type="datetime-local"
                class="min-w-0 flex-1 rounded-xl border border-line/60 bg-paper-dark/50 px-2.5 py-1.5 font-hand text-xs text-ink outline-none focus:border-accent/60"
                :min="toLocalInput(Date.now())"
                :max="toLocalInput(Date.now() + matrix.maxScheduleDelayMs.value)"
                :disabled="scheduling"
                @change="scheduleError = ''"
              />
              <button
                type="button"
                class="flex shrink-0 items-center gap-1.5 rounded-full bg-gradient-to-br from-washi-blue to-accent px-3.5 py-1.5 font-hand text-xs text-white shadow-sticker transition-transform hover:scale-105 active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:scale-100"
                :disabled="!text.trim() || scheduling"
                @click="doSchedule()"
              >
                <LoaderCircle v-if="scheduling" class="size-3.5 animate-spin" />
                <Clock v-else class="size-3.5" />
                定时发出
              </button>
            </div>
            <p v-if="scheduleError" class="mt-1.5 font-hand text-xs text-red-400">
              {{ scheduleError }}
            </p>
          </div>
        </transition>
      </div>
    </div>

    <!-- 发起投票弹窗（m.poll.start） -->
    <CreatePollModal v-if="pollOpen" :room="room" @close="pollOpen = false" />
  </div>
</template>

<style scoped>
/* 页签栏横向滚动条彻底隐藏（Chromium + Firefox + 旧内核全兼容），滚动由左右箭头按钮承担 */
.tabs-scroll {
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.tabs-scroll::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

/* 网格纵向滚动条：细圆条、无轨道底色 */
.grid-scroll {
  scrollbar-width: thin;
  scrollbar-color: color-mix(in srgb, var(--color-ink) 18%, transparent) transparent;
}

.grid-scroll::-webkit-scrollbar {
  width: 4px;
}

.grid-scroll::-webkit-scrollbar-track {
  background: transparent;
}

.grid-scroll::-webkit-scrollbar-thumb {
  background: color-mix(in srgb, var(--color-ink) 18%, transparent);
  border-radius: 999px;
}
</style>
