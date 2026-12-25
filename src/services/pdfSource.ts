/**
 * 大 PDF 分段读进引擎 (反馈 f410493b: 626 MB 的 PDF 打开后应用退出)。
 * 整本经 WebView 时, 文件、缓冲、类型判定、PDFium、MuPDF 各留一份, 几百 MB 的书会占掉 2 GB 以上;
 * 分段读只在 PDFium 的堆里留一份。小文件照旧整本读, 渲染走 Worker 更顺。
 */
import type { BookMeta, LibraryStorage } from '../storage/types'
import { needsChunkedIpc } from '../storage/chunkedWrite.ts'

export const LARGE_PDF_BYTES = 128 * 1024 * 1024
/** 原生读取命令 (epub_read_range, 书库里任何书都能读) 一次的上限 */
const RANGE_BYTES = 512 * 1024
const BLOB_CHUNK_BYTES = 4 * 1024 * 1024

export interface PdfSource {
  size: number
  /** 每次最多读这么多 */
  chunk: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export const isPdfSource = (v: ArrayBuffer | PdfSource): v is PdfSource => 'read' in v

/** 选来的文件 / 已在内存里的 Blob: 大的分段读, 小的整本读 */
export async function blobPdfData(blob: Blob): Promise<ArrayBuffer | PdfSource> {
  if (blob.size <= LARGE_PDF_BYTES) return blob.arrayBuffer()
  return {
    size: blob.size,
    chunk: BLOB_CHUNK_BYTES,
    read: async (offset, length) => new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
  }
}

type ReadRange = (ref: { root: string; rel: string }, offset: number, length: number) => Promise<ArrayBuffer>

async function readNativeRange(ref: { root: string; rel: string }, offset: number, length: number) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<ArrayBuffer>('epub_read_range', { root: ref.root, rel: ref.rel, offset, length })
}

/** App 书库里的大 PDF: 从原生层分段读, 不把整本交给 WebView; 不是这种情况返回 undefined */
export async function largeStoredPdf(
  storage: Pick<LibraryStorage, 'getBookFileRef' | 'getBookFileSize'>,
  book: Pick<BookMeta, 'id'>,
  read: ReadRange = readNativeRange,
): Promise<PdfSource | undefined> {
  if (!needsChunkedIpc()) return undefined
  const size = await storage.getBookFileSize?.(book.id)
  if (!size || size <= LARGE_PDF_BYTES) return undefined
  const ref = await storage.getBookFileRef?.(book.id)
  if (!ref) return undefined
  return { size, chunk: RANGE_BYTES, read: async (offset, length) => new Uint8Array(await read(ref, offset, length)) }
}

/** 书库里的 PDF, 交给 PdfiumDoc.open: 大的分段读, 其余整本读 */
export async function storedPdfData(storage: LibraryStorage, book: BookMeta): Promise<ArrayBuffer | PdfSource> {
  return (await largeStoredPdf(storage, book)) ?? blobPdfData(await storage.getBookFile(book.id))
}
