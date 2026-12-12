/**
 * 阅读记录: 按天、按书记录阅读秒数 (GitHub #7).
 *
 * 存在独立的 IndexedDB `lightread-stats` 里 (与书库、同步基线分开), 每行一个
 * `${device}|${day}|${ref}`:
 * - `ref = id:<本地 bookId>`: 本机阅读时记下 (library.addReadingTime 调用 recordReading).
 * - `ref = h:<内容 hash>`: 同步落地的记录 (别的设备读的, 或本机缺失、由同步补回的差额).
 * 同步时按 hash 聚合成 SyncDoc.readingLog (G-Counter, 合并取每个叶子的较大值), 规则见 docs/sync.md.
 *
 * 本模块顶层不依赖 vue / pinia / 书库; 存储、设备 id、书架均可注入, 可在 node 里测试.
 */
import type Dexie from 'dexie'
import type { Table } from 'dexie'
import { createDexieSyncStore, type SyncStore } from './sync/baseline.ts'
import type { ReadingClearDoc, ReadingClearRec, ReadingLogDoc } from './sync/types'
import { sortBooks, type DailyMap, type DayBook } from './readingStats.ts'

export type { DailyMap, DayBook, DayEntry } from './readingStats.ts'

export interface ReadingLogRow {
  /** `${device}|${day}|${ref}`，ref = `id:<本地 bookId>`（本机记录）或 `h:<内容 hash>`（同步来的记录） */
  key: string
  /** 设备 id, 与同步层 createDexieSyncStore().getDeviceId() 相同 */
  device: string
  /** 本地日期 YYYY-MM-DD (记录发生时设备的本地时区) */
  day: string
  bookId?: string
  hash?: string
  /** 书名快照: 书被删后仍能显示 */
  title: string
  kind: 'book' | 'paper'
  seconds: number
  updatedAt: number
}

/** SyncDoc.readingLog 的形状: 设备 → 日期 → 书的 hash → 秒 */
export type { ReadingLogDoc }

/** 对一行累加秒数 (不存在则创建) */
export interface ReadingLogDelta {
  device: string
  day: string
  /** `id:<bookId>` 或 `h:<hash>` */
  ref: string
  title: string
  kind: 'book' | 'paper'
  seconds: number
}

