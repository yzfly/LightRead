<script lang="ts">
// Keep the selected list when returning from its reader within this App session.
let readerReturnBooklist: string | null = null
</script>
<script setup lang="ts">
import { usePickerBooks } from '../../composables/usePickerBooks'
import { useAndroidMainBack } from '../composables/useAndroidMainBack'
import { useBooklistDeletion } from '../../composables/useBooklistDeletion'
import SeriesEditor from '../../components/SeriesEditor.vue'
import SeriesShelf from '../../components/SeriesShelf.vue'
import BookCover from '../components/BookCover.vue'
import RecommendedBooklists from '../components/RecommendedBooklists.vue'
import { askConfirm, deleteConfirmOptions } from '../../services/confirm.ts'
import AppSelect from '../../components/AppSelect.vue'
import AppModal from '../../components/AppModal.vue'
import BookRemovalDialog from '../../components/BookRemovalDialog.vue'
import BookInfoDialog from '../../components/BookInfoDialog.vue'
import { shortAuthor, shortTitle } from '../../services/displayTitle.ts'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useLibrary } from '../../stores/library.ts'
import { importFiles, type ImportResult, type LazyImportFile } from '../../services/importer.ts'
import { IMPORT_FORMATS, planFolderPick, type FolderPlan } from '../../services/folderPick.ts'
import { canPickFolder, loadFolderFile, scanFromFileList, scanNativeFolder, useNativeFolderPicker, type FolderFile, type FolderScan } from '../../services/folderSource.ts'
import { importFromUrl } from '../../services/urlImport.ts'
import { sendBookToDevices } from '../../services/transfer/index.ts'
import { canConvertToEpub } from '../../services/format.ts'
import { MQ, useMediaQuery } from '../../composables/useMediaQuery.ts'
import { ACCEPT_APP } from '../../services/plainText.ts'
import { toast } from '../../services/toast.ts'
import { formatReadingTime } from '../../composables/useReadingTimer.ts'
import { readerPath } from '../../services/readerRoute.ts'
import { paperState, type PaperState } from '../../services/paperState.ts'
import { loadDaily, localDay, onReadingLogChange } from '../../services/readingLog.ts'
import BookCard from '../components/BookCard.vue'
import LibraryUploadDialog from '../../components/LibraryUploadDialog.vue'
import ImportFailuresDialog from '../../components/ImportFailuresDialog.vue'
import BulkImportDialog from '../../components/BulkImportDialog.vue'
import ImportSourceIcon from '../../components/ImportSourceIcon.vue'
import FolderPickDialog from '../../components/FolderPickDialog.vue'
import { addFolderBooklists } from '../../services/folderBooklists'
import BooklistWantedPanel from '../../components/BooklistWantedPanel.vue'
import BooklistShareDialog from '../../components/BooklistShareDialog.vue'
import BooklistImportDialog from '../../components/BooklistImportDialog.vue'
import type { BookMeta } from '../../storage/index.ts'
import { t } from '../../i18n/index.ts'
import { draftHasTag, parseTagDraft, toggleTagInDraft } from '../../services/tagDraft.ts'
import { useSettings } from '../../stores/settings.ts'
import BooklistMove from '../../components/BooklistMove.vue'
import { isSeries } from '../../services/seriesCore.ts'
import { orderLists } from '../../services/booklistOrder.ts'

const router = useRouter()
const route = useRoute()
const library = useLibrary()

/** /papers 路由复用本视图, 只显示论文 */
const paperMode = computed(() => route.meta.kind === 'paper')
const pageKind = computed<'book' | 'paper'>(() => (paperMode.value ? 'paper' : 'book'))

// 路由切换 (藏书 ↔ 论文) 时重置筛选与选择状态
watch(paperMode, () => {
  manageMode.value = false
  selectedIds.value = new Set()
  tagFilter.value = ''
  activeBooklistId.value = ''
  keyword.value = ''
  paperStatus.value = ''
})

const keyword = ref('')
/** 手机论文页的阅读状态筛选 */
const paperStatus = ref<'' | PaperState>('')
const shelfStatus = ref<'all' | 'reading' | 'unread' | 'finished'>('all')
const shelfChoices = ['all', 'reading', 'unread', 'finished'] as const
const sortBy = ref<'series' | 'recent' | 'added' | 'title' | 'author'>('recent')
const fileInput = ref<HTMLInputElement>()
const dragging = ref(false)
const importing = ref(false)
const importState = ref({ done: 0, total: 0, current: '' })
const showCloudUpload = ref(false)
const cloudBookIds = ref<string[]>([])

function uploadBooks(ids: string[] = []) {
  cloudBookIds.value = ids
  importMenu.value = false
  showCloudUpload.value = true
}

// 格式转换: MOBI / AZW3 / FB2 / TXT 等 → EPUB, 作为新书加入, 原书保留
const converting = ref<{ done: number; total: number; current: string; pct: number } | null>(null)
const convertPercent = computed(() => {
  const c = converting.value
  return c ? Math.round(((c.done + c.pct / 100) / Math.max(c.total, 1)) * 100) : 0
})

async function convertBooks(ids: string[]) {
  if (converting.value) {
    toast(t('convert.busy'))
    return
  }
  const books = ids
    .map(id => library.books.find(book => book.id === id))
    .filter((book): book is BookMeta => !!book)
  const targets = books.filter(book => canConvertToEpub(book.format))
  const skipped = books.length - targets.length
  if (!targets.length) {
    toast(t('convert.noneConvertible'), 'info', 5000)
    return
  }
  converting.value = { done: 0, total: targets.length, current: targets[0].title, pct: 0 }
  const created: Array<{ bookId: string; annotations: number }> = []
  try {
    const { convertLibraryBook, convertErrorText } = await import('../../services/convertLibraryBook.ts')
    for (const [index, book] of targets.entries()) {
      converting.value = { done: index, total: targets.length, current: book.title, pct: 0 }
      try {
        created.push(await convertLibraryBook(book.id, p => {
          if (converting.value) converting.value.pct = Math.floor(p.fraction * 100)
        }))
      } catch (error) {
        toast(t('convert.failed', { name: book.title, msg: convertErrorText(error) }), 'error', 8000)
      }
    }
  } catch (error: any) {
    toast(error?.message ?? t('common.unknownError'), 'error', 6000)
  } finally {
    converting.value = null
    await library.refresh()
  }
  if (created.length === 1 && targets.length === 1) {
    const { bookId, annotations } = created[0]
    toast(t(annotations ? 'convert.successNotes' : 'convert.success'), 'success', 8000, {
      label: t('convert.open'),
      run: () => router.push(readerPath({ id: bookId, format: 'epub' })),
    })
  } else if (created.length) {
    toast(t('convert.successBatch', { count: created.length }), 'success', 5000)
  }
  if (skipped) toast(t('convert.skipped', { count: skipped }), 'info', 5000)
}

// 批量管理
const manageMode = ref(false)
const selectedIds = ref<Set<string>>(new Set())
const tagFilter = ref('')
const showTagModal = ref(false)
const tagDraft = ref('')

// 书单
const activeBooklistId = ref(paperMode.value ? '' : readerReturnBooklist ?? '')
readerReturnBooklist = null
const showBooklistOverview = ref(false)
const visibleBooklists = computed(() => orderedBooklists.value.filter(list => !keyword.value.trim() || list.name.toLocaleLowerCase().includes(keyword.value.trim().toLocaleLowerCase())))
function showBooklists() { showBooklistOverview.value = true; activeBooklistId.value = ''; keyword.value = ''; tagFilter.value = ''; shelfStatus.value = 'all' }
function openBooklist(id: string) { showBooklistOverview.value = false; activeBooklistId.value = id; keyword.value = ''; tagFilter.value = ''; shelfStatus.value = 'all' }
const showBooklistCreate = ref(false)
const showBooklistManage = ref(false)
const showBooklistPicker = ref(false)
const booklistDraft = ref('')
const pickerBookIds = ref<string[]>([])
const pickerDraft = ref('')
const booklistRenames = ref<Record<string, string>>({})
const showBooklistShare = ref(false)
const showBooklistImport = ref(false)
/** 当前书单的待找条目 (还不在藏书里的书) */
const activeWanted = computed(() =>
  activeBooklistId.value ? library.booklistWanted[activeBooklistId.value] ?? [] : [])
/** 书单只有待找条目时不显示「空书单」「无结果」 */
const showOnlyWanted = computed(() =>
  !!activeBooklist.value && !!activeWanted.value.length && !keyword.value.trim() && !tagFilter.value)
// 书源页「全部加入我的书单」→「查看」: /library?booklist=<id> (路由按 fullPath 重建视图, 不清查询参数)
watch(() => [route.query.booklist, library.loaded] as const, ([id]) => {
  if (typeof id === 'string' && id && !paperMode.value && library.booklists.some(item => item.id === id)) {
    openBooklist(id)
  }
}, { immediate: true })
watch(() => route.query.view, view => { if (view === 'booklists' && !paperMode.value) showBooklists() }, { immediate: true })

// 顶部「今日阅读」入口 (藏书模式), 记录变化时实时刷新
const todaySeconds = ref(0)
let stopReadingLog: (() => void) | undefined
async function refreshToday() {
  try {
    const daily = await loadDaily()
    todaySeconds.value = daily[localDay()]?.seconds ?? 0
  } catch {
    todaySeconds.value = 0
  }
}
const todayMinutes = computed(() => Math.floor(todaySeconds.value / 60))
const settings = useSettings()
const goalMinutes = computed(() => Math.max(0, Math.round(settings.dailyGoalMinutes || 0)))
const todayRatio = computed(() => (goalMinutes.value > 0 ? Math.min(1, todaySeconds.value / (goalMinutes.value * 60)) : 0))
const todayDone = computed(() => goalMinutes.value > 0 && todayRatio.value >= 1)
const TODAY_RING_C = 2 * Math.PI * 5.5

onMounted(() => {
  library.refresh()
  window.addEventListener('keydown', onGlobalKeydown)
  void refreshToday()
  stopReadingLog = onReadingLogChange(() => void refreshToday())
})
onBeforeUnmount(() => {
  if (/^\/(read|paper|djvu)\//.test(router.currentRoute.value.path)) readerReturnBooklist = activeBooklistId.value || null
  window.removeEventListener('keydown', onGlobalKeydown)
  stopReadingLog?.()
})

useAndroidMainBack(() => true, closeLibraryLayer)

function onGlobalKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && closeLibraryLayer()) e.preventDefault()
}

function closeLibraryLayer() {
  if (showCloudUpload.value) return false // 上传对话框自己处理关闭及忙碌状态
  if (showBooklistShare.value || showBooklistImport.value) {
    showBooklistShare.value = false
    showBooklistImport.value = false
    return true
  }
  if (addSheet.value || menuBookId.value || infoBookId.value || batchMoreSheet.value || booklistSheet.value) return false // AppModal 自己处理 Esc
  if (showTagManage.value) showTagManage.value = false
  else if (showUrlModal.value) { if (!urlImporting.value) showUrlModal.value = false }
  else if (showTagModal.value) showTagModal.value = false
  else if (showBooklistManage.value) showBooklistManage.value = false
  else if (showBooklistPicker.value) showBooklistPicker.value = false
  else if (showBooklistCreate.value) showBooklistCreate.value = false
  else if (importMenu.value) importMenu.value = false
  else if (manageMode.value) toggleManage()
  else if (activeBooklistId.value) showBooklists()
  else if (showBooklistOverview.value) showBooklistOverview.value = false
  else return false
  return true
}

const totalReadingTime = computed(() => {
  const total = kindBooks.value.reduce((sum, b) => sum + (b.readingSeconds ?? 0), 0)
  return total >= 60 ? formatReadingTime(total) : ''
})

const allTags = computed(() => {
  const tags = new Set<string>()
  for (const book of kindBooks.value) for (const t of book.tags) tags.add(t)
  return [...tags].sort((a, b) => a.localeCompare(b, 'zh'))
})

const anyConvertible = computed(() => kindBooks.value.some(book => canConvertToEpub(book.format)))
const kindBooks = computed(() =>
  library.books.filter(b => (b.kind ?? 'book') === pageKind.value))

const activeBooklist = computed(() =>
  library.booklists.find(item => item.id === activeBooklistId.value))
const orderedBooklists = computed(() => orderLists(library.booklists, settings.booklistOrder))


const inSeries = computed(() => isSeries(activeBooklist.value))
// Number the complete series before applying search, tags or an alternate sort.
const volumeNumbers = computed(() => {
  if (!inSeries.value) return new Map<string, number>()
  const books = new Set(kindBooks.value.map(book => book.id))
  const ids = library.booklistBookIds[activeBooklistId.value] ?? []
  return new Map(ids.filter(id => books.has(id)).map((id, i) => [id, i + 1]))
})
watch([activeBooklistId, inSeries], () => {
  if (inSeries.value) sortBy.value = 'series'
  else if (sortBy.value === 'series') sortBy.value = 'recent'
}, { immediate: true })

const filtered = computed(() => {
  let list = kindBooks.value
  if (!paperMode.value && shelfStatus.value !== 'all') list = list.filter(b => shelfStatus.value === 'finished' ? (b.progress ?? 0) >= .99 : shelfStatus.value === 'unread' ? !b.lastReadAt && !(b.progress ?? 0) : (b.progress ?? 0) < .99 && (!!b.lastReadAt || (b.progress ?? 0) > 0))
  if (!paperMode.value && activeBooklistId.value) {
    const ids = new Set(library.booklistBookIds[activeBooklistId.value] ?? [])
    list = list.filter(book => ids.has(book.id))
  }
  if (tagFilter.value) list = list.filter(b => b.tags.includes(tagFilter.value))
  if (paperMode.value && paperStatus.value) list = list.filter(b => paperState(b) === paperStatus.value)
  const kw = keyword.value.trim().toLowerCase()
  if (kw) {
    list = list.filter(b =>
      b.title.toLowerCase().includes(kw)
      || b.author.toLowerCase().includes(kw)
      || b.tags.some(t => t.toLowerCase().includes(kw)))
  }
  const sorted = [...list]
  switch (sortBy.value) {
    case 'series': {
      const ranks = volumeNumbers.value
      return sorted.sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity))
    }
    case 'recent':
      sorted.sort((a, b) => (b.lastReadAt ?? b.addedAt) - (a.lastReadAt ?? a.addedAt))
      break
    case 'added':
      sorted.sort((a, b) => b.addedAt - a.addedAt)
      break
    case 'title':
      sorted.sort((a, b) => a.title.localeCompare(b.title, 'zh'))
      break
    case 'author':
      sorted.sort((a, b) => a.author.localeCompare(b.author, 'zh'))
      break
  }
  // 置顶的书永远排最前 (按置顶时间新→旧)
  return [
    ...sorted.filter(b => b.pinnedAt).sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)),
    ...sorted.filter(b => !b.pinnedAt),
  ]
})

