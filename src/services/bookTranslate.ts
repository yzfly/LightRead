/**
 * 阅读页的翻译 (2026-12-10 用户要求「整本翻译, 随着阅读实时翻译, 也可以一次翻译完整本, 尽可能保留版式」;
 * 取代 issue #23 的双语对照): 默认只用本机翻译模型, 不联网、不计账号额度;
 * 读者可以改用自己填的 AI 服务 (issue #53, bookTranslateApi.ts), 第一次用某个服务前要确认正文会发给它。
 * - 跟读: 正文显示译文 (双语 / 仅译文) 时, 从当前段起往后翻附近几十段; 跳到别处时放弃手头那段, 按新位置重排;
 * - 整本: 按离当前位置由近到远翻完整本 (FOLLOW 的那几段也包含在内), 可暂停 / 继续 / 停止, 进度只从译文库推出来,
 *   关掉阅读页再打开接着翻; 电量低或设了「只在充电时」而没充电时暂停 (系统给得出电池状态时)。
 *   安卓上整本在翻时阅读页上报保活, 锁屏也接着翻 (mobile/views/ReaderView 的 keepAliveState)。
 * - 显示方式、目标语言与整本状态按书记在本机 (BookRecord, 2026-12-12): 新书为关; 书本来就是目标语言时不翻。
 * 段落切分、占位符协议、校验与退化、排队、进度在 bookTranslateCore.ts; 段落 ↔ 原文、译文渲染与显示在 bookTranslateDom.ts;
 * 译文存在 LibraryStorage (桌面 / 安卓原生 translations.db, 网页单独的 IndexedDB), 按「书籍文件指纹 + 目标语言」分包。
 * Hy-MT3 能用时译文保留段内格式; 只有 Hy-MT2 时只出纯文字 (界面上说明一次), 换上 Hy-MT3 后丢了格式的段落重翻。
 */
import { textLang } from '../i18n/locale.ts'
import { reactive } from 'vue'
import { getStorage } from '../storage'
import { t } from '../i18n'
import { useSettings } from '../stores/settings'
import { logEvent } from './diagnostics'
import { toast } from './toast'
import { ownAiService } from './ai'
import { aiErrorText } from './aiErrorCore'
import { TranslateServiceError, apiEngine, defaultTranslateInstruction } from './bookTranslateApi'
import { localGenerate, localLlm, localModel, type LocalModel } from './localLlm'
import { isInertNode, INERT_ATTR } from './bilingualCore'
import { originalText } from './zhConvert'
import type { ChapterScope } from './chapterScope'
import { LOCAL_TRANSLATE_LITE_MODEL, LOCAL_TRANSLATE_MODEL, translateMaxTokens, type TranslateLang } from './translateCore'
import {
  BOOK_CTX_TOKENS, BOOK_LANGS, BOOK_RECORDS_KEY, BOOK_TRANSLATE_MODEL, FOLLOW_AHEAD, LOCAL_PROMPT_VERSION, fatalModelError,
  bookTarget, engineId, etaSeconds, joinParts, localSegPrompt, migrateBilingualEntries, packId, parseBookHash, parseBookRecords,
  planQueue, plainText, powerPause, restoreOnOpen, restoredRun, runProgress, sameLanguage, savedLeak, segNeedsTranslation, strictPrompt,
  textLanguage, translateOffer, translateSeg, translationDone, updateBookRecord,
  type BookHash, type BookRecord, type Cursor, type PackId, type RunPhase, type RunStatus, type Seg, type SegKey,
  type SegTranslation, type SpeedSample, type TranslateEngine, type TranslateOffer, type TranslateView,
} from './bookTranslateCore'
import {
  clearTranslations, removeTranslation, renderTranslation, segmentSection, serializeBlock, showTranslations, translationOf,
  type ShowItem,
} from './bookTranslateDom'

/** model: 翻译模型删了 / 闪退停用, 等它能用了自动接着翻 (不记下, 重开这本书也照样等) */
export type PauseReason = 'user' | 'battery' | 'charging' | 'error' | 'model'
export interface RunState {
  status: RunPhase
  reason: PauseReason | null
  done: number
  total: number
  failed: number
  /** 估计还要多少秒; 测出速度之前为 null */
  eta: number | null
}

export interface BookTranslateHost {
  /** foliate-view (要 renderer.getContents() 与 book.sections) */
  view: () => any
  bookId: () => string | undefined
  /** 本机模型出错: 跟读停下, 整本暂停 */
  onError: (e: unknown) => void
  /** 整本译完 */
  onDone: (scope: 'book' | 'chapter') => void
  /** Before a whole book goes to a paid service: how much will be sent. false cancels the run */
  confirmRun?: (size: { paragraphs: number; chars: number; scope: 'book' | 'chapter' }) => Promise<boolean>
  /** 读不到书籍文件 (算不出指纹), 这本书暂时不能翻 */
  onUnavailable: () => void
  /** The chapter at the current reading position, using the reader's resolved TOC anchors. */
  chapterScope?: () => ChapterScope | null
}

// ---- 按书的记录 (显示方式 / 目标语言 / 整本状态), 只在本机 ----

const EMPTY_RECORD: BookRecord = { view: 'off', at: 0 }

function readRecords(): Record<string, BookRecord> {
  try {
    return parseBookRecords(JSON.parse(localStorage.getItem(BOOK_RECORDS_KEY) ?? 'null'))
  } catch {
    return {}
  }
}

function writeRecords(all: Record<string, BookRecord>) {
  try {
    localStorage.setItem(BOOK_RECORDS_KEY, JSON.stringify(all))
  } catch { /* 存不下: 这次打开里照样, 只是重开后从头 */ }
}

/** 改一本书的记录, 返回改后的 (回到默认时删掉这一条) */
function writeRecord(bookId: string, patch: Partial<Omit<BookRecord, 'at'>>): BookRecord {
  const all = readRecords()
  const next = updateBookRecord(all[bookId], patch, Date.now())
  if (next) all[bookId] = next
  else delete all[bookId]
  writeRecords(all)
  return next ?? EMPTY_RECORD
}

/** 开着的阅读页: 在书籍信息 / 设置里删了译文时让它从头来 */
const live = new Set<{ bookId: () => string | undefined; cleared: () => void }>()

