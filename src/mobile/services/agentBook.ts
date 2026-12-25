import type { BookMeta, LibraryStorage } from '../../storage'

interface TextSource {
  count: number
  unit: 'page' | 'section'
  read(index: number): Promise<string>
  close(): void
}

// Reuse the reader's parsers without mounting a reader, changing progress or starting sync.
async function openText(storage: LibraryStorage, book: BookMeta): Promise<TextSource> {
  const format = book.format
  const cached = format === 'txt' ? await storage.getTextEpub?.(book.id) : undefined
  if (format === 'pdf') {
    const { PdfiumDoc } = await import('../../services/pdfium')
    const { storedPdfData } = await import('../../services/pdfSource')
    const pdf = await PdfiumDoc.open(await storedPdfData(storage, book))
    return {
      count: pdf.pages.length, unit: 'page',
      read: async index => pdf.pageText(index),
      close: () => pdf.close(),
    }
  }
  const { makeFoliateBook, storedEpub } = await import('../../services/foliateBook')
  const text = format === 'txt' || format === 'md' || format === 'html'
  const file = format === 'epub' ? await storedEpub(storage, book) : text
    ? new File([cached ?? (await (await import('../../services/textToEpub')).convertToEpub(await storage.getBookFile(book.id), book.fileName, format)).epub], 'text.epub')
    : new File([await storage.getBookFile(book.id)], book.fileName)
  const fb = await makeFoliateBook(file)
  return {
    count: fb.sections.length, unit: 'section',
    async read(index) {
      const doc: Document | undefined = await fb.sections[index]?.createDocument?.()
      if (!doc) return ''
      doc.querySelectorAll('script,style,noscript,template').forEach(el => el.remove())
      const root = doc.body ?? doc.documentElement
      for (const block of root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,br,li,td,pre')) block.after('\n')
      return root.textContent ?? ''
    },
    close: () => fb.destroy?.(),
  }
}

export interface Passage {
  unit: 'page' | 'section'
  number: number
  offset: number
  text: string
}

// One document open at a time. Paginate large chapters by character, and long searches by section.
export async function readPassages(storage: LibraryStorage, book: BookMeta, query: string, start: number, offset: number, signal: AbortSignal) {
  if (book.cloudHash) return { error: 'cloud_only' }
  if (['cbz', 'cbr', 'djvu'].includes(book.format)) return { error: 'no_text_reader' }
  const source = await openText(storage, book)
  try {
    const passages: Passage[] = []
    const needle = query.toLowerCase()
    const end = Math.min(source.count, start - 1 + (needle ? 100 : 12))
    let missed = 0
    for (let i = start - 1; i < end; i++) {
      if (signal.aborted) throw new DOMException('Stopped', 'AbortError')
      if (i % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0))
      let value: string
      try { value = (await source.read(i)).replace(/\s+/g, ' ').trim() } catch { missed++; continue }
      let pos = i === start - 1 ? offset : 0
      const lower = needle ? value.toLowerCase() : ''
      while (pos < value.length) {
        const hit = needle ? lower.indexOf(needle, pos) : pos
        if (hit < 0) break
        const at = needle ? Math.max(pos, hit - 160) : pos
        const text = value.slice(at, at + (needle ? 420 : 650))
        passages.push({ unit: source.unit, number: i + 1, offset: at, text })
        pos = at + text.length
        if (passages.length >= (needle ? 4 : 3)) {
          const next = pos < value.length ? { start: i + 1, offset: pos } : i + 1 < source.count ? { start: i + 2 } : null
          return { count: source.count, missed, passages, next }
        }
      }
    }
    return { count: source.count, missed, passages, next: end < source.count ? { start: end + 1 } : null }
  } finally { source.close() }
}
