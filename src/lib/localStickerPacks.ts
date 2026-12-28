import { ref } from 'vue'
import { unzipSync } from 'fflate'

/**
 * 用户导入的本地表情包：存放于浏览器 IndexedDB（不随仓库分发任何内置表情包数据）。
 * 支持导入多张图片，或一个包含图片的 ZIP 压缩包；按包分组显示在输入框表情面板。
 * 发送时取原始 Blob 上传为 m.sticker 事件，其它客户端可直接显示图片。
 */

export interface LocalStickerImage {
  id: string
  /** 原始文件名（发送时作为 m.sticker 的 body） */
  name: string
  blob: Blob
  /** 运行时预览地址（blob URL，不持久化） */
  url: string
  width: number
  height: number
  size: number
  mimetype: string
}

export interface LocalStickerPack {
  id: string
  name: string
  createdAt: number
  images: LocalStickerImage[]
}

interface StoredStickerImage {
  id: string
  name: string
  blob: Blob
  width: number
  height: number
  size: number
  mimetype: string
}

interface StoredStickerPack {
  id: string
  name: string
  createdAt: number
  images: StoredStickerImage[]
}

const DB_NAME = 'somoe-chat-sticker-packs'
const STORE_NAME = 'packs'
export const LOCAL_PACK_MAX_PACKS = 20
export const LOCAL_PACK_MAX_IMAGES = 200
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i

/** 全部已导入表情包（新导入在前） */
export const localStickerPacks = ref<LocalStickerPack[]>([])

let initPromise: Promise<void> | null = null

function mimeOfName(name: string): string {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  switch (ext) {
    case 'png':
      return 'image/png'
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    case 'bmp':
      return 'image/bmp'
    case 'avif':
      return 'image/avif'
    default:
      return ''
  }
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/)
  return parts[parts.length - 1] ?? path
}

function stemOf(name: string): string {
  return baseName(name).replace(/\.[^.]+$/, '')
}

function newId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('indexedDB open failed'))
  })
}

function readAllStored(db: IDBDatabase): Promise<StoredStickerPack[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).getAll()
    req.onsuccess = () => resolve(req.result as StoredStickerPack[])
    req.onerror = () => reject(req.error ?? new Error('indexedDB read failed'))
  })
}

function writeStored(db: IDBDatabase, pack: StoredStickerPack): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).put(pack)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB write failed'))
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB write aborted'))
  })
}

function deleteStored(db: IDBDatabase, id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    tx.objectStore(STORE_NAME).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('indexedDB delete failed'))
    tx.onabort = () => reject(tx.error ?? new Error('indexedDB delete aborted'))
  })
}

function toRuntimePack(pack: StoredStickerPack): LocalStickerPack {
  return {
    id: pack.id,
    name: pack.name,
    createdAt: pack.createdAt,
    images: pack.images.map((img) => ({
      id: img.id,
      name: img.name,
      blob: img.blob,
      url: URL.createObjectURL(img.blob),
      width: img.width,
      height: img.height,
      size: img.size,
      mimetype: img.mimetype,
    })),
  }
}

function toStoredPack(pack: LocalStickerPack): StoredStickerPack {
  return {
    id: pack.id,
    name: pack.name,
    createdAt: pack.createdAt,
    images: pack.images.map((img) => ({
      id: img.id,
      name: img.name,
      blob: img.blob,
      width: img.width,
      height: img.height,
      size: img.size,
      mimetype: img.mimetype,
    })),
  }
}

/** 懒加载已导入表情包（幂等；IndexedDB 不可用时静默为空） */
export function initLocalStickerPacks(): Promise<void> {
  if (initPromise) return initPromise
  initPromise = (async () => {
    try {
      const db = await openDb()
      const stored = await readAllStored(db)
      db.close()
      localStickerPacks.value = stored
        .slice()
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(toRuntimePack)
    } catch {
      localStickerPacks.value = []
    }
  })()
  return initPromise
}

async function blobImageSize(blob: Blob): Promise<{ width: number; height: number }> {
  try {
    const bitmap = await createImageBitmap(blob)
    const dims = { width: bitmap.width, height: bitmap.height }
    bitmap.close()
    return dims
  } catch {
    return { width: 256, height: 256 }
  }
}

interface PendingImage {
  name: string
  blob: Blob
  mimetype: string
}

function isZipFile(file: File): boolean {
  return file.name.toLowerCase().endsWith('.zip') || file.type === 'application/zip'
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || IMAGE_EXT_RE.test(file.name)
}

