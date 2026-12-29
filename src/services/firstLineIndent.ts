/** First-line indent for reflowable prose. Never edit text nodes or annotation offsets. */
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
    : `p[${FLUSH}] { text-indent: 0 !important; }
       p[${FLUSH}="spaces"] { text-indent: var(--lr-leading-space) !important; }`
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

/** Cancel literal leading spaces visually. Measure in em so the offset scales with the book font. */
function leadingWidth(p: HTMLElement, spaces: string, style: CSSStyleDeclaration): number {
  const doc = p.ownerDocument
  const walker = doc.createTreeWalker(p, 4 /* SHOW_TEXT */)
  const range = doc.createRange()
  let left = spaces.length
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue ?? ''
    const start = text.match(/^[ \t\r\n\f]*/)![0].length
    if (start === text.length) continue
    if (left === spaces.length) range.setStart(n, start)
    const count = Math.min(left, text.length - start)
    left -= count
    if (!left) {
      range.setEnd(n, start + count)
      const rect = range.getBoundingClientRect()
      const inline = style.writingMode.startsWith('vertical') ? rect.height : rect.width
      return inline / parseFloat(style.fontSize) || spaces.length
    }
  }
  return spaces.length
}

export function applyFirstLineIndent(doc: Document, mode: FirstLineIndent | undefined): void {
  for (const p of doc.querySelectorAll<HTMLElement>(`p[${MARK}], p[${FLUSH}]`)) {
    p.removeAttribute(MARK)
    if (p.getAttribute(FLUSH) === 'spaces') p.style.removeProperty('--lr-leading-space')
    p.removeAttribute(FLUSH)
  }
  const view = doc.defaultView
  if (!view || mode === undefined) return
  // Read the book's own styles before writing any marks, avoiding layout per paragraph.
  const marks: [HTMLElement, number][] = []
  for (const p of doc.querySelectorAll('p')) {
    if (p.closest(KEEP)) continue
    const names = `${p.className} ${p.parentElement?.className ?? ''}`
    const text = p.textContent ?? ''
    const style = view.getComputedStyle(p)
    if (mode === 'two') {
      if (needsIndent(text, style, names)) marks.push([p, 0])
    } else {
      const indent = parseFloat(style.textIndent) || 0
      const spaces = LEADING.exec(text)?.[1]
      if ((!spaces && indent <= 0.5) || indent < -0.5 || !isProse(text, style, names)) continue
      marks.push([p, spaces ? leadingWidth(p, spaces, style) : 0])
    }
  }
  for (const [p, width] of marks) {
    if (width) p.style.setProperty('--lr-leading-space', `-${width}em`)
    p.setAttribute(mode === 'two' ? MARK : FLUSH, width ? 'spaces' : '')
  }
}
