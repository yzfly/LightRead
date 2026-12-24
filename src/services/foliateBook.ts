import type { BookMeta, LibraryStorage, LocalFileRef } from '../storage/types'
import { needsChunkedIpc } from '../storage/chunkedWrite.ts'

const RANGE_BYTES = 512 * 1024

type BookOpener<T> = (file: File) => Promise<T>

/**
 * Some mobile document providers fail random reads of a selected File. Retry the
 * ZIP directory read against an owned in-memory copy, without repairing or accepting
 * genuinely truncated archives. Keep the normal path lazy for large books.
 */
export async function openBookWithFileFallback<T>(file: File, openBook: BookOpener<T>): Promise<T> {
  try {
    return await openBook(file)
  } catch (error) {
    if (!(error instanceof Error) || !/^(?:End of central directory|Central directory header) not found$/i.test(error.message)) throw error
    const buffer = await file.arrayBuffer()
    if (buffer.byteLength !== file.size) throw error
    const copy = new File([buffer], file.name, { type: file.type, lastModified: file.lastModified })
    return await openBook(copy)
  }
}

// Foliate's ZIP loader reads only the signature, directory and the entries being displayed.
export interface EpubSource {
  name: string
  size: number
  type: string
  slice(start: number, end: number): Pick<Blob, 'arrayBuffer'>
  arrayBuffer(): Promise<ArrayBuffer>
}

async function readEpubRange(ref: LocalFileRef, offset: number, length: number) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<ArrayBuffer>('epub_read_range', { root: ref.root, rel: ref.rel, offset, length })
}

export async function storedEpub(
  storage: LibraryStorage, book: BookMeta, read = readEpubRange,
): Promise<File | EpubSource> {
  const ref = needsChunkedIpc() && await storage.getBookFileRef?.(book.id)
  const size = ref && await storage.getBookFileSize?.(book.id)
  if (!ref || !size || size <= RANGE_BYTES) return new File([await storage.getBookFile(book.id)], book.fileName)

  const range = async (start: number, end: number) => {
    // ZIP directory offsets are untrusted. Never allocate an entire corrupt archive.
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start || end - start > 32 * 1024 * 1024) {
      throw new RangeError('Invalid EPUB range')
    }
    const data = new Uint8Array(end - start)
    for (let offset = start; offset < end;) {
      const length = Math.min(RANGE_BYTES, end - offset)
      const chunk = new Uint8Array(await read(ref, offset, length))
      if (chunk.byteLength !== length) throw new RangeError('Incomplete EPUB range')
      data.set(chunk, offset - start)
      offset += length
    }
    return data.buffer
  }

  return {
    name: book.fileName, size, type: 'application/epub+zip',
    slice: (start: number, end: number) => ({ arrayBuffer: () => range(start, Math.min(end, size)) }),
    arrayBuffer: () => range(0, size),
  }
}

/** Shared opening path for metadata import and the reader. */
export async function makeFoliateBook(file: File | EpubSource) {
  const { makeBook } = await import('foliate-js/view.js')
  return 'lastModified' in file ? openBookWithFileFallback(file, makeBook) : makeBook(file)
}
