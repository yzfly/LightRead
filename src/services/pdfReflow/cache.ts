/**
 * 重排包与已渲染图表的本机缓存: 独立的 IndexedDB `lightread-derived` (网页与 Tauri webview 都可用).
 * 内容都能从 PDF 重新生成, 不同步、不进备份; 只留最近用过的几本, 删书时一并清掉.
 */
import type { ReflowPackage } from './convert.ts'
import type { ScanCheckpoint } from './ocr.ts'
import type { RLine } from './types.ts'

const DB_NAME = 'lightread-derived'
const PACKAGES = 'reflow'
const FIGURES = 'reflowFigures'
const SCANS = 'reflowScans'
const PAGES = 'reflowScanPages'
/** 保留最近用过的重排包数 */
const KEEP_PACKAGES = 12

interface PackageRow {
  key: string
  bookId: string
  usedAt: number
  pkg: ReflowPackage
  scan?: boolean
}

interface FigureRow {
  /** `${包 key}|${图路径}` */
  key: string
  pkgKey: string
  bookId: string
  data: Blob
}

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('indexedDB unavailable'))
        return
      }
      const req = indexedDB.open(DB_NAME, 2)
      req.onupgradeneeded = e => {
        const db = req.result
        if (e.oldVersion < 1) {
          const pk = db.createObjectStore(PACKAGES, { keyPath: 'key' })
          pk.createIndex('bookId', 'bookId')
          const fg = db.createObjectStore(FIGURES, { keyPath: 'key' })
          fg.createIndex('pkgKey', 'pkgKey')
          fg.createIndex('bookId', 'bookId')
        }
        db.createObjectStore(SCANS, { keyPath: 'bookId' })
        db.createObjectStore(PAGES)
      }
      req.onsuccess = () => {
        req.result.onversionchange = () => {
          req.result.close()
          dbPromise = null
        }
        resolve(req.result)
      }
      req.onerror = () => reject(req.error)
    })
    dbPromise.catch(() => { dbPromise = null })
  }
  return dbPromise
}

const done = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})

const finished = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve()
  tx.onerror = () => reject(tx.error)
  tx.onabort = () => reject(tx.error)
})

/** 缓存键: 书 + 文件大小 + 版面规则版本 (换了文件或升级规则就重新生成) */
export const reflowKey = (bookId: string, size: number, version: number) => `${bookId}:${size}:v${version}`

export async function hasPackageKey(key: IDBValidKey | IDBKeyRange): Promise<boolean> {
  try {
    const db = await openDb()
    return !!await done(db.transaction(PACKAGES).objectStore(PACKAGES).count(key))
  } catch {
    return false
  }
}

function dropScan(tx: IDBTransaction, bookId: string) {
  tx.objectStore(SCANS).delete(bookId)
  tx.objectStore(PAGES).delete(IDBKeyRange.bound([bookId, 0], [bookId, Infinity]))
}

/** 暂停或崩溃只需恢复文字行。每本书仅保留一份未完成任务，完成后与重排包的写入一起清理。 */
export async function openScanCheckpoint(bookId: string, key: string): Promise<ScanCheckpoint> {
  const db = await openDb()
  const tx = db.transaction([SCANS, PAGES], 'readwrite')
  const scans = tx.objectStore(SCANS)
  const others = await done(scans.getAll()) as Array<{ bookId: string; key: string; usedAt: number }>
  const current = others.find(s => s.bookId === bookId)
  if (current && current.key !== key) dropScan(tx, bookId)
  const inactive = others.filter(s => s.bookId !== bookId).sort((a, b) => b.usedAt - a.usedAt)
  for (const stale of inactive.slice(KEEP_PACKAGES - 1)) dropScan(tx, stale.bookId)
  scans.put({ bookId, key, usedAt: Date.now() })
  await finished(tx)
  return {
    async read(index: number): Promise<RLine[] | undefined> {
      const row = await done(db.transaction(PAGES).objectStore(PAGES).get([bookId, index]))
      return row?.key === key ? row.lines : undefined
    },
    async write(index, lines) {
      const tx = db.transaction([SCANS, PAGES], 'readwrite')
      const active = await done(tx.objectStore(SCANS).get(bookId))
      if (active?.key !== key) throw new DOMException('Aborted', 'AbortError')
      tx.objectStore(PAGES).put({ key, lines }, [bookId, index])
      await finished(tx)
    },
  }
}

