/** 时间与文案格式化、链接切分、头像配色 */
import { ref } from 'vue'

export interface TextSegment {
  type: 'text' | 'link'
  value: string
}

/** 24 小时制偏好（默认开；关闭后 formatClock 显示「上午/下午」12 小时制） */
const CLOCK_24H_KEY = 'somoe-chat-clock-24h'
export const clock24h = ref(localStorage.getItem(CLOCK_24H_KEY) !== '0')

export function setClock24h(on: boolean): void {
  clock24h.value = on
  localStorage.setItem(CLOCK_24H_KEY, on ? '1' : '0')
}

/** HH:MM（或 上午/下午 h:MM） */
export function formatClock(ts: number): string {
  const d = new Date(ts)
  const mm = String(d.getMinutes()).padStart(2, '0')
  if (clock24h.value) return `${String(d.getHours()).padStart(2, '0')}:${mm}`
  const h = d.getHours()
  const h12 = h % 12 === 0 ? 12 : h % 12
  return `${h < 12 ? '上午' : '下午'} ${h12}:${mm}`
}

/** 本地日的零点时间戳 */
export function startOfDay(ts: number): number {
  const d = new Date(ts)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** 日期分隔条：今天 / 昨天 / M月D日 / YYYY年M月D日 */
export function formatDay(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const day = startOfDay(ts)
  const today = startOfDay(now.getTime())
  if (day === today) return '今天'
  if (day === today - 86400000) return '昨天'
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

/** 房间列表用的相对时间 */
export function relativeTime(ts: number): string {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60000) return '刚刚'
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟前`
  const d = new Date(ts)
  const now = new Date()
  if (startOfDay(ts) === startOfDay(now.getTime())) return formatClock(ts)
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1}月${d.getDate()}日`
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

const AVATAR_COLORS = ['washi-pink', 'washi-yellow', 'washi-blue', 'washi-green', 'washi-purple']

/** 按 seed 稳定挑选一个和纸色作为头像底色 */
export function avatarColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i += 1) {
    h = (h * 31 + seed.charCodeAt(i)) | 0
  }
  return `var(--color-${AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length]})`
}

/** 名字首字作为头像占位字 */
export function initialOf(name: string): string {
  const n = name.trim()
  if (!n) return '?'
  return [...n][0]!.toUpperCase()
}

/** 字节数 → 可读文案（B/KB/MB/GB） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB']
  let v = bytes
  let i = -1
  do {
    v /= 1024
    i += 1
  } while (v >= 1024 && i < units.length - 1)
  return `${v >= 100 ? Math.round(v) : v.toFixed(1)} ${units[i]}`
}

const REPLY_FALLBACK_LINE_RE = /^> <@[^>\s]+> /

/** 去掉回复消息 body 里的 `> <@sender>` fallback 行（普通 `> 引用` 排版不受影响） */
export function stripReplyFallback(body: string): string {
  return body
    .split('\n')
    .filter((line) => !REPLY_FALLBACK_LINE_RE.test(line))
    .join('\n')
    .replace(/^\n+/, '')
}

/** 提取回复消息 fallback 行里的引用片段（`> <@sender> 片段` 的「片段」；无 fallback 返回 null） */
export function replyFallbackSnippet(body: string): string | null {
  // fallback 行必须是第一行；`$` 无 m 标志只匹配串尾，须先取首行再匹配（多行 body 恒失配）
  const first = body.split('\n')[0] ?? ''
  const m = first.match(/^> <@[^>\s]+> (.+)$/)
  return m ? m[1]! : null
}

/** HTML 转义（& < > " '） */
export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * 轻量 Markdown → Matrix formatted_body HTML。
 * 支持：```代码块```（可带语言标注）、`行内代码`、**粗体**、*斜体*、_斜体_、~~删除线~~、||防剧透||、
 * GFM 表格（`|表头|` + `|---|` 分隔行 + 数据行，单元格内支持行内标记）。
 * 输入不含任何标记时返回 null（调用方保持纯文本消息，不附加 formatted_body）。
 * 先抽走代码块（内部不再做其它替换），再对剩余文本逐行做行内标记替换；
 * 换行转 <br>，全 HTML 转义防注入；不用 lookbehind（Safari <16.4 不支持）。
 */
export function markdownToHtml(text: string): string | null {
  const MARK_RE =
    /```[\s\S]*?```|`[^`\n]+`|\*\*[^*\n]+?\*\*|(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])|(^|[^\w_])_([^_\s][^*\n]*?)_(?![\w_])|~~[^~\n]+?~~|\|\|[^|\n]+?\|\|/
  if (!MARK_RE.test(text) && !containsTable(text)) return null
  const out: string[] = []
  // 代码块与其余文本交替切分（split 捕获组保证代码块段以 ``` 开头结尾）；
  // 段内换行由文本段自己转 <br>，段之间不再插 <br>（边界换行已留在文本段首尾）
  for (const seg of text.split(/(```[\s\S]*?```)/g)) {
    if (seg === '') continue
    if (seg.length >= 6 && seg.startsWith('```') && seg.endsWith('```')) {
      const inner = seg.slice(3, -3)
      const nl = inner.indexOf('\n')
      const lang = nl === -1 ? '' : inner.slice(0, nl).trim()
      const code = nl === -1 ? inner : inner.slice(nl + 1)
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : ''
      out.push(`<pre><code${cls}>${escapeHtml(code)}</code></pre>`)
      continue
    }
    out.push(textSegmentToHtml(seg))
  }
  return out.join('')
}

