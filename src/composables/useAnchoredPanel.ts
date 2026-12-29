import { watchPostEffect, type Ref } from 'vue'

/** Book links live inside translated (and sometimes scaled) chapter frames. */
export function referenceRect(anchor: Element) {
  const frame = anchor.ownerDocument.defaultView?.frameElement
  const box = frame?.getBoundingClientRect()
  const sx = box && frame?.clientWidth ? box.width / frame.clientWidth : 1
  const sy = box && frame?.clientHeight ? box.height / frame.clientHeight : 1
  const rect = anchor.getBoundingClientRect()
  return {
    x: (box?.left ?? 0) + (rect.left + rect.width / 2) * sx,
    top: (box?.top ?? 0) + rect.top * sy,
    bottom: (box?.top ?? 0) + rect.bottom * sy,
  }
}

export function useAnchoredPanel(panel: Ref<HTMLElement | undefined>, anchor: () => Element | undefined) {
  watchPostEffect(onCleanup => {
    const link = anchor()
    const el = panel.value
    const mask = el?.parentElement
    if (!el || !mask || !link) return
    const position = () => {
      const { x, top, bottom } = referenceRect(link)
      const style = getComputedStyle(mask)
      const left = parseFloat(style.paddingLeft)
      const right = mask.clientWidth - parseFloat(style.paddingRight)
      const start = parseFloat(style.paddingTop)
      const end = mask.clientHeight - parseFloat(style.paddingBottom)
      const gap = parseFloat(style.rowGap)
      const above = top - start - gap
      const below = end - bottom - gap
      const body = el.querySelector('.app-modal-body')
      const content = el.offsetHeight + (body ? body.scrollHeight - body.clientHeight : 0)
      const flip = below < content && above > below
      const offset = Math.max(left, Math.min(x - el.offsetWidth / 2, right - el.offsetWidth))
      const detached = Math.max(above, below) < 0 || !link.isConnected || bottom < start || top > end || x < 0 || x > mask.clientWidth
      const height = detached ? end - start : flip ? above : below
      el.style.maxHeight = `${Math.min(mask.clientHeight / 2, height)}px`
      el.style.left = `${offset}px`
      el.style.top = `${detached ? (start + end - el.offsetHeight) / 2 : flip ? top - gap - el.offsetHeight : bottom + gap}px`
      mask.style.setProperty('--tip-x', `${Math.max(offset + gap * 2, Math.min(x, offset + el.offsetWidth - gap * 2))}px`)
      mask.style.setProperty('--tip-y', `${flip ? top - gap : bottom + gap}px`)
      mask.dataset.side = detached ? 'none' : flip ? 'above' : 'below'
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(mask)
    observer.observe(el)
    observer.observe(link)
    const frame = link.ownerDocument.defaultView?.frameElement
    if (frame) observer.observe(frame)
    onCleanup(() => {
      observer.disconnect()
      el.style.removeProperty('left')
      el.style.removeProperty('top')
      el.style.removeProperty('max-height')
    })
  })
}