export async function getReflowPackage(key: string): Promise<ReflowPackage | undefined> {
  try {
    const db = await openDb()
    const tx = db.transaction(PACKAGES, 'readwrite')
    const store = tx.objectStore(PACKAGES)
    const row = await done(store.get(key)) as PackageRow | undefined
    if (row) store.put({ ...row, usedAt: Date.now() })
    await finished(tx)
    return row?.pkg
  } catch (e) {
    console.warn('[pdf-reflow] cache read', e)
    return undefined
  }
}

export async function putReflowPackage(key: string, bookId: string, pkg: ReflowPackage, scan = false): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction([PACKAGES, FIGURES, SCANS, PAGES], 'readwrite')
    const packages = tx.objectStore(PACKAGES)
    const figures = tx.objectStore(FIGURES)
    if (scan) {
      const active = await done(tx.objectStore(SCANS).get(bookId))
      if (active?.key !== key) return
      if (!pkg.scannedPages) dropScan(tx, bookId)
      else {
        const existing = await done(packages.get(key)) as PackageRow | undefined
        if (existing && (existing.pkg.scannedPages?.length ?? existing.pkg.pageCount) >= pkg.scannedPages.length) return
      }
    }
    // 同一本书的旧版本 (文件换了 / 规则升级) 先删
    const old = await done(packages.index('bookId').getAll(bookId)) as PackageRow[]
    for (const row of old) if (row.key !== key && !!row.scan === scan) await dropPackage(packages, figures, row.key)
    packages.put({ key, bookId, usedAt: Date.now(), pkg, scan } satisfies PackageRow)
    const all = await done(packages.getAll()) as PackageRow[]
    const stale = all.filter(r => r.key !== key).sort((a, b) => b.usedAt - a.usedAt).slice(KEEP_PACKAGES - 1)
    for (const row of stale) await dropPackage(packages, figures, row.key)
    await finished(tx)
  } catch (e) {
    console.warn('[pdf-reflow] cache write', e)
  }
}

async function dropPackage(packages: IDBObjectStore, figures: IDBObjectStore, key: string) {
  packages.delete(key)
  const keys = await done(figures.index('pkgKey').getAllKeys(key))
  for (const k of keys) figures.delete(k)
}

export async function getReflowFigure(pkgKey: string, path: string): Promise<Blob | undefined> {
  try {
    const db = await openDb()
    const row = await done(db.transaction(FIGURES).objectStore(FIGURES).get(`${pkgKey}|${path}`)) as FigureRow | undefined
    return row?.data
  } catch {
    return undefined
  }
}

export async function putReflowFigure(pkgKey: string, bookId: string, path: string, data: Blob): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction(FIGURES, 'readwrite')
    tx.objectStore(FIGURES).put({ key: `${pkgKey}|${path}`, pkgKey, bookId, data } satisfies FigureRow)
    await finished(tx)
  } catch (e) {
    console.warn('[pdf-reflow] figure cache write', e)
  }
}

/** 删书时清掉它的重排缓存 */
export async function dropReflowCache(bookId: string): Promise<void> {
  try {
    const db = await openDb()
    const tx = db.transaction([PACKAGES, FIGURES, SCANS, PAGES], 'readwrite')
    const packages = tx.objectStore(PACKAGES)
    const figures = tx.objectStore(FIGURES)
    dropScan(tx, bookId)
    for (const k of await done(packages.index('bookId').getAllKeys(bookId))) packages.delete(k)
    for (const k of await done(figures.index('bookId').getAllKeys(bookId))) figures.delete(k)
    await finished(tx)
  } catch (e) {
    console.warn('[pdf-reflow] cache drop', e)
  }
}
