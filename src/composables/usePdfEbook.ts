/**
 * PDF 的两种形态 (原版 ↔ 电子书) 之间的打开、切换与位置对齐, 桌面与 App 的阅读页共用。
 *  - usePdfEbook: 电子书阅读页 (ReaderView) 一侧
 *  - usePdfEbookEntry: 原版阅读页 (PaperReaderView) 一侧
 * 重排引擎见 docs/plans/pdf-reflow.md。
 */
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type Ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { t } from '../i18n'
import type { BookMeta } from '../storage'
import { scanAheadPages, scanPageRanges } from '../services/pdfReflow/scanPages'
import { anchorForPage } from '../services/pdfReflow/book'
import { canReflow } from '../services/pdfReflow/classify'
import type { ReflowBook } from '../services/pdfReflow/client'
import type { ReflowProgress } from '../services/pdfReflow/convert'
import { cachedPdfKind, setPdfViewChoice } from '../services/pdfReflow/viewMode'
import { pdfOcr, supportsPdfOcr } from '../services/pdfOcr'
import { toast } from '../services/toast'
import { useLibrary } from '../stores/library'

/** 原版位置: 页码从 1 起, y 为页内比例 */
interface PdfPos { page: number; y: number }

/** 电子书里某处对应的原版页码与页内高度 (块上的 data-p / data-y) */
function pdfPosOfRange(range: Range | undefined): PdfPos | null {
  const node = range?.startContainer
  const el = (node && node.nodeType === 1 ? node : node?.parentElement) as Element | null | undefined
  let block = el?.closest?.('[data-p]') as HTMLElement | null | undefined
  if (!block && el) {
    // 落在块之间 (章节开头的空白): 取本章后面第一个块
    const all = el.ownerDocument?.querySelectorAll<HTMLElement>('[data-p]')
    block = all?.length ? Array.from(all).find(b => range!.comparePoint(b, 0) >= 0) ?? all[all.length - 1] : null
  }
  if (!block) return null
  const page = Number(block.dataset.p)
  if (!Number.isFinite(page)) return null
  return { page: page + 1, y: Number(block.dataset.y) || 0 }
}

