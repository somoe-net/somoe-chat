import { ref, watch } from 'vue'
import { chatConfig } from '../config/chat.config'
import { syncMetaThemeColor } from './useTheme'

const EDGE_KEY = 'somoe-chat-edge-to-edge'

/** 容器无边距展示：去掉主界面四周留白、圆角与边框，贴边铺满窗口（默认开启，显式关过才保持关闭） */
const edgeToEdge = ref(localStorage.getItem(EDGE_KEY) !== '0')

watch(edgeToEdge, (v) => localStorage.setItem(EDGE_KEY, v ? '1' : '0'))

/** 浏览器全屏状态（跟随 fullscreenchange，含 ESC / 系统手势退出） */
const fullscreen = ref(document.fullscreenElement !== null)

document.addEventListener('fullscreenchange', () => {
  fullscreen.value = document.fullscreenElement !== null
})

/** 进入 / 退出浏览器全屏（需用户手势触发，失败时静默忽略） */
async function setFullscreen(on: boolean): Promise<void> {
  try {
    if (on && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen()
    } else if (!on && document.fullscreenElement) {
      await document.exitFullscreen()
    }
  } catch {
    /* ignore：浏览器策略可能拒绝（如非用户手势） */
  }
}

/** 聊天区宽度（消息列表与底部输入区的共同最大宽度，px；640–1280，默认 896 比旧版 768 略宽） */
const CHAT_WIDTH_KEY = 'somoe-chat-width'

function readChatWidth(): number {
  const n = Number(localStorage.getItem(CHAT_WIDTH_KEY))
  return Number.isFinite(n) && n >= 640 && n <= 1280 ? Math.round(n) : 896
}

const chatWidth = ref(readChatWidth())

watch(chatWidth, (v) => localStorage.setItem(CHAT_WIDTH_KEY, String(v)))

/** 消息正文字号（px，12–22 动态调节，默认 14；CSS 变量 --msg-font-size 消费） */
export const MSG_FONT_MIN = 12
export const MSG_FONT_MAX = 22
const MSG_FONT_DEFAULT = 14

const FONT_SIZE_KEY = 'somoe-chat-font-size'

function clampFontSize(n: number): number {
  return Math.min(MSG_FONT_MAX, Math.max(MSG_FONT_MIN, Math.round(n)))
}

/** 读取字号（兼容旧版 s/m/l 档位值：s=13 / m=14 / l=16） */
function readFontSize(): number {
  const raw = localStorage.getItem(FONT_SIZE_KEY)
  if (raw === 's') return 13
  if (raw === 'm') return 14
  if (raw === 'l') return 16
  const n = Number(raw)
  return Number.isFinite(n) ? clampFontSize(n) : MSG_FONT_DEFAULT
}

const msgFontSize = ref<number>(readFontSize())

/** 应用字号到根元素 CSS 变量 */
function applyFontSize(size: number): void {
  document.documentElement.style.setProperty('--msg-font-size', `${clampFontSize(size)}px`)
}

applyFontSize(msgFontSize.value)

watch(msgFontSize, (v) => {
  const px = clampFontSize(v)
  localStorage.setItem(FONT_SIZE_KEY, String(px))
  applyFontSize(px)
})

/** 界面整体缩放（根字号倍率，rem 布局全部跟随；0.8–1.35 共 8 档） */
export type UiScale = '0.8' | '0.85' | '0.95' | '1' | '1.05' | '1.1' | '1.25' | '1.35'

const UI_SCALE_KEY = 'somoe-chat-ui-scale'

const UI_SCALES: readonly UiScale[] = ['0.8', '0.85', '0.95', '1', '1.05', '1.1', '1.25', '1.35']

function readUiScale(): UiScale {
  const v = localStorage.getItem(UI_SCALE_KEY)
  return UI_SCALES.includes(v as UiScale) ? (v as UiScale) : '1'
}

const uiScale = ref<UiScale>(readUiScale())

/** 应用缩放：改根字号（16px 基准），Tailwind rem 布局整体跟随 */
function applyUiScale(scale: UiScale): void {
  document.documentElement.style.fontSize = `${Math.round(16 * Number(scale))}px`
}

applyUiScale(uiScale.value)

watch(uiScale, (v) => {
  localStorage.setItem(UI_SCALE_KEY, v)
  applyUiScale(v)
})

