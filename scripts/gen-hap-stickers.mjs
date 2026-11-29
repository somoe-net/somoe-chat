/**
 * 生成 HAP 端贴纸资源（somoe-chat-hap/entry/src/main/resources/rawfile）：
 * - sticker_catalog.json：分类 + 表情（id/label/file/宽高/mimetype/字节大小）
 * - stickers/**：贴图原样拷贝（qqface/{gif,static,nt}、wechat/ 五子目录）
 * - lottie_catalog.json + lottie/** + lottie_posters/**：
 *   动态表情（QQ动图/开源动图）——解包 .lottie 压缩包取裸 JSON，
 *   poster 首帧（webp）原样拷贝；面板用 poster，气泡端 @ohos/lottie 播 JSON
 * 数据源与 src/config/{qqface,qqfaceNt,wechatEmoji,lottie}.ts 完全同源；
 * 宽高直接解析 PNG/GIF/WEBP 文件头（不引入 image-size 依赖），
 * .lottie 解包用最小 zip 解析（zlib inflateRaw，不引入依赖）。
 * 用法：在 somoe-chat 目录 `node scripts/gen-hap-stickers.mjs`
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { data as qfaceData } from 'qface'
import { getAllEmojis } from 'wechat-emojis'

const ROOT = path.resolve(import.meta.dirname, '..')
const SRC = path.join(ROOT, 'public', 'sticker_library', 'stickers')
const SRC_DOTLOTTIE = path.join(ROOT, 'public', 'sticker_library', 'dotlottie')
const SRC_POSTERS = path.join(ROOT, 'public', 'sticker_library', 'posters')
const OUT = path.resolve(ROOT, '..', 'somoe-chat-hap', 'entry', 'src', 'main', 'resources', 'rawfile')
const OUT_STICKERS = path.join(OUT, 'stickers')
const OUT_LOTTIE = path.join(OUT, 'lottie')
const OUT_POSTERS = path.join(OUT, 'lottie_posters')

/** 最小 zip 解析：顺序读 local file header 解压 .lottie 内全部文件 */
function unzip(buf) {
  const files = new Map()
  let off = 0
  while (off + 4 <= buf.length && buf.readUInt32LE(off) === 0x04034b50) {
    const flags = buf.readUInt16LE(off + 6)
    const method = buf.readUInt16LE(off + 8)
    let csize = buf.readUInt32LE(off + 18)
    const nameLen = buf.readUInt16LE(off + 26)
    const extraLen = buf.readUInt16LE(off + 28)
    const name = buf.toString('utf8', off + 30, off + 30 + nameLen)
    const dataStart = off + 30 + nameLen + extraLen
    if (flags & 0x08 || csize === 0) {
      // 数据在 data descriptor 之后（bit3）：扫描 PK\x07\x08 定界
      const idx = buf.indexOf(Buffer.from([0x50, 0x4b, 0x07, 0x08]), dataStart)
      if (idx < 0) {
        break
      }
      csize = idx - dataStart
      files.set(name, extractEntry(buf, dataStart, csize, method))
      off = idx + 16
      continue
    }
    files.set(name, extractEntry(buf, dataStart, csize, method))
    off = dataStart + csize
  }
  return files
}

function extractEntry(buf, start, csize, method) {
  const comp = buf.subarray(start, start + csize)
  return method === 0 ? Buffer.from(comp) : zlib.inflateRawSync(comp)
}

/** 按魔数嗅探图片格式：部分资源扩展名与实际格式不符（如 s327.gif 实为 PNG） */
function sniff(buf) {
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png'
  if (buf.toString('ascii', 0, 3) === 'GIF') return 'gif'
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  throw new Error('unknown image format')
}

/** 解析图片宽高（PNG/GIF/WEBP 文件头） */
function dims(buf, kind) {
  if (kind === 'png') {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
  }
  if (kind === 'gif') {
    return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) }
  }
  // webp
  const fourcc = buf.toString('ascii', 12, 16)
  if (fourcc === 'VP8X') {
    return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) }
  }
  if (fourcc === 'VP8 ') {
    return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff }
  }
  if (fourcc === 'VP8L') {
    const bits = buf.readUInt32LE(21)
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }
  }
  throw new Error(`unknown webp chunk: ${fourcc}`)
}

const MIME = { png: 'image/png', gif: 'image/gif', webp: 'image/webp' }

/** 读取贴图文件信息（file 相对 stickers/），文件缺失时报错终止 */
function faceInfo(id, label, file) {
  const abs = path.join(SRC, ...file.split('/'))
  if (!fs.existsSync(abs)) {
    throw new Error(`sticker file missing: ${file}`)
  }
  const buf = fs.readFileSync(abs)
  const kind = sniff(buf)
  const { w, h } = dims(buf, kind)
  if (!(w > 0 && h > 0)) {
    throw new Error(`bad dims for ${file}`)
  }
  return { id, label, file, w, h, mimetype: MIME[kind], size: buf.length }
}

