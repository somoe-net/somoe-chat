/**
 * 冒号快捷表情输入辅助（`:name` → emoji）：光标前是「行首/空白 + `:` + [a-z0-9_+-]」
 * 时弹出候选浮层；↑↓ 选择、Enter/Tab 补全、Esc 关闭；选中后把 `:xxx` 替换为
 * emoji 字符。MessageComposer / ThreadPanel 共用。
 * 检测排除常见误触：时间 12:30、链接 https:// 里的冒号（要求 `:` 前是空白或行首）。
 */
import { computed, nextTick, ref, type Ref } from 'vue'
import { EMOJI_SHORTNAMES, type EmojiShortname } from '../config/emojiShortnames'

/** 浮层最多渲染条数 */
const MAX_CANDIDATES = 8

/** 短名最大长度（超过视为普通文本，不再匹配） */
const MAX_QUERY = 24

/** 检测字符集：与 emojiShortnames 的命名规则一致 */
const NAME_CHAR = /[a-z0-9_+-]/i

export function useColonEmoji(text: Ref<string>) {
  const open = ref(false)
  /** 待替换片段 `:` 的下标 */
  const start = ref(0)
  const query = ref('')
  const index = ref(0)

  /** 候选：前缀命中排前，其次包含命中；最多 8 条 */
  const candidates = computed<EmojiShortname[]>(() => {
    if (!open.value) return []
    const q = query.value.toLowerCase()
    const prefix: EmojiShortname[] = []
    const incl: EmojiShortname[] = []
    for (const c of EMOJI_SHORTNAMES) {
      if (c.name.startsWith(q)) prefix.push(c)
      else if (c.name.includes(q)) incl.push(c)
    }
    return [...prefix, ...incl].slice(0, MAX_CANDIDATES)
  })

  function close(): void {
    open.value = false
    index.value = 0
  }

  /** 输入/光标变化时检测：命中则开浮层，否则关 */
  function detect(el: HTMLTextAreaElement | null): void {
    if (!el || el.selectionStart !== el.selectionEnd) {
      close()
      return
    }
    const caret = el.selectionStart
    if (caret <= 0) {
      close()
      return
    }
    // 从光标回扫：只允许短名字符，遇 `:` 停下，遇其他字符放弃
    let i = caret - 1
    while (i >= 0 && NAME_CHAR.test(text.value[i])) i--
    if (i < 0 || text.value[i] !== ':') {
      close()
      return
    }
    // `:` 前必须是行首或空白（排除 12:30 / https:// ）；空查询太吵，不弹
    const q = text.value.slice(i + 1, caret)
    const prev = i > 0 ? text.value[i - 1] : ''
    if ((prev && !/\s/.test(prev)) || q.length === 0 || q.length > MAX_QUERY) {
      close()
      return
    }
    start.value = i
    query.value = q.toLowerCase()
    index.value = 0
    if (candidates.value.length > 0) open.value = true
    else close()
  }

  /** 选中第 index 条：把 `:xxx`（到光标）替换为 emoji，光标落在 emoji 后 */
  function pick(el: HTMLTextAreaElement | null): void {
    const c = candidates.value[index.value]
    const from = start.value
    if (!c || !el) {
      close()
      return
    }
    const caret = el.selectionStart >= from ? el.selectionStart : text.value.length
    text.value = text.value.slice(0, from) + c.emoji + text.value.slice(caret)
    close()
    void nextTick(() => {
      el.focus()
      const pos = from + c.emoji.length
      el.setSelectionRange(pos, pos)
    })
  }

  /** 鼠标悬停同步高亮（点击前把 index 对齐） */
  function hover(i: number): void {
    index.value = i
  }

  /** 键盘导航：浮层开着时消费 ↑↓/Enter/Tab/Esc；返回 true 表示已处理 */
  function onKey(e: KeyboardEvent, el: HTMLTextAreaElement | null): boolean {
    if (!open.value || candidates.value.length === 0) return false
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const n = candidates.value.length
      index.value = e.key === 'ArrowDown' ? (index.value + 1) % n : (index.value - 1 + n) % n
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      pick(el)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return true
    }
    return false
  }

  return { open, index, candidates, detect, pick, hover, onKey, close }
}
