/**
 * LX 分享消息解析与重建（Lengxi 客户端自定义分享协议家族，四类）：
 * [LX:音乐分享] / [LX:文章分享] / [LX:动态分享] / [LX:友链分享]。
 * 音乐分享末尾带 `<!--lx-music:Base64(JSON)-->` 结构化数据，优先取它；
 * 解析失败回退 `> ` 引用行（🎵 标题 - 歌手 / 💽 专辑 · 平台 / 🔗 音源 /
 * ![封面](url)）。Lengxi 新版音乐分享无标记，结构化数据在 content 的
 * com.lengxiqwq.music_share JSON 字段。文章 / 动态分享按行解析：标题 /
 * 摘要 / 链接 / 封面链接。友链分享 `<!--lx-friend:Base64-->` 注释带
 * name / desc / url / avatar。文末为发送端兜底重建器（文本 → 规范三层结构）。
 */
import { isRecord, readNumber, readString } from '../lib/matrix/types'

export interface LxMusicShare {
  title: string
  artist: string
  album: string
  platform: string
  audioUrl: string
  coverUrl: string
  sourceUrl: string
  durationSec: number | null
}

export interface LxArticleShare {
  title: string
  desc: string
  url: string
  imageUrl: string
}

/** 动态分享（Lengxi 博客「动态」页面卡片，字段与文章分享同形） */
export interface LxDynamicShare {
  title: string
  desc: string
  url: string
  imageUrl: string
}

/** 友链分享（`<!--lx-friend:Base64-->` 注释 JSON：name / desc / url / avatar） */
export interface LxFriendShare {
  name: string
  desc: string
  url: string
  avatar: string
}

const MUSIC_MARK = '[LX:音乐分享]'
const ARTICLE_MARK = '[LX:文章分享]'
const DYNAMIC_MARK = '[LX:动态分享]'
const FRIEND_MARK = '[LX:友链分享]'

/** 提取 `> ` 引用行（空行剔除） */
function quoteLines(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => (line.startsWith('> ') ? line.slice(2) : ''))
    .filter((line) => line !== '')
}

/** provider 代号 → 平台名 */
const PLATFORM_NAMES: Record<string, string> = {
  qq: 'QQ音乐',
  wy: '网易云音乐',
  kg: '酷狗音乐',
  mg: '咪咕音乐',
  xiami: '虾米音乐',
  local: '本地音乐',
  qqmusic: 'QQ音乐',
  netease: '网易云音乐',
  kugou: '酷狗音乐',
  migu: '咪咕音乐',
}

function platformName(raw: string): string {
  return PLATFORM_NAMES[raw] ?? raw
}

/** base64 → UTF-8 JSON（lx-music 注释里的中文是 UTF-8 字节，不能直接 atob 当字符串用） */
function decodeLxComment(b64: string): Record<string, unknown> | null {
  try {
    const bin = atob(b64)
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const json: unknown = JSON.parse(new TextDecoder().decode(bytes))
    return isRecord(json) ? json : null
  } catch {
    return null
  }
}

/** 音乐分享：解析成功要求至少有标题和音源地址。兼容三种来源——
 *  ① [LX:音乐分享] + `<!--lx-music:Base64-->` 注释（LX Music 客户端）
 *  ② [LX:音乐分享] + 引用行（注释缺失时兜底）
 *  ③ Lengxi 新版引用行（无标记）：`> ![标题 - 歌手](封面)` /
 *     `> **🎵 标题** - 歌手` / `> 💽 平台 · 时长` /
 *     `> 🎧 [点击试听](音源) · [查看原曲](原曲页)`
 */
