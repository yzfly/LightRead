import { shallowRef } from 'vue'
import type { Router } from 'vue-router'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { importFile } from './importer'
import { getStorage } from '../storage'
import { findLocalCopy } from './findLocalCopy'
import { UI } from '../i18n/ui'
import { focusBookWindow, openBookWindow, placeOpened } from './bookWindows'
import { readerPath } from './readerRoute'
import { useLibrary } from '../stores/library'
import { useSettings } from '../stores/settings'
import { t } from '../i18n'
import { toast } from './toast'

export const sharedWish = shallowRef<File[]>([])
let draining = false
let rerun = false

declare global {
  interface Window {
    /** Android: MainActivity.kt 把「用轻阅打开」的文件拷进 cache/open-inbox/ 后交出路径 (JSON 数组) */
    LightReadOpen?: { take(): string }
    __lightreadOpenFiles?: () => void
  }
}

/** 系统交来的文件: 桌面 / iOS 由 Rust 排队, Android 由 MainActivity 拷好副本 */
async function takeOpenFiles(): Promise<string[]> {
  const paths = await invoke<string[]>('take_open_files')
  const android = window.LightReadOpen?.take()
  return android ? [...paths, ...(JSON.parse(android) as string[])] : paths
}

async function showOpened(router: Router, opened: string[]) {
  const book = (id?: string) => useLibrary().books.find(b => b.id === id)
  const current = router.currentRoute.value
  const reading = current.path.startsWith('/read')
  if (UI === 'mobile') {
    const last = book(opened.at(-1))
    if (!last || current.params.id === last.id) return
    // 同一路由组件的 :id 变化不会自动重建 setup；先离开阅读页再打开新文件。
    if (reading) await router.replace('/library')
    await router.push(readerPath(last))
    return
  }
  // A book that is being read stays where it is; the new ones get windows of their own
  const waiting: string[] = []
  for (const id of opened) if (!(await focusBookWindow(id))) waiting.push(id)
  const { here, windows } = placeOpened(waiting, { reading: reading || useSettings().bookWindows, bookId: reading ? String(current.params.id) : undefined })
  const first = book(here)
  if (first) await router.push(readerPath(first))
  for (const id of windows) {
    const next = book(id)
    if (next) await openBookWindow(next)
  }
}

/** 导入并打开由操作系统交给 LightRead 的电子书文件。 */
async function drainOpenFiles(router: Router) {
  if (draining) {
    rerun = true
    return
  }
  draining = true
  try {
    do {
      rerun = false
      const paths = await takeOpenFiles()
      const opened: string[] = []
      const attachments: File[] = []
      for (const raw of paths) {
        if (raw === 'wish:error') {
          toast(t('wish.limit'), 'error')
          continue
        }
        const wish = raw.startsWith('wish:')
        const path = wish ? raw.slice(5) : raw
        const name = path.split(/[\\/]/).pop() || 'document'
        try {
          // 由 Rust 读取系统交付的路径，避免外置磁盘等位置被前端 fs scope 拦截。
          const bytes = await invoke<ArrayBuffer>('read_open_file', { path })
          if (wish) {
            attachments.push(new File([bytes], name))
            continue
          }
          const file = new File([bytes], name)
          const existing = await findLocalCopy(await getStorage(), file)
          if (existing) {
            opened.push(existing.id)
            continue
          }
          const result = await importFile(file, '系统打开')
          if (!result.ok || !result.bookId) throw new Error(result.error)
          opened.push(result.bookId)
        } catch (error: any) {
          const message = error === 'unsupported-file' ? t('library.importUnsupported') : error?.message ?? error
          toast(`${name}: ${message}`, 'error', 6000)
        }
      }
      if (attachments.length) sharedWish.value = attachments
      if (opened.length) {
        const library = useLibrary()
        await library.refresh()
        await showOpened(router, opened)
      }
    } while (rerun)
  } finally {
    draining = false
  }
}

/** 同时覆盖冷启动和应用已运行时的系统文件打开事件。 */
export async function startExternalOpen(router: Router): Promise<UnlistenFn> {
  const unlisten = await listen('open-files', () => drainOpenFiles(router))
  window.__lightreadOpenFiles = () => { void drainOpenFiles(router) }
  await drainOpenFiles(router)
  return () => {
    unlisten()
    delete window.__lightreadOpenFiles
  }
}