const importFailures = ref<{ failures: ImportResult[]; retry: () => void } | null>(null)

async function handleFiles(files: FileList | Array<File | LazyImportFile>, folder?: { name: string; entries: FolderFile[] }) {
  if (!files.length || importing.value) return
  // 文件输入框清空时 FileList 会跟着清空，保留本批用于重试。
  const batch = [...files]
  const kind = pageKind.value
  const booklistId = kind === 'book' ? activeBooklistId.value : ''
  importing.value = true
  try {
    const results = await importFiles(batch, '本地导入', (done, total, current) => {
      importState.value = { done, total, current }
    }, { kind })
    await library.refresh()
    const ids = results.filter(r => r.ok && r.bookId).map(r => r.bookId!)
    if (booklistId && ids.length) await library.addBooksToBooklist(booklistId, ids)
    if (kind === 'book' && folder) await addFolderBooklists(library, folder.name, folder.entries, results)
    if (ids.length) toast(t(kind === 'paper' ? 'library.importPapersSuccess' : 'library.importSuccess', { count: ids.length }), 'success')
    const failures = results.filter(r => !r.ok)
    if (failures.length && results.length > 1) {
      const failed = (_: unknown, i: number) => !results[i].ok
      const retryFiles = batch.filter(failed)
      const retryFolder = folder && { name: folder.name, entries: folder.entries.filter(failed) }
      importFailures.value = { failures, retry: () => {
        importFailures.value = null
        void handleFiles(retryFiles, retryFolder)
      } }
    } else if (failures.length) {
      toast(`${failures[0].fileName}: ${failures[0].error}`, 'error', 5000)
    }
  } catch (e: any) {
    toast(e?.message ?? t('common.unknownError'), 'error', 6000)
  } finally {
    importing.value = false
  }
}

function onPick(e: Event) {
  const input = e.target as HTMLInputElement
  if (input.files) handleFiles(input.files)
  input.value = ''
}

// 选择文件夹: 递归找出书, 同一本书多种格式只留最推荐的, 先确认再导入
const bulkOpen = ref(false)
const folderInput = ref<HTMLInputElement>()
/** 以触屏为主的设备: 文案不提「拖入」 */
const touchPrimary = useMediaQuery(MQ.touch)
const folderSupported = canPickFolder()
const folderPick = ref<{ scanning: boolean; scan?: FolderScan; plan?: FolderPlan<FolderFile> } | null>(null)

async function chooseFolder() {
  importMenu.value = false
  if (importing.value) return
  if (!useNativeFolderPicker()) { folderInput.value?.click(); return }
  try {
    const scan = await scanNativeFolder(name => { folderPick.value = { scanning: true, scan: { name, entries: [], truncated: false } } })
    if (scan) showFolderPlan(scan); else folderPick.value = null
  } catch (e: any) {
    folderPick.value = null
    toast(t('folder.scanFailed', { msg: e?.message ?? String(e) }), 'error', 6000)
  }
}

function onFolderPick(e: Event) {
  const input = e.target as HTMLInputElement
  const scan = input.files ? scanFromFileList(input.files) : null
  input.value = ''
  if (scan) showFolderPlan(scan)
}

function showFolderPlan(scan: FolderScan) {
  const kind = pageKind.value
  // 藏书里已有同名文件的不再导入 (导入流程本身不做内容去重)
  const existing = library.books.filter(b => (b.kind ?? 'book') === kind).map(b => b.fileName)
  folderPick.value = { scanning: false, scan, plan: planFolderPick(scan.entries, { formats: IMPORT_FORMATS, existingFileNames: existing }) }
}

function confirmFolderImport(createBooklists: boolean) {
  const selected = folderPick.value?.plan?.selected ?? []
  const name = folderPick.value?.scan?.name ?? ''
  folderPick.value = null
  if (selected.length) void handleFiles(selected.map(e => e.file ?? { name: e.name, load: () => loadFolderFile(e) }), createBooklists ? { name, entries: selected } : undefined)
}

function onDrop(e: DragEvent) {
  dragging.value = false
  if (e.dataTransfer?.files) handleFiles(e.dataTransfer.files)
}

function openBook(book: BookMeta) {
  // PDF 统一走论文阅读器 (可选 MuPDF/PDFium 渲染 + PDFium 交互几何), 藏书与论文共用
  router.push(readerPath(book))
}

const pendingRemoval = ref<BookMeta[]>([])
function removeBook(book: BookMeta) {
  pendingRemoval.value = [book]
}

// ---- URL 导入 ----
const showUrlModal = ref(false)
const urlDraft = ref('')
const urlImporting = ref('')

async function doUrlImport() {
  const url = urlDraft.value.trim()
  if (!url || urlImporting.value) return
  if (!/^https?:\/\//i.test(url)) {
    toast(t('library.urlInvalid'), 'error')
    return
  }
  urlImporting.value = t('common.connecting')
  const kind = pageKind.value
  const booklistId = kind === 'book' ? activeBooklistId.value : ''
  try {
    const result = await importFromUrl(url, p => {
      urlImporting.value = p.fraction != null
        ? t('library.urlDownloading', { pct: (p.fraction * 100).toFixed(0), mb: p.receivedMB })
        : t('library.urlDownloadingMB', { mb: p.receivedMB })
    }, { kind })
    if (!result.ok) throw new Error(result.error)
    await library.refresh()
    if (booklistId && result.bookId) await library.addBooksToBooklist(booklistId, [result.bookId])
    showUrlModal.value = false
    urlDraft.value = ''
    toast(t('library.importSuccess', { count: 1 }), 'success')
  } catch (e: any) {
    toast(t('library.urlImportFailed', { msg: e?.message ?? e }), 'error', 6000)
  } finally {
    urlImporting.value = ''
  }
}

// ---- 导入菜单 ----
const importMenu = ref(false)

// ---- 批量管理 ----
function toggleManage() {
  manageMode.value = !manageMode.value
  selectedIds.value = new Set()
}

function toggleSelect(id: string) {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
}

function selectAll() {
  selectedIds.value = selectedIds.value.size === filtered.value.length
    ? new Set()
    : new Set(filtered.value.map(b => b.id))
}

function batchDelete() {
  pendingRemoval.value = library.books.filter(book => selectedIds.value.has(book.id))
}

async function batchTag() {
  const tags = parseTagDraft(tagDraft.value)
  const storage = await (await import('../../storage/index.ts')).getStorage()
  for (const id of selectedIds.value) {
    const book = library.books.find(b => b.id === id)
    if (!book) continue
    const merged = [...new Set([...book.tags, ...tags])]
    await storage.updateBook(id, { tags: merged })
    book.tags = merged
  }
  showTagModal.value = false
  tagDraft.value = ''
  toast(t('library.tagsAdded', { count: selectedIds.value.size }), 'success')
}

async function togglePin(book: BookMeta) {
  const storage = await (await import('../../storage/index.ts')).getStorage()
  const pinnedAt = book.pinnedAt ? 0 : Date.now()
  await storage.updateBook(book.id, { pinnedAt })
  book.pinnedAt = pinnedAt || undefined
  toast(pinnedAt ? t('library.pinned') : t('library.unpinned'), 'success')
}

async function batchMoveKind(ids: Iterable<string> = selectedIds.value) {
  const target: 'book' | 'paper' = paperMode.value ? 'book' : 'paper'
  const storage = await (await import('../../storage/index.ts')).getStorage()
  let count = 0
  for (const id of ids) {
    const book = library.books.find(b => b.id === id)
    if (!book) continue
    await storage.updateBook(id, { kind: target })
    book.kind = target
    count++
  }
  toast(t(target === 'paper' ? 'library.movedToPapers' : 'library.movedToBooks', { count }), 'success')
  selectedIds.value = new Set()
}

async function batchPin(pin: boolean) {
  const storage = await (await import('../../storage/index.ts')).getStorage()
  let stamp = Date.now()
  for (const id of selectedIds.value) {
    const book = library.books.find(b => b.id === id)
    if (!book) continue
    const pinnedAt = pin ? stamp-- : 0
    await storage.updateBook(id, { pinnedAt })
    book.pinnedAt = pinnedAt || undefined
  }
  toast(pin ? t('library.pinned') : t('library.unpinned'), 'success')
}

/** 私密: 只留在本机, 不参与多端同步 (见 services/sync/engine.ts) */
async function batchPrivate(on: boolean) {
  await setPrivate([...selectedIds.value], on)
}
async function setPrivate(ids: string[], on: boolean) {
  const storage = await (await import('../../storage/index.ts')).getStorage()
  for (const id of ids) {
    const book = library.books.find(b => b.id === id)
    if (!book) continue
    await storage.updateBook(id, { noSync: on })
    book.noSync = on || undefined
  }
  toast(on ? t('library.privateOn') : t('library.privateOff'), 'success')
}

// ---- 书单 ----
function booklistCount(id: string) {
  const ids = new Set(library.booklistBookIds[id] ?? [])
  return library.books.filter(
    book => (book.kind ?? 'book') === 'book' && ids.has(book.id)).length
}

function isBooklistNameTaken(name: string, ignoreId = '') {
  const normalized = name.trim().toLocaleLowerCase()
  return library.booklists.some(
    item => item.id !== ignoreId && item.name.trim().toLocaleLowerCase() === normalized)
}

function openCreateBooklist() {
  booklistDraft.value = ''
  showBooklistCreate.value = true
}

async function createBooklist() {
  const name = booklistDraft.value.trim()
  if (!name) return
  if (isBooklistNameTaken(name)) {
    toast(t('library.booklistNameExists'), 'error')
    return
  }
  const id = await library.createBooklist(name)
  if (!showBooklistOverview.value) openBooklist(id)
  showBooklistCreate.value = false
  booklistDraft.value = ''
  toast(t('library.booklistCreated', { name }), 'success')
}

function openBooklistManage() {
  booklistRenames.value = Object.fromEntries(
    library.booklists.map(item => [item.id, item.name]))
  showBooklistManage.value = true
}

async function renameBooklist(id: string) {
  const name = booklistRenames.value[id]?.trim()
  const current = library.booklists.find(item => item.id === id)
  if (!name || !current || name === current.name) return
  if (isBooklistNameTaken(name, id)) {
    toast(t('library.booklistNameExists'), 'error')
    return
  }
  await library.renameBooklist(id, name)
  booklistRenames.value[id] = name
  toast(t('library.booklistRenamed'), 'success')
}

const { deleteBooklist, deleting } = useBooklistDeletion(activeBooklistId, booklistRenames)

function openBooklistPicker(ids: string[]) {
  if (!ids.length) return
  pickerBookIds.value = [...new Set(ids)]
  pickerDraft.value = ''
  showBooklistPicker.value = true
}

const seriesEditor = ref<InstanceType<typeof SeriesEditor>>()
function seriesSaved(id: string) {
  if (manageMode.value) toggleManage()
  openBooklist(id)
  if (isSeries(library.booklists.find(item => item.id === id))) sortBy.value = 'series'
}

function chooseBooks() {
  if (inSeries.value) {
    seriesEditor.value?.edit(activeBooklistId.value)
    return
  }
  activeBooklistId.value = ''
  manageMode.value = true
}

function newSeriesFromSelection() {
  showBooklistPicker.value = false
  seriesEditor.value?.edit('', pickerBookIds.value, pickerDraft.value.trim())
}

const { pendingBooks, adding, addPickerBooks } = usePickerBooks(pickerBookIds, showBooklistPicker)

async function createBooklistAndAdd() {
  const name = pickerDraft.value.trim()
  if (!name) return
  if (isBooklistNameTaken(name)) {
    toast(t('library.booklistNameExists'), 'error')
    return
  }
  const id = await library.createBooklist(name)
  await library.addBooksToBooklist(id, pickerBookIds.value)
  toast(t('library.addedToBooklist', {
    count: pickerBookIds.value.length,
    name,
  }), 'success')
  showBooklistPicker.value = false
  pickerDraft.value = ''
}

async function removeSelectedFromBooklist() {
  if (!activeBooklist.value || !selectedIds.value.size) return
  const count = selectedIds.value.size
  await library.removeBooksFromBooklist(
    activeBooklist.value.id, [...selectedIds.value])
  selectedIds.value = new Set()
  toast(t('library.removedFromBooklist', {
    count,
    name: activeBooklist.value.name,
  }), 'success')
}

// ---- 分类 (标签) 管理: 重命名 / 删除 ----
const showTagManage = ref(false)
const tagRenames = ref<Record<string, string>>({})

function openTagManage() {
  tagRenames.value = Object.fromEntries(allTags.value.map(tag => [tag, tag]))
  showTagManage.value = true
}

function tagCount(tag: string) {
  return library.books.filter(b => b.tags.includes(tag)).length
}

async function renameTag(oldName: string) {
  const newName = tagRenames.value[oldName]?.trim()
  if (!newName || newName === oldName) return
  const storage = await (await import('../../storage/index.ts')).getStorage()
  for (const book of library.books) {
    if (!book.tags.includes(oldName)) continue
    const tags = [...new Set(book.tags.map(x => (x === oldName ? newName : x)))]
    await storage.updateBook(book.id, { tags })
    book.tags = tags
  }
  if (tagFilter.value === oldName) tagFilter.value = newName
  delete tagRenames.value[oldName]
  tagRenames.value[newName] = newName
  toast(t('library.tagRenamed'), 'success')
}

async function deleteTag(tag: string) {
  if (!(await askConfirm(t('library.deleteTagConfirm', { tag }), deleteConfirmOptions()))) return
  const storage = await (await import('../../storage/index.ts')).getStorage()
  for (const book of library.books) {
    if (!book.tags.includes(tag)) continue
    const tags = book.tags.filter(x => x !== tag)
    await storage.updateBook(book.id, { tags })
    book.tags = tags
  }
  if (tagFilter.value === tag) tagFilter.value = ''
  delete tagRenames.value[tag]
  toast(t('library.tagDeleted'), 'success')
}

// ---- 手机藏书页 (≤720px): 继续阅读 / 列表标题 / 底部面板 / 选择栏; 桌面布局不变 ----
const phone = useMediaQuery(MQ.phone)
const addSheet = ref(false)
const menuBookId = ref('')
/** 书籍信息弹窗 (书卡菜单 / 右键 / 操作面板「书籍信息」) */
const infoBookId = ref('')
const batchMoreSheet = ref(false)
const booklistSheet = ref(false)
const menuBook = computed(() => library.books.find(book => book.id === menuBookId.value))

