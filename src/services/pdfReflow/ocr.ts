import { logged } from '../featureLog.ts'
import { MIN_LAYER_CHARS } from './classify.ts'
import { hasScanRaster, isBadChar } from './extract.ts'
import { lineText } from './layout.ts'
import type { RawPage, RLine } from './types.ts'

export interface ScanOcr {
  version: string
  recognize(png: Uint8Array, signal?: AbortSignal): Promise<Array<{ text: string; score: number; box: number[] }>>
  release(): Promise<void>
}

export interface ScanCheckpoint {
  read(index: number): Promise<RLine[] | undefined>
  write(index: number, lines: RLine[]): Promise<void>
}

export interface ScanSession {
  ocr: ScanOcr
  checkpoint: ScanCheckpoint
  /** Sorted, one-based pages to include, including previously recognized pages. */
  pages?: number[]
  signal?: AbortSignal
}

function hasText(page: RawPage, scan: boolean): boolean {
  const text = page.lines.map(lineText).join('').replace(/\s/g, '')
  if (!text || [...text].filter(isBadChar).length > text.length * 0.05) return false
  return text.length >= MIN_LAYER_CHARS || !scan
}

/** 扫描倾斜会拉高长行的外接框。用同页正文行的中位高度统一字号，避免整页变标题。 */
function normalizeSizes(lines: RLine[], width: number) {
  // Checkpoints also carry the original boxes. Recompute sizes when resuming an older scan.
  for (const line of lines) line.size = line.y1 - line.y0
  const body = lines.filter(l => l.x1 - l.x0 >= width * 0.32)
  if (body.length < 3) return
  const median = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)]
  const normal = median(body.map(l => l.size))
  const measure = median(body.map(l => l.x1 - l.x0))
  for (const line of lines) {
    const text = lineText(line).trim()
    const span = line.x1 - line.x0
    const chapter = /^第[0-9零〇一二三四五六七八九十百千]+[章回卷节節]/.test(text)
    // A tilted scan can inflate the height of one ordinary line. Require additional
    // evidence for unnumbered headings, using the actual column width rather than the sheet.
    const sentence = /[，。；！？、,;!?]/.test(text) || /[.:：]$/.test(text)
    const heading = span < width * 0.75 && (chapter ||
      (line.size >= normal * 1.25 && span < measure * 0.85 && !sentence))
    line.size = heading ? normal * 1.35 : normal
  }
}

function withoutScanBackground(page: RawPage, lines: RLine[]): RawPage {
  const images = page.images.filter(r => !lines.some(l =>
    l.x0 < r.x1 && l.x1 > r.x0 && l.y0 < r.y1 && l.y1 > r.y0,
  ))
  return { ...page, images, lines }
}

/** 识别结果使用位图像素，重排、目录和批注锚点共用 PDF 点。 */
export async function readScanPage(
  page: RawPage, render: (scale: number) => Uint8Array, session: ScanSession,
): Promise<RawPage> {
  const scan = hasScanRaster(page.images, page.w, page.h)
  if (hasText(page, scan)) return scan ? withoutScanBackground(page, page.lines) : page
  const { checkpoint, ocr, signal } = session
  let lines = await checkpoint.read(page.index)
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
  if (!lines) {
    const scale = 1280 / Math.max(page.w, page.h)
    const result = await logged('ocr', 'page', {}, () => ocr.recognize(render(scale), signal), r => ({ lines: r.length }))
    lines = []
    for (const { box, text } of result) {
      if (!text.trim() || box.length !== 4 || !box.every(Number.isFinite)) continue
      const [x0, y0, x1, y1] = box.map((v, i) => Math.max(0, Math.min(i % 2 ? page.h : page.w, v / scale)))
      if (x1 <= x0 || y1 <= y0) continue
      lines.push({ x0, y0, x1, y1, size: y1 - y0, spans: [{ text: text.trim() }], mono: false, bold: false })
    }
    await checkpoint.write(page.index, lines)
  }
  normalizeSizes(lines, page.w)
  if (lines.length) return withoutScanBackground({ ...page, recognized: true }, lines)
  return page
}
