/**
 * 静态贴纸（图片表情包）：public/sticker_library/stickers/ 下的图片，按 id 索引。
 * 消息以文本标记 `[sticker:id]` 传输，渲染端解析为图片。
 * id 即「分类目录/文件名」（不含扩展名），与资源路径一一对应。
 */

import { stickerFileUrl } from './assetBase'
import { QQFACE_CATEGORY_LABEL, QQFACE_STICKERS } from './qqface'
import { QQFACE_NT_STICKERS } from './qqfaceNt'
import { WECHAT_CATEGORY_LABEL, WECHAT_STICKERS } from './wechatEmoji'
import { M1_STICKERS } from './m1'
import { M4_STICKERS } from './m4'
import { BAI_STICKERS } from './bai'
import { LAN_STICKERS } from './lan'

export interface StickerFace {
  /** 贴纸 id：分类目录/文件名（不含扩展名），如 `qqface/gif/s0` */
  id: string
  /** 中文标签（面板 title / 无障碍） */
  label: string
  /** 静态资源相对路径（stickers/ 下，含扩展名） */
  file: string
}

export interface StickerCategory {
  /** 分类 id（packs.ts 包注册表的键，保持稳定） */
  id: string
  /** 面板页签名 */
  label: string
  stickers: StickerFace[]
  /** 大数量小图分类（如 QQ 表情）：面板按 8 列小格渲染 */
  dense?: boolean
}

/** 贴纸分类（目录名尽量用 ASCII，中文标签只做展示；微信表情因包数据用中文文件名，URL 逐段编码处理） */
export const STICKER_CATEGORIES: StickerCategory[] = [
  {
    id: 'qqface',
    label: QQFACE_CATEGORY_LABEL,
    stickers: [...QQFACE_STICKERS, ...QQFACE_NT_STICKERS],
    dense: true,
  },
  {
    id: 'wechat',
    label: WECHAT_CATEGORY_LABEL,
    stickers: WECHAT_STICKERS,
    dense: true,
  },
  {
    id: 'm1',
    label: 'M1-欧阳萘樱',
    stickers: M1_STICKERS,
  },
  {
    id: 'm4',
    label: 'M4-欧阳茉',
    stickers: M4_STICKERS,
  },
  {
    id: 'bai',
    label: '白',
    stickers: BAI_STICKERS,
  },
  {
    id: 'lan',
    label: '蓝',
    stickers: LAN_STICKERS,
  },
]

/** 大图贴纸分类（512px 手绘大图，聊天里按大图渲染，接近自定义贴纸的观感） */
const BIG_STICKER_CATEGORIES = new Set(['m1', 'm4', 'bai', 'lan'])

/** 该贴纸是否属于大图分类 */
export function isBigSticker(id: string): boolean {
  const cat = id.split('/')[0] ?? ''
  return BIG_STICKER_CATEGORIES.has(cat)
}

/** 消息体标记：`[sticker:id]` */
export function stickerMark(id: string): string {
  return `[sticker:${id}]`
}

/** 从消息体解析贴纸 id；非标记消息返回 null（id 可含大写字母与中文，如 `wechat/face/微笑`） */
export function stickerIdOf(body: string): string | null {
  const match = /^\[sticker:([a-zA-Z0-9/\u4e00-\u9fff-]+)\]$/.exec(body.trim())
  return match ? match[1] ?? null : null
}

/** 贴纸资源 URL（资源库 stickers/…，基址见 config/assetBase.ts）；未知 id 返回 null */
export function stickerUrl(id: string): string | null {
  for (const cat of STICKER_CATEGORIES) {
    for (const s of cat.stickers) {
      if (s.id === id) {
        return stickerFileUrl(s.file)
      }
    }
  }
  return null
}