/** 最近打开的书; 搜索 / 筛选 / 书单 / 选择时不显示 */
const resumeBooks = computed(() => {
  if (!phone.value || manageMode.value || settings.features.resumeCard === 'off') return undefined
  if (keyword.value.trim() || tagFilter.value || activeBooklistId.value || paperStatus.value) return undefined
  return kindBooks.value
    .filter(book => book.lastReadAt)
    .sort((a, b) => (b.lastReadAt ?? 0) - (a.lastReadAt ?? 0))
    .slice(0, 8)
})
const resumeBook = computed(() => resumeBooks.value?.[0])
const resumeShelfActiveId = ref('')
const resumeShelfActiveBook = computed(() => resumeBooks.value?.find(book => book.id === resumeShelfActiveId.value) ?? resumeBook.value)
watch(resumeBooks, books => {
  if (!books?.some(book => book.id === resumeShelfActiveId.value)) resumeShelfActiveId.value = books?.[0]?.id ?? ''
}, { immediate: true })

/** 论文页码: PDF 阅读器存 location=当前页, progress=当前页/总页数 */
function paperPages(book: BookMeta): { current: number; total: number } | undefined {
  const current = parseInt(book.location ?? '', 10)
  if (!current || !book.progress) return undefined
  return { current, total: Math.max(current, Math.round(current / book.progress)) }
}
function paperProgressText(book: BookMeta) {
  const pages = paperPages(book)
  if (pages) return t('library.paperPages', pages)
  return book.progress ? t('library.readPercent', { pct: Math.round(book.progress * 100) }) : t('library.unread')
}
const PAPER_STATES: PaperState[] = ['reading', 'unread', 'done']
const paperStateCounts = computed(() => {
  const counts: Record<PaperState, number> = { reading: 0, unread: 0, done: 0 }
  for (const book of kindBooks.value) counts[paperState(book)]++
  return counts
})
const PAPER_STATE_LABEL: Record<PaperState, string> = { reading: 'library.paperReading', unread: 'library.paperUnread', done: 'library.paperDone' }

/** 论文行长按进入选择 (书卡的长按在 BookCard 里) */
let pressTimer = 0
let pressPoint: { x: number; y: number } | null = null
let pressFired = false
function rowPressStart(book: BookMeta, event: PointerEvent) {
  if (manageMode.value || event.button > 0) return
  pressFired = false
  pressPoint = { x: event.clientX, y: event.clientY }
  clearTimeout(pressTimer)
  pressTimer = window.setTimeout(() => {
    pressFired = true
    onLongPress(book)
  }, 500)
}
function rowPressMove(event: PointerEvent) {
  if (pressPoint && Math.hypot(event.clientX - pressPoint.x, event.clientY - pressPoint.y) > 10) rowPressEnd()
}
function rowPressEnd() {
  clearTimeout(pressTimer)
  pressPoint = null
}
function onPaperRowClick(book: BookMeta) {
  if (pressFired) {
    pressFired = false
    return
  }
  if (manageMode.value) toggleSelect(book.id)
  else openBook(book)
}

const listScope = computed(() => {
  const count = t(paperMode.value ? 'library.paperCount' : 'library.bookCount', { count: filtered.value.length })
  const status = paperMode.value && paperStatus.value ? t(PAPER_STATE_LABEL[paperStatus.value]) : ''
  if (inSeries.value && !keyword.value.trim()) return t('series.count', { count: filtered.value.length })
  const scope = keyword.value.trim() ? t('library.searchResults') : activeBooklist.value?.name ?? (tagFilter.value || status)
  return t('library.listScope', { scope: scope || t('library.filterAll'), count })
})

/** 长按封面: 进入选择并选中这本 */
function onLongPress(book: BookMeta) {
  navigator.vibrate?.(12)
  manageMode.value = true
  selectedIds.value = new Set([book.id])
}
const selectedBooks = computed(() => library.books.filter(book => selectedIds.value.has(book.id)))
const allSelectedPinned = computed(() => !!selectedBooks.value.length && selectedBooks.value.every(book => book.pinnedAt))
const allSelectedPrivate = computed(() => !!selectedBooks.value.length && selectedBooks.value.every(book => book.noSync))

/* 先关面板再执行: AppModal 卸载前会拦下路由跳转, 也会让其它弹窗处于 inert */
async function bookMenuAction(run: (book: BookMeta) => unknown) {
  const book = menuBook.value
  menuBookId.value = ''
  await nextTick()
  if (book) await run(book)
}
async function batchMoreAction(run: () => unknown) {
  batchMoreSheet.value = false
  await nextTick()
  await run()
}
async function addAction(run: () => unknown) {
  addSheet.value = false
  await nextTick()
  await run()
}
async function booklistAction(run: () => unknown) {
  booklistSheet.value = false
  await nextTick()
  await run()
}

async function batchClearTags() {
  const storage = await (await import('../../storage/index.ts')).getStorage()
  for (const id of selectedIds.value) {
    const book = library.books.find(b => b.id === id)
    if (!book) continue
    await storage.updateBook(id, { tags: [] })
    book.tags = []
  }
  showTagModal.value = false
  toast(t('library.tagsCleared'), 'success')
}
</script>