// QQ 经典表情（qface npm 包 275 个，同 qqface.ts 映射）
const qqClassic = qfaceData.map((face) => {
  const sub = face.isStatic ? 'static' : 'gif'
  const ext = face.isStatic ? 'png' : 'gif'
  const name = `s${face.QSid}`
  return faceInfo(
    `qqface/${sub}/${name}`,
    face.QDes.replace(/^\//, ''),
    `qqface/${sub}/${name}.${ext}`,
  )
})

// QQ 新表情（qqfaceNt.ts 由脚本生成，直接正则抽条目，保持同源）
const ntSource = fs.readFileSync(path.join(ROOT, 'src', 'config', 'qqfaceNt.ts'), 'utf8')
const ntRe = /\{ id: '([^']+)', label: '([^']+)', file: '([^']+)' \}/g
const qqNt = []
for (const m of ntSource.matchAll(ntRe)) {
  qqNt.push(faceInfo(m[1], m[2], m[3]))
}
if (qqNt.length !== 235) {
  throw new Error(`qqfaceNt parsed ${qqNt.length} entries, expected 235`)
}

// 微信表情（wechat-emojis npm 包 109 个，同 wechatEmoji.ts 映射）
const wechat = getAllEmojis().map((info) => {
  const file = `wechat/${info.path.replace(/^assets\//, '')}`
  return faceInfo(file.replace(/\.png$/, ''), info.name, file)
})

const catalog = {
  categories: [
    { id: 'qqface', label: 'QQ表情', dense: true, stickers: [...qqClassic, ...qqNt] },
    // { id: 'wechat', label: '微信表情', dense: true, stickers: wechat },
  ],
}

// 拷贝贴图 + 写目录
fs.rmSync(OUT_STICKERS, { recursive: true, force: true })
fs.cpSync(SRC, OUT_STICKERS, { recursive: true })
fs.writeFileSync(path.join(OUT, 'sticker_catalog.json'), JSON.stringify(catalog))

const total = qqClassic.length + qqNt.length + wechat.length
console.log(`catalog: qqface=${qqClassic.length}+${qqNt.length} wechat=${wechat.length} total=${total}`)
console.log(`stickers copied to ${OUT_STICKERS}`)

// ---------- 动态表情（Lottie：QQ动图 / 开源动图） ----------

// 名录同源解析：src/config/lottie.ts 的 LOTTIE_OPEN / LOTTIE_QQ
const lottieSource = fs.readFileSync(path.join(ROOT, 'src', 'config', 'lottie.ts'), 'utf8')
function parseLottieList(varName) {
  const re = new RegExp(`export const ${varName}: LottieFace\\[\\] = \\[([\\s\\S]*?)\\]`)
  const m = re.exec(lottieSource)
  if (m === null) {
    throw new Error(`lottie.ts parse failed: ${varName}`)
  }
  const faces = []
  const entryRe = /\{ name: '([^']+)', label: '([^']+)' \}/g
  for (const e of m[1].matchAll(entryRe)) {
    faces.push({ name: e[1], label: e[2] })
  }
  return faces
}
const lottieOpen = parseLottieList('LOTTIE_OPEN')
const lottieQq = parseLottieList('LOTTIE_QQ')

// 解包 .lottie → 裸 JSON；poster 拷贝；测 poster 宽高入目录
fs.rmSync(OUT_LOTTIE, { recursive: true, force: true })
fs.rmSync(OUT_POSTERS, { recursive: true, force: true })
fs.mkdirSync(OUT_LOTTIE, { recursive: true })
fs.mkdirSync(OUT_POSTERS, { recursive: true })

const lottiePacks = [
  { id: 'open', label: '开源动图', faces: lottieOpen },
  { id: 'qq', label: 'QQ动图', faces: lottieQq },
].map((pack) => ({
  id: pack.id,
  label: pack.label,
  faces: pack.faces.map((face) => {
    const dotPath = path.join(SRC_DOTLOTTIE, `${face.name}.lottie`)
    if (!fs.existsSync(dotPath)) {
      throw new Error(`dotlottie missing: ${face.name}`)
    }
    const files = unzip(fs.readFileSync(dotPath))
    const animKey = [...files.keys()].find((k) => k.startsWith('animations/') && k.endsWith('.json'))
    if (animKey === undefined) {
      throw new Error(`no animation json in ${face.name}.lottie: ${[...files.keys()].join(', ')}`)
    }
    fs.writeFileSync(path.join(OUT_LOTTIE, `${face.name}.json`), files.get(animKey))
    // poster 首帧（webp）：m.sticker 上传用原样字节
    const posterPath = path.join(SRC_POSTERS, `${face.name}.webp`)
    if (!fs.existsSync(posterPath)) {
      throw new Error(`poster missing: ${face.name}`)
    }
    const posterBuf = fs.readFileSync(posterPath)
    fs.writeFileSync(path.join(OUT_POSTERS, `${face.name}.webp`), posterBuf)
    const kind = sniff(posterBuf)
    const { w, h } = dims(posterBuf, kind)
    return {
      name: face.name,
      label: face.label,
      w,
      h,
      mimetype: MIME[kind],
      size: posterBuf.length,
    }
  }),
}))

fs.writeFileSync(path.join(OUT, 'lottie_catalog.json'), JSON.stringify({
  packs: lottiePacks,
}))

console.log(`lottie: open=${lottieOpen.length} qq=${lottieQq.length} json+posters to ${OUT_LOTTIE}`)
