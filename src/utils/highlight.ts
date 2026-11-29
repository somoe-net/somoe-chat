/**
 * 轻量代码语法高亮（自研，无第三方依赖）：
 * 覆盖常见语言的注释 / 字符串 / 数字 / 关键字 / 常量 / 标签六类 token，
 * 逐字符 sticky 匹配 + 全量 HTML 转义，输出安全 span 标记。
 * 消费方：MessageBubble 渲染后对 pre>code 做 innerHTML 替换。
 */
import { escapeHtml } from './format'

/** 一门语言的 token 规则（regex 一律 sticky + 内部组 non-capturing） */
interface LangRules {
  /** 块注释（优先于行注释测试） */
  blockComment?: RegExp
  /** 行注释 */
  lineComment?: RegExp
  /** 字符串（含模板串；单双引号、反引号按语言取舍） */
  string: RegExp
  /** 数字 */
  number: RegExp
  /** 标签（HTML/XML 的 <tagname） */
  tag?: RegExp
  /** 关键字（word 命中集合后整词高亮） */
  keywords: readonly string[]
  /** 常量字面量（true/false/null/None…） */
  constants?: readonly string[]
}

const JS_KEYWORDS = [
  'var', 'let', 'const', 'function', 'return', 'if', 'else', 'for', 'while', 'do',
  'switch', 'case', 'break', 'continue', 'new', 'class', 'extends', 'import',
  'from', 'export', 'default', 'try', 'catch', 'finally', 'throw', 'async',
  'await', 'typeof', 'instanceof', 'delete', 'void', 'yield', 'this', 'super',
  'static', 'get', 'set', 'of', 'in',
] as const

const TS_EXTRA = [
  'interface', 'type', 'enum', 'implements', 'private', 'public', 'protected',
  'readonly', 'namespace', 'declare', 'abstract', 'as', 'satisfies', 'unknown',
  'never', 'any', 'keyof', 'infer', 'override',
] as const

const PY_KEYWORDS = [
  'def', 'class', 'return', 'if', 'elif', 'else', 'for', 'while', 'import',
  'from', 'as', 'with', 'try', 'except', 'finally', 'raise', 'pass', 'break',
  'continue', 'lambda', 'yield', 'global', 'nonlocal', 'assert', 'del', 'in',
  'is', 'not', 'and', 'or', 'async', 'await', 'match', 'case',
] as const

const SHELL_KEYWORDS = [
  'if', 'then', 'else', 'elif', 'fi', 'for', 'do', 'done', 'while', 'until',
  'case', 'esac', 'in', 'function', 'return', 'export', 'local', 'readonly',
  'echo', 'cd', 'exit', 'set', 'source', 'alias',
] as const

const SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'INSERT', 'INTO', 'UPDATE', 'DELETE', 'JOIN',
  'LEFT', 'RIGHT', 'INNER', 'OUTER', 'FULL', 'CROSS', 'ON', 'GROUP', 'BY',
  'ORDER', 'HAVING', 'LIMIT', 'OFFSET', 'AS', 'AND', 'OR', 'NOT', 'NULL',
  'VALUES', 'SET', 'CREATE', 'TABLE', 'DROP', 'ALTER', 'INDEX', 'VIEW',
  'DISTINCT', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'UNION', 'ALL',
  'EXISTS', 'BETWEEN', 'LIKE', 'ASC', 'DESC',
] as const

const C_LIKE_KEYWORDS = [
  'int', 'float', 'double', 'char', 'void', 'long', 'short', 'boolean',
  'public', 'private', 'protected', 'static', 'final', 'class', 'interface',
  'extends', 'implements', 'new', 'return', 'if', 'else', 'for', 'while',
  'do', 'switch', 'case', 'break', 'continue', 'try', 'catch', 'finally',
  'throw', 'throws', 'import', 'package', 'this', 'super', 'abstract',
  'enum', 'struct', 'union', 'typedef', 'const', 'unsigned', 'sizeof',
  'delete', 'namespace', 'using', 'template', 'virtual', 'override',
  'nullptr', 'synchronized', 'volatile', 'register', 'inline', 'explicit',
] as const

