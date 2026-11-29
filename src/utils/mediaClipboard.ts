/**
 * 媒体剪贴板工具：图片转 PNG 位图写入（可粘贴到任何应用）、
 * 任意文件按原 MIME 写入（ClipboardItem 自定义格式，Chromium 128+）。
 */

/** blob → canvas 重绘 → PNG；转换失败返回 null（二进制类型统一，Safari/Chrome 都只认 image/png） */
async function blobToPng(blob: Blob): Promise<Blob | null> {
  try {
    const bitmap = await createImageBitmap(blob)
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    bitmap.close()
    return await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  } catch {
    return null
  }
}

/** 图片 blob → PNG 位图写入剪贴板（动画取首帧）；成功 true */
export async function copyBlobAsPng(blob: Blob): Promise<boolean> {
  const png = await blobToPng(blob)
  if (!png) return false
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
    return true
  } catch {
    return false
  }
}

/** 图片 URL（blob:/远程）→ 下载 → PNG 位图写入剪贴板；成功 true */
export async function copyUrlAsPng(url: string): Promise<boolean> {
  try {
    const blob = await (await fetch(url)).blob()
    return copyBlobAsPng(blob)
  } catch {
    return false
  }
}

/**
 * 媒体 blob Promise → PNG 位图写入剪贴板。
 * ClipboardItem 直接传 Promise：clipboard.write 在用户手势内先「占位」，
 * 原图下载 / 位图转换即使耗时超过激活窗口（慢速联邦媒体）也能完成写入。
 * Promise 链内下载失败或转换失败会 reject → write 整体失败返回 false。
 */
export async function copyBlobPromiseAsPng(blobPromise: Promise<Blob | null>): Promise<boolean> {
  const pngPromise = blobPromise.then(async (blob): Promise<Blob> => {
    if (!blob) throw new Error('media unavailable')
    const png = await blobToPng(blob)
    if (!png) throw new Error('png convert failed')
    return png
  })
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPromise })])
    return true
  } catch {
    return false
  }
}

/**
 * 文件 blob 按原 MIME 原样写入剪贴板（ClipboardItem 自定义格式，
 * Chromium 128+ 网页间可读回；多数浏览器仅支持 image/png）。
 * 写入不支持时回退复制 fallbackText（通常为文件名）并返回 'text'。
 * 返回 'file' = 文件本体已复制；'text' = 回退了文本；null = 全部失败。
 */
export async function copyBlobAsFile(
  blob: Blob,
  fallbackText: string,
): Promise<'file' | 'text' | null> {
  const mime = blob.type || 'application/octet-stream'
  try {
    await navigator.clipboard.write([new ClipboardItem({ [mime]: blob })])
    return 'file'
  } catch {
    /* 该浏览器不支持此 MIME 的剪贴板写入：回退 */
  }
  try {
    await navigator.clipboard.writeText(fallbackText)
    return 'text'
  } catch {
    return null
  }
}
