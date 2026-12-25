/** 桌面与 App 的本机识别: 原生命令见 src-tauri/src/pdf_ocr。 */
import { Channel, invoke } from '@tauri-apps/api/core'
import { blobToBase64 } from '../../storage/chunkedWrite'
import type { PdfOcrPack, PdfOcrProvider } from './index.ts'

export const nativePdfOcr: PdfOcrProvider = {
  status: () => invoke<PdfOcrPack>('pdf_ocr_status'),
  install(proxy, update) {
    const progress = new Channel<number>()
    progress.onmessage = update
    return invoke<void>('pdf_ocr_install', { proxy: proxy.trim() || null, progress })
  },
  cancel: () => invoke<void>('pdf_ocr_cancel'),
  remove: () => invoke<void>('pdf_ocr_remove'),
  async open() {
    const { version } = await invoke<PdfOcrPack>('pdf_ocr_status')
    return {
      version,
      async recognize(png, signal) {
        const pngBase64 = await blobToBase64(new Blob([png as BlobPart], { type: 'image/png' }))
        signal?.throwIfAborted()
        return invoke('pdf_ocr_recognize', { pngBase64 })
      },
      release: () => invoke<void>('pdf_ocr_release'),
    }
  },
}