<template>
  <div
    class="library"
    :class="{ dragging }"
    @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false"
    @drop.prevent="onDrop"
    @click="importMenu = false"
  >
    <header v-show="!(phone && manageMode)" class="toolbar ink-frame">
      <div class="heading">
        <h1 class="library-tabs" :aria-label="t('library.title')">
          <router-link to="/library" replace>{{ t('library.books') }}</router-link>
          <router-link v-if="settings.features.papersNav" to="/papers" replace>{{ t('nav.papers') }}</router-link>
        </h1>
        <span v-if="library.loaded" class="count">
          {{ t(paperMode ? 'library.paperCount' : 'library.bookCount', { count: kindBooks.length }) }}<template v-if="totalReadingTime && !phone"> · {{ t('library.totalReading', { time: totalReadingTime }) }}</template>
        </span>
        <router-link
          v-if="!paperMode"
          to="/stats"
          class="today-link hit"
          :class="{ done: todayDone }"
          :title="t('stats.libraryTodayTitle', { m: todayMinutes })"
          :aria-label="t('stats.libraryTodayTitle', { m: todayMinutes })"
        >
          <svg v-if="goalMinutes > 0" class="today-ring" viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
            <circle cx="7" cy="7" r="5.5" class="today-ring-track" />
            <circle
              cx="7"
              cy="7"
              r="5.5"
              class="today-ring-fill"
              :stroke-dasharray="TODAY_RING_C"
              :stroke-dashoffset="TODAY_RING_C * (1 - todayRatio)"
            />
          </svg>
          <svg v-else viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M4 13a1.5 1.5 0 0 1 3 0v5.5a1.5 1.5 0 0 1-3 0V13zm6.5-5a1.5 1.5 0 0 1 3 0v10.5a1.5 1.5 0 0 1-3 0V8zM17 4.5a1.5 1.5 0 0 1 3 0v14a1.5 1.5 0 0 1-3 0v-14z"/></svg>
          <span class="hide-narrow">{{ goalMinutes > 0 && !todayDone ? t('stats.libraryTodayGoal', { m: todayMinutes, goal: goalMinutes }) : t('stats.libraryToday', { m: todayMinutes }) }}</span>
          <span class="only-narrow">{{ goalMinutes > 0 && !todayDone ? t('stats.libraryTodayGoalShort', { m: todayMinutes, goal: goalMinutes }) : t('stats.libraryTodayShort', { m: todayMinutes }) }}</span>
        </router-link>
      </div>
      <div class="spacer" />
      <div class="search-field">
        <svg class="search-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M10.5 3a7.5 7.5 0 0 1 5.96 12.06l4.24 4.24a1 1 0 0 1-1.42 1.4l-4.24-4.23A7.5 7.5 0 1 1 10.5 3zm0 2a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z"/></svg>
        <input
          v-model="keyword"
          class="input search"
          type="search"
          :placeholder="t(paperMode ? 'library.searchPapersPlaceholder' : 'library.searchPlaceholder')"
          :aria-label="t('common.search')"
          autocomplete="off"
          spellcheck="false"
        />
        <button v-if="keyword" type="button" class="search-clear" :aria-label="t('common.clear')" @click="keyword = ''">
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M6.7 5.3a1 1 0 0 0-1.4 1.4L10.6 12l-5.3 5.3a1 1 0 1 0 1.4 1.4l5.3-5.3 5.3 5.3a1 1 0 0 0 1.4-1.4L13.4 12l5.3-5.3a1 1 0 0 0-1.4-1.4L12 10.6 6.7 5.3z"/></svg>
        </button>
      </div>
      <AppSelect v-if="!phone" v-model="sortBy" class="input sort" :aria-label="t('common.sortBy')">
        <option v-if="inSeries" value="series">{{ t('series.sort') }}</option>
        <option value="recent">{{ t('library.sortRecent') }}</option>
        <option value="added">{{ t('library.sortAdded') }}</option>
        <option value="title">{{ t(paperMode ? 'library.sortPaperTitle' : 'library.sortTitle') }}</option>
        <option value="author">{{ t('library.sortAuthor') }}</option>
      </AppSelect>
      <button v-if="kindBooks.length && !phone" class="btn" :class="{ 'btn-primary': manageMode }" :aria-pressed="manageMode" @click="toggleManage">
        {{ manageMode ? t('common.done') : t('library.manage') }}
      </button>
      <!-- 手机: 圆形「＋」, 添加方式在底部面板里 -->
      <button
        v-if="phone"
        class="add-fab"
        :disabled="importing"
        :title="t(paperMode ? 'library.importPapers' : 'library.import')"
        :aria-label="t(paperMode ? 'library.importPapers' : 'library.import')"
        aria-haspopup="dialog"
        @click.stop="addSheet = true"
      >
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M11 13H5a1 1 0 1 1 0-2h6V5a1 1 0 1 1 2 0v6h6a1 1 0 1 1 0 2h-6v6a1 1 0 1 1-2 0v-6z"/></svg>
      </button>
      <div v-else class="import-group">
        <button
          class="btn btn-primary import-main"
          :disabled="importing"
          :aria-label="t(paperMode ? 'library.importPapers' : 'library.import')"
          @click="fileInput?.click()"
        >
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M11 13H5a1 1 0 1 1 0-2h6V5a1 1 0 1 1 2 0v6h6a1 1 0 1 1 0 2h-6v6a1 1 0 1 1-2 0v-6z"/></svg>
          <span class="hide-narrow">{{ t(paperMode ? 'library.importPapers' : 'library.import') }}</span>
          <span class="only-narrow">{{ t('library.importShort') }}</span>
        </button>
        <button
          class="btn btn-primary import-caret"
          :title="t('library.moreImport')"
          :aria-label="t('library.moreImport')"
          aria-haspopup="menu"
          :aria-expanded="importMenu"
          @click.stop="importMenu = !importMenu"
        >
          <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M5.3 9.3a1 1 0 0 1 1.4 0l5.3 5.29 5.3-5.3a1 1 0 1 1 1.4 1.42l-6 6a1 1 0 0 1-1.4 0l-6-6a1 1 0 0 1 0-1.42z"/></svg>
        </button>
        <div v-if="importMenu" class="import-menu card" role="menu">
          <button role="menuitem" @click="importMenu = false; fileInput?.click()">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 6a3 3 0 0 1 3-3h3.6a3 3 0 0 1 2.1.9L14.4 5.6a1 1 0 0 0 .7.3H17a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V6zm3-1a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V8.9a1 1 0 0 0-1-1h-1.9a3 3 0 0 1-2.1-.9L11.3 5.3a1 1 0 0 0-.7-.3H7z"/></svg>
            {{ t('library.importLocal') }}
          </button>
          <button role="menuitem" :disabled="importing" class="import-bulk" @click="importMenu = false; bulkOpen = true">
            <ImportSourceIcon name="cloud" :size="16" />
            {{ t('bulk.title') }}
          </button>
          <button v-if="folderSupported" role="menuitem" class="import-folder" @click="chooseFolder()">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M8 11h8M8 15h5"/></svg>
            {{ t('folder.choose') }}
          </button>
          <button role="menuitem" @click="importMenu = false; showUrlModal = true">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M10.6 13.4a1 1 0 0 1 0-1.4l2.8-2.8a1 1 0 0 1 1.4 1.4l-2.8 2.8a1 1 0 0 1-1.4 0zM7 17a3 3 0 0 1 0-4.24l2.12-2.12a1 1 0 1 1 1.42 1.42L8.4 14.17a1 1 0 0 0 1.42 1.42l2.12-2.12a1 1 0 1 1 1.41 1.41L11.24 17A3 3 0 0 1 7 17zm10-10a3 3 0 0 1 0 4.24l-2.12 2.12a1 1 0 1 1-1.42-1.42l2.12-2.11a1 1 0 0 0-1.42-1.42l-2.12 2.12a1 1 0 0 1-1.41-1.41L12.76 7A3 3 0 0 1 17 7z"/></svg>
            {{ t('library.urlImportTitle') }}
          </button>
          <button role="menuitem" @click="uploadBooks()">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-2 5 5 0 0 1 1.2 10h-2M12 20V10m-4 4 4-4 4 4"/></svg>
            {{ t('library.uploadToCloud') }}
          </button>
          <!-- 互传入口 (手机底部标签栏没有「互传」); 设置里关闭互传时隐藏 -->
          <button v-if="settings.features.transfer" role="menuitem" @click="importMenu = false; router.push('/transfer')">
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M16.3 3.3a1 1 0 0 1 1.4 0l3 3a1 1 0 0 1 0 1.4l-3 3a1 1 0 1 1-1.4-1.4L17.58 8H5a1 1 0 0 1 0-2h12.59l-1.3-1.3a1 1 0 0 1 0-1.4zM7.7 13.3a1 1 0 0 1 0 1.4L6.42 16H19a1 1 0 1 1 0 2H6.41l1.3 1.3a1 1 0 1 1-1.42 1.4l-3-3a1 1 0 0 1 0-1.4l3-3a1 1 0 0 1 1.42 0z"/></svg>
            {{ t('transfer.libraryEntry') }}
          </button>
        </div>
      </div>
      <!-- 手机端换行点: 标题+今日+添加 一行, 搜索一行 (排序 / 选择在书格上方的列表标题里) -->
      <span class="row-break" aria-hidden="true" />
      <input ref="fileInput" type="file" multiple :accept="ACCEPT_APP" hidden @change="onPick" />
      <!-- 选文件夹: 不带 multiple, e2e 的 input[type=file][multiple] 仍只指向上面的文件输入框 -->
      <input v-if="folderSupported" ref="folderInput" type="file" webkitdirectory hidden data-folder-input @change="onFolderPick" />
    </header>
    <!-- 手机端的格式说明在添加面板里 -->
    <p v-if="!phone" class="add-books-hint">{{ t(touchPrimary ? 'library.addFormatsHintTouch' : 'library.addFormatsHint') }}<span v-if="activeBooklist"> · {{ t('library.addIntoBooklist', { name: activeBooklist.name }) }}</span></p>

    <!-- 手机: 在读 (最近打开的书) -->
    <section v-if="resumeBooks?.length && settings.features.resumeCard !== 'off' && !showBooklistOverview && !activeBooklistId" class="resume-shelf" :aria-label="t('library.inReading')">
      <div class="resume-shelf-heading">
        <h2>{{ t('library.inReading') }}</h2>
        <span>{{ resumeBooks.length }} {{ t('library.booksUnit') }}</span>
      </div>
      <div class="resume-shelf-track" role="list">
        <button
          v-for="(book, index) in resumeBooks"
          :key="book.id"
          class="resume-shelf-card"
          :class="{ 'resume-shelf-card--active': book.id === resumeShelfActiveBook?.id, 'resume-shelf-card--first': index === 0 }"
          type="button"
          role="listitem"
          :aria-label="`${t('library.continueReading')}: ${book.title}`"
          @click="resumeShelfActiveId = book.id; openBook(book)"
        >
          <span class="resume-shelf-cover" aria-hidden="true">
            <BookCover :title="shortTitle(book.title)" :author="shortAuthor(book.author)" :src="library.coverUrls[book.id]" />
          </span>
          <span v-if="settings.features.resumeCard === 'full' && book.id === resumeShelfActiveBook?.id" class="resume-shelf-info">
            <span class="resume-shelf-title">{{ shortTitle(book.title) }}</span>
            <span class="resume-shelf-meta">{{ paperMode ? paperProgressText(book) : `${Math.min(100, Math.max(0, Math.round((book.progress ?? 0) * 100)))}%` }}</span>
            <span class="resume-shelf-progress" aria-hidden="true"><span :style="{ width: `${Math.max(2, Math.round((book.progress ?? 0) * 100))}%` }" /></span>
          </span>
        </button>
      </div>
    </section>

    <!-- 手机论文页: 阅读状态 + 标签合成一行可横滑的筛选 -->
    <div v-if="phone && paperMode && kindBooks.length && !manageMode" class="paper-chips" role="group" :aria-label="t('library.paperFilter')">
      <button class="paper-chip" :class="{ active: !paperStatus && !tagFilter }" :aria-pressed="!paperStatus && !tagFilter" @click="paperStatus = ''; tagFilter = ''">
        {{ t('library.filterAll') }}<span class="paper-chip-n">{{ kindBooks.length }}</span>
      </button>
      <button
        v-for="state in PAPER_STATES"
        :key="state"
        class="paper-chip"
        :class="{ active: paperStatus === state }"
        :aria-pressed="paperStatus === state"
        @click="paperStatus = paperStatus === state ? '' : state"
      >{{ t(PAPER_STATE_LABEL[state]) }}<span class="paper-chip-n">{{ paperStateCounts[state] }}</span></button>
      <button
        v-for="tag in allTags"
        :key="tag"
        class="paper-chip"
        :class="{ active: tagFilter === tag }"
        :aria-pressed="tagFilter === tag"
        @click="tagFilter = tagFilter === tag ? '' : tag"
      >{{ tag }}</button>
      <button v-if="allTags.length" class="paper-chip ghost" @click="openTagManage">{{ t('library.manageTags') }}</button>
    </div>

    <!-- 标签筛选 -->
    <div v-if="allTags.length && !(phone && paperMode)" class="tag-row">
      <button class="tag-chip" :class="{ active: !tagFilter }" :aria-pressed="!tagFilter" @click="tagFilter = ''">{{ t('library.filterAll') }}</button>
      <button
        v-for="tag in allTags"
        :key="tag"
        class="tag-chip"
        :class="{ active: tagFilter === tag }"
        :aria-pressed="tagFilter === tag"
        @click="tagFilter = tagFilter === tag ? '' : tag"
      >{{ tag }}</button>
      <button class="tag-chip tag-manage" :title="t('library.manageTags')" @click="openTagManage">
        <svg viewBox="0 0 24 24" width="12" height="12"><path fill="currentColor" d="M16.9 3.1a2.5 2.5 0 0 1 3.54 0l.46.46a2.5 2.5 0 0 1 0 3.54L9.83 18.17a2 2 0 0 1-.9.52l-3.67 1a1 1 0 0 1-1.23-1.23l1-3.67a2 2 0 0 1 .52-.9L16.9 3.1zm2.12 1.42a.5.5 0 0 0-.7 0l-1.1 1.08 1.17 1.18 1.09-1.1a.5.5 0 0 0 0-.7l-.46-.46zM16.97 8.2 15.8 7.03 7 15.84l-.59 2.16 2.16-.59 8.4-9.2z"/></svg>
        {{ t('library.manageTags') }}
      </button>
    </div>

    <div v-if="converting" class="import-bar card convert-bar" role="status">
      <div class="import-text">
        {{ converting.total > 1
          ? t('convert.progressBatch', { done: converting.done + 1, total: converting.total, name: converting.current, pct: converting.pct })
          : t('convert.progress', { name: converting.current, pct: converting.pct }) }}
      </div>
      <div class="import-track" role="progressbar" :aria-valuenow="convertPercent" aria-valuemin="0" aria-valuemax="100" :aria-label="t('book.convertToEpub')">
        <div class="import-fill" :style="{ width: `${convertPercent}%` }" />
      </div>
    </div>

    <div v-if="importing" class="import-bar card" role="status" aria-live="polite">
      <div class="import-text">
        {{ t('library.importing', { name: importState.current, done: Math.min(importState.done + 1, importState.total), total: importState.total }) }}
      </div>
      <div class="import-track">
        <div class="import-fill" :style="{ width: `${(importState.done / Math.max(importState.total, 1)) * 100}%` }" />
      </div>
    </div>

    <nav v-if="!paperMode && library.loaded && !manageMode" class="shelf-filters" :aria-label="t('v2.readingStatus')">
      <button v-for="state in shelfChoices" :key="state" :class="{ active: !showBooklistOverview && !activeBooklistId && shelfStatus === state }" :aria-pressed="!showBooklistOverview && !activeBooklistId && shelfStatus === state" @click="showBooklistOverview = false; activeBooklistId = ''; shelfStatus = state">{{ t(`v2.shelf.${state}`) }}</button>
      <button :class="{ active: showBooklistOverview || (!!activeBooklistId && !inSeries) }" :aria-pressed="showBooklistOverview || (!!activeBooklistId && !inSeries)" @click="showBooklists">{{ t('library.booklists') }}</button>
    </nav>
    <div v-if="showBooklistOverview && !paperMode" class="booklist-overview-head"><h2>{{ t('v2.myBooklists') }}</h2><button v-if="library.booklists.length" class="list-text-btn" @click="openBooklistManage">{{ t('library.manage') }}</button></div>
    <SeriesEditor ref="seriesEditor" @saved="seriesSaved" />
    <SeriesShelf v-if="!paperMode && library.loaded && !manageMode && (kindBooks.length || library.booklists.some(isSeries)) && !showBooklistOverview && (!activeBooklistId || inSeries)" :active="activeBooklistId" :deleting="deleting" @edit="id => seriesEditor?.edit(id)" @delete="deleteBooklist" @read="openBook" @open="openBooklist" />

    <!-- 手机: 列表标题 (范围 · 数量 / 排序 / 选择) -->
    <div v-if="library.loaded && (kindBooks.length || activeBooklist) && !manageMode && !showBooklistOverview && (phone || activeBooklist)" class="list-head" :class="{ 'in-list': activeBooklist && !inSeries }">
      <button v-if="activeBooklist && !inSeries" class="list-text-btn list-back" :aria-label="t('v2.backToBooklists')" @click="showBooklists">‹ {{ t('library.booklists') }}</button><span class="list-scope">{{ listScope }}</span>
      <AppSelect v-model="sortBy" class="list-sort" :aria-label="t('common.sortBy')">
        <option v-if="inSeries" value="series">{{ t('series.sort') }}</option>
        <option value="recent">{{ t('library.sortRecent') }}</option>
        <option value="added">{{ t('library.sortAdded') }}</option>
        <option value="title">{{ t(paperMode ? 'library.sortPaperTitle' : 'library.sortTitle') }}</option>
        <option value="author">{{ t('library.sortAuthor') }}</option>
      </AppSelect>
      <button v-if="activeBooklist" class="list-icon-btn" :title="t('library.booklistActions')" :aria-label="t('library.booklistActions')" @click="booklistSheet = true">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="19" cy="12" r="1.7" fill="currentColor"/></svg>
      </button>
      <button class="list-text-btn" @click="toggleManage">{{ t('library.select') }}</button>
    </div>

    <!-- 手机选择模式: 顶部「取消 · 已选 N 本 · 全选」 -->
    <div v-if="phone && manageMode" class="phone-selectbar">
      <button class="list-text-btn" @click="toggleManage">{{ t('common.cancel') }}</button>
      <span class="phone-selectbar-label">{{ selectedIds.size ? t('library.selectedCount', { count: selectedIds.size }) : t('library.selectBooks') }}</span>
      <button class="list-text-btn" @click="selectAll">
        {{ selectedIds.size === filtered.length && filtered.length ? t('library.deselectAll') : t('library.selectAll') }}
      </button>
    </div>

    <div v-if="!library.loaded" class="grid" aria-busy="true" :aria-label="t('library.loading')">
      <div v-for="i in 12" :key="i" class="skeleton-card">
        <div class="skeleton skeleton-cover" />
        <div class="skeleton skeleton-line" />
        <div class="skeleton skeleton-line short" />
      </div>
    </div>

    <section v-else-if="showBooklistOverview && !paperMode" class="booklist-overview" :aria-label="t('v2.myBooklists')">
      <div v-if="visibleBooklists.length" class="booklist-tiles">
        <button v-for="item in visibleBooklists" :key="item.id" class="booklist-tile" @click="openBooklist(item.id)">
          <span class="booklist-tile-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M4 5h5v15H4zM10 4h5v16h-5zM17 5l4 1-3 14-4-1" /></svg></span>
          <span class="booklist-tile-copy"><strong>{{ item.name }}</strong><small><template v-if="isSeries(item)">{{ t('series.title') }} · </template>{{ t('library.bookCount', { count: booklistCount(item.id) }) }}<template v-if="library.booklistWanted[item.id]?.length"> · {{ t('v2.wantedCount', { count: library.booklistWanted[item.id].length }) }}</template></small></span>
          <svg class="booklist-tile-chevron" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m9 5 7 7-7 7" /></svg>
        </button>
      </div>
      <p v-else class="booklist-overview-empty">{{ keyword.trim() ? t('reader.noResults') : t('v2.booklistsEmptyHint') }}</p>
      <button class="btn booklist-create" @click="openCreateBooklist"><span aria-hidden="true">＋</span>{{ t('library.newBooklist') }}</button>
      <RecommendedBooklists v-if="settings.features.recommendedBooklists" :keyword="keyword" />
    </section>

    <div v-else-if="!kindBooks.length && !activeBooklist" class="empty">
      <div class="empty-icon" aria-hidden="true">
        <svg v-if="paperMode" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6M9 9h1"/></svg>
        <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M9 7h7M9 11h5"/></svg>
      </div>
      <p class="empty-title">{{ t(paperMode ? 'library.papersEmptyTitle' : 'library.emptyTitle') }}</p>
      <p class="hint">
        <template v-if="paperMode">{{ t('library.papersEmptyHint') }}</template>
        <template v-else>{{ t(touchPrimary ? 'library.emptyHintTouch' : 'library.emptyHint') }}<br />{{ t('library.supportedFormats') }}</template>
      </p>
      <div class="empty-actions">
        <button class="btn btn-primary" @click="fileInput?.click()">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M11 13H5a1 1 0 1 1 0-2h6V5a1 1 0 1 1 2 0v6h6a1 1 0 1 1 0 2h-6v6a1 1 0 1 1-2 0v-6z"/></svg>
          {{ t(paperMode ? 'library.importPapers' : 'library.import') }}
        </button>
        <button v-if="folderSupported" class="btn" @click="chooseFolder()">{{ t('folder.choose') }}</button>
        <router-link to="/catalogs" class="btn">{{ t('library.browseCatalogs') }}</router-link>
      </div>
    </div>

    <div
      v-else-if="activeBooklist && !filtered.length && !keyword.trim() && !tagFilter && !activeWanted.length"
      class="empty booklist-empty"
    >
      <div class="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-3.5L5 21V4a1 1 0 0 1 1-1z"/></svg>
      </div>
      <p class="empty-title">{{ t(inSeries ? 'series.emptyTitle' : 'library.emptyBooklist') }}</p>
      <p class="hint">{{ t(inSeries ? 'series.emptyHint' : 'library.emptyBooklistHint') }}</p>
      <div class="empty-actions">
        <button v-if="kindBooks.length" class="btn btn-primary" @click="chooseBooks">
          {{ t('library.chooseBooks') }}
        </button>
        <router-link v-else to="/catalogs" class="btn">{{ t('library.browseCatalogs') }}</router-link>
      </div>
    </div>

    <div v-else-if="!filtered.length && !showOnlyWanted" class="empty">
      <div class="empty-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      </div>
      <p class="empty-title">{{ t('reader.noResults') }}</p>
      <div class="empty-actions">
        <button class="btn" @click="keyword = ''; tagFilter = ''; paperStatus = ''; shelfStatus = 'all'">{{ t('common.clear') }}</button>
      </div>
    </div>

    <!-- 手机论文页: 列表 (论文首页缩略图大同小异, 标题长, 列表更好扫) -->
    <ul v-else-if="filtered.length && phone && paperMode" class="paper-list card" :class="{ selecting: manageMode }">
      <li
        v-for="book in filtered"
        :key="book.id"
        class="paper-row"
        :class="{ selected: selectedIds.has(book.id) }"
        role="button"
        tabindex="0"
        :aria-pressed="manageMode ? selectedIds.has(book.id) : undefined"
        :aria-label="book.title"
        @click="onPaperRowClick(book)"
        @keydown.enter.prevent="onPaperRowClick(book)"
        @pointerdown="rowPressStart(book, $event)"
        @pointermove="rowPressMove"
        @pointerup="rowPressEnd"
        @pointercancel="rowPressEnd"
        @contextmenu.prevent
      >
        <span v-if="manageMode" class="paper-check" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14"><path fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" d="m5 12.5 4.5 4.5L19 7.5"/></svg>
        </span>
        <span class="paper-thumb" aria-hidden="true">
          <img v-if="library.coverUrls[book.id]" :src="library.coverUrls[book.id]" alt="" loading="lazy" decoding="async" />
          <template v-else><b /><i /><i class="short" /><i /><i /><i /></template>
        </span>
        <span class="paper-text">
          <span class="paper-title">
            <svg v-if="book.pinnedAt" class="paper-pin" viewBox="0 0 24 24" width="12" height="12" :aria-label="t('library.pin')"><path fill="currentColor" d="M14.6 2.6a2 2 0 0 1 2.83 0l4 4a2 2 0 0 1 0 2.82l-3.18 3.18.35 2.47a2 2 0 0 1-.56 1.7l-1.1 1.1a1 1 0 0 1-1.42 0L11.6 13.9l-5.9 5.9a1 1 0 0 1-1.4-1.42l5.88-5.89-3.95-3.95a1 1 0 0 1 0-1.41l1.1-1.1a2 2 0 0 1 1.7-.57l2.47.35 3.1-3.2z"/></svg>
            {{ book.title }}
          </span>
          <span class="paper-author">{{ book.author || t('common.anonymous') }}</span>
          <span class="paper-meta">
            <span v-if="book.cloudHash">{{ t('library.cloudBadge') }}</span>
            <template v-else-if="paperState(book) === 'done'"><span class="paper-done">{{ t('library.paperDone') }}</span></template>
            <template v-else-if="book.progress">
              <span class="paper-track"><span :style="{ width: `${Math.max(2, Math.round(book.progress * 100))}%` }" /></span>
              <span>{{ paperProgressText(book) }}</span>
            </template>
            <span v-else>{{ t('library.unread') }}</span>
            <span v-if="book.noSync" class="paper-badge">{{ t('library.privateBadge') }}</span>
            <span v-for="tag in book.tags.slice(0, 2)" :key="tag" class="paper-badge">{{ tag }}</span>
          </span>
        </span>
        <button
          v-if="!manageMode"
          class="paper-more"
          :title="t('common.moreActions')"
          :aria-label="t('common.moreActions')"
          @click.stop="menuBookId = book.id"
          @pointerdown.stop
        >
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><circle cx="5" cy="12" r="1.7" fill="currentColor"/><circle cx="12" cy="12" r="1.7" fill="currentColor"/><circle cx="19" cy="12" r="1.7" fill="currentColor"/></svg>
        </button>
      </li>
    </ul>

    <div v-else-if="filtered.length" class="grid">
      <BookCard
        v-for="book in filtered"
        :key="book.id"
        :book="book"
        :volume="volumeNumbers.get(book.id)"
        :cover-url="library.coverUrls[book.id]"
        :selectable="manageMode"
        :selected="selectedIds.has(book.id)"
        :show-booklists="!paperMode"
        :convertible="canConvertToEpub(book.format)"
        :converting="!!converting"
        :sendable="settings.features.transfer"
        :compact="phone"
        @open="openBook(book)"
        @menu="menuBookId = book.id"
        @long-press="onLongPress(book)"
        @remove="removeBook(book)"
        @toggle-select="toggleSelect(book.id)"
        @toggle-pin="togglePin(book)"
        @add-to-booklist="openBooklistPicker([book.id])"
        @upload="uploadBooks([book.id])"
        @convert="convertBooks([book.id])"
        @send="sendBookToDevices(book.id)"
      />
    </div>

    <!-- 书单里还不在藏书中的书 (待找) -->
    <BooklistWantedPanel
      v-if="activeBooklist && library.loaded && !paperMode && !showBooklistOverview"
      :key="activeBooklist.id"
      :booklist-id="activeBooklist.id"
      :keyword="keyword"
    />

    <!-- 批量操作栏 -->
    <div v-if="manageMode && !phone" class="batch-bar card" role="toolbar" :aria-label="t('library.manage')">
      <span class="batch-count">{{ t('library.selectedCount', { count: selectedIds.size }) }}</span>
      <button class="btn btn-sm" @click="selectAll">
        {{ selectedIds.size === filtered.length && filtered.length ? t('library.deselectAll') : t('library.selectAll') }}
      </button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="uploadBooks([...selectedIds])">{{ t('library.uploadToCloud') }}</button>
      <button v-if="anyConvertible" class="btn btn-sm" :disabled="!selectedIds.size || !!converting" @click="convertBooks([...selectedIds])">{{ t('book.convertToEpub') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="batchMoveKind()">
        {{ paperMode ? t('library.moveToBooks') : t('library.moveToPapers') }}
      </button>
      <button
        v-if="!paperMode"
        class="btn btn-sm"
        :disabled="!selectedIds.size"
        @click="openBooklistPicker([...selectedIds])"
      >{{ t('series.picker') }}</button>
      <button
        v-if="activeBooklist"
        class="btn btn-sm"
        :disabled="!selectedIds.size"
        @click="removeSelectedFromBooklist"
      >{{ t(inSeries ? 'series.remove' : 'library.removeFromBooklist') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="batchPin(true)">{{ t('library.pin') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="batchPin(false)">{{ t('library.unpin') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="batchPrivate(true)">{{ t('library.setPrivate') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="batchPrivate(false)">{{ t('library.unsetPrivate') }}</button>
      <button class="btn btn-sm" :disabled="!selectedIds.size" @click="showTagModal = true">{{ t('library.setTags') }}</button>
      <button class="btn btn-sm btn-danger" :disabled="!selectedIds.size" @click="batchDelete">{{ t('common.delete') }}</button>
      <button class="btn btn-sm" @click="toggleManage">{{ t('common.done') }}</button>
    </div>

    <!-- 手机批量操作: 盖住底部标签栏, 常用 4 项, 其余在「更多」 -->
    <nav v-if="manageMode && phone" class="phone-actionbar" :aria-label="t('library.manage')">
      <button v-if="!paperMode" :disabled="!selectedIds.size" @click="openBooklistPicker([...selectedIds])">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-3.5L5 21V4a1 1 0 0 1 1-1z"/></svg>
        {{ t('series.pickerShort') }}
      </button>
      <button :disabled="!selectedIds.size" @click="batchPin(!allSelectedPinned)">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14M12 20V9m-5 5 5-5 5 5"/></svg>
        {{ allSelectedPinned ? t('library.unpin') : t('library.pin') }}
      </button>
      <button class="danger" :disabled="!selectedIds.size" @click="batchDelete">
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>
        {{ t('common.delete') }}
      </button>
      <button :disabled="!selectedIds.size" @click="batchMoreSheet = true">
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><circle cx="5" cy="12" r="1.8" fill="currentColor"/><circle cx="12" cy="12" r="1.8" fill="currentColor"/><circle cx="19" cy="12" r="1.8" fill="currentColor"/></svg>
        {{ t('library.batchMore') }}
      </button>
    </nav>

    <!-- 手机: 添加面板 -->
    <AppModal v-if="addSheet" :title="t(paperMode ? 'library.importPapers' : 'library.import')" @close="addSheet = false">
      <div class="sheet-list">
        <button class="sheet-row" @click="addAction(() => fileInput?.click())">
          <span class="sheet-ico brand"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.importLocal') }}</span><span class="sheet-desc">{{ t('library.addLocalDesc') }}</span></span>
        </button>
        <button class="sheet-row import-bulk" @click="addAction(() => (bulkOpen = true))">
          <span class="sheet-ico"><ImportSourceIcon name="cloud" /></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('bulk.title') }}</span><span class="sheet-desc">{{ t('bulk.subtitle') }}</span></span>
        </button>
        <button v-if="folderSupported" class="sheet-row" @click="addAction(chooseFolder)">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('folder.choose') }}</span><span class="sheet-desc">{{ t('library.addFolderDesc') }}</span></span>
        </button>
        <button class="sheet-row" @click="addAction(() => (showUrlModal = true))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.urlImportTitle') }}</span><span class="sheet-desc">{{ t('library.addUrlDesc') }}</span></span>
        </button>
        <button v-if="paperMode" class="sheet-row" @click="addAction(() => router.push('/catalogs'))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.addArxiv') }}</span><span class="sheet-desc">{{ t('library.addArxivDesc') }}</span></span>
        </button>
        <button class="sheet-row" @click="addAction(() => uploadBooks())">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-2 5 5 0 0 1 1.2 10h-2M12 20V10m-4 4 4-4 4 4"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.uploadToCloud') }}</span><span class="sheet-desc">{{ t('library.addCloudDesc') }}</span></span>
        </button>
        <button v-if="settings.features.transfer" class="sheet-row" @click="addAction(() => router.push('/transfer'))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M17 3l3 3-3 3M20 6H5M7 21l-3-3 3-3M4 18h15"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.addTransfer') }}</span><span class="sheet-desc">{{ t('library.addTransferDesc') }}</span></span>
        </button>
        <template v-if="!paperMode">
          <div class="sheet-sep" />
          <button class="sheet-row" @click="addAction(openCreateBooklist)">
            <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-3.5L5 21V4a1 1 0 0 1 1-1z"/></svg></span>
            <span class="sheet-text"><span class="sheet-label">{{ t('library.newBooklist') }}</span></span>
          </button>
          <button class="sheet-row" @click="addAction(() => (showBooklistImport = true))">
            <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 4v11m-5-5 5 5 5-5M5 20h14"/></svg></span>
            <span class="sheet-text"><span class="sheet-label">{{ t('booklist.import') }}</span></span>
          </button>
          <button v-if="library.booklists.length" class="sheet-row" @click="addAction(openBooklistManage)">
            <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg></span>
            <span class="sheet-text"><span class="sheet-label">{{ t('library.manageBooklists') }}</span></span>
          </button>
        </template>
      </div>
    </AppModal>

    <!-- 手机: 单本书操作面板 (书卡「⋯」) -->
    <AppModal v-if="menuBook" :title="shortTitle(menuBook.title)" :description="[menuBook.format.toUpperCase(), paperMode ? paperProgressText(menuBook) : menuBook.progress ? t('library.readPercent', { pct: Math.round(menuBook.progress * 100) }) : t('library.unread'), shortAuthor(menuBook.author) || t('common.anonymous')].join(' · ')" @close="menuBookId = ''">
      <div class="sheet-list">
        <button class="sheet-row" @click="bookMenuAction(book => { infoBookId = book.id })">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.5"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('bookInfo.menu') }}</span></span>
        </button>
        <button v-if="!paperMode" class="sheet-row" @click="bookMenuAction(book => openBooklistPicker([book.id]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-3.5L5 21V4a1 1 0 0 1 1-1z"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('series.picker') }}</span></span>
        </button>
        <button class="sheet-row" @click="bookMenuAction(togglePin)">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M5 4h14M12 20V9m-5 5 5-5 5 5"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ menuBook.pinnedAt ? t('library.unpin') : t('library.pin') }}</span></span>
        </button>
        <button v-if="settings.features.transfer" class="sheet-row" @click="bookMenuAction(book => sendBookToDevices(book.id))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('transfer.sendToDevices') }}</span></span>
        </button>
        <button class="sheet-row" @click="bookMenuAction(book => uploadBooks([book.id]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-2 5 5 0 0 1 1.2 10h-2M12 20V10m-4 4 4-4 4 4"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.uploadToCloud') }}</span></span>
        </button>
        <button v-if="canConvertToEpub(menuBook.format)" class="sheet-row" :disabled="!!converting" @click="bookMenuAction(book => convertBooks([book.id]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('book.convertToEpub') }}</span></span>
        </button>
        <button class="sheet-row" @click="bookMenuAction(book => batchMoveKind([book.id]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ paperMode ? t('library.moveToBooks') : t('library.moveToPapers') }}</span></span>
        </button>
        <button class="sheet-row" @click="bookMenuAction(book => setPrivate([book.id], !book.noSync))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ menuBook.noSync ? t('library.unsetPrivate') : t('library.setPrivate') }}</span><span class="sheet-desc">{{ t('library.privateDesc') }}</span></span>
        </button>
        <button class="sheet-row danger" @click="bookMenuAction(removeBook)">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('book.removeFromLibrary') }}</span></span>
        </button>
      </div>
    </AppModal>

    <BookRemovalDialog v-if="pendingRemoval.length" :books="pendingRemoval" :paper="paperMode"
      @removed="selectedIds.delete($event)" @close="pendingRemoval = []" />
    <BookInfoDialog v-if="infoBookId" :book-id="infoBookId" @close="infoBookId = ''" />

    <!-- 手机: 批量「更多」 -->
    <AppModal v-if="batchMoreSheet" :title="t('library.selectedCount', { count: selectedIds.size })" @close="batchMoreSheet = false">
      <div class="sheet-list">
        <button class="sheet-row" @click="batchMoreAction(() => uploadBooks([...selectedIds]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-2 5 5 0 0 1 1.2 10h-2M12 20V10m-4 4 4-4 4 4"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.uploadToCloud') }}</span></span>
        </button>
        <button v-if="anyConvertible" class="sheet-row" :disabled="!!converting" @click="batchMoreAction(() => convertBooks([...selectedIds]))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h13l-3.5-3.5M20 15H7l3.5 3.5"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('book.convertToEpub') }}</span></span>
        </button>
        <button v-if="activeBooklist" class="sheet-row" @click="batchMoreAction(removeSelectedFromBooklist)">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3h12a1 1 0 0 1 1 1v17l-7-3.5L5 21V4a1 1 0 0 1 1-1zM9 10h6"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t(inSeries ? 'series.remove' : 'library.removeFromBooklist') }}</span></span>
        </button>
        <button class="sheet-row" @click="batchMoreAction(() => batchMoveKind())">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h6"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ paperMode ? t('library.moveToBooks') : t('library.moveToPapers') }}</span></span>
        </button>
        <button class="sheet-row" @click="batchMoreAction(() => batchPrivate(!allSelectedPrivate))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ allSelectedPrivate ? t('library.unsetPrivate') : t('library.setPrivate') }}</span><span class="sheet-desc">{{ t('library.privateDesc') }}</span></span>
        </button>
        <button class="sheet-row" @click="batchMoreAction(() => (showTagModal = true))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 12V4h8l10 10-8 8z"/><circle cx="7.5" cy="8.5" r="1.4" fill="currentColor" stroke="none"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.setTags') }}</span></span>
        </button>
      </div>
    </AppModal>

    <!-- 手机: 当前书单的操作 -->
    <AppModal v-if="booklistSheet && activeBooklist" :title="activeBooklist.name" @close="booklistSheet = false">
      <div class="sheet-list">
        <button class="sheet-row" @click="booklistAction(() => (showBooklistShare = true))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3m-4 4 4-4 4 4M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('booklist.share') }}</span></span>
        </button>
        <button v-if="booklistCount(activeBooklist.id)" class="sheet-row" @click="booklistAction(() => uploadBooks(library.booklistBookIds[activeBooklist!.id] ?? []))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 18H5a4 4 0 0 1-.6-8 7 7 0 0 1 13.4-2 5 5 0 0 1 1.2 10h-2M12 20V10m-4 4 4-4 4 4"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.uploadBooklist') }}</span></span>
        </button>
        <button v-if="!isSeries(activeBooklist)" class="sheet-row edit-series" :disabled="deleting" @click="booklistAction(() => seriesEditor?.edit(activeBooklist!.id))">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h5v15H4zM10 4h5v16h-5zM17 5l4 1-3 14-4-1" /></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('series.convert') }}</span><span class="sheet-desc">{{ t('series.intro') }}</span></span>
        </button>
        <button class="sheet-row" @click="booklistAction(openBooklistManage)">
          <span class="sheet-ico"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"/></svg></span>
          <span class="sheet-text"><span class="sheet-label">{{ t('library.manageBooklists') }}</span></span>
        </button>
      </div>
    </AppModal>

    <BooklistShareDialog v-if="showBooklistShare && activeBooklist" :booklist-id="activeBooklist.id" @close="showBooklistShare = false" />
    <BooklistImportDialog v-if="showBooklistImport" @close="showBooklistImport = false" @imported="openBooklist" />

    <LibraryUploadDialog v-if="showCloudUpload" :book-ids="cloudBookIds" @close="showCloudUpload = false" />
    <ImportFailuresDialog v-if="importFailures" :failures="importFailures.failures"
      @close="importFailures = null" @retry="importFailures.retry()" />
    <BulkImportDialog v-if="bulkOpen" :folder-supported="folderSupported"
      @close="bulkOpen = false"
      @scan="scan => { bulkOpen = false; showFolderPlan(scan) }"
      @folder="bulkOpen = false; chooseFolder()"
      @settings="bulkOpen = false; nextTick(() => router.push('/settings?section=sync'))"
    />
    <FolderPickDialog
      v-if="folderPick"
      action="import"
      :scanning="folderPick.scanning"
      :scan="folderPick.scan"
      :plan="folderPick.plan"
      :allow-booklists="!paperMode"
      @confirm="confirmFolderImport"
      @cancel="folderPick = null"
    />

    <!-- 新建书单 -->
    <AppModal v-if="showBooklistCreate" :title="t('library.newBooklist')" @close="showBooklistCreate = false">
      <div class="booklist-modal dialog-content">
        <p class="modal-description">{{ t('library.booklistCreateHint') }}</p>
        <input
          v-model="booklistDraft"
          class="input"
          :placeholder="t('library.booklistNamePlaceholder')"
          :aria-label="t('library.booklistNamePlaceholder')"
          maxlength="40"
          autofocus
          @keyup.enter="createBooklist"
        />
        <div class="form-actions">
          <button class="btn btn-sm" @click="showBooklistCreate = false">{{ t('common.cancel') }}</button>
          <button class="btn btn-sm btn-primary" :disabled="!booklistDraft.trim()" @click="createBooklist">
            {{ t('library.createBooklist') }}
          </button>
        </div>
      </div>
    </AppModal>

    <!-- 选择书单 -->
    <AppModal v-if="showBooklistPicker" :title="t('series.picker')" @close="showBooklistPicker = false">
      <div class="booklist-modal dialog-content">
        <p v-if="library.booklists.length" class="modal-description">{{ t('series.pickerHint') }}</p>
        <button v-if="!paperMode" class="btn new-series-selection" :disabled="adding" @click="newSeriesFromSelection">
          {{ t('series.fromSelection', { count: pickerBookIds.length }) }}
        </button>
        <div v-if="library.booklists.length" class="booklist-picker-list">
          <button
            v-for="item in orderedBooklists"
            :key="item.id"
            class="booklist-picker-row"
            :disabled="adding || !pendingBooks[item.id]?.length"
            @click="addPickerBooks(item.id)"
          >
            <span class="booklist-picker-icon">
              <svg viewBox="0 0 24 24" width="16" height="16"><path fill="currentColor" d="M5 4a2 2 0 0 1 2-2h9a3 3 0 0 1 3 3v15a1 1 0 0 1-1.45.9L12 18.12 6.45 20.9A1 1 0 0 1 5 20V4zm2 0v14.38l4.55-2.28a1 1 0 0 1 .9 0L17 18.38V5a1 1 0 0 0-1-1H7z"/></svg>
            </span>
            <span class="booklist-picker-name">{{ item.name }}</span>
            <span class="booklist-picker-count">{{ isSeries(item) ? t('series.title') + ' · ' : '' }}{{ t('library.booklistBooks', { count: booklistCount(item.id) }) }}</span>
            <span class="booklist-picker-add">{{ t(pendingBooks[item.id]?.length ? 'common.add' : 'series.already') }}</span>
          </button>
        </div>
        <!-- 还没有书单: 不说「或者」, 也不画分隔线 -->
        <div class="booklist-create-inline" :class="{ first: !library.booklists.length }">
          <div class="inline-label">{{ t(library.booklists.length ? 'library.createNewBooklist' : 'library.booklistName') }}</div>
          <div class="inline-fields">
            <input
              v-model="pickerDraft"
              class="input"
              :placeholder="t('library.booklistNamePlaceholder')"
              :aria-label="t('library.booklistNamePlaceholder')"
              maxlength="40"
              @keyup.enter="createBooklistAndAdd"
            />
            <button
              class="btn btn-sm btn-primary"
              :disabled="!pickerDraft.trim()"
              @click="createBooklistAndAdd"
            >{{ t('library.createAndAdd') }}</button>
          </div>
        </div>
        <div class="form-actions">
          <button class="btn btn-sm" @click="showBooklistPicker = false">{{ t('common.cancel') }}</button>
        </div>
      </div>
    </AppModal>

    <!-- 管理书单 -->
    <AppModal v-if="showBooklistManage" :title="t('library.manageBooklists')" @close="showBooklistManage = false">
      <div class="booklist-modal dialog-content">
        <p class="modal-description">{{ t('library.manageBooklistsHint') }}</p>
        <div class="booklist-manage-list" data-order-list>
          <div v-for="(item, index) in orderedBooklists" :key="item.id" class="booklist-manage-row">
            <input
              v-model="booklistRenames[item.id]"
              class="input"
              :aria-label="item.name"
              maxlength="40"
              @keyup.enter="renameBooklist(item.id)"
            />
            <span class="booklist-manage-count">
              {{ t('library.booklistBooks', { count: booklistCount(item.id) }) }}
            </span>
            <button
              class="btn btn-sm"
              :disabled="!booklistRenames[item.id]?.trim() || booklistRenames[item.id].trim() === item.name"
              @click="renameBooklist(item.id)"
            >{{ t('common.save') }}</button>
            <button class="btn btn-sm btn-danger" :disabled="deleting" @click="deleteBooklist(item.id)">
              {{ t('common.delete') }}
            </button>
            <BooklistMove :lists="orderedBooklists" :index="index" />
          </div>
          <p v-if="!library.booklists.length" class="tag-manage-empty">
            {{ t('library.noBooklists') }}
          </p>
        </div>
        <button class="btn manage-create" @click="showBooklistManage = false; openCreateBooklist()">
          <span aria-hidden="true">＋</span>{{ t('library.newBooklist') }}
        </button>
      </div>
    </AppModal>

    <!-- 批量标签弹窗 -->
    <AppModal v-if="showTagModal" :title="t('library.tagModalTitle', { count: selectedIds.size })" @close="showTagModal = false">
      <div class="dialog-content">
        <!-- 有已有标签时不自动弹键盘, 免得盖住下面的标签 -->
        <input v-model="tagDraft" class="input full" :placeholder="t('library.tagPlaceholder')" :aria-label="t('library.setTags')" :autofocus="!allTags.length" @keyup.enter="batchTag" />
        <div v-if="allTags.length" class="tag-picks" role="group" :aria-label="t('library.existingTags')">
          <span class="tag-picks-label">{{ t('library.existingTags') }}</span>
          <button
            v-for="tag in allTags"
            :key="tag"
            type="button"
            class="tag-chip"
            :class="{ active: draftHasTag(tagDraft, tag) }"
            :aria-pressed="draftHasTag(tagDraft, tag)"
            @click="tagDraft = toggleTagInDraft(tagDraft, tag)"
          >{{ tag }}</button>
        </div>
        <div class="form-actions">
          <button class="btn btn-sm" @click="batchClearTags">{{ t('library.clearTags') }}</button>
          <button class="btn btn-sm" @click="showTagModal = false">{{ t('common.cancel') }}</button>
          <button class="btn btn-sm btn-primary" :disabled="!tagDraft.trim()" @click="batchTag">{{ t('common.add') }}</button>
        </div>
      </div>
    </AppModal>

    <!-- URL 导入弹窗 -->
    <AppModal v-if="showUrlModal" :title="t('library.urlImportTitle')" :close-disabled="!!urlImporting" @close="showUrlModal = false">
      <div class="dialog-content">
        <input
          v-model="urlDraft"
          class="input full"
          type="url"
          inputmode="url"
          :placeholder="t('library.urlPlaceholder')"
          :aria-label="t('library.urlPlaceholder')"
          :disabled="!!urlImporting"
          autofocus
          @keyup.enter="doUrlImport"
        />
        <p class="url-hint">{{ t('library.urlHint') }}</p>
        <div v-if="urlImporting" class="url-progress" role="status">{{ urlImporting }}</div>
        <div class="form-actions">
          <button class="btn btn-sm" :disabled="!!urlImporting" @click="showUrlModal = false">{{ t('common.cancel') }}</button>
          <button class="btn btn-sm btn-primary" :disabled="!urlDraft.trim() || !!urlImporting" @click="doUrlImport">
            {{ urlImporting ? t('common.loading') : t('library.urlDownloadImport') }}
          </button>
        </div>
      </div>
    </AppModal>

    <!-- 分类管理弹窗 -->
    <AppModal v-if="showTagManage" :title="t('library.manageTags')" @close="showTagManage = false">
      <div class="dialog-content">
        <div class="tag-manage-list">
          <div v-for="tag in allTags" :key="tag" class="tag-manage-row">
            <input v-model="tagRenames[tag]" class="input" :aria-label="tag" @keyup.enter="renameTag(tag)" />
            <span class="tag-book-count">{{ t('library.tagBooks', { count: tagCount(tag) }) }}</span>
            <button
              class="btn btn-sm"
              :disabled="!tagRenames[tag]?.trim() || tagRenames[tag].trim() === tag"
              @click="renameTag(tag)"
            >{{ t('common.save') }}</button>
            <button class="btn btn-sm btn-danger" @click="deleteTag(tag)">{{ t('common.delete') }}</button>
          </div>
          <p v-if="!allTags.length" class="tag-manage-empty">{{ t('library.noTags') }}</p>
        </div>
      </div>
    </AppModal>

    <div v-if="dragging" class="drop-hint" aria-hidden="true">
      <div class="drop-hint-inner">
        <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4m0 0-4 4m4-4 4 4M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>
        <span>{{ t(paperMode ? 'library.dropHintPapers' : 'library.dropHint') }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.add-books-hint { margin: -4px 0 16px; color: var(--text-3); font-size: var(--fs-caption); line-height: 1.6; }
.library {
  min-height: 100%;
  padding: 0 var(--page-x) calc(var(--page-bottom) + var(--lr-safe-bottom));
  position: relative;
}
/* 顶栏吸顶: 长书架滚动时搜索 / 导入随手可及 */
.toolbar {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin: 0 calc(-1 * var(--page-x)) 18px;
  padding: var(--page-top) var(--page-x) 12px;
  background: color-mix(in srgb, var(--bg) 88%, transparent);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  border-bottom: 1px solid transparent;
}
.heading {
  display: flex;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}
.library-tabs {
  display: flex;
  align-items: center;
  gap: 16px;
}
.library-tabs a {
  display: inline-flex;
  min-height: 44px;
  min-width: 44px;
  align-items: center;
  color: var(--text-3);
  text-decoration: none;
}
.library-tabs a.router-link-active { color: var(--text); }
.toolbar h1 {
  font-size: var(--page-title);
  font-weight: 650;
  letter-spacing: -0.01em;
  white-space: nowrap;
}
.count {
  color: var(--text-3);
  font-size: 13px;
  white-space: nowrap;
}
.today-link {
  align-self: center;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 10px;
  border-radius: var(--radius-pill);
  background: var(--brand-soft);
  color: var(--brand);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex-shrink: 0;
  transition: background var(--dur-fast) var(--ease);
}
.today-link.done {
  background: var(--success-soft);
  color: var(--success);
}
.today-ring {
  transform: rotate(-90deg);
}
.today-ring-track,
.today-ring-fill {
  fill: none;
  stroke-width: 2.5;
}
.today-ring-track {
  stroke: currentColor;
  opacity: 0.25;
}
.today-ring-fill {
  stroke: currentColor;
  stroke-linecap: round;
}
.today-link:hover {
  background: var(--brand-light);
  text-decoration: none;
}
.today-link.done:hover {
  background: color-mix(in srgb, var(--success) 18%, transparent);
}
.today-link:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.spacer {
  flex: 1;
}
.row-break {
  display: none;
}
.search-field {
  position: relative;
  display: flex;
  align-items: center;
  width: 260px;
  max-width: 100%;
}
.search-icon {
  position: absolute;
  left: 10px;
  color: var(--text-3);
  pointer-events: none;
}
.search {
  width: 100%;
  padding-left: 32px;
  padding-right: 30px;
}
.search-clear {
  position: absolute;
  right: 4px;
  width: 28px;
  height: 28px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-3);
  display: grid;
  place-items: center;
}
.search-clear:hover {
  background: var(--surface-2);
  color: var(--text);
}
.sort {
  width: auto;
  min-height: var(--control-h);
  gap: 6px;
  padding: 0 10px 0 12px;
}
.sort :deep(svg) {
  width: 14px;
  height: 14px;
}
.import-bar {
  padding: 12px 16px;
  margin-bottom: 16px;
}
.import-text {
  font-size: 13px;
  color: var(--text-2);
  margin-bottom: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.import-track {
  height: 4px;
  border-radius: 2px;
  background: var(--surface-3);
  overflow: hidden;
}
.import-fill {
  height: 100%;
  background: var(--brand);
  transition: width 0.2s;
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: 22px 16px;
}
.skeleton-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.skeleton-cover {
  aspect-ratio: 3 / 4.2;
}
.skeleton-line {
  height: 12px;
  border-radius: 4px;
}
.skeleton-line.short {
  width: 60%;
  height: 10px;
}
.booklist-section {
  margin: -2px 0 16px;
  padding: 12px 14px 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background:
    linear-gradient(110deg, color-mix(in srgb, var(--brand-light) 55%, transparent), transparent 52%),
    var(--card);
}
.booklist-heading {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
  color: var(--text-3);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.booklist-text-action {
  border: 0;
  padding: 4px 6px;
  margin: -4px -6px;
  border-radius: var(--radius-sm);
  background: none;
  color: var(--text-3);
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 12px;
  font-weight: 500;
  letter-spacing: 0;
  text-transform: none;
}
.booklist-heading > span + .booklist-text-action {
  margin-left: auto;
}
.booklist-text-action:hover {
  color: var(--brand);
  background: var(--brand-soft);
}
.booklist-row {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding-bottom: 1px;
  scrollbar-width: none;
}
.booklist-row::-webkit-scrollbar {
  display: none;
}
.booklist-chip {
  flex: 0 0 auto;
  min-width: 112px;
  height: 38px;
  padding: 0 11px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: color-mix(in srgb, var(--card) 88%, transparent);
  color: var(--text-2);
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  font-weight: 500;
  transition:
    border-color var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}
.booklist-chip:hover {
  border-color: color-mix(in srgb, var(--brand) 46%, var(--border));
  color: var(--text);
}
.booklist-chip:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.booklist-chip.active {
  border-color: color-mix(in srgb, var(--brand) 58%, var(--border));
  background: var(--brand-light);
  color: var(--brand);
}
.booklist-count {
  min-width: 20px;
  margin-left: auto;
  padding: 1px 6px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--text-3) 14%, transparent);
  color: currentColor;
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  text-align: center;
}
.booklist-empty {
  padding-top: 52px;
}
.tag-row {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.tag-picks {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--space-2);
  margin-top: var(--space-3);
  max-height: 160px;
  overflow-y: auto;
}
.tag-picks-label {
  width: 100%;
  color: var(--text-3);
  font-size: var(--fs-caption);
}