/** 只查已经算过的书籍文件指纹 (不读文件): 翻过的书都有 */
async function knownBookHash(bookId: string): Promise<BookHash | null> {
  const [{ createDexieSyncStore }, storage] = await Promise.all([import('./sync/baseline'), getStorage()])
  const hash = (await createDexieSyncStore().getHashes()).get(bookId) ?? (await storage.getBook(bookId))?.cloudHash
  return hash ? parseBookHash(hash) : null
}

/** 书籍文件的 SHA-256: 先查同步层记下的 (书 id 与内容一一对应, 不会过期), 没有再算 (桌面 / 安卓在原生层读盘算) */
async function bookHash(bookId: string): Promise<BookHash | null> {
  const known = await knownBookHash(bookId)
  if (known) return known
  const [{ createDexieSyncStore }, storage] = await Promise.all([import('./sync/baseline'), getStorage()])
  // 「打开时下载」还在云端的书: getBookFile 抛错, 由调用方说明暂时不能翻
  const hash = storage.hashBookFile ? await storage.hashBookFile(bookId) : await (await import('./sync/hash')).sha256Blob(await storage.getBookFile(bookId))
  await createDexieSyncStore().setHash(bookId, hash)
  return parseBookHash(hash)
}

/** 这本书在本机存了多少译文 (各种语言合计; 书籍信息里显示) */
export async function bookTranslationStats(bookId: string): Promise<{ count: number; bytes: number }> {
  const hash = await knownBookHash(bookId)
  if (!hash) return { count: 0, bytes: 0 }
  const storage = await getStorage()
  const packs = await Promise.all(BOOK_LANGS.map(l => storage.translationPackStats(packId(hash, l))))
  return packs.reduce((sum, s) => ({ count: sum.count + s.count, bytes: sum.bytes + s.bytes }), { count: 0, bytes: 0 })
}

/** 删掉一本书的译文 (各种语言) 和整本翻译的进度; 显示方式与「译成」照旧。开着这本书的阅读页从头来 */
export async function clearBookTranslations(bookId: string): Promise<void> {
  const hash = await knownBookHash(bookId)
  if (hash) {
    const storage = await getStorage()
    await Promise.all(BOOK_LANGS.map(l => storage.deleteTranslationPack(packId(hash, l))))
  }
  writeRecord(bookId, { run: undefined })
  for (const c of live) if (c.bookId() === bookId) c.cleared()
  logEvent('info', 'book-translate', 'cleared one book')
}

/** 本机存的全部译文 (设置 → 数据) */
export async function savedTranslationStats(): Promise<{ count: number; bytes: number }> {
  return (await getStorage()).translationTotalStats()
}

/** 删掉全部译文和各书的整本进度 (各书的显示方式与「译成」照旧) */
export async function clearAllTranslations(): Promise<void> {
  await (await getStorage()).deleteAllTranslations()
  const all = readRecords()
  for (const [id, rec] of Object.entries(all)) {
    const next = updateBookRecord(rec, { run: undefined }, rec.at)
    if (next) all[id] = next
    else delete all[id]
  }
  writeRecords(all)
  for (const c of live) c.cleared()
  logEvent('info', 'book-translate', 'cleared all')
}

// ---- 旧双语对照缓存 (IndexedDB lightread-bilingual, 一本书一条 `书|模型` → { `语言:段落指纹`: 译文 }) ----

const LEGACY_DB = 'lightread-bilingual'
const LEGACY_MODELS = ['hy-mt2-1.8b-q4', 'hy-mt2-1.8b-stq1']

/** 打开旧库; 不存在时不创建 (升级回调里中止) */
function openLegacy(): Promise<IDBDatabase | null> {
  return new Promise(resolve => {
    try {
      const req = indexedDB.open(LEGACY_DB)
      req.onupgradeneeded = () => req.transaction?.abort()
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => resolve(null)
      req.onblocked = () => resolve(null)
    } catch {
      resolve(null)
    }
  })
}

async function takeLegacy(bookId: string): Promise<{ model: string; entries: Map<string, string> }[]> {
  const db = await openLegacy()
  if (!db) return []
  try {
    if (!db.objectStoreNames.contains('books')) return []
    const out: { model: string; entries: Map<string, string> }[] = []
    for (const model of LEGACY_MODELS) {
      const key = `${bookId}|${model}`
      const value = await new Promise<unknown>(resolve => {
        const req = db.transaction('books').objectStore('books').get(key)
        req.onsuccess = () => resolve(req.result)
        req.onerror = () => resolve(undefined)
      })
      if (value && typeof value === 'object') out.push({ model, entries: new Map(Object.entries(value as Record<string, string>).filter(([, v]) => typeof v === 'string')) })
    }
    return out
  } finally {
    db.close()
  }
}

async function dropLegacy(bookId: string) {
  const db = await openLegacy()
  if (!db) return
  try {
    const tx = db.transaction('books', 'readwrite')
    for (const model of LEGACY_MODELS) tx.objectStore('books').delete(`${bookId}|${model}`)
    await new Promise<void>(resolve => { tx.oncomplete = tx.onerror = tx.onabort = () => resolve() })
  } finally {
    db.close()
  }
}

// ---- 本机模型 ----

function localEngine(model: LocalModel, formatting: boolean): TranslateEngine {
  return {
    id: engineId('local', model.id, LOCAL_PROMPT_VERSION),
    maxBatch: 1,
    contextTokens: BOOK_CTX_TOKENS,
    formatting,
    async translate(req, signal) {
      const seg = req.context.segs[0]
      // 保不住格式的模型只送纯文字 (占位符留给它只会被弄丢或弄乱), 原样保留的元素由退化补在段末
      const sent = formatting ? seg : { ...seg, source: plainText(seg.source) }
      let prompt = localSegPrompt({ ...req.context, segs: [sent] }, req.target)
      if (req.strict && formatting) prompt = strictPrompt(prompt, sent, req.target)
      let raw = ''
      for await (const piece of localGenerate(model.id, prompt, translateMaxTokens(sent.source), { signal })) raw += piece
      return new Map([[seg.key, { raw, prompt }]])
    },
  }
}

/** 排版面板里翻译那一块的状态, 及这台设备用哪个模型翻 (规则见 bookTranslateCore 的 translateOffer); 没有引擎时为 hidden */
export function bookTranslateOffer(): TranslateOffer<LocalModel> {
  if (!localLlm.available) return { kind: 'hidden' }
  return translateOffer(localModel(BOOK_TRANSLATE_MODEL), localModel(LOCAL_TRANSLATE_MODEL), localModel(LOCAL_TRANSLATE_LITE_MODEL))
}