export function usePdfEbook(bookId: string, meta: Ref<BookMeta | undefined>) {
  const route = useRoute()
  const router = useRouter()
  const library = useLibrary()
  const isPdf = computed(() => meta.value?.format === 'pdf')
  const conversion = shallowRef<ReflowProgress | null>(null)
  /** 正在逐页识别扫描版: 这时没有正文, 阅读工具都先收起 */
  const recognizing = computed(() => conversion.value?.stage === 'ocr')
  const locKey = `lightread-pdf-reflow-loc:${bookId}`
  const task = new AbortController()
  const partial = shallowRef<{ done: number[]; pages: number } | null>(null)
  let reflow: ReflowBook | null = null
  let pos: PdfPos | null = null
  // Only a continuous range has a single forward boundary. Keep arbitrary
  // selections explicit so jumping between excerpts never fills their gaps.
  const canFollow = computed(() => {
    const scan = partial.value
    if (!scan) return false
    const last = scan.done.at(-1)!
    return last < scan.pages && last - scan.done[0] + 1 === scan.done.length
  })
  const following = ref(route.query.ocrAhead === '1')
  const prepared = ref(0)
  let worker: AbortController | undefined
  let running: Promise<void> | undefined
  let extending = false

  function ahead() {
    const scan = partial.value!
    const page = pos?.page ?? scan.done[0]
    const last = scan.done.at(-1)!
    return scanAheadPages(scan.pages, scan.done, page).find(n => n > last + prepared.value)
  }

  function warmPages() {
    if (!following.value || !canFollow.value || running || extending || task.signal.aborted || !reflow?.preparePages || !ahead()) return
    const controller = worker = new AbortController()
    running = reflow.preparePages(ahead, () => prepared.value++, controller.signal)
      .catch(() => {
        if (controller.signal.aborted) return
        following.value = false
        toast(t('pdfOcr.aheadFailed'))
      })
      .finally(() => {
        running = worker = undefined
        warmPages()
      })
  }

  function setFollowing(enabled: boolean) {
    following.value = enabled && canFollow.value
    if (following.value) {
      toast(t('pdfOcr.aheadHint'))
      warmPages()
    } else worker?.abort()
  }
  watch(() => route.path, () => setFollowing(false))

  function readLoc(): { cfi: string; page: number } | null {
    try {
      const v = JSON.parse(localStorage.getItem(locKey) ?? 'null')
      return v && typeof v.cfi === 'string' && Number.isFinite(v.page) ? v : null
    } catch {
      return null
    }
  }

  const toOriginal = (query = {}) => {
    setPdfViewChoice(bookId, 'original')
    void router.replace({ path: `/read-paper/${bookId}`, query })
  }

  /** 转换 / 读取重排包; 失败或没有文字时退回原版并记下, 返回 null */
  async function open(blob: Blob): Promise<ReflowBook | null> {
    const { openReflowBook, ReflowEmptyError } = await import('../services/pdfReflow/client')
    const scan = cachedPdfKind(bookId) === 'scan' && supportsPdfOcr()
    try {
      const ocr = scan ? await (await pdfOcr()).open() : undefined
      if (task.signal.aborted) return null
      const { title, author, language } = meta.value!
      reflow = await openReflowBook({
        bookId,
        file: blob,
        meta: { bookId, title, author, language },
        ocr,
        refreshScan: route.query.ocrRefresh === '1',
        scanPages: typeof route.query.ocrPages === 'string' ? route.query.ocrPages : undefined,
        onProgress: p => { conversion.value = p },
        signal: task.signal,
      })
      const { scannedPages, pageCount } = reflow.pkg
      if (scannedPages) partial.value = { done: scannedPages, pages: pageCount }
      if (task.signal.aborted) dispose()
      return reflow
    } catch (e: any) {
      if (task.signal.aborted || e?.name === 'AbortError') return null
      console.warn('[pdf-reflow]', e)
      toast(e instanceof ReflowEmptyError ? t('reader.pdfNoText') : scan ? t('pdfOcr.interrupted') : t('reader.pdfConvertFailed'))
      toOriginal()
      return null
    } finally {
      conversion.value = null
    }
  }

  /** 起点: 刚从原版切过来时对齐到那一段; 否则本机记的 CFI 与同步来的页码一致就用 CFI, 不一致按页码定位 */
  function start(): { cfi?: string; href?: string } {
    const qPage = Number(route.query.pdfPage)
    const qY = Number(route.query.pdfY)
    const savedPage = parseInt(meta.value?.location ?? '', 10)
    if (!Number.isFinite(qPage)) {
      const local = readLoc()
      if (local && (!Number.isFinite(savedPage) || local.page === savedPage)) return { cfi: local.cfi }
    }
    const page = Number.isFinite(qPage) ? qPage : Number.isFinite(savedPage) ? savedPage : 1
    const y = Number.isFinite(qY) ? qY : 0
    if (page <= 1 && y <= 0) return {}
    const href = reflow ? anchorForPage(reflow.pkg.anchors, page - 1, y) : undefined
    return href ? { href: `OEBPS/${href}` } : {}
  }

  /** 翻页后: 返回要写进 location 的原版页码 (原版阅读页与其它设备都认), 精确的 CFI 记在本机 */
  function locate(cfi: string, range: Range | undefined): string {
    pos = pdfPosOfRange(range) ?? pos
    warmPages()
    if (!pos) return ''
    try { localStorage.setItem(locKey, JSON.stringify({ cfi, page: pos.page })) } catch { /* 忽略 */ }
    return String(pos.page)
  }

  // The last screen of a partial book is not the end of the PDF.
  function bookFraction(fraction: number) {
    const scan = partial.value
    return scan ? fraction * scan.done.length / scan.pages : fraction
  }

  function nextBatch() {
    const scan = partial.value
    if (!scan || !following.value || !canFollow.value) return
    // A fast reader need only wait for the first missing page.
    return scanAheadPages(scan.pages, scan.done, scan.done.at(-1)!).slice(0, Math.max(1, prepared.value))
  }

  async function extend(pages: number[], atEnd: boolean, automatic = false) {
    const scan = partial.value
    if (!scan || task.signal.aborted || extending || !pages.length) return
    extending = true
    worker?.abort()
    await running
    if (task.signal.aborted || route.path !== '/read/' + bookId) return
    // Page anchors survive relayout even if the last paragraph joins the next page.
    const page = atEnd ? pages[0] : pos?.page ?? scan.done[0]
    const y = atEnd ? 0 : pos?.y ?? 0
    try {
      await router.replace({ path: route.path, query: { ocrPages: scanPageRanges(pages), pdfPage: String(page), pdfY: y.toFixed(3), ocrAhead: automatic ? '1' : undefined } })
    } finally {
      extending = false
    }
  }

  /** 转换中: 先看原版 (记为原版, 下次也按原版打开) */
  function viewOriginalNow() {
    task.abort()
    toOriginal()
  }

  /** 切换为原版 PDF: 落在当前段落所在的页与高度 */
  async function switchToOriginal(range: Range | undefined, fraction: number) {
    const at = pdfPosOfRange(range) ?? pos
    if (at) await library.saveProgress(bookId, String(at.page), bookFraction(fraction))
    toOriginal(at ? { pdfY: at.y.toFixed(3) } : {})
  }

  function dispose() {
    task.abort()
    worker?.abort()
    reflow?.dispose()
    reflow = null
  }
  onBeforeUnmount(dispose)

  return { isPdf, conversion, recognizing, partial, extend, canFollow, following, prepared, setFollowing, nextBatch, bookFraction, open, start, locate, viewOriginalNow, switchToOriginal }
}

