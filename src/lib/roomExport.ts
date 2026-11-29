/**
 * 房间聊天记录导出：模块级任务单例。
 * 任务状态与执行流程都在模块作用域——关闭房间信息抽屉（组件卸载）不影响
 * 进行中的导出，重开抽屉实时可见进度，页面其他位置（导出浮标）也能绑定。
 */
import { ref } from 'vue'
import { strToU8, zipSync } from 'fflate'
import { isRecord, readString, type MatrixEvent } from './matrix/types'
import { MatrixApiError } from './matrix/api'
import { matrix, messageBodyOf } from './matrix/client'
import { formatClock, formatDay, stripReplyFallback } from '../utils/format'

/** 导出格式：Markdown / HTML */
export type ExportFormat = 'md' | 'html'

/** 导出窗口 */
export interface ExportRange {
  startTs: number | null
  endTs: number | null
  label: string
}

/** 进行中的导出任务状态（模块单例：抽屉卸载不中断，重开实时可见） */
export const roomExport = {
  /** 任务进行中（翻页 / 下载媒体 / 打包） */
  active: ref(false),
  /** 阶段文案（'' = 翻页拉取；下载媒体 i/n；打包中…） */
  stage: ref(''),
  /** 已收集事件数 */
  progress: ref(0),
  /** 完成 / 取消 / 失败提示 */
  result: ref(''),
  /** 取消请求标记（点「取消」置位，流程各步检查后中止） */
  cancelRequested: ref(false),
  /** 勾选：同时下载媒体文件（打包为 ZIP） */
  withMedia: ref(false),
  /** 导出格式 */
  format: ref<ExportFormat>('md'),
}

/** 单个媒体文件大小上限（超过跳过，文档回退为文字标签） */
const EXPORT_MEDIA_MAX_BYTES = 200 * 1024 * 1024

/** HTML 转义（导出用） */
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 导出条目（一次遍历，MD / HTML 共用） */
interface ExportItem {
  ts: number
  day: string
  sender: string
  msgtype: string
  body: string
  mediaPath: string | undefined
  edited: boolean
}

/** 导出元信息（文档头） */
interface ExportMeta {
  title: string
  exportTime: string
  rangeLabel: string
  eventCount: number
}

/** 是否编辑版本事件（m.replace 关系；导出时并入原消息不单列） */
export function isReplaceEvent(ev: MatrixEvent): boolean {
  const rel = ev.content['m.relates_to']
  return isRecord(rel) && readString(rel['rel_type']) === 'm.replace'
}

/** 消息构成分类标签 */
function compositionLabel(msgtype: string): string {
  return msgtype === 'm.image' ? '图片'
    : msgtype === 'm.video' ? '视频'
    : msgtype === 'm.audio' ? '语音'
    : msgtype === 'm.file' ? '文件'
    : msgtype === 'm.sticker' ? '表情包'
    : '文字'
}

/** 导出统计（数据手账风） */
interface ExportStats {
  total: number
  senderCount: number
  totalChars: number
  firstTs: number | undefined
  lastTs: number | undefined
  spanDays: number
  busiestDay: { day: string; count: number } | null
  topSenders: { name: string; count: number }[]
  composition: { label: string; count: number }[]
  hourCounts: number[]
  peakHour: { hour: number; count: number } | null
}

