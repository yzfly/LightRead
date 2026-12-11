/**
 * 整本翻译的 DOM 一侧: 分节里哪些是「段落」、段落 → 带占位符的原文 (bookTranslateCore 的协议)、
 * 译文 → 克隆原文里的元素填回占位符, 尽量保住强调、链接、注释号、图片和诗行换行。
 * 只读不改原文节点 (CFI 不变); 译文挂在哪里由阅读页决定。
 */
import { INERT_ATTR, isInertNode } from './bilingualCore.ts'
import {
  escapeLiteral, plainText, segKey, slotsIn, splitTagged, tokenize, unescapeLiteral,
  type Seg, type Slot,
} from './bookTranslateCore.ts'

/** 当作「一段」的元素: 自身不再包含块级子元素 (与双语对照相同) */
const LEAF_TAGS = 'p,li,blockquote,h1,h2,h3,h4,h5,h6,dd,dt,figcaption,div,caption'
const BLOCK_SELECTOR = 'p,li,blockquote,h1,h2,h3,h4,h5,h6,dd,dt,figcaption,div,caption,table,ul,ol,dl,pre,section,article,figure,hr,math,svg'
const SKIP_ANCESTOR = 'pre,table,nav,svg,math,code,script,style'
const HEADING = /^h[1-6]$/
const CJK = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303f\\uff00-\\uffef'
const CJK_GAP = new RegExp(`(?<=[${CJK}]) (?=[${CJK}])`, 'gu')

/** 成对占位符: 有样式意义的行内元素 */
const PAIR_TAGS = new Set(['em', 'strong', 'i', 'b', 'u', 's', 'a', 'sub', 'sup', 'small', 'cite', 'q', 'mark', 'del', 'ins', 'dfn', 'var', 'span', 'big', 'tt'])
/** 原样保留: 不翻译、整个克隆 */
const ATOM_TAGS = new Set(['img', 'svg', 'math', 'code', 'kbd', 'samp', 'object', 'video', 'audio', 'iframe', 'input', 'image'])
/** 丢弃: 不进原文也不进译文 */
const DROP_TAGS = new Set(['rt', 'rp', 'script', 'style', 'template', 'wbr'])

/** 文本节点的原文 (简繁转换前); 缺省为当前文字 */
export type TextSource = (node: Text) => string

function isNoteRef(el: Element): boolean {
  const type = `${el.getAttribute('epub:type') ?? ''} ${el.getAttribute('role') ?? ''}`
  if (/noteref/.test(type)) return true
  const name = el.localName
  if (name !== 'a' && name !== 'sup') return false
  const linked = name === 'a' ? el.hasAttribute('href') : !!el.querySelector('a[href]')
  return linked && /^\s*[[(（［]?\s*(\d{1,3}|[*†‡§¶]+|[a-z])\s*[\])）］]?\s*$/i.test(el.textContent ?? '')
}

/**
 * span 只有带样式 / 语言时才算格式, 否则只当文字容器。Kobo kepub 把每句话包进 class="koboSpan" (阅读器用来定位),
 * 不是格式: 当成格式会让每句都成一对占位符, 整段找不到能拆开的地方 (K30 上 1.4 万字的一段整段送去, 超出上下文)。
 */
function meaningfulSpan(el: Element): boolean {
  const cls = (el.getAttribute('class') ?? '').split(/\s+/).filter(c => c && c !== 'koboSpan')
  return cls.length > 0 || el.hasAttribute('style') || el.hasAttribute('lang') || el.hasAttribute('xml:lang')
}

type Classified = 'drop' | 'atom' | 'break' | 'pair' | 'transparent'

function classify(el: Element): Classified {
  const name = el.localName
  if (DROP_TAGS.has(name) || el.hasAttribute(INERT_ATTR)) return 'drop'
  if (name === 'br') return 'break'
  if (ATOM_TAGS.has(name) || isNoteRef(el)) return 'atom'
  if (!/\S/.test(el.textContent ?? '')) return el.querySelector('img,svg,math,br') ? 'transparent' : 'drop'
  if (PAIR_TAGS.has(name) && (name !== 'span' || meaningfulSpan(el))) return 'pair'
  return 'transparent'
}

interface Walked {
  source: string
  slots: Slot[]
  /** 占位符编号 → 原文节点 */
  nodes: Map<number, Element>
}

function walk(block: Element, textOf: TextSource): Walked {
  const slots: Slot[] = []
  const nodes = new Map<number, Element>()
  let source = ''
  const visit = (parent: Node) => {
    for (let n = parent.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) {
        source += escapeLiteral(textOf(n as Text))
        continue
      }
      if (n.nodeType !== 1) continue
      const el = n as Element
      const kind = classify(el)
      if (kind === 'drop') continue
      if (kind === 'transparent') {
        visit(el)
        continue
      }
      const id = slots.length + 1
      nodes.set(id, el)
      if (kind === 'break') {
        slots.push({ id, kind: 'break' })
        source += `{${id}}`
      } else if (kind === 'atom') {
        slots.push({ id, kind: 'atom', tag: el.localName })
        source += `{${id}}`
      } else {
        slots.push({ id, kind: 'pair', tag: el.localName })
        source += `<${id}>`
        visit(el)
        source += `</${id}>`
      }
    }
  }
  visit(block)
  // 空白归一: 合并连续空白 (书里的换行缩进不是内容); 中日文之间的空白是排版折行留下的 (TXT 转来的书很常见), 去掉
  source = source.replace(/\s+/g, ' ').replace(CJK_GAP, '').trim()
  return { source, slots, nodes }
}

