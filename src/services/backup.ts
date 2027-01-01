/**
 * LightRead 藏书交换包。
 *
 * 当前导出是符合 OKF v0.1 的开放知识包；导入仍兼容早期 JSON v1/v2 备份。
 * 开放 Profile 见 docs/library-okf-profile.md。
 */
import { logged } from './featureLog.ts'
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate'
import { parseDocument, stringify } from 'yaml'
import {
  getLibraryRoot,
  getStorage,
  newId,
  type AnnotationRec,
  type BooklistWantedRec,
  type BookFormat,
  type BookMeta,
  type CatalogSourceRec,
  type NewBookMeta,
} from '../storage'
import { importReadingLogRows, listReadingLog, normalizeRow, rowKey, type ReadingLogRow } from './readingLog.ts'
import { t } from '../i18n'

const LEGACY_JSON_FORMAT = 'org.lightread.library'
/** 每日阅读记录, 放在包根目录 (OKF 解析只看 .md, 不受影响); 旧包没有此文件 */
const READING_LOG_PATH = 'reading-log.json'
const READING_LOG_FORMAT = 'org.lightread.reading-log'
const LEGACY_JSON_VERSION = 2
/** 书单 (含待找条目), 放在包根目录; 旧包没有此文件. 见 docs/booklists.md */
const BOOKLISTS_PATH = 'booklists.json'
const BOOKLISTS_FORMAT = 'org.lightread.booklists'
export const LIBRARY_ARCHIVE_EXTENSION = '.okf.zip'
export const OKF_VERSION = '0.1'
export const LIBRARY_OKF_PROFILE =
  'https://github.com/yzfly/LightRead/blob/main/docs/library-okf-profile.md#profile-version-10'

interface AssetDescriptor {
  path: string
  mediaType: string
  byteLength: number
  sha256: string
}

/** Optional producer cache beside the authoritative OKF index.md. */
interface CompatibilityManifest {
  format: typeof LEGACY_JSON_FORMAT
  version: typeof LEGACY_JSON_VERSION
  exportedAt: string
  generator: { name: 'LightRead'; version: string }
  books: Array<BookMeta & {
    content: AssetDescriptor
    cover?: AssetDescriptor
  }>
  annotations: AnnotationRec[]
  sources: Array<Omit<CatalogSourceRec, 'username' | 'password'>>
}

interface RestorableAsset {
  path: string
  mediaType?: string
  byteLength?: number
  sha256?: string
}

interface RestorableBook {
  meta: BookMeta
  content: RestorableAsset
  cover?: RestorableAsset
}

interface RestorableManifest {
  version: 1 | 2 | 'okf-0.1'
  books: RestorableBook[]
  annotations: AnnotationRec[]
  sources: CatalogSourceRec[]
}

const BOOK_FORMATS = new Set<BookFormat>([
  'epub', 'mobi', 'azw3', 'azw', 'fb2', 'fbz',
  'cbz', 'cbr', 'djvu', 'pdf', 'txt', 'html', 'md',
])

const MEDIA_TYPES: Record<BookFormat, string> = {
  epub: 'application/epub+zip',
  mobi: 'application/x-mobipocket-ebook',
  azw3: 'application/vnd.amazon.mobi8-ebook',
  azw: 'application/vnd.amazon.ebook',
  fb2: 'application/x-fictionbook+xml',
  fbz: 'application/x-fictionbook+zip',
  cbz: 'application/vnd.comicbook+zip',
  cbr: 'application/vnd.comicbook-rar',
  djvu: 'image/vnd.djvu',
  pdf: 'application/pdf',
  txt: 'text/plain',
  html: 'text/html',
  md: 'text/markdown',
}

function contentSuffix(format: BookFormat): string {
  return format === 'fbz' ? '.fb2.zip' : `.${format}`
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return [...new Uint8Array(digest)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
}

async function describeAsset(
  path: string,
  mediaType: string,
  bytes: Uint8Array,
): Promise<AssetDescriptor> {
  return {
    path,
    mediaType,
    byteLength: bytes.byteLength,
    sha256: await sha256(bytes),
  }
}

function archiveError(message: string): never {
  throw new Error(t('backup.invalid', { msg: message }))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter(item => typeof item === 'string')
  return typeof value === 'string' && value ? [value] : []
}

function toIso(value?: number): string | undefined {
  return value === undefined ? undefined : new Date(value).toISOString()
}

function toTimestamp(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return fallback
}

function compactRecord(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined))
}

function okfDocument(frontmatter: Record<string, unknown>, body: string): Uint8Array {
  const yaml = stringify(compactRecord(frontmatter), { lineWidth: 0 }).trimEnd()
  return strToU8(`---\n${yaml}\n---\n\n${body.trim()}\n`)
}

function readOkfDocument(
  bytes: Uint8Array,
  path: string,
  frontmatterOptional = false,
): { frontmatter: Record<string, unknown>; body: string } {
  const text = strFromU8(bytes).replace(/\r\n/g, '\n')
  if (!text.startsWith('---\n')) {
    if (frontmatterOptional) return { frontmatter: {}, body: text }
    archiveError(`${path} 缺少 YAML frontmatter`)
  }
  const end = text.indexOf('\n---\n', 4)
  if (end < 0) archiveError(`${path} 的 YAML frontmatter 未闭合`)
  const document = parseDocument(text.slice(4, end), { prettyErrors: false })
  if (document.errors.length) archiveError(`${path} 的 YAML frontmatter 无法解析`)
  const frontmatter = document.toJS({ maxAliasCount: 20 }) as unknown
  if (!isRecord(frontmatter)) archiveError(`${path} 的 YAML frontmatter 必须是对象`)
  return { frontmatter, body: text.slice(end + 5) }
}

