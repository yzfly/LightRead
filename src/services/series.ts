import { getStorage, type BooklistRec, type LibraryStorage } from '../storage'
import { logEvent } from './diagnostics'
import { legacySeries, type SeriesTone } from './seriesCore'

/** 桌面与 App 各有一份书库 store, 这里只依赖两边都有的部分 */
interface SeriesLibrary {
  booklists: BooklistRec[]
  booklistBookIds: Record<string, string[]>
  createBooklist(name: string): Promise<string>
  renameBooklist(id: string, name: string): Promise<void>
  setBooklistSeries(id: string, series: string): Promise<void>
  deleteBooklist(id: string): Promise<void>
  removeBooksFromBooklist(id: string, bookIds: string[]): Promise<void>
}

/** 按给定次序保存一个合集 (id 为空时新建), 只动 bookIds 与 removed 里的书. 新建中途失败会撤掉半成品 */
export async function saveSeries(library: SeriesLibrary, series: { id?: string; name: string; tone: SeriesTone; bookIds: string[]; removed: string[] }) {
  const storage = await getStorage()
  const id = series.id || await library.createBooklist(series.name)
  try {
    const list = library.booklists.find(item => item.id === id)
    if (!list) throw new Error('missing booklist')
    if (list.name !== series.name) await library.renameBooklist(id, series.name)
    if (list.series !== series.tone) await library.setBooklistSeries(id, series.tone)
    if (series.bookIds.length) {
      // 两种存储都按 addedAt 排册序
      await storage.addBooksToBooklist(id, series.bookIds, { addedAt: Date.now() - series.bookIds.length })
      library.booklistBookIds[id] = await storage.listBooklistBookIds(id)
    }
    if (series.removed.length) await library.removeBooksFromBooklist(id, series.removed)
  } catch (error) {
    if (!series.id) await library.deleteBooklist(id).catch(() => {})
    throw error
  }
  return id
}

type LegacySettings = { seriesIds?: string[]; seriesTones?: Record<string, string> }
let adopting: Promise<void> | undefined

/**
 * 把旧设置里的合集写进书单记录; 记录里已经有结论 (含取消过) 的不动. 全部写成功才清掉旧设置, 否则下次载入再试.
 * 书库读书单之前调用; 同时进行的几次载入共用一次, 都等它写完再读.
 */
export async function adoptLegacySeries(storage: LibraryStorage, settings: LegacySettings) {
  if (!settings.seriesIds) return
  adopting ??= moveLegacySeries(storage, settings).finally(() => { adopting = undefined })
  await adopting
}

async function moveLegacySeries(storage: LibraryStorage, settings: LegacySettings) {
  const legacy = legacySeries(settings.seriesIds, settings.seriesTones)
  try {
    for (const list of await storage.listBooklists()) {
      if (list.series === undefined && legacy[list.id]) await storage.setBooklistSeries(list.id, legacy[list.id])
    }
    settings.seriesIds = settings.seriesTones = undefined
  } catch (error) {
    logEvent('warn', 'library', `series migration failed: ${error instanceof Error ? error.message : String(error)}`)
  }
}