const ownText: TextSource = t => t.data

/** 段落 → 带占位符的原文与占位符表。textOf 用于取简繁转换前的原文 (zhConvert.originalText) */
export function serializeBlock(el: Element, textOf: TextSource = ownText): { source: string; slots: Slot[] } {
  const { source, slots } = walk(el, textOf)
  return { source, slots }
}

/**
 * 分节里要翻的段落 (文档顺序), 与它们的原文。超长的段落拆成几块 (Seg.part), 几块共用同一个 el;
 * 渲染时把各块译文按顺序 joinParts 接起来, 再对 el 调一次 renderTranslation。
 */
export function segmentSection(doc: Document, section: number, textOf: TextSource = ownText): { seg: Seg; el: Element }[] {
  const out: { seg: Seg; el: Element }[] = []
  const body = doc.body
  if (!body) return out
  let title: string | undefined
  let order = 0
  for (const el of Array.from(body.querySelectorAll(LEAF_TAGS))) {
    if (isInertNode(el) || el.closest(SKIP_ANCESTOR) || el.querySelector(BLOCK_SELECTOR)) continue
    const { source, slots } = walk(el, textOf)
    const plain = plainText(source)
    if (!/\p{L}/u.test(plain)) continue
    if (HEADING.test(el.localName)) title = plain
    const parts = splitTagged(source)
    parts.forEach((part, index) => {
      const seg: Seg = { key: segKey(part), section, order: order++, source: part, chars: plainText(part).length, slots: parts.length > 1 ? slotsIn(part, slots) : slots }
      if (title) seg.title = title
      if (parts.length > 1) seg.part = { index, count: parts.length }
      out.push({ el, seg })
    })
  }
  return out
}

function stripIds(el: Element) {
  el.removeAttribute('id')
  for (const d of Array.from(el.querySelectorAll('[id]'))) d.removeAttribute('id')
}

/**
 * 把 (已校验或已退化的) 译文变成节点: 成对占位符克隆原元素 (不带子节点) 包住译文,
 * 原样保留的元素整个克隆。克隆去掉 id (同一文档里不能重复, 注释回链仍指向原文)。
 * 译文里出现原文没有的编号时忽略该占位符。
 */
export function renderTranslation(seg: Pick<Seg, 'slots'>, text: string, sourceEl: Element, textOf: TextSource = ownText): DocumentFragment {
  const doc = sourceEl.ownerDocument
  const { nodes } = walk(sourceEl, textOf)
  const frag = doc.createDocumentFragment()
  const stack: Node[] = [frag]
  const top = () => stack[stack.length - 1]
  const kinds = new Map(seg.slots.map(s => [s.id, s.kind]))
  const open = new Map<number, Node>()
  for (const t of tokenize(text)) {
    if (t.kind === 'text') {
      const s = unescapeLiteral(t.text)
      if (s) top().appendChild(doc.createTextNode(s))
      continue
    }
    const src = nodes.get(t.id)
    if (!src) continue
    if (t.kind === 'open' && kinds.get(t.id) === 'pair') {
      const clone = src.cloneNode(false) as Element
      clone.removeAttribute('id')
      top().appendChild(clone)
      stack.push(clone)
      open.set(t.id, clone)
    } else if (t.kind === 'close' && open.has(t.id)) {
      const i = stack.indexOf(open.get(t.id)!)
      if (i > 0) stack.length = i
      open.delete(t.id)
    } else if (t.kind === 'atom' && kinds.get(t.id) !== 'pair') {
      const clone = src.cloneNode(true) as Element
      stripIds(clone)
      top().appendChild(clone)
    }
  }
  return frag
}

// ---- 正文里的显示 ----

/** 译文元素的类名 (段落的最后一个子元素, 带 INERT_ATTR: 其他遍历正文的模块都跳过它) */
export const TRANSLATION_CLASS = 'lr-bilingual'
/** 「仅译文」: 段落带这个属性时原文隐藏 (字号归零 + 子元素不显示), 原文节点一个不动, CFI 不变 */
export const ONLY_ATTR = 'data-lr-tr-only'
const STYLE_ID = 'lr-translation-style'

/**
 * 注入到每个分节文档里的样式。双语: 译文另起一行、稍小、半透明, 不能选中 (免得划线落在译文里)。
 * 仅译文: 原文字号归零, 译文按原文量好的字号 / 行高 / 段距 / 缩进 (rem, 跟着调字号缩放) 显示。
 */
