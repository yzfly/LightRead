/**
 * 书自带配色与阅读底色的兜底 (issue #52 及同类反馈): 书的 CSS 写什么都有可能, 只靠选择器盖不全。
 * - 文字: 按实际算出的字色与它背后的底色比对比度, 几乎看不清的才换成主题字色, 看得清的保留书里的设计
 *   (夜间与墨水屏已由 readerTextColorCSS 整页覆盖, 这里接住优先级更高的书内写法; 浅色下接住浅底白字);
 * - 图片: 夜间把透明底的黑色线稿 (公式、插图、内嵌 SVG) 反色, 照片与自带底色的图不动。
 * 只改颜色, 不重排; 换主题时先还原再重新判断。改正文样式时的检查清单见 docs/reader-color-compat.md。
 */
export interface Rgba { r: number; g: number; b: number; a: number }

/** 低于这个对比度算看不清。书里刻意的浅灰注释 (#999 白底 2.8) 高于它, 不动 */
export const MIN_BOOK_CONTRAST = 2

const LINE_ART = 'data-lr-lineart'
const KEEP_INK = 'data-lr-keep-ink'
const SAMPLE = 48

export const lineArtCSS = (dark: boolean): string =>
  dark ? `[${LINE_ART}] { filter: invert(1) hue-rotate(180deg) !important; }` : ''

/** #rgb / #rrggbb / rgb() / rgba(); 其他写法 (渐变、color()) 返回 null, 由调用方当作不处理 */
export function parseColor(value: string): Rgba | null {
  const text = value.trim().toLowerCase()
  if (text === 'transparent') return { r: 0, g: 0, b: 0, a: 0 }
  const hex = /^#([\da-f]{3}|[\da-f]{6})$/.exec(text)?.[1]
  if (hex) {
    const full = hex.length === 3 ? hex.replace(/./g, '$&$&') : hex
    const n = Number.parseInt(full, 16)
    return { r: n >> 16, g: (n >> 8) & 255, b: n & 255, a: 1 }
  }
  const parts = /^rgba?\(([^)]+)\)$/.exec(text)?.[1].split(/[\s,/]+/).filter(Boolean)
  if (!parts || parts.length < 3) return null
  const [r, g, b] = parts.map(Number)
  const alpha = parts[3]
  const a = alpha === undefined ? 1 : alpha.endsWith('%') ? parseFloat(alpha) / 100 : Number(alpha)
  return [r, g, b, a].every(Number.isFinite) ? { r, g, b, a } : null
}

export function luminance({ r, g, b }: Rgba): number {
  const linear = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

/** 半透明的颜色先叠到底色上 */
export function blend(top: Rgba, under: Rgba): Rgba {
  const mix = (a: number, b: number) => a * top.a + b * (1 - top.a)
  return { r: mix(top.r, under.r), g: mix(top.g, under.g), b: mix(top.b, under.b), a: 1 }
}

export function contrast(a: Rgba, b: Rgba): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** 一张图的像素 (RGBA) 是不是透明底的深色线稿: 有成片透明, 画出来的部分几乎都是深灰到黑 */
export function isDarkLineArt(pixels: ArrayLike<number>): boolean {
  let clear = 0
  let ink = 0
  let dark = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 24) { clear++; continue }
    ink++
    const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2])
    const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2])
    if (max < 110 && max - min < 40) dark++
  }
  return ink > 0 && clear / (clear + ink) > 0.2 && dark / ink > 0.9
}

export interface PageColors { bg: string; fg: string; dark: boolean }

/** 改过字色的元素 → 书里原来的行内写法 */
const originals = new WeakMap<Document, Map<HTMLElement, [value: string, priority: string]>>()
/** 每个文档最近一次用的配色: 图片晚于换主题才加载好时按它判断 */
const current = new WeakMap<Document, PageColors>()

function restore(doc: Document) {
  for (const [el, [value, priority]] of originals.get(doc) ?? []) {
    if (value) el.style.setProperty('color', value, priority)
    else el.style.removeProperty('color')
    // Chromium updates CSSOM inline edits incrementally and then misses a stylesheet `!important` that should win
    // again (white text stayed white after light -> night). Rewriting the attribute forces a full recalculation.
    const inline = el.getAttribute('style')
    el.removeAttribute('style')
    if (inline) el.setAttribute('style', inline)
  }
  originals.delete(doc)
  for (const el of doc.querySelectorAll(`[${LINE_ART}]`)) el.removeAttribute(LINE_ART)
}