const GO_KEYWORDS = [
  'func', 'package', 'import', 'var', 'const', 'type', 'struct', 'interface',
  'map', 'chan', 'go', 'defer', 'if', 'else', 'for', 'range', 'return',
  'switch', 'case', 'default', 'break', 'continue', 'select', 'make', 'new',
  'fallthrough',
] as const

const RUST_KEYWORDS = [
  'fn', 'let', 'mut', 'const', 'struct', 'enum', 'impl', 'trait', 'pub',
  'use', 'mod', 'match', 'if', 'else', 'loop', 'while', 'for', 'in',
  'return', 'break', 'continue', 'as', 'dyn', 'ref', 'move', 'where',
  'async', 'await', 'unsafe', 'crate', 'self', 'super', 'type', 'static',
  'extern', 'box',
] as const

/** 单双引号字符串 + 反引号模板串（js 系） */
const JS_STRING = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/y
/** 单双引号字符串（无反引号系） */
const Q_STRING = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/y
/** SQL 单引号字符串（双引号是标识符，不高亮为字符串） */
const SQL_STRING = /'(?:''|[^'\n])*'/y
const NUMBER = /\b\d[\w.]*\b/y
const WORD = /[A-Za-z_$][\w$]*/y

function rules(lang: string): LangRules | null {
  switch (lang) {
    case 'js':
    case 'jsx':
    case 'javascript':
    case 'mjs':
    case 'cjs':
      return {
        lineComment: /\/\/[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: JS_STRING,
        number: NUMBER,
        keywords: JS_KEYWORDS,
        constants: ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'],
      }
    case 'ts':
    case 'tsx':
    case 'typescript':
      return {
        lineComment: /\/\/[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: JS_STRING,
        number: NUMBER,
        keywords: [...JS_KEYWORDS, ...TS_EXTRA],
        constants: ['true', 'false', 'null', 'undefined', 'NaN', 'Infinity'],
      }
    case 'json':
      return {
        string: Q_STRING,
        number: NUMBER,
        keywords: [],
        constants: ['true', 'false', 'null'],
      }
    case 'py':
    case 'python':
      return {
        lineComment: /#[^\n]*/y,
        string: /'''[\s\S]*?'''|"""[\s\S]*?"""|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/y,
        number: NUMBER,
        keywords: PY_KEYWORDS,
        constants: ['None', 'True', 'False', 'self', 'cls'],
      }
    case 'sh':
    case 'bash':
    case 'shell':
    case 'zsh':
    case 'console':
      return {
        lineComment: /#[^\n]*/y,
        string: Q_STRING,
        number: NUMBER,
        keywords: SHELL_KEYWORDS,
        constants: [],
      }
    case 'html':
    case 'xml':
    case 'svg':
    case 'vue':
      return {
        blockComment: /<!--[\s\S]*?-->/y,
        string: Q_STRING,
        number: NUMBER,
        tag: /<\/?[A-Za-z][\w:-]*/y,
        keywords: [],
        constants: [],
      }
    case 'css':
    case 'scss':
    case 'less':
      return {
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: Q_STRING,
        number: /#[0-9a-fA-F]{3,8}\b|\b\d[\w.%]*\b/y,
        keywords: [],
        constants: [],
      }
    case 'sql':
      return {
        lineComment: /--[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: SQL_STRING,
        number: NUMBER,
        keywords: SQL_KEYWORDS,
        constants: [],
      }
    case 'java':
    case 'c':
    case 'cpp':
    case 'c++':
    case 'cs':
    case 'csharp':
    case 'objc':
      return {
        lineComment: /\/\/[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: Q_STRING,
        number: NUMBER,
        keywords: C_LIKE_KEYWORDS,
        constants: ['true', 'false', 'null', 'NULL'],
      }
    case 'go':
    case 'golang':
      return {
        lineComment: /\/\/[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: Q_STRING,
        number: NUMBER,
        keywords: GO_KEYWORDS,
        constants: ['nil', 'true', 'false', 'iota'],
      }
    case 'rs':
    case 'rust':
      return {
        lineComment: /\/\/[^\n]*/y,
        blockComment: /\/\*[\s\S]*?\*\//y,
        string: Q_STRING,
        number: NUMBER,
        keywords: RUST_KEYWORDS,
        constants: ['Some', 'None', 'Ok', 'Err'],
      }
    case 'yaml':
    case 'yml':
    case 'toml':
    case 'ini':
    case 'conf':
    case 'properties':
      return {
        lineComment: /#[^\n]*/y,
        string: Q_STRING,
        number: NUMBER,
        keywords: [],
        constants: ['true', 'false', 'null', 'yes', 'no', 'on', 'off'],
      }
    default:
      return null
  }
}

/** 单次 sticky 匹配：命中返回 [匹配文本, token 类名]，未命中返回 null */
function matchAt(
  re: RegExp,
  src: string,
  pos: number,
  cls: string,
): [string, string] | null {
  re.lastIndex = pos
  const m = re.exec(src)
  return m !== null && m.index === pos ? [m[0], cls] : null
}

/** 高亮一段代码（返回安全 HTML：正文全转义，标记是自产 span） */
export function highlightCode(code: string, lang: string): string | null {
  const r = rules(lang.toLowerCase())
  if (!r) return null
  const caseInsensitive = lang.toLowerCase() === 'sql'
  const keywords = new Set(r.keywords.map((k) => (caseInsensitive ? k.toUpperCase() : k)))
  const constants = new Set(r.constants ?? [])
  const out: string[] = []
  let plain = ''
  let i = 0
  const flush = (): void => {
    if (plain !== '') {
      out.push(escapeHtml(plain))
      plain = ''
    }
  }
  while (i < code.length) {
    let hit: [string, string] | null = null
    if (r.blockComment) hit = matchAt(r.blockComment, code, i, 'hl-comment')
    if (!hit && r.lineComment) hit = matchAt(r.lineComment, code, i, 'hl-comment')
    if (!hit) hit = matchAt(r.string, code, i, 'hl-string')
    if (!hit && r.tag) hit = matchAt(r.tag, code, i, 'hl-tag')
    if (!hit) hit = matchAt(r.number, code, i, 'hl-number')
    if (!hit) {
      const w = matchAt(WORD, code, i, '')
      if (w) {
        const word = caseInsensitive ? w[0].toUpperCase() : w[0]
        if (keywords.has(word)) hit = [w[0], 'hl-keyword']
        else if (constants.has(w[0])) hit = [w[0], 'hl-constant']
        else hit = [w[0], '']
      }
    }
    if (hit) {
      const [text, cls] = hit
      flush()
      out.push(cls ? `<span class="${cls}">${escapeHtml(text)}</span>` : escapeHtml(text))
      i += text.length
    } else {
      plain += code[i]!
      i++
    }
  }
  flush()
  return out.join('')
}

/**
 * 对容器内所有代码块应用高亮（幂等：已处理的跳过）。
 * 语言来源：code 的 language-xxx class（自己发送的 markdown 管线生成）。
 */
export function highlightCodeBlocks(root: HTMLElement): void {
  for (const code of Array.from(root.querySelectorAll<HTMLElement>('pre > code'))) {
    if (code.dataset.hl === '1') continue
    const m = /language-([\w+#-]+)/.exec(code.className)
    if (!m) continue
    const lang = m[1]!
    const raw = code.textContent ?? ''
    const html = highlightCode(raw, lang)
    code.dataset.hl = '1'
    if (html !== null) code.innerHTML = html
  }
}
