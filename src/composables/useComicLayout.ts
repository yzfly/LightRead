import { watch } from 'vue'
import { comicLayout, type ComicLayoutPrefs } from '../services/comicLayout'
import { logEvent } from '../services/diagnostics'

function fitMobiPage({ detail: { doc } }: CustomEvent<{ doc: Document }>) {
  const { body, images } = doc
  if (!body || images.length !== 1 || body.textContent?.trim()
    || body.querySelector('svg, canvas, video, object, map, [data-app-amzn-magnify]')) return
  const image = images[0]
  if (!image.naturalWidth || !image.naturalHeight) return
  Object.assign(image.style, {
    position: 'fixed', inset: '0', margin: '0', padding: '0', transform: 'none',
    width: '100vw', height: '100vh', maxWidth: 'none', maxHeight: 'none',
    objectFit: 'contain', objectPosition: 'center',
  })
}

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
  return (book: Parameters<typeof comicLayout>[0] & { mobi?: unknown }) => {
    if (book.rendition?.layout !== 'pre-paginated') return
    if (book.mobi) view().addEventListener('load', fitMobiPage)
    apply = comicLayout(book)
    apply(prefs())
  }
}
