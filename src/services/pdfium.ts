/**
 * PDFium 交互引擎 (Chrome 同源内核的 WASM 版):
 *  - MuPDF 不可用时的页面位图回退
 *  - 字符级几何文本模型: 行切分 / 坐标命中 / 选区矩形 / 双击取词
 *    —— 原生阅读器选择手感的来源: 选区不走 DOM, 全部按引擎给的字符坐标计算
 *  - 链接热区与内嵌目录
 *
 * MuPDF 只负责可见位图；PDFium 是交互几何、翻译与 AI 文本提取的数据源。
 * 坐标约定: 除注明外均为 PDF 点 (page point), 左上原点。
 */
import { init, type WrappedPdfiumModule } from '@embedpdf/pdfium'
import wasmUrl from '@embedpdf/pdfium/pdfium.wasm?url'
import { isMathChar, type TextItem } from './paperText'
import { logEvent } from './diagnostics'
import { isWasmCrash } from './wasmCrash'
import { isPdfSource, type PdfSource } from './pdfSource.ts'

let modPromise: Promise<WrappedPdfiumModule> | null = null
let currentMod: WrappedPdfiumModule | null = null

function pdfiumModule(): Promise<WrappedPdfiumModule> {
  if (!modPromise) {
    const pending: Promise<WrappedPdfiumModule> = (async () => {
      const wasmBinary = await (await fetch(wasmUrl)).arrayBuffer()
      const mod = await init({ wasmBinary } as any)
      mod.PDFiumExt_Init()
      currentMod = mod
      return mod
    })()
    modPromise = pending
    // 加载失败 (如网络) 不能把失败的 Promise 留到下次
    pending.catch(() => {
      if (modPromise === pending) modPromise = null
    })
  }
  return modPromise
}

/** 丢弃实例: 崩溃后状态不可信, wasm 堆也无法缩小。下次打开重新创建, 旧实例由 GC 回收 */
function retireModule(mod: WrappedPdfiumModule) {
  if (currentMod !== mod) return
  currentMod = null
  modPromise = null
}

const heapMb = (mod: WrappedPdfiumModule) => {
  try {
    return Math.round((mod.pdfium as any).HEAPU8.length / 1048576)
  } catch {
    return -1
  }
}

/** 文件要打开密码: 没给密码或给的不对 (wrong) */
export class PdfPasswordError extends Error {
  readonly wrong: boolean
  constructor(wrong: boolean) {
    super(wrong ? 'PDF password incorrect' : 'PDF password required')
    this.name = 'PdfPasswordError'
    this.wrong = wrong
  }
}

/** PDF 引擎无法继续工作; message 不面向用户, 界面用 reader.pdfEngineCrashed */
export class PdfEngineError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'PdfEngineError'
  }
}

/** 引擎的内存装不下这个文件 */
export class PdfTooLargeError extends PdfEngineError {
  readonly size: number
  constructor(size: number, heap: number) {
    super(`PDFium out of memory: file ${size} bytes, heap ${heap}MB`)
    this.name = 'PdfTooLargeError'
    this.size = size
  }
}

export interface PdmPage {
  w: number
  h: number
}

export interface TextLine {
  /** 字符区间 (含端点, 按内容序) */
  start: number
  end: number
  top: number
  bottom: number
  minX: number
  maxX: number
}

/** 字符级文本模型 */
export interface TextModel {
  count: number
  /** 每字符 Unicode 码点 */
  codes: Uint32Array
  /** 每字符盒 [x, y, w, h] × n */
  boxes: Float32Array
  /** 每字符字号 (PDF 单位, 已算上文字矩阵的缩放, 见 scaledFontSize) */
  sizes: Float32Array
  lines: TextLine[]
}

export interface PdmLink {
  x: number
  y: number
  w: number
  h: number
  url?: string
  destPage?: number
  /** 目标页内纵向偏移 (左上原点) */
  destY?: number
}

export interface PdmOutline {
  title: string
  page?: number
  y?: number
  children: PdmOutline[]
}

export interface SelRect {
  x: number
  y: number
  w: number
  h: number
}

const isNewline = (code: number) => code === 10 || code === 13

