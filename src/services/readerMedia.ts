import { onScopeDispose, shallowRef } from 'vue'

const epubType = (el: Element) => el.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? el.getAttribute('epub:type') ?? ''
const noteSelector = '[role="doc-footnote"],[role="doc-endnote"],.duokan-footnote-item,.footnote,.endnote,aside,li'

export function noteLink(a: Element, href: string) {
  return /\bnoteref\b/i.test(epubType(a)) || a.getAttribute('role') === 'doc-noteref'
    || !!a.closest('.duokan-footnote, .noteref, .footnote-ref, sup')
    || !!a.querySelector('.duokan-footnote, sup')
    || /#(?:duokan[-_])?(?:footnote|endnote|note|fn|ftn|n[-_]?\d)(?!ref)/i.test(href)
}

export function noteText(node: Element | null) {
  const block = node?.closest(noteSelector) ?? node?.closest('p,div') ?? node
  if (!block) return ''
  const copy = block.cloneNode(true) as Element
  for (const el of copy.querySelectorAll('script,style,[role="doc-backlink"],.footnote-backref,br,p')) {
    if (el.localName === 'p' || el.localName === 'br') el.before('\n')
    else el.remove()
  }
  return copy.textContent?.trim() || ''
}

/** 漫画和逐页图片的书: 整屏都是图, 轻点要翻页, 不能弹放大窗 */
export function imagesArePages(view: any) {
  if (view?.isFixedLayout) return true
  const sizes = (view?.book?.sections ?? [])
    .filter((s: any) => s.linear !== 'no' && s.size > 0).map((s: any) => s.size).sort((a: number, b: number) => a - b)
  return sizes.length >= 8 && sizes[sizes.length >> 1] < 2048
}

export function useReaderMedia() {
  const media = shallowRef<{ image?: string; text: string; anchor?: Element; focus?: { x: number; y: number } }>()
  let request = 0
  function close() { request++; media.value = undefined }
  onScopeDispose(close)
  function zoom(target?: Element | null, point?: Pick<MouseEvent, 'clientX' | 'clientY'>) {
    const el = target?.closest('img,svg image') as HTMLImageElement | null
    const image = el?.currentSrc || el?.getAttribute('src') || el?.getAttribute('href') || el?.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
    if (!image || !/^(blob:|data:image\/)/i.test(image)) return false
    request++
    const rect = point && el?.getBoundingClientRect()
    const focus = point && rect?.width && rect.height
      ? { x: (point.clientX - rect.left) / rect.width, y: (point.clientY - rect.top) / rect.height }
      : undefined
    media.value = { image, text: el?.getAttribute('alt') || '', focus }
    return true
  }
  function inspectImage(target: Element | null, point?: Pick<MouseEvent, 'clientX' | 'clientY'>) {
    if (!target || target.closest('a') || target.ownerDocument.getSelection()?.isCollapsed === false) return false
    return zoom(target, point)
  }
  async function link(e: CustomEvent) {
    const { a, href } = e.detail
    if (!noteLink(a, href)) return
    e.preventDefault()
    const view = e.currentTarget as any
    const id = ++request
    try {
      const { index, anchor } = await view.book.resolveHref(href)
      const doc = view.renderer.getContents().find((item: any) => item.index === index)?.doc
        ?? await view.book.sections[index]?.createDocument?.()
      const text = (doc && noteText(anchor(doc))) || a.getAttribute('title')?.trim()
      if (id !== request) return
      if (text) {
        media.value = { text, anchor: a }
        return
      }
    } catch { /* fall back to the reader's ordinary link handling */ }
    if (id === request) await view.goTo(href).catch(() => {})
  }
  return { media, close, zoom, inspectImage, link }
}