// ---------- GFM 表格 ----------

/** 某行是否是表格分隔行（|---|:---:| 一类；只允许 | : - 与空白，至少一个 -） */
function isTableSeparator(line: string): boolean {
  const t = line.trim()
  if (!t.includes('-')) return false
  if (!/^[|:\-\s]+$/.test(t)) return false
  return t.replace(/[|\s:]/g, '').length > 0
}

/** 表格行切单元格：去首尾竖线按未转义的 | 切分；`\|` 先换占位符再还原（不用 lookbehind） */
function splitTableRow(line: string): string[] {
  let t = line.trim().replaceAll('\\|', '\u0000')
  if (t.startsWith('|')) t = t.slice(1)
  if (t.endsWith('|')) t = t.slice(0, -1)
  return t.split('|').map((c) => c.trim().replaceAll('\u0000', '|'))
}

/** 文本是否含表格（表头行 + 分隔行相邻出现），供早期返回判断 */
function containsTable(text: string): boolean {
  const lines = text.split('\n')
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1]!
    if (prev.includes('|') && isTableSeparator(lines[i]!)) return true
  }
  return false
}

/** 表格 → thead + tbody HTML；单元格走行内标记（粗体/斜体/防剧透等） */
function tableToHtml(header: string[], rows: string[][]): string {
  const th = header.map((c) => `<th>${inlineMarkdown(c)}</th>`).join('')
  const tr = rows.map((r) => `<tr>${r.map((c) => `<td>${inlineMarkdown(c)}</td>`).join('')}</tr>`).join('')
  return `<table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table>`
}

/** 非代码块文本段：逐行做行内标记；识别到的表格行组转 <table>，其余行转 <br> 连接 */
function textSegmentToHtml(seg: string): string {
  const lines = seg.split('\n')
  const out: string[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    // 表格起点：当前行含 | 且下一行是分隔行；随后连续吃掉所有含 | 的行
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      const header = splitTableRow(line)
      let j = i + 2
      const rows: string[][] = []
      while (j < lines.length && lines[j]!.includes('|')) {
        rows.push(splitTableRow(lines[j]!))
        j += 1
      }
      out.push(tableToHtml(header, rows))
      i = j
      continue
    }
    out.push(inlineMarkdown(line))
    i += 1
  }
  return out.join('<br>')
}

/** 单行行内标记替换：行内代码 → 粗体 → 斜体（* / _ 两种）→ 删除线；全 HTML 转义 */
function inlineMarkdown(line: string): string {
  const parts = line.split(/(`[^`\n]+`)/g)
  return parts
    .map((part) => {
      if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`
      }
      return escapeHtml(part)
        .replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<em>$2</em>')
        .replace(/(^|[^\w_])_([^_\s][^*\n]*?)_(?![\w_])/g, '$1<em>$2</em>')
        .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
        .replace(/\|\|([^|\n]+?)\|\|/g, '<span data-mx-spoiler>$1</span>')
    })
    .join('')
}

/** 中继消息（QQ 等桥接）转发身份前缀里携带的昵称与头像 */
export interface RelayIdentity {
  name: string
  avatar: string
}

const RELAY_PREFIX_RE =
  /^\[ID:([^\]\n]{1,64})\];\[URL:(https?:\/\/[^\s\]]{1,512})\](?:\r?\n|$)/

/** 剥离 "[ID:昵称];[URL:头像]" 中继前缀，返回剩余文本与转发身份（无前缀时 relay 为 null） */
export function stripRelayPrefix(text: string): { text: string; relay: RelayIdentity | null } {
  const match = RELAY_PREFIX_RE.exec(text)
  if (!match) return { text, relay: null }
  return {
    text: text.slice(match[0].length),
    relay: { name: match[1].trim(), avatar: match[2] },
  }
}

const URL_RE = /(https?:\/\/[^\s"'<>]+)/g

/** 把文本切成「纯文本 / 链接」片段，供模板渲染可点击链接 */
export function linkify(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  let last = 0
  for (const match of text.matchAll(URL_RE)) {
    const idx = match.index ?? 0
    if (idx > last) segments.push({ type: 'text', value: text.slice(last, idx) })
    segments.push({ type: 'link', value: match[0] })
    last = idx + match[0].length
  }
  if (last < text.length) segments.push({ type: 'text', value: text.slice(last) })
  return segments
}