export class PdfiumDoc {
  pages: PdmPage[] = []
  private m: WrappedPdfiumModule
  private doc = 0
  private filePtr = 0
  private textCache = new Map<number, TextModel>()

  private constructor(m: WrappedPdfiumModule) {
    this.m = m
  }

  private get rt() {
    return this.m.pdfium as any
  }

  static async open(data: ArrayBuffer | PdfSource, password = ''): Promise<PdfiumDoc> {
    const size = isPdfSource(data) ? data.size : data.byteLength
    logEvent('info', 'pdf', `open start ${Math.round(size / 1024)}KB${isPdfSource(data) ? ' in chunks' : ''}`)
    // 第一次失败可能只因实例已被之前的崩溃或占满的堆拖累 (导入取封面的崩溃是被吞掉的),
    // 换干净实例再试一次; 再失败才是文件或设备本身的问题。
    for (let attempt = 1; ; attempt++) {
      const m = await pdfiumModule()
      try {
        const d = await PdfiumDoc.load(m, data, size, password)
        logEvent('info', 'pdf', `open ok pages=${d.pages.length} heap=${heapMb(m)}MB attempt=${attempt}`)
        return d
      } catch (error) {
        if (error instanceof PdfEngineError || isWasmCrash(error)) {
          logEvent('error', 'pdf', `open crashed attempt=${attempt} size=${Math.round(size / 1024)}KB heap=${heapMb(m)}MB`, error)
          retireModule(m)
          if (attempt < 2) continue
          if (error instanceof PdfTooLargeError) throw error
          throw error instanceof PdfEngineError ? error : new PdfEngineError(String((error as Error)?.message ?? error), { cause: error })
        }
        logEvent('warn', 'pdf', 'open failed', error)
        throw error
      }
    }
  }

  private static async load(m: WrappedPdfiumModule, data: ArrayBuffer | PdfSource, bytes: number, password: string): Promise<PdfiumDoc> {
    const d = new PdfiumDoc(m)
    // PDFium 要求文档存续期间源缓冲有效, filePtr 在 close 时才释放
    // 超过 2 GB 的地址按有符号数返回, 转回无符号才能当下标用
    d.filePtr = m.pdfium.wasmExports.malloc(bytes) >>> 0
    // 堆长不动时 malloc 返回 0; 这时再写入会从地址 0 起覆盖引擎自身的数据, 必须先拦下
    if (!d.filePtr) throw new PdfTooLargeError(bytes, heapMb(m))
    if (isPdfSource(data)) {
      try {
        for (let offset = 0; offset < bytes;) {
          const length = Math.min(data.chunk, bytes - offset)
          const part = await data.read(offset, length)
          if (part.length !== length) throw new Error('PDF read incomplete')
          // 等待期间别的文档可能让堆长大, 视图每次重新取
          ;(m.pdfium as any).HEAPU8.set(part, d.filePtr + offset)
          offset += length
        }
      } catch (error) {
        m.pdfium.wasmExports.free(d.filePtr)
        throw error
      }
    } else {
      ;(m.pdfium as any).HEAPU8.set(new Uint8Array(data), d.filePtr)
    }
    d.doc = m.FPDF_LoadMemDocument(d.filePtr, bytes, password)
    if (!d.doc) {
      m.pdfium.wasmExports.free(d.filePtr)
      const code = m.FPDF_GetLastError?.()
      if (code === 4 /* FPDF_ERR_PASSWORD */) throw new PdfPasswordError(Boolean(password))
      throw new Error(`PDFium load failed (${code ?? 'unknown'})`)
    }
    const n = m.FPDF_GetPageCount(d.doc)
    // 只读页面尺寸, 不解析页面内容: 打开时不必把全书内容过一遍, 单页有问题也不影响打开
    const size = m.pdfium.wasmExports.malloc(8)
    if (!size) throw new PdfEngineError('PDFium out of memory: page sizes')
    for (let i = 0; i < n; i++) {
      const ok = m.FPDF_GetPageSizeByIndexF(d.doc, i, size)
      d.pages.push(ok
        ? { w: d.rt.getValue(size, 'float'), h: d.rt.getValue(size + 4, 'float') }
        : { w: 612, h: 792 })
    }
    m.pdfium.wasmExports.free(size)
    return d
  }

