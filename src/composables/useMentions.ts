/**
 * @ 提及输入辅助：输入框里键入 @ 弹出成员选择浮层（@room + 成员），
 * 选中后插入 `@昵称 ` 并记录 pill，发送时组装成 MentionDraft。
 * MessageComposer / ThreadPanel 共用。
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'
import type { ChatRoom, MentionDraft } from '../lib/matrix/types'
import { matrix } from '../lib/matrix/client'

/** 浮层候选条目 */
export interface MentionCandidate {
  kind: 'room' | 'user'
  /** 显示文本（@room / @昵称） */
  label: string
  /** user 候选的用户 ID；@room 为空串 */
  userId: string
  /** 排序用名称（成员昵称或 ID 本地名） */
  name: string
}

/** 浮层最多渲染条数（配合滚动；超出的靠继续输入过滤） */
const MAX_CANDIDATES = 100

export function useMentions(room: Ref<ChatRoom>, text: Ref<string>) {
  const open = ref(false)
  /** @ 字符在正文里的下标 */
  const start = ref(0)
  const query = ref('')
  const index = ref(0)

  /** 已选 pill：显示文本 → 用户 ID */
  const pills = ref<{ label: string; userId: string }[]>([])
  const atRoom = ref(false)

  /** @room 是否可用（power_levels.notifications.room，默认 50） */
  const canRoom = computed(() => matrix.canMentionRoom(room.value))

  /** 全量匹配候选（不截断）：@room 优先，成员按前缀/包含匹配 */
  const allCandidates = computed<MentionCandidate[]>((): MentionCandidate[] => {
    if (!open.value) return []
    const q = query.value.toLowerCase()
    const out: MentionCandidate[] = []
    if (canRoom.value && 'room'.startsWith(q)) {
      out.push({ kind: 'room', label: '@room', userId: '', name: '全体成员' })
    }
    const me = matrix.me.value
    for (const m of room.value.members.values()) {
      if (m.membership !== 'join' || m.userId === me) continue
      const name = matrix.memberName(room.value, m.userId)
      const local = m.userId.split(':')[0]
      const n = name.toLowerCase()
      const id = m.userId.toLowerCase()
      const localN = local.toLowerCase()
      if (
        q === '' ||
        n.startsWith(q) ||
        id.startsWith(q) ||
        localN.startsWith(q) ||
        n.includes(q) ||
        id.includes(q)
      ) {
        out.push({ kind: 'user', label: `@${name}`, userId: m.userId, name })
      }
    }
    // 前缀命中排前，其余按昵称稳定排序
    out.sort((a, b) => {
      const aPrefix = a.name.toLowerCase().startsWith(q) ? 0 : 1
      const bPrefix = b.name.toLowerCase().startsWith(q) ? 0 : 1
      if (aPrefix !== bPrefix) return aPrefix - bPrefix
      return a.name.localeCompare(b.name, 'zh-Hans-CN')
    })
    return out
  })

  /** 浮层实际渲染的候选（截断，配合滚动） */
  const candidates = computed(() => allCandidates.value.slice(0, MAX_CANDIDATES))

  /** 截断前的匹配总数（> 渲染数时浮层提示继续输入过滤） */
  const total = computed(() => allCandidates.value.length)

  /** 换房间 / 清空草稿时重置 */
  watch(() => room.value.roomId, reset)

  function reset(): void {
    open.value = false
    query.value = ''
    index.value = 0
    pills.value = []
    atRoom.value = false
  }

  /** 输入/光标变化后探测：光标前是「词首 @/＠ + 过滤词」则开浮层。
   *  @ 前允许任意非英文单词字符（中文、标点、空白、行首）——
   *  仅英文单词中间不触发（避免邮箱输入被误弹）。 */
  function detect(el: HTMLTextAreaElement | null): void {
    const caret = el?.selectionStart ?? -1
    if (caret < 0) {
      open.value = false
      return
    }
    const before = text.value.slice(0, caret)
    const m = /(?:^|[^A-Za-z0-9_])[@＠]([^\s]*)$/.exec(before)
    if (!m) {
      open.value = false
      return
    }
    start.value = caret - m[1].length - 1
    query.value = m[1]
    index.value = 0
    // candidates 依赖 open：先置 true 触发候选计算，无候选再收回
    open.value = true
    if (candidates.value.length === 0) close()
  }

  /** 选中候选：替换光标前的 `@过滤词`，记录 pill */
  async function pick(c: MentionCandidate, el: HTMLTextAreaElement | null): Promise<void> {
    const caret = el?.selectionStart ?? text.value.length
    const before = text.value.slice(0, start.value)
    const after = text.value.slice(caret)
    text.value = `${before}${c.label} ${after}`
    if (c.kind === 'room') {
      atRoom.value = true
    } else {
      pills.value.push({ label: c.label, userId: c.userId })
    }
    close()
    await nextTick()
    const pos = before.length + c.label.length + 1
    el?.focus()
    el?.setSelectionRange(pos, pos)
  }

  /** 外部插入成员提及（如双击头像快捷 @）：光标处插入 `@昵称 ` 并记录 pill */
  async function insertUser(userId: string, el: HTMLTextAreaElement | null): Promise<void> {
    const name = matrix.memberName(room.value, userId)
    const label = `@${name}`
    const caret = el?.selectionStart ?? text.value.length
    const before = text.value.slice(0, caret)
    const after = text.value.slice(caret)
    // 光标前不是行首/空白时补一个空格，避免粘在已有词尾
    const sep = before !== '' && !/\s$/.test(before) ? ' ' : ''
    text.value = `${before}${sep}${label} ${after}`
    pills.value.push({ label, userId })
    close()
    await nextTick()
    const pos = before.length + sep.length + label.length + 1
    el?.focus()
    el?.setSelectionRange(pos, pos)
  }

  function close(): void {
    open.value = false
    index.value = 0
  }

  /** 键盘导航：浮层开着时拦截方向键/Enter/Tab/Esc；返回 true = 已消费 */
  function onKey(e: KeyboardEvent, el: HTMLTextAreaElement | null): boolean {
    if (!open.value || candidates.value.length === 0) {
      if (e.key === 'Escape' && open.value) {
        close()
        return true
      }
      return false
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      index.value = (index.value + 1) % candidates.value.length
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      index.value = (index.value - 1 + candidates.value.length) % candidates.value.length
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      void pick(candidates.value[index.value] ?? candidates.value[0]!, el)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return true
    }
    return false
  }

  /** 发送时组装草稿：正文里已删掉的 pill 不计入 */
  function buildDraft(): MentionDraft | null {
    const body = text.value
    const kept = pills.value.filter((p) => body.includes(p.label))
    const room2 = atRoom.value && body.includes('@room')
    if (kept.length === 0 && !room2) return null
    return { pills: kept, atRoom: room2 }
  }

  /** 发送成功后清空 pill 记录 */
  function consumeDraft(): void {
    pills.value = []
    atRoom.value = false
    close()
  }

  return {
    open,
    index,
    candidates,
    total,
    canRoom,
    detect,
    pick,
    insertUser,
    close,
    onKey,
    buildDraft,
    consumeDraft,
    reset,
  }
}
