import { isUsableCoverBytes } from './coverRepair.ts'

export function encodeJpeg(canvas: HTMLCanvasElement, quality = 0.88) {
  return new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(blob => blob?.size ? resolve(blob) : reject(new Error('image encoding failed')), 'image/jpeg', quality))
}

/** 读者选的图片: 校验类型与内容, 等比缩小, 透明处铺白底, 转成 JPEG */
export async function photoToJpeg(file: File, maxSide: number, quality?: number) {
  if (file.size > 10 * 1024 * 1024 || !/^image\/(png|jpeg|webp)$/.test(file.type)
    || !isUsableCoverBytes(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw new Error('invalid image')
  const image = new Image()
  image.src = URL.createObjectURL(file)
  try {
    await image.decode()
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await encodeJpeg(canvas, quality)
  } finally { URL.revokeObjectURL(image.src) }
}