  /** 引擎已崩溃: 位图回退失败, 文本 / 链接 / 目录退化为空, 重新打开文档可恢复 */
  private crashed = false
  private crash(stage: string, error: unknown) {
    this.crashed = true
    logEvent('error', 'pdf', `engine crashed in ${stage} pages=${this.pages.length} heap=${heapMb(this.m)}MB`, error)
    retireModule(this.m)
  }

  get alive() {
    return !this.crashed && !!this.doc
  }

  /** 交互层调用: 崩溃时给出兜底值而不是让事件处理器抛错; 其他异常照常抛出 */
  private guard<T>(stage: string, fallback: T, run: () => T): T {
    if (this.crashed) return fallback
    try {
      return run()
    } catch (error) {
      if (!isWasmCrash(error)) throw error
      this.crash(stage, error)
      return fallback
    }
  }

  close() {
    // 已崩溃的实例不能再调用: 释放会再次触发 trap, 实例本身会被整个丢弃
    if (!this.crashed) {
      try {
        if (this.doc) this.m.FPDF_CloseDocument(this.doc)
        if (this.filePtr) this.m.pdfium.wasmExports.free(this.filePtr)
      } catch (error) {
        this.crash('close', error)
      }
    }
    this.doc = 0
    this.filePtr = 0
    this.textCache.clear()
  }

  /** 渲染整页位图, scale = 输出像素 / PDF 点 */
  render(pageIdx: number, scale: number): ImageData {
    const pg = this.pages[pageIdx]
    const w = Math.max(1, Math.round(pg.w * scale))
    const h = Math.max(1, Math.round(pg.h * scale))
    return this.renderToSize(pageIdx, w, h)
  }

  /**
   * 直接渲染到目标设备像素尺寸。
   *
   * PDF 阅读器会先把页面尺寸对齐到 CSS 像素，再乘设备像素比得到这里的
   * width/height。直接指定两个整数维度可避免浏览器对已经栅格化的文字做
   * 第二次缩放，这与原生阅读器的像素对齐方式一致。
   */
  renderToSize(pageIdx: number, width: number, height: number): ImageData {
    if (this.crashed) throw new PdfEngineError('PDFium instance crashed')
    const m = this.m
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    let page = 0
    let bmp = 0
    try {
      page = m.FPDF_LoadPage(this.doc, pageIdx)
      bmp = m.FPDFBitmap_CreateEx(w, h, 4 /* BGRA */, 0, 0)
      if (!bmp) throw new PdfEngineError(`PDFium out of memory: bitmap ${w}x${h}, heap ${heapMb(m)}MB`)
      m.FPDFBitmap_FillRect(bmp, 0, 0, w, h, 0xffffffff)
      // 直接输出 RGBA，避免在 JS 中逐像素交换通道；LCD_TEXT 提升屏幕文字清晰度。
      const flags = 0x01 /* FPDF_ANNOT */ | 0x02 /* FPDF_LCD_TEXT */ | 0x10 /* FPDF_REVERSE_BYTE_ORDER */
      if (page) m.FPDF_RenderPageBitmap(bmp, page, 0, 0, w, h, 0, flags)
      const buf = m.FPDFBitmap_GetBuffer(bmp)
      const stride = m.FPDFBitmap_GetStride(bmp)
      const out = new Uint8ClampedArray(w * h * 4)
      const heapBuf: ArrayBuffer = this.rt.HEAPU8.buffer
      for (let row = 0; row < h; row++) {
        const src = new Uint8Array(heapBuf, buf + row * stride, w * 4)
        out.set(src, row * w * 4)
      }
      m.FPDFBitmap_Destroy(bmp)
      bmp = 0
      m.FPDF_ClosePage(page)
      page = 0
      return new ImageData(out, w, h)
    } catch (error) {
      if (isWasmCrash(error)) {
        this.crash(`render page ${pageIdx + 1}`, error)
        throw new PdfEngineError(`PDFium crashed rendering page ${pageIdx + 1}`, { cause: error })
      }
      // JS 侧的失败不留下 PDFium 页面和位图
      if (bmp) m.FPDFBitmap_Destroy(bmp)
      if (page) m.FPDF_ClosePage(page)
      throw error
    }
  }

