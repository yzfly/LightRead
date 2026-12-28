import { shallowRef } from 'vue'
import type { Router } from 'vue-router'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { importFile } from './importer'
import { getStorage } from '../storage'
import { findLocalCopy } from './findLocalCopy'
import { UI } from '../i18n/ui'
import { addTab, readerTabs } from './readerTabs'
import { readerPath } from './readerRoute'
import { useLibrary } from '../stores/library'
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
          toast(`${name}: ${error?.message ?? error}`, 'error', 6000)
        }
      }
      if (attachments.length) sharedWish.value = attachments
      const lastBookId = opened.at(-1)
      if (lastBookId) {
        const library = useLibrary()
        await library.refresh()
        if (UI === 'desktop') for (const id of opened) addTab(readerTabs.value, id)
        const book = library.books.find(b => b.id === lastBookId)
        if (book && router.currentRoute.value.params.id !== book.id) {
          await router.push(readerPath(book))
        }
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
