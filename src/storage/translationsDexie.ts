/**
 * 网页版的整本翻译译文库: 单独的 IndexedDB (lightread-translations), 一段一行, 主键 [译文包+段落键]。
 * 不放进书库那个库: 译文是可重建的缓存, 体积可能比书还大, 单独一个库清理与升级都不牵动藏书。
 */
import Dexie, { type Collection, type Table } from 'dexie'
import type { PackId, SegKey, SegTranslation } from '../services/bookTranslateCore'

interface Row extends SegTranslation {
  pack: PackId
  seg: SegKey
}

class TranslationsDB extends Dexie {
  segs!: Table<Row, [PackId, SegKey]>
  constructor(name: string) {
    super(name)
    this.version(1).stores({ segs: '[pack+seg]' })
  }
}

const packRange = (pack: PackId) => [[pack, Dexie.minKey], [pack, Dexie.maxKey]] as const

export class DexieTranslationStore {
  private db: TranslationsDB
  constructor(name = 'lightread-translations') {
    this.db = new TranslationsDB(name)
  }

  async getTranslations(pack: PackId, keys: SegKey[]) {
    const rows = await this.db.segs.bulkGet(keys.map(k => [pack, k] as [PackId, SegKey]))
    const out = new Map<SegKey, SegTranslation>()
    for (const row of rows) {
      if (!row) continue
      const { pack: _p, seg, ...entry } = row
      out.set(seg, entry)
    }
    return out
  }

  async putTranslations(pack: PackId, entries: Map<SegKey, SegTranslation>) {
    if (!entries.size) return
    await this.db.segs.bulkPut([...entries].map(([seg, e]) => ({ pack, seg, text: e.text, engine: e.engine, quality: e.quality, at: e.at })))
  }

  async translationPackStats(pack: PackId) {
    const [lo, hi] = packRange(pack)
    return sizeOf(this.db.segs.where('[pack+seg]').between(lo, hi, true, true))
  }

  async deleteTranslationPack(pack: PackId) {
    const [lo, hi] = packRange(pack)
    await this.db.segs.where('[pack+seg]').between(lo, hi, true, true).delete()
  }

  translationTotalStats() {
    return sizeOf(this.db.segs.toCollection())
  }

  async deleteAllTranslations() {
    await this.db.segs.clear()
  }
}

/** 段数与体积, 与原生层同一口径: 译文 UTF-8 字节 + 键与引擎名 + 16 */
async function sizeOf(rows: Collection<Row, [PackId, SegKey]>) {
  const utf8 = new TextEncoder()
  let count = 0
  let bytes = 0
  await rows.each(row => {
    count++
    bytes += utf8.encode(row.text).length + row.seg.length + row.engine.length + 16
  })
  return { count, bytes }
}