export function parseLxMusicShare(body: string): LxMusicShare | null {
  if (!body.startsWith(MUSIC_MARK) && !body.includes('🎧 [点击试听](')) return null
  let title = ''
  let artist = ''
  let album = ''
  let platform = ''
  let audioUrl = ''
  let coverUrl = ''
  let sourceUrl = ''
  let durationSec: number | null = null

  // 引用行兜底解析（新版行内有 **加粗** 标记，先剥掉再匹配）
  for (const line of quoteLines(body).map((l) => l.replace(/\*\*/g, ''))) {
    const song = /^🎵\s*(.+)$/.exec(line)
    if (song) {
      const parts = /^(.*?)\s+-\s+(.+)$/.exec(song[1].trim())
      if (parts) {
        title = parts[1]
        artist = parts[2]
      } else {
        title = song[1].trim()
      }
      continue
    }
    const disc = /^💽\s*(.+)$/.exec(line)
    if (disc) {
      // 按 `·` 分段：末段是时长（m:ss）→ 新规范「专辑：X · 平台 · 时长」或「平台 · 时长」；
      // 末段不是时长 → 旧版「专辑 · 平台」；「专辑：」前缀统一剥掉
      const segs = disc[1].trim().split(/\s*·\s*/).filter((s) => s !== '')
      const last = segs[segs.length - 1] ?? ''
      const time = /^(\d+):([0-5]?\d)$/.exec(last)
      if (time) {
        durationSec = Number(time[1]) * 60 + Number(time[2])
        segs.pop()
        if (segs.length >= 2) {
          album = segs.shift() ?? ''
          platform = segs.join(' · ')
        } else if (segs.length === 1) {
          platform = segs[0]
        }
      } else if (segs.length >= 2) {
        album = segs[0]
        platform = segs[segs.length - 1]
      } else {
        album = segs[0] ?? ''
      }
      const albumPrefix = /^专辑[：:]/.exec(album)
      if (albumPrefix) album = album.slice(albumPrefix[0].length)
      continue
    }
    // 新版：🎧 [点击试听](音源) · [查看原曲](原曲页)
    const earphone = /^🎧\s*\[点击试听\]\((https?:\/\/\S+?)\)(?:\s*·\s*\[查看原曲\]\((https?:\/\/\S+?)\))?/.exec(
      line,
    )
    if (earphone) {
      audioUrl = earphone[1]
      if (earphone[2]) sourceUrl = earphone[2]
      continue
    }
    const link = /^🔗\s*(https?:\/\/\S+)$/i.exec(line)
    if (link) {
      audioUrl = link[1]
      continue
    }
    const cover = /^!\[.*?\]\((https?:\/\/\S+)\)$/i.exec(line)
    if (cover) coverUrl = cover[1]
  }

  // 结构化注释优先（字段更全，且引用行里的平台名可能带「音乐」后缀差异）
  const comment = /<!--lx-music:([A-Za-z0-9+/=]+)-->/.exec(body)
  if (comment) {
    const raw = decodeLxComment(comment[1])
    if (raw) {
      title = readString(raw['title']) || title
      artist = readString(raw['artist']) || artist
      album = readString(raw['album']) || album
      const provider = readString(raw['provider'])
      if (provider) platform = platformName(provider)
      coverUrl = readString(raw['cover']) || coverUrl
      sourceUrl = readString(raw['sourceUrl']) || sourceUrl
      audioUrl = readString(raw['sharedAudioUrl']) || audioUrl
      const dur = readNumber(raw['durationSec'])
      if (dur !== undefined && dur > 0) durationSec = dur
    }
  }

  if (!title || !audioUrl) return null
  return { title, artist, album, platform, audioUrl, coverUrl, sourceUrl, durationSec }
}

/** 引用行 → 文本行 + URL 行（文章 / 动态 / 友链共用） */
function splitQuoteLines(body: string): { texts: string[]; urls: string[] } {
  const texts: string[] = []
  const urls: string[] = []
  for (const line of quoteLines(body)) {
    if (/^https?:\/\/\S+$/i.test(line)) urls.push(line)
    else texts.push(line)
  }
  return { texts, urls }
}

/** 文章分享：引用行 = 标题 / 摘要 / 文章链接 / 封面链接，解析成功要求标题 + 链接 */
export function parseLxArticleShare(body: string): LxArticleShare | null {
  if (!body.startsWith(ARTICLE_MARK)) return null
  const { texts, urls } = splitQuoteLines(body)
  const title = texts[0] ?? ''
  if (!title) return null
  const url = urls[0] ?? ''
  if (!url) return null
  return { title, desc: texts.slice(1).join('\n'), url, imageUrl: urls[1] ?? '' }
}