  /** 字符级文本模型 (按页缓存) */
  text(pageIdx: number): TextModel {
    const cached = this.textCache.get(pageIdx)
    if (cached) return cached
    const empty: TextModel = { count: 0, codes: new Uint32Array(0), boxes: new Float32Array(0), sizes: new Float32Array(0), lines: [] }
    return this.guard(`text page ${pageIdx + 1}`, empty, () => this.readText(pageIdx))
  }

  private readText(pageIdx: number): TextModel {
    const m = this.m
    const pg = this.pages[pageIdx]
    const page = m.FPDF_LoadPage(this.doc, pageIdx)
    const tp = m.FPDFText_LoadPage(page)
    const count = Math.max(0, m.FPDFText_CountChars(tp))
    const codes = new Uint32Array(count)
    const boxes = new Float32Array(count * 4)
    const sizes = new Float32Array(count)
    const dbl = m.pdfium.wasmExports.malloc(32)
    for (let i = 0; i < count; i++) {
      codes[i] = m.FPDFText_GetUnicode(tp, i)
      // FS_MATRIX {a, b, c, d, e, f} 六个 float; 先读它, 下面取字符盒时同一块内存会被覆盖
      const scaled = m.FPDFText_GetMatrix(tp, i, dbl)
      sizes[i] = scaledFontSize(
        m.FPDFText_GetFontSize(tp, i),
        scaled ? this.rt.getValue(dbl + 8, 'float') : 0,
        scaled ? this.rt.getValue(dbl + 12, 'float') : 0,
      )
      if (m.FPDFText_GetCharBox(tp, i, dbl, dbl + 8, dbl + 16, dbl + 24)) {
        const left = this.rt.getValue(dbl, 'double')
        const right = this.rt.getValue(dbl + 8, 'double')
        const bottom = this.rt.getValue(dbl + 16, 'double')
        const top = this.rt.getValue(dbl + 24, 'double')
        boxes[i * 4] = left
        boxes[i * 4 + 1] = pg.h - top
        boxes[i * 4 + 2] = Math.max(0, right - left)
        boxes[i * 4 + 3] = Math.max(0, top - bottom)
      }
    }
    m.pdfium.wasmExports.free(dbl)
    m.FPDFText_ClosePage(tp)
    m.FPDF_ClosePage(page)
    const model: TextModel = { count, codes, boxes, sizes, lines: buildLines(codes, boxes) }
    this.textCache.set(pageIdx, model)
    return model
  }

  /** 文档元数据 (Title / Author 等) */
  meta(tag: string): string {
    return this.guard('meta', '', () => this.readMeta(tag))
  }

  private readMeta(tag: string): string {
    const m = this.m
    const len = m.FPDF_GetMetaText(this.doc, tag, 0, 0)
    if (len <= 2) return ''
    const buf = m.pdfium.wasmExports.malloc(len)
    m.FPDF_GetMetaText(this.doc, tag, buf, len)
    const s = this.rt.UTF16ToString(buf)
    m.pdfium.wasmExports.free(buf)
    return s.trim()
  }

  /** 整页纯文本 (供 AI 上下文等) */
  pageText(pageIdx: number): string {
    const t = this.text(pageIdx)
    return rangeText(t, 0, t.count)
  }

  /**
   * 不构建或缓存字符几何的整页纯文本。
   * Agent 全文快照会遍历所有页面；走这个路径可避免为数百页常驻 boxes/sizes/lines。
   */
  pagePlainText(pageIdx: number): string {
    return this.guard(`plain text page ${pageIdx + 1}`, '', () => this.readPlainText(pageIdx))
  }

  private readPlainText(pageIdx: number): string {
    const m = this.m
    const page = m.FPDF_LoadPage(this.doc, pageIdx)
    const textPage = m.FPDFText_LoadPage(page)
    try {
      const count = Math.max(0, m.FPDFText_CountChars(textPage))
      let text = ''
      for (let index = 0; index < count; index += 1) {
        const code = m.FPDFText_GetUnicode(textPage, index)
        if (code === 13) continue
        text += code === 10 ? '\n' : String.fromCodePoint(code)
      }
      return text
    } finally {
      m.FPDFText_ClosePage(textPage)
      m.FPDF_ClosePage(page)
    }
  }

