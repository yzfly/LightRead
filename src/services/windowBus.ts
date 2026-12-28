/*
 * Several books can be open at once, each in its own window (desktop app) or browser tab (web).
 * All of them share the library and the settings, so they tell each other what changed.
 * Kept free of other app modules: the settings store imports it.
 */
import type { Changes } from './mergeChanges.ts'

export type WindowMessage =
  | { type: 'settings'; changes: Changes }
  | { type: 'progress'; id: string; location: string; progress: number; lastReadAt: number }
  /** A book started to be read aloud: the other windows pause */
  | { type: 'listening' }
  | { type: 'removed'; id: string }
  /** A book window has saved everything and is about to close */
  | { type: 'closed' }
  /** For the main window: a page that has no place in a book window */
  | { type: 'show'; path: string }

const EVENT = 'lightread-windows'
const LABEL = /^book-/

function currentLabel(): string {
  const internals = (globalThis as any).window?.__TAURI_INTERNALS__
  return internals?.metadata?.currentWindow?.label ?? ''
}

const inTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** This page is the window of a single book: no library, and no background work */
export const isBookWindow = LABEL.test(currentLabel())

const self = Math.random().toString(36).slice(2)
let channel: BroadcastChannel | undefined
const web = () => channel ??= typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(EVENT)

export async function tellWindows(message: WindowMessage): Promise<void> {
  try {
    if (inTauri()) await (await import('@tauri-apps/api/event')).emit(EVENT, { from: self, message })
    else web()?.postMessage({ from: self, message })
  } catch { /* the other windows catch up when they reload */ }
}

export function onWindowMessage(run: (message: WindowMessage) => void): () => void {
  const receive = (data: { from: string; message: WindowMessage } | undefined) => {
    if (data?.message && data.from !== self) run(data.message)
  }
  if (!inTauri()) {
    const listen = (e: MessageEvent) => receive(e.data)
    web()?.addEventListener('message', listen)
    return () => channel?.removeEventListener('message', listen)
  }
  let stopped = false
  let stop: (() => void) | undefined
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen<{ from: string; message: WindowMessage }>(EVENT, e => receive(e.payload)))
    .then(off => { if (stopped) off(); else stop = off })
    .catch(() => {})
  return () => { stopped = true; stop?.() }
}
