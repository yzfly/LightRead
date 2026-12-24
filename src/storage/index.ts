import type { LibraryStorage } from './types'
import { isTauri } from './types'

let ready: Promise<LibraryStorage> | null = null

/** 按运行环境选择存储后端 (桌面: 文件系统+SQLite, Web: IndexedDB), 单例 */
export function getStorage(): Promise<LibraryStorage> {
  if (!ready) {
    ready = (async () => {
      let instance: LibraryStorage
      if (isTauri()) {
        const { TauriStorage } = await import('./tauri')
        instance = new TauriStorage()
      } else {
        const { DexieStorage } = await import('./dexie')
        instance = new DexieStorage()
      }
      await instance.init()
      return instance
    })().catch(error => {
      // 外置书库重新连接后允许下一次访问重试。
      ready = null
      throw error
    })
  }
  return ready
}

export * from './types'
