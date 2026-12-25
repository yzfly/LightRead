/** 网页版的本机识别: onnxruntime-web 在 Worker 里跑 PP-OCRv6, 页面与文字都不离开浏览器。 */
import type { ScanOcr } from '../pdfReflow/ocr.ts'
import type { PdfOcrProvider } from './index.ts'
import type { decodeLine, TextBox } from './ppocr.ts'
import { installPack, packStatus, removePack, WEB_OCR_PACK } from './webPack.ts'

class OcrWorker {
  #worker = new Worker(new URL('./ocr.worker.ts', import.meta.url), { type: 'module' })
  #seq = 0
  #waiting = new Map<number, { resolve: (v: any) => void; reject: (e: unknown) => void }>()

  constructor() {
    this.#worker.onmessage = ({ data }) => {
      const job = this.#waiting.get(data.id)
      this.#waiting.delete(data.id)
      if (data.error) job?.reject(new Error(data.error))
      else job?.resolve(data.value)
    }
    this.#worker.onerror = e => this.close(new Error(e.message || 'OCR_WORKER'))
  }

  call<T>(type: 'open' | 'page' | 'line', payload: object): Promise<T> {
    const id = ++this.#seq
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve, reject })
      this.#worker.postMessage({ id, type, ...payload })
    })
  }

  close(reason: unknown) {
    this.#worker.terminate()
    for (const job of this.#waiting.values()) job.reject(reason)
    this.#waiting.clear()
  }
}

/** 每个 Worker 约占 150 MB; 留一半核给界面与 PDF 渲染 */
function workerCount() {
  const memory = (navigator as { deviceMemory?: number }).deviceMemory ?? 8
  return memory < 4 ? 1 : Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
}

function openOcr(): ScanOcr {
  let pool: OcrWorker[] = []
  let ready: Promise<unknown> | null = null
  const close = (reason: unknown) => {
    for (const w of pool) w.close(reason)
    pool = []
    ready = null
  }
  return {
    version: WEB_OCR_PACK.version,
    async recognize(png, signal) {
      const stop = () => close(new DOMException('Aborted', 'AbortError'))
      signal?.throwIfAborted()
      signal?.addEventListener('abort', stop, { once: true })
      try {
        if (!ready) {
          pool = Array.from({ length: workerCount() }, () => new OcrWorker())
          ready = Promise.all(pool.map((w, i) => w.call('open', { detector: i === 0 })))
        }
        await ready
        const [boxes] = await Promise.all(pool.map(w => w.call<TextBox[]>('page', { png: png.slice().buffer })))
        const lines: ReturnType<typeof decodeLine>[] = Array(boxes!.length).fill(null)
        let next = 0
        await Promise.all(pool.map(async w => {
          while (next < boxes!.length) {
            const i = next++
            lines[i] = await w.call('line', { box: boxes![i] })
          }
        }))
        return lines.flatMap((line, i) => (line ? [{ ...line, box: [...boxes![i]!.rect] }] : []))
      } catch (e) {
        close(e)
        throw e
      } finally {
        signal?.removeEventListener('abort', stop)
      }
    },
    async release() {
      close(new DOMException('Aborted', 'AbortError'))
    },
  }
}

let downloading: AbortController | null = null

export const webPdfOcr: PdfOcrProvider = {
  status: packStatus,
  async install(_proxy, update) {
    downloading?.abort()
    const task = downloading = new AbortController()
    try {
      await installPack(task.signal, update)
    } finally {
      if (downloading === task) downloading = null
    }
  },
  async cancel() { downloading?.abort() },
  remove: removePack,
  async open() { return openOcr() },
}
