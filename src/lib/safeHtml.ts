/**
 * Matrix formatted_body（org.matrix.custom.html）白名单消毒器
 * - 允许常见富文本标签，其余剥除标签但保留子内容
 * - <a> 仅保留 http(s)/mailto href，强制 target=_blank rel=noopener
 * - <span>/<font> 的 data-mx-color / data-mx-bg-color 转成受校验的 style
 * - <img> 仅 http(s)/mxc://（mxc 转 data-mxc 交组件解析），width/height 仅保留纯数字
 */

const ALLOWED_TAGS = new Set([
  'A', 'B', 'I', 'U', 'S', 'EM', 'STRONG', 'DEL', 'CODE', 'PRE',
  'BLOCKQUOTE', 'UL', 'OL', 'LI', 'P', 'BR', 'H1', 'H2', 'H3', 'H4',
  'H5', 'H6', 'HR', 'SPAN', 'FONT', 'SUP', 'SUB',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
])

const COLOR_RE = /^#[0-9a-f]{3,8}$/i

/** 属性过滤 + 强制链接安全属性，返回处理后的元素 */
function filterAttrs(el: Element): void {
  const tag = el.tagName
  if (tag === 'A') {
    const href = el.getAttribute('href') ?? ''
    if (!/^(https?:|mailto:)/i.test(href)) {
      el.removeAttribute('href')
    } else {
      el.setAttribute('target', '_blank')
      el.setAttribute('rel', 'noopener noreferrer')
    }
    for (const attr of Array.from(el.attributes)) {
      if (!['href', 'target', 'rel'].includes(attr.name)) el.removeAttribute(attr.name)
    }
    return
  }
  if (tag === 'SPAN' || tag === 'FONT') {
    // 防剧透（data-mx-spoiler）：转成 mx-spoiler 类，交由样式模糊 + 点击揭示
    // <font> 与 <span> 同规则：Lengxi 分享用 <font data-mx-color> 输出灰色辅助文字
    const spoiler = el.getAttribute('data-mx-spoiler') !== null
    const color = el.getAttribute('data-mx-color')
    const bg = el.getAttribute('data-mx-bg-color')
    let style = ''
    if (color && COLOR_RE.test(color)) style += `color:${color};`
    if (bg && COLOR_RE.test(bg)) style += `background-color:${bg};`
    for (const attr of Array.from(el.attributes)) {
      el.removeAttribute(attr.name)
    }
    if (spoiler) el.setAttribute('class', 'mx-spoiler')
    if (style) el.setAttribute('style', style)
    return
  }
  if (tag === 'CODE' || tag === 'PRE') {
    for (const attr of Array.from(el.attributes)) {
      if (attr.name !== 'class') el.removeAttribute(attr.name)
    }
    return
  }
  // 其余允许标签：剥掉全部属性
  for (const attr of Array.from(el.attributes)) {
    el.removeAttribute(attr.name)
  }
}

function sanitizeNode(node: Element): void {
  for (const child of Array.from(node.children)) {
    // Element 风格 rich reply 的 fallback 引用块：整块删除（引用由组件 replyQuote 单独渲染）
    if (child.tagName === 'MX-REPLY') {
      child.remove()
      continue
    }
    if (child.tagName === 'IMG') {
      if (!filterImg(child)) child.remove()
      continue
    }
    if (ALLOWED_TAGS.has(child.tagName)) {
      filterAttrs(child)
      sanitizeNode(child)
    } else {
      // 先清理子树，再把子内容提升到父级（剥掉不允许的标签）
      sanitizeNode(child)
      const parent = child.parentNode
      if (!parent) continue
      while (child.firstChild) parent.insertBefore(child.firstChild, child)
      parent.removeChild(child)
    }
  }
}

/**
 * <img>：src 仅允许 http(s) 直链与 mxc://（转成 data-mxc 交由组件解析成媒体 URL），
 * 其余协议一律删除；只保留 alt/title 与纯数字 width/height（友链头像等内联尺寸），
 * 强制懒加载与不发送 Referrer
 */
function filterImg(el: Element): boolean {
  const src = (el.getAttribute('src') ?? '').trim()
  if (/^mxc:\/\//i.test(src)) {
    el.setAttribute('data-mxc', src)
    el.removeAttribute('src')
  } else if (!/^https?:\/\//i.test(src)) {
    return false
  }
  const width = (el.getAttribute('width') ?? '').trim()
  const height = (el.getAttribute('height') ?? '').trim()
  for (const attr of Array.from(el.attributes)) {
    if (!['src', 'data-mxc', 'alt', 'title'].includes(attr.name)) el.removeAttribute(attr.name)
  }
  // 内联尺寸仅接受纯数字（按 px 处理），防止借属性注入样式或脚本
  if (/^\d{1,4}$/.test(width)) el.setAttribute('width', width)
  if (/^\d{1,4}$/.test(height)) el.setAttribute('height', height)
  el.setAttribute('loading', 'lazy')
  el.setAttribute('referrerpolicy', 'no-referrer')
  el.setAttribute('decoding', 'async')
  return true
}

/** 消毒 Matrix 富文本 HTML，返回可安全 v-html 的字符串 */
export function sanitizeMatrixHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  sanitizeNode(doc.body)
  return doc.body.innerHTML
}

/**
 * 提及 pill 渲染：把消毒后 HTML 里的 matrix.to 用户锚点替换成
 * mention-pill span（命中 me 时加 mention-me 高亮）；
 * atRoom = 事件带 m.mentions.room，正文文本里的 @room 同样替换成 pill。
 * 标签整体消费，@room 不会误伤属性里的同名字样。
 */
export function renderMentionPills(html: string, me: string, atRoom: boolean): string {
  let out = html.replace(
    /<a\s[^>]*href="https:\/\/matrix\.to\/#\/((?:%40|@)[^"]*)"[^>]*>([^<]*)<\/a>/g,
    (_full: string, rawId: string, label: string) => {
      const userId = decodeURIComponent(rawId)
      const cls = userId === me ? 'mention-pill mention-me' : 'mention-pill'
      const safeId = userId.replace(/"/g, '%22')
      return `<span class="${cls}" data-userid="${safeId}">${label}</span>`
    },
  )
  if (atRoom) {
    out = out.replace(
      /(<[^>]*>)|@room/g,
      (_match: string, tag: string | undefined) =>
        tag ?? '<span class="mention-pill mention-room">@room</span>',
    )
  }
  return out
}