function normalizeBundlePath(value: string): string {
  const clean = value.split(/[?#]/, 1)[0].replace(/^\/+/, '')
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) archiveError(`不支持外部资源 ${value}`)
  const parts: string[] = []
  for (const part of clean.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) archiveError(`资源路径越界 ${value}`)
      parts.pop()
    } else {
      parts.push(part)
    }
  }
  if (!parts.length) archiveError(`资源路径无效 ${value}`)
  return parts.join('/')
}

function resolveConceptResource(conceptPath: string, value: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) archiveError(`不支持外部资源 ${value}`)
  if (value.startsWith('/')) return normalizeBundlePath(value)
  const directory = conceptPath.includes('/')
    ? conceptPath.slice(0, conceptPath.lastIndexOf('/') + 1)
    : ''
  return normalizeBundlePath(directory + value)
}

function formatFromPath(path: string): BookFormat | undefined {
  const lower = path.toLowerCase()
  if (lower.endsWith('.fb2.zip')) return 'fbz'
  const extension = lower.split('.').pop()
  return extension && BOOK_FORMATS.has(extension as BookFormat)
    ? extension as BookFormat
    : undefined
}

function assetToOkf(
  asset: AssetDescriptor,
  name: string,
  format?: BookFormat,
): Record<string, unknown> {
  return compactRecord({
    path: asset.path,
    name,
    format,
    media_type: asset.mediaType,
    byte_length: asset.byteLength,
    sha256: asset.sha256,
  })
}

function parseOkfAsset(
  value: unknown,
  conceptPath: string,
  label: string,
  fallbackResource?: string,
): RestorableAsset {
  const record = optionalRecord(value)
  const declaredPath = optionalString(record?.path)
  const path = declaredPath
    ? normalizeBundlePath(declaredPath)
    : fallbackResource
      ? resolveConceptResource(conceptPath, fallbackResource)
      : archiveError(`${label}.path 缺失`)
  const byteLength = optionalNumber(record?.byte_length ?? record?.byteLength)
  const digest = optionalString(record?.sha256)?.toLowerCase()
  if (digest && !/^[0-9a-f]{64}$/.test(digest)) archiveError(`${label}.sha256 无效`)
  return {
    path,
    mediaType: optionalString(record?.media_type ?? record?.mediaType),
    byteLength,
    sha256: digest,
  }
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function markdownQuote(value: string): string {
  return value.split(/\r?\n/).map(line => `> ${line}`).join('\n')
}

function markdownLabel(value: string): string {
  return value.replace(/([\\[\]])/g, '\\$1')
}

/** 只接受存储层明确支持的字段，避免把包中的任意键写入数据库。 */
function parseBookMeta(value: unknown, index: number): BookMeta {
  if (!isRecord(value)) archiveError(`books[${index}] 不是对象`)
  const requiredStrings = ['id', 'title', 'format', 'fileName'] as const
  for (const key of requiredStrings) {
    if (typeof value[key] !== 'string' || !value[key]) {
      archiveError(`books[${index}].${key} 缺失`)
    }
  }
  if (typeof value.author !== 'string') {
    archiveError(`books[${index}].author 缺失`)
  }
  if (!BOOK_FORMATS.has(value.format as BookFormat)) {
    archiveError(`books[${index}].format 不受支持`)
  }
  if (!Array.isArray(value.tags) || !value.tags.every(tag => typeof tag === 'string')) {
    archiveError(`books[${index}].tags 必须是字符串数组`)
  }
  if (typeof value.addedAt !== 'number' || !Number.isFinite(value.addedAt)) {
    archiveError(`books[${index}].addedAt 缺失`)
  }

  return {
    id: value.id as string,
    title: value.title as string,
    author: value.author as string,
    format: value.format as BookFormat,
    fileName: value.fileName as string,
    description: optionalString(value.description),
    language: optionalString(value.language),
    tags: [...value.tags] as string[],
    addedAt: value.addedAt,
    lastReadAt: optionalNumber(value.lastReadAt),
    location: optionalString(value.location),
    progress: optionalNumber(value.progress),
    source: optionalString(value.source),
    hasCover: Boolean(value.hasCover),
    readingSeconds: optionalNumber(value.readingSeconds),
    pinnedAt: optionalNumber(value.pinnedAt),
    kind: value.kind === 'paper' ? 'paper' : 'book',
  }
}

function parseAsset(value: unknown, label: string, checksummed: boolean): RestorableAsset {
  if (!isRecord(value) || typeof value.path !== 'string' || !value.path) {
    archiveError(`${label}.path 缺失`)
  }
  if (checksummed) {
    if (typeof value.mediaType !== 'string' || !value.mediaType) {
      archiveError(`${label}.mediaType 缺失`)
    }
    if (typeof value.byteLength !== 'number' || value.byteLength < 0) {
      archiveError(`${label}.byteLength 无效`)
    }
    if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(value.sha256)) {
      archiveError(`${label}.sha256 无效`)
    }
  }
  return {
    path: value.path,
    mediaType: optionalString(value.mediaType),
    byteLength: optionalNumber(value.byteLength),
    sha256: optionalString(value.sha256)?.toLowerCase(),
  }
}

function parseAnnotations(value: unknown): AnnotationRec[] {
  if (!Array.isArray(value)) archiveError('annotations 必须是数组')
  return value.map((item, index) => {
    if (!isRecord(item)
      || typeof item.id !== 'string'
      || typeof item.bookId !== 'string'
      || typeof item.cfi !== 'string'
      || typeof item.text !== 'string'
      || typeof item.color !== 'string'
      || typeof item.createdAt !== 'number') {
      archiveError(`annotations[${index}] 字段不完整`)
    }
    return {
      id: item.id,
      bookId: item.bookId,
      kind: item.kind === 'bookmark' ? 'bookmark' : 'highlight',
      cfi: item.cfi,
      text: item.text,
      note: optionalString(item.note),
      color: item.color,
      createdAt: item.createdAt,
    }
  })
}

