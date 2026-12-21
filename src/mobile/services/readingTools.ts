import { getStorage, type BookMeta } from '../../storage'
import { useSettings } from '../../stores/settings'
import { loadDaily, localDay } from '../../services/readingLog'
import { rangeSummary, streaks, type DailyMap } from '../../services/readingStats'
import { readPassages } from './agentBook'

export const tools = ['books', 'reading', 'notes', 'text', 'lists', 'preferences', 'sources'] as const
export type Tool = typeof tools[number]
export interface Call {
  tool: Tool
  book: string
  query: string
  start: number
  offset: number
  from: string
  to: string
}
export interface Evidence {
  tool: Tool
  book?: Pick<BookMeta, 'id' | 'title' | 'format' | 'kind'>
  content: string
}

const clean = (v: unknown, size = 120) => typeof v === 'string' ? v.slice(0, size).trim() : ''
const date = (v: unknown) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? v : ''
const index = (v: unknown, min: number) => Number.isSafeInteger(v) ? Math.max(min, Number(v)) : min

// Never dispatch a model-provided property name on the storage object.
export function parseCalls(raw: string): Call[] | null {
  try {
    const plan = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
    if (!Array.isArray(plan?.calls)) return null
    const calls: Call[] = []
    for (const c of plan.calls.slice(0, 4)) {
      if (!tools.includes(c?.tool)) return null
      calls.push({ tool: c.tool, book: clean(c.book, 240), query: clean(c.query),
        start: index(c.start, 1), offset: index(c.offset, 0), from: date(c.from), to: date(c.to) })
    }
    return calls
  } catch { return null }
}

const contains = (value: string, q: string) => value.toLowerCase().includes(q.toLowerCase())

export async function readingTools(includePrivate: boolean, signal: AbortSignal) {
  const storage = await getStorage()
  const all = await storage.listBooks()
  const books = all.filter(b => includePrivate || !b.noSync)
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0) || b.addedAt - a.addedAt)
  const byId = new Map(books.map(b => [b.id, b]))
  const ids = new Map(books.map((b, i) => [b.id, '#' + (i + 1)]))
  const label = (b: BookMeta) => ({ ref: ids.get(b.id), title: clean(b.title, 240), author: clean(b.author) })
  function resolve(name: string) {
    if (/^#\d+$/.test(name)) return books[Number(name.slice(1)) - 1]
    const exact = books.filter(b => b.title === name)
    const found = exact.length ? exact : books.filter(b => contains(b.title, name))
    return found.length === 1 ? found[0] : undefined
  }

  return async (call: Call): Promise<Evidence> => {
    const { tool, book: name, query, start, offset, from, to } = call
    const book = name ? resolve(name) : undefined
    const result = (data: unknown): Evidence => ({
      tool, content: JSON.stringify(data),
      book: book && { id: book.id, title: book.title, kind: book.kind, format: book.format },
    })
    const page = <T>(items: T[], size = 10) => ({
      total: items.length, items: items.slice(start - 1, start - 1 + size),
      next: start - 1 + size < items.length ? start + size : null,
    })
    if (signal.aborted) throw new DOMException('Stopped', 'AbortError')
    if (name && !book) return result({ error: 'unknown_or_ambiguous_book', matches: books.filter(b => contains(b.title, name)).slice(0, 6).map(label) })
    const settings = useSettings()
    switch (tool) {
      case 'books': {
        const found = book ? [book] : books.filter(b => contains([b.title, b.author, ...b.tags].join(' '), query))
        const { items, ...rest } = page(found)
        return result({ ...rest, items: items.map(b => ({
          ...label(b), kind: b.kind ?? 'book', format: b.format, tags: b.tags.slice(0, 6).map(tag => clean(tag, 30)),
          added: localDay(b.addedAt), lastRead: b.lastReadAt ? localDay(b.lastReadAt) : null,
          progressPercent: Math.round((b.progress ?? 0) * 100), seconds: b.readingSeconds ?? 0, cloudOnly: !!b.cloudHash,
        })) })
      }
      case 'reading': {
        const daily: DailyMap = {}
        const hidden = all.length !== books.length
        for (const [day, entry] of Object.entries(await loadDaily())) {
          const rows = entry.books.filter(row => {
            if (book) return row.bookId === book.id
            return !hidden || !!row.bookId && byId.has(row.bookId)
          })
          if (rows.length) daily[day] = { books: rows, seconds: rows.reduce((s, row) => s + row.seconds, 0) }
        }
        const today = localDay()
        const summary = rangeSummary(daily, from || '0000-01-01', to || today)
        const days = Object.keys(daily).filter(d => (!from || d >= from) && d <= (to || today)).sort().reverse()
        return result({ today, from: from || 'all', to: to || today, seconds: summary.seconds, activeDays: summary.activeDays,
          streak: streaks(daily, today), goalMinutes: settings.dailyGoalMinutes,
          books: page(summary.books.map(b => ({ title: clean(b.title), ref: b.bookId && ids.get(b.bookId), seconds: b.seconds }))),
          days: page(days.map(day => ({ day, seconds: daily[day].seconds })), 31) })
      }
      case 'notes': {
        const rows = []
        let unavailable = 0
        for (const b of book ? [book] : books) {
          if (signal.aborted) throw new DOMException('Stopped', 'AbortError')
          try {
            for (const rec of await storage.listAnnotations(b.id)) {
              const day = localDay(rec.createdAt)
              if ((from && day < from) || (to && day > to) || !contains([rec.text, rec.note].join(' '), query)) continue
              rows.push({ b, rec, day })
            }
          } catch { unavailable++ }
        }
        const { items, ...rest } = page(rows.sort((a, b) => b.rec.createdAt - a.rec.createdAt), 5)
        return result({ ...rest, unavailable, items: items.map(({ b, rec, day }) => ({
          ...label(b), day, type: rec.kind ?? 'highlight', quote: clean(rec.text, 360), note: clean(rec.note, 280),
        })) })
      }
      case 'text': {
        if (!book) return result({ error: 'select_book_first' })
        try {
          const data = await readPassages(storage, book, query, start, offset, signal)
          return result({ ...label(book), ...data })
        } catch { return result({ error: 'cannot_open_or_locked' }) }
      }
      case 'lists': {
        const lists = (await storage.listBooklists()).filter(l => contains(l.name, query))
        const { items, ...rest } = page(lists, 5)
        const wanted = await storage.listBooklistWanted()
        const groups = []
        for (const list of items) {
          const members = (await storage.listBooklistBookIds(list.id)).flatMap(id => byId.has(id) ? [label(byId.get(id)!)] : [])
          groups.push({ name: clean(list.name), total: members.length, books: members.slice(offset, offset + 10),
            wanted: wanted.filter(w => w.booklistId === list.id).slice(offset, offset + 10).map(w => clean(w.title)) })
        }
        return result({ ...rest, groups })
      }
      case 'preferences': {
        const { theme, fontSize, lineHeight, flow, writingMode, continuousScroll } = settings.reader
        return result({ language: settings.language, appearance: settings.appearance, goalMinutes: settings.dailyGoalMinutes,
          theme, fontSize, lineHeight, flow, writingMode, continuousScroll, ttsEngine: settings.ttsEngine, pdf: settings.pdfReflowDefault })
      }
      case 'sources':
        return result(page((await storage.listSources()).map(s => ({ title: clean(s.title), kind: s.kind, builtin: s.builtin }))))
    }
  }
}