  /** 链接热区: 内链带目标页/页内偏移, 外链带 URL */
  links(pageIdx: number): PdmLink[] {
    return this.guard(`links page ${pageIdx + 1}`, [], () => this.readLinks(pageIdx))
  }

  private readLinks(pageIdx: number): PdmLink[] {
    const m = this.m
    const rt = this.rt
    const page = m.FPDF_LoadPage(this.doc, pageIdx)
    const out: PdmLink[] = []
    const startPtr = m.pdfium.wasmExports.malloc(4)
    const linkPtr = m.pdfium.wasmExports.malloc(4)
    const rectPtr = m.pdfium.wasmExports.malloc(16)
    rt.setValue(startPtr, 0, 'i32')
    const pgH = this.pages[pageIdx].h
    while (m.FPDFLink_Enumerate(page, startPtr, linkPtr)) {
      const link = rt.getValue(linkPtr, 'i32')
      if (!link) break
      if (!m.FPDFLink_GetAnnotRect(link, rectPtr)) continue
      const left = rt.getValue(rectPtr, 'float')
      const top = rt.getValue(rectPtr + 4, 'float')
      const right = rt.getValue(rectPtr + 8, 'float')
      const bottom = rt.getValue(rectPtr + 12, 'float')
      const item: PdmLink = {
        x: Math.min(left, right),
        y: pgH - Math.max(top, bottom),
        w: Math.abs(right - left),
        h: Math.abs(top - bottom),
      }
      let dest = m.FPDFLink_GetDest(this.doc, link)
      if (!dest) {
        const action = m.FPDFLink_GetAction(link)
        if (action) {
          const type = m.FPDFAction_GetType(action)
          if (type === 1 /* GOTO */) {
            dest = m.FPDFAction_GetDest(this.doc, action)
          } else if (type === 3 /* URI */) {
            const len = m.FPDFAction_GetURIPath(this.doc, action, 0, 0)
            if (len > 0) {
              const buf = m.pdfium.wasmExports.malloc(len)
              m.FPDFAction_GetURIPath(this.doc, action, buf, len)
              item.url = rt.UTF8ToString(buf)
              m.pdfium.wasmExports.free(buf)
            }
          }
        }
      }
      if (dest) {
        const destIdx = m.FPDFDest_GetDestPageIndex(this.doc, dest)
        if (destIdx >= 0) {
          item.destPage = destIdx
          item.destY = this.destY(dest, destIdx)
        }
      }
      if (item.url || item.destPage != null) out.push(item)
    }
    m.pdfium.wasmExports.free(startPtr)
    m.pdfium.wasmExports.free(linkPtr)
    m.pdfium.wasmExports.free(rectPtr)
    m.FPDF_ClosePage(page)
    return out
  }

  private destY(dest: number, destPageIdx: number): number | undefined {
    const m = this.m
    const rt = this.rt
    const p = m.pdfium.wasmExports.malloc(4 * 3 + 4 * 3)
    const hasX = p
    const hasY = p + 4
    const hasZoom = p + 8
    const px = p + 12
    const py = p + 16
    const pz = p + 20
    let y: number | undefined
    if (m.FPDFDest_GetLocationInPage(dest, hasX, hasY, hasZoom, px, py, pz)) {
      if (rt.getValue(hasY, 'i32')) {
        const rawY = rt.getValue(py, 'float')
        const pgH = this.pages[destPageIdx]?.h ?? 0
        y = Math.max(0, pgH - rawY)
      }
    }
    m.pdfium.wasmExports.free(p)
    return y
  }

  /** 内嵌目录树 */
  outline(): PdmOutline[] {
    return this.guard('outline', [], () => this.readOutline())
  }

  private readOutline(): PdmOutline[] {
    const walk = (parent: number): PdmOutline[] => {
      const m = this.m
      const out: PdmOutline[] = []
      let bm = m.FPDFBookmark_GetFirstChild(this.doc, parent)
      let guard = 0
      while (bm && guard++ < 1024) {
        const node: PdmOutline = { title: this.bookmarkTitle(bm), children: walk(bm) }
        let dest = m.FPDFBookmark_GetDest(this.doc, bm)
        if (!dest) {
          const action = m.FPDFBookmark_GetAction(bm)
          if (action && m.FPDFAction_GetType(action) === 1) dest = m.FPDFAction_GetDest(this.doc, action)
        }
        if (dest) {
          const idx = m.FPDFDest_GetDestPageIndex(this.doc, dest)
          if (idx >= 0) {
            node.page = idx
            node.y = this.destY(dest, idx)
          }
        }
        out.push(node)
        bm = m.FPDFBookmark_GetNextSibling(this.doc, bm)
      }
      return out
    }
    return walk(0)
  }