/** 聊天区背景（和纸纹理，纯 CSS 图案；CSS 消费 data-chat-bg 属性；custom = 自定义背景图） */
export type ChatBackground = 'plain' | 'grid' | 'dots' | 'waves' | 'blossom' | 'custom'

const CHAT_BG_KEY = 'somoe-chat-background'

const CHAT_BGS: readonly ChatBackground[] = ['plain', 'grid', 'dots', 'waves', 'blossom', 'custom']

function readChatBackground(): ChatBackground {
  const v = localStorage.getItem(CHAT_BG_KEY)
  return CHAT_BGS.includes(v as ChatBackground) ? (v as ChatBackground) : 'plain'
}

const chatBackground = ref<ChatBackground>(readChatBackground())

watch(chatBackground, (v) => localStorage.setItem(CHAT_BG_KEY, v))

/** 自定义聊天背景图（dataURL，上传时已压缩；空串 = 未设置） */
const CUSTOM_BG_KEY = 'somoe-chat-custom-bg'

const customChatBg = ref(localStorage.getItem(CUSTOM_BG_KEY) ?? '')

/** 保存自定义背景图；localStorage 超限时返回 false（调用方提示） */
function setCustomChatBg(dataUrl: string): boolean {
  try {
    localStorage.setItem(CUSTOM_BG_KEY, dataUrl)
  } catch {
    return false
  }
  customChatBg.value = dataUrl
  return true
}

/** 清除自定义背景图（并回落到 plain） */
function clearCustomChatBg(): void {
  localStorage.removeItem(CUSTOM_BG_KEY)
  customChatBg.value = ''
  if (chatBackground.value === 'custom') chatBackground.value = 'plain'
}

/** 紧凑模式：消息间距收紧、隐藏逐条时间行（日期分隔仍保留） */
const COMPACT_KEY = 'somoe-chat-compact'

const compactMode = ref(localStorage.getItem(COMPACT_KEY) === '1')

watch(compactMode, (v) => localStorage.setItem(COMPACT_KEY, v ? '1' : '0'))

/** 链接预览卡：消息内 URL 的 og 标签预览；关闭后只显示链接文本、不加载预览配图 */
const URL_PREVIEWS_KEY = 'somoe-chat-url-previews'

const urlPreviews = ref(localStorage.getItem(URL_PREVIEWS_KEY) !== '0')

watch(urlPreviews, (v) => localStorage.setItem(URL_PREVIEWS_KEY, v ? '1' : '0'))

/** LX 分享渲染方式：'card' 卡片模式（默认，解析 body/JSON 渲染音乐播放卡 / 文章卡 / 动态卡 / 友链卡）/
 *  'richtext' 原版富文本（formatted_body 消毒渲染）；
 *  两种模式下无 formatted_body 的消息都落卡片兜底 */
export type LxShareRender = 'richtext' | 'card'

const LX_RENDER_KEY = 'somoe-chat-lx-share-render'

function readLxShareRender(): LxShareRender {
  const v = localStorage.getItem(LX_RENDER_KEY)
  return v === 'richtext' || v === 'card' ? v : 'card'
}

const lxShareRender = ref<LxShareRender>(readLxShareRender())

watch(lxShareRender, (v) => localStorage.setItem(LX_RENDER_KEY, v))

/** 外链点击确认：开启后点消息里的链接先弹确认条（显示完整目标地址）再打开，防钓鱼 */
const CONFIRM_LINKS_KEY = 'somoe-chat-confirm-links'

const confirmLinks = ref(localStorage.getItem(CONFIRM_LINKS_KEY) === '1')

watch(confirmLinks, (v) => localStorage.setItem(CONFIRM_LINKS_KEY, v ? '1' : '0'))

/** 发送键行为：开 = Enter 或 Ctrl/Cmd+Enter 发送、Shift+Enter 换行；关 = Enter 换行、仅 Ctrl/Cmd+Enter 发送 */
const ENTER_TO_SEND_KEY = 'somoe-chat-enter-to-send'

const enterToSend = ref(localStorage.getItem(ENTER_TO_SEND_KEY) !== '0')

watch(enterToSend, (v) => localStorage.setItem(ENTER_TO_SEND_KEY, v ? '1' : '0'))

/** 隐私预览：开 = 房间列表消息预览替换成「收到新消息」，防旁人窥屏 */
const PRIVACY_PREVIEW_KEY = 'somoe-chat-privacy-preview'

