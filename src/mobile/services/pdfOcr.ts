import { Channel, invoke } from '@tauri-apps/api/core'
import type { ScanOcr } from '../../services/pdfReflow/client'
import { blobToBase64 } from '../../storage/chunkedWrite'
import { isTauri } from '../../storage/types'

export interface PdfOcrPack {
  version: string
  bytes: number
  installed: boolean
  downloaded: number
}

export const supportsPdfOcr = () => isTauri() && typeof __APP_PLATFORM__ !== 'undefined'
  && (__APP_PLATFORM__ === 'android' || __APP_PLATFORM__ === 'ios')

export const ocrMegabytes = (bytes: number) => (bytes / 1_000_000).toFixed(1)
export const pdfOcrStatus = () => invoke<PdfOcrPack>('pdf_ocr_status')
export const removePdfOcr = () => invoke<void>('pdf_ocr_remove')
export const cancelPdfOcrDownload = () => invoke<void>('pdf_ocr_cancel')

export function installPdfOcr(proxy: string, update: (bytes: number) => void) {
  const progress = new Channel<number>()
  progress.onmessage = update
  return invoke<void>('pdf_ocr_install', { proxy: proxy.trim() || null, progress })
}

export async function localPdfOcr(): Promise<ScanOcr> {
  const { version } = await pdfOcrStatus()
  return {
    version,
    async recognize(png, signal) {
      const pngBase64 = await blobToBase64(new Blob([png as BlobPart], { type: 'image/png' }))
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      return invoke('pdf_ocr_recognize', { pngBase64 })
    },
    release: () => invoke<void>('pdf_ocr_release'),
  }
}
