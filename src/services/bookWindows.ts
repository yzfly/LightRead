/** Opening books in windows of their own. The native side is src-tauri/src/book_windows.rs; on the web it is a new tab. */
import type { Router } from 'vue-router'
import type { BookMeta } from '../storage'
import { isTauri } from '../storage/types'
import { saveSettingsNow, useSettings } from '../stores/settings'
import { listeningSession } from '../composables/useListeningSession'
import { t } from '../i18n'
import { UI } from '../i18n/ui'
import { readerPath } from './readerRoute'
import { toast } from './toast'
import { onWindowMessage, tellWindows } from './windowBus'

type Book = Pick<BookMeta, 'id' | 'format' | 'title'>

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  return (await import('@tauri-apps/api/core')).invoke<T>(command, args)
}

/** Bring the book's own window to the front; false when it has none */
export async function focusBookWindow(id: string): Promise<boolean> {
  if (!isTauri()) return false
  return call<boolean>('book_window_focus', { id }).catch(() => false)
}

export async function openBookWindow(book: Book): Promise<void> {
  const route = readerPath(book)
  // Still being read aloud behind the library: one book is never open twice
  if (listeningSession.value?.path.endsWith('/' + book.id)) listeningSession.value.stop()
  if (!isTauri()) {
    window.open('#' + route, '_blank')
    return
  }
  try {
    await call('book_window_open', { id: book.id, route, title: book.title })
  } catch (error) {
    toast(t('window.openFailed', { msg: String((error as Error)?.message ?? error) }), 'error', 6000)
  }
}

/** Open a book the way the reader chose: in the main window, or always in a window of its own (desktop app) */
export async function openBookHere(router: Router, book: Pick<Book, 'id' | 'format'> & { title?: string }): Promise<void> {
  if (UI !== 'mobile' && isTauri()) {
    if (useSettings().bookWindows) return openBookWindow({ ...book, title: book.title ?? '' })
    if (await focusBookWindow(book.id)) return
  }
  await router.push(readerPath(book))
}

/** Where files opened from the system go: the main window takes one if no book is open there, the others get windows */
export function placeOpened(ids: string[], main: { reading: boolean; bookId?: string }) {
  const rest = [...new Set(ids)].filter(id => id !== main.bookId)
  return main.reading ? { here: undefined, windows: rest } : { here: rest[0], windows: rest.slice(1) }
}

const READING = /^\/read(?:-paper|-djvu)?\//
export const CLOSED_PATH = '/closed'

/**
 * A book window only shows its book. Going back to the library closes it; every other page opens in the main window.
 * `written` resolves when everything the reader page saves on leaving is stored.
 */
export function startBookWindow(router: Router, written: () => Promise<unknown>): () => void {
  let closing = false
  router.addRoute({ path: CLOSED_PATH, component: { render: () => null } })
  async function close(showMain: boolean) {
    if (closing) return
    closing = true
    if (showMain) void call('book_window_leave', { showMain: true, close: false }).catch(() => {})
    listeningSession.value?.stop()
    // The reader saves its place while it is taken down
    await router.replace(CLOSED_PATH).catch(() => {})
    await new Promise(resolve => setTimeout(resolve, 50))
    await Promise.race([written(), new Promise(resolve => setTimeout(resolve, 4000))])
    await saveSettingsNow()
    await tellWindows({ type: 'closed' })
    await call('book_window_leave', { showMain: false, close: true })
  }
  const stopGuard = router.beforeEach(to => {
    if (READING.test(to.path) || to.path === CLOSED_PATH) return
    if (to.path === '/library' || to.path === '/papers') void close(true)
    else {
      void tellWindows({ type: 'show', path: to.fullPath })
      void call('book_window_leave', { showMain: true, close: false }).catch(() => {})
    }
    return false
  })
  const stopMessages = onWindowMessage(message => {
    if (message.type === 'removed' && router.currentRoute.value.params.id === message.id) void close(false)
  })
  let stopClose: (() => void) | undefined
  // With a listener on this event, the window waits for us instead of closing at once
  void import('@tauri-apps/api/window')
    .then(({ getCurrentWindow }) => getCurrentWindow().listen('tauri://close-requested', () => { void close(false) }))
    .then(off => { stopClose = off })
  return () => {
    stopGuard()
    stopMessages()
    stopClose?.()
  }
}