/** 动态分享：引用行 = 日期标题 / 内容 / 动态链接 / 配图链接（与文章分享同形） */
export function parseLxDynamicShare(body: string): LxDynamicShare | null {
  if (!body.startsWith(DYNAMIC_MARK)) return null
  const { texts, urls } = splitQuoteLines(body)
  const title = texts[0] ?? ''
  if (!title) return null
  const url = urls[0] ?? ''
  if (!url) return null
  return { title, desc: texts.slice(1).join('\n'), url, imageUrl: urls[1] ?? '' }
}

/**
 * 友链分享：`[LX:友链分享]` + 引用行（名称 / 链接 / 头像），
 * `<!--lx-friend:Base64-->` 注释携带 { name, desc, url, avatar }
 * （desc 只在注释里，引用行没有），注释优先于引用行，名称 + 链接齐备才算成功。
 */
export function parseLxFriendShare(body: string): LxFriendShare | null {
  if (!body.startsWith(FRIEND_MARK)) return null
  const { texts, urls } = splitQuoteLines(body)
  let name = texts[0] ?? ''
  let desc = texts.slice(1).join('\n')
  let url = urls[0] ?? ''
  let avatar = urls[1] ?? ''
  const comment = /<!--lx-friend:([A-Za-z0-9+/=]+)-->/.exec(body)
  if (comment) {
    const raw = decodeLxComment(comment[1])
    if (raw) {
      name = readString(raw['name']) || name
      desc = readString(raw['desc']) || desc
      url = readString(raw['url']) || url
      avatar = readString(raw['avatar']) || avatar
    }
  }
  if (!name || !url) return null
  return { name, desc, url, avatar }
}

/**
 * Lengxi 客户端音乐分享的自定义 JSON 字段（m.room.message content 上的
 * `com.lengxiqwq.music_share`，version 1）：title / artist / album / cover /
 * audioUrl / audioExpiresAt / durationSec / provider / sourcePlatform /
 * sourceId / sourceUrl / lyricUrl。这类消息 body 无 `[LX:音乐分享]` 标记
 * （只是引用块 + formatted_body），必须从 JSON 取数据。
 */
export function parseLxMusicShareJson(content: Record<string, unknown>): LxMusicShare | null {
  const raw = content['com.lengxiqwq.music_share']
  if (!isRecord(raw)) return null
  const title = readString(raw['title'])
  const audioUrl = readString(raw['audioUrl'])
  if (!title || !audioUrl) return null
  const provider = readString(raw['provider']) || readString(raw['sourcePlatform']) || ''
  const dur = readNumber(raw['durationSec'])
  return {
    title,
    artist: readString(raw['artist']) ?? '',
    album: readString(raw['album']) ?? '',
    platform: provider ? platformName(provider) : '',
    audioUrl,
    coverUrl: readString(raw['cover']) ?? '',
    sourceUrl: readString(raw['sourceUrl']) ?? '',
    durationSec: dur !== undefined && dur > 0 ? dur : null,
  }
}

// ---------- 发送端兜底重建（复制 / 粘贴 / 手打的 Lengxi 兜底 Markdown → 规范三层结构） ----------

/** HTML 转义（formatted_body 组装用） */
function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * 生成 com.lengxiqwq.msg_uid（Lengxi 客户端消息唯一标记）：
 * `msg_毫秒时间戳_5位随机小写字母数字`，如 msg_1795784880535_iruzw。
 */
function genMsgUid(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let rand = ''
  for (let i = 0; i < 5; i += 1) rand += chars[Math.floor(Math.random() * chars.length)]
  return `msg_${Date.now()}_${rand}`
}

