/**
 * 音频波形工具：解码音频生成 64 桶峰值波形（0-100 整数），
 * 用于语音消息的波形条渲染与时长读取。
 */

/** 波形桶数（与消息 content.im.somoe.waveform 数组长度一致） */
export const WAVEFORM_BUCKETS = 64

/** 解码结果 */
export interface WaveformData {
  /** 64 桶峰值（每桶区间内样本绝对值最大者，归一化到 0-100） */
  peaks: number[]
  /** 音频时长（秒） */
  duration: number
}

/** 波形解码上下文（懒创建、复用） */
let audioCtx: AudioContext | null = null

function getAudioContext(): AudioContext | null {
  if (audioCtx) return audioCtx
  const w = window as Window & { webkitAudioContext?: typeof AudioContext }
  const Ctor =
    typeof AudioContext !== 'undefined'
      ? AudioContext
      : typeof w.webkitAudioContext === 'function'
        ? w.webkitAudioContext
        : null
  if (!Ctor) return null
  audioCtx = new Ctor()
  return audioCtx
}

/**
 * 解码音频并生成 64 桶波形（全声道混合取绝对值峰值，按全局最大值归一化）。
 * 解码失败（不支持的格式 / 损坏）返回 null。
 */
export async function computeWaveform(blob: Blob): Promise<WaveformData | null> {
  const ctx = getAudioContext()
  if (!ctx) return null
  try {
    const buffer = await ctx.decodeAudioData(await blob.arrayBuffer())
    const channels = buffer.numberOfChannels
    const length = buffer.length
    if (length === 0 || channels === 0) return null
    const data: Float32Array[] = []
    for (let c = 0; c < channels; c += 1) data.push(buffer.getChannelData(c))
    const peaks: number[] = []
    const bucketSize = length / WAVEFORM_BUCKETS
    let globalMax = 0
    for (let i = 0; i < WAVEFORM_BUCKETS; i += 1) {
      const start = Math.floor(i * bucketSize)
      const end = Math.min(length, Math.floor((i + 1) * bucketSize) || start + 1)
      let max = 0
      for (let j = start; j < end; j += 1) {
        for (let c = 0; c < channels; c += 1) {
          const v = Math.abs(data[c]![j]!)
          if (v > max) max = v
        }
      }
      peaks.push(max)
      if (max > globalMax) globalMax = max
    }
    // 归一化到 0-100 整数；全静音时给 4 的底噪高度避免空条
    const scale = globalMax > 0 ? 100 / globalMax : 0
    const normalized = peaks.map((p) => Math.round(p * scale) || 4)
    return { peaks: normalized, duration: buffer.duration }
  } catch {
    return null
  }
}

/** m:ss 时长格式（语音条显示；超 1h 也按分钟累加） */
export function formatAudioDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.round(seconds)
  const mm = Math.floor(total / 60)
  const ss = total % 60
  return `${mm}:${String(ss).padStart(2, '0')}`
}
