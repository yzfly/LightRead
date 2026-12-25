/** 合集的纯函数: 配色与阅读进度 */
export const SERIES_TONES = ['pine', 'mist', 'clay', 'iris', 'amber', 'lake', 'rose', 'stone'] as const
export type SeriesTone = typeof SERIES_TONES[number]

const known = (tone: unknown): tone is SeriesTone => SERIES_TONES.includes(tone as SeriesTone)

export const isSeries = (list?: { series?: string }) => !!list?.series

/** 选过配色就用选的; 没选过或不认识的按 id 取一个固定的, 改名、增删分册和调整顺序都不会变色 */
export function seriesTone(id: string, chosen?: unknown): SeriesTone {
  if (known(chosen)) return chosen
  let hash = 0
  for (const ch of id) hash = (Math.imul(hash, 31) + ch.charCodeAt(0)) >>> 0
  return SERIES_TONES[hash % SERIES_TONES.length]
}

/** 2.23 及以前合集记在设置里 (seriesIds + seriesTones), 换算成书单 id → 配色 */
export function legacySeries(ids: unknown, tones: unknown): Record<string, SeriesTone> {
  if (!Array.isArray(ids)) return {}
  const chosen = (tones && typeof tones === 'object' ? tones : {}) as Record<string, unknown>
  return Object.fromEntries(ids.filter(id => typeof id === 'string').map(id => [id, seriesTone(id, chosen[id])]))
}

/** 新合集默认取现有合集里用得最少的颜色, 并排时不容易撞色 */
export function freshTone(used: SeriesTone[]): SeriesTone {
  const count = (tone: SeriesTone) => used.filter(item => item === tone).length
  return SERIES_TONES.reduce((best, tone) => count(tone) < count(best) ? tone : best)
}

interface Volume { progress?: number; lastReadAt?: number }
const finished = (book: Volume) => (book.progress ?? 0) >= 0.99

export interface SeriesProgress {
  /** 各册已读比例, 读完记 1 */
  volumes: number[]
  finished: number
  /** 接下来该读的册 (从 0 起); 全部读完或空合集为 -1 */
  next: number
  state: 'empty' | 'start' | 'continue' | 'next' | 'done'
}

/** 最近读的那册没读完就接着读; 读完了找它后面第一册没读完的, 后面没有再从头找 */
export function seriesProgress(books: Volume[]): SeriesProgress {
  const volumes = books.map(book => finished(book) ? 1 : Math.min(1, Math.max(0, book.progress ?? 0)))
  const done = books.filter(finished).length
  const base = { volumes, finished: done }
  if (!books.length) return { ...base, next: -1, state: 'empty' }
  if (done === books.length) return { ...base, next: -1, state: 'done' }
  let latest = -1
  books.forEach((book, i) => {
    if (book.lastReadAt && (latest < 0 || book.lastReadAt > books[latest].lastReadAt!)) latest = i
  })
  if (latest >= 0 && !finished(books[latest])) return { ...base, next: latest, state: 'continue' }
  const after = books.findIndex((book, i) => i > latest && !finished(book))
  const next = after >= 0 ? after : books.findIndex(book => !finished(book))
  const state = volumes[next] > 0 ? 'continue' : done || latest >= 0 ? 'next' : 'start'
  return { ...base, next, state }
}