/** 秒 → m:ss */
function formatMss(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

/** 平台名 → com.lengxiqwq.music_share 规范 provider 代号 */
const PROVIDER_CODES: Record<string, string> = {
  'QQ音乐': 'qq',
  '网易云音乐': 'netease',
  '网易云': 'netease',
  '酷狗音乐': 'kugou',
  '酷狗': 'kugou',
  '咪咕音乐': 'migu',
  '咪咕': 'migu',
}

/** 从原曲页链接提取平台内歌曲 ID（sourceId） */
function extractSourceId(provider: string, sourceUrl: string): string | null {
  if (!sourceUrl) return null
  if (provider === 'qq') {
    const m = /songDetail\/([0-9A-Za-z]+)/.exec(sourceUrl) ?? /[?&]songmid=([0-9A-Za-z]+)/.exec(sourceUrl)
    return m ? m[1] : null
  }
  if (provider === 'netease') {
    const m = /[?&]id=(\d+)/.exec(sourceUrl) ?? /\/song\/(\d+)/.exec(sourceUrl)
    return m ? m[1] : null
  }
  if (provider === 'kugou') {
    const m = /[?&]hash=([0-9A-Za-z]+)/.exec(sourceUrl) ?? /\/song\/([0-9A-Za-z]+)/.exec(sourceUrl)
    return m ? m[1] : null
  }
  return null
}

/**
 * 音乐分享发送端兜底重建：文本符合 Lengxi 音乐分享格式（新版引用行
 * `🎧 [点击试听](…)` 或 `[LX:音乐分享]` 旧标记 + lx-music base64 注释）时，
 * 按 com.lengxiqwq.music_share 规范重建三层结构（body + formatted_body
 * blockquote + music_share JSON），标题 / 音源齐备才算命中。
 * 旧格式同样重建：富文本优先渲染后，带注释的原始文本走 Markdown 管线
 * 会把注释当正文渲染，重建才能落进规范结构。
 */
export function buildLxMusicShareContent(body: string): Record<string, unknown> | null {
  if (!body.includes('🎧 [点击试听](') && !body.startsWith(MUSIC_MARK)) return null
  const share = parseLxMusicShare(body)
  if (!share) return null
  const provider = PROVIDER_CODES[share.platform] ?? null
  const sourceId = provider ? extractSourceId(provider, share.sourceUrl) : null
  const music: Record<string, unknown> = { version: 1, title: share.title }
  if (share.artist) music['artist'] = share.artist
  if (share.album) music['album'] = share.album
  if (share.durationSec !== null) music['durationSec'] = share.durationSec
  if (share.coverUrl) music['cover'] = share.coverUrl
  music['audioUrl'] = share.audioUrl
  if (share.sourceUrl) music['sourceUrl'] = share.sourceUrl
  if (provider) {
    music['provider'] = provider
    music['sourcePlatform'] = provider
  }
  if (provider && sourceId) {
    music['sourceId'] = sourceId
    music['id'] = `${provider}:${sourceId}`
    music['lyricUrl'] = `https://chat-server.lengxiqwq.com/api/music/lyric?provider=${provider}&id=${sourceId}`
  }
  const meta = [
    share.album ? `专辑：${share.album}` : '',
    share.platform,
    share.durationSec !== null ? formatMss(share.durationSec) : '',
  ]
    .filter((s) => s !== '')
    .join(' · ')
  const paras: string[] = []
  if (share.coverUrl) paras.push(`<p><img src="${escapeHtml(share.coverUrl)}" alt="${escapeHtml(share.title)}" /></p>`)
  paras.push(`<p><strong>🎵 ${escapeHtml(share.title)}</strong>${share.artist ? ` - ${escapeHtml(share.artist)}` : ''}</p>`)
  if (meta !== '') paras.push(`<p><font data-mx-color="#888888">💽 ${escapeHtml(meta)}</font></p>`)
  const links = [`<a href="${escapeHtml(share.audioUrl)}">点击试听</a>`]
  if (share.sourceUrl) links.push(`<a href="${escapeHtml(share.sourceUrl)}">查看原曲</a>`)
  paras.push(`<p>🎧 ${links.join(' · ')}</p>`)
  return {
    msgtype: 'm.text',
    body,
    'm.mentions': {},
    'com.lengxiqwq.msg_uid': genMsgUid(),
    format: 'org.matrix.custom.html',
    formatted_body: `<blockquote>${paras.join('')}</blockquote>`,
    'com.lengxiqwq.music_share': music,
  }
}

/**
 * 文章分享发送端兜底重建：`[LX:文章分享]` 标记文本重建为 Lengxi 规范结构
 * （formatted_body blockquote：封面大图 / 📄 标题链接 / 灰色摘要 /
 * 「文章分享 · 链接」，与 Lengxi 网关输出一致）。
 */
export function buildLxArticleShareContent(body: string): Record<string, unknown> | null {
  const share = parseLxArticleShare(body)
  if (!share) return null
  const title = escapeHtml(share.title)
  const url = escapeHtml(share.url)
  const paras: string[] = []
  if (share.imageUrl) paras.push(`<p><img src="${escapeHtml(share.imageUrl)}" alt="${title}" /></p>`)
  paras.push(`<p><strong>📄 <a href="${url}">${title}</a></strong></p>`)
  if (share.desc) paras.push(`<p><font data-mx-color="#888888">${escapeHtml(share.desc)}</font></p>`)
  paras.push(`<p>文章分享 · <a href="${url}">${url}</a></p>`)
  return {
    msgtype: 'm.text',
    body,
    'm.mentions': {},
    'com.lengxiqwq.msg_uid': genMsgUid(),
    format: 'org.matrix.custom.html',
    formatted_body: `<blockquote>${paras.join('')}</blockquote>`,
  }
}

/**
 * 动态分享发送端兜底重建：`[LX:动态分享]` 标记文本重建为 Lengxi 规范结构
 * （formatted_body blockquote：配图 / 📝 日期标题链接 / 灰色内容 /
 * 「动态分享 · 链接」，与 Lengxi 网关输出一致）。
 */
export function buildLxDynamicShareContent(body: string): Record<string, unknown> | null {
  const share = parseLxDynamicShare(body)
  if (!share) return null
  const title = escapeHtml(share.title)
  const url = escapeHtml(share.url)
  const paras: string[] = []
  if (share.imageUrl) paras.push(`<p><img src="${escapeHtml(share.imageUrl)}" alt="${title}" /></p>`)
  paras.push(`<p><strong>📝 <a href="${url}">${title}</a></strong></p>`)
  if (share.desc) paras.push(`<p><font data-mx-color="#888888">${escapeHtml(share.desc)}</font></p>`)
  paras.push(`<p>动态分享 · <a href="${url}">${url}</a></p>`)
  return {
    msgtype: 'm.text',
    body,
    'm.mentions': {},
    'com.lengxiqwq.msg_uid': genMsgUid(),
    format: 'org.matrix.custom.html',
    formatted_body: `<blockquote>${paras.join('')}</blockquote>`,
  }
}

/**
 * 友链分享发送端兜底重建：`[LX:友链分享]` 标记文本重建为 Lengxi 规范结构
 * （formatted_body blockquote：72×72 头像 + 🔗 名称链接 + 灰色简介 的
 * 两列 table 布局，与 Lengxi 网关输出一致；无头像时退化为纯段落）。
 */
export function buildLxFriendShareContent(body: string): Record<string, unknown> | null {
  const share = parseLxFriendShare(body)
  if (!share) return null
  const name = escapeHtml(share.name)
  const url = escapeHtml(share.url)
  const right: string[] = [`<p><strong>🔗 <a href="${url}">${name}</a></strong></p>`]
  if (share.desc) right.push(`<p><font data-mx-color="#888888">${escapeHtml(share.desc)}</font></p>`)
  const inner = share.avatar
    ? `<table><tr><td><img src="${escapeHtml(share.avatar)}" alt="${name}" width="72" height="72" /></td><td>${right.join('')}</td></tr></table>`
    : right.join('')
  return {
    msgtype: 'm.text',
    body,
    'm.mentions': {},
    'com.lengxiqwq.msg_uid': genMsgUid(),
    format: 'org.matrix.custom.html',
    formatted_body: `<blockquote>${inner}</blockquote>`,
  }
}

/** 发送文本兜底：符合 LX 音乐 / 文章 / 动态 / 友链分享格式则返回重建的结构化 content，否则 null */
export function buildLxShareContent(body: string): Record<string, unknown> | null {
  return (
    buildLxMusicShareContent(body) ??
    buildLxArticleShareContent(body) ??
    buildLxDynamicShareContent(body) ??
    buildLxFriendShareContent(body)
  )
}
