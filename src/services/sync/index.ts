/**
 * 同步对外接口 (设置页 / App 壳调用). 实现在 engine.ts.
 * 导出签名是 UI 依赖的契约, 不要改.
 */
import { logged } from '../featureLog.ts'
import { reactive } from 'vue'
import type { SyncRemote, SyncResult } from './types'
import { BookFileError, isUnreachableError } from './types.ts'
import { downloadCloudBook, removeLocalBookFile, runSync } from './engine.ts'
import { createDexieSyncStore, type SyncStore } from './baseline.ts'
import { createWebdavRemote } from './webdavRemote.ts'
import { createAccountRemote, isAccountUnauthorized } from './accountRemote.ts'
import { deviceName, trackSync, waitForSync } from './shared.ts'
import { settingsSyncPort } from './settingsTracker.ts'
import { readingLogSyncPort } from '../readingLog.ts'
import { accountApiBase, accountState, clearLocalLogin, isLoggedIn } from '../account.ts'
import { getStorage } from '../../storage'
import { useSettings } from '../../stores/settings'
import { useLibrary } from '../../stores/library'
import { t } from '../../i18n'
import { errorText } from '../errorText.ts'

const STATE_KEY = 'lightread-sync-state'

function loadLastSyncAt(): number {
  try {
    const raw = localStorage.getItem(STATE_KEY)
    const n = raw ? Number(JSON.parse(raw).lastSyncAt) : 0
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

export const syncState = reactive({
  running: false,
  /** 当前阶段文案 (已经过 t()) */
  message: '',
  /** 上次成功同步的时间, 0 为从未 */
  lastSyncAt: loadLastSyncAt(),
  lastError: '',
  lastResult: null as SyncResult | null,
})

let store: SyncStore | null = null
const syncStore = () => (store ??= createDexieSyncStore())

/** 本机的同步设备 id (互传也用它标识设备) */
export const localDeviceId = (): Promise<string> => syncStore().getDeviceId()

/**
 * WebDAV 已可用: 地址已填写, 且填了账号时也有密码.
 * (设置同步可能只带来地址和账号, 密码要在发送方开启「同步密码与密钥」才会过来; 缺密码时不去连, 免得报认证失败)
 */
export function webdavSyncConfigured(): boolean {
  const s = useSettings()
  return !!s.webdavUrl.trim() && (!s.webdavUser.trim() || !!s.webdavPass)
}

/** 有可用的同步目标 (已登录轻阅账号或已填写 WebDAV) */
export function syncConfigured(): boolean {
  return isLoggedIn() || webdavSyncConfigured()
}

let inflight: Promise<SyncResult> | null = null

/** 多个远端的结果相加; 仅元数据的书数取最后一个远端 (它已看到前面远端落地的书), 设备数取最大 */
function combineResults(a: SyncResult | null, b: SyncResult): SyncResult {
  if (!a) return { ...b }
  return {
    applied: a.applied + b.applied,
    downloadedBooks: a.downloadedBooks + b.downloadedBooks,
    uploadedFiles: a.uploadedFiles + b.uploadedFiles,
    pendingBooks: b.pendingBooks,
    cloudBooks: b.cloudBooks,
    devices: Math.max(a.devices, b.devices),
    settingsApplied: (a.settingsApplied ?? 0) + (b.settingsApplied ?? 0),
  }
}

interface SyncTarget {
  remote: SyncRemote
  syncFiles: boolean
  fileDownload?: 'all' | 'onOpen'
  /** 账号远端所用的 token (401 时据此清除本地登录) */
  token?: string
}

function accountTarget(): SyncTarget | null {
  if (!isLoggedIn()) return null
  const token = accountState.token
  return {
    remote: createAccountRemote({ base: accountApiBase('sync'), token, accountId: accountState.account!.id }, undefined, t),
    syncFiles: false,
    token,
  }
}

const webdavRemote = () => {
  const settings = useSettings()
  return createWebdavRemote({ url: settings.webdavUrl, user: settings.webdavUser, pass: settings.webdavPass }, undefined, t)
}

function webdavTarget(): SyncTarget | null {
  if (!webdavSyncConfigured()) return null
  const settings = useSettings()
  return { remote: webdavRemote(), syncFiles: settings.webdavSyncFiles, fileDownload: settings.webdavFileDownload }
}

/**
 * 本次要同步的远端, 按顺序: 先轻阅账号, 再 WebDAV (都配置时依次各跑一次, 共用本机基线).
 * WebDAV 在账号同步之后才判断: 新设备登录账号后, 设置同步可能刚带来 WebDAV 配置, 同一次同步里就能用上.
 */
const syncTargetSteps: Array<() => SyncTarget | null> = [accountTarget, webdavTarget]

/** 本次同步的设置端口; 本机关闭了「同步设置」时为 undefined (不发出也不落地) */
function settingsPort() {
  const settings = useSettings()
  if (!settings.syncSettings) return undefined
  return settingsSyncPort(settings.syncSecrets) ?? undefined
}

/**
 * 立即同步; 正在同步时等待当前这次结束并返回其结果. 失败抛错, 同时写入 syncState.lastError.
 * 已登录账号与已填 WebDAV 时依次同步两者; 一个失败仍会尝试另一个, 最后抛出第一个错误.
 */
export async function syncNow(): Promise<SyncResult> {
  if (inflight) return inflight
  inflight = trackSync((async () => {
    syncState.running = true
    syncState.message = ''
    // 打开时下载的书和同步共用暂存文件与书目: 等正在下载的书下完再同步
    const downloading = [...fileJobs.values()].map(job => job.done)
    if (removing) downloading.push(removing)
    try {
      await Promise.allSettled(downloading)
      if (!syncConfigured()) throw new Error(t('sync.err.notConfigured'))
      const library = useLibrary()
      const storage = await getStorage()
      let result: SyncResult | null = null
      let firstError: unknown = null
      for (const step of syncTargetSteps) {
        const target = step()
        if (!target) continue
        try {
          const r = await logged('sync', 'run', { via: target.remote.kind, files: target.syncFiles }, () => runSync({
            storage,
            remote: target.remote,
            store: syncStore(),
            syncFiles: target.syncFiles,
            fileDownload: target.fileDownload,
            deviceName: deviceName(),
            app: __APP_VERSION__,
            t,
            onProgress: msg => { syncState.message = msg },
            deleteBook: id => library.removeBook(id),
            readingLog: readingLogSyncPort(),
            settings: settingsPort(),
          }), r => ({ applied: r.applied, down: r.downloadedBooks, up: r.uploadedFiles, pending: r.pendingBooks, devices: r.devices }))
          result = combineResults(result, r)
        } catch (err) {
          // 会话失效: 清除本地登录 (设置页随之回到登录表单), 错误照常报告
          if (target.token !== undefined && isAccountUnauthorized(err)) clearLocalLogin(target.token)
          console.warn('[sync] failed', target.remote.kind, err)
          firstError ??= err
        }
      }
      // 部分远端失败时, 成功的那次也可能已改动本地库
      await library.refresh()
      if (firstError || !result) throw firstError
      syncState.lastSyncAt = Date.now()
      syncState.lastResult = result
      syncState.lastError = ''
      try {
        localStorage.setItem(STATE_KEY, JSON.stringify({ lastSyncAt: syncState.lastSyncAt }))
      } catch { /* 存储不可用时只影响展示 */ }
      return result
    } catch (err) {
      syncState.lastError = errorText(err, t('sync.failed'))
      throw err
    } finally {
      syncState.running = false
      syncState.message = ''
    }
  })())
  try {
    return await inflight
  } finally {
    inflight = null
  }
}

interface FileJob {
  done: Promise<void>
  listeners: Set<(fraction: number) => void>
}
/** 正在下载的云端书 (书目 id → 下载); 同一本书同时打开多次只下载一次 */
const fileJobs = new Map<string, FileJob>()
let removing: Promise<void> | null = null

/** 和同步、打开时下载串行，避免争用同一份暂存文件。 */
export async function removeLocalFile(id: string, onProgress: (fraction: number) => void, signal: AbortSignal) {
  if (removing || fileJobs.size || inflight) throw new Error(t('library.removeLocalBusy'))
  const target = webdavTarget()
  if (!target?.syncFiles) throw new Error(t('library.removeLocalSetup'))
  const remote = target.remote
  removing = (async () => {
    const storage = await getStorage()
    const hash = await removeLocalBookFile(storage, remote, id, {
      t, onProgress,
      canCommit: () => {
        const current = webdavTarget()
        return !signal.aborted && !!current?.syncFiles && current.remote.id === remote.id
      },
    })
    const book = useLibrary().books.find(b => b.id === id)
    if (book) {
      book.cloudHash = hash
      book.localFileRemoved = true
      if (book.format === 'pdf') {
        void import('../pdfReflow/cache').then(m => m.dropReflowCache(id)).catch(() => {})
      }
    }
  })()
  try {
    await removing
  } finally {
    removing = null
  }
}

/**
 * 打开前确保书籍文件在本机 (issue #31): 云端书目 (BookMeta.cloudHash) 从 WebDAV 下载、校验后收进原书目,
 * 本来就在本机的书立即返回. 失败抛 BookFileError (offline / missing / mismatch / notConfigured) 或
 * 已翻译的 WebDAV 错误; 书目保留, 可以重试. 与 syncNow 互相排队.
 */
export function ensureBookFile(id: string, onProgress?: (fraction: number) => void): Promise<void> {
  if (removing) return removing.catch(() => {}).then(() => ensureBookFile(id, onProgress))
  let job = fileJobs.get(id)
  if (!job) {
    const listeners = new Set<(fraction: number) => void>()
    const done = downloadToLibrary(id, fraction => { for (const fn of listeners) fn(fraction) })
      .finally(() => fileJobs.delete(id))
    job = { done, listeners }
    fileJobs.set(id, job)
  }
  if (onProgress) job.listeners.add(onProgress)
  return job.done
}

async function downloadToLibrary(id: string, onProgress: (fraction: number) => void): Promise<void> {
  // 只等此刻正在跑的这次同步 (不循环等: 之后开始的同步反过来会等这次下载)
  if (inflight) await inflight.catch(() => undefined)
  const storage = await getStorage()
  const book = await storage.getBook(id)
  if (!book?.cloudHash) return
  if (!webdavSyncConfigured()) throw new BookFileError('notConfigured', t('sync.download.notConfigured'))
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new BookFileError('offline', t('sync.download.offline'))
  }
  try {
    await downloadCloudBook(storage, webdavRemote(), id, { t, onProgress })
  } catch (err) {
    if (isUnreachableError(err)) throw new BookFileError('offline', t('sync.download.offline'))
    throw err
  }
  const shelf = useLibrary().books.find(b => b.id === id)
  if (shelf) {
    delete shelf.cloudHash
    delete shelf.localFileRemoved
  }
}

const AUTO_DEBOUNCE_MS = 3000
const AUTO_INTERVAL_MS = 5 * 60 * 1000
let autoTimer: ReturnType<typeof setTimeout> | null = null

/** 自动同步请求 (开启自动同步且已配置时才执行; 防抖, 错误只写 syncState 不抛出) */
export function requestAutoSync(reason: string): void {
  try {
    if (!useSettings().webdavSyncAuto || !syncConfigured()) return
  } catch {
    return // pinia 未就绪
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return
  if (autoTimer) clearTimeout(autoTimer)
  // 切到后台时页面随时可能被挂起, 立即执行
  const delay = reason === 'hidden' ? 0 : AUTO_DEBOUNCE_MS
  autoTimer = setTimeout(() => {
    autoTimer = null
    syncNow().catch(() => { /* 已写入 syncState.lastError */ })
  }, delay)
}

/** 安装自动同步 (启动时一次、visibilitychange 到 hidden、每 5 分钟); 返回卸载函数 */
export function startAutoSync(): () => void {
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') requestAutoSync('hidden')
  }
  let interval: ReturnType<typeof setInterval> | undefined
  try {
    document.addEventListener('visibilitychange', onVisibility)
    interval = setInterval(() => requestAutoSync('interval'), AUTO_INTERVAL_MS)
    requestAutoSync('start')
  } catch (err) {
    syncState.lastError = errorText(err, t('sync.failed'))
  }
  return () => {
    document.removeEventListener('visibilitychange', onVisibility)
    if (interval) clearInterval(interval)
    if (autoTimer) {
      clearTimeout(autoTimer)
      autoTimer = null
    }
  }
}

/** 等正在进行的同步结束 (不论成败) */
export { waitForSync }

/** 清除本地基线; 下次同步 (各远端) 按首次同步处理: 只并集, 不删除 */
export async function resetSyncBaseline(): Promise<void> {
  // 正在同步时等它结束, 否则它会把旧基线写回去
  await waitForSync()
  await syncStore().clearBaseline()
}