function parseSources(value: unknown, allowCredentials: boolean): CatalogSourceRec[] {
  if (!Array.isArray(value)) archiveError('sources 必须是数组')
  return value.map((item, index) => {
    if (!isRecord(item)
      || typeof item.id !== 'string'
      || typeof item.title !== 'string'
      || typeof item.url !== 'string'
      || typeof item.addedAt !== 'number') {
      archiveError(`sources[${index}] 字段不完整`)
    }
    return {
      id: item.id,
      title: item.title,
      url: item.url,
      kind: item.kind === 'arxiv' ? 'arxiv' : 'opds',
      builtin: Boolean(item.builtin),
      addedAt: item.addedAt,
      // v1 可能含有凭据，为保持旧备份可恢复而继续接受；v2 永不生成它们。
      username: allowCredentials ? optionalString(item.username) : undefined,
      password: allowCredentials ? optionalString(item.password) : undefined,
    }
  })
}

function parseManifest(raw: Uint8Array): RestorableManifest {
  let value: unknown
  try {
    value = JSON.parse(strFromU8(raw))
  } catch {
    archiveError('manifest.json 不是有效 JSON')
  }
  if (!isRecord(value)) archiveError('manifest.json 顶层必须是对象')

  if (value.format === LEGACY_JSON_FORMAT) {
    if (value.version !== LEGACY_JSON_VERSION) {
      archiveError(`不支持的格式版本 ${String(value.version)}`)
    }
    if (!Array.isArray(value.books)) archiveError('books 必须是数组')
    const books = value.books.map((item, index) => {
      const meta = parseBookMeta(item, index)
      const record = item as Record<string, unknown>
      return {
        meta,
        content: parseAsset(record.content, `books[${index}].content`, true),
        cover: record.cover == null
          ? undefined
          : parseAsset(record.cover, `books[${index}].cover`, true),
      }
    })
    return {
      version: 2,
      books,
      annotations: parseAnnotations(value.annotations),
      sources: parseSources(value.sources, false),
    }
  }

  if (value.app === 'lightread' && value.version === 1) {
    if (!Array.isArray(value.books)) archiveError('books 必须是数组')
    const books = value.books.map((item, index) => {
      const meta = parseBookMeta(item, index)
      const record = item as Record<string, unknown>
      if (typeof record.fileEntry !== 'string' || !record.fileEntry) {
        archiveError(`books[${index}].fileEntry 缺失`)
      }
      return {
        meta,
        content: { path: record.fileEntry as string },
        cover: typeof record.coverEntry === 'string'
          ? { path: record.coverEntry, mediaType: 'image/jpeg' }
          : undefined,
      }
    })
    return {
      version: 1,
      books,
      annotations: parseAnnotations(value.annotations),
      sources: parseSources(value.sources, true),
    }
  }

  archiveError('不是 LightRead 藏书包')
}

/**
 * 导入开放 OKF bundle。LightRead Profile 字段可完整恢复；其他生产者只要提供
 * Book/Publication concept 和本地 file/resource，也能以通用元数据导入。
 */