/** 展开 ZIP 压缩包中的图片条目；无法解压时返回空数组 */
async function unpackZip(file: File): Promise<PendingImage[]> {
  try {
    const bytes = new Uint8Array(await file.arrayBuffer())
    const entries = unzipSync(bytes)
    const out: PendingImage[] = []
    for (const path of Object.keys(entries).sort()) {
      if (path.endsWith('/') || path.startsWith('__MACOSX/')) continue
      const name = baseName(path)
      if (!name || name.startsWith('.') || !IMAGE_EXT_RE.test(name)) continue
      const data = entries[path]
      if (!data || data.length === 0) continue
      const mimetype = mimeOfName(name) || 'image/png'
      out.push({ name, blob: new Blob([new Uint8Array(data)], { type: mimetype }), mimetype })
    }
    return out
  } catch {
    throw new Error('ZIP 解析失败，请确认是包含图片的有效压缩包')
  }
}

/**
 * 导入一个表情包：传入多张图片时合并为一个包；传入 ZIP 时按压缩包内图片建包。
 * 若 packName 为空则使用 ZIP 文件名 /「表情包 N」。
 */
export async function importLocalStickerPack(
  files: File[],
  rawName?: string,
): Promise<LocalStickerPack> {
  await initLocalStickerPacks()
  if (localStickerPacks.value.length >= LOCAL_PACK_MAX_PACKS) {
    throw new Error(`最多导入 ${LOCAL_PACK_MAX_PACKS} 个表情包，请先删除不用的包`)
  }
  if (files.length === 0) throw new Error('请选择图片或 ZIP 压缩包')

  const pending: PendingImage[] = []
  let suggestedName = ''
  for (const file of files) {
    if (isZipFile(file)) {
      const images = await unpackZip(file)
      if (!suggestedName) suggestedName = stemOf(file.name)
      pending.push(...images)
    } else if (isImageFile(file)) {
      const mimetype = file.type || mimeOfName(file.name) || 'image/png'
      pending.push({ name: baseName(file.name), blob: file, mimetype })
    }
  }
  if (pending.length === 0) throw new Error('没有找到可导入的图片')
  if (pending.length > LOCAL_PACK_MAX_IMAGES) {
    throw new Error(`单个表情包最多 ${LOCAL_PACK_MAX_IMAGES} 张图片`)
  }

  const images: LocalStickerImage[] = []
  for (const item of pending) {
    if (item.blob.size > MAX_IMAGE_BYTES) continue
    const dims = await blobImageSize(item.blob)
    images.push({
      id: newId(),
      name: item.name,
      blob: item.blob,
      url: URL.createObjectURL(item.blob),
      width: dims.width,
      height: dims.height,
      size: item.blob.size,
      mimetype: item.mimetype,
    })
  }
  if (images.length === 0) throw new Error('图片过大，未能导入（单张上限 10MB）')

  const name =
    rawName?.trim() ||
    suggestedName ||
    `表情包 ${localStickerPacks.value.length + 1}`
  const pack: LocalStickerPack = {
    id: newId(),
    name,
    createdAt: Date.now(),
    images,
  }
  try {
    const db = await openDb()
    await writeStored(db, toStoredPack(pack))
    db.close()
  } catch {
    for (const img of images) URL.revokeObjectURL(img.url)
    throw new Error('保存表情包失败（浏览器存储不可用）')
  }
  localStickerPacks.value = [pack, ...localStickerPacks.value]
  return pack
}

/** 重命名本机导入的表情包 */
export async function renameLocalStickerPack(id: string, name: string): Promise<void> {
  const trimmed = name.trim()
  if (!trimmed) return
  const pack = localStickerPacks.value.find((p) => p.id === id)
  if (!pack || pack.name === trimmed) return
  const prev = pack.name
  pack.name = trimmed
  try {
    const db = await openDb()
    await writeStored(db, toStoredPack(pack))
    db.close()
  } catch {
    pack.name = prev
    throw new Error('重命名失败，请重试')
  }
}

/** 删除本机导入的表情包 */
export async function removeLocalStickerPack(id: string): Promise<void> {
  const pack = localStickerPacks.value.find((p) => p.id === id)
  if (!pack) return
  try {
    const db = await openDb()
    await deleteStored(db, id)
    db.close()
  } catch {
    throw new Error('删除失败，请重试')
  }
  for (const img of pack.images) URL.revokeObjectURL(img.url)
  localStickerPacks.value = localStickerPacks.value.filter((p) => p.id !== id)
}