const CSS = `
.${TRANSLATION_CLASS} {
  display: block;
  margin-top: 0.3em;
  text-indent: 0;
  font-size: 0.92em;
  font-weight: normal;
  font-style: normal;
  opacity: 0.72;
  -webkit-user-select: none;
  user-select: none;
}
.${TRANSLATION_CLASS}[data-pending] { opacity: 0.45; }
.${TRANSLATION_CLASS}[data-failed] { opacity: 0.45; font-size: 0.8em; }
[${ONLY_ATTR}] { font-size: 0 !important; }
[${ONLY_ATTR}] > :not(.${TRANSLATION_CLASS}) { display: none !important; }
[${ONLY_ATTR}] > .${TRANSLATION_CLASS} {
  margin: var(--lr-tr-mt, 0) 0 var(--lr-tr-mb, 0);
  text-indent: var(--lr-tr-indent, 0);
  font-size: var(--lr-tr-size, 1rem);
  line-height: var(--lr-tr-lh, normal);
  font-weight: inherit;
  font-style: inherit;
  opacity: 1;
}
`

function ensureStyle(doc: Document) {
  if (doc.getElementById(STYLE_ID)) return
  const style = doc.createElement('style')
  style.id = STYLE_ID
  style.setAttribute(INERT_ATTR, '')
  style.textContent = CSS
  ;(doc.head ?? doc.documentElement).appendChild(style)
}

/** 段落里已插入的译文元素 */
export function translationOf(el: Element): HTMLElement | null {
  const last = el.lastElementChild
  return last && last.hasAttribute(INERT_ATTR) && last.classList.contains(TRANSLATION_CLASS) ? (last as HTMLElement) : null
}

export interface ShowItem {
  el: Element
  /** 渲染好的译文; null 表示还在翻 (显示占位) */
  content: DocumentFragment | null
  lang: string
  pending: boolean
  /** 这段没译出来: 在原文下面显示这行说明 (不隐藏原文) */
  failed?: string
}

/** 仅译文: 原文的字号等换算成 rem 记在译文元素上 (原文字号归零后就量不到了) */
function measure(el: Element): Record<string, string> {
  const win = el.ownerDocument.defaultView
  if (!win) return {}
  const cs = win.getComputedStyle(el)
  const root = parseFloat(win.getComputedStyle(el.ownerDocument.documentElement).fontSize) || 16
  const size = parseFloat(cs.fontSize) || root
  const rem = (px: string) => `${(parseFloat(px) || 0) / root}rem`
  const lh = parseFloat(cs.lineHeight)
  return {
    '--lr-tr-size': `${size / root}rem`,
    '--lr-tr-lh': Number.isFinite(lh) && lh > 0 ? String(lh / size) : 'normal',
    '--lr-tr-mt': rem(cs.marginTop),
    '--lr-tr-mb': rem(cs.marginBottom),
    '--lr-tr-indent': rem(cs.textIndent),
  }
}

/**
 * 把译文放进段落 (段落的最后一个子元素)。仅译文时先把要隐藏原文的段落都量好再一起改,
 * 免得量一段改一段反复重排。
 */
export function showTranslations(items: ShowItem[], only: boolean) {
  if (!items.length) return
  const measured = new Map<Element, Record<string, string>>()
  if (only) {
    for (const it of items) {
      if (it.pending || it.failed || it.el.hasAttribute(ONLY_ATTR)) continue
      measured.set(it.el, measure(it.el))
    }
  }
  for (const it of items) {
    const doc = it.el.ownerDocument
    ensureStyle(doc)
    let span = translationOf(it.el)
    if (!span) {
      span = doc.createElement('span')
      span.className = TRANSLATION_CLASS
      span.setAttribute(INERT_ATTR, '')
      it.el.appendChild(span)
    }
    span.lang = it.lang
    span.replaceChildren(it.failed ? doc.createTextNode(it.failed) : (it.content ?? doc.createTextNode('…')))
    span.toggleAttribute('data-pending', it.pending)
    span.toggleAttribute('data-failed', !!it.failed)
    if (it.failed) it.el.removeAttribute(ONLY_ATTR)
    const vars = measured.get(it.el)
    if (vars) {
      for (const [k, v] of Object.entries(vars)) span.style.setProperty(k, v)
      it.el.setAttribute(ONLY_ATTR, '')
    }
  }
}

/** 去掉段落里的译文 (还没译出来、要换显示方式时) */
export function removeTranslation(el: Element) {
  translationOf(el)?.remove()
  el.removeAttribute(ONLY_ATTR)
}

/** 去掉文档里所有译文, 正文还原 */
export function clearTranslations(doc: Document) {
  for (const span of Array.from(doc.querySelectorAll(`.${TRANSLATION_CLASS}[${INERT_ATTR}]`))) span.remove()
  for (const el of Array.from(doc.querySelectorAll(`[${ONLY_ATTR}]`))) el.removeAttribute(ONLY_ATTR)
}
