import { watch } from 'vue'
import { comicLayout, type ComicLayoutPrefs } from '../services/comicLayout'
import { logEvent } from '../services/diagnostics'

/** 只重建固定版式的跨页表，不重开文件。快速连点时等上一次 iframe 加载完。 */
export function useComicLayout(view: () => any, prefs: () => ComicLayoutPrefs) {
  let apply: ReturnType<typeof comicLayout> | undefined
  let pending = Promise.resolve()
  watch([() => prefs().comicSpread, () => prefs().comicDirection], () => {
    const renderer = view()?.renderer
    if (!apply || !renderer) return
    pending = pending.then(async () => {
      if (!apply || view()?.renderer !== renderer) return
      const index = renderer.index
      renderer.open(apply(prefs()))
      if (index >= 0) await renderer.goTo({ index })
    }).catch(() => logEvent('warn', 'comic', 'layout update failed'))
  })
  return (book: Parameters<typeof comicLayout>[0]) => {
    if (book.rendition?.layout !== 'pre-paginated') return
    apply = comicLayout(book)
    apply(prefs())
  }
}
