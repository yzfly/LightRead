/**
 * 段首缩进两字 (反馈 689da386): 有的中文电子书段首没有缩进。
 * 只补缺的: 书里已经缩进的 (样式或全角空格)、居中 / 靠右的、诗词、列表、表格、图注、只有图片的段落不动。
 * 这些要看实际样式才知道, CSS 选择器判断不了, 所以给该缩进的段落打标记, 由 firstLineIndentCSS 生效。
 */
export type FirstLineIndent = 'original' | 'two'

const MARK = 'data-lr-indent'
/** 这些容器里的段落有自己的版式 */
const KEEP = 'li, dd, dt, td, th, figure, figcaption, blockquote, aside, header, footer, nav, pre, h1, h2, h3, h4, h5, h6, hgroup'
const VERSE = /(?:^|[\s_-])(?:poem|poetry|verse|stanza|epigraph|dedication|signature|caption|center|centre)(?:$|[\s_\d-])/i

export const firstLineIndentCSS = (mode: FirstLineIndent | undefined): string =>
  mode === 'two' ? `p[${MARK}] { text-indent: 2em !important; }` : ''

interface ParagraphStyle { textAlign: string; textIndent: string; display: string }

/** 一段该不该补缩进; text 是段落原文 (不去首尾空白) */
export function needsIndent(text: string, style: ParagraphStyle, className = ''): boolean {
  // 源码里的换行和空格不算; 全角空格与不换行空格是书里自己排的缩进
  const body = text.replace(/^[ \t\r\n\f]+/, '')
  if (!body.trim() || /^[\u3000\u00a0\u2002\u2003]/.test(body)) return false
  if (/^(?:center|right|end|-webkit-center|-webkit-right)$/.test(style.textAlign)) return false
  if (Math.abs(parseFloat(style.textIndent) || 0) > 0.5) return false
  if (/flex|grid|none/.test(style.display)) return false
  return !VERSE.test(className)
}

/** 给一章里该缩进的段落打 / 去标记; 在排版之前调用, 不改文字和结构, 划线位置不受影响 */
export function applyFirstLineIndent(doc: Document, mode: FirstLineIndent | undefined): void {
  for (const p of doc.querySelectorAll(`p[${MARK}]`)) p.removeAttribute(MARK)
  const view = doc.defaultView
  if (mode !== 'two' || !view) return
  // 先全部判断再改, 免得每改一段就重算一次样式
  const marked = [...doc.querySelectorAll('p')].filter(p => {
    if (p.closest(KEEP)) return false
    const names = `${p.className} ${p.parentElement?.className ?? ''}`
    return needsIndent(p.textContent ?? '', view.getComputedStyle(p), names)
  })
  for (const p of marked) p.setAttribute(MARK, '')
}