function parseOkfBundle(entries: Record<string, Uint8Array>): RestorableManifest {
  const rootIndex = entries['index.md']
  if (rootIndex) {
    const { frontmatter } = readOkfDocument(rootIndex, 'index.md', true)
    const declared = optionalString(frontmatter.okf_version)
    if (declared && declared !== OKF_VERSION) {
      archiveError(`暂不支持 OKF ${declared}`)
    }
  }

  const books: RestorableBook[] = []
  const annotations: AnnotationRec[] = []
  const sources: CatalogSourceRec[] = []
  const conceptEntries = Object.entries(entries)
    .filter(([path]) => path.endsWith('.md'))
    .filter(([path]) => !['index.md', 'log.md'].includes(path.split('/').pop() ?? ''))

  for (const [conceptPath, bytes] of conceptEntries) {
    const { frontmatter } = readOkfDocument(bytes, conceptPath)
    const type = optionalString(frontmatter.type)
    if (!type) archiveError(`${conceptPath} 缺少 OKF 必需字段 type`)
    const entity = optionalString(frontmatter.entity)?.toLowerCase()
    const typeLower = type.toLowerCase()

    if (entity === 'catalog' || typeLower.includes('catalog')) {
      const resource = optionalString(frontmatter.url ?? frontmatter.resource)
      if (!resource) continue
      sources.push({
        id: optionalString(frontmatter.id) ?? conceptPath,
        title: optionalString(frontmatter.title) ?? resource,
        url: resource,
        kind: frontmatter.catalog_kind === 'arxiv' ? 'arxiv' : 'opds',
        builtin: false,
        addedAt: toTimestamp(frontmatter.added_at ?? frontmatter.timestamp, Date.now()),
      })
      continue
    }

    const fileRecord = optionalRecord(frontmatter.file)
    const looksLikeBook = entity === 'book'
      || ['book', 'publication', 'paper', 'article'].some(name => typeLower.includes(name))
      || Boolean(fileRecord)
    if (!looksLikeBook) continue

    const resource = optionalString(frontmatter.resource)
    const content = parseOkfAsset(fileRecord, conceptPath, `${conceptPath}.file`, resource)
    const declaredFormat = optionalString(fileRecord?.format)
    const format = declaredFormat && BOOK_FORMATS.has(declaredFormat as BookFormat)
      ? declaredFormat as BookFormat
      : formatFromPath(content.path)
    if (!format) archiveError(`${conceptPath} 的书籍格式不受支持`)
    const fileName = optionalString(fileRecord?.name)
      ?? content.path.split('/').pop()
      ?? `book.${format}`
    const title = optionalString(frontmatter.title)
      ?? fileName.replace(/\.[^.]+$/, '')
    const authors = stringList(frontmatter.authors ?? frontmatter.author)
    const reading = optionalRecord(frontmatter.reading_state) ?? {}
    const addedAt = toTimestamp(
      reading.added_at ?? frontmatter.timestamp,
      Date.now(),
    )
    const id = optionalString(frontmatter.id) ?? conceptPath
    const cover = frontmatter.cover == null
      ? undefined
      : parseOkfAsset(frontmatter.cover, conceptPath, `${conceptPath}.cover`)
    const collection = optionalString(frontmatter.collection)

    books.push({
      meta: {
        id,
        title,
        author: authors.join(', '),
        format,
        fileName,
        description: optionalString(frontmatter.description),
        language: optionalString(frontmatter.language),
        isbn: optionalString(frontmatter.isbn),
        publisher: optionalString(frontmatter.publisher),
        publishedAt: optionalString(frontmatter.published_at),
        doubanRating: optionalNumber(frontmatter.douban_rating),
        tags: stringList(frontmatter.tags),
        addedAt,
        lastReadAt: reading.last_read_at == null
          ? undefined
          : toTimestamp(reading.last_read_at, addedAt),
        location: optionalString(reading.location),
        progress: optionalNumber(reading.progress),
        source: optionalString(frontmatter.provenance),
        hasCover: Boolean(cover),
        readingSeconds: optionalNumber(reading.reading_seconds),
        pinnedAt: reading.pinned_at == null
          ? undefined
          : toTimestamp(reading.pinned_at, addedAt),
        kind: collection === 'papers' || typeLower.includes('paper') ? 'paper' : 'book',
      },
      content: {
        ...content,
        mediaType: content.mediaType ?? MEDIA_TYPES[format],
      },
      cover,
    })

    const conceptAnnotations = Array.isArray(frontmatter.annotations)
      ? frontmatter.annotations
      : []
    for (const [annotationIndex, value] of conceptAnnotations.entries()) {
      if (!isRecord(value)) continue
      annotations.push({
        id: optionalString(value.id) ?? `${id}:annotation:${annotationIndex}`,
        bookId: id,
        kind: value.type === 'bookmark' ? 'bookmark' : 'highlight',
        cfi: optionalString(value.location ?? value.cfi) ?? '',
        text: optionalString(value.text) ?? '',
        note: optionalString(value.note),
        color: optionalString(value.color) ?? 'yellow',
        createdAt: toTimestamp(value.created_at, addedAt),
      })
    }
  }

  return { version: 'okf-0.1', books, annotations, sources }
}

async function verifyAsset(
  entries: Record<string, Uint8Array>,
  asset: RestorableAsset,
  label: string,
): Promise<Uint8Array> {
  const bytes = entries[asset.path]
  if (!bytes) archiveError(`${label} 缺少文件 ${asset.path}`)
  if (asset.byteLength !== undefined && bytes.byteLength !== asset.byteLength) {
    archiveError(`${label} 长度不匹配`)
  }
  if (asset.sha256 && await sha256(bytes) !== asset.sha256) {
    archiveError(`${label} SHA-256 校验失败`)
  }
  return bytes
}

function annotationKey(annotation: Omit<AnnotationRec, 'id' | 'bookId'>): string {
  return JSON.stringify([
    annotation.kind ?? 'highlight', annotation.cfi, annotation.text,
    annotation.note ?? '', annotation.color, annotation.createdAt,
  ])
}

/** 包内一项: 内存里的字节, 或 (桌面原生导出时) 书库里的文件, 由原生层直接写进 ZIP */
type PackedEntry = Uint8Array | { rel: string }

/** 书 / 封面怎样进包: 网页版读进内存; 桌面版只登记书库路径, 由 Rust 算指纹并流式写包 */
interface AssetPacker {
  book(book: BookMeta, path: string, mediaType: string): Promise<[PackedEntry, AssetDescriptor]>
  cover(book: BookMeta, path: string): Promise<[PackedEntry, AssetDescriptor] | undefined>
}

const memoryPacker = (storage: Awaited<ReturnType<typeof getStorage>>): AssetPacker => ({
  async book(book, path, mediaType) {
    const bytes = new Uint8Array(await (await storage.getBookFile(book.id)).arrayBuffer())
    return [bytes, await describeAsset(path, mediaType, bytes)]
  },
  async cover(book, path) {
    const coverUrl = await storage.getCoverUrl(book.id)
    if (!coverUrl) return undefined
    const coverBlob = await (await fetch(coverUrl)).blob()
    const bytes = new Uint8Array(await coverBlob.arrayBuffer())
    return [bytes, await describeAsset(path, coverBlob.type || 'image/jpeg', bytes)]
  },
})

/** 桌面原生打包: 书 / 封面不进 WebView, 只在原生层读一遍算 SHA-256 (写包时再读一遍) */
function nativePacker(storage: Awaited<ReturnType<typeof getStorage>>, root: string): AssetPacker {
  const describe = async (path: string, mediaType: string, rel: string): Promise<[PackedEntry, AssetDescriptor]> => {
    const { invoke } = await import('@tauri-apps/api/core')
    const [digest] = await invoke<Array<{ size: number; sha256: string }>>('library_files_describe', { root, rels: [rel] })
    return [{ rel }, { path, mediaType, byteLength: digest.size, sha256: digest.sha256 }]
  }
  return {
    async book(book, path, mediaType) {
      const ref = await storage.getBookFileRef?.(book.id)
      if (!ref) throw new Error('书籍不存在')
      return describe(path, mediaType, ref.rel)
    },
    // 封面路径与 storage/tauri.ts 的 coverPath 一致
    cover: async (book, path) => (book.hasCover ? describe(path, 'image/jpeg', `covers/${book.id}.jpg`) : undefined),
  }
}

