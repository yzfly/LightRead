import type { BookMeta } from '../storage'
import { pdfViewChoice } from './pdfReflow/viewMode'

/** 书 → 阅读器路由: PDF 走论文阅读器 (在阅读页切成电子书形态的走 foliate), DjVu 走专用阅读器, 其余走 foliate (藏书与论文共用) */
export function readerPath(book: Pick<BookMeta, 'id' | 'format'>): string {
  if (book.format === 'pdf' && pdfViewChoice(book.id) !== 'reflow') return `/read-paper/${book.id}`
  if (book.format === 'djvu') return `/read-djvu/${book.id}`
  return `/read/${book.id}`
}
