/**
 * 微信内置表情（npm 包 wechat-emojis 提供 109 个表情的名称/分类数据，PNG 100×100）：
 * 图片资源已复制至 public/sticker_library/stickers/wechat/（face/gesture/animal/blessing/other 五类，中文文件名），
 * 以「贴纸分类」接入表情面板，复用 [sticker:id] 标记与 m.sticker 发送管线。
 */
import { getAllEmojis } from 'wechat-emojis'
import type { StickerFace } from './stickers'

export const WECHAT_CATEGORY_LABEL = '微信表情'

/** 全部微信表情（id 形如 `wechat/face/微笑`，含中文名；`stickerUrl` 逐段 encodeURIComponent） */
export const WECHAT_STICKERS: StickerFace[] = getAllEmojis().map((info) => {
  const file = `wechat/${info.path.replace(/^assets\//, '')}`
  return {
    id: file.replace(/\.png$/, ''),
    label: info.name,
    file,
  }
})