/** 导出藏书包 (网页 / App): 整包在内存里打好, 交给浏览器下载 */
export function exportBackup(onProgress?: (msg: string) => void): Promise<Blob> {
  return logged('backup', 'export', {}, () => exportBackupNow(onProgress), b => ({ kb: Math.round(b.size / 1024) }))
}

async function exportBackupNow(onProgress?: (msg: string) => void): Promise<Blob> {
  const storage = await getStorage()
  const entries = await buildBackupEntries(storage, memoryPacker(storage), onProgress)
  // 书籍文件通常已压缩，容器使用 store 模式，优先速度并避免无意义的重复压缩。
  const zipped = zipSync(entries as Record<string, Uint8Array>, { level: 0 })
  return new Blob([zipped.buffer as ArrayBuffer], {
    type: 'application/zip',
  })
}

/**
 * 桌面版导出藏书包到 `dest` (绝对路径): 清单在前端生成, 书和封面由原生层流式写进 ZIP,
 * 不受 WebView 内存限制 (src-tauri/src/backup_zip.rs)。包的内容与 exportBackup 相同。
 */
export function exportBackupToFile(dest: string, onProgress?: (msg: string) => void): Promise<void> {
  return logged('backup', 'export', {}, () => exportBackupToFileNow(dest, onProgress))
}

async function exportBackupToFileNow(dest: string, onProgress?: (msg: string) => void): Promise<void> {
  const storage = await getStorage()
  const root = getLibraryRoot().replace(/\/+$/, '')
  const entries = await buildBackupEntries(storage, nativePacker(storage, root), onProgress)
  const { invoke, Channel } = await import('@tauri-apps/api/core')
  const progress = new Channel<{ done: number; total: number }>()
  progress.onmessage = p => onProgress?.(t('backup.writing', { done: p.done, total: p.total }))
  await invoke('backup_write_zip', {
    root,
    dest,
    // 除书 / 封面外都是 UTF-8 文本 (清单、说明、JSON)
    entries: Object.entries(entries).map(([path, entry]) =>
      entry instanceof Uint8Array ? { path, text: strFromU8(entry) } : { path, rel: entry.rel }),
    onProgress: progress,
  })
}

