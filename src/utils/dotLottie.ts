/**
 * dotLottie（.lottie）加载：ZIP 包内含 manifest.json + animations/<id>.json，
 * 解压取首个动画的 animationData；结果缓存（解压成本高，悬停/切换不重复解）。
 */

import { gunzipSync, strFromU8, unzipSync } from 'fflate'
import { dotLottieUrl, lottieJsonUrl } from '../config/assetBase'

/** dotLottie 包内 manifest.json 结构（只关心动画条目 id） */
interface DotLottieManifest {
  animations?: { id?: string }[]
}

/** 已解压的 animationData 缓存（name → 原始 JSON 对象，不可变共享） */
const dataCache = new Map<string, unknown>()

/** 裸 JSON 回退缓存（dotlottie 缺失时才用到） */
const rawCache = new Map<string, unknown>()

/** 从 zip 文件表里定位动画条目文本：manifest 优先，退回第一个 animations/*.json */
function pickAnimationText(files: Record<string, Uint8Array>): string | null {
  let entryPath: string | null = null
  const manifestRaw = files['manifest.json']
  if (manifestRaw) {
    try {
      const manifest = JSON.parse(strFromU8(manifestRaw)) as DotLottieManifest
      const id = manifest.animations?.[0]?.id
      if (id) entryPath = `animations/${id}.json`
    } catch {
      // manifest 损坏则退回目录扫描
    }
  }
  if (!entryPath || !files[entryPath]) {
    entryPath = Object.keys(files).find((k) => k.startsWith('animations/') && k.endsWith('.json')) ?? null
  }
  const raw = entryPath ? files[entryPath] : undefined
  if (!raw || raw.length < 2) return null
  // 规范允许条目单独 gzip（1f 8b 魔数）；部分包为明文 JSON
  if (raw[0] === 0x1f && raw[1] === 0x8b) return strFromU8(gunzipSync(raw))
  return strFromU8(raw)
}

/**
 * 加载 dotLottie 包并返回 animationData；
 * 每次调用返回深拷贝（lottie-web 会改写传入对象，缓存必须保持纯净）。
 */
export async function loadDotLottieData(name: string): Promise<unknown | null> {
  const cached = dataCache.get(name)
  if (cached) return structuredClone(cached)
  try {
    const resp = await fetch(dotLottieUrl(name))
    if (!resp.ok) return null
    const files = unzipSync(new Uint8Array(await resp.arrayBuffer()))
    const text = pickAnimationText(files)
    if (!text) return null
    const data = JSON.parse(text) as unknown
    dataCache.set(name, data)
    return structuredClone(data)
  } catch {
    return null
  }
}

async function fetchRawJsonData(name: string): Promise<unknown | null> {
  try {
    const resp = await fetch(lottieJsonUrl(name))
    if (!resp.ok) return null
    return (await resp.json()) as unknown
  } catch {
    return null
  }
}

/**
 * 统一 Lottie 加载入口（体积优先）：
 * dotlottie 压缩包（约 1/10 体积）优先，缺失时回退裸 JSON；
 * 结果缓存 + 深拷贝返回。`[lottie:]` 与 `[dl:]` 标记共用本入口。
 */
export async function loadLottieData(name: string): Promise<unknown | null> {
  const dot = await loadDotLottieData(name)
  if (dot) return dot
  const cachedRaw = rawCache.get(name)
  if (cachedRaw) return structuredClone(cachedRaw)
  const raw = await fetchRawJsonData(name)
  if (!raw) return null
  rawCache.set(name, raw)
  return structuredClone(raw)
}

