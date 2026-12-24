import type { BookMeta, LibraryStorage } from '../storage/types'
import { isUsableCoverBytes } from './coverRepair.ts'

function jpeg(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob?.size ? resolve(blob) : reject(new Error('cover encoding failed')), 'image/jpeg', 0.88))
}

export async function photoCover(file: File) {
  if (file.size > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)
    || !isUsableCoverBytes(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw new Error('invalid cover')
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 1200 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await jpeg(canvas)
  } finally { URL.revokeObjectURL(image.src) }
}

export async function titleCover(title: string, author: string) {
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 680
  const ctx = canvas.getContext('2d')!
  const colors = ['#224644', '#3a435f', '#73392e', '#384e31', '#593a51', '#694c2d']
  const text = Array.from(title.trim())
  const hash = text.reduce((n, c) => (31 * n + c.codePointAt(0)!) >>> 0, 0)
  ctx.fillStyle = colors[hash % colors.length]
  ctx.fillRect(0, 0, 480, 680)
  ctx.strokeStyle = '#ccb288'
  ctx.lineWidth = 2
  ctx.strokeRect(26, 26, 428, 628)
  ctx.fillStyle = '#ccb288'
  ctx.fillRect(58, 93, 64, 5)
  ctx.fillStyle = '#fff8e9'
  ctx.font = 'bold 52px serif'
  const lines: string[] = []
  let line = ''
  for (const char of text) {
    if (line && ctx.measureText(line + char).width > 360) {
      lines.push(line)
      line = ''
      if (lines.length === 5) {
        lines[4] += '…'
        break
      }
    }
    line += char
  }
  if (line) lines.push(line)
  lines.forEach((part, i) => ctx.fillText(part.trim(), 58, 203 + i * 73, 364))
  ctx.fillStyle = '#eadbc3'
  ctx.font = '28px serif'
  ctx.fillText(author || 'TXT', 58, 594, 364)
  return jpeg(canvas)
}

export async function saveTextCover(
  storage: Pick<LibraryStorage, 'setCover' | 'clearCover' | 'getCoverUrl'>,
  book: BookMeta, urls: Record<string, string>, cover: Blob | null,
) {
  if (book.format !== 'txt' || !storage.setCover || !storage.clearCover) throw new Error('unsupported cover')
  if (cover) {
    await storage.setCover(book.id, cover)
    book.hasCover = true
    const url = await storage.getCoverUrl(book.id)
    if (url) urls[book.id] = url
    else delete urls[book.id]
  } else {
    await storage.clearCover(book.id)
    book.hasCover = false
    delete urls[book.id]
  }
}