async function buildBackupEntries(
  storage: Awaited<ReturnType<typeof getStorage>>,
  packer: AssetPacker,
  onProgress?: (msg: string) => void,
): Promise<Record<string, PackedEntry>> {
  // 文件还在云端的书 (打开时下载) 不进包: 包里每本书都要有文件才能还原, 它们的记录仍在同步端
  const books = (await storage.listBooks()).filter(book => !book.cloudHash)
  const entries: Record<string, PackedEntry> = {}
  const bookIndex: string[] = []
  const exportedAt = new Date().toISOString()
  const compatibilityManifest: CompatibilityManifest = {
    format: LEGACY_JSON_FORMAT,
    version: LEGACY_JSON_VERSION,
    exportedAt,
    generator: { name: 'LightRead', version: __APP_VERSION__ },
    books: [],
    annotations: [],
    sources: [],
  }

  for (const [index, book] of books.entries()) {
    onProgress?.(t('backup.packing', { title: book.title, n: index + 1, total: books.length }))
    const contentPath = `assets/books/${book.id}/content${contentSuffix(book.format)}`
    const [fileEntry, content] = await packer.book(book, contentPath, MEDIA_TYPES[book.format])
    entries[contentPath] = fileEntry

    let cover: AssetDescriptor | undefined
    const coverPath = `assets/books/${book.id}/cover.jpg`
    const packedCover = await packer.cover(book, coverPath)
    if (packedCover) {
      entries[coverPath] = packedCover[0]
      cover = packedCover[1]
    }

    const annotations = await storage.listAnnotations(book.id)
    compatibilityManifest.books.push({
      ...book,
      hasCover: Boolean(cover),
      content,
      cover,
    })
    compatibilityManifest.annotations.push(...annotations)
    const timestamp = Math.max(book.addedAt, book.lastReadAt ?? 0, book.pinnedAt ?? 0)
    const frontmatter = compactRecord({
      type: book.kind === 'paper' ? 'Scholarly Paper' : 'Book',
      title: book.title,
      description: book.description ? oneLine(book.description) : undefined,
      resource: `../${contentPath}`,
      tags: book.tags,
      timestamp: toIso(timestamp),
      profile: LIBRARY_OKF_PROFILE,
      entity: 'book',
      id: book.id,
      authors: book.author ? [book.author] : [],
      isbn: book.isbn,
      publisher: book.publisher,
      published_at: book.publishedAt,
      douban_rating: book.doubanRating,
      language: book.language,
      collection: book.kind === 'paper' ? 'papers' : 'books',
      provenance: book.source,
      file: assetToOkf(content, book.fileName, book.format),
      cover: cover ? assetToOkf(cover, 'cover.jpg') : undefined,
      reading_state: compactRecord({
        added_at: toIso(book.addedAt),
        last_read_at: toIso(book.lastReadAt),
        location: book.location,
        progress: book.progress,
        reading_seconds: book.readingSeconds,
        pinned_at: toIso(book.pinnedAt),
      }),
      annotations: annotations.map(annotation => compactRecord({
        id: annotation.id,
        type: annotation.kind ?? 'highlight',
        location: annotation.cfi,
        text: annotation.text,
        note: annotation.note,
        color: annotation.color,
        created_at: toIso(annotation.createdAt),
      })),
    })

    const body: string[] = [
      '# Bibliographic metadata',
      '',
      `- **Title:** ${book.title}`,
      `- **Authors:** ${book.author || 'Unknown'}`,
      `- **Language:** ${book.language || 'Unspecified'}`,
      `- **Format:** ${book.format.toUpperCase()}`,
      `- **Collection:** ${book.kind === 'paper' ? 'Papers' : 'Books'}`,
    ]
    if (book.description) body.push('', '# Description', '', book.description)
    body.push(
      '',
      '# Reading state',
      '',
      `- **Progress:** ${Math.round((book.progress ?? 0) * 100)}%`,
      `- **Reading time:** ${book.readingSeconds ?? 0} seconds`,
    )
    if (annotations.length) {
      body.push('', '# Annotations')
      for (const annotation of annotations) {
        body.push(
          '',
          `## ${annotation.kind === 'bookmark' ? 'Bookmark' : 'Highlight'} · ${toIso(annotation.createdAt)}`,
        )
        if (annotation.text) body.push('', markdownQuote(annotation.text))
        if (annotation.note) body.push('', annotation.note)
      }
    }
    body.push('', '# Resources', '', `- [Original file](../${contentPath})`)
    if (cover) body.push(`- [Cover](../${cover.path})`)

    const conceptPath = `books/${book.id}.md`
    entries[conceptPath] = okfDocument(frontmatter, body.join('\n'))
    const summary = oneLine(book.description ?? `${book.author || 'Unknown author'} · ${book.format.toUpperCase()}`)
    bookIndex.push(`* [${markdownLabel(book.title)}](${book.id}.md) - ${summary}`)
  }

  entries['books/index.md'] = strToU8(`# Books\n\n${bookIndex.join('\n') || 'No books.'}\n`)

  const catalogIndex: string[] = []
  const sources = (await storage.listSources()).filter(source => !source.builtin)
  compatibilityManifest.sources = sources.map(source => {
    const { username: _username, password: _password, ...publicSource } = source
    return publicSource
  })
  for (const source of sources) {
    const conceptPath = `catalogs/${source.id}.md`
    const frontmatter = compactRecord({
      type: source.kind === 'arxiv' ? 'Scholarly Catalog' : 'OPDS Catalog',
      title: source.title,
      description: `An open ${source.kind === 'arxiv' ? 'scholarly' : 'publication'} catalog.`,
      resource: source.url,
      tags: ['catalog', source.kind],
      timestamp: toIso(source.addedAt),
      profile: LIBRARY_OKF_PROFILE,
      entity: 'catalog',
      id: source.id,
      catalog_kind: source.kind,
      url: source.url,
      added_at: toIso(source.addedAt),
    })
    entries[conceptPath] = okfDocument(frontmatter, [
      '# Catalog',
      '',
      `- **Name:** ${source.title}`,
      `- **Protocol:** ${source.kind === 'arxiv' ? 'arXiv API' : 'OPDS'}`,
      `- **URL:** ${source.url}`,
    ].join('\n'))
    catalogIndex.push(`* [${markdownLabel(source.title)}](${source.id}.md) - ${source.url}`)
  }
  if (catalogIndex.length) {
    entries['catalogs/index.md'] = strToU8(`# Catalogs\n\n${catalogIndex.join('\n')}\n`)
  }

  onProgress?.(t('backup.compressing'))
  const rootSections = [
    '# Books',
    '',
    `* [Books](books/) - ${books.length} publication${books.length === 1 ? '' : 's'}`,
  ]
  if (sources.length) {
    rootSections.push('', '# Catalogs', '', `* [Catalogs](catalogs/) - ${sources.length} catalog${sources.length === 1 ? '' : 's'}`)
  }
  rootSections.push('', `Exported by LightRead ${__APP_VERSION__} at ${exportedAt}.`)
  entries['index.md'] = okfDocument({ okf_version: OKF_VERSION }, rootSections.join('\n'))
  entries['manifest.json'] = strToU8(JSON.stringify(compatibilityManifest, null, 2))
  try {
    const rows = await listReadingLog()
    if (rows.length) {
      entries[READING_LOG_PATH] = strToU8(JSON.stringify({ format: READING_LOG_FORMAT, version: 1, rows }))
    }
  } catch (err) {
    // 阅读记录是附加数据, 读不出不影响藏书包
    console.warn('[backup] reading log export failed', err)
  }
  try {
    const lists = await storage.listBooklists()
    if (lists.length) {
      const wanted = await storage.listBooklistWanted()
      const exported = []
      for (const list of lists) {
        exported.push({
          id: list.id,
          name: list.name,
          createdAt: list.createdAt,
          series: list.series,
          items: await storage.listBooklistItems(list.id),
          wanted: wanted.filter(entry => entry.booklistId === list.id),
        })
      }
      entries[BOOKLISTS_PATH] = strToU8(JSON.stringify({ format: BOOKLISTS_FORMAT, version: 1, lists: exported }))
    }
  } catch (err) {
    console.warn('[backup] booklists export failed', err)
  }
  return entries
}

/** 包的读取方式: 网页版整包解压在内存; 桌面版只取文本项, 书由原生层校验并解到书库 */
interface ArchiveSource {
  /** 清单 / 概念文档 / JSON 等文本项 (网页版是全部项) */
  entries: Record<string, Uint8Array>
  /** 写入前校验全部书与封面, 任何一项不通过就抛错 */
  verifyAll(books: RestorableBook[]): Promise<void>
  /** 恢复一本书, 返回新 id */
  addBook(book: RestorableBook, meta: NewBookMeta): Promise<string>
}

type LibraryStorage = Awaited<ReturnType<typeof getStorage>>

