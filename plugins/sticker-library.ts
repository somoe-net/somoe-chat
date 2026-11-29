import type { Plugin } from 'vite'
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { PACKS } from '../src/config/packs'

/**
 * 表情包资源按需打包：
 * Vite 会把 public/ 原样拷进 dist（含全部源数据存档），本插件在 closeBundle
 * 阶段清空 dist/sticker_library 并按 packs.ts 的 visible 配置重新拷贝：
 * - 任一 lottie 包 visible → dotlottie/（压缩动画）+ posters/（webp 海报）
 * - sticker 包 visible → stickers/<id>/
 * - emoji 包零资源
 * visible=false 的包资源不进 dist（面板页签也同步隐藏）。
 */
export function stickerLibraryPlugin(): Plugin {
  return {
    name: 'somoe-sticker-library',
    apply: 'build',
    enforce: 'post',
    closeBundle() {
      const root = process.cwd()
      const src = join(root, 'public', 'sticker_library')
      const dist = join(root, 'dist', 'sticker_library')
      if (!existsSync(src)) return
      rmSync(dist, { recursive: true, force: true })
      mkdirSync(dist, { recursive: true })
      const visible = PACKS.filter((p) => p.visible)
      const anyLottie = visible.some((p) => p.kind === 'lottie')
      const copy = (from: string, to: string): void => {
        if (existsSync(from)) cpSync(from, to, { recursive: true })
      }
      if (anyLottie) {
        copy(join(src, 'dotlottie'), join(dist, 'dotlottie'))
        copy(join(src, 'posters'), join(dist, 'posters'))
      }
      for (const pack of visible) {
        if (pack.kind === 'sticker') copy(join(src, 'stickers', pack.id), join(dist, 'stickers', pack.id))
      }
      console.log(`[sticker-library] bundled packs: ${visible.map((p) => p.id).join(', ')}`)
    },
  }
}