.tag-chip {
  height: 28px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: 14px;
  background: var(--card);
  color: var(--text-2);
  font-size: 12px;
  font-weight: 500;
  transition:
    border-color var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease),
    color var(--dur-fast) var(--ease);
}
.tag-chip:hover {
  border-color: var(--border-strong);
  color: var(--text);
}
.tag-chip:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.tag-chip.active {
  background: var(--brand-light);
  border-color: var(--brand);
  color: var(--brand);
}
.tag-manage {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border-style: dashed;
  color: var(--text-3);
}
.tag-manage:hover {
  color: var(--brand);
  border-color: var(--brand);
}
.tag-manage-list {
  max-height: 320px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 12px;
}
.tag-manage-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tag-manage-row .input {
  flex: 1;
  min-width: 0;
  height: var(--control-h-sm);
}
.tag-book-count {
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
}
.dialog-content { padding: 20px; }
.dialog-content .btn { min-height: 44px; }
.booklist-modal {
  width: min(560px, 100%);
}
.booklist-modal > .input,
.input.full {
  width: 100%;
}
.modal-description {
  margin: -7px 0 14px;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1.6;
}
.form-actions {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}
.modal-title-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 7px;
}
.modal-title-row h3 {
  margin: 0;
}
.booklist-picker-list,
.booklist-manage-list {
  max-height: 300px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.new-series-selection { width: 100%; margin-bottom: 12px; color: var(--brand); min-height: 44px; }
.booklist-picker-row:disabled { opacity: .6; cursor: default; }
.booklist-picker-row {
  width: 100%;
  min-height: 44px;
  padding: 6px 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--card);
  color: var(--text-2);
  display: flex;
  align-items: center;
  gap: 9px;
  text-align: left;
  transition:
    border-color var(--dur-fast) var(--ease),
    background var(--dur-fast) var(--ease);
}
.booklist-picker-row:hover {
  border-color: var(--brand);
  background: var(--brand-light);
}
.booklist-picker-row:focus-visible {
  outline: none;
  box-shadow: var(--ring);
}
.booklist-picker-icon {
  width: 28px;
  height: 28px;
  border-radius: 7px;
  background: var(--brand-light);
  color: var(--brand);
  display: grid;
  place-items: center;
}
.booklist-picker-name {
  min-width: 0;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 550;
  color: var(--text);
}
.booklist-picker-count,
.booklist-manage-count {
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
}
.booklist-picker-add {
  color: var(--brand);
  font-size: 12px;
  font-weight: 550;
}
.booklist-create-inline {
  margin-top: 14px;
  padding-top: 13px;
  border-top: 1px solid var(--border);
}
.booklist-create-inline.first {
  margin-top: var(--space-2);
  padding-top: 0;
  border-top: 0;
}
.inline-label {
  margin-bottom: 7px;
  color: var(--text-3);
  font-size: 12px;
}
.inline-fields {
  display: flex;
  gap: 8px;
}
.inline-fields .input {
  min-width: 0;
  flex: 1;
}
.booklist-manage-row {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) auto auto auto;
  align-items: center;
  gap: 8px;
}
.booklist-manage-row .input {
  min-width: 0;
  height: var(--control-h-sm);
}
.import-group {
  position: relative;
  display: flex;
}
.import-main {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.import-caret {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: 1px solid rgba(255, 255, 255, 0.35);
  padding: 0 8px;
  min-width: var(--control-h);
}
.import-menu {
  width: max-content;
  max-width: calc(100vw - 40px);
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  min-width: 200px;
  padding: 6px;
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow-lg);
  animation: menu-in var(--dur) var(--ease);
}
@keyframes menu-in {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.import-menu button {
  height: 36px;
  border: none;
  background: none;
  border-radius: 6px;
  text-align: left;
  padding: 0 10px;
  font-size: 13px;
  color: var(--text-2);
  display: flex;
  align-items: center;
  gap: 8px;
}
.import-menu button svg {
  color: var(--text-3);
}
.import-menu button:hover,
.import-menu button:focus-visible {
  background: var(--surface-2);
  color: var(--text);
  outline: none;
}
.url-hint {
  font-size: 12px;
  color: var(--text-3);
  margin-top: 8px;
  line-height: 1.7;
}
.url-progress {
  font-size: 13px;
  color: var(--brand);
  margin-top: 8px;
}
.tag-manage-empty {
  color: var(--text-3);
  font-size: 13px;
  text-align: center;
  padding: 16px 0;
}
.batch-bar {
  position: sticky;
  bottom: calc(16px + var(--lr-safe-bottom));
  margin-top: 20px;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 14px;
  box-shadow: var(--shadow-lg);
  z-index: 10;
  animation: menu-in var(--dur) var(--ease);
}
.batch-count {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
  min-width: 70px;
  font-variant-numeric: tabular-nums;
}
.hint {
  font-size: 13px;
  text-align: center;
  line-height: 1.8;
  max-width: 520px;
}
.drop-hint {
  position: absolute;
  inset: 12px;
  z-index: 40;
  border: 2px dashed var(--brand);
  border-radius: var(--radius-lg);
  background: color-mix(in srgb, var(--brand) 6%, var(--bg));
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--brand);
  pointer-events: none;
}
.drop-hint-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  font-size: 17px;
  font-weight: 600;
  padding: 24px 32px;
  border-radius: var(--radius-lg);
  background: var(--card);
  box-shadow: var(--shadow-lg);
}