const privacyPreview = ref(localStorage.getItem(PRIVACY_PREVIEW_KEY) === '1')

watch(privacyPreview, (v) => localStorage.setItem(PRIVACY_PREVIEW_KEY, v ? '1' : '0'))

/** 消息操作触发方式：'hover' 悬停浮出操作栏 / 'contextmenu' 右键菜单（默认，触屏长按不受影响） */
export type MessageActionsMode = 'hover' | 'contextmenu'

const MSG_ACTIONS_KEY = 'somoe-chat-message-actions-mode'

function readMessageActionsMode(): MessageActionsMode {
  const v = localStorage.getItem(MSG_ACTIONS_KEY)
  return v === 'hover' || v === 'contextmenu' ? v : chatConfig.messageActionsMode
}

const messageActionsMode = ref<MessageActionsMode>(readMessageActionsMode())

watch(messageActionsMode, (v) => localStorage.setItem(MSG_ACTIONS_KEY, v))

/** 节日氛围特效：圣诞飘雪 / 跨年彩带 / 情人节花瓣（Canvas 粒子，纯装饰；默认关闭，用户手动开启） */
const FESTIVE_KEY = 'somoe-chat-festive-effects'

const festiveEffects = ref(localStorage.getItem(FESTIVE_KEY) === '1')

watch(festiveEffects, (v) => localStorage.setItem(FESTIVE_KEY, v ? '1' : '0'))

/** 强调色（和纸色板替换 accent；default = 主题自带蜜桃橘/暗色暖珊瑚；CSS 消费 html[data-accent]） */
export type AccentChoice =
  | 'default'
  | 'coral'
  | 'rose'
  | 'grape'
  | 'ocean'
  | 'matcha'
  | 'sunset'
  | 'sakura'

const ACCENT_KEY = 'somoe-chat-accent'

const ACCENTS: readonly AccentChoice[] = [
  'default',
  'coral',
  'rose',
  'grape',
  'ocean',
  'matcha',
  'sunset',
  'sakura',
]

function readAccent(): AccentChoice {
  const v = localStorage.getItem(ACCENT_KEY)
  return ACCENTS.includes(v as AccentChoice) ? (v as AccentChoice) : 'default'
}

const accentChoice = ref<AccentChoice>(readAccent())

/** 是否启用自定义强调色（默认关闭：不加 data-accent，完全使用主题自带配色） */
const ACCENT_ENABLED_KEY = 'somoe-chat-accent-enabled'

const accentEnabled = ref(localStorage.getItem(ACCENT_ENABLED_KEY) === '1')

/** 应用强调色到根元素 data-accent（仅「启用且非默认」时覆盖；style.css 亮暗各自适配） */
function applyAccent(enabled: boolean, choice: AccentChoice): void {
  if (!enabled || choice === 'default') delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = choice
}

applyAccent(accentEnabled.value, accentChoice.value)

watch([accentChoice, accentEnabled], () => {
  localStorage.setItem(ACCENT_KEY, accentChoice.value)
  localStorage.setItem(ACCENT_ENABLED_KEY, accentEnabled.value ? '1' : '0')
  applyAccent(accentEnabled.value, accentChoice.value)
})

/**
 * 主题风格：journal 手账（默认，奶油纸 × 夜星）/ plain 纯色（纯白 × 纯黑对应）/
 * christmas 圣诞（暖纸 × 松绿夜色，亮暗双版）；CSS 消费 html[data-theme-style]
 */
export type ThemeStyle = 'journal' | 'plain' | 'christmas'

const THEME_STYLE_KEY = 'somoe-chat-theme-style'

function readThemeStyle(): ThemeStyle {
  const v = localStorage.getItem(THEME_STYLE_KEY)
  // 默认主题：圣诞（明暗双版）；已存 journal/plain 的沿用用户选择
  if (v === 'journal' || v === 'plain') return v
  return 'christmas'
}

const themeStyle = ref<ThemeStyle>(readThemeStyle())

/** 应用主题风格（journal = 移除属性，走 CSS 默认手账色板） */
function applyThemeStyle(style: ThemeStyle): void {
  if (style === 'journal') delete document.documentElement.dataset.themeStyle
  else document.documentElement.dataset.themeStyle = style
}

applyThemeStyle(themeStyle.value)

watch(themeStyle, (v) => {
  localStorage.setItem(THEME_STYLE_KEY, v)
  applyThemeStyle(v)
  syncMetaThemeColor()
})

