/** 扫描 PDF 的本机文字识别: 桌面与 App 走原生命令, 网页版走浏览器里的 Worker。 */
import { isTauri } from '../../storage/types'
import type { ScanOcr } from '../pdfReflow/ocr'

export interface PdfOcrPack {
  /** 参与重排缓存的键, 各实现不同 */
  version: string
  bytes: number
  installed: boolean
  downloaded: number
}

export interface PdfOcrProvider {
  status(): Promise<PdfOcrPack>
  install(proxy: string, update: (bytes: number) => void): Promise<void>
  cancel(): Promise<void>
  remove(): Promise<void>
  open(): Promise<ScanOcr>
}

/** 一段只含 SIMD 指令的空模块: 推理程序需要 SIMD (Chrome 91 / Safari 16.4 起) */
const SIMD = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])

const webCapable = () => typeof Worker !== 'undefined' && typeof caches !== 'undefined' && !!globalThis.crypto?.subtle
  && typeof DecompressionStream !== 'undefined' && typeof WebAssembly !== 'undefined' && WebAssembly.validate(SIMD)

let capable: boolean | undefined
export const supportsPdfOcr = () => isTauri() || (__APP_PLATFORM__ === 'web' && (capable ??= webCapable()))

export async function pdfOcr(): Promise<PdfOcrProvider> {
  if (__APP_PLATFORM__ === 'web' && !isTauri()) return (await import('./web')).webPdfOcr
  return (await import('./native')).nativePdfOcr
}

export const ocrMegabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1)