@media (max-width: 720px) {
  /* 手机两行: 标题 + 今日 + ＋ / 搜索。负 top 吸顶: 标题行滚走, 只留搜索条 */
  .toolbar {
    top: -56px;
    margin-bottom: 8px;
    padding-top: 12px;
    padding-bottom: 10px;
    gap: 8px 6px;
  }
  .heading {
    flex: 1;
    min-width: 0;
    order: 1;
    height: 44px;
    align-items: center;
    gap: 8px;
  }
  .toolbar h1 {
    font-size: 26px;
    font-weight: 700;
    letter-spacing: 0.02em;
  }
  .count {
    align-self: flex-end;
    padding-bottom: 7px;
    font-size: 14px;
    overflow: hidden;
    text-overflow: ellipsis;
    min-width: 0;
  }
  /* 今日阅读: 不再是彩色胶囊, 只留进度环 + 分钟数 */
  .today-link,
  .today-link.done {
    margin-left: auto;
    height: 36px;
    padding: 0 8px;
    gap: 6px;
    background: none;
    color: var(--text-2);
    font-size: 13px;
    font-weight: 500;
  }
  .today-link:hover,
  .today-link.done:hover {
    background: none;
  }
  .today-link:active {
    background: var(--surface-3);
  }
  .today-link svg {
    width: 18px;
    height: 18px;
  }
  .today-ring-track {
    stroke: var(--surface-3);
    opacity: 1;
  }
  .today-ring-fill {
    stroke: var(--brand);
  }
  .today-link.done .today-ring-fill {
    stroke: var(--success);
  }
  .add-fab {
    order: 2;
    flex-shrink: 0;
    width: 36px;
    height: 36px;
    margin-left: 2px;
    border: none;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--brand);
    color: var(--on-brand);
    box-shadow: 0 2px 8px -2px color-mix(in srgb, var(--brand) 60%, transparent);
    position: relative;
  }
  /* 热区补到 44px */
  .add-fab::before {
    content: '';
    position: absolute;
    inset: -4px;
  }
  .add-fab:active {
    background: var(--brand-active);
  }
  .add-fab:disabled {
    opacity: 0.6;
  }
  .spacer {
    display: none;
  }
  .row-break {
    display: block;
    order: 3;
    flex-basis: 100%;
    height: 0;
  }
  .search-field {
    flex: 1;
    width: auto;
    min-width: 0;
    order: 4;
  }
  .search-field .search {
    height: 40px;
    border-color: transparent;
    border-radius: var(--radius-lg);
    background: var(--card);
    box-shadow: var(--shadow-sm);
    font-size: 15px;
  }
  :root[data-theme='dark'] .search-field .search {
    background: var(--surface-2);
    box-shadow: none;
  }
  .search-field .search:focus {
    border-color: var(--brand);
    box-shadow: var(--ring);
  }

  /* 继续阅读 */
  .resume-shelf {
    margin: 4px 0 18px;
  }
  .resume-shelf-heading {
    display: flex;
    align-items: baseline;
    gap: var(--space-2);
    margin-bottom: var(--space-3);
  }
  .resume-shelf-heading h2 {
    margin: 0;
    font-size: var(--fs-xl);
    font-weight: 700;
  }
  .resume-shelf-heading span {
    color: var(--text-3);
    font-size: var(--fs-sm);
  }
  .resume-shelf-track {
    display: flex;
    align-items: flex-start;
    gap: var(--space-3);
    margin-inline: calc(-1 * var(--page-x));
    padding-inline: var(--page-x);
    overflow-x: auto;
    scrollbar-width: none;
    scroll-snap-type: x proximity;
  }
  .resume-shelf-track::-webkit-scrollbar {
    display: none;
  }
  .resume-shelf-card {
    flex: 0 0 clamp(4rem, 18vw, 6rem);
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: 0;
    border: 0;
    background: none;
    color: var(--text);
    text-align: left;
    scroll-snap-align: start;
  }
  .resume-shelf-card--first,
  .resume-shelf-card--active {
    flex-basis: clamp(7rem, 34vw, 12rem);
  }
  .resume-shelf-card:active .resume-shelf-cover {
    transform: scale(.98);
  }
  .resume-shelf-cover {
    display: block;
    flex: none;
    width: 100%;
    aspect-ratio: 2 / 3;
    overflow: hidden;
    border-radius: var(--radius);
    box-shadow: var(--cover-shadow);
    transition: transform var(--dur-fast) var(--ease);
  }
  .resume-shelf-cover :deep(.book-cover) {
    width: 100%;
    height: 100%;
  }
  .resume-shelf-info {
    width: 100%;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
  }
  .resume-shelf-title {
    font-size: var(--fs-lg);
    font-weight: 700;
    line-height: 1.35;
  }
  .resume-shelf-meta {
    color: var(--text-3);
    font-size: var(--fs-sm);
  }
  .resume-shelf-progress {
    display: block;
    height: var(--space-1);
    overflow: hidden;
    border-radius: var(--radius-pill);
    background: var(--surface-3);
  }
  .resume-shelf-progress span {
    display: block;
    height: 100%;
    border-radius: inherit;
    background: var(--brand);
  }
  .resume {
    display: flex;
    gap: 14px;
    margin: 4px 0 18px;
    padding: 14px;
    border: none;
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-sm);
    cursor: pointer;
  }
  .resume:active {
    background: var(--surface-2);
  }
  .resume:focus-visible {
    outline: none;
    box-shadow: var(--ring);
  }
  .resume-cover {
    position: relative;
    flex-shrink: 0;
    width: 64px;
    aspect-ratio: 2 / 3;
    border-radius: 3px 5px 5px 3px;
    overflow: hidden;
    background: var(--cover-paper-0);
    color: var(--cover-ink-0);
    box-shadow: var(--cover-shadow);
  }
  .resume-cover::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px var(--cover-edge);
    background: linear-gradient(90deg, rgba(0, 0, 0, 0.12) 0, rgba(255, 255, 255, 0.14) 2.5%, transparent 6%);
  }
  .resume-cover img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .resume-cover-title {
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
    padding: 10px 8px;
    font-family: 'Noto Serif SC', 'Source Han Serif SC', 'Songti SC', 'STSong', serif;
    font-size: 11px;
    font-weight: 600;
    line-height: 1.4;
  }
  .resume-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .resume-eyebrow {
    font-size: 12px;
    color: var(--text-3);
  }
  .resume-title {
    margin-top: 4px;
    font-size: 16px;
    font-weight: 700;
    line-height: 1.35;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .resume-author {
    margin-top: 2px;
    font-size: 13px;
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .resume-foot {
    margin-top: auto;
    padding-top: 10px;
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .resume-track {
    flex: 1;
    height: 4px;
    border-radius: 2px;
    background: var(--surface-3);
    overflow: hidden;
  }
  .resume-fill {
    display: block;
    height: 100%;
    border-radius: 2px;
    background: var(--brand);
  }
  .resume-pct {
    font-size: 12px;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .resume-go {
    flex-shrink: 0;
    height: 32px;
    padding: 0 14px;
    border-radius: var(--radius-pill);
    display: inline-flex;
    align-items: center;
    background: var(--brand);
    color: var(--on-brand);
    font-size: 13px;
    font-weight: 600;
  }

  /* 列表标题: 范围 · 数量 / 排序 / 选择 */
  .list-head {
    display: flex;
    align-items: center;
    gap: 2px;
    margin: 0 -8px 6px 0;
  }
  .list-scope {
    flex: 1;
    min-width: 0;
    font-size: 13px;
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-variant-numeric: tabular-nums;
  }
  .list-head .list-sort {
    flex: none;
    width: auto;
    height: 44px;
    min-height: 44px;
    padding: 0 6px 0 8px;
    gap: 2px;
    border: none;
    background: none;
    box-shadow: none;
    color: var(--text-2);
    font-size: 13px;
  }
  .list-head .list-sort:active {
    background: var(--surface-3);
  }
  .list-head .list-sort svg {
    width: 16px;
    height: 16px;
  }
  .list-icon-btn,
  .list-text-btn {
    flex-shrink: 0;
    height: 40px;
    border: none;
    border-radius: var(--radius);
    background: none;
  }
  .list-icon-btn {
    width: 40px;
    display: grid;
    place-items: center;
    color: var(--text-2);
  }
  .list-text-btn {
    padding: 0 8px;
    color: var(--brand);
    font-size: 15px;
  }
  .list-icon-btn:active,
  .list-text-btn:active {
    background: var(--brand-soft);
  }

  /* 选择模式: 顶部选择栏 + 底部操作栏 (盖住标签栏) */
  .phone-selectbar {
    position: sticky;
    top: 0;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0 calc(-1 * var(--page-x)) 12px;
    padding: 8px calc(var(--page-x) - 8px);
    background: color-mix(in srgb, var(--bg) 88%, transparent);
    -webkit-backdrop-filter: blur(12px);
    backdrop-filter: blur(12px);
    border-bottom: 1px solid var(--border);
  }
  .phone-selectbar-label {
    flex: 1;
    text-align: center;
    font-size: 16px;
    font-weight: 600;
    font-variant-numeric: tabular-nums;
  }
  .phone-actionbar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 30;
    display: flex;
    height: calc(61px + var(--lr-safe-bottom));
    padding: 0 var(--lr-safe-right) var(--lr-safe-bottom) var(--lr-safe-left);
    background: var(--card);
    border-top: 1px solid var(--border);
    animation: actionbar-in var(--dur) var(--ease);
  }
  .phone-actionbar button {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 3px;
    border: none;
    background: none;
    color: var(--text);
    font-size: 11px;
  }
  .phone-actionbar button.danger {
    color: var(--danger);
  }
  .phone-actionbar button:disabled {
    opacity: 0.35;
  }
  .phone-actionbar button:active:not(:disabled) {
    background: var(--surface-2);
  }
  /* 论文: 状态 + 标签筛选 */
  .paper-chips {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 calc(-1 * var(--page-x)) 14px;
    padding: 0 var(--page-x);
  }
  .paper-chips::-webkit-scrollbar {
    display: none;
  }
  .paper-chip {
    flex: none;
    height: var(--control-h-sm);
    padding: 0 14px;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: none;
    border-radius: var(--radius-pill);
    background: var(--card);
    box-shadow: var(--shadow-sm);
    color: var(--text-2);
    font-size: 14px;
    white-space: nowrap;
  }
  :root[data-theme='dark'] .paper-chip {
    background: var(--surface-2);
    box-shadow: none;
  }
  .paper-chip.active,
  :root[data-theme='dark'] .paper-chip.active {
    background: var(--text);
    color: var(--bg);
  }
  .paper-chip.ghost {
    background: none;
    box-shadow: inset 0 0 0 1px var(--border);
    color: var(--text-3);
  }
  .paper-chip-n {
    font-size: 12px;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .paper-chip.active .paper-chip-n {
    color: inherit;
    opacity: 0.7;
  }

  /* 论文列表 */
  .paper-list {
    list-style: none;
    margin: 0 0 24px;
    padding: 0;
    border: none;
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-sm);
    overflow: hidden;
  }
  .paper-row {
    position: relative;
    display: flex;
    gap: 12px;
    padding: 14px 4px 14px 14px;
    cursor: pointer;
    -webkit-touch-callout: none;
    user-select: none;
  }
  .paper-row + .paper-row::before {
    content: '';
    position: absolute;
    top: 0;
    left: 70px;
    right: 0;
    height: 1px;
    background: var(--border);
  }
  .selecting .paper-row + .paper-row::before {
    left: 106px;
  }
  .paper-row:active {
    background: var(--surface-2);
  }
  .paper-row:focus-visible {
    outline: none;
    box-shadow: inset var(--ring);
  }
  .paper-check {
    flex-shrink: 0;
    align-self: center;
    width: 24px;
    height: 24px;
    border-radius: 50%;
    border: 2px solid var(--border-strong);
    display: grid;
    place-items: center;
    color: transparent;
  }
  .paper-row.selected .paper-check {
    border-color: var(--brand);
    background: var(--brand);
    color: var(--on-brand);
  }
  .paper-thumb {
    flex-shrink: 0;
    width: 44px;
    aspect-ratio: 1 / 1.3;
    border-radius: 3px;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 6px 5px;
    background: var(--cover-paper-0);
    box-shadow: 0 0 0 1px var(--cover-edge), var(--cover-shadow);
  }
  .paper-thumb img {
    width: calc(100% + 10px);
    height: calc(100% + 12px);
    margin: -6px -5px;
    object-fit: cover;
    object-position: top;
    display: block;
  }
  .paper-thumb b,
  .paper-thumb i {
    display: block;
    border-radius: 1px;
    background: var(--cover-ink-0);
  }
  .paper-thumb b {
    height: 3px;
    margin: 0 3px 2px;
  }
  .paper-thumb i {
    height: 1.5px;
    opacity: 0.35;
  }
  .paper-thumb i.short {
    width: 60%;
  }
  .paper-text {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }
  .paper-title {
    font-size: 15px;
    font-weight: 600;
    line-height: 1.38;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
    word-break: break-word;
  }
  .paper-pin {
    display: inline-block;
    vertical-align: -1px;
    margin-right: 2px;
    color: var(--brand);
  }
  .paper-author {
    margin-top: 3px;
    font-size: 12px;
    color: var(--text-3);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .paper-meta {
    margin-top: 7px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: 12px;
    color: var(--text-3);
    font-variant-numeric: tabular-nums;
  }
  .paper-track {
    width: 44px;
    height: 3px;
    border-radius: 2px;
    background: var(--surface-3);
    overflow: hidden;
  }
  .paper-track span {
    display: block;
    height: 100%;
    background: var(--brand);
  }
  .paper-done {
    color: var(--success);
  }
  .paper-badge {
    max-width: 9em;
    padding: 0 6px;
    border-radius: 5px;
    background: var(--surface-2);
    line-height: 18px;
    font-size: 11px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .paper-more {
    flex-shrink: 0;
    align-self: flex-start;
    width: 40px;
    height: 36px;
    margin-top: -6px;
    display: grid;
    place-items: center;
    border: none;
    border-radius: var(--radius);
    background: none;
    color: var(--text-3);
  }
  .paper-more:active {
    background: var(--surface-3);
  }
  .grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 22px 14px;
  }
  /* 书单在手机上去掉卡片外框, 只留一行可横滑的书单标签 */
  .booklist-section {
    margin: 0 0 14px;
    padding: 0;
    border: 0;
    background: none;
  }
  .booklist-heading {
    margin-bottom: 8px;
  }
  .booklist-row {
    margin-inline: calc(-1 * var(--page-x));
    padding-inline: var(--page-x);
  }
  .booklist-chip {
    min-width: 0;
    height: var(--control-h-sm);
    border-radius: var(--radius-pill);
    padding: 0 12px;
  }
  .booklist-add-chip {
    flex-shrink: 0;
    width: var(--control-h-sm);
    height: var(--control-h-sm);
    display: grid;
    place-items: center;
    border: 1px dashed var(--border-strong);
    border-radius: var(--radius-pill);
    background: none;
    color: var(--text-3);
  }
  .booklist-manage-row {
    grid-template-columns: minmax(0, 1fr) auto auto;
  }
  .booklist-manage-count {
    grid-column: 1;
    grid-row: 2;
  }
  .batch-bar {
    bottom: calc(8px + var(--lr-safe-bottom));
    padding: 8px 10px;
  }
  .drop-hint {
    inset: 8px;
  }
}
/* 横屏手机 / 小平板竖屏 (仍走手机布局): 书格按宽度自适应 */
@media (min-width: 540px) and (max-width: 720px) {
  .grid {
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  }
}
@keyframes actionbar-in {
  from {
    transform: translateY(100%);
  }
  to {
    transform: none;
  }
}

/* 手机底部面板 (AppModal 内容) */
.sheet-list {
  padding: 6px 0 10px;
}
.sheet-row {
  width: 100%;
  min-height: 56px;
  display: flex;
  align-items: center;
  gap: 14px;
  padding: 9px 20px;
  border: none;
  background: none;
  color: var(--text);
  text-align: left;
}
.sheet-row:active:not(:disabled),
.sheet-row:focus-visible {
  background: var(--surface-2);
  outline: none;
}
.sheet-row:disabled {
  opacity: 0.45;
}
.sheet-ico {
  flex-shrink: 0;
  width: 38px;
  height: 38px;
  border-radius: var(--radius-icon);
  display: grid;
  place-items: center;
  background: var(--surface-2);
  color: var(--text-2);
}
.sheet-ico.brand {
  background: var(--brand-soft);
  color: var(--brand);
}
.sheet-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.sheet-label {
  font-size: var(--fs-md);
}
.sheet-desc {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-3);
}
.sheet-row.danger .sheet-label,
.sheet-row.danger .sheet-ico {
  color: var(--danger);
}
.sheet-sep {
  height: 8px;
  margin: 6px 0;
  background: var(--bg);
}


@media (max-width: 720px) {
  .toolbar { margin-bottom: 10px; background: var(--bg); backdrop-filter: none; }
  .search-field .search { height: 46px; border-radius: var(--radius-pill); background: var(--surface-2); box-shadow: none; font-size: 14px; }
  .add-fab { width: 44px; height: 44px; margin: 0; background: transparent; color: var(--text-2); box-shadow: none; }
  .add-fab::before { display: none; }
  .resume { padding: 18px; gap: 18px; margin: 0 0 18px; box-shadow: none; border-radius: var(--radius-lg); align-items: stretch; }
  .resume-cover { width: 84px; height: 122px; aspect-ratio: auto; box-shadow: none; }
  .resume-cover::after { display: none; }
  .resume-info { padding-block: 2px; }
  .resume-eyebrow { font-size: 12px; }
  .resume-title { font-size: 19px; margin: 4px 0 2px; }
  .resume-go { height: 36px; padding: 0 18px; order: 3; }
  .resume-foot { padding-top: 12px; gap: 10px; }
  .list-head { margin-bottom: 10px; }
  .list-scope { font-size: 17px; font-weight: 600; color: var(--text); }
  .grid { column-gap: 18px; row-gap: 24px; }
}
@media (max-width: 380px) {
  .resume { gap: 14px; padding: 16px; }
  .resume-cover { width: 76px; height: 110px; }
  .resume-title { font-size: 18px; }
  .grid { column-gap: 16px; }
}



.shelf-filters { display: flex; gap: 4px; margin: 0 0 16px; padding: 4px; border-radius: var(--radius-pill); background: var(--surface-2); overflow-x: auto; scrollbar-width: none; }
.shelf-filters button { flex: 1; min-width: max-content; min-height: 40px; border: 0; border-radius: var(--radius-pill); background: transparent; color: var(--text-2); padding: 6px 12px; }
.shelf-filters button.active { color: var(--brand); background: var(--seg-active); font-weight: 600; box-shadow: var(--shadow-sm); }
@media (min-width: 721px) { .shelf-filters { max-width: 480px; } }
@media (max-width: 720px) {

  /* 吸顶时标题区整块滚出: top 必须等于 -(padding-top + .heading 高度); 行高写死, 免得系统字体更高时内容溢出、吸顶后露出一截 */
  .toolbar { --head-h: 56px; padding-top: 16px; top: calc(-16px - var(--head-h)); }
  .heading { display: grid; grid-template-columns: minmax(0,1fr) auto; height: var(--head-h); align-content: center; gap: 0 8px; overflow: hidden; }
  .heading h1, .heading h1 a { line-height: 34px; min-height: 0; }
  .heading h1 { grid-area: 1/1; font-size: clamp(21px, 6.5vw, 26px); }
  .count { grid-area: 2/1; padding: 0; align-self: start; font-size: 12px; line-height: 18px; }
  .today-link, .today-link.done { grid-area: 1/2/3/3; margin: 0; font-size: 12px; align-self: center; }
  .list-text-btn, .list-sort { min-height: 44px; }
}
@media (max-width: 390px) {
  .library-tabs { gap: 12px; }
  .today-link, .today-link.done { padding-inline: 2px; gap: 4px; }
}
@media (max-width: 350px) {
  .today-link svg { display: none; }
  .heading h1 { font-size: 20px; }
}


/* Hallmark · approved v3 booklist flow · pre-emit critique: P4 H5 E4 S5 R5 V4 */
.booklist-overview { margin-top: var(--space-1); }
.booklist-overview-head { display: flex; align-items: center; justify-content: space-between; gap: var(--space-3); min-height: 44px; margin: 0; }
.booklist-overview-head h2 { margin: 0; font-size: 20px; font-weight: 650; }
.booklist-tiles { display: grid; gap: var(--space-3); }
.booklist-tile { display: flex; align-items: center; gap: var(--space-4); width: 100%; min-height: 74px; padding: var(--space-4); border: 1px solid transparent; border-radius: var(--radius-lg); background: var(--card); color: var(--text); text-align: left; cursor: pointer; }
.booklist-tile-icon { display: grid; place-items: center; flex: none; width: 44px; height: 44px; border-radius: var(--radius); background: var(--surface-2); color: var(--text-2); }
.booklist-tile-copy { display: grid; gap: var(--space-1); flex: 1; min-width: 0; }
.booklist-tile-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 16px; font-weight: 600; }
.booklist-tile-copy small { font-size: 13px; color: var(--text-3); }
.booklist-tile-chevron { flex: none; color: var(--text-3); }
.booklist-tile:active { background: var(--surface-2); }
.booklist-tile:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.booklist-create { border-radius: var(--radius-pill); width: 100%; min-height: 48px; margin-top: var(--space-4); gap: var(--space-2); white-space: nowrap; }
.booklist-overview-empty { margin: var(--space-6) 0; color: var(--text-3); font-size: 14px; line-height: 1.7; }
.list-back { flex: none; white-space: nowrap; }
@media (hover: hover) { .booklist-tile:hover { border-color: var(--brand); } }

.resume.cover-only { width: fit-content; padding: var(--space-2); }
/* 书单里: 第一行 返回 + 书单名 + 操作, 第二行 排序 + 选择 */
@media (max-width: 720px) {
  .list-head.in-list { flex-wrap: wrap; }
  .list-head.in-list .list-back { order: 1; margin-left: calc(-1 * var(--space-2)); }
  .list-head.in-list .list-scope { order: 2; flex: 1 1 0; font-size: var(--fs-title); }
  .list-head.in-list .list-icon-btn { order: 3; width: 44px; height: 44px; }
  .list-head.in-list::after { content: ''; order: 4; flex-basis: 100%; }
  .list-head.in-list .list-sort { order: 5; margin: 0 auto 0 calc(-1 * var(--space-2)); }
  .list-head.in-list > .list-text-btn:last-of-type { order: 6; }
}
.manage-create { width: 100%; min-height: 48px; margin-top: var(--space-4); color: var(--brand); justify-content: center; }
.modal-description { margin-top: 0; font-size: var(--fs-small); }
</style>
