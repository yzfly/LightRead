export type ReadingWidth = 'auto' | 'wide' | 'full'

// Keep authored cards and tables together at the normal desktop reading width.
export const HTML_PAGE_WIDTH = 1080

export function paragraphSpacingCSS(spacing: number, styledPage: boolean): string {
  if (!(spacing > 0)) return ''
  const margin = Math.min(2, spacing)
  return styledPage
    ? `:where(p + p) { margin-block-start: ${margin}em; }`
    : `p + p { margin-block-start: ${margin}em !important; }`
}

export function readerWidth(choice: ReadingWidth, defaultWidth: number) {
  if (choice === 'full') return 8192
  if (choice === 'wide') return Math.max(1200, defaultWidth)
  return defaultWidth
}

/** 夜间与墨水屏 (cover) 整页用主题字色、去掉文字底色; 其余主题保留书里的配色, 看不清的由 bookContrast 兜底 */
export function readerTextColorCSS(cover: boolean, link: string): string {
  if (!cover) return `a:any-link { color: ${link}; }`
  return `body :not(a:any-link) { color: inherit !important; }
    body :not(aside[epub|type~="footnote"]):not(:empty) { background-color: transparent !important; }
    body a:any-link { color: ${link} !important; }`
}

/** 接受 fff / #FFF / ffead1 等写法, 统一成 #rrggbb; 认不出返回 undefined */
export function normalizeHex(input: string) {
  const hex = input.trim().toLowerCase().replace(/^#/, '')
  if (/^[a-f\d]{6}$/.test(hex)) return '#' + hex
  if (/^[a-f\d]{3}$/.test(hex)) return '#' + hex.replace(/./g, '$&$&')
}

export function paperPalette(hex?: string) {
  if (!hex || !/^#[a-f\d]{6}$/i.test(hex)) return
  const linear = (start: number) => {
    const c = Number.parseInt(hex.slice(start, start + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  const light = 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5)
  const dark = light < 0.179
  return {
    theme: dark ? 'dark' as const : 'light' as const,
    colors: { bg: hex, fg: dark ? '#ffffff' : '#000000', link: dark ? '#d2edff' : '#003668' },
  }
}