function memoryArchive(storage: LibraryStorage, entries: Record<string, Uint8Array>): ArchiveSource {
  const payloads = new Map<RestorableBook, { content: Uint8Array; cover?: Uint8Array }>()
  return {
    entries,
    async verifyAll(books) {
      for (const [index, book] of books.entries()) {
        const content = await verifyAsset(entries, book.content, `books[${index}].content`)
        const cover = book.cover
          ? await verifyAsset(entries, book.cover, `books[${index}].cover`)
          : undefined
        payloads.set(book, { content, cover })
      }
    },
    async addBook(book, meta) {
      const payload = payloads.get(book)!
      const blob = new Blob([new Uint8Array(payload.content)], {
        type: book.content.mediaType || MEDIA_TYPES[book.meta.format],
      })
      const cover = payload.cover
        ? new Blob([new Uint8Array(payload.cover)], {
          type: book.cover?.mediaType || 'image/jpeg',
        })
        : undefined
      return storage.addBook(meta, blob, cover)
    },
  }
}

async function nativeArchive(storage: LibraryStorage, src: string): Promise<ArchiveSource> {
  const { invoke } = await import('@tauri-apps/api/core')
  const root = getLibraryRoot().replace(/\/+$/, '')
  const index = await invoke<{ texts: Record<string, string> }>('backup_open', { src })
  const entries = Object.fromEntries(Object.entries(index.texts).map(([path, text]) => [path, strToU8(text)]))
  return {
    entries,
    async verifyAll(books) {
      const checks: Array<RestorableAsset & { label: string }> = []
      for (const [index, book] of books.entries()) {
        checks.push({ ...book.content, label: `books[${index}].content` })
        if (book.cover) checks.push({ ...book.cover, label: `books[${index}].cover` })
      }
      const results = await invoke<string[]>('backup_verify', {
        src,
        checks: checks.map(({ path, byteLength, sha256 }) => ({ path, byteLength, sha256 })),
      })
      results.forEach((result, i) => {
        const { label, path } = checks[i]
        if (result === 'missing') archiveError(`${label} 缺少文件 ${path}`)
        if (result === 'size') archiveError(`${label} 长度不匹配`)
        if (result === 'sha256') archiveError(`${label} SHA-256 校验失败`)
        if (result) archiveError(`${label} ${result}`)
      })
    },
    async addBook(book, meta) {
      if (!storage.stageBookFile || !storage.addBookFromStaged) throw new Error('当前存储不支持原生导入')
      const staged = await storage.stageBookFile(`restore-${newId()}`)
      try {
        await invoke('backup_extract', { src, path: book.content.path, root, rel: staged.rel })
        const cover = book.cover
          ? new Blob([await invoke<ArrayBuffer>('backup_read_entry', { src, path: book.cover.path })], {
            type: book.cover.mediaType || 'image/jpeg',
          })
          : undefined
        return await storage.addBookFromStaged(meta, staged, cover)
      } catch (err) {
        await storage.discardStaged?.(staged).catch(() => { /* 暂存文件可能没建成 */ })
        throw err
      }
    },
  }
}

/** 导入藏书包 (网页 / App): 整包读进内存解压 */
export function importBackup(file: File, onProgress?: (msg: string) => void): Promise<{ books: number; annotations: number; sources: number }> {
  return logged('backup', 'import', {}, () => importBackupNow(file, onProgress), r => ({ ...r }))
}

async function importBackupNow(
  file: File,
  onProgress?: (msg: string) => void,
): Promise<{ books: number; annotations: number; sources: number }> {
  const storage = await getStorage()
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()))
  return restoreBackup(storage, memoryArchive(storage, entries), onProgress)
}

/**
 * 桌面版从 `src` (绝对路径) 导入藏书包: 只有清单等文本进 WebView, 书在原生层校验 SHA-256 后
 * 直接解到书库 (src-tauri/src/backup_zip.rs)。结果与 importBackup 相同。
 */
export function importBackupFromFile(src: string, onProgress?: (msg: string) => void): Promise<{ books: number; annotations: number; sources: number }> {
  return logged('backup', 'import', {}, () => importBackupFromFileNow(src, onProgress), r => ({ ...r }))
}

async function importBackupFromFileNow(
  src: string,
  onProgress?: (msg: string) => void,
): Promise<{ books: number; annotations: number; sources: number }> {
  const storage = await getStorage()
  return restoreBackup(storage, await nativeArchive(storage, src), onProgress)
}

