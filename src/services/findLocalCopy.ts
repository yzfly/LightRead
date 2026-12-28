import type { LibraryStorage } from '../storage/types'
import { detectFormat } from './format'
import { sha256Blob } from './sync/hash'

// Match only OS opens. Importing from the library still creates a separate copy.
export async function findLocalCopy(storage: LibraryStorage, file: File) {
  const format = detectFormat(file.name)
  const candidates = (await storage.listBooks())
    .filter(book => !book.cloudHash && book.format === format)
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.addedAt - a.addedAt)
  let digest: string | undefined
  // Limit outstanding native calls on large shelves. Only hash plausible matches.
  for (let i = 0; i < candidates.length; i += 8) {
    const batch = candidates.slice(i, i + 8)
    const sizes = await Promise.all(batch.map(b => storage.getBookFileSize?.(b.id).catch(() => undefined)))
    for (const [index, book] of batch.entries()) {
      if (storage.getBookFileSize && sizes[index] !== file.size) continue
      digest ??= await sha256Blob(file)
      try {
        const hash = storage.hashBookFile
          ? await storage.hashBookFile(book.id)
          : await sha256Blob(await storage.getBookFile(book.id))
        if (hash === digest) return book
      } catch {
        // A missing or unreadable library copy must not prevent opening the original.
      }
    }
  }
}