export function usePdfEbookEntry(o: {
  bookId: string
  /** 原 PDF 文件; 还没读出来时为 null。App 打开大 PDF 时不留整本, 用到时才读 */
  file: () => Blob | null | Promise<Blob>
  pages: () => number
  position: () => PdfPos
  /** 阅读页还在前台: 检测途中离开就不再跳转 */
  active: () => boolean
}) {
  const router = useRouter()
  const library = useLibrary()
  const kind = ref(cachedPdfKind(o.bookId))
  const checking = ref(false)
  /** 正在问要不要识别的扫描版; 交给 PdfOcrDialog */
  const scanFile = shallowRef<Blob | null>(null)
  const switchable = computed(() => canReflow(kind.value) || supportsPdfOcr())

  async function detect(file: Blob) {
    const { detectPdfKind } = await import('../services/pdfReflow/client')
    return kind.value = await detectPdfKind(o.bookId, file)
  }

  async function switchToEbook() {
    if (!switchable.value || checking.value) return
    const source = o.file()
    if (!source) return
    checking.value = true
    let file: Blob | null = null
    try {
      // “总是原版”和论文在打开时跳过了类型检测，用户主动切换时才检查。
      if (!kind.value) await detect(file = await source)
      // 文字版直接交给电子书页去读文件, 这里只有识别扫描版要用
      if (kind.value === 'scan') file ??= await source
    } catch {
      if (o.active()) toast(t('reader.pdfConvertFailed'), 'error')
      return
    } finally {
      checking.value = false
    }
    if (!o.active()) return
    if (kind.value === 'scan') scanFile.value = file
    else await enter()
  }

  async function enter(selected?: number[], refresh = false) {
    if (scanFile.value) {
      scanFile.value = null
      await nextTick()
    }
    if (!o.active()) return
    setPdfViewChoice(o.bookId, 'reflow')
    const at = o.position()
    const jump = selected && !selected.includes(at.page)
    const page = jump ? selected[0] : at.page
    const y = jump ? 0 : at.y
    const pages = o.pages()
    if (pages) await library.saveProgress(o.bookId, String(page), page / pages)
    void router.replace({ path: `/read/${o.bookId}`, query: { pdfPage: String(page), pdfY: y.toFixed(3), ocrPages: selected ? scanPageRanges(selected) : undefined, ocrRefresh: refresh ? '1' : undefined } })
  }

  return { kind, checking, scanFile, switchable, detect, switchToEbook, enter }
}
