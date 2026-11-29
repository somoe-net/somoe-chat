/**
 * 表情包资源库：public/sticker_library/ 全本地静态资源，按格式分类存储：
 *
 *   dotlottie/  ★运行时  .lottie 压缩包（约裸 JSON 1/10 体积，lottie 渲染唯一首选）
 *   posters/    ★运行时  首帧海报 webp（约 PNG 1/4 体积）
 *   stickers/   ★运行时  静态贴纸（qqface/wechat）
 *   lottie/      源数据   裸 JSON + qq-index.json（海报生成 / dotlottie 转换源，不打包）
 *   qlottie/ qsvg/ emoji_res/ sysface_res/   QQ 原始存档（不打包）
 *
 * 构建时 vite 插件按 config/packs.ts 只拷贝配置（visible）的包进 dist。
 * VITE_STICKER_LIB_BASE 环境变量可临时切远程库根（需含 dotlottie/、posters/、stickers/、lottie/）。
 */

function normalizeBase(raw: string | undefined): string {
  return (raw ?? '').replace(/\/+$/, '')
}

export const STICKER_LIB_ROOT: string =
  normalizeBase(import.meta.env.VITE_STICKER_LIB_BASE) || '/sticker_library'

/** dotLottie 压缩包地址（运行时 lottie 渲染首选） */
export function dotLottieUrl(name: string): string {
  return `${STICKER_LIB_ROOT}/dotlottie/${name}.lottie`
}

/** 面板首帧海报地址（webp） */
export function lottiePosterUrl(name: string): string {
  return `${STICKER_LIB_ROOT}/posters/${name}.webp`
}

/** 裸 Lottie JSON 地址（源数据 / 加载回退） */
export function lottieJsonUrl(name: string): string {
  return `${STICKER_LIB_ROOT}/lottie/${name}.json`
}

/** 静态贴纸文件地址（file 含分类目录与扩展名，逐段 encodeURIComponent） */
export function stickerFileUrl(file: string): string {
  return `${STICKER_LIB_ROOT}/stickers/` + file.split('/').map(encodeURIComponent).join('/')
}
