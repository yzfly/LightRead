import type { TextModel } from './pdfium'

interface Excerpt { text: string; note: string; page?: number }
interface Passage {
  text: string
  anchor: (start: number, end: number) => string
}
export interface NoteSource {
  count: number
  read: (index: number) => Passage | Promise<Passage>
}

/** Markdown 中只有引用块提供原文。普通文字只作为前一条书摘的想法，不执行 HTML 或链接。 */
export function parseMarkdownNotes(markdown: string): Excerpt[] {
  const result: Excerpt[] = []
  const lines = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')
  let page: number | undefined
  let current: Excerpt | undefined
  const finish = () => {
    if (!current) return
    current.note = current.note.trim()
    result.push(current)
    current = undefined
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (/^#{1,6}\s/.test(line)) {
      finish()
      const m = /^##\s+(?:第\s*(\d+)\s*页|Page\s+(\d+))\s*$/i.exec(line)
      page = m ? Number(m[1] ?? m[2]) : undefined
    } else if (/^ {0,3}>/.test(line)) {
      finish()
      const quote: string[] = []
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) quote.push(lines[i++].replace(/^ {0,3}> ?/, ''))
      i--
      const text = quote.join('\n').trim()
      if (!text || /·\s*(?:导出自轻阅|Exported from LightRead) \d{4}-\d\d-\d\d$/.test(text)) continue
      current = { text, note: '', page }
    } else if (current && !/^<small>\d{4}-\d\d-\d\d \d\d:\d\d<\/small>$/.test(line)) {
      current.note += line + '\n'
    }
  }
  finish()
  return result
}

/** 对每个章节只解析一次。索引保留到原 UTF-16 字符的映射，生成真实 CFI 或 PDF 矩形。 */
export async function locateNotes(
  entries: Excerpt[], source: NoteSource, existing: { cfi: string }[],
  cancelled: () => boolean = () => false,
) {
  const used = new Set(existing.map(a => a.cfi))
  const candidates = entries.map(entry => ({
    entry, needle: entry.text.replace(/\s/g, ''), hits: 0, cfi: '',
  }))
  const pages = new Set(entries.map(e => e.page))
  for (let i = 0; i < source.count; i++) {
    if (i % 8 === 0) await new Promise(resolve => setTimeout(resolve, 0))
    if (cancelled()) return []
    if (!pages.has(undefined) && !pages.has(i + 1)) continue
    const part = await source.read(i)
    const offsets: number[] = []
    const text = part.text.replace(/\S|\s/g, (ch, index) => {
      if (/\s/.test(ch)) return ''
      offsets.push(index)
      return ch
    })
    for (const c of candidates) {
      if (c.hits > 1 || !c.needle || (c.entry.page != null && c.entry.page !== i + 1)) continue
      const at = text.indexOf(c.needle)
      if (at < 0) continue
      if (++c.hits > 1 || text.indexOf(c.needle, at + 1) >= 0) {
        c.hits = 2
        continue
      }
      c.cfi = part.anchor(offsets[at], offsets[at + c.needle.length - 1] + 1)
    }
  }
  return candidates.flatMap(({ entry, hits, cfi }) => {
    if (hits !== 1 || !cfi || used.has(cfi)) return []
    used.add(cfi)
    return [{ ...entry, cfi }]
  })
}

export function pdfNoteSource(
  count: number, read: (index: number) => TextModel,
  encode: (page: number, model: TextModel, start: number, end: number) => string,
): NoteSource {
  return { count, read(index) {
    const model = read(index)
    const chars: string[] = []
    const indices: number[] = []
    for (let i = 0; i < model.count; i++) {
      const code = model.codes[i]
      if (!code) continue
      chars.push(String.fromCodePoint(code))
      indices.push(i)
      if (code > 0xffff) indices.push(i)
    }
    return {
      text: chars.join(''),
      anchor: (a, b) => encode(index + 1, model, indices[a], indices[b - 1] + 1),
    }
  } }
}

export function epubNoteSource(view: {
  book: { sections: { createDocument: () => Promise<Document> }[] }
  getCFI: (index: number, range: Range) => string
}): NoteSource {
  const sections = view.book.sections
  return { count: sections.length, async read(index) {
    const doc = await sections[index].createDocument()
    const walker = doc.createTreeWalker(doc.body ?? doc.documentElement, NodeFilter.SHOW_TEXT)
    const nodes: { start: number; node: Text }[] = []
    let text = ''
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.nodeValue || node.parentElement?.closest('style,script,noscript,rt,[hidden]')) continue
      nodes.push({ start: text.length, node: node as Text })
      text += node.nodeValue
    }
    return { text, anchor(a, b) {
      const first = nodes.find(n => n.start + n.node.length > a)!
      const last = nodes.find(n => n.start + n.node.length >= b)!
      const range = doc.createRange()
      range.setStart(first.node, a - first.start)
      range.setEnd(last.node, b - last.start)
      return view.getCFI(index, range)
    } }
  } }
}
