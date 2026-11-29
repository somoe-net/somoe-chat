import { ref, watch } from 'vue'
import { chatConfig } from '../config/chat.config'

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

/** 消息正文字号（s=13px / m=14px / l=16px，CSS 变量 --msg-font-size 消费） */
type MsgFontSize = 's' | 'm' | 'l'

const FONT_SIZE_KEY = 'somoe-chat-font-size'

const FONT_SIZE_PX: Record<MsgFontSize, string> = {
  s: '13px',
  m: '14px',
  l: '16px',
}

function readFontSize(): MsgFontSize {
  const v = localStorage.getItem(FONT_SIZE_KEY)
  return v === 's' || v === 'm' || v === 'l' ? v : 'm'
}

const msgFontSize = ref<MsgFontSize>(readFontSize())

/** 应用字号到根元素 CSS 变量 */
function applyFontSize(size: MsgFontSize): void {
  document.documentElement.style.setProperty('--msg-font-size', FONT_SIZE_PX[size])
}

applyFontSize(msgFontSize.value)

watch(msgFontSize, (v) => {
  localStorage.setItem(FONT_SIZE_KEY, v)
  applyFontSize(v)
})

/** 界面整体缩放（根字号倍率，rem 布局全部跟随；0.85–1.25） */
export type UiScale = '0.85' | '0.95' | '1' | '1.1' | '1.25'

const UI_SCALE_KEY = 'somoe-chat-ui-scale'

const UI_SCALES: readonly UiScale[] = ['0.85', '0.95', '1', '1.1', '1.25']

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

/** 发送键行为：开 = Enter 发送、Shift+Enter 换行；关 = Enter 换行、Ctrl/Cmd+Enter 发送 */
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

/** 节日氛围特效：圣诞飘雪 / 跨年彩带 / 情人节花瓣（Canvas 粒子，纯装饰） */
const FESTIVE_KEY = 'somoe-chat-festive-effects'

const festiveEffects = ref(localStorage.getItem(FESTIVE_KEY) !== '0')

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

/** 应用强调色到根元素 data-accent（style.css 按色板覆盖 --color-accent，亮暗各自适配） */
function applyAccent(choice: AccentChoice): void {
  if (choice === 'default') delete document.documentElement.dataset.accent
  else document.documentElement.dataset.accent = choice
}

applyAccent(accentChoice.value)

watch(accentChoice, (v) => {
  localStorage.setItem(ACCENT_KEY, v)
  applyAccent(v)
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
  }
}
