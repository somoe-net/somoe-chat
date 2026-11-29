/**
 * 动态表情（Lottie）：开源表情 + QQ 表情
 * 源数据在 sticker_library/lottie/（裸 JSON），运行时统一加载
 * sticker_library/dotlottie/ 压缩包（utils/dotLottie.ts loadLottieData）；
 * 消息以文本标记 `[lottie:名称]` 传输，渲染端解析为动画。
 */

export interface LottieFace {
  /** 表情名（不含扩展名；裸 JSON 在 sticker_library/lottie/，压缩包在 sticker_library/dotlottie/） */
  name: string
  /** 中文标签（面板 title / 无障碍） */
  label: string
}

/** 消息体标记：`[lottie:name]` */
export function lottieMark(name: string): string {
  return `[lottie:${name}]`
}

/** 从消息体解析动态表情名；非标记消息返回 null */
export function lottieNameOf(body: string): string | null {
  const match = /^\[lottie:([a-z0-9-]+)\]$/.exec(body.trim())
  return match ? match[1]! : null
}

/** 从消息体解析 dotLottie 表情名（历史消息兼容，`[dl:名称]` 与 `[lottie:名称]` 渲染管线已统一）；非标记消息返回 null */
export function dotLottieNameOf(body: string): string | null {
  const match = /^\[dl:([a-z0-9-]+)\]$/.exec(body.trim())
  return match ? match[1]! : null
}

/** 开源动态表情（lottie 源目录非 qq 前缀文件） */
export const LOTTIE_OPEN: LottieFace[] = [
  { name: 'aini', label: '爱你' },
  { name: 'bianpao', label: '鞭炮' },
  { name: 'bixin', label: '比心' },
  { name: 'caigou', label: '柴犬' },
  { name: 'cool', label: '酷' },
  { name: 'daku', label: '大哭' },
  { name: 'exin', label: '恶心' },
  { name: 'fan', label: '烦' },
  { name: 'foxi', label: '佛系' },
  { name: 'gandong', label: '感动' },
  { name: 'gongzuo', label: '工作' },
  { name: 'huang', label: '慌' },
  { name: 'jingxia', label: '惊吓' },
  { name: 'jiong', label: '囧' },
  { name: 'kaixin', label: '开心' },
  { name: 'meiku', label: '美哭' },
  { name: 'meishi', label: '美食' },
  { name: 're', label: '热' },
  { name: 'shengqi', label: '生气' },
  { name: 'shengri', label: '生日' },
  { name: 'shuijiao', label: '睡觉' },
  { name: 'tietie', label: '贴贴' },
  { name: 'wangpan', label: '网盘' },
  { name: 'wenhao', label: '问号' },
  { name: 'wuzui', label: '捂嘴' },
  { name: 'xiaoku', label: '笑哭' },
  { name: 'yanhua', label: '烟花' },
]

