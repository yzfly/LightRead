/** First-line indent for reflowable prose. Text may only change one character for one: annotation offsets depend on it. */
export type FirstLineIndent = 'none' | 'two'

const MARK = 'data-lr-indent'
const FLUSH = 'data-lr-flush'
const KEEP = 'li, dd, dt, td, th, figure, figcaption, blockquote, aside, header, footer, nav, pre, h1, h2, h3, h4, h5, h6, hgroup'
const VERSE = /(?:^|[\s_-])(?:poem|poetry|verse|stanza|epigraph|dedication|signature|caption|center|centre)(?:$|[\s_\d-])/i
const LEADING = /^[ \t\r\n\f]*([\u3000\u00a0\u2002\u2003]+)/

export function firstLineIndentCSS(mode: FirstLineIndent | undefined): string {
  if (mode === undefined) return ''
  return mode === 'two'
    ? `p[${MARK}] { text-indent: 2em !important; }`
    : `p[${FLUSH}] { text-indent: 0 !important; }`
}

interface ParagraphStyle { textAlign: string; textIndent: string; display: string }

function isProse(text: string, style: ParagraphStyle, className: string) {
  return !!text.trim() && !VERSE.test(className)
    && !/^(?:center|right|end|-webkit-center|-webkit-right)$/.test(style.textAlign)
    && !/flex|grid|none/.test(style.display)
}

export function needsIndent(text: string, style: ParagraphStyle, className = ''): boolean {
  return isProse(text, style, className) && !LEADING.test(text) && Math.abs(parseFloat(style.textIndent) || 0) <= 0.5
}

/** Renders nothing, takes no letter spacing and is never stretched by justification; still white space to trim() and \s. */
const HIDDEN = '\ufeff'
interface Hidden { node: Text; at: number; spaces: string }
/** What the book had, so the spaces can come back. Kept for the life of the paragraph. */
const hidden = new WeakMap<Element, Hidden[]>()

/**
 * Swap the leading spaces for hidden characters, one for one, so every text offset stays valid.
 * Moving the line with a negative indent cannot work: justified lines stretch the spaces by an amount
 * that depends on the indent itself. replaceData keeps live ranges and selections in place.
 */
function hideSpaces(p: Element, spaces: string): void {
  const found: Hidden[] = []
  const walker = p.ownerDocument.createTreeWalker(p, 4 /* SHOW_TEXT */)
  let done = 0
  for (let n = walker.nextNode() as Text | null; n && done < spaces.length; n = walker.nextNode() as Text | null) {
    const at = done ? 0 : n.data.search(/[^ \t\r\n\f]/)
    if (at < 0) continue
    const part = spaces.slice(done, done + n.data.length - at)
    if (!part || n.data.substr(at, part.length) !== part) break
    n.replaceData(at, part.length, HIDDEN.repeat(part.length))
    found.push({ node: n, at, spaces: part })
    done += part.length
  }
  if (found.length) hidden.set(p, found)
}

function showSpaces(p: Element): void {
  for (const { node, at, spaces } of hidden.get(p) ?? []) {
    if (node.data.substr(at, spaces.length) === HIDDEN.repeat(spaces.length)) node.replaceData(at, spaces.length, spaces)
  }
}

/** Text taken from the page (copy, highlights) with the hidden characters turned back into spaces. */
export const withLeadingSpaces = (text: string) => text.replaceAll(HIDDEN, '\u3000')

/** Copy handler for section documents: the clipboard gets the book's spaces, not the hidden characters. */
export function copyWithLeadingSpaces(e: ClipboardEvent): void {
  const text = (e.currentTarget as Document).getSelection()?.toString() ?? ''
  if (!text.includes(HIDDEN) || !e.clipboardData) return
  e.clipboardData.setData('text/plain', withLeadingSpaces(text))
  e.preventDefault()
}

export function applyFirstLineIndent(doc: Document, mode: FirstLineIndent | undefined): void {
  for (const p of doc.querySelectorAll<HTMLElement>(`p[${MARK}], p[${FLUSH}]`)) {
    p.removeAttribute(MARK)
    p.removeAttribute(FLUSH)
  }
  const view = doc.defaultView
  const paragraphs = [...doc.querySelectorAll('p')]
  for (const p of paragraphs) showSpaces(p)
  if (!view || mode === undefined) return
  // Read the book's own styles before writing any marks, avoiding layout per paragraph.
  const marks: [HTMLElement, string][] = []
  for (const p of paragraphs) {
    if (p.closest(KEEP)) continue
    const names = `${p.className} ${p.parentElement?.className ?? ''}`
    const text = p.textContent ?? ''
    const style = view.getComputedStyle(p)
    if (mode === 'two') {
      if (needsIndent(text, style, names)) marks.push([p, ''])
    } else {
      const indent = parseFloat(style.textIndent) || 0
      const spaces = LEADING.exec(text)?.[1] ?? ''
      if ((!spaces && indent <= 0.5) || indent < -0.5 || !isProse(text, style, names)) continue
      marks.push([p, spaces])
    }
  }
  for (const [p, spaces] of marks) {
    if (spaces) hideSpaces(p, spaces)
    p.setAttribute(mode === 'two' ? MARK : FLUSH, '')
  }
}