  private bookmarkTitle(bm: number): string {
    const m = this.m
    const len = m.FPDFBookmark_GetTitle(bm, 0, 0)
    if (len <= 2) return ''
    const buf = m.pdfium.wasmExports.malloc(len)
    m.FPDFBookmark_GetTitle(bm, buf, len)
    const s = this.rt.UTF16ToString(buf)
    m.pdfium.wasmExports.free(buf)
    return s
  }
}

/* ================= 几何文本模型: 行切分 / 命中 / 选区 ================= */

/**
 * 字符实际的字号: 名义字号 × 文字矩阵的竖向缩放 (c, d 是矩阵第二行)。
 * LaTeX / Ghostscript 出的 PDF 常写「字号 1 + 矩阵放大 12 倍」, 只看名义字号会把每个字母当成一段
 * (断 run、分行、聚段的容差都按字号算), 段落文字变成乱序。取不到矩阵时用名义字号。
 */
export function scaledFontSize(nominal: number, c: number, d: number): number {
  const scale = Math.hypot(c, d)
  return scale > 0 ? nominal * scale : nominal
}

/**
 * 按内容序切行: 遇换行符断行, 否则要求与当前行竖向带重叠。
 * (论文双栏的内容序通常按栏走, 与阅读序一致)
 */
function buildLines(codes: Uint32Array, boxes: Float32Array): TextLine[] {
  const lines: TextLine[] = []
  let cur: TextLine | null = null
  for (let i = 0; i < codes.length; i++) {
    if (isNewline(codes[i])) {
      if (cur) cur.end = i
      cur = null
      continue
    }
    const y = boxes[i * 4 + 1]
    const h = boxes[i * 4 + 3]
    const x = boxes[i * 4]
    const w = boxes[i * 4 + 2]
    if (w <= 0 || h <= 0) {
      // 生成的空白字符没有几何, 归入当前行
      if (cur) cur.end = i
      continue
    }
    const overlap =
      cur && Math.min(cur.bottom, y + h) - Math.max(cur.top, y) > Math.min(h, cur.bottom - cur.top) * 0.45
    if (cur && overlap) {
      cur.end = i
      cur.top = Math.min(cur.top, y)
      cur.bottom = Math.max(cur.bottom, y + h)
      cur.minX = Math.min(cur.minX, x)
      cur.maxX = Math.max(cur.maxX, x + w)
    } else {
      cur = { start: i, end: i, top: y, bottom: y + h, minX: x, maxX: x + w }
      lines.push(cur)
    }
  }
  return lines
}

/**
 * 坐标 → 光标边界 (0..count; 边界 i 表示"第 i 个字符之前")。
 * 命中不到任何行时返回 -1。竖向带内多列时取横向最近的行。
 */
export function hitBoundary(model: TextModel, x: number, y: number): number {
  if (!model.lines.length) return -1
  let best: TextLine | null = null
  let bestCost = Infinity
  for (const ln of model.lines) {
    const vPad = Math.min(6, (ln.bottom - ln.top) * 0.6)
    const vDist = y < ln.top - vPad ? ln.top - vPad - y : y > ln.bottom + vPad ? y - ln.bottom - vPad : 0
    if (vDist > 14) continue
    const hDist = x < ln.minX ? ln.minX - x : x > ln.maxX ? x - ln.maxX : 0
    const cost = vDist * 4 + hDist
    if (cost < bestCost) {
      bestCost = cost
      best = ln
    }
  }
  if (!best) return -1
  // 行内按字符中线定边界
  for (let i = best.start; i <= best.end; i++) {
    const w = model.boxes[i * 4 + 2]
    if (w <= 0) continue
    const bx = model.boxes[i * 4]
    if (x < bx + w / 2) return i
  }
  return lastVisible(model, best) + 1
}

