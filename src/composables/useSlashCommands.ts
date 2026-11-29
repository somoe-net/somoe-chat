/**
 * 斜杠命令输入辅助：正文以 / 开头（无空格）时弹出命令提示浮层，
 * 键盘/点击补全为 `/命令 `；发送时解析命令
 * （/me → m.emote 动作消息，/shrug 等表情命令把表情追加到消息尾部）。
 * MessageComposer / ThreadPanel 共用。
 */
import { computed, nextTick, ref, watch, type Ref } from 'vue'

/** 命令定义 */
export interface SlashCommand {
  /** 命令名（含 /，小写） */
  cmd: string
  /** 浮层里的说明 */
  desc: string
  /** 用法示例 */
  usage: string
  /** emote = 第三人称动作消息；append = 表情追加到消息尾部 */
  kind: 'emote' | 'append'
  /** append 类命令追加的表情文本 */
  face?: string
}

/** 支持的命令表（浮层顺序即展示顺序） */
export const SLASH_COMMANDS: SlashCommand[] = [
  { cmd: '/me', desc: '发送动作消息（* 某人做了什么）', usage: '/me 动作内容', kind: 'emote' },
  {
    cmd: '/shrug',
    desc: '¯\\_(ツ)_/¯',
    usage: '/shrug [消息]',
    kind: 'append',
    face: '¯\\_(ツ)_/¯',
  },
  {
    cmd: '/tableflip',
    desc: '(╯°□°）╯︵ ┻━┻',
    usage: '/tableflip [消息]',
    kind: 'append',
    face: '(╯°□°）╯︵ ┻━┻',
  },
  {
    cmd: '/unflip',
    desc: '┬─┬ ノ( ゜-゜ノ)',
    usage: '/unflip [消息]',
    kind: 'append',
    face: '┬─┬ ノ( ゜-゜ノ)',
  },
  {
    cmd: '/lenny',
    desc: '( ͡° ͜ʖ ͡°)',
    usage: '/lenny [消息]',
    kind: 'append',
    face: '( ͡° ͜ʖ ͡°)',
  },
]

/** 发送时命令解析结果 */
export interface SlashApplied {
  kind: 'emote' | 'text'
  body: string
}

export function useSlashCommands(text: Ref<string>, enabled: Ref<boolean>) {
  const open = ref(false)
  const index = ref(0)

  /** 当前匹配的命令（正文 / 开头、无空格、命令名前缀匹配；编辑模式不弹） */
  const candidates = computed<SlashCommand[]>(() => {
    if (!enabled.value) return []
    const t = text.value
    if (!t.startsWith('/') || t.includes(' ')) return []
    const q = t.slice(1).toLowerCase()
    return SLASH_COMMANDS.filter((c) => c.cmd.slice(1).startsWith(q))
  })

  watch(candidates, (list) => {
    const shouldOpen = list.length > 0
    if (shouldOpen !== open.value) open.value = shouldOpen
    index.value = 0
  })

  /** 选中命令：补全为 `/命令 ` 并聚焦 */
  async function pick(c: SlashCommand, el: HTMLTextAreaElement | null): Promise<void> {
    text.value = `${c.cmd} `
    open.value = false
    await nextTick()
    el?.focus()
    const pos = text.value.length
    el?.setSelectionRange(pos, pos)
  }

  /** 键盘导航：浮层开着时拦截方向键/Enter/Tab/Esc；返回 true = 已消费 */
  function onKey(e: KeyboardEvent, el: HTMLTextAreaElement | null): boolean {
    if (!open.value || candidates.value.length === 0) return false
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      index.value = (index.value + 1) % candidates.value.length
      return true
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      index.value = (index.value - 1 + candidates.value.length) % candidates.value.length
      return true
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault()
      void pick(candidates.value[index.value] ?? candidates.value[0]!, el)
      return true
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      open.value = false
      return true
    }
    return false
  }

  /**
   * 发送时解析命令：完整 `/命令` 或 `/命令 参数` 才命中。
   * 返回 null = 不是命令（原样发送）；/me 无参数也返回 null。
   */
  function apply(body: string): SlashApplied | null {
    const m = /^(\/[A-Za-z]+)(?:\s+([\s\S]*))?$/.exec(body)
    if (!m) return null
    const def = SLASH_COMMANDS.find((c) => c.cmd === m[1]!.toLowerCase())
    if (!def) return null
    const rest = (m[2] ?? '').trim()
    if (def.kind === 'emote') {
      if (!rest) return null
      return { kind: 'emote', body: rest }
    }
    return { kind: 'text', body: rest ? `${rest} ${def.face}` : def.face! }
  }

  return { open, index, candidates, pick, onKey, apply }
}
