/**
 * somoe-chat 全局配置：品牌、默认服务器、同步参数
 * 改这里即可全局生效
 *
 * 与具体部署实例相关的数据（联邦站点列表、关于页链接、主理人卡、注册联系
 * 邮箱、自动加入房间）集中在 ./instance.ts，干净模板见 instance.example.ts。
 */
import { instanceConfig } from './instance'

/** 登录页「互联联邦」下拉里的联邦服务器（朋友博客各自部署的聊天室，同一联邦网络） */
export interface FederationServer {
  /** 服务器基址（登录用，选中外站用户即可用自己账号登录） */
  url: string
  /** 展示名（对方聊天室的名字） */
  label: string
  /** 对方聊天室地址 */
  site: string
  /** 站点名（对方博客名，关于页展示用） */
  siteName?: string
  /** 站点简介（关于页展示用） */
  description?: string
  /** 站点图标（关于页展示用，加载失败回退首字） */
  icon?: string
  /** 站点主色（关于页图标回退底色） */
  color?: string
  /** 博客主页地址 */
  blog?: string
}

/** 关于页「链接」卡片条目 */
export interface AboutLink {
  /** 图标类型（关于页按此选择图标） */
  icon: 'globe' | 'home' | 'download' | 'code'
  /** 主标题 */
  title: string
  /** 标题右侧小字备注 */
  note?: string
  /** 副标题（第二行小字展示） */
  subtitle: string
  /** 跳转地址 */
  url: string
}

/** 关于页「主理人」卡片（null = 不展示该卡片） */
export interface AboutOwner {
  /** 展示名 */
  name: string
  /** 服务器地址（展示名旁的 mono 小字） */
  server: string
  /** 头像地址（加载失败回退首字母） */
  avatar?: string
  /** 头像/回退底色 */
  color?: string
  /** 一句话简介 */
  description?: string
  /** 博客链接（不填则不显示「博客」入口） */
  blogUrl?: string
  /** 聊天室链接（不填则不显示「聊天室」入口） */
  chatUrl?: string
}

/** 站点实例配置：与具体部署相关的数据，实现在 ./instance.ts */
export interface InstanceConfig {
  /** 登录页「互联联邦」分组的联邦服务器（空数组则相关 UI 自动隐藏） */
  federatedHomeservers: FederationServer[]
  /** 关于页「链接」卡片条目（空数组则隐藏该卡片） */
  aboutLinks: AboutLink[]
  /** 关于页「主理人」卡片（null = 不展示） */
  aboutOwner: AboutOwner | null
  /** 注册页「申请邀请码」联系邮箱（空字符串则不显示该入口） */
  registerContactEmail: string
  /** 登录成功后自动加入的房间（ID/别名均可；空数组 = 不自动加入） */
  autoJoinRooms: string[]
}

export interface ChatConfig {
  /** 软件版本号（界面展示，改这里即可全局生效） */
  appVersion: string
  /** 品牌名前半段（普通颜色） */
  brandStart: string
  /** 品牌名后半段（高亮色） */
  brandAccent: string
  /** 默认 Matrix 服务器（Tuwunel 后端） */
  defaultHomeserver: string
  /** 登录页「Matrix 服务器」下拉预设列表（首项应为 defaultHomeserver，手动输入不受限） */
  knownHomeservers: string[]
  /** 登录页「互联联邦」分组：联邦 Matrix 服务器（同一网络，选中即可以对方账号登录） */
  federatedHomeservers: FederationServer[]
  /** 关于页「链接」卡片条目（空数组则隐藏该卡片） */
  aboutLinks: AboutLink[]
  /** 关于页「主理人」卡片（null = 不展示） */
  aboutOwner: AboutOwner | null
  /** 登录设备名（在别的客户端「会话」里显示的名字） */
  deviceName: string
  /** /sync 长轮询挂起时间（毫秒） */
  syncTimeoutMs: number
  /** 初始同步时每个房间拉取的时间线条数 */
  timelineLimit: number
  /** 「查看更早的消息」每页条数 */
  historyPageSize: number
  /** 滚动接近顶部时自动加载更早历史（false 时仅保留「查看更早的消息」按钮） */
  historyAutoLoad: boolean
  /** 自动加载触发阈值（px）：滚动位置距顶部小于该值时触发一次分页 */
  historyAutoLoadThreshold: number
  /** 每个房间在内存里最多保留的事件条数 */
  maxRoomTimeline: number
  /** 登录成功后自动加入的房间（ID/别名均可；联邦别名需服务器开通 federation） */
  autoJoinRooms: string[]
  /** 是否显示注册入口（false 只隐藏 UI，注册逻辑保留，改回 true 即恢复） */
  allowRegister: boolean
  /** 注册页「申请邀请码」联系邮箱（空字符串则不显示该入口） */
  registerContactEmail: string
  /**
   * 注册成功后自动设置的昵称后缀（如「昵称 · 站点名」，空字符串 = 不加后缀）。
   * 客户端拼接为 `${昵称} ${后缀}`；SSO 建档由服务端
   * TUWUNEL_REGISTRATION__DISPLAYNAME_SUFFIX 追加（空格分隔，格式保持一致）。
   */
  registerNameSuffix: string
  /**
   * 消息操作触发方式：
   * - 'contextmenu'（默认）：桌面右键消息弹上下文菜单，悬停不浮出操作栏
   * - 'hover'：悬停消息自动浮出操作栏（右键菜单同样可用）
   * 触屏长按唤出操作栏不受该配置影响（移动端无 hover / 右键）
   */
  messageActionsMode: 'hover' | 'contextmenu'
  /** 左侧房间栏默认宽度（px，拖拽分割线调节，双击分割线复位到该值） */
  sidebarDefaultWidth: number
  /** 左侧房间栏最小宽度（px，拖拽不会拖到比这更窄） */
  sidebarMinWidth: number
  /** 右侧聊天区最小宽度（px；实际取该值与「视窗一半」中的较大者，聊天区始终至少占视窗 50%） */
  chatMinWidth: number
}

export const chatConfig: ChatConfig = {
  appVersion: '0.1.9',
  brandStart: 'somoe',
  brandAccent: 'chat',
  defaultHomeserver: 'https://chat.gbk.ink',
  knownHomeservers: ['https://chat.gbk.ink', 'https://matrix.org'],
  federatedHomeservers: instanceConfig.federatedHomeservers,
  aboutLinks: instanceConfig.aboutLinks,
  aboutOwner: instanceConfig.aboutOwner,
  deviceName: 'somoe-chat',
  syncTimeoutMs: 30000,
  timelineLimit: 40,
  historyPageSize: 30,
  historyAutoLoad: true,
  historyAutoLoadThreshold: 160,
  maxRoomTimeline: 500,
  autoJoinRooms: instanceConfig.autoJoinRooms,
  allowRegister: true,
  registerContactEmail: instanceConfig.registerContactEmail,
  registerNameSuffix: '',
  messageActionsMode: 'contextmenu',
  sidebarDefaultWidth: 320,
  sidebarMinWidth: 346,
  chatMinWidth: 900,
}

/** localStorage 键名 */
export const SESSION_STORAGE_KEY = 'somoe-chat-session'
export const SYNC_TOKEN_KEY_PREFIX = 'somoe-chat-sync:'

/** 项目作者（关于页页脚展示） */
export interface AppAuthor {
  /** 昵称 */
  name: string
  /** 博客地址 */
  blog: string
}

export const appAuthor: AppAuthor = {
  name: 'QiuMonster',
  blog: 'https://somoe.xyz',
}

export default chatConfig
