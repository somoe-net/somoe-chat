import { ref } from 'vue'
import { matrix } from '../lib/matrix/client'

/** 一条「稍后提醒我」条目（本地 localStorage，不云同步） */
export interface ReminderEntry {
  /** 去重键：`roomId/eventId`，一条消息同时只有一个提醒 */
  key: string
  roomId: string
  eventId: string
  /** 设置时的房间显示名快照（跳转提示用） */
  roomName: string
  /** 消息摘要（到点提醒与桌面通知文案） */
  text: string
  /** 到点时间戳（ms） */
  ts: number
}

const STORAGE_KEY = 'somoe-chat-reminders'
const TICK_MS = 15 * 1000

/** 容错解析 localStorage（坏数据当空表；只收字段齐全且时间未过期太久远的条目） */
function load(): ReminderEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    const out: ReminderEntry[] = []
    for (const item of parsed) {
      if (typeof item !== 'object' || item === null) continue
      const r = item as Record<string, unknown>
      const key = typeof r['key'] === 'string' ? r['key'] : ''
      const roomId = typeof r['roomId'] === 'string' ? r['roomId'] : ''
      const eventId = typeof r['eventId'] === 'string' ? r['eventId'] : ''
      const roomName = typeof r['roomName'] === 'string' ? r['roomName'] : ''
      const text = typeof r['text'] === 'string' ? r['text'] : ''
      const ts = typeof r['ts'] === 'number' ? r['ts'] : 0
      if (!key || !roomId || !eventId || ts <= 0) continue
      out.push({ key, roomId, eventId, roomName, text, ts })
    }
    return out.sort((a, b) => a.ts - b.ts)
  } catch {
    return []
  }
}

function persist(list: ReminderEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list))
  } catch {
    /* 存储满：静默 */
  }
}

/** 未到期提醒（ts 升序） */
const reminders = ref<ReminderEntry[]>([])
/** 已到期、等用户处理的提醒（ts 升序；应用内横幅消费） */
const dueReminders = ref<ReminderEntry[]>([])

/** 初始化 + 恢复上次未处理的到期条目（刷新不丢提醒） */
function init(): void {
  const now = Date.now()
  const all = load()
  reminders.value = all.filter((r) => r.ts > now)
  const due = all.filter((r) => r.ts <= now)
  // 刷新恢复的过期条目不重复弹桌面通知，只进应用内横幅
  dueReminders.value = due
  if (reminders.value.length !== all.length) persist(reminders.value)
}
init()

/** 到点弹桌面通知（前台只显示应用内横幅；遵循桌面通知开关与勿扰；点击跳到消息并清掉该条） */
function notifyDue(r: ReminderEntry): void {
  try {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    if (typeof document !== 'undefined' && !document.hidden) return
    if (!matrix.desktopNotifyEnabled.value) return
    if (matrix.dndEnabled.value) return
    const n = new Notification(`⏰ 提醒 · ${r.roomName}`, {
      body: r.text.slice(0, 80) || '到点啦，去看看这条消息',
      tag: `somoe-remind-${r.key}`,
    })
    n.onclick = (): void => {
      window.focus()
      dismissDue(r.key)
      matrix.setActiveRoom(r.roomId)
      void matrix.jumpToEvent(r.roomId, r.eventId)
    }
  } catch {
    /* 通知失败：应用内横幅兜底 */
  }
}

/** 心跳：把到期条目从未到期表搬到到期表并弹通知 */
function tick(): void {
  const now = Date.now()
  const due = reminders.value.filter((r) => r.ts <= now)
  if (due.length === 0) return
  reminders.value = reminders.value.filter((r) => r.ts > now)
  persist(reminders.value)
  dueReminders.value = [...dueReminders.value, ...due].sort((a, b) => a.ts - b.ts)
  for (const r of due) notifyDue(r)
}

if (typeof window !== 'undefined') {
  window.setInterval(tick, TICK_MS)
}

/** 该消息是否已设提醒 */
function getReminder(roomId: string, eventId: string): ReminderEntry | null {
  const key = `${roomId}/${eventId}`
  return reminders.value.find((r) => r.key === key) ?? null
}

/** 设提醒（同一条消息覆盖旧提醒） */
function addReminder(entry: Omit<ReminderEntry, 'key'>): void {
  const full: ReminderEntry = { ...entry, key: `${entry.roomId}/${entry.eventId}` }
  reminders.value = [...reminders.value.filter((r) => r.key !== full.key), full].sort(
    (a, b) => a.ts - b.ts,
  )
  persist(reminders.value)
}

/** 取消提醒（未到期表与到期表都清） */
function removeReminder(roomId: string, eventId: string): void {
  const key = `${roomId}/${eventId}`
  reminders.value = reminders.value.filter((r) => r.key !== key)
  dueReminders.value = dueReminders.value.filter((r) => r.key !== key)
  persist(reminders.value)
}

/** 到期条目处理完（知道了/跳转过）：只清到期表 */
function dismissDue(key: string): void {
  dueReminders.value = dueReminders.value.filter((r) => r.key !== key)
}

/** 跳到到期提醒对应的消息（清条目 + 切房 + 定位） */
function goDue(r: ReminderEntry): void {
  dismissDue(r.key)
  matrix.setActiveRoom(r.roomId)
  void matrix.jumpToEvent(r.roomId, r.eventId)
}

/** 提醒总数（未到期 + 未处理到期；角标用） */
function reminderCount(): number {
  return reminders.value.length + dueReminders.value.length
}

/** 消息提醒（本地「稍后提醒我」）：单例状态 + 15s 心跳 + 桌面通知 + localStorage 持久化 */
export function useReminders(): {
  reminders: typeof reminders
  dueReminders: typeof dueReminders
  getReminder: typeof getReminder
  addReminder: typeof addReminder
  removeReminder: typeof removeReminder
  dismissDue: typeof dismissDue
  goDue: typeof goDue
  reminderCount: typeof reminderCount
} {
  return {
    reminders,
    dueReminders,
    getReminder,
    addReminder,
    removeReminder,
    dismissDue,
    goDue,
    reminderCount,
  }
}