/** 这台设备上正文翻译用哪个模型 (用不了时为 null) */
export function bookModelChoice() {
  const offer = bookTranslateOffer()
  return offer.kind === 'ready' ? { model: offer.model, formatting: offer.formatting } : null
}

/** The reader's own service for book translation: not set up / not yet agreed that this host receives the text / ready */
export type ApiOffer = { kind: 'setup' } | { kind: 'consent' | 'ready'; host: string; model: string }

export function apiTranslateOffer(): ApiOffer {
  const own = ownAiService()
  if (!own) return { kind: 'setup' }
  return { kind: useSettings().bookTranslateApiHost === own.host ? 'ready' : 'consent', host: own.host, model: own.service.model }
}

/** The engine for the current settings, with a key that changes whenever it has to be rebuilt; null when nothing can translate */
export function bookEngineChoice(): { key: string; build: () => TranslateEngine } | null {
  const settings = useSettings()
  if (settings.bookTranslateEngine === 'api') {
    const own = ownAiService()
    if (!own || apiTranslateOffer().kind !== 'ready') return null
    const instruction = settings.bookTranslatePrompt.trim() || defaultTranslateInstruction(textLang(settings.language))
    const service = { ...own.service, disableThinking: settings.dianjing.disableThinking }
    return { key: JSON.stringify([service, instruction]), build: () => apiEngine(service, instruction) }
  }
  const local = bookModelChoice()
  return local && { key: `${local.model.id}:${local.formatting}`, build: () => localEngine(local.model, local.formatting) }
}

// ---- 控制器 ----

interface Item {
  seg: Seg
  el: Element
}
interface Loaded {
  index: number
  items: Item[]
  /** 段落元素 → 它的几块 (超长段落拆开翻) */
  byEl: Map<Element, Item[]>
}

/** 接连这么多段没译出来就停下 (模型多半坏了), 不再一段段试下去 */
const FAIL_STREAK_MAX = 3