export interface ReadingLogStore {
  all(): Promise<ReadingLogRow[]>
  /** 在一个事务里逐行累加 */
  add(deltas: ReadingLogDelta[], now: number): Promise<void>
  /** 按 key 合并, 取秒数较大的一行 (导入备份); 返回有变化的行数 */
  putMax(rows: ReadingLogRow[]): Promise<number>
  /** 在一个事务里删掉 keys 对应的行, 再写入 rows (删除一本书的记录 / 按同步来的删除墓碑重写) */
  replace(keys: string[], rows: ReadingLogRow[]): Promise<void>
  /** 删除墓碑 (键: 书的 hash), 见 SyncDoc.readingCleared */
  clears(): Promise<ReadingClearDoc>
  putClears(doc: ReadingClearDoc): Promise<void>
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

export const rowKey = (device: string, day: string, ref: string) => `${device}|${day}|${ref}`

/** 本地日期 YYYY-MM-DD (设备当前时区) */
export function localDay(ts: number = Date.now()): string {
  const d = new Date(ts)
  const y = String(d.getFullYear()).padStart(4, '0')
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

const normKind = (k: unknown): 'book' | 'paper' => (k === 'paper' ? 'paper' : 'book')

function rowFromDelta(d: ReadingLogDelta, prev: ReadingLogRow | undefined, now: number): ReadingLogRow {
  const row: ReadingLogRow = {
    key: rowKey(d.device, d.day, d.ref),
    device: d.device,
    day: d.day,
    title: d.title || prev?.title || '',
    kind: d.kind,
    seconds: (prev?.seconds ?? 0) + d.seconds,
    updatedAt: now,
  }
  if (d.ref.startsWith('id:')) row.bookId = d.ref.slice(3)
  else if (d.ref.startsWith('h:')) row.hash = d.ref.slice(2)
  return row
}

/** 校验并规范化一行 (备份导入等外部数据); 无效返回 null */
export function normalizeRow(value: unknown): ReadingLogRow | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (typeof v.key !== 'string') return null
  const i = v.key.indexOf('|')
  const j = i < 0 ? -1 : v.key.indexOf('|', i + 1)
  if (i <= 0 || j < 0) return null
  const device = v.key.slice(0, i)
  const day = v.key.slice(i + 1, j)
  const ref = v.key.slice(j + 1)
  const seconds = Number(v.seconds)
  if (!DAY_RE.test(day) || !Number.isFinite(seconds) || seconds <= 0) return null
  const row: ReadingLogRow = {
    key: v.key,
    device,
    day,
    title: typeof v.title === 'string' ? v.title : '',
    kind: normKind(v.kind),
    seconds,
    updatedAt: Number.isFinite(Number(v.updatedAt)) ? Number(v.updatedAt) : 0,
  }
  if (ref.startsWith('id:') && ref.length > 3) row.bookId = ref.slice(3)
  else if (ref.startsWith('h:') && ref.length > 2) row.hash = ref.slice(2)
  else return null
  return row
}

// ---- 存储实现 ----

/** 内存实现 (测试用) */
export function createMemoryReadingLogStore(initial: ReadingLogRow[] = []): ReadingLogStore {
  const rows = new Map(initial.map(r => [r.key, structuredClone(r)]))
  const cleared = new Map<string, ReadingClearRec>()
  return {
    async replace(keys, list) {
      for (const k of keys) rows.delete(k)
      for (const r of list) rows.set(r.key, structuredClone(r))
    },
    async clears() { return structuredClone(Object.fromEntries(cleared)) },
    async putClears(doc) {
      for (const [hash, rec] of Object.entries(doc)) cleared.set(hash, structuredClone(rec))
    },
    async all() { return [...rows.values()].map(r => structuredClone(r)) },
    async add(deltas, now) {
      for (const d of deltas) {
        if (!(d.seconds > 0)) continue
        const key = rowKey(d.device, d.day, d.ref)
        rows.set(key, rowFromDelta(d, rows.get(key), now))
      }
    },
    async putMax(list) {
      let changed = 0
      for (const r of list) {
        const prev = rows.get(r.key)
        if (prev && prev.seconds >= r.seconds) continue
        rows.set(r.key, structuredClone(r))
        changed++
      }
      return changed
    },
  }
}

/** IndexedDB 实现 (Dexie 按需加载), 库名 `lightread-stats` */
export function createDexieReadingLogStore(): ReadingLogStore {
  type Db = Dexie & { log: Table<ReadingLogRow, string>; cleared: Table<ReadingClearRec & { hash: string }, string> }
  let dbPromise: Promise<Db> | null = null
  const db = () => {
    dbPromise ??= import('dexie').then(({ default: DexieCtor }) => {
      const d = new DexieCtor('lightread-stats') as Db
      d.version(1).stores({ log: 'key, day' })
      d.version(2).stores({ log: 'key, day', cleared: 'hash' })
      return d
    }).catch(err => {
      dbPromise = null
      throw err
    })
    return dbPromise
  }
  return {
    async all() {
      return (await db()).log.toArray()
    },
    async add(deltas, now) {
      const d = await db()
      await d.transaction('rw', d.log, async () => {
        for (const delta of deltas) {
          if (!(delta.seconds > 0)) continue
          const key = rowKey(delta.device, delta.day, delta.ref)
          await d.log.put(rowFromDelta(delta, await d.log.get(key), now))
        }
      })
    },
    async replace(keys, list) {
      const d = await db()
      await d.transaction('rw', d.log, async () => {
        await d.log.bulkDelete(keys)
        await d.log.bulkPut(list)
      })
    },
    async clears() {
      const out: ReadingClearDoc = {}
      for (const { hash, ...rec } of await (await db()).cleared.toArray()) out[hash] = rec
      return out
    },
    async putClears(doc) {
      await (await db()).cleared.bulkPut(Object.entries(doc).map(([hash, rec]) => ({ hash, ...rec })))
    },
    async putMax(list) {
      const d = await db()
      return d.transaction('rw', d.log, async () => {
        let changed = 0
        for (const r of list) {
          const prev = await d.log.get(r.key)
          if (prev && prev.seconds >= r.seconds) continue
          await d.log.put(r)
          changed++
        }
        return changed
      })
    },
  }
}

// ---- 同步用的纯函数 ----

/** 行对应的内容 hash: h 行自带, id 行查 hash 缓存; 查不到返回 undefined (不参与同步) */
function hashOfRow(row: ReadingLogRow, hashes: ReadonlyMap<string, string>): string | undefined {
  if (row.hash) return row.hash
  return row.bookId ? hashes.get(row.bookId) : undefined
}

/**
 * 本地记录 → SyncDoc.readingLog: 每个 (设备, 日期, hash) = 该设备该天映射到该 hash 的
 * id 行之和 + h 行. 没有 hash 的 id 行 (书已删且从未算过 hash) 留在本地, 不上传.
 */
export function aggregateReadingLog(
  rows: readonly ReadingLogRow[],
  hashes: ReadonlyMap<string, string>,
): ReadingLogDoc {
  const out: ReadingLogDoc = {}
  for (const row of rows) {
    const hash = hashOfRow(row, hashes)
    if (!hash || !(row.seconds > 0)) continue
    const days = (out[row.device] ??= {})
    const books = (days[row.day] ??= {})
    books[hash] = (books[hash] ?? 0) + row.seconds
  }
  return out
}

/** 合并结果 (扣掉删除墓碑) 比本地已有的多出的部分 (要补进 h 行的差额) */
export function planReadingLogLanding(
  merged: ReadingLogDoc | undefined,
  local: ReadingLogDoc,
  cleared?: ReadingClearDoc,
): Array<{ device: string; day: string; hash: string; seconds: number }> {
  const out: Array<{ device: string; day: string; hash: string; seconds: number }> = []
  for (const device of Object.keys(merged ?? {}).sort()) {
    const days = merged![device]
    for (const day of Object.keys(days).sort()) {
      if (!DAY_RE.test(day)) continue
      for (const hash of Object.keys(days[day]).sort()) {
        const want = days[day][hash] - (cleared?.[hash]?.log[device]?.[day] ?? 0)
        const have = local[device]?.[day]?.[hash] ?? 0
        if (Number.isFinite(want) && want > have) out.push({ device, day, hash, seconds: want - have })
      }
    }
  }
  return out
}

/** 本地每日记录 (扣掉墓碑后的值) 加回墓碑, 得到写进同步文档的只增不减的计数 */
export function addClearedCounts(log: ReadingLogDoc, cleared: ReadingClearDoc | undefined): ReadingLogDoc {
  const out = structuredClone(log)
  for (const [hash, rec] of Object.entries(cleared ?? {})) {
    for (const [device, days] of Object.entries(rec.log)) {
      for (const [day, n] of Object.entries(days)) {
        const books = ((out[device] ??= {})[day] ??= {})
        books[hash] = (books[hash] ?? 0) + n
      }
    }
  }
  return out
}

/** 合并结果扣掉墓碑: 某本书在各端应显示的每日记录 (设备 → 日期 → 秒, 只含正数) */
export function clearedView(merged: ReadingLogDoc | undefined, hash: string, rec: ReadingClearRec | undefined) {
  const out: Array<{ device: string; day: string; seconds: number }> = []
  for (const device of Object.keys(merged ?? {}).sort()) {
    for (const day of Object.keys(merged![device]).sort()) {
      const n = merged![device][day]?.[hash]
      if (!n) continue
      const left = n - (rec?.log[device]?.[day] ?? 0)
      if (left > 0) out.push({ device, day, seconds: left })
    }
  }
  return out
}

/**
 * loadDaily 给出的书键 (`id:<bookId>` / `h:<hash>` / `t:<书名>`) 对应的本地行与 hash.
 * id 键也认同一 hash 的其他行 (别的设备读的、同内容的另一本), 与 loadDaily 的归并一致.
 */
export function rowsForBookKey(rows: readonly ReadingLogRow[], key: string, hashes: ReadonlyMap<string, string>) {
  let hash: string | undefined
  let match: (r: ReadingLogRow) => boolean
  if (key.startsWith('id:')) {
    const id = key.slice(3)
    hash = hashes.get(id)
    match = r => r.bookId === id || (!!hash && hashOfRow(r, hashes) === hash)
  } else if (key.startsWith('h:')) {
    hash = key.slice(2)
    match = r => hashOfRow(r, hashes) === hash
  } else {
    const title = key.slice(2)
    match = r => !hashOfRow(r, hashes) && r.title === title
  }
  return { hash, rows: rows.filter(match) }
}

// ---- 带依赖的实例 ----

export interface ShelfBook {
  id: string
  title: string
  kind?: 'book' | 'paper'
  addedAt?: number
}

export interface ReadingLogDeps {
  store: ReadingLogStore
  /** 设备 id 与 book id → hash 缓存 (同步层的 SyncStore) */
  sync: Pick<SyncStore, 'getDeviceId' | 'getHashes' | 'loadBaseline'>
  /** 当前书架 (loadDaily 用来判断书还在不在、取最新书名); 不提供则视 id 行的书都在 */
  listBooks?: () => Promise<ShelfBook[]>
  now?: () => number
}

/** 同步引擎用到的端口 */
export interface ReadingLogSyncPort {
  list(): Promise<ReadingLogRow[]>
  /** 把同步差额补进 h 行 (累加) 并通知变化 */
  addSynced(entries: Array<{ device: string; day: string; hash: string; seconds: number; title: string; kind: 'book' | 'paper' }>): Promise<void>
  /** 本机已知的删除墓碑 */
  clears(): Promise<ReadingClearDoc>
  /**
   * 同步来了新的删除墓碑: 这本书的本地记录换成合并结果扣掉墓碑后的值, 并记下墓碑.
   * 别的设备删了这本书的记录, 本机的那部分也随之消失; 删除之后新读的保留.
   */
  applyClear(hash: string, rec: ReadingClearRec, keep: Array<{ device: string; day: string; seconds: number }>, title: string, kind: 'book' | 'paper'): Promise<void>
}

export interface ClearResult {
  /** 删掉的秒数 (本机记录, 含同步来的) */
  seconds: number
  /** 这本书的 hash (同步过的书才有; 有则记下墓碑, 下次同步传到其他设备) */
  hash?: string
}

export interface ReadingLog extends ReadingLogSyncPort {
  recordReading(book: { id: string; title: string; kind?: 'book' | 'paper' }, seconds: number, at?: number): Promise<void>
  loadDaily(): Promise<DailyMap>
  onChange(cb: () => void): () => void
  /** 导入备份: 按 key 取较大值合并; 返回有变化的行数 */
  importRows(rows: unknown[]): Promise<number>
  /**
   * 删除一本书的全部阅读记录 (key 为 loadDaily 的书键). readingSecondsBefore 是书上的累计时长 (删除前),
   * 用来算同步计数的墓碑; 书上的 readingSeconds 由调用方清零.
   */
  clearBook(key: string, readingSecondsBefore?: number): Promise<ClearResult>
  /** 这本书 (book id) 的阅读记录被删过 (本机或别的设备删的, 有删除墓碑) */
  wasCleared(bookId: string): Promise<boolean>
}

export function createReadingLog(deps: ReadingLogDeps): ReadingLog {
  const now = deps.now ?? Date.now
  const listeners = new Set<() => void>()
  const emit = () => {
    for (const cb of [...listeners]) {
      try { cb() } catch (err) { console.warn('[readingLog] listener failed', err) }
    }
  }

  return {
    async recordReading(book, seconds, at) {
      const s = Math.round(seconds)
      if (!(s > 0) || !book.id) return
      const device = await deps.sync.getDeviceId()
      const ts = at ?? now()
      await deps.store.add([{
        device,
        day: localDay(ts),
        ref: `id:${book.id}`,
        title: book.title,
        kind: normKind(book.kind),
        seconds: s,
      }], ts)
      emit()
    },

    list: () => deps.store.all(),

    clears: () => deps.store.clears(),

    async applyClear(hash, rec, keep, title, kind) {
      const [rows, hashes] = await Promise.all([deps.store.all(), deps.sync.getHashes()])
      const ts = now()
      const old = rowsForBookKey(rows, `h:${hash}`, hashes).rows
      await deps.store.replace(old.map(r => r.key), keep.map(e => rowFromDelta({
        device: e.device, day: e.day, ref: `h:${hash}`, title: title || old[0]?.title || '', kind, seconds: e.seconds,
      }, undefined, ts)))
      await deps.store.putClears({ [hash]: rec })
      emit()
    },

    async wasCleared(bookId) {
      const hash = (await deps.sync.getHashes()).get(bookId)
      return !!hash && !!(await deps.store.clears())[hash]
    },

    async clearBook(key, readingSecondsBefore = 0) {
      const [rows, hashes, device] = await Promise.all([deps.store.all(), deps.sync.getHashes(), deps.sync.getDeviceId()])
      const { hash, rows: matched } = rowsForBookKey(rows, key, hashes)
      const seconds = matched.reduce((s, r) => s + r.seconds, 0)
      if (hash) {
        // 墓碑 = 删除时本机已知的计数: 本地记录 (扣过旧墓碑) 加回旧墓碑; 累计时长按生成本机文档的同一规则
        const old = (await deps.store.clears())[hash]
        const log = addClearedCounts(aggregateReadingLog(matched, hashes), old ? { [hash]: old } : undefined)
        const rec: ReadingClearRec = { t: now(), log: {}, total: {} }
        for (const [d, days] of Object.entries(log)) {
          for (const [day, books] of Object.entries(days)) {
            if (books[hash] > 0) (rec.log[d] ??= {})[day] = books[hash]
          }
        }
        const baseReading = (await deps.sync.loadBaseline())?.doc.books[hash]?.reading ?? {}
        const oldTotal = old?.total ?? {}
        let known = 0
        for (const d of new Set([...Object.keys(baseReading), ...Object.keys(oldTotal)])) {
          rec.total[d] = Math.max(baseReading[d] ?? 0, oldTotal[d] ?? 0)
          known += Math.max(0, (baseReading[d] ?? 0) - (oldTotal[d] ?? 0))
        }
        const mine = Math.max(baseReading[device] ?? 0, oldTotal[device] ?? 0) + Math.max(0, readingSecondsBefore - known)
        if (mine > 0) rec.total[device] = mine
        await deps.store.putClears({ [hash]: rec })
      }
      await deps.store.replace(matched.map(r => r.key), [])
      emit()
      return { seconds, hash }
    },

    async addSynced(entries) {
      const deltas: ReadingLogDelta[] = entries
        .filter(e => e.seconds > 0 && DAY_RE.test(e.day))
        .map(e => ({
          device: e.device, day: e.day, ref: `h:${e.hash}`, title: e.title, kind: normKind(e.kind), seconds: e.seconds,
        }))
      if (!deltas.length) return
      await deps.store.add(deltas, now())
      emit()
    },

    async importRows(rows) {
      const valid = rows.map(normalizeRow).filter((r): r is ReadingLogRow => r !== null)
      if (!valid.length) return 0
      const changed = await deps.store.putMax(valid)
      if (changed) emit()
      return changed
    },

    async loadDaily() {
      const [rows, hashes] = await Promise.all([deps.store.all(), deps.sync.getHashes()])
      let shelf: ShelfBook[] | null = null
      if (deps.listBooks) {
        try { shelf = await deps.listBooks() } catch (err) { console.warn('[readingLog] listBooks failed', err) }
      }
      const live = shelf ? new Map(shelf.map(b => [b.id, b])) : null
      // hash → 书架上规范的那本 (同内容多本时取 addedAt 最早)
      const liveByHash = new Map<string, ShelfBook>()
      if (shelf) {
        const sorted = [...shelf].sort((a, b) => (a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id.localeCompare(b.id))
        for (const b of sorted) {
          const h = hashes.get(b.id)
          if (h && !liveByHash.has(h)) liveByHash.set(h, b)
        }
      } else {
        for (const [id, h] of [...hashes].sort((a, b) => a[0].localeCompare(b[0]))) {
          if (!liveByHash.has(h)) liveByHash.set(h, { id, title: '' })
        }
      }

      const daily: DailyMap = {}
      const byDay = new Map<string, Map<string, DayBook>>()
      for (const row of rows) {
        if (!(row.seconds > 0) || !DAY_RE.test(row.day)) continue
        const hash = hashOfRow(row, hashes)
        let liveId: string | undefined = hash ? liveByHash.get(hash)?.id : undefined
        if (!liveId && row.bookId && (!live || live.has(row.bookId))) liveId = row.bookId
        const key = liveId ? `id:${liveId}` : hash ? `h:${hash}` : `t:${row.title}`
        const shelfBook = liveId ? live?.get(liveId) : undefined
        const books = byDay.get(row.day) ?? new Map<string, DayBook>()
        byDay.set(row.day, books)
        const prev = books.get(key)
        if (prev) {
          prev.seconds += row.seconds
          if (!prev.title && row.title) prev.title = row.title
        } else {
          const b: DayBook = {
            key,
            title: shelfBook?.title || row.title,
            kind: shelfBook ? normKind(shelfBook.kind) : row.kind,
            seconds: row.seconds,
          }
          if (liveId) b.bookId = liveId
          books.set(key, b)
        }
      }
      for (const day of [...byDay.keys()].sort()) {
        const books = sortBooks([...byDay.get(day)!.values()])
        daily[day] = { seconds: books.reduce((s, b) => s + b.seconds, 0), books }
      }
      return daily
    },

    onChange(cb) {
      listeners.add(cb)
      return () => { listeners.delete(cb) }
    },
  }
}

// ---- 应用里的默认实例 ----

let instance: ReadingLog | null = null

function defaultLog(): ReadingLog {
  instance ??= createReadingLog({
    store: createDexieReadingLogStore(),
    sync: createDexieSyncStore(),
    listBooks: async () => {
      const { getStorage } = await import('../storage/index.ts')
      return (await getStorage()).listBooks()
    },
  })
  return instance
}

/** 记一笔 (library.addReadingTime 调用) */
export function recordReading(
  book: { id: string; title: string; kind?: 'book' | 'paper' },
  seconds: number,
  at?: number,
): Promise<void> {
  return defaultLog().recordReading(book, seconds, at)
}

export function listReadingLog(): Promise<ReadingLogRow[]> {
  return defaultLog().list()
}

/** UI 用: 按天聚合 (同一天同一本书跨设备合并; hash 记录能映射回本地书时给出 bookId) */
export function loadDaily(): Promise<DailyMap> {
  return defaultLog().loadDaily()
}

/** 这本书的阅读记录被删过 (书籍信息据此不按本人速度估算剩余时间, 见 bookInfoCore 的 estimateSecondsLeft) */
export function readingWasCleared(bookId: string): Promise<boolean> {
  return defaultLog().wasCleared(bookId).catch(() => false)
}

/** 订阅变化 (记录、同步落地、导入后触发), 返回取消函数 */
export function onReadingLogChange(cb: () => void): () => void {
  return defaultLog().onChange(cb)
}

/** 导入备份里的记录 (按 key 取较大值) */
export function importReadingLogRows(rows: unknown[]): Promise<number> {
  return defaultLog().importRows(rows)
}

/** 删除一本书的全部阅读记录 (UI 经 library.clearReadingRecord 调用, 它同时清零书上的累计时长) */
export function clearBookReadingLog(key: string, readingSecondsBefore?: number): Promise<ClearResult> {
  return defaultLog().clearBook(key, readingSecondsBefore)
}

/** 同步引擎的端口 (sync/index.ts 注入 runSync) */
export function readingLogSyncPort(): ReadingLogSyncPort {
  return defaultLog()
}
