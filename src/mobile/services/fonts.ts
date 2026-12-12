/**
 * 字体管理:
 *  - 桌面端枚举系统已安装字体 (Rust fontdb)
 *  - 自定义字体文件: 复制到应用数据目录, 阅读时以 FontFace 注入各章节文档
 */
import { isTauri } from '../../storage/types'
import { t } from '../../i18n'
import { FONT_ACCEPT, fontNameFromFile, fontPathIn, sniffFontFormat, storedFontFileName } from './fontImportCore'

export interface CustomFont {
  /** 展示名与 CSS font-family 名 (取自文件名) */
  name: string
  /** 应用数据目录内的字体文件路径 */
  file: string
}

let systemFontsCache: string[] | null = null

export async function listSystemFonts(): Promise<string[]> {
  if (!isTauri()) return []
  if (!systemFontsCache) {
    const { invoke } = await import('@tauri-apps/api/core')
    systemFontsCache = await invoke<string[]>('list_system_fonts')
  }
  return systemFontsCache
}

/**
 * 选一个本机字体文件。App 用网页的文件选择框 (与导入书籍相同): 插件对话框在 Android 上给的是 content:// 地址,
 * 取不到文件名, 按扩展名过滤也不可靠 (issue #30)。取消时返回 null (不支持 cancel 事件的 WebView 不会返回)。
 */
export function pickFontFile(): Promise<File | null> {
  document.querySelector('input[data-font-picker]')?.remove()
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = FONT_ACCEPT
  input.hidden = true
  input.dataset.fontPicker = ''
  document.body.append(input)
  return new Promise(resolve => {
    const done = (file: File | null) => { input.remove(); resolve(file) }
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { once: true })
    input.addEventListener('cancel', () => done(null), { once: true })
    input.click()
  })
}

/** 选中的不是能用的字体 (按文件头认不出, 或浏览器加载失败) */
export class NotAFontError extends Error {
  constructor(fileName: string) { super(t('reader.fontNotFont', { name: fileName })) }
}

/** 校验并保存选中的字体文件: 名字取自文件名, 文件存成按内容命名的安全文件名 */
export async function importFontFile(file: File): Promise<CustomFont> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const format = sniffFontFormat(bytes)
  if (!format) throw new NotAFontError(file.name)
  try {
    await new FontFace('lightread-font-check', bytes.slice().buffer).load()
  } catch {
    throw new NotAFontError(file.name)
  }
  const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.slice().buffer)), n => n.toString(16).padStart(2, '0')).join('')
  const fileName = storedFontFileName(hash, format)
  return { name: fontNameFromFile(file.name) || fileName, file: await saveFontBytes(fileName, bytes) }
}

/** 删除导入的字体文件 (文件已不在也算成功) */
export async function deleteFontFile(font: CustomFont) {
  bytesCache.delete(font.file)
  if (font.file.startsWith('idb:')) {
    await webFont('readwrite', font.file, null)
    return
  }
  if (!isTauri()) return
  const { exists, remove } = await import('@tauri-apps/plugin-fs')
  const file = await nativeFontPath(font.file)
  if (await exists(file)) await remove(file)
}

/** CustomFont.file 现在对应的文件 (见 fontPathIn) */
async function nativeFontPath(saved: string): Promise<string> {
  const { appDataDir } = await import('@tauri-apps/api/path')
  return fontPathIn(await appDataDir(), saved)
}

const bytesCache = new Map<string, Promise<ArrayBuffer>>()
// Android's IPC bridge serializes binary messages. Keep each transfer bounded
// so a large CJK font does not leave a multi-gigabyte native allocation behind.
const FONT_IO_CHUNK = 256 * 1024

async function readNativeFont(file: string): Promise<ArrayBuffer> {
  const { open } = await import('@tauri-apps/plugin-fs')
  const handle = await open(await nativeFontPath(file), { read: true })
  try {
    const { size } = await handle.stat()
    if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Font file unavailable')
    const bytes = new Uint8Array(size)
    for (let offset = 0; offset < size;) {
      const chunk = new Uint8Array(Math.min(FONT_IO_CHUNK, size - offset))
      const read = await handle.read(chunk)
      if (!read) throw new Error('Incomplete font file')
      bytes.set(chunk.subarray(0, read), offset)
      offset += read
    }
    return bytes.buffer
  } finally { await handle.close() }
}

async function writeNativeFont(file: string, bytes: Uint8Array) {
  const { writeFile } = await import('@tauri-apps/plugin-fs')
  for (let offset = 0; offset < bytes.length; offset += FONT_IO_CHUNK) {
    await writeFile(file, bytes.subarray(offset, offset + FONT_IO_CHUNK), { append: offset > 0 })
  }
}

