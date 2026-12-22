import { t } from '../i18n'
import { FOLDER_MAX_FILES, type FolderScan } from './folderSource'
import { restoreBookFile } from './importName'

// 手机每次只展开一本。中央目录声明的长度和实际写出的字节数都要校验。
export const ZIP_BOOK_LIMIT_MB = 256

function safePath(path: string) {
  return !/^[a-z]:/i.test(path) && path.split('/').every(s => s && s !== '.' && s !== '..' && !/[\x00-\x1f]/.test(s))
}

async function appendArchive(scan: FolderScan, file: File, prefix: string, signal: AbortSignal) {
  const { BlobReader, ZipReader } = await import('foliate-js/vendor/zip.js')
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  let visited = 0
  try {
    for await (const entry of reader.getEntriesGenerator()) {
      if (signal.aborted) return
      if (++visited > FOLDER_MAX_FILES || scan.entries.length >= FOLDER_MAX_FILES) {
        scan.truncated = true
        break
      }
      const path = prefix + entry.filename.replaceAll('\\', '/')
      if (entry.directory || !safePath(path)) continue
      const name = path.split('/').at(-1)!
      const size = entry.uncompressedSize
      scan.entries.push({ path, name, size, async load() {
        if (size > ZIP_BOOK_LIMIT_MB * 1048576) throw new Error(t('bulk.tooLarge', { mb: ZIP_BOOK_LIMIT_MB }))
        if (entry.encrypted) throw new Error(t('bulk.encrypted'))
        const parts: BlobPart[] = []
        let written = 0
        try {
          await entry.getData(new WritableStream<Uint8Array>({
            write(chunk) {
              written += chunk.byteLength
              if (written > size || written > ZIP_BOOK_LIMIT_MB * 1048576) throw new Error()
              parts.push(chunk.slice())
            },
          }), { checkSignature: true })
          if (written !== size) throw new Error()
          return new File(parts, name)
        } catch {
          throw new Error(t('bulk.badZip'))
        }
      } })
    }
  } finally {
    await reader.close()
  }
}

/** 系统文件选择器返回的文件只读文件头，ZIP 在预览阶段只列目录。 */
export async function scanBulkFiles(files: File[], signal: AbortSignal): Promise<FolderScan> {
  const scan: FolderScan = { entries: [], name: '', truncated: false }
  if (files.length > FOLDER_MAX_FILES) scan.truncated = true
  for (const original of files.slice(0, FOLDER_MAX_FILES)) {
    if (signal.aborted) break
    if (scan.entries.length >= FOLDER_MAX_FILES) { scan.truncated = true; break }
    if (/\.okf\.zip$/i.test(original.name)) {
      if (files.length === 1) throw new Error(t('bulk.backup'))
      scan.unreadable ??= []
      scan.unreadable.push(original.name)
      continue
    }
    const start = scan.entries.length
    try {
      const file = await restoreBookFile(original)
      if (/\.zip$/i.test(file.name) && !/\.fb2\.zip$/i.test(file.name)) {
        const folder = file.name.slice(0, -4)
        if (files.length === 1) scan.name = folder
        await appendArchive(scan, file, files.length > 1 ? folder + '/' : '', signal)
      } else {
        scan.entries.push({ name: file.name, path: file.name, size: file.size, file })
      }
    } catch {
      scan.entries.length = start
      if (files.length === 1) {
        throw new Error(t(/\.zip$/i.test(original.name) ? 'bulk.badZip' : 'bulk.skipped'))
      }
      scan.unreadable ??= []
      scan.unreadable.push(original.name)
    }
  }
  return scan
}