export function bookTranslateController(host: BookTranslateHost) {
  const settings = useSettings()
  const uiLang = (): string => settings.language
  const readRecord = (): BookRecord => {
    const id = host.bookId()
    return (id && readRecords()[id]) || EMPTY_RECORD
  }
  /** 这本书的记录 (内存里一份, 改的时候连同 localStorage 一起改) */
  let record = readRecord()
  const state = reactive({
    /** 这台设备给不给得出电池状态 (给得出才有「只在充电时」); null 为还在问 */
    battery: null as boolean | null,
    run: null as RunState | null,
    runScope: null as 'book' | { kind: 'chapter'; key: string } | null,
    chapter: null as ChapterScope | null,
    /** 这本书怎么显示译文 (按书记; 新书为关) */
    view: record.view,
    /** 这本书译成什么: 记下的, 或还没翻过时按划词翻译的目标与正文推出来的; 正文还没加载时为 null */
    lang: (record.lang ?? null) as TranslateLang | null,
    /** 这本书本来就是目标语言: 不翻 */
    sameLang: false,
    /** 本机模型出错停下了 (跟读与整本都停), 等读者点重试、换显示方式或换模型 */
    halted: false,
    /** Why the reader's own service stopped, in words they can act on; empty for the on-device model */
    haltDetail: '',
    /** 这次打开里没译出来的段数 */
    failed: 0,
  })
  function saveRecord(patch: Partial<Omit<BookRecord, 'at'>>) {
    const id = host.bookId()
    if (!id) return
    record = writeRecord(id, patch)
    state.view = record.view
  }

  /** 正文里实际显示的方式: 固定版式的书 (漫画、版式 EPUB) 没有可重排的段落, 不翻 */
  let view: TranslateView = 'off'
  const fixedLayout = () => !!host.view()?.isFixedLayout
  let engine: TranslateEngine | null = null
  let engineKey = ''
  let lang: TranslateLang | null = null
  let pack: PackId | null = null
  let packing: Promise<void> | null = null
  /** 每次从头来 (换语言、删了译文) 加一: 之前发出的异步结果对不上就丢掉 */
  let epoch = 0
  let unavailable = false
  let legacyChecked = false
  const cache = new Map<SegKey, SegTranslation>()
  /** 这次打开里两次都没译出来的段落 (面板上点重试、或下次打开再翻) */
  const failed = new Set<SegKey>()
  /** 读者要求重新翻译的段落: 旧译文照常显示 (标成在翻), 新的出来再换掉 */
  const redo = new Set<SegKey>()
  /** 已经向译文库查过的段落键 */
  const asked = new Set<SegKey>()
  const loaded = new Map<Document, Loaded>()
  let bookSegs: Seg[] | null = null
  let preparedScopeKey: string | null = null
  let preparing: Promise<void> | null = null
  let preparingScopeKey: string | null = null
  /** 正在接上记下的整本 (统计段落中) */
  let restoring = false
  /** 阅读位置: 最近一次 relocate 的范围; 排队时才换算成 (分节, 段落序号), 那时段落一定已切好 */
  let lastRange: Range | null = null
  let cursor: Cursor = { section: 0, order: 0 }
  /** Paragraphs being translated right now */
  const inflight = new Map<SegKey, AbortController>()
  /** 接连没译出来的段数: 到 FAIL_STREAK_MAX 说明模型坏了, 停下 */
  let failStreak = 0
  let destroyed = false
  const samples: SpeedSample[] = []
  function syncChapter() {
    state.chapter = host.chapterScope?.() ?? null
  }
  const activeScope = (): 'book' | ChapterScope => {
    if (state.runScope && state.runScope !== 'book') {
      const current = host.chapterScope?.()
      if (current?.key === state.runScope.key) return current
    }
    return 'book'
  }

  const docs = (): { doc: Document; index: number }[] =>
    (host.view()?.renderer?.getContents?.() ?? []).filter((c: { doc?: Document }) => !!c.doc)
  /** 译好了: 有译文, 且不是换上 Hy-MT3 后要重翻的纯文字退化译文, 也不是读者要求重翻的 */
  const isDone = (k: SegKey) => !redo.has(k) && translationDone(cache.get(k), !!engine?.formatting && !engine.billed)
  const isFailed = (k: SegKey) => failed.has(k)

  /** Saved translations with the previous paragraph in them (savedLeak): offered once, redone only when the reader agrees */
  let leaks: 'unasked' | 'asked' | 'redo' = 'unasked'
  function checkLeaks() {
    if (!engine || !pack || view === 'off' || leaks === 'asked') return
    const found = [...new Set(followSegs().filter(s => !redo.has(s.key) && savedLeak(cache.get(s.key), s.source)).map(s => s.key))]
    if (!found.length) return
    if (leaks === 'redo') {
      for (const key of found) redo.add(key)
      return
    }
    leaks = 'asked'
    toast(t(engine.billed ? 'reader.translateLeakPaid' : 'reader.translateLeak', { n: found.length }), 'info', 15_000, {
      label: t('reader.translateLeakFix'),
      run: () => {
        if (destroyed) return
        leaks = 'redo'
        checkLeaks()
        failStreak = 0
        state.halted = false
        pump()
      },
    })
  }

  // ---- 落盘 (最多 1.5 秒一次; 切到后台 / 关页前立即) ----
  const unsaved = new Map<SegKey, SegTranslation>()
  let saveTimer: ReturnType<typeof setTimeout> | undefined
  function scheduleSave() {
    // 在后台 (安卓锁屏后整本接着翻) 定时器会被压得很慢: 直接写
    if (document.visibilityState === 'hidden') flushSave()
    else if (saveTimer === undefined) saveTimer = setTimeout(flushSave, 1500)
  }
  function flushSave() {
    clearTimeout(saveTimer)
    saveTimer = undefined
    if (!pack || !unsaved.size) return
    const batch = new Map(unsaved)
    unsaved.clear()
    const target = pack
    void getStorage()
      .then(s => s.putTranslations(target, batch))
      .catch(e => logEvent('warn', 'book-translate', `save failed n=${batch.size}`, e))
  }
  const onHide = () => { if (document.visibilityState === 'hidden') flushSave() }
  document.addEventListener('visibilitychange', onHide)

  // ---- 电池 ----
  let battery: { charging: boolean; level: number; addEventListener(t: string, f: () => void): void } | null = null
  try {
    const getBattery = (navigator as any).getBattery
    if (typeof getBattery !== 'function') state.battery = false
    else {
      void getBattery.call(navigator).then((b: typeof battery) => {
        if (destroyed) return
        if (!b) {
          state.battery = false
          return
        }
        battery = b
        state.battery = true
        b.addEventListener('chargingchange', onPower)
        b.addEventListener('levelchange', onPower)
        onPower()
      }).catch(() => { state.battery = false })
    }
  } catch {
    state.battery = false
  }
  const powerReason = () => powerPause(battery ? { charging: battery.charging, level: battery.level } : null, settings.bookTranslateChargingOnly)
  function onPower() {
    const run = state.run
    if (!run) return
    const why = powerReason()
    if (run.status === 'running' && why) pause(why)
    else if (run.status === 'paused' && (run.reason === 'battery' || run.reason === 'charging') && !why) resume()
  }

  // ---- 目标语言与译文包 ----

  function sampleText(): string {
    for (const { doc, index } of docs()) {
      const text = segmentSection(doc, index, originalText).slice(0, 40).map(i => plainText(i.seg.source)).join(' ')
      if (text.trim()) return text
    }
    return ''
  }

  /** 这本书译成什么 (记下的; 还没翻过时按划词翻译的目标与正文推), 并看书是不是本来就是这种语言 */
  function judge(sample: string): TranslateLang {
    const target = record.lang ?? bookTarget(settings.translateTarget, uiLang(), sample)
    state.lang = target
    state.sameLang = sameLanguage(textLanguage(sample), target)
    return target
  }

  /**
   * 排版面板打开时: 还没在翻的书也先算出「译成」什么、是不是本来就是这种语言 (译文包已定或正在定时以它为准);
   * 显示关着时暂停 / 译完的整本打开书时不统计, 这时才算出进度给读者看
   */
  function inspect() {
    syncChapter()
    if (fixedLayout()) return
    if (!pack && !packing) {
      const sample = sampleText()
      if (sample) judge(sample)
      else state.lang = record.lang ?? null
    }
    if (record.run && !state.run) void ensurePack().then(ok => { if (ok) restoreSaved() })
  }

  async function ensurePack(): Promise<boolean> {
    if (pack) return true
    const id = host.bookId()
    if (!id || unavailable || fixedLayout()) return false
    // 要看正文才知道书本来是什么语言 (本来就是目标语言的不翻); 还没加载出正文时等分节加载再来
    const sample = sampleText()
    if (!sample) return false
    const target = judge(sample)
    if (state.sameLang) return false
    if (!packing) {
      const at = epoch
      const job: Promise<void> = (async () => {
        try {
          const hash = await bookHash(id)
          if (!hash) throw new Error('bad hash')
          if (at !== epoch) return
          // 第一次翻这本书时记下语言: 之后在划词翻译里换目标语言不影响这本
          if (record.lang !== target) saveRecord({ lang: target })
          lang = target
          pack = packId(hash, target)
          // 等指纹期间面板可能按新的划词目标改了显示: 以实际用的为准
          state.lang = target
          state.sameLang = false
        } catch (e) {
          unavailable = true
          logEvent('warn', 'book-translate', 'book file unavailable', e)
          host.onUnavailable()
        }
      })().finally(() => { if (packing === job) packing = null })
      packing = job
    }
    await packing
    return !!pack
  }

  /** 换了目标语言、删了译文: 从头来 (已显示的译文撤下) */
  function reset() {
    epoch++
    abortInflight()
    flushSave()
    for (const { doc } of docs()) {
      try { clearTranslations(doc) } catch { /* 已卸载 */ }
    }
    pack = null
    lang = null
    packing = null
    preparing = null
    cache.clear()
    failed.clear()
    redo.clear()
    asked.clear()
    loaded.clear()
    bookSegs = null
    preparedScopeKey = null
    failStreak = 0
    state.failed = 0
    state.halted = false
    state.sameLang = false
    state.run = null
    state.runScope = null
    void refresh()
  }

  /** 在书籍信息 / 设置里删了译文: 没落盘的也不要了, 从头来 */
  function cleared() {
    unsaved.clear()
    clearTimeout(saveTimer)
    saveTimer = undefined
    record = readRecord()
    state.view = record.view
    reset()
  }
  const self = { bookId: host.bookId, cleared }
  live.add(self)

  async function fetchKeys(keys: SegKey[]) {
    const target = pack
    if (!target) return
    const need = [...new Set(keys)].filter(k => !cache.has(k) && !asked.has(k))
    if (!need.length) return
    for (const k of need) asked.add(k)
    const storage = await getStorage()
    for (let i = 0; i < need.length; i += 2000) {
      const got = await storage.getTranslations(target, need.slice(i, i + 2000))
      if (pack !== target) return
      for (const [k, v] of got) if (!cache.has(k)) cache.set(k, v)
    }
  }

  // ---- 正文里的显示 ----

  function loadedFor(doc: Document, index: number): Loaded | null {
    if (!lang) return null
    let l = loaded.get(doc)
    if (l) return l
    const target = lang
    const items = segmentSection(doc, index, originalText).filter(i => segNeedsTranslation(i.seg, target, uiLang()))
    const byEl = new Map<Element, Item[]>()
    for (const it of items) byEl.set(it.el, [...(byEl.get(it.el) ?? []), it])
    l = { index, items, byEl }
    loaded.set(doc, l)
    return l
  }

  /** 当前加载着的分节 (卸载了的丢掉) */
  function liveLoaded(): Loaded[] {
    const present = new Set<Document>()
    const out: Loaded[] = []
    for (const { doc, index } of docs()) {
      present.add(doc)
      const l = loadedFor(doc, index)
      if (l) out.push(l)
    }
    for (const doc of [...loaded.keys()]) if (!present.has(doc)) loaded.delete(doc)
    return out
  }

  function render(l: Loaded, els: Iterable<Element> = l.byEl.keys()) {
    if (view === 'off' || !lang) return
    const items: ShowItem[] = []
    for (const el of els) {
      const parts = l.byEl.get(el)
      if (!parts || !el.isConnected) continue
      const got = parts.map(p => cache.get(p.seg.key))
      const working = parts.some(p => inflight.has(p.seg.key))
      if (!got.some(Boolean)) {
        if (working) items.push({ el, content: null, lang, pending: true })
        else if (parts.some(p => failed.has(p.seg.key))) items.push({ el, content: el.ownerDocument.createDocumentFragment(), lang, pending: false, failed: t('reader.translateSegFailed') })
        else if (translationOf(el)) removeTranslation(el)
        continue
      }
      const text = joinParts(got.filter((g): g is SegTranslation => !!g).map(g => g.text), lang)
      const slots = parts.length > 1 ? serializeBlock(el, originalText).slots : parts[0].seg.slots
      // 拆开翻的段落译好一块显示一块; 还有没译好 (且没失败) 或在重翻的块时标成「在翻」
      items.push({ el, content: renderTranslation({ slots }, text, el, originalText), lang, pending: parts.some((p, i) => (!got[i] || redo.has(p.seg.key)) && !failed.has(p.seg.key)) })
    }
    try {
      showTranslations(items, view === 'translation')
    } catch (e) {
      logEvent('warn', 'book-translate', 'render failed', e)
    }
  }

  function renderKey(key: SegKey) {
    for (const l of liveLoaded()) {
      const els = l.items.filter(i => i.seg.key === key).map(i => i.el)
      if (els.length) render(l, els)
    }
  }

  // ---- 排队与翻译 ----

  function followSegs(): Seg[] {
    return liveLoaded()
      .flatMap(l => l.items.map(i => i.seg))
      .sort((a, b) => a.section - b.section || a.order - b.order)
  }

  /** 范围所在的分节 (foliate 的 relocate 不带分节序号, 按文档在已加载的内容里找) */
  function sectionOf(range: Range | null | undefined): { doc: Document; index: number } | null {
    const node = range?.startContainer
    const doc = node ? (node.nodeType === 9 ? (node as Document) : node.ownerDocument) : null
    return (doc && docs().find(c => c.doc === doc)) || null
  }

  /** 当前阅读位置: 屏上第一段 (含跨进来的) 在分节里的序号 */
  function cursorNow(): Cursor {
    const at = sectionOf(lastRange)
    const node = lastRange?.startContainer
    if (!at || !node) return cursor
    const l = loadedFor(at.doc, at.index)
    if (!l) return cursor
    const hit = l.items.find(i => i.el.contains(node) || !!(node.compareDocumentPosition(i.el) & 4 /* FOLLOWING */))
    cursor = { section: at.index, order: hit ? hit.seg.order : Number.MAX_SAFE_INTEGER }
    return cursor
  }

  function plan(): Seg[] {
    const skip = (k: SegKey) => isDone(k) || isFailed(k)
    const run = state.run?.status === 'running' && bookSegs ? planQueue(bookSegs, cursorNow(), 'book', skip) : []
    // A chapter run may be about a chapter the reader has left: the page on screen comes first
    if (view === 'off' || (run.length && state.runScope === 'book')) return run
    return [...planQueue(followSegs(), cursorNow(), 'follow', skip), ...run]
  }

  function abortInflight() {
    for (const abort of inflight.values()) abort.abort()
  }

  /** The reader moved or paused. A paid request already sent is allowed to finish and is kept */
  function dropInflight(keep: (k: SegKey) => boolean) {
    if (engine?.billed) return
    for (const [key, abort] of inflight) if (!keep(key)) abort.abort()
  }

  /** Fill the free slots from the queue; every finished paragraph calls this again */
  function pump() {
    while (!state.halted && !destroyed && engine && pack && lang && inflight.size < (engine.parallel ?? 1)) {
      if (state.run?.status === 'running') {
        const why = powerReason()
        if (why) pause(why)
      }
      const next = plan().find(s => !inflight.has(s.key))
      if (!next) break
      void translateOne(next, engine, lang).finally(pump)
    }
    progress()
  }

  /** The paragraph before this one, for engines that use context */
  function nearby(seg: Seg): { before: string[]; title?: string } {
    const list = bookSegs ?? followSegs()
    const prev = list[list.indexOf(seg) - 1]
    return { before: prev?.section === seg.section ? [plainText(prev.source)] : [], title: seg.title }
  }

  /** 这段这次没译出来: 重翻的段落留着旧译文; 其余记为没译出来 (这次打开里不再自动试, 面板上可重试) */
  function giveUp(k: SegKey) {
    if (redo.delete(k) && cache.has(k)) return
    failed.add(k)
    state.failed = failed.size
  }

  async function translateOne(seg: Seg, eng: TranslateEngine, target: TranslateLang) {
    const abort = new AbortController()
    inflight.set(seg.key, abort)
    renderKey(seg.key)
    const t0 = performance.now()
    try {
      const res = await translateSeg(eng, seg, target, abort.signal, Date.now, eng.billed ? nearby(seg) : undefined)
      if (abort.signal.aborted) return
      if (res) {
        failStreak = 0
        redo.delete(seg.key)
        cache.set(seg.key, res)
        unsaved.set(seg.key, res)
        scheduleSave()
        samples.push({ chars: seg.chars, ms: (performance.now() - t0) / (eng.parallel ?? 1) })
        if (res.quality === 'degraded' && eng.formatting) logEvent('info', 'book-translate', `degraded slots=${seg.slots.length}`)
      } else {
        giveUp(seg.key)
        logEvent('info', 'book-translate', `no usable output chars=${seg.chars}`)
      }
    } catch (e: any) {
      if (e?.name === 'AbortError' || abort.signal.aborted) return
      logEvent('warn', 'book-translate', `translate failed model=${eng.id} chars=${seg.chars}`, e)
      // 这一段的问题 (太长、生成出错): 记为没译出来, 接着翻下一段; 模型本身用不了或接连出错才停下并告诉读者
      const service = e instanceof TranslateServiceError
      if (!service) giveUp(seg.key)
      if (state.halted || (eng.billed && engine !== eng)) return // another request already reported it, or the reader switched
      if (service || fatalModelError(e) || ++failStreak >= FAIL_STREAK_MAX) {
        state.halted = true
        state.haltDetail = eng.billed ? aiErrorText(e, t) : ''
        if (state.run && state.run.status !== 'done') pause('error')
        host.onError(e)
      }
    } finally {
      if (inflight.get(seg.key) === abort) inflight.delete(seg.key)
      renderKey(seg.key)
      progress()
    }
  }

  // ---- 整本 ----

  /** Whether a paragraph lies on this chapter's side of a boundary; null when the boundary is not in the document */
  function inBoundary(doc: Document, el: Element, boundary: ChapterScope['start'], start: boolean): boolean | null {
    if (!boundary?.anchor) return null
    let target: Element | Range | null
    try { target = boundary.anchor(doc) } catch { return null }
    if (!target) return null
    const edge = doc.createRange()
    try {
      if ('startContainer' in target) edge.setStart(target.startContainer, target.startOffset)
      else edge.setStartBefore(target)
      edge.collapse(true)
      const point = doc.createRange()
      point.selectNodeContents(el)
      // An anchor inside the heading, before its text, marks the heading itself
      if (el.contains(edge.startContainer)) {
        point.setEnd(edge.startContainer, edge.startOffset)
        if (!point.toString().trim()) return start
      }
      const relation = edge.comparePoint(point.startContainer, point.startOffset)
      return start ? relation >= 0 : relation < 0
    } catch { return null }
  }

  async function segmentBook(target: TranslateLang, scope: 'book' | ChapterScope = 'book'): Promise<Seg[]> {
    const book = host.view()?.book
    const out: Seg[] = []
    if (!book?.sections || book.rendition?.layout === 'pre-paginated') return out
    const first = scope === 'book' ? 0 : scope.first
    const last = scope === 'book' ? book.sections.length - 1 : scope.last
    for (let index = first; index <= last; index++) {
      const section = (book.sections as any[])[index]
      if (destroyed) break
      if (typeof section?.createDocument !== 'function') continue
      let doc: Document
      try {
        doc = await section.createDocument()
      } catch {
        continue
      }
      for (const { seg, el } of segmentSection(doc, index)) {
        if (scope !== 'book' && index === scope.first && inBoundary(doc, el, scope.start, true) === false) continue
        if (scope !== 'book' && index === scope.last && scope.end?.index === index && !(inBoundary(doc, el, scope.end, false) ?? index === scope.first)) continue
        if (segNeedsTranslation(seg, target, uiLang())) out.push(seg)
      }
      // 让出主线程, 大书切分不挡翻页; 在后台 (锁屏) 时没有要让的, 定时器也慢, 不让
      if (index % 4 === 3 && document.visibilityState !== 'hidden') await new Promise(r => setTimeout(r, 0))
    }
    return out
  }

  function scopeKey(scope: 'book' | ChapterScope): string {
    return scope === 'book' ? 'book' : `chapter:${scope.key}:${scope.first}:${scope.last}`
  }

  function prepareBook(scope: 'book' | ChapterScope = activeScope()): Promise<void> {
    const requestedScopeKey = scopeKey(scope)
    if (bookSegs && preparedScopeKey === requestedScopeKey) return Promise.resolve()
    if (preparing) {
      if (preparingScopeKey === requestedScopeKey) return preparing
      return preparing.then(() => prepareBook(scope))
    }
    preparingScopeKey = requestedScopeKey
    const job: Promise<void> = (async () => {
      const target = lang
      const p = pack
      if (!target || !p) return
      const segs = await segmentBook(target, scope)
      if (pack !== p || preparingScopeKey !== requestedScopeKey) return
      bookSegs = segs
      preparedScopeKey = requestedScopeKey
      await fetchKeys(segs.map(s => s.key))
    })().finally(() => {
      if (preparing === job) {
        preparing = null
        preparingScopeKey = null
      }
    })
    preparing = job
    return job
  }

  function progress() {
    const run = state.run
    if (!run || !bookSegs || run.status === 'preparing') return
    const p = runProgress(bookSegs, isDone, isFailed)
    run.done = p.done
    run.total = p.total
    run.failed = p.failed
    run.eta = etaSeconds(p.remainingChars, samples)
    if (run.status === 'running' && p.done + p.failed >= p.total) {
      run.status = 'done'
      run.eta = null
      saveRun('done')
      flushSave()
      // 没有要翻的文字 (都已是目标语言、只有插图) 不报「完成」, 面板上另有说明
      if (p.total) host.onDone(state.runScope === 'book' ? 'book' : 'chapter')
    }
  }

  function saveRun(status: RunStatus | null, scope: 'book' | { kind: 'chapter'; key: string } | undefined = state.runScope ?? undefined) {
    saveRecord({ run: status ?? undefined, runScope: status && scope !== 'book' ? scope : undefined })
  }

  /** 译完的整本又有要翻的段落 (换上了保得住格式的模型、点了重试): 接着翻 */
  function reviveRun() {
    const run = state.run
    if (!run || run.status !== 'done' || !bookSegs || !engine) return
    const p = runProgress(bookSegs, isDone, isFailed)
    if (p.done + p.failed >= p.total) return
    run.status = 'running'
    run.reason = null
    saveRun('running')
  }

  /** 手头那段不在跟读范围内 (只为整本在翻) 时放弃它 */
  function abortIfOutsideFollow() {
    if (!inflight.size) return
    const near = new Set(view === 'off' ? [] : planQueue(followSegs(), cursorNow(), 'follow', k => isDone(k) || isFailed(k)).slice(0, FOLLOW_AHEAD).map(s => s.key))
    dropInflight(k => near.has(k))
  }

  function pause(reason: PauseReason) {
    const run = state.run
    if (!run || run.status === 'done') return
    run.status = 'paused'
    run.reason = reason
    // 等模型的暂停不记下: 模型回来 (下载好、再试一次) 就接着翻, 重开这本书也照样等
    if (reason !== 'model') saveRun('paused')
    abortIfOutsideFollow()
  }

  function resume() {
    const run = state.run
    if (!run) return
    // 没有能用的模型时不能算在翻 (安卓上会一直保活、离开时说「下次接着翻」), 等模型
    if (!engine) {
      run.status = 'paused'
      run.reason = 'model'
      return
    }
    state.halted = false
    run.reason = null
    run.status = 'running'
    saveRun('running')
    progress()
    pump()
  }

  /** Start on the whole book or one chapter. A finished run, or one for another chapter, makes way; what it translated stays */
  async function start(scope: 'book' | ChapterScope) {
    const free = () => !state.run || state.run.status === 'done' || (state.runScope !== 'book' && state.runScope?.key !== (scope === 'book' ? '' : scope.key))
    if (!engine || !free() || fixedLayout()) return
    if (!(await ensurePack()) || !free()) return
    state.runScope = scope === 'book' ? 'book' : { kind: 'chapter', key: scope.key }
    state.run = { status: 'preparing', reason: null, done: 0, total: 0, failed: 0, eta: null }
    const run = state.run
    saveRun('running')
    abortIfOutsideFollow()
    await prepareBook(scope)
    if (state.run !== run) return // stopped, or replaced by another run
    if (run.status !== 'preparing') {
      progress() // 统计期间就点了暂停
      return
    }
    if (engine?.billed && bookSegs && host.confirmRun) {
      const p = runProgress(bookSegs, isDone, isFailed)
      if (p.remainingChars && !(await host.confirmRun({ paragraphs: p.total - p.done - p.failed, chars: p.remainingChars, scope: scope === 'book' ? 'book' : 'chapter' }))) {
        if (state.run === run) cancelRun()
        return
      }
      if (state.run !== run || run.status !== 'preparing') return
    }
    run.status = 'running'
    state.halted = false
    progress()
    pump()
  }

  /** 停止 (已译的保留, 跟读照常) */
  function cancelRun() {
    state.run = null
    state.runScope = null
    saveRun(null)
    abortIfOutsideFollow()
    pump()
  }

  /** 接上记下的整本 (书已打开、译文包已定) */
  function restoreSaved() {
    if (record.run && !state.run && !restoring && pack && host.view()?.book?.sections) void restoreRun(record.run)
  }

  /**
   * 接上整本记录: 先统计进度。记录是「进行中」(或上次译完后又有要翻的段落, 显示着译文时) 且模型能用就接着翻;
   * 只有接着翻的才先显示「统计段落」(算在翻: 安卓保活、离开时提示); 其余统计完直接显示暂停 / 译完。
   */
  async function restoreRun(saved: RunStatus) {
    restoring = true
    try {
      const savedScope = record.runScope ?? 'book'
      if (savedScope !== 'book' && host.chapterScope?.()?.key !== savedScope.key) return
      state.runScope = savedScope
      const active = saved === 'running' && !!engine
      if (active) state.run = { status: 'preparing', reason: null, done: 0, total: 0, failed: 0, eta: null }
      await prepareBook(activeScope())
      if (!bookSegs) return
      // 统计期间点了暂停 / 停止, 或自己点了开始: 只补上进度
      if (active ? state.run?.status !== 'preparing' : state.run) {
        progress()
        return
      }
      const { status, reason } = restoredRun(saved, runProgress(bookSegs, isDone, isFailed), !!engine, view !== 'off')
      state.run = { status, reason, done: 0, total: 0, failed: 0, eta: null }
      if (status !== saved && (status === 'done' || status === 'running')) saveRun(status)
      progress()
      pump()
    } finally {
      restoring = false
    }
  }

  /** 重试: 出错停下的接着翻, 这次没译出来的段落再翻一次 */
  function retry() {
    failed.clear()
    state.failed = 0
    failStreak = 0
    state.halted = false
    const run = state.run
    if (run?.status === 'paused' && (run.reason === 'error' || run.reason === 'model')) resume()
    reviveRun()
    for (const l of liveLoaded()) render(l)
    progress()
    pump()
  }

  /** 选区所在段落在翻译里的几块 (正文没显示译文时为空) */
  function itemsAt(range: Range | null | undefined): Item[] {
    const node = range?.startContainer
    const at = sectionOf(range)
    if (!node || !at || view === 'off') return []
    const l = loadedFor(at.doc, at.index)
    const hit = l?.items.find(i => i.el.contains(node))
    return (hit && l?.byEl.get(hit.el)) || []
  }

  // ---- 旧双语缓存: 每本书迁一次, 迁完删掉 ----

  async function migrateLegacy() {
    const id = host.bookId()
    if (legacyChecked || !id || !lang || !pack) return
    legacyChecked = true
    try {
      const old = await takeLegacy(id)
      if (!old.length) return
      const hash = pack.slice(0, 64) as BookHash
      // Always the whole book: bookSegs may hold one chapter, and the old cache is dropped afterwards
      const segs = await segmentBook(lang)
      const storage = await getStorage()
      let moved = 0
      for (const { model, entries } of old) {
        const langs = new Set([...entries.keys()].map(k => k.slice(0, k.indexOf(':'))))
        for (const l of langs) {
          if (!(BOOK_LANGS as readonly string[]).includes(l)) continue
          const migrated = migrateBilingualEntries(segs, l as TranslateLang, entries, engineId('local', model, 0), Date.now())
          if (!migrated.size) continue
          await storage.putTranslations(packId(hash, l as TranslateLang), migrated)
          if (l === lang) for (const [k, v] of migrated) if (!cache.has(k)) cache.set(k, v)
          moved += migrated.size
        }
      }
      await dropLegacy(id)
      logEvent('info', 'book-translate', `migrated legacy bilingual cache entries=${moved}`)
      for (const l of liveLoaded()) render(l)
    } catch (e) {
      logEvent('warn', 'book-translate', 'legacy migration failed', e)
    }
  }

  // ---- 对外 ----

  /** 显示方式、模型状态变了: 重新决定用什么模型、怎么显示, 接着翻 */
  async function refresh() {
    if (destroyed) return
    syncChapter()
    const choice = bookEngineChoice()
    const engineChanged = (choice?.key ?? '') !== engineKey
    if (engineChanged) {
      engineKey = choice?.key ?? ''
      engine = choice?.build() ?? null
      state.halted = false
      failStreak = 0
    }
    // 模型删了 / 闪退停用: 整本不能算在翻; 模型回来了接着翻
    const run = state.run
    if (!engine && (run?.status === 'running' || run?.status === 'preparing')) pause('model')
    else if (engine && run?.status === 'paused' && run.reason === 'model') resume()
    const want: TranslateView = fixedLayout() ? 'off' : state.view
    if (want !== view) {
      state.halted = false // 出错后换一下显示方式即重试
      for (const { doc } of docs()) {
        try { clearTranslations(doc) } catch { /* 已卸载 */ }
      }
      view = want
    }
    if (view === 'off' && !state.run && record.run !== 'running') {
      dropInflight(() => false)
      return
    }
    if (view === 'off') abortIfOutsideFollow()
    if (!(await ensurePack()) || destroyed) return
    if (engineChanged) reviveRun()
    for (const l of liveLoaded()) {
      await fetchKeys(l.items.map(i => i.seg.key))
      render(l)
    }
    checkLeaks()
    afterBookOpen()
    pump()
  }

  /**
   * 要整本切分的事 (接上整本记录、迁旧缓存) 等 foliate 打开了书再做; 分节加载时再查一次。
   * 在翻的整本 (模型能用) 打开就接着翻; 暂停 / 译完的只在显示译文时统计, 否则等排版面板打开 (inspect)
   */
  function afterBookOpen() {
    const id = host.bookId()
    if (!id || !pack || !host.view()?.book?.sections) return
    void migrateLegacy()
    if (restoreOnOpen(record.run, !!engine, view !== 'off')) restoreSaved()
  }

  return {
    state,
    refresh,
    inspect,
    onPower,
    retry,
    /** 这本书要用本机模型 (显示着译文, 或有没翻完的整本): 阅读页打开时先问一次模型状态 */
    wantsModel: () => record.view !== 'off' || record.run === 'running',
    currentChapter: () => state.chapter,
    setView(next: TranslateView) {
      if (next === state.view) return
      saveRecord({ view: next })
      void refresh()
    },
    /** 排版面板的「译成」: 只改这本书 */
    setLang(next: TranslateLang) {
      if (next === record.lang) return
      // 换语言: 旧语言的整本记录作废 (译文仍在旧的译文包里, 换回来还能用)
      saveRecord({ lang: next, run: undefined })
      reset()
      inspect()
    },
    /** 选区所在的段落有译文 (或没译出来), 可以重新翻译; 阅读页每次选字都问, 出错也不能影响划线工具条 */
    canRetranslate(range: Range | null | undefined): boolean {
      try {
        return !!engine && !!pack && itemsAt(range).some(i => cache.has(i.seg.key) || failed.has(i.seg.key))
      } catch {
        return false
      }
    },
    /** 重新翻译选区所在的段落: 旧译文先留着, 新的出来再换 */
    retranslate(range: Range | null | undefined): boolean {
      const items = itemsAt(range)
      if (!items.length || !engine || !pack) return false
      for (const { seg } of items) {
        failed.delete(seg.key)
        if (cache.has(seg.key)) redo.add(seg.key)
      }
      state.failed = failed.size
      failStreak = 0
      state.halted = false
      renderKey(items[0].seg.key)
      pump()
      return true
    },
    /** 分节加载: 有缓存的段落马上贴上译文, 其余查译文库后贴上, 再接着翻 */
    onSectionLoad(detail: { doc: Document; index: number }) {
      if (destroyed || fixedLayout()) return
      // 显示关着也要接上在翻的整本 (关掉阅读页前在翻的, 打开就接着翻); 暂停 / 译完的不用管
      if (view === 'off' && !state.run && record.run !== 'running') return
      if (!pack) {
        void refresh()
        return
      }
      afterBookOpen()
      const l = loadedFor(detail.doc, detail.index)
      if (!l) return
      render(l)
      void fetchKeys(l.items.map(i => i.seg.key)).then(() => {
        if (loaded.get(detail.doc) === l) render(l)
        checkLeaks()
        pump()
      })
    },
    /** Call once the reader knows the chapter of the new position; cheap, it runs on every page turn */
    chapterMoved() {
      const before = state.chapter?.key
      syncChapter()
      if (state.chapter?.key !== before) afterBookOpen()
    },
    onRelocate(detail: { range?: Range | null }) {
      if (detail.range) lastRange = detail.range
      if (!inflight.size) {
        pump()
        return
      }
      // 跳到别处: 手头那段已不在新位置附近就放弃 (整本在翻时同理), 翻页不等它
      const head = new Set(plan().slice(0, FOLLOW_AHEAD).map(s => s.key))
      dropInflight(k => head.has(k))
      pump()
    },
    /**
     * 页首落在译文里时, 把要保存的阅读位置改到该段原文末尾 (译文的节点不属于原书,
     * 关掉翻译后那个 CFI 就找不到了)。要在阅读页读取 detail.cfi 之前调用。
     */
    fixRelocate(detail: { range?: Range | null; cfi?: string }, getCFI: (index: number, range: Range) => string) {
      const range = detail.range
      const at = sectionOf(range)
      if (!range || !at || !isInertNode(range.startContainer)) return
      let span: Node | null = range.startContainer
      while (span && !(span.nodeType === 1 && (span as Element).hasAttribute(INERT_ATTR))) span = span.parentNode
      if (!span) return
      try {
        const r = (span as Element).ownerDocument.createRange()
        r.setStartBefore(span)
        r.collapse(true)
        detail.cfi = getCFI(at.index, r)
      } catch { /* 保留原值 */ }
    },
    startRun: () => start('book'),
    async startChapterRun() {
      const scope = host.chapterScope?.()
      if (scope) await start(scope)
    },
    pauseRun: () => pause('user'),
    resumeRun: resume,
    cancelRun,
    destroy() {
      destroyed = true
      live.delete(self)
      abortInflight()
      document.removeEventListener('visibilitychange', onHide)
      flushSave()
    },
  }
}

export type BookTranslateController = ReturnType<typeof bookTranslateController>
