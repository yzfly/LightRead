import { detectFormat } from './format.ts'

// 只修正库内副本。不能只凭 ZIP 头把压缩包当成 EPUB。
export function restoredBookName(name: string, bytes: Uint8Array): string {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024))
  let ext: string
  if (/^%PDF-\d\.\d/.test(head)) ext = 'pdf'
  else if (head.startsWith('PK\x03\x04') && head.slice(30, 38) === 'mimetype'
    && head.slice(38 + bytes[28] + 256 * bytes[29]).startsWith('application/epub+zip')) ext = 'epub'
  else if (head.slice(60, 68) === 'BOOKMOBI') ext = 'mobi'
  else if (/^AT&TFORM....DJV[UM]/s.test(head)) ext = 'djvu'
  else return name
  const current = detectFormat(name)
  if (current === ext || (ext === 'mobi' && (current === 'azw' || current === 'azw3'))) return name
  const stem = name.trim().replace(/\.(?:bin|dat|file|zip|txt|pdf|epub|epup|mobi|djvu)$/i, '')
    .replace(new RegExp('\\.' + ext + '(?=\\s*(?:[（(]\\d+[）)])?$)', 'i'), '').trim()
  return (stem || 'book') + '.' + ext
}

export async function restoreBookFile(file: File): Promise<File> {
  const name = restoredBookName(file.name, new Uint8Array(await file.slice(0, 1024).arrayBuffer()))
  return name === file.name ? file : new File([file], name, { lastModified: file.lastModified })
}