/** 由导出条目聚合统计 */
function buildExportStats(items: ExportItem[]): ExportStats | null {
  if (items.length === 0) return null
  const senders = new Map<string, number>()
  const days = new Map<string, number>()
  const comp = new Map<string, number>()
  const hourCounts = new Array<number>(24).fill(0)
  let totalChars = 0
  let firstTs: number | undefined
  let lastTs: number | undefined
  for (const it of items) {
    senders.set(it.sender, (senders.get(it.sender) ?? 0) + 1)
    days.set(it.day, (days.get(it.day) ?? 0) + 1)
    hourCounts[new Date(it.ts).getHours()] += 1
    totalChars += it.body.length
    if (firstTs === undefined || it.ts < firstTs) firstTs = it.ts
    if (lastTs === undefined || it.ts > lastTs) lastTs = it.ts
    const key = compositionLabel(it.msgtype)
    comp.set(key, (comp.get(key) ?? 0) + 1)
  }
  let busiestDay: { day: string; count: number } | null = null
  for (const [day, count] of days) {
    if (busiestDay === null || count > busiestDay.count) busiestDay = { day, count }
  }
  let peakHour: { hour: number; count: number } | null = null
  for (let h = 0; h < 24; h++) {
    if (peakHour === null || hourCounts[h] > peakHour.count) peakHour = { hour: h, count: hourCounts[h] }
  }
  const topSenders = Array.from(senders.entries())
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 3)
  const composition = Array.from(comp.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count)
  return {
    total: items.length,
    senderCount: senders.size,
    totalChars,
    firstTs,
    lastTs,
    spanDays: firstTs !== undefined && lastTs !== undefined ? Math.round((lastTs - firstTs) / 86_400_000) + 1 : 0,
    busiestDay,
    topSenders,
    composition,
    hourCounts,
    peakHour,
  }
}

/** 媒体类消息的文字标签（导出正文前缀） */
function exportTagOf(msgtype: string): string {
  return msgtype === 'm.image' ? '[图片] '
    : msgtype === 'm.audio' ? '[语音] '
    : msgtype === 'm.video' ? '[视频] '
    : msgtype === 'm.file' ? '[文件] '
    : msgtype === 'm.sticker' ? '[表情包] '
    : ''
}

/** 渲染 Markdown 文档 */
function renderExportMd(items: ExportItem[], meta: ExportMeta, stats: ExportStats | null): string {
  const lines: string[] = []
  lines.push(`# ${meta.title} 聊天记录`)
  lines.push('')
  lines.push(`> 导出时间：${meta.exportTime} · 范围：${meta.rangeLabel} · 共 ${meta.eventCount} 条事件`)
  lines.push('')
  // 开头统计表（数据手账）
  if (stats !== null) {
    lines.push('## 数据统计')
    lines.push('')
    lines.push('| 指标 | 数值 |')
    lines.push('| --- | --- |')
    lines.push(`| 消息总数 | ${stats.total} 条 |`)
    lines.push(`| 参与人数 | ${stats.senderCount} 人 |`)
    lines.push(`| 累计字数 | ${stats.totalChars} 字 |`)
    if (stats.firstTs !== undefined && stats.lastTs !== undefined) {
      lines.push(`| 时间跨度 | ${formatDay(stats.firstTs)} ~ ${formatDay(stats.lastTs)}（${stats.spanDays} 天） |`)
    }
    if (stats.busiestDay !== null) {
      lines.push(`| 最热闹一天 | ${stats.busiestDay.day} · ${stats.busiestDay.count} 条 |`)
    }
    if (stats.topSenders.length > 0) {
      const medals = ['🥇', '🥈', '🥉']
      lines.push(`| 最活跃成员 | ${stats.topSenders.map((s, i) => `${medals[i] ?? ''} ${s.name} ${s.count} 条`).join(' · ')} |`)
    }
    if (stats.composition.length > 0) {
      lines.push(`| 消息构成 | ${stats.composition.map(c => `${c.label} ${c.count}`).join(' · ')} |`)
    }
    if (stats.peakHour !== null) {
      lines.push(`| 24 小时高峰 | ${String(stats.peakHour.hour).padStart(2, '0')} 点 · ${stats.peakHour.count} 条 |`)
    }
    lines.push('')
  }
  let currentDay = ''
  for (const it of items) {
    if (it.day !== currentDay) {
      currentDay = it.day
      lines.push('', `## ${it.day}`, '')
    }
    const head = `**${formatClock(it.ts)} ${it.sender}**：${exportTagOf(it.msgtype)}${it.body}`
    if (it.mediaPath !== undefined && (it.msgtype === 'm.image' || it.msgtype === 'm.sticker')) {
      lines.push(head)
      lines.push('')
      lines.push(`![${it.body.replace(/[\r\n[\]]/g, ' ')}](${mdRelativePath(it.mediaPath)})`)
      lines.push('')
    } else {
      const link = it.mediaPath !== undefined ? ` [打开](${mdRelativePath(it.mediaPath)})` : ''
      lines.push(`${head}${link}${it.edited ? '（已编辑）' : ''}`)
    }
  }
  return lines.join('\n')
}