async function restoreBackup(
  storage: LibraryStorage,
  archive: ArchiveSource,
  onProgress?: (msg: string) => void,
): Promise<{ books: number; annotations: number; sources: number }> {
  const { entries } = archive
  const manifest = entries['index.md']
    ? parseOkfBundle(entries)
    : entries['manifest.json']
      ? parseManifest(entries['manifest.json'])
      : archiveError('缺少 OKF index.md 或旧版 manifest.json')

  // 在写入任何数据前验证所有载荷，防止损坏的包只恢复一半。
  onProgress?.(t('backup.verifying'))
  await archive.verifyAll(manifest.books)

  const existing = await storage.listBooks()
  const existingByKey = new Map(existing.map(book => [
    `${book.title}::${book.fileName}`,
    book.id,
  ]))
  const idMap = new Map<string, string>()
  let bookCount = 0

  for (const [index, book] of manifest.books.entries()) {
    onProgress?.(t('backup.restoring', { title: book.meta.title, n: index + 1, total: manifest.books.length }))
    const duplicateId = existingByKey.get(`${book.meta.title}::${book.meta.fileName}`)
    if (duplicateId) {
      idMap.set(book.meta.id, duplicateId)
      continue
    }

    const { id: _oldId, hasCover: _hasCover, ...meta } = book.meta
    const newId = await archive.addBook(book, meta)
    idMap.set(book.meta.id, newId)
    existingByKey.set(`${book.meta.title}::${book.meta.fileName}`, newId)
    bookCount++
  }

  // 已存在的书也可补齐缺失标注；用内容指纹保证重复导入幂等。
  const annotationKeys = new Map<string, Set<string>>()
  let annotationCount = 0
  for (const annotation of manifest.annotations) {
    const newBookId = idMap.get(annotation.bookId)
    if (!newBookId) continue
    let known = annotationKeys.get(newBookId)
    if (!known) {
      known = new Set((await storage.listAnnotations(newBookId)).map(existingAnnotation =>
        annotationKey(existingAnnotation)))
      annotationKeys.set(newBookId, known)
    }
    const { id: _id, bookId: _bookId, ...rest } = annotation
    const key = annotationKey(rest)
    if (known.has(key)) continue
    await storage.addAnnotation({ ...rest, bookId: newBookId })
    known.add(key)
    annotationCount++
  }

  const existingSources = new Set((await storage.listSources()).map(source => source.url))
  let sourceCount = 0
  for (const source of manifest.sources) {
    if (source.builtin || existingSources.has(source.url)) continue
    const { id: _id, ...rest } = source
    await storage.addSource({ ...rest, kind: rest.kind ?? 'opds' })
    existingSources.add(source.url)
    sourceCount++
  }

  const listBytes = entries[BOOKLISTS_PATH]
  if (listBytes) {
    try {
      await importBooklists(listBytes, idMap)
    } catch (err) {
      console.warn('[backup] booklists import failed', err)
    }
  }

  const logBytes = entries[READING_LOG_PATH]
  if (logBytes) {
    try {
      await importReadingLog(logBytes, idMap)
    } catch (err) {
      console.warn('[backup] reading log import failed', err)
    }
  }

  return { books: bookCount, annotations: annotationCount, sources: sourceCount }
}

/**
 * 导入阅读记录: 本机记录 (`id:` 行) 的 bookId 换成恢复后的新 id, 再按 key 取较大值合并,
 * 重复导入幂等. 书不在包里 (导出前已删) 的行原样保留, 只显示书名快照.
 */
async function importReadingLog(bytes: Uint8Array, idMap: Map<string, string>): Promise<number> {
  const parsed: unknown = JSON.parse(strFromU8(bytes))
  const rawRows = isRecord(parsed) && Array.isArray(parsed.rows) ? parsed.rows : []
  const byKey = new Map<string, ReadingLogRow>()
  for (const raw of rawRows) {
    const row = normalizeRow(raw)
    if (!row) continue
    const newId = row.bookId ? idMap.get(row.bookId) : undefined
    if (newId) {
      row.bookId = newId
      row.key = rowKey(row.device, row.day, `id:${newId}`)
    }
    const prev = byKey.get(row.key)
    // 映射后撞到同一行 (两本旧书恢复成同一本): 秒数相加
    byKey.set(row.key, prev ? { ...prev, seconds: prev.seconds + row.seconds } : row)
  }
  return importReadingLogRows([...byKey.values()])
}

/**
 * 导入书单: 同 id 的书单已存在则并入, 否则同名书单并入, 否则按原 id 新建; 条目的书 id 换成恢复后的新 id
 * (包里没有的书跳过); 待找条目按 id 去重, 重复导入幂等.
 */
async function importBooklists(bytes: Uint8Array, idMap: Map<string, string>): Promise<number> {
  const parsed: unknown = JSON.parse(strFromU8(bytes))
  if (!isRecord(parsed) || parsed.format !== BOOKLISTS_FORMAT || !Array.isArray(parsed.lists)) return 0
  const storage = await getStorage()
  const existing = await storage.listBooklists()
  const wantedIds = new Set((await storage.listBooklistWanted()).map(entry => entry.id))
  let count = 0
  for (const raw of parsed.lists) {
    if (!isRecord(raw)) continue
    const name = optionalString(raw.name)?.trim()
    const sourceId = optionalString(raw.id)
    if (!name) continue
    const target = existing.find(list => list.id === sourceId)
      ?? existing.find(list => list.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())
    let listId = target?.id
    if (!listId) {
      listId = await storage.createBooklist(name, {
        id: sourceId,
        createdAt: optionalNumber(raw.createdAt),
      })
      existing.push({ id: listId, name, createdAt: optionalNumber(raw.createdAt) ?? Date.now(), updatedAt: Date.now() })
      count++
    }
    const series = optionalString(raw.series)
    if (series && target?.series === undefined) await storage.setBooklistSeries(listId, series)
    const items = Array.isArray(raw.items) ? raw.items.filter(isRecord) : []
    for (const item of items) {
      const bookId = idMap.get(String(item.bookId ?? ''))
      if (bookId) await storage.addBooksToBooklist(listId, [bookId], { addedAt: optionalNumber(item.addedAt) })
    }
    const wanted: BooklistWantedRec[] = []
    for (const entry of Array.isArray(raw.wanted) ? raw.wanted.filter(isRecord) : []) {
      const title = optionalString(entry.title)?.trim()
      if (!title) continue
      const id = optionalString(entry.id) ?? newId()
      if (wantedIds.has(id)) continue
      wantedIds.add(id)
      const rec: BooklistWantedRec = {
        id,
        booklistId: listId,
        title,
        author: optionalString(entry.author) ?? '',
        addedAt: optionalNumber(entry.addedAt) ?? Date.now(),
      }
      const year = optionalNumber(entry.year)
      if (year !== undefined && Number.isInteger(year)) rec.year = year
      for (const key of ['isbn', 'note', 'originalTitle', 'originalAuthor'] as const) {
        const value = optionalString(entry[key])
        if (value) rec[key] = value
      }
      wanted.push(rec)
    }
    await storage.putBooklistWanted(wanted)
  }
  return count
}