/** QQ 动态表情（lottie 源目录 qq 前缀文件） */
export const LOTTIE_QQ: LottieFace[] = [
  { name: 'qq-5-5', label: 'QQ表情' },
  { name: 'qq-181-181', label: 'QQ表情' },
  { name: 'qq-311-311', label: 'QQ表情' },
  { name: 'qq-314-314', label: 'QQ表情' },
  { name: 'qq-317-317', label: 'QQ表情' },
  { name: 'qq-318-318', label: 'QQ表情' },
  { name: 'qq-320-320', label: 'QQ表情' },
  { name: 'qq-337-337', label: 'QQ表情' },
  { name: 'qq-338-338', label: 'QQ表情' },
  { name: 'qq-341-341', label: 'QQ表情' },
  { name: 'qq-342-342', label: 'QQ表情' },
  { name: 'qq-343-343', label: 'QQ表情' },
  { name: 'qq-344-344', label: 'QQ表情' },
  { name: 'qq-346-346', label: 'QQ表情' },
  { name: 'qq-349-349', label: 'QQ表情' },
  { name: 'qq-351-351', label: 'QQ表情' },
  { name: 'qq-360-360', label: 'QQ表情' },
  { name: 'qq-361-361', label: 'QQ表情' },
  { name: 'qq-363-363', label: 'QQ表情' },
  { name: 'qq-364-364', label: 'QQ表情' },
  { name: 'qq-365-365', label: 'QQ表情' },
  { name: 'qq-367-367', label: 'QQ表情' },
  { name: 'qq-371-371', label: 'QQ表情' },
  { name: 'qq-372-372', label: 'QQ表情' },
  { name: 'qq-373-373', label: 'QQ表情' },
  { name: 'qq-375-375', label: 'QQ表情' },
  { name: 'qq-377-377', label: 'QQ表情' },
  { name: 'qq-378-378', label: 'QQ表情' },
  { name: 'qq-379-379', label: 'QQ表情' },
  { name: 'qq-380-380', label: 'QQ表情' },
  { name: 'qq-381-381', label: 'QQ表情' },
  { name: 'qq-382-382', label: 'QQ表情' },
  { name: 'qq-383-383', label: 'QQ表情' },
  { name: 'qq-384-384', label: 'QQ表情' },
  { name: 'qq-385-385', label: 'QQ表情' },
  { name: 'qq-387-387', label: 'QQ表情' },
  { name: 'qq-388-388', label: 'QQ表情' },
  { name: 'qq-390-390', label: 'QQ表情' },
  { name: 'qq-391-391', label: 'QQ表情' },
  { name: 'qq-395-395', label: 'QQ表情' },
  { name: 'qq-397-397', label: 'QQ表情' },
  { name: 'qq-398-398', label: 'QQ表情' },
  { name: 'qq-400-400', label: 'QQ表情' },
  { name: 'qq-402-402', label: 'QQ表情' },
  { name: 'qq-403-403', label: 'QQ表情' },
  { name: 'qq-404-404', label: 'QQ表情' },
  { name: 'qq-405-405', label: 'QQ表情' },
  { name: 'qq-407-407', label: 'QQ表情' },
  { name: 'qq-408-408', label: 'QQ表情' },
  { name: 'qq-409-409', label: 'QQ表情' },
  { name: 'qq-410-410', label: 'QQ表情' },
  { name: 'qq-412-412', label: 'QQ表情' },
  { name: 'qq-425-425', label: 'QQ表情' },
  { name: 'qq-427-427', label: 'QQ表情' },
  { name: 'qq-450-450', label: 'QQ表情' },
  { name: 'qq-451-451', label: 'QQ表情' },
  { name: 'qq-452-452', label: 'QQ表情' },
  { name: 'qq-453-453', label: 'QQ表情' },
  { name: 'qq-454-454', label: 'QQ表情' },
  { name: 'qq-455-455', label: 'QQ表情' },
  { name: 'qq-456-456', label: 'QQ表情' },
  { name: 'qq-457-457', label: 'QQ表情' },
  { name: 'qq-458-458', label: 'QQ表情' },
  { name: 'qq-460-460', label: 'QQ表情' },
  { name: 'qq-461-461', label: 'QQ表情' },
  { name: 'qq-462-462', label: 'QQ表情' },
  { name: 'qq-468-468', label: 'QQ表情' },
  { name: 'qq-469-469', label: 'QQ表情' },
  { name: 'qq-472-472', label: 'QQ表情' },
  { name: 'qq-474-474', label: 'QQ表情' },
  { name: 'qq-475-475', label: 'QQ表情' },
  { name: 'qq-476-476', label: 'QQ表情' },
  { name: 'qq-477-477', label: 'QQ表情' },
  { name: 'qq-478-478', label: 'QQ表情' },
  { name: 'qq-479-479', label: 'QQ表情' },
  { name: 'qq-481-481', label: 'QQ表情' },
  { name: 'qq-482-482', label: 'QQ表情' },
  { name: 'qq-483-483', label: 'QQ表情' },
  { name: 'qq-484-484', label: 'QQ表情' },
  { name: 'qq-489-489', label: 'QQ表情' },
  { name: 'qq-490-490', label: 'QQ表情' },
  { name: 'qq-491-491', label: 'QQ表情' },
  { name: 'qq-492-492', label: 'QQ表情' },
  { name: 'qq-493-493', label: 'QQ表情' },
]

/**
 * lottie 包 → 面板名录（config/packs.ts 的 kind 'lottie' 包按 id 取这里）。
 * 渲染统一走 dotlottie 优先（utils/dotLottie.ts loadLottieData），包只影响面板分组。
 */
export const LOTTIE_PACK_FACES: Record<string, LottieFace[]> = {
  open: LOTTIE_OPEN,
  qq: LOTTIE_QQ,
}