/** 渲染 HTML 数据手账统计板块（开头的独有板块） */
function renderStatsHtml(stats: ExportStats): string {
  const esc = escapeHtml
  const busiest = stats.busiestDay !== null ? `${esc(stats.busiestDay.day)} · ${stats.busiestDay.count} 条` : '—'
  const medals = ['🥇', '🥈', '🥉']
  const top =
    stats.topSenders.length > 0
      ? stats.topSenders.map((s, i) => `${medals[i] ?? ''} ${esc(s.name)}（${s.count} 条）`).join('　')
      : '—'
  const comp = stats.composition.map(c => `${esc(c.label)} ${c.count}`).join(' · ')
  const peak = stats.peakHour !== null ? `${String(stats.peakHour.hour).padStart(2, '0')} 点（${stats.peakHour.count} 条）` : '—'
  const maxHour = Math.max(1, ...stats.hourCounts)
  const bars = stats.hourCounts
    .map(
      (n, h) =>
        `<div class="bar" style="height:${Math.max(3, Math.round((n / maxHour) * 100))}%" title="${String(h).padStart(2, '0')}点 ${n} 条"></div>`,
    )
    .join('')
  return `<section class="stats">
<h2>📖 数据手账</h2>
<div class="stat-grid">
  <div class="stat"><b>${stats.total}</b><span>条消息</span></div>
  <div class="stat"><b>${stats.senderCount}</b><span>位参与者</span></div>
  <div class="stat"><b>${stats.totalChars}</b><span>累计字数</span></div>
  <div class="stat"><b>${stats.spanDays}</b><span>天时间跨度</span></div>
</div>
<div class="stat-row"><span class="k">最热闹一天</span><span class="v">${busiest}</span></div>
<div class="stat-row"><span class="k">最活跃成员</span><span class="v">${top}</span></div>
<div class="stat-row"><span class="k">消息构成</span><span class="v">${esc(comp)}</span></div>
<div class="stat-row"><span class="k">24 小时高峰</span><span class="v">${peak}</span></div>
<div class="hours">
  <span class="k">24 小时分布</span>
  <div class="bars">${bars}</div>
  <div class="bar-labels"><span>0点</span><span>6点</span><span>12点</span><span>18点</span><span>23点</span></div>
</div>
</section>`
}

