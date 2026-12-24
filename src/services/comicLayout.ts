export type ComicLayoutPrefs = {
  comicSpread: 'original' | 'single' | 'double'
  comicDirection: 'original' | 'ltr' | 'rtl'
}

type ComicBook = {
  dir?: string
  rendition?: { layout?: string; spread?: string }
}

/** 在固定版式书打开前应用漫画偏好；重排书保持完全不变。 */
export function comicLayout<T extends ComicBook>(book: T) {
  const originalDir = book.dir
  const originalSpread = book.rendition?.spread
  return (prefs: ComicLayoutPrefs) => {
    if (book.rendition?.layout !== 'pre-paginated') return book
    book.rendition.spread = prefs.comicSpread === 'double' ? 'both'
      : prefs.comicSpread === 'single' ? 'none' : originalSpread
    if (prefs.comicDirection === 'original') {
      if (originalDir === undefined) delete book.dir
      else book.dir = originalDir
    } else book.dir = prefs.comicDirection
    return book
  }
}