/** 界面字体：system 系统默认 / kuaile 站酷快乐体 / inter（Inter 西文 + 系统中文字体回退） */
export type UiFont = 'system' | 'kuaile' | 'inter'

const UI_FONT_KEY = 'somoe-chat-ui-font'

function readUiFont(): UiFont {
  const v = localStorage.getItem(UI_FONT_KEY)
  return v === 'kuaile' || v === 'inter' ? v : 'system'
}

const uiFont = ref<UiFont>(readUiFont())

/** 应用界面字体（CSS 消费 html[data-ui-font]，body 字体栈跟随 --font-ui） */
function applyUiFont(font: UiFont): void {
  if (font === 'system') delete document.documentElement.dataset.uiFont
  else document.documentElement.dataset.uiFont = font
}

applyUiFont(uiFont.value)

watch(uiFont, (v) => {
  localStorage.setItem(UI_FONT_KEY, v)
  applyUiFont(v)
})

/** 界面字重：300 细 / 400 常规 / 500 中粗 / 600 加粗（CSS 变量 --font-weight-ui，body 继承到标题与按钮） */
export type UiWeight = '300' | '400' | '500' | '600'

const UI_WEIGHT_KEY = 'somoe-chat-ui-weight'

const UI_WEIGHTS: readonly UiWeight[] = ['300', '400', '500', '600']

function readUiWeight(): UiWeight {
  const v = localStorage.getItem(UI_WEIGHT_KEY)
  return UI_WEIGHTS.includes(v as UiWeight) ? (v as UiWeight) : '400'
}

const uiWeight = ref<UiWeight>(readUiWeight())

function applyUiWeight(weight: UiWeight): void {
  document.documentElement.style.setProperty('--font-weight-ui', weight)
}

applyUiWeight(uiWeight.value)

watch(uiWeight, (v) => {
  localStorage.setItem(UI_WEIGHT_KEY, v)
  applyUiWeight(v)
})

/** 房间信息展示方式：panel 菜单信息面板（默认，参考设置面板）/ drawer 右侧抽屉 */
export type RoomInfoStyle = 'panel' | 'drawer'

const ROOM_INFO_STYLE_KEY = 'somoe-chat-room-info-style'

const roomInfoStyle = ref<RoomInfoStyle>(
  localStorage.getItem(ROOM_INFO_STYLE_KEY) === 'drawer' ? 'drawer' : 'panel',
)

watch(roomInfoStyle, (v) => localStorage.setItem(ROOM_INFO_STYLE_KEY, v))

/** 联邦共享表情包（房间状态里的 m.room.image_pack 等）：默认启用 */
const FED_STICKERS_KEY = 'somoe-chat-fed-stickers'

const federatedStickersEnabled = ref(localStorage.getItem(FED_STICKERS_KEY) !== '0')

watch(federatedStickersEnabled, (v) => localStorage.setItem(FED_STICKERS_KEY, v ? '1' : '0'))

/**
 * 边缘高光：卡片光晕 / 投影 / 背景光斑（默认关闭 = 去掉高光，界面更透亮简洁；
 * CSS 消费 html[data-highlight]，'0' 时阴影归零、背景光斑移除）
 */
const HIGHLIGHT_KEY = 'somoe-chat-edge-highlight'

const edgeHighlight = ref(localStorage.getItem(HIGHLIGHT_KEY) === '1')

function applyEdgeHighlight(on: boolean): void {
  document.documentElement.dataset.highlight = on ? '1' : '0'
}

applyEdgeHighlight(edgeHighlight.value)

watch(edgeHighlight, (v) => {
  localStorage.setItem(HIGHLIGHT_KEY, v ? '1' : '0')
  applyEdgeHighlight(v)
})

export function useAppSettings() {
  return {
    edgeToEdge,
    fullscreen,
    setFullscreen,
    msgFontSize,
    chatWidth,
    uiScale,
    chatBackground,
    customChatBg,
    setCustomChatBg,
    clearCustomChatBg,
    compactMode,
    urlPreviews,
    lxShareRender,
    confirmLinks,
    enterToSend,
    messageActionsMode,
    privacyPreview,
    festiveEffects,
    accentChoice,
    accentEnabled,
    themeStyle,
    uiFont,
    uiWeight,
    roomInfoStyle,
    federatedStickersEnabled,
    edgeHighlight,
  }
}
