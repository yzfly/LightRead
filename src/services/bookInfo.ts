/**
 * 书籍信息: 取字数 / 目录 / 页数 / 出版信息 (原生优先, 网页版与原生不支持的格式走 JS), 结果缓存在本机;
 * 以及「删除阅读记录」的确认流程 (书籍信息与阅读记录页共用).
 * 计数规则与缓存键在 bookInfoCore.ts (node 测试), 原生实现在 src-tauri/src/book_stats.rs.
 *
 * 缓存只在本机 (localStorage): 字数是从文件算出来的, 换台设备重新算一次即可, 不占同步文档.
 */
import { getStorage, type BookMeta } from '../storage'
import { t } from '../i18n'
import { askConfirm, deleteConfirmOptions } from './confirm'
import { toast } from './toast'
import { logEvent } from './diagnostics'
import { formatReadingTime } from '../composables/useReadingTimer'
import { loadDaily } from './readingLog'
import { bookReadingSummary } from './readingStats'
import {
  cachedFor, createTextCounter, countHtml, countText, statsSignature, type BookTextStats, type CachedStats,
} from './bookInfoCore'

const CACHE_KEY = 'lightread-book-stats'

function readCache(): Record<string, CachedStats> {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeCache(id: string, entry: CachedStats | undefined) {
  try {
    const all = readCache()
    if (entry) all[id] = entry
    else delete all[id]
    localStorage.setItem(CACHE_KEY, JSON.stringify(all))
  } catch { /* 存不下就下次再算 */ }
}

export type StatsState =
  | { status: 'ready'; size?: number; stats: BookTextStats }
  /** 文件还在云端 (打开时下载) */
  | { status: 'cloud' }
  | { status: 'error' }

const inflight = new Map<string, Promise<StatsState>>()

/** 取一本书的文件统计; 同一本书并发调用共用一次计算 */
export function loadBookStats(book: BookMeta): Promise<StatsState> {
  if (book.cloudHash) return Promise.resolve({ status: 'cloud' })
  let p = inflight.get(book.id)
  if (!p) {
    p = computeStats(book).finally(() => inflight.delete(book.id))
    inflight.set(book.id, p)
  }
  return p
}

/** 只读缓存 (打开弹窗时同步显示, 不等文件) */
export function cachedBookStats(book: BookMeta, size: number | undefined): BookTextStats | undefined {
  if (size === undefined) return undefined
  return cachedFor(readCache()[book.id], statsSignature({ format: book.format, fileName: book.fileName, size }))
}

export async function bookFileSize(book: BookMeta): Promise<number | undefined> {
  if (book.cloudHash) return undefined
  try {
    return await (await getStorage()).getBookFileSize?.(book.id)
  } catch {
    return undefined
  }
}

async function computeStats(book: BookMeta): Promise<StatsState> {
  const storage = await getStorage()
  const size = await bookFileSize(book)
  const sig = size === undefined ? undefined : statsSignature({ format: book.format, fileName: book.fileName, size })
  const hit = sig ? cachedFor(readCache()[book.id], sig) : undefined
  if (hit) return { status: 'ready', size, stats: hit }
  const started = performance.now()
  try {
    const stats = (await storage.getNativeBookStats?.(book.id)) 
      ?? (book.format === 'pdf' ? await pdfStats(book) : await statsInJs(book, await storage.getBookFile(book.id)))
    if (sig) writeCache(book.id, { sig, stats })
    logEvent('info', 'book-info', 'stats', book.format, `${Math.round(performance.now() - started)}ms`)
    return { status: 'ready', size, stats }
  } catch (err) {
    logEvent('warn', 'book-info', 'stats failed', book.format, err)
    return { status: 'error' }
  }
}

/** 目录叶子数 (foliate 的 toc: { label, subitems? }[]) */
function tocLeaves(items: Array<{ subitems?: unknown[] }> | undefined): number {
  let n = 0
  for (const item of items ?? []) {
    const sub = item.subitems as Array<{ subitems?: unknown[] }> | undefined
    n += sub?.length ? tocLeaves(sub) : 1
  }
  return n
}

async function pdfStats(book: BookMeta): Promise<BookTextStats> {
  const { PdfiumDoc } = await import('./pdfium')
  const { storedPdfData } = await import('./pdfSource')
  const doc = await PdfiumDoc.open(await storedPdfData(await getStorage(), book))
  try {
    return { cjk: 0, words: 0, pages: doc.pages.length }
  } finally {
    try { doc.close() } catch { /* 已崩溃的实例 */ }
  }
}

async function statsInJs(book: BookMeta, blob: Blob): Promise<BookTextStats> {
  const f = book.format
  if (f === 'txt' || f === 'md' || f === 'html') {
    const { decodeText } = await import('./textToEpub')
    const text = await decodeText(blob)
    return f === 'html' ? countHtml(text) : countText(text)
  }
  if (f === 'djvu') {
    const { openDjvu } = await import('./djvu')
    return { cjk: 0, words: 0, pages: (await openDjvu(blob)).pageCount }
  }
  if (f === 'cbr') return { cjk: 0, words: 0 }
  // EPUB / MOBI / AZW3 / FB2 / CBZ: foliate 逐节取文档, 每个文本节点是一个边界 (与原生「每个标签是边界」一致)
  const { makeFoliateBook } = await import('./foliateBook')
  const { flattenMeta } = await import('./importer')
  const fb = await makeFoliateBook(new File([blob], book.fileName))
  const meta = fb.metadata ?? {}
  const sections: Array<{ createDocument?: () => Promise<Document> }> = fb.sections ?? []
  if (f === 'cbz') return { cjk: 0, words: 0, pages: sections.length }
  const counter = createTextCounter()
  for (const section of sections) {
    const doc = await section.createDocument?.()
    const root = doc?.body ?? doc?.documentElement
    if (!root) continue
    const walker = doc!.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement?.localName
      if (parent !== 'script' && parent !== 'style') counter.add(node.nodeValue ?? '')
    }
  }
  const stats: BookTextStats = { ...counter.result() }
  const chapters = tocLeaves(fb.toc)
  if (chapters) stats.chapters = chapters
  const publisher = flattenMeta(meta.publisher)
  if (publisher) stats.publisher = publisher
  const published = flattenMeta(meta.published)
  if (published) stats.published = published
  return stats
}

/**
 * 删除一本书的全部阅读记录: 说明删多少时长、多少天、不能撤销, 确认后执行.
 * key 为阅读记录的书键 (`id:<bookId>` 等); 书在书架上时传 book (累计时长含每日记录上线前的历史).
 * 返回是否删除了.
 */
export async function confirmClearReading(target: { key: string; title: string; book?: BookMeta }): Promise<boolean> {
  let summary = { seconds: 0, days: 0 }
  try {
    summary = bookReadingSummary(await loadDaily(), target.key)
  } catch { /* 读不到每日记录: 按书上的累计时长说明 */ }
  const seconds = Math.max(summary.seconds, target.book?.readingSeconds ?? 0)
  const message = t(summary.days ? 'bookInfo.clearConfirm' : 'bookInfo.clearConfirmNoDays', {
    title: target.title, time: formatReadingTime(seconds), days: summary.days,
  })
  if (!(await askConfirm(message, deleteConfirmOptions(t('bookInfo.clearTitle'))))) return false
  try {
    const { useLibrary } = await import('../stores/library')
    await useLibrary().clearReadingRecord(target.key)
    toast(t('bookInfo.cleared'), 'success')
    return true
  } catch (err) {
    logEvent('error', 'reading-log', 'clear failed', err)
    toast(t('bookInfo.clearFailed'), 'error')
    return false
  }
}
