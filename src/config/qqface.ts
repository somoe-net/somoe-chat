/**
 * QQ 系统表情（npm 包 qface 提供 275 个表情的 id/名称数据）：
 * 图片资源已下载至 public/sticker_library/stickers/qqface/（动图 gif/s{id}.gif、静态 static/s{id}.png），
 * 以「贴纸分类」接入表情面板，复用 [sticker:id] 标记与 m.sticker 发送管线。
 */
import { data } from 'qface'
import type { StickerFace } from './stickers'

export const QQFACE_CATEGORY_LABEL = 'QQ表情'

/** 全部 QQ 表情（id 形如 `qqface/gif/s0`，与资源路径一一对应） */
export const QQFACE_STICKERS: StickerFace[] = data.map((face) => {
  const sub = face.isStatic ? 'static' : 'gif'
  const ext = face.isStatic ? 'png' : 'gif'
  const name = `s${face.QSid}`
  return {
    id: `qqface/${sub}/${name}`,
    label: face.QDes.replace(/^\//, ''),
    file: `qqface/${sub}/${name}.${ext}`,
  }
})