/** 渲染 HTML 文档（自包含单文件：内联手账风样式；媒体走相对路径引用） */
function renderExportHtml(items: ExportItem[], meta: ExportMeta, stats: ExportStats | null): string {
  const esc = escapeHtml
  const body: string[] = []
  let currentDay = ''
  for (const it of items) {
    if (it.day !== currentDay) {
      currentDay = it.day
      body.push(`<h2 class="day">${esc(it.day)}</h2>`)
    }
    const edited = it.edited ? '<span class="edited">（已编辑）</span>' : ''
    let mediaHtml = ''
    if (it.mediaPath !== undefined) {
      const src = esc(mdRelativePath(it.mediaPath))
      if (it.msgtype === 'm.image' || it.msgtype === 'm.sticker') {
        mediaHtml = `<img src="${src}" alt="${esc(it.body)}" loading="lazy">`
      } else if (it.msgtype === 'm.video') {
        mediaHtml = `<video src="${src}" controls preload="metadata"></video>`
      } else if (it.msgtype === 'm.audio') {
        mediaHtml = `<audio src="${src}" controls preload="metadata"></audio>`
      } else {
        mediaHtml = `<a class="file" href="${src}">📄 ${esc(it.body)}</a>`
      }
    }
    const line = `<div class="line"><span class="time">${formatClock(it.ts)}</span> <b>${esc(it.sender)}</b>：${exportTagOf(it.msgtype)}${esc(it.body)}${edited}</div>`
    body.push(`<div class="msg">${line}${mediaHtml}</div>`)
  }
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(meta.title)} 聊天记录</title>
<style>
* { box-sizing: border-box }
body { margin: 0; background: #f6f1e7; color: #3a332a; font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif }
main { max-width: 46rem; margin: 0 auto; padding: 2rem 1.2rem 4rem }
h1 { font-size: 1.5rem; margin: 0 0 .3rem }
p.meta { color: #8a8071; font-size: .8rem; margin: 0 0 2rem }
h2.day { font-size: 1rem; color: #6f6555; border-bottom: 2px dashed #d8cfbd; padding: .3rem 0; margin: 2.2rem 0 1rem; position: sticky; top: 0; background: #f6f1e7 }
.msg { margin: 0 0 1.05rem; line-height: 1.65; font-size: .92rem; overflow-wrap: anywhere }
.msg .time { color: #a09684; font-size: .78rem; margin-right: .15rem }
.msg b { color: #2f2a22 }
.msg .edited { color: #a09684; font-size: .8rem }
.msg img, .msg video { display: block; max-width: min(100%, 22rem); max-height: 24rem; border-radius: .8rem; margin-top: .35rem }
.msg audio { display: block; margin-top: .35rem; max-width: 100% }
.msg a.file { display: inline-block; margin-top: .35rem; color: #b0563e; text-decoration: none; border: 1px solid #e0d5c2; background: #fffdf7; border-radius: .6rem; padding: .3rem .7rem; font-size: .85rem }
.msg a.file:hover { border-color: #b0563e }
.stats { background: #fffdf7; border: 1px solid #e0d5c2; border-radius: 1rem; padding: 1rem 1.2rem; margin: 0 0 2rem }
.stats h2 { font-size: 1.05rem; margin: 0 0 .8rem; color: #6f6555 }
.stat-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(6rem, 1fr)); gap: .6rem; margin-bottom: .9rem }
.stat { background: #f6f1e7; border-radius: .7rem; padding: .6rem .5rem; text-align: center }
.stat b { display: block; font-size: 1.25rem; color: #b0563e }
.stat span { font-size: .75rem; color: #8a8071 }
.stat-row { display: flex; gap: .6rem; font-size: .85rem; margin: .35rem 0; flex-wrap: wrap }
.stat-row .k { color: #8a8071; flex-shrink: 0 }
.stat-row .v { color: #3a332a; overflow-wrap: anywhere }
.hours { margin-top: .8rem }
.hours .k { font-size: .85rem; color: #8a8071 }
.bars { display: flex; align-items: flex-end; gap: 2px; height: 4rem; margin-top: .4rem }
.bar { flex: 1; background: #c9a87c; border-radius: 2px 2px 0 0 }
.bar-labels { display: flex; justify-content: space-between; font-size: .68rem; color: #a09684; margin-top: .15rem }
</style>
</head>
<body>
<main>
<h1>${esc(meta.title)} 聊天记录</h1>
<p class="meta">导出时间：${esc(meta.exportTime)} · 范围：${esc(meta.rangeLabel)} · 共 ${meta.eventCount} 条事件</p>
${stats !== null ? renderStatsHtml(stats) : ''}
${body.join('\n')}
</main>
</body>
</html>`
}

/** 媒体文件名清洗 + 缺扩展名时按消息类型补全 */
function sanitizeMediaName(body: string, msgtype: string): string {
  let n = body.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  if (!/\.[A-Za-z0-9]{1,8}$/.test(n)) {
    n +=
      msgtype === 'm.video' ? '.mp4'
      : msgtype === 'm.audio' ? '.m4a'
      : msgtype === 'm.sticker' ? '.png'
      : msgtype === 'm.image' ? '.jpg'
      : '.bin'
  }
  return n || 'file.bin'
}

/** zip 内路径 → 文档链接安全的相对路径（空格等转 %20） */
function mdRelativePath(path: string): string {
  return path.split('/').map(seg => seg.replace(/ /g, '%20').replace(/([()])/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)).join('/')
}

/** 当地时区某天的 0 点时间戳 */
export function startOfDayTs(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** 当地时区某天的最后一毫秒 */
export function endOfDayTs(d: Date): number {
  return startOfDayTs(d) + 86_399_999
}

/** 'YYYY-MM-DD' → 当地时区 Date；非法返回 null */
export function parseDateInput(v: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return Number.isNaN(d.getTime()) ? null : d
}

/** 文件名日期段：20261101 */
export function dateTag(d: Date): string {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`
}

/**
 * 启动房间消息导出（同一时刻仅一个任务，进行中重复调用忽略）：
 * 独立分页管道拉取 + 媒体下载 + MD/HTML 渲染 + ZIP 打包。
 */
export async function runRoomExport(roomId: string, range: ExportRange): Promise<void> {
  if (roomExport.active.value) return
  roomExport.active.value = true
  roomExport.cancelRequested.value = false
  roomExport.progress.value = 0
  roomExport.stage.value = ''
  roomExport.result.value = ''
  try {
    const room = matrix.rooms.get(roomId)
    if (!room) {
      roomExport.result.value = '导出失败：房间不存在'
      return
    }
    const events = await matrix.exportRoomHistory(
      roomId,
      range,
      (n) => {
        roomExport.progress.value = n
      },
      () => roomExport.cancelRequested.value,
    )
    // 聚合：撤回标记（v11+ content.redacts / 旧版顶层 redacts）与编辑版本
    const redactedIds = new Set<string>()
    const edits = new Map<string, MatrixEvent>()
    for (const ev of events) {
      if (ev.type === 'm.room.redaction') {
        const target = readString(ev.content['redacts']) ?? ev.redacts
        if (target) redactedIds.add(target)
      } else if (ev.type === 'm.room.message' && isReplaceEvent(ev)) {
        const rel = ev.content['m.relates_to']
        if (isRecord(rel)) {
          const target = readString(rel['event_id'])
          if (target) edits.set(target, ev)
        }
      }
    }
    // 媒体收集与下载（勾选打包时）：mxc → zip 内相对路径；失败/超限回退文字标签
    const mediaPaths = new Map<string, string>()
    const zipMedia: Record<string, Uint8Array> = {}
    let mediaOk = 0
    let mediaFail = 0
    if (roomExport.withMedia.value) {
      const seen = new Set<string>()
      const mediaItems: { mxc: string; body: string; msgtype: string }[] = []
      for (const ev of events) {
        if (ev.type !== 'm.room.message' && ev.type !== 'm.sticker') continue
        if (isReplaceEvent(ev)) continue
        if (room.redactedIds.has(ev.event_id) || redactedIds.has(ev.event_id)) continue
        const effective = edits.get(ev.event_id) ?? room.edits.get(ev.event_id) ?? ev
        const msgtype = readString(effective.content['msgtype']) ?? (ev.type === 'm.sticker' ? 'm.sticker' : 'm.text')
        if (msgtype !== 'm.image' && msgtype !== 'm.video' && msgtype !== 'm.audio' && msgtype !== 'm.file' && msgtype !== 'm.sticker') continue
        const mxc = readString(effective.content['url'])
        if (!mxc || seen.has(mxc)) continue
        seen.add(mxc)
        mediaItems.push({ mxc, body: readString(effective.content['body']) ?? '', msgtype })
      }
      const usedNames = new Set<string>()
      for (let i = 0; i < mediaItems.length; i++) {
        if (roomExport.cancelRequested.value) throw new DOMException('导出取消', 'AbortError')
        roomExport.stage.value = `下载媒体 ${i + 1}/${mediaItems.length}`
        const item = mediaItems[i]
        try {
          const blob = await matrix.downloadMediaBlob(item.mxc, 60_000, () => roomExport.cancelRequested.value)
          if (blob.size > EXPORT_MEDIA_MAX_BYTES) {
            mediaFail += 1
            continue
          }
          let name = sanitizeMediaName(item.body, item.msgtype)
          if (usedNames.has(name)) name = `${i + 1}-${name}`
          usedNames.add(name)
          const path = `media/${name}`
          zipMedia[path] = new Uint8Array(await blob.arrayBuffer())
          mediaPaths.set(item.mxc, path)
          mediaOk += 1
        } catch {
          mediaFail += 1
        }
        if (roomExport.cancelRequested.value) throw new DOMException('导出取消', 'AbortError')
        // 项间小间隔，避免连续请求触发服务器限流
        await new Promise(resolve => setTimeout(resolve, 80))
      }
    }
    // 统一结构化：一次遍历，MD / HTML 双格式共用
    const items: ExportItem[] = []
    for (const ev of events) {
      if (ev.type === 'm.room.redaction') continue
      if (isReplaceEvent(ev)) continue
      // 窗口内拉到的撤回标记 + 本地已知的（redaction 发生在窗口外时由本地补全）
      if (room.redactedIds.has(ev.event_id) || redactedIds.has(ev.event_id)) continue
      const edit = edits.get(ev.event_id) ?? room.edits.get(ev.event_id)
      const effective = edit ?? ev
      const msgtype = readString(effective.content['msgtype']) ?? (ev.type === 'm.sticker' ? 'm.sticker' : 'm.text')
      const body = stripReplyFallback(messageBodyOf(effective)).replace(/\s+/g, ' ').trim()
      const mxc = readString(effective.content['url'])
      items.push({
        ts: ev.origin_server_ts,
        day: formatDay(ev.origin_server_ts),
        sender: matrix.senderDisplayNameOf(room, ev),
        msgtype,
        body,
        mediaPath: mxc !== undefined ? mediaPaths.get(mxc) : undefined,
        edited: edit !== undefined,
      })
    }
    const count = items.length
    const meta: ExportMeta = {
      title: matrix.roomDisplayName(room),
      exportTime: new Date().toLocaleString(),
      rangeLabel: range.label,
      eventCount: events.length,
    }
    const isHtml = roomExport.format.value === 'html'
    const stats = buildExportStats(items)
    const docText = isHtml ? renderExportHtml(items, meta, stats) : renderExportMd(items, meta, stats)
    const todayTag = new Date().toISOString().slice(0, 10)
    const safeName = meta.title.replace(/[\\/:*?"<>|]/g, '_')
    let blob: Blob
    let ext: string
    if (roomExport.withMedia.value) {
      roomExport.stage.value = '打包中…'
      const docName = `${safeName}-聊天记录-${range.label}-${todayTag}.${isHtml ? 'html' : 'md'}`
      const files: Record<string, Uint8Array> = { [docName]: strToU8(docText) }
      for (const p of Object.keys(zipMedia)) files[p] = zipMedia[p]
      blob = new Blob([zipSync(files, { level: 0 })], { type: 'application/zip' })
      ext = 'zip'
    } else {
      blob = new Blob([docText], { type: isHtml ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8' })
      ext = isHtml ? 'html' : 'md'
    }
    const url = URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = `${safeName}-聊天记录-${range.label}-${todayTag}.${ext}`
      link.click()
    } finally {
      URL.revokeObjectURL(url)
    }
    roomExport.result.value = roomExport.withMedia.value
      ? `已导出 ${count} 条消息、${mediaOk} 个媒体文件${mediaFail > 0 ? `（${mediaFail} 个失败或超限，已回退文字标签）` : ''}`
      : `已导出 ${count} 条消息`
  } catch (error) {
    // 用户主动取消 / 请求被中断
    if (error instanceof DOMException && error.name === 'AbortError') {
      roomExport.result.value = '已取消导出'
    } else if (error instanceof DOMException && error.name === 'TimeoutError') {
      roomExport.result.value = '导出失败：服务器长时间无响应（超时），可稍后重试'
    } else if (error instanceof MatrixApiError) {
      roomExport.result.value = `导出失败：${error.errcode || `HTTP ${error.status}`} ${error.message}`
    } else {
      roomExport.result.value = '导出失败，请重试'
    }
  } finally {
    roomExport.active.value = false
    roomExport.stage.value = ''
  }
}