/** 直接含有文字的元素 */
function textElements(doc: Document): Set<HTMLElement> {
  const out = new Set<HTMLElement>()
  const walker = doc.createTreeWalker(doc.body, 4 /* SHOW_TEXT */)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement
    if (el && 'style' in el && !out.has(el) && /\S/.test(node.nodeValue ?? '')) out.add(el)
  }
  return out
}

function unreadable(doc: Document, view: Window, page: Rgba, fg: Rgba): HTMLElement[] {
  // 每个元素背后的底色; null 表示有背景图, 判断不了, 不动
  const backdrops = new Map<Element, Rgba | null>()
  // Styled HTML keeps its own page background. Include both roots in the contrast calculation.
  const htmlPage = doc.documentElement.hasAttribute('data-lr-html-page')
  const keepInk: HTMLElement[] = []
  if (!htmlPage) {
    backdrops.set(doc.body, page)
    backdrops.set(doc.documentElement, page)
  }
  const backdrop = (el: Element): Rgba | null => {
    const known = backdrops.get(el)
    if (known !== undefined) return known
    const style = view.getComputedStyle(el)
    let result: Rgba | null = null
    if (style.backgroundImage === 'none') {
      const under = el.parentElement ? backdrop(el.parentElement) : page
      const own = parseColor(style.backgroundColor)
      result = under && own ? blend(own, under) : null
    }
    backdrops.set(el, result)
    return result
  }
  const fixes = [...textElements(doc)].filter(el => {
    // 内嵌 SVG 的文字看 fill, 归线稿处理
    if (el.namespaceURI?.endsWith('/svg')) return false
    const bg = backdrop(el)
    const color = bg && parseColor(view.getComputedStyle(el).color)
    // 全透明的字是书里有意藏起来的 (答案、锚点)
    if (!bg || !color || !color.a) return false
    const now = contrast(blend(color, bg), bg)
    // 换成主题字色也不会更清楚的 (书里自带深色底块) 保持原样
    if (htmlPage && now >= MIN_BOOK_CONTRAST && contrast(fg, bg) < 3) keepInk.push(el)
    return now < MIN_BOOK_CONTRAST && contrast(fg, bg) > now
  })
  if (htmlPage) {
    // Use the author's readable ink for keyword highlights on contrasting panels.
    for (const el of doc.querySelectorAll(`[${KEEP_INK}]`)) el.removeAttribute(KEEP_INK)
    for (const el of keepInk) el.setAttribute(KEEP_INK, '')
  }
  return fixes
}

function markSvg(svg: SVGSVGElement, view: Window) {
  if (svg.querySelector('image, foreignObject') || svg.parentElement?.closest('svg')) return
  let shapes = 0
  for (const el of svg.querySelectorAll('path, line, polyline, polygon, rect, circle, ellipse, text')) {
    const style = view.getComputedStyle(el)
    for (const paint of [style.fill, style.stroke]) {
      if (!paint || paint === 'none') continue
      const color = parseColor(paint)
      // 渐变、彩色或浅色的部分: 是配好色的插图, 不反色
      if (!color || luminance(color) > 0.15 || Math.max(color.r, color.g, color.b) - Math.min(color.r, color.g, color.b) > 40) return
      if (color.a) shapes++
    }
  }
  if (shapes) svg.setAttribute(LINE_ART, '')
}

function markImage(img: HTMLImageElement) {
  const doc = img.ownerDocument
  if (!img.naturalWidth || !current.get(doc)?.dark) return
  try {
    const canvas = doc.createElement('canvas')
    canvas.width = canvas.height = SAMPLE
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return
    ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE)
    if (isDarkLineArt(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data)) img.setAttribute(LINE_ART, '')
  } catch { /* 跨域图片读不了像素, 保持原样 */ }
}

/** 一章的配色兜底: 分节加载后、换主题或排版后调用。样式须已注入 (getReaderCSS) */
export function harmonizeBookColors(doc: Document | null | undefined, colors: PageColors): void {
  const view = doc?.defaultView
  if (!doc?.body || !view) return
  restore(doc)
  current.set(doc, colors)
  const page = parseColor(colors.bg)
  const fg = parseColor(colors.fg)
  if (!page || !fg) return
  // 先全部判断再改, 免得每改一处就重算一次样式
  const fixes = unreadable(doc, view, page, fg)
  if (fixes.length) {
    originals.set(doc, new Map(fixes.map(el => [el, [el.style.getPropertyValue('color'), el.style.getPropertyPriority('color')]])))
    for (const el of fixes) el.style.setProperty('color', colors.fg, 'important')
  }
  if (!colors.dark) return
  for (const svg of doc.querySelectorAll('svg')) markSvg(svg, view)
  for (const img of doc.images) {
    if (img.complete) markImage(img)
    else img.addEventListener('load', () => markImage(img), { once: true })
  }
}