function loadFontBytes(file: string): Promise<ArrayBuffer> {
  if (!bytesCache.has(file)) {
    bytesCache.set(file, (async () => {
      if (file.startsWith('idb:')) {
        const data = await webFont('readonly', file)
        if (!(data instanceof Uint8Array)) throw new Error('Font file unavailable')
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
      }
      return readNativeFont(file)
    })().catch(error => { bytesCache.delete(file); throw error }))
    while (bytesCache.size > 2) bytesCache.delete(bytesCache.keys().next().value!)
  }
  return bytesCache.get(file)!
}

/** 把自定义字体注入章节 iframe 文档; FontFace 需在目标 realm 构造 */
export async function injectFontIntoDoc(doc: Document, font: CustomFont, shouldApply: () => boolean = () => true) {
  try {
    const win = doc.defaultView as any
    const state = doc as Document & { __lrFont?: { file: string; face: FontFace }; __lrFontRequest?: number }
    if (!win?.FontFace || state.__lrFont?.file === font.file) return
    const request = (state.__lrFontRequest ?? 0) + 1
    state.__lrFontRequest = request
    const face = new win.FontFace(font.name, await loadFontBytes(font.file))
    await face.load()
    if (state.__lrFontRequest !== request || !shouldApply()) return
    if (state.__lrFont) doc.fonts.delete(state.__lrFont.face)
    doc.fonts.add(face)
    state.__lrFont = { file: font.file, face }
  } catch (e) {
    console.warn('自定义字体加载失败:', font.name, e)
  }
}


/** 金句卡片在主文档里同时要用几种字体 (版式缩略图), 不能像正文那样每个文档只留一个 */
export async function addFontFace(doc: Document, font: CustomFont) {
  const state = doc as Document & { __lrFaces?: Set<string> }
  if (state.__lrFaces?.has(font.file)) return
  const face = new FontFace(font.name, await loadFontBytes(font.file))
  await face.load()
  doc.fonts.add(face)
  ;(state.__lrFaces ??= new Set()).add(font.file)
}

// App resource downloads also work in its isolated browser preview.
let webDb: Promise<IDBDatabase> | undefined
/** value: 写入; null: 删除; 省略: 读取 */
function webFont(mode: IDBTransactionMode, key: string, value?: Uint8Array | null): Promise<unknown> {
  webDb ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('lightread-mobile-fonts', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('files')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => { webDb = undefined; reject(request.error) }
  })
  return webDb.then(db => new Promise((resolve, reject) => {
    const tx = db.transaction('files', mode), store = tx.objectStore('files')
    const req = value ? store.put(value, key) : value === null ? store.delete(key) : store.get(key)
    tx.oncomplete = () => resolve(req.result)
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  }))
}
export async function fontAvailable(font: CustomFont): Promise<boolean> {
  if (font.file.startsWith('idb:')) return (await webFont('readonly', font.file)) instanceof Uint8Array
  if (!isTauri()) return false
  const { exists } = await import('@tauri-apps/plugin-fs')
  return exists(await nativeFontPath(font.file))
}
export async function saveFontResource(name: string, fileName: string, bytes: Uint8Array, license: Uint8Array): Promise<CustomFont> {
  if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) throw new Error('Invalid font file name')
  if (!isTauri()) await webFont('readwrite', `idb:${fileName}.LICENSE.txt`, license)
  else {
    const { writeFile, mkdir } = await import('@tauri-apps/plugin-fs')
    const { appDataDir, join } = await import('@tauri-apps/api/path')
    const dir = await join(await appDataDir(), 'fonts')
    await mkdir(dir, { recursive: true })
    await writeFile(await join(dir, fileName) + '.LICENSE.txt', license)
  }
  return { name, file: await saveFontBytes(fileName, bytes) }
}

/** 字体文件存进应用数据目录 fonts/ (网页预览存 IndexedDB), 返回 CustomFont.file */
async function saveFontBytes(fileName: string, bytes: Uint8Array): Promise<string> {
  if (!/^[a-zA-Z0-9._-]+$/.test(fileName)) throw new Error('Invalid font file name')
  if (!isTauri()) {
    const file = `idb:${fileName}`
    await webFont('readwrite', file, bytes)
    bytesCache.delete(file)
    return file
  }
  const { mkdir, remove } = await import('@tauri-apps/plugin-fs')
  const { appDataDir, join } = await import('@tauri-apps/api/path')
  const dir = await join(await appDataDir(), 'fonts')
  await mkdir(dir, { recursive: true })
  const file = await join(dir, fileName)
  try { await writeNativeFont(file, bytes) }
  catch (error) { await remove(file).catch(() => {}); throw error }
  bytesCache.delete(file)
  return file
}
