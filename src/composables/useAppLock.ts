import { ref } from 'vue'

const PIN_HASH_KEY = 'somoe-chat-pin-hash'

/** 已设置的 PIN 哈希（SHA-256 hex）；空串 = 未启用应用锁 */
const pinHash = ref(localStorage.getItem(PIN_HASH_KEY) ?? '')

/** 当前是否处于锁定状态（启用后启动 / 刷新即锁定；解锁前遮住整个界面） */
const locked = ref(pinHash.value !== '')

/** SHA-256 → 64 位十六进制（WebCrypto subtle，https / localhost 环境可用） */
async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/** 设置 / 修改 PIN（4-6 位数字），成功返回 true */
async function setPin(pin: string): Promise<boolean> {
  if (!/^\d{4,6}$/.test(pin)) return false
  pinHash.value = await sha256Hex(pin)
  localStorage.setItem(PIN_HASH_KEY, pinHash.value)
  return true
}

/** 尝试解锁：匹配成功解锁并返回 true */
async function tryUnlock(pin: string): Promise<boolean> {
  if (pinHash.value === '') return true
  const h = await sha256Hex(pin)
  if (h === pinHash.value) {
    locked.value = false
    return true
  }
  return false
}

/** 关闭应用锁（调用前需先 tryUnlock 验证旧 PIN） */
function clearPin(): void {
  pinHash.value = ''
  locked.value = false
  localStorage.removeItem(PIN_HASH_KEY)
}

/** 立即锁定（已设置 PIN 时） */
function lockNow(): void {
  if (pinHash.value !== '') locked.value = true
}

export function useAppLock() {
  return { pinHash, locked, setPin, tryUnlock, clearPin, lockNow }
}
