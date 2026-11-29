/**
 * 表情包注册表（集中 TS 配置，顺序即面板页签顺序）：
 * - visible：面板是否展示该包页签；**同时决定构建时是否打包其资源**
 *   （vite 插件按本表动态拷贝 dist/sticker_library，配置上的才打包）
 * - enabled：包内表情是否可发送（false 时格子置灰禁点；已发消息渲染不受影响）
 *
 * 包 id 对应关系：
 * - kind 'lottie'  → config/lottie.ts 的 LOTTIE_PACK_FACES[id]（面板名录）
 *                    资源 = sticker_library/dotlottie/ + posters/（各 lottie 包共享，
 *                    任一 lottie 包 visible 即整目录打包）
 * - kind 'sticker' → config/stickers.ts 的 STICKER_CATEGORIES[id]
 *                    资源 = sticker_library/stickers/<id>/
 * - kind 'emoji'   → config/emoji.ts 的 EMOJI_CATEGORIES[id]（零资源，无需打包）
 */

export type PackKind = 'lottie' | 'sticker' | 'emoji'

export interface PackConfig {
  /** 包 id（与名录/目录对应，保持稳定） */
  id: string
  /** 面板页签名 */
  label: string
  kind: PackKind
  /** 页签是否展示（false 时资源不打包进 dist） */
  visible: boolean
  /** 是否可发送 */
  enabled: boolean
}

export const PACKS: PackConfig[] = [
  // 动态表情包（lottie）已停用不再启用：面板页签隐藏、dotlottie/posters 资源不打包进 dist。
  // 历史消息里的 [lottie:名称] / [dl:名称] 标记解析与渲染代码保留（缺资源时走 LottieFace 兜底），
  // 恢复时取消下面两行注释重新构建即可。
  // { id: 'open', label: '开源动图', kind: 'lottie', visible: true, enabled: true },
  // { id: 'qq', label: 'QQ动图', kind: 'lottie', visible: true, enabled: true },
  // { id: 'qqface', label: 'QQ表情', kind: 'sticker', visible: true, enabled: true },
  // { id: 'wechat', label: '微信表情', kind: 'sticker', visible: true, enabled: true },
  { id: 'm1', label: 'M1-欧阳萘樱', kind: 'sticker', visible: true, enabled: true },
  { id: 'm4', label: 'M4-欧阳茉', kind: 'sticker', visible: true, enabled: true },
  { id: 'bai', label: '白', kind: 'sticker', visible: true, enabled: true },
  { id: 'lan', label: '蓝', kind: 'sticker', visible: true, enabled: true },
  { id: 'smileys', label: '笑脸', kind: 'emoji', visible: true, enabled: true },
  { id: 'gestures', label: '手势', kind: 'emoji', visible: true, enabled: true },
  { id: 'animals', label: '动物', kind: 'emoji', visible: true, enabled: true },
  { id: 'food', label: '食物', kind: 'emoji', visible: true, enabled: true },
  { id: 'activity', label: '活动', kind: 'emoji', visible: true, enabled: true },
  { id: 'travel', label: '旅行', kind: 'emoji', visible: true, enabled: true },
  { id: 'objects', label: '物品', kind: 'emoji', visible: true, enabled: true },
  { id: 'nature', label: '自然', kind: 'emoji', visible: true, enabled: true },
  { id: 'symbols', label: '符号', kind: 'emoji', visible: true, enabled: true },
]

/** 按 id 取包配置 */
export function packOf(id: string): PackConfig | undefined {
  return PACKS.find((p) => p.id === id)
}