function lastVisible(model: TextModel, ln: TextLine): number {
  for (let i = ln.end; i >= ln.start; i--) {
    if (model.boxes[i * 4 + 2] > 0) return i
  }
  return ln.start
}

/** 选区 [a, b) → 按行合并的矩形 */
export function rangeRects(model: TextModel, a: number, b: number): SelRect[] {
  const out: SelRect[] = []
  for (const ln of model.lines) {
    if (ln.end < a || ln.start >= b) continue
    let x0 = Infinity
    let x1 = -Infinity
    for (let i = Math.max(ln.start, a); i <= Math.min(ln.end, b - 1); i++) {
      const w = model.boxes[i * 4 + 2]
      if (w <= 0) continue
      x0 = Math.min(x0, model.boxes[i * 4])
      x1 = Math.max(x1, model.boxes[i * 4] + w)
    }
    if (x1 > x0) out.push({ x: x0, y: ln.top, w: x1 - x0, h: ln.bottom - ln.top })
  }
  return out
}

/** 选区 [a, b) 文本 (压缩生成的 \r) */
export function rangeText(model: TextModel, a: number, b: number): string {
  let s = ''
  for (let i = Math.max(0, a); i < Math.min(model.count, b); i++) {
    const c = model.codes[i]
    if (c === 13) continue
    s += c === 10 ? '\n' : String.fromCodePoint(c)
  }
  return s
}

const isWordCode = (c: number) =>
  (c >= 48 && c <= 57) ||
  (c >= 65 && c <= 90) ||
  (c >= 97 && c <= 122) ||
  c === 95 ||
  c === 45 ||
  c > 0x2e00 // CJK 等宽字符双击按单字扩展亦可接受

/**
 * 字符流 → 文本项 runs（供段落提取管线使用）：
 * 按行遍历, 行内在字号突变 / 数学字符边界 / 大间距处断 run。
 * 坐标: x 左缘, y 盒底 (转为 PDF 左下原点), h 用字号。
 */
export function textRuns(model: TextModel, pageH: number): TextItem[] {
  const out: TextItem[] = []
  for (const ln of model.lines) {
    let cur: (TextItem & { math: boolean; endX: number }) | null = null
    const push = () => {
      if (cur && cur.str.trim()) out.push({ x: cur.x, y: cur.y, w: cur.w, h: cur.h, str: cur.str })
      cur = null
    }
    for (let i = ln.start; i <= ln.end; i++) {
      const code = model.codes[i]
      if (isNewline(code)) continue
      const ch = String.fromCodePoint(code)
      const bx = model.boxes[i * 4]
      const by = model.boxes[i * 4 + 1]
      const bw = model.boxes[i * 4 + 2]
      const bh = model.boxes[i * 4 + 3]
      const isSpace = /\s/.test(ch)
      if (bw <= 0 && bh <= 0) {
        // 生成的空白字符: 归入当前 run, 不改几何
        if (cur) cur.str += ' '
        continue
      }
      const size = model.sizes[i] > 0 ? model.sizes[i] : bh || 10
      const math = isMathChar(ch)
      const needBreak =
        !cur ||
        bx - cur.endX > size * 0.5 ||
        (!isSpace && Math.abs(size - cur.h) > 0.6) ||
        (!isSpace && math !== cur.math)
      if (needBreak) {
        push()
        cur = { x: bx, y: pageH - (by + bh), w: 0, h: size, str: '', math, endX: bx }
      }
      cur!.str += ch
      cur!.endX = Math.max(cur!.endX, bx + bw)
      cur!.w = cur!.endX - cur!.x
      cur!.y = Math.min(cur!.y, pageH - (by + bh))
    }
    push()
  }
  return out
}

/** 双击取词: 边界处向两侧扩展 */
export function wordRange(model: TextModel, boundary: number): [number, number] | null {
  let i = Math.min(Math.max(boundary, 0), model.count - 1)
  if (!isWordCode(model.codes[i]) && i > 0 && isWordCode(model.codes[i - 1])) i--
  if (!isWordCode(model.codes[i])) return null
  let a = i
  let b = i + 1
  while (a > 0 && isWordCode(model.codes[a - 1])) a--
  while (b < model.count && isWordCode(model.codes[b])) b++
  return [a, b]
}
